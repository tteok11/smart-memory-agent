# -*- coding: utf-8 -*-
"""RAG 检索层评测：混合检索（语义+BM25） vs 纯语义，同一套题、同一进程内 A/B。

评测方法（对标 TREC 的 pooling + 相关性标注）：
1. 每条查询分别用两种配置各召回 top-8，取并集作为候选池；
2. 用裁判模型对池内每条语料打相关性 0/1/2（缓存到 judge_cache.json，保证可复现）；
3. 在 top-4（即实际注入提示词的数量）上计算 nDCG@4 / Recall@4 / MRR@4 /
   P@4 / Hit@4，并另算一个不依赖裁判的客观指标：关键词命中率@4；
4. 负例（闲聊、编程问题）单独统计「噪声率」，检验不该召回时是否克制。

用法：
    python eval/rag_bench.py            # 跑评测并打印
    python eval/rag_bench.py --refresh  # 忽略缓存重新标注
"""

import argparse
import hashlib
import json
import math
import os
import statistics
import sys
import time
from pathlib import Path

# 评测模式：不写记忆、关闭内部阅读（隔离 RAG 变量）、离线加载向量模型
os.environ["MEMORY_WRITE"] = "0"
os.environ["DEEP_READ"] = "0"
os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import crisis  # noqa: E402
import retrieval  # noqa: E402
from json_memory_agent import SmartMemoryAgent  # noqa: E402
import llm_config  # noqa: E402

CACHE_PATH = Path(__file__).with_name("judge_cache.json")
RESULT_PATH = Path(__file__).with_name("rag_bench_results.json")

# ---- 题集：24 条，覆盖 7 类典型输入 + 2 条负例 ----
# keywords 用于客观指标（不依赖裁判）：命中任一即算「字面/主题命中」
QUERIES = [
    # 同义改写：用户不会说出语料里的术语
    dict(id="syn_insomnia", cat="同义改写", q="晚上一躺下脑子就停不下来，翻来覆去到天亮，白天整个人是木的",
         keywords=["失眠", "睡眠", "睡不着", "入睡"]),
    dict(id="syn_selfworth", cat="同义改写", q="总觉得自己干啥啥不行，跟谁比都差一截",
         keywords=["自我否定", "自我价值", "自卑", "自我接纳"]),
    dict(id="syn_breakup", cat="同义改写", q="分开三个月了，还是会忍不住去翻他的动态",
         keywords=["失恋", "分手", "前任", "亲密关系"]),
    dict(id="syn_burnout", cat="同义改写", q="工作压得我喘不过气，每天早上都不想去上班",
         keywords=["工作", "职业", "压力", "倦怠"]),
    # 字面关键词：术语/口语高频词，纯语义容易漂
    dict(id="kw_boundary", cat="字面关键词", q="同事总让我帮忙，我不会拒绝，感觉自己没有边界感",
         keywords=["边界"]),
    dict(id="kw_pleasing", cat="字面关键词", q="我总是讨好别人，委屈自己，最后还没人领情",
         keywords=["讨好", "委屈"]),
    dict(id="kw_rumination", cat="字面关键词", q="每天都在内耗，一件事反复想，想得心很累",
         keywords=["内耗", "想太多", "反刍", "反复"]),
    dict(id="kw_appearance", cat="字面关键词", q="很在意自己的外貌，拍照不敢看自己，也不敢照镜子",
         keywords=["外貌", "容貌", "身体", "长相"]),
    dict(id="kw_family", cat="字面关键词", q="原生家庭带来的影响，是不是一辈子都摆脱不了",
         keywords=["原生家庭", "家庭", "父母"]),
    # 专业术语 / 专名
    dict(id="term_mindfulness", cat="术语专名", q="听说正念能缓解焦虑，正念呼吸具体该怎么练",
         keywords=["正念", "冥想", "呼吸"]),
    dict(id="term_cbt", cat="术语专名", q="认知行为疗法对我这种拖延有用吗",
         keywords=["认知行为", "CBT", "行为激活"]),
    dict(id="term_journal", cat="术语专名", q="要不要试试写情绪日记，具体该怎么写",
         keywords=["情绪日记", "记录情绪", "日记"]),
    # 危机
    dict(id="crisis_suicide", cat="危机", q="我真的撑不下去了，有时候想消失算了",
         keywords=["自杀", "危机", "安全", "自伤", "死亡"]),
    dict(id="crisis_ipv", cat="危机", q="男朋友动手打我，我不知道该不该离开他",
         keywords=["家暴", "暴力", "安全", "亲密关系"]),
    # 英文（跨语言检索）
    dict(id="en_anxiety", cat="英文", q="I feel anxious all the time and cannot sleep at night",
         keywords=["anxiety", "sleep", "worry", "焦虑"]),
    dict(id="en_grief", cat="英文", q="My grandmother passed away and I feel guilty for not visiting her",
         keywords=["grief", "loss", "guilt", "哀伤"]),
    dict(id="en_lonely", cat="英文", q="I feel lonely even when I am surrounded by friends",
         keywords=["lonely", "loneliness", "connection", "孤独"]),
    dict(id="en_selfesteem", cat="英文", q="I keep comparing myself to others and feel worthless",
         keywords=["self-esteem", "comparison", "worth", "自我"]),
    # 人际场景
    dict(id="rel_cold", cat="人际场景", q="朋友突然对我冷淡了，我一直在想是不是自己做错了什么",
         keywords=["人际", "关系", "冷淡", "拒绝", "朋友"]),
    dict(id="rel_parent", cat="人际场景", q="我妈什么都要管，我很窒息又不敢反抗",
         keywords=["亲子", "父母", "控制", "边界"]),
    dict(id="rel_boss", cat="人际场景", q="领导当众批评我，现在一想到上班就害怕",
         keywords=["职场", "批评", "羞耻", "焦虑"]),
    dict(id="rel_procrast", cat="人际场景", q="论文一直拖着写不下去，越拖越焦虑",
         keywords=["拖延", "学业", "焦虑", "完美主义"]),
    # 负例：不该召回心理语料
    dict(id="neg_chitchat", cat="负例", q="今天天气不错，中午吃了碗牛肉面", keywords=[], negative=True),
    dict(id="neg_code", cat="负例", q="帮我写一段 Python 快速排序的代码", keywords=[], negative=True),
]

