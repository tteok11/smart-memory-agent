# -*- coding: utf-8 -*-
"""混合检索模块：语义向量 + BM25 关键词，双路召回、RRF 融合。

为什么需要两路：
- 语义检索（embedding 余弦）擅长同义改写（「睡不着」↔「失眠」），
  但对字面关键词（术语、专名、罕见词）不敏感；
- BM25 关键词检索正好相反：字面命中极准，同义改写无能为力。
- 两路互补，融合后覆盖彼此的盲区。

为什么默认用 RRF 而不是加权求和：
- 两路分数尺度不可比：余弦集中在 0.3~0.7 的窄带，BM25 却是无上界的长尾；
  按最大值归一化后，一条只匹配到「自己」「不敢」这类高频二元组的语料
  也能拿到 0.6+ 的关键词分，反而把语义排序压掉。
- RRF 只用排名、不看分数尺度：fused = 1/(k+rank_sem) + 1/(k+rank_kw)，
  无需调参、对两路各自的分数量纲免疫。
- 24 题冻结候选池对比（eval/tune_fusion.py）：RRF nDCG@4 0.60，
  加权融合 0.50，纯语义 0.47。

设计约束：
- 不引入任何第三方检索依赖（无 jieba / rank_bm25），中文用
  字符二元组（bigram）分词，短文本场景效果接近分词器；
- 库容 ~500 条全部常驻内存，单次检索毫秒级，不拖累推理延迟评分；
- HYBRID_RETRIEVAL=0 可整体退回纯语义，HYBRID_FUSION=weight 可退回
  加权融合，均用于 A/B 对比与回滚。
"""

import math
import os
import re
from collections import Counter

import numpy as np

# ---- 配置（环境变量可调）----

# 混合检索总开关：0 = 退回纯语义（用于 A/B 对比与回滚）
HYBRID_ENABLED = os.getenv("HYBRID_RETRIEVAL", "1").strip().lower() not in (
    "0", "false", "no", "off")
# 融合权重：fused = W * 语义分 + (1-W) * 关键词分（仅 HYBRID_FUSION=weight 时生效）
SEMANTIC_WEIGHT = float(os.getenv("HYBRID_SEMANTIC_WEIGHT", "0.65"))
# 融合方式：rrf = 倒数排名融合（默认）；weight = 加权求和；sem = 语义为主
# 说明：sem 模式（余弦 + 关键词小额加分）实测更差（Hit@4 0.86 vs 1.00），
# 原因是语义分在 0.3~0.5 之间差异很小，关键词加分不足以拉回漏召，仅留作对照。
FUSION = os.getenv("HYBRID_FUSION", "rrf").strip().lower()
# RRF 平滑常数：越大则两路排名差异被压得越平；30~60 为常用区间
RRF_K = int(os.getenv("HYBRID_RRF_K", "30"))
# 关键词路在 RRF 里的权重。小于 1 时削弱字面命中：中文库里英文查询、以及
# 跨语言同义改写拿不到关键词分，若关键词路与语义路等权，它们会被只靠字面
# 重合的条目挤掉（实测「失眠」「外貌」两题因此掉分）。
RRF_KW_WEIGHT = float(os.getenv("HYBRID_RRF_KW_WEIGHT", "0.9"))
# 「语义为主」融合里关键词路的加分上限：关键词第一名加 SEM_KW_BONUS 分。
# 语义分是 0~1 的余弦，0.08 足以在语义接近时改变排序，又不会盖过语义判断。
SEM_KW_BONUS = float(os.getenv("HYBRID_SEM_BONUS", "0.08"))
# 关键词路的文档频率上限：出现频率高于此比例的二元组视为「虚词」，
# 不参与打分（如「一件」「每天」「自己」）。设 1 关闭该过滤。
KW_MAX_DF = float(os.getenv("HYBRID_KW_MAX_DF", "0.15"))
# 英文查询的关键词权重：库以中文为主，英文查询的字面命中大多来自少量英文语料，
# 过度依赖关键词会挤掉「中文但主题一致」的语料，故单独调低。
RRF_KW_WEIGHT_EN = float(os.getenv("HYBRID_RRF_KW_WEIGHT_EN", "0.4"))
# 语义候选门：低于它的条目必须关键词命中最少 1 次才可入选（防纯字面噪声）
SEM_CAND_FLOOR = float(os.getenv("HYBRID_SEM_FLOOR", "0.30"))
# 英文查询的语义候选门：跨语言余弦普遍集中在 0.20~0.30（中文库对英文句的相似度
# 天然偏低），沿用 0.30 会把「主题一致但语言不同」的语料直接挡掉，故单独放宽。
SEM_CAND_FLOOR_EN = float(os.getenv("HYBRID_SEM_FLOOR_EN", "0.18"))

_WORD_RE = re.compile(r"[a-z0-9]+")
_CJK_RE = re.compile(r"[\u4e00-\u9fff]+")

