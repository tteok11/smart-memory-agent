# -*- coding: utf-8 -*-
"""融合策略离线对比：在已标注的候选池内比较不同融合函数。

只用 judge_cache.json 里已标注过的（查询, 语料）对，保证各方案面对同一批候选，
差异只来自排序函数本身。用法：python eval/tune_fusion.py
"""

import json
import math
import os
import statistics
import sys
from collections import Counter
from pathlib import Path

os.environ["MEMORY_WRITE"] = "0"
os.environ["DEEP_READ"] = "0"
os.environ.setdefault("HF_HUB_OFFLINE", "1")

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "eval"))

import numpy as np  # noqa: E402

import retrieval  # noqa: E402
from json_memory_agent import SmartMemoryAgent  # noqa: E402
from rag_bench import QUERIES, _key, dcg  # noqa: E402

CACHE = json.loads((ROOT / "eval" / "judge_cache.json").read_text(encoding="utf-8"))


def ndcg(labels, k=4):
    """nDCG@k，用冻结候选池内的标注计算。"""
    ideal = sorted(labels, reverse=True)[:k]
    d = dcg(ideal)
    return dcg(labels[:k]) / d if d > 0 else 0.0


def main():
    """在已标注候选池内比较各融合策略的排序质量。"""
    agent = SmartMemoryAgent()
    texts = [k.get("text", "") for k in agent.knowledge]
    idx = agent._kb_index
    n = len(texts)
    # 语料级文档频率，用于 IDF 覆盖度与自动停用词
    df = Counter()
    for toks in idx.tokens:
        df.update(set(toks))

    def idf(t):
        """词的信息量权重，越罕见的词越高。"""
        return math.log(1.0 + (n - df[t] + 0.5) / (df[t] + 0.5)) if df[t] else math.log(1.0 + (n + 0.5) / 0.5)

    def sem_scores(qv):
        """查询向量与全部语料向量的余弦相似度。"""
        q = np.asarray(qv, dtype=np.float32)
        return idx.matrix @ (q / (np.linalg.norm(q) or 1.0))

    def bm25_scores(query):
        """查询对全部语料的 BM25 得分。"""
        toks = retrieval.tokenize(query)
        return np.array([idx.bm25.score(toks, i) for i in range(n)], dtype=np.float32), toks

    def coverage(query):
        """查询 IDF 质量被文档覆盖的比例；高频虚词权重天然很低。"""
        toks = list(dict.fromkeys(retrieval.tokenize(query)))
        total = sum(idf(t) for t in toks) or 1.0
        cov = np.zeros(n, dtype=np.float32)
        for t in toks:
            w = idf(t)
            for i in range(n):
                if t in idx.bm25.tfs[i]:
                    cov[i] += w
        return cov / total

    def ranks(scores):
        """把分数转成名次（0 为第一名）。"""
        order = np.argsort(-scores)
        r = np.empty(n, dtype=np.int32)
        r[order] = np.arange(n)
        return r

    variants = {}
    for q in QUERIES:
        pool = [i for i, t in enumerate(texts) if _key(q["q"], t) in CACHE]
        if not pool:
            continue
        labels = {i: CACHE[_key(q["q"], texts[i])] for i in pool}
        qv = agent.encoder.encode(q["q"])
        sem = sem_scores(qv)
        bm, toks = bm25_scores(q["q"])
        cov = coverage(q["q"])
        ranked = {}

        def top4(score):
            # 先取前 8 用于计算理想排序，实际只看前 4（与生产注入条数一致）
            """按分数取前 8 条并返回其标注，用于计算 nDCG@4。"""
            cand = sorted(pool, key=lambda i: -float(score[i]))[:8]
            return [labels[i] for i in cand]

        ranked["semantic_only"] = top4(sem)
        bm_norm = bm / (bm.max() or 1.0)
        for w in (0.5, 0.6, 0.65, 0.7, 0.75, 0.8):
            ranked[f"maxnorm_w{w}"] = top4(w * sem + (1 - w) * bm_norm)
        for w in (0.55, 0.6, 0.65, 0.7, 0.75, 0.8):
            ranked[f"coverage_w{w}"] = top4(w * sem + (1 - w) * cov)
        # RRF：只用排名，不受分数尺度影响
        rs, rb = ranks(sem), ranks(np.where(bm > 0, bm, -1))
        for k in (20, 30, 60):
            rrf = 1.0 / (k + rs) + 1.0 / (k + rb)
            ranked[f"rrf_k{k}"] = top4(rrf)
        # 稀有词过滤后的 RRF：去掉高文档频率的虚词二元组，只让有区分度的词投票
        for p in (0.03, 0.05, 0.08, 0.12):
            rare = [t for t in set(toks) if df[t] / n <= p]
            if rare:
                bm_r = np.array([idx.bm25.score(rare, i) for i in range(n)], dtype=np.float32)
                r_rare = ranks(np.where(bm_r > 0, bm_r, -1))
                rare_rrf = 1.0 / (30 + rs) + 1.0 / (30 + r_rare)
                ranked[f"rrf_rare{int(p*100)}"] = top4(rare_rrf)

        # 覆盖率加权 RRF：给关键词路一个较小权重
        rrf_w = 0.65 * (1.0 / (60 + rs)) + 0.35 * (1.0 / (60 + rb))
        ranked["rrf_weighted"] = top4(rrf_w)

        for name, labs in ranked.items():
            variants.setdefault(name, []).append((q["cat"], ndcg(labs), any(l >= 1 for l in labs)))

    print(f"{'方案':<22}{'nDCG@4':>9}{'Hit@4':>8}   （24 题，冻结候选池）")
    rows = []
    for name, vals in variants.items():
        rows.append((statistics.mean(v[1] for v in vals), statistics.mean(v[2] for v in vals), name))
    for nd, hit, name in sorted(rows, reverse=True):
        print(f"{name:<22}{nd:>9.3f}{hit:>8.3f}")

    # 稳定性：按类别看最优三名的短板
    print("\n分类明细（前 4 名）")
    names = [r[2] for r in sorted(rows, reverse=True)[:4]]
    cats = list(dict.fromkeys(q["cat"] for q in QUERIES))
    print(f"{'方案':<20}" + "".join(f"{c:>10}" for c in cats))
    for name in names:
        vals = variants[name]
        line = f"{name:<20}"
        for c in cats:
            xs = [v[1] for v in vals if v[0] == c]
            line += f"{statistics.mean(xs):>10.2f}"
        print(line)


if __name__ == "__main__":
    main()