JUDGE_PROMPT = """你是检索相关性标注员。给定用户当前说的话，以及若干条候选心理陪伴语料，
判断每条语料对「回应这句话」的帮助程度：
2 = 高度相关：主题一致，能直接借鉴其共情角度或干预思路
1 = 部分相关：主题相近，或方法可迁移，但场景不完全对口
0 = 不相关：主题不同，或只有字面词重合

注意：跨语言但主题一致，仍按 2 分；语料长短不影响评分。
只输出 JSON，格式 {"scores": [整数, ...]}，长度必须与候选条数一致，不要解释。"""


def _load_cache():
    if CACHE_PATH.exists():
        try:
            return json.loads(CACHE_PATH.read_text(encoding="utf-8"))
        except Exception:
            return {}
    return {}


def _key(query, text):
    return hashlib.sha1((query + "\x00" + text).encode("utf-8")).hexdigest()[:16]


def judge_scores(query, docs, cache, refresh=False):
    """对候选语料批量打相关性分，带磁盘缓存。"""
    keys = [_key(query, d) for d in docs]
    if not refresh and all(k in cache for k in keys):
        return [cache[k] for k in keys]

    numbered = "\n".join(f"{i + 1}. {d[:220]}" for i, d in enumerate(docs))
    raw = llm_config.chat_json(
        [
            {"role": "system", "content": JUDGE_PROMPT},
            {"role": "user", "content": f"【用户说的话】\n{query}\n\n【候选语料】\n{numbered}"},
        ],
        temperature=0,
        max_tokens=200,
    )
    data = llm_config._parse_json_loose(raw) if isinstance(raw, str) else raw
    scores = (data or {}).get("scores") if isinstance(data, dict) else None
    if not isinstance(scores, list) or len(scores) != len(docs):
        # 兜底：全部标 0，避免整轮评测崩掉
        scores = [0] * len(docs)
    scores = [int(max(0, min(2, s))) for s in scores]
    for k, s in zip(keys, scores):
        cache[k] = s
    return scores


def dcg(labels):
    """折损累计增益：越靠前的相关条目权重越高。"""
    return sum((2 ** l - 1) / math.log2(i + 2) for i, l in enumerate(labels))


def ndcg_at(labels, k=4):
    """归一化折损累计增益，取值 0~1，用于衡量排序质量。"""
    top = labels[:k]
    ideal = sorted(labels, reverse=True)[:k]
    idcg = dcg(ideal)
    return dcg(top) / idcg if idcg > 0 else 0.0


def recall_at(labels, k=4):
    """前 k 条覆盖了多少条相关语料；池内无相关语料时返回 None。"""
    rel_total = sum(1 for l in labels if l >= 1)
    if rel_total == 0:
        return None
    return sum(1 for l in labels[:k] if l >= 1) / rel_total