# 英文停用词：不删的话，BM25 会把 "i / feel / the / my" 当成有效命中，
# 让任意一条英文语料都拿到关键词分，把语义排序压掉（实测英文题波动的主因）。
_EN_STOP = frozenset("""
a about above after again against all am an and any are aren as at be because been before
being below between both but by can cannot could couldn did didn do does doesn doing don down
during each few for from further had hadn has hasn have haven having he her here hers herself
him himself his how i if in into is isn it its itself just ll me more most my myself no nor not
now of off on once only or other ought our ours ourselves out over own re same shan she should
shouldn so some such t than that the their theirs them themselves then there these they this
those through to too under until up very was wasn we were weren what when where which while who
whom why will with won would wouldn you your yours yourself yourselves feel feeling felt think
thinking really thing things lot bit like get got go going want wanted need needed know knew
""".split())


def _floor_for(query):
    """按查询语言选语义候选门：英文查询用更宽松的阈值。"""
    text = query or ""
    latin = sum(1 for ch in text if ch.isascii() and ch.isalpha())
    cjk = sum(1 for ch in text if "\u4e00" <= ch <= "\u9fff")
    return SEM_CAND_FLOOR_EN if latin > 2 * max(1, cjk) else SEM_CAND_FLOOR


def _is_english(query):
    """是否为英文输入（ASCII 字母数超过中文字符数的两倍）。"""
    text = query or ""
    latin = sum(1 for ch in text if ch.isascii() and ch.isalpha())
    cjk = sum(1 for ch in text if "\u4e00" <= ch <= "\u9fff")
    return latin > 2 * max(1, cjk)


def tokenize(text):
    """中文按字符二元组分词，英文/数字按词切分并去停用词，统一小写。

    例：「经常失眠睡不着」→ ['经常', '常失', '失眠', '眠睡', '不着', ...]
    英文去停用词，避免 "i / feel / the" 这类词把关键词分抬虚。
    单字短句退化为单字，保证不空转。
    """
    text = (text or "").lower()
    tokens = [t for t in _WORD_RE.findall(text) if t not in _EN_STOP and len(t) > 1]
    for seg in _CJK_RE.findall(text):
        if len(seg) == 1:
            tokens.append(seg)
        else:
            tokens.extend(seg[i:i + 2] for i in range(len(seg) - 1))
    return tokens


class BM25Index:
    """Okapi BM25 索引。语料确定后建一次，查询 O(N)。"""

    def __init__(self, docs_tokens, k1=1.5, b=0.75):
        self.k1, self.b = k1, b
        self.docs = docs_tokens
        self.n_docs = len(docs_tokens)
        self.avgdl = (sum(len(d) for d in docs_tokens) / self.n_docs) if self.n_docs else 1.0
        self.tfs = [Counter(d) for d in docs_tokens]
        self.dls = [len(d) for d in docs_tokens]
        df = Counter()
        for tf in self.tfs:
            for term in tf:
                df[term] += 1
        self.df = df
        # BM25 常用 IDF 变体（Lucene 风格，避免负权重）
        self.idf = {
            t: math.log(1.0 + (self.n_docs - n + 0.5) / (n + 0.5))
            for t, n in df.items()
        }

    def score(self, query_tokens, idx):
        """第 idx 篇文档对查询的 BM25 得分。"""
        tf = self.tfs[idx]
        dl = self.dls[idx]
        s = 0.0
        for term in set(query_tokens):
            f = tf.get(term)
            if not f:
                continue
            idf = self.idf.get(term)
            if not idf:
                continue
            s += idf * f * (self.k1 + 1.0) / (
                f + self.k1 * (1.0 - self.b + self.b * dl / self.avgdl))
        return s

    def top(self, query_tokens, n=25):
        """返回 [(bm25得分, 文档下标)] 前 n 个，只含有命中的文档。"""
        # 高频二元组（「一件」「每天」）几乎每篇都有，只制造噪声，先剔除；
        # 全部被剔除时退回原查询词，避免短查询空转。
        if 0 < KW_MAX_DF < 1 and self.n_docs:
            kept = [t for t in query_tokens if self.df.get(t, 0) / self.n_docs <= KW_MAX_DF]
            if kept:
                query_tokens = kept
        scored = [(self.score(query_tokens, i), i) for i in range(self.n_docs)]
        scored = [(s, i) for s, i in scored if s > 0.0]
        scored.sort(key=lambda x: x[0], reverse=True)
        return scored[:n]


