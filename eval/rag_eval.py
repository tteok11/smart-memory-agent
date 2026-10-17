# -*- coding: utf-8 -*-
"""RAG A/B 评测：纯语义 vs 混合检索（语义+BM25）。

用法：
  HYBRID_RETRIEVAL=1 python _rag_eval.py   # 混合
  HYBRID_RETRIEVAL=0 python _rag_eval.py   # 纯语义
"""
import os
import time

import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from json_memory_agent import SmartMemoryAgent

QUERIES = [
    ("同义改写·失眠", "晚上睡不着，躺下一堆念头停不下来"),
    ("同义改写·自我否定", "总觉得自己干啥啥不行，比谁都差"),
    ("字面关键词·内耗", "我每天都好内耗，想太多心很累"),
    ("字面关键词·边界感", "同事总让我帮忙，我不会拒绝，没有边界感"),
    ("字面关键词·讨好", "我总是讨好别人，委屈自己"),
    ("术语·正念", "听说正念有用，怎么练习正念呼吸"),
    ("专名·情绪日记", "要不要试试写情绪日记"),
    ("英文查询", "I feel anxious about my future and cannot sleep well"),
]


def main():
    agent = SmartMemoryAgent()
    print(f"\nHYBRID={os.getenv('HYBRID_RETRIEVAL', '1')}  库容={len(agent.knowledge)}条")
    total = 0.0
    for name, q in QUERIES:
        t0 = time.time()
        res = agent.retrieve_sections(q)
        dt = (time.time() - t0) * 1000
        total += dt
        print(f"\n【{name}】{dt:.0f}ms  {q}")
        for i, t in enumerate(res["knowledge"], 1):
            print(f"  {i}. {t[:72]}")
    print(f"\n平均检索耗时 {total/len(QUERIES):.0f}ms")


if __name__ == "__main__":
    main()