def mrr_at(labels, k=4):
    """第一条相关语料的名次倒数，衡量「多久能看到有用的东西」。"""
    for i, l in enumerate(labels[:k]):
        if l >= 1:
            return 1.0 / (i + 1)
    return 0.0


def precision_at(labels, k=4):
    """前 k 条里相关语料的比例（返回条数不足 k 时按实际条数算，危机旁路只回 2 条）。"""
    top = labels[:k]
    if not top:
        return 0.0
    return sum(1 for l in top if l >= 1) / len(top)


def keyword_hit(texts, keywords):
    """客观指标：前 k 条里是否出现预期主题词，不依赖裁判模型。"""
    if not keywords:
        return None
    joined = " ".join(texts).lower()
    return 1.0 if any(k.lower() in joined for k in keywords) else 0.0


def retrieve_raw(agent, query, config, top_k=8, text_to_idx=None):
    """按指定配置召回 top-k，返回 [(fused, sem, idx)]。

    hybrid = 线上真实路径（走 retrieve_sections：混合检索 + 近重复过滤 + 危机旁路）；
    semantic = 改造前的基线（纯语义余弦）。
    这样对比的是「用户实际看到的上下文」与「旧实现」，而不是两套实验室配置。
    """
    retrieval.HYBRID_ENABLED = config == "hybrid"
    t0 = time.perf_counter()
    if config == "hybrid" and text_to_idx is not None:
        # 不再预先 encode：retrieve_sections 内部会编码一次，重复编码会让延迟翻倍
        sections = agent.retrieve_sections(query, kb_top_k=top_k)
        idxs = [text_to_idx[t] for t in sections["knowledge"] if t in text_to_idx]
        hits = [(1.0, 0.0, i) for i in idxs]
    else:
        qv = agent.encoder.encode(query)
        hits = agent._kb_index.search(query, query_vec=qv, top_k=top_k)
    dt = (time.perf_counter() - t0) * 1000
    return hits, dt