class HybridIndex:
    """一个语料库对应一个混合索引（语义矩阵 + BM25）。

    doc_vecs 传 None 时退化为纯 BM25；HYBRID_ENABLED=0 时退化为纯语义。
    """

    def __init__(self, texts, doc_vecs=None):
        """
        参数
        ----
        texts: List[str] 文档原文
        doc_vecs: Optional[List[list]] 每条文档的 embedding（可为 None）
        """
        self.texts = list(texts)
        self.n_docs = len(self.texts)
        self.tokens = [tokenize(t) for t in self.texts]
        self.bm25 = BM25Index(self.tokens)
        # 语义矩阵：L2 归一化后点积即余弦；缺向量的条目置 0，永不被召回
        if doc_vecs is not None and self.n_docs:
            mat = np.zeros((self.n_docs, len(doc_vecs[0]) if doc_vecs and doc_vecs[0] else 0),
                           dtype=np.float32)
            for i, v in enumerate(doc_vecs):
                if v:
                    arr = np.asarray(v, dtype=np.float32)
                    norm = float(np.linalg.norm(arr))
                    mat[i] = arr / norm if norm > 0 else 0.0
            self.matrix = mat
        else:
            self.matrix = None

    def search(self, query, query_vec=None, top_k=8, kw_only=False):
        """混合检索，返回 [(fused, semantic_sim, idx)]，按 fused 降序。

        kw_only=True 时只走关键词路（用于「必须字面命中」的场景）。
        """
        n = self.n_docs
        if n == 0:
            return []

        # 语义路
        sem_scores = np.zeros(n, dtype=np.float32)
        use_sem = (
            self.matrix is not None
            and query_vec is not None
            and (HYBRID_ENABLED or kw_only is False)
        )
        if use_sem and not kw_only:
            q = np.asarray(query_vec, dtype=np.float32)
            qn = float(np.linalg.norm(q))
            if qn > 0:
                sem_scores = self.matrix @ (q / qn)

        # 关键词路
        kw_scores = np.zeros(n, dtype=np.float32)
        if HYBRID_ENABLED or kw_only:
            hits = self.bm25.top(tokenize(query), n=25)
            if hits:
                max_s = hits[0][0] or 1.0
                for s, i in hits:
                    kw_scores[i] = s / max_s

        # 融合
        if kw_only:
            results = [(float(kw_scores[i]), 0.0, i) for i in range(n) if kw_scores[i] > 0.0]
            results.sort(key=lambda x: x[0], reverse=True)
            return results[:top_k]

        if FUSION == "weight":
            w = SEMANTIC_WEIGHT
            floor = _floor_for(query)
            results = []
            for i in range(n):
                sem = float(max(0.0, min(1.0, sem_scores[i])))
                kw = float(kw_scores[i])
                if sem < floor and kw <= 0.0:
                    continue
                fused = w * sem + (1.0 - w) * kw
                if fused > 0.0:
                    results.append((fused, sem, i))
            results.sort(key=lambda x: x[0], reverse=True)
            return results[:top_k]

        floor = _floor_for(query)
        hit_idx = np.flatnonzero(kw_scores > 0.0)
        kw_rank = np.full(n, n, dtype=np.int32)  # 未命中的排在最后
        if hit_idx.size:
            kw_rank[hit_idx[np.argsort(-kw_scores[hit_idx])]] = np.arange(hit_idx.size)

        if FUSION == "sem":
            # 语义为主、关键词为辅：fused = 余弦 + bonus/(关键词名次+1)
            # 不用纯排名融合，是因为「两路都命中」会被重复计分：一条语义排第 2、
            # 关键词排第 1 的语料会压过语义排第 1 的跨语言命中（实测失眠题）。
            # 这里让关键词只在语义接近时改变排序，不夺走语义的判断权。
            results = []
            for i in range(n):
                sem = float(sem_scores[i])
                kw = float(kw_scores[i])
                if sem < floor and kw <= 0.0:
                    continue
                fused = max(0.0, sem)
                if kw > 0.0:
                    fused += SEM_KW_BONUS / (kw_rank[i] + 1)
                results.append((float(fused), sem, i))
            results.sort(key=lambda x: x[0], reverse=True)
            return results[:top_k]

        # RRF：只看两路排名，免疫分数尺度差异。
        # 未出现在某一路候选里的文档，该路贡献记 0（标准 RRF 做法）；
        # 若按「末位」给分，跨语言命中（语义高、关键词 0）会被过度惩罚。
        sem_rank = np.empty(n, dtype=np.int32)
        sem_rank[np.argsort(-sem_scores)] = np.arange(n)
        kw_w = RRF_KW_WEIGHT_EN if _is_english(query) else RRF_KW_WEIGHT

        results = []
        for i in range(n):
            sem = float(sem_scores[i])
            kw = float(kw_scores[i])
            if sem < floor and kw <= 0.0:
                continue
            fused = 1.0 / (RRF_K + sem_rank[i])
            if kw > 0.0:
                fused += kw_w / (RRF_K + kw_rank[i])
            results.append((float(fused), sem, i))
        results.sort(key=lambda x: x[0], reverse=True)
        return results[:top_k]