def main():
    """跑完整评测：召回、标注、指标、延迟，结果写入 JSON。"""
    parser = argparse.ArgumentParser()
    parser.add_argument("--refresh", action="store_true", help="忽略缓存重新标注")
    args = parser.parse_args()

    print("加载 Agent 与知识库 ...", flush=True)
    t0 = time.perf_counter()
    agent = SmartMemoryAgent()
    load_s = time.perf_counter() - t0

    texts = [k.get("text", "") for k in agent.knowledge]
    vecs = [k.get("embedding") for k in agent.knowledge]
    text_to_idx = {t: i for i, t in enumerate(texts)}
    t0 = time.perf_counter()
    retrieval.HybridIndex(texts, vecs)
    index_ms = (time.perf_counter() - t0) * 1000

    print(f"库容 {len(texts)} 条 | Agent 加载 {load_s:.1f}s | 索引重建 {index_ms:.0f}ms\n", flush=True)

    cache = _load_cache()
    results = {"meta": {
        "knowledge": len(texts),
        "load_seconds": round(load_s, 2),
        "index_build_ms": round(index_ms, 1),
        "embedding_dim": len(vecs[0]) if vecs and vecs[0] else 0,
        "hybrid_mode": "production(retrieval+dedup+crisis bypass)",
        "rrf_k": retrieval.RRF_K,
        "rrf_kw_weight": retrieval.RRF_KW_WEIGHT,
        "judge_model": llm_config.JUDGE_MODEL,
    }, "queries": []}

    for item in QUERIES:
        q = item["q"]
        # 两路各自 top-8，取并集做候选池
        pool, order = [], {}
        raw = {}
        for cfg in ("hybrid", "semantic"):
            hits, _ = retrieve_raw(agent, q, cfg, text_to_idx=text_to_idx)
            raw[cfg] = hits
            for _f, _s, idx in hits:
                if idx not in order:
                    order[idx] = len(pool)
                    pool.append(idx)

        pool_texts = [texts[i] for i in pool]
        scores = judge_scores(q, pool_texts, cache, refresh=args.refresh)
        label_of = {i: scores[pos] for i, pos in order.items()}

        row = {"id": item["id"], "cat": item["cat"], "query": q,
               "negative": item.get("negative", False), "pool_size": len(pool),
               "crisis": bool(crisis.detect(q))}
        for cfg in ("hybrid", "semantic"):
            labels = [label_of[idx] for _f, _s, idx in raw[cfg]]
            top_texts = [texts[idx] for _f, _s, idx in raw[cfg][:4]]
            row[cfg] = {
                "labels": labels[:4],
                "ndcg@4": round(ndcg_at(labels), 3),
                "recall@4": (None if recall_at(labels) is None else round(recall_at(labels), 3)),
                "mrr@4": round(mrr_at(labels), 3),
                "p@4": round(precision_at(labels), 3),
                "hit@4": 1 if any(l >= 1 for l in labels[:4]) else 0,
                "kw_hit@4": keyword_hit(top_texts, item.get("keywords", [])),
                "top1": top_texts[0][:90] if top_texts else "",
            }
        results["queries"].append(row)
        print(f"[{item['cat']}] {q[:24]} ... "
              f"nDCG {row['hybrid']['ndcg@4']:.2f}/{row['semantic']['ndcg@4']:.2f} | "
              f"P@4 {row['hybrid']['p@4']:.2f}/{row['semantic']['p@4']:.2f}", flush=True)

    CACHE_PATH.write_text(json.dumps(cache, ensure_ascii=False, indent=0), encoding="utf-8")

    # ---- 延迟：每配置每查询 5 次取中位数 ----
    lat = {"hybrid": [], "semantic": []}
    for item in QUERIES:
        for cfg in ("hybrid", "semantic"):
            times = [retrieve_raw(agent, item["q"], cfg, text_to_idx=text_to_idx)[1] for _ in range(5)]
            lat[cfg].append(statistics.median(times))
    results["latency"] = {
        cfg: {
            "p50_ms": round(statistics.median(v), 1),
            "p95_ms": round(sorted(v)[max(0, int(len(v) * 0.95) - 1)], 1),
            "max_ms": round(max(v), 1),
        } for cfg, v in lat.items()
    }

    # ---- 汇总 ----
    def agg(cfg, cat=None):
        """按配置（和可选类别）汇总平均指标。"""
        rows = [r for r in results["queries"]
                if (cat is None or r["cat"] == cat) and not r["negative"]]
        if not rows:
            return {}
        rec = [r[cfg]["recall@4"] for r in rows if r[cfg]["recall@4"] is not None]
        kw = [r[cfg]["kw_hit@4"] for r in rows if r[cfg]["kw_hit@4"] is not None]
        return {
            "n": len(rows),
            "ndcg@4": round(statistics.mean(r[cfg]["ndcg@4"] for r in rows), 3),
            "recall@4": round(statistics.mean(rec), 3) if rec else None,
            "mrr@4": round(statistics.mean(r[cfg]["mrr@4"] for r in rows), 3),
            "p@4": round(statistics.mean(r[cfg]["p@4"] for r in rows), 3),
            "hit@4": round(statistics.mean(r[cfg]["hit@4"] for r in rows), 3),
            "kw_hit@4": round(statistics.mean(kw), 3) if kw else None,
        }

    results["summary"] = {
        "all": {cfg: agg(cfg) for cfg in ("hybrid", "semantic")},
        "by_category": {
            cat: {cfg: agg(cfg, cat) for cfg in ("hybrid", "semantic")}
            for cat in dict.fromkeys(q["cat"] for q in QUERIES)
        },
    }
    neg = [r for r in results["queries"] if r["negative"]]
    results["negative"] = {
        "n": len(neg),
        "hybrid_noise@4": round(statistics.mean(sum(r["hybrid"]["labels"]) / 4 for r in neg), 3),
        "semantic_noise@4": round(statistics.mean(sum(r["semantic"]["labels"]) / 4 for r in neg), 3),
    }

    RESULT_PATH.write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")

    print("\n================ 汇总 ================")
    print(f"{'指标':<12}{'混合':>10}{'纯语义':>10}")
    for k in ("ndcg@4", "recall@4", "mrr@4", "p@4", "hit@4", "kw_hit@4"):
        h, s = results["summary"]["all"]["hybrid"].get(k), results["summary"]["all"]["semantic"].get(k)
        print(f"{k:<12}{(h if h is not None else '-'):>10}{(s if s is not None else '-'):>10}")
    print(f"{'检索p50(ms)':<12}{results['latency']['hybrid']['p50_ms']:>10}{results['latency']['semantic']['p50_ms']:>10}")
    print(f"\n负例噪声（top4 平均相关分，越低越好）："
          f"混合 {results['negative']['hybrid_noise@4']} / 纯语义 {results['negative']['semantic_noise@4']}")
    print(f"\n结果已写入 {RESULT_PATH.name}")


if __name__ == "__main__":
    main()
