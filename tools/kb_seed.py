"""知识库种子：导出 / 导入。

为什么需要它：
    memory.json 里同时装着「用户的个人记忆」和「491 条知识库 + 384 维向量」，
    总共 4MB 多，既有隐私也不适合进仓库（.gitignore 已排除）。
    但队友 clone 下来如果完全没有知识库，RAG 检索就是空的，改完提示词也没法评测。

    所以这里只导出「知识库正文」，剥掉向量和个人记忆，得到一个可以放心提交的种子文件。
    队友导入后，第一次启动会自动重算 embedding（见 json_memory_agent._ensure_knowledge_embeddings），
    几十秒的一次性成本，之后就和本地一致了。

用法：
    python tools/kb_seed.py export    # 从本地 memory.json 生成 data/knowledge_seed.json
    python tools/kb_seed.py import    # 用种子补全本地 memory.json（不覆盖已有记忆）
"""

import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# MEMORY_FILE 允许写绝对路径（评测/测试时指向临时文件），相对路径才拼到项目根
_MEMORY_ENV = os.getenv("MEMORY_FILE", "memory.json")
MEMORY_FILE = _MEMORY_ENV if os.path.isabs(_MEMORY_ENV) else os.path.join(ROOT, _MEMORY_ENV)
SEED_FILE = os.path.join(ROOT, "data", "knowledge_seed.json")

# 种子只保留这些字段：正文 + 分类标签，够检索和阅读，不含向量
KEEP_FIELDS = ("id", "text", "tags", "source", "title", "category")


def _load_json(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return default
    except json.JSONDecodeError as exc:
        print(f"[错误] {path} 不是合法 JSON：{exc}")
        sys.exit(1)


def do_export():
    data = _load_json(MEMORY_FILE, None)
    if data is None:
        print(f"[错误] 找不到 {MEMORY_FILE}，先在有数据的机器上导出")
        sys.exit(1)

    knowledge = data.get("knowledge") or []
    if not knowledge:
        print("[错误] memory.json 里没有 knowledge 数据")
        sys.exit(1)

    seed = []
    for item in knowledge:
        row = {k: item[k] for k in KEEP_FIELDS if k in item}
        if row.get("text"):
            seed.append(row)

    os.makedirs(os.path.dirname(SEED_FILE), exist_ok=True)
    with open(SEED_FILE, "w", encoding="utf-8") as f:
        json.dump({"version": 1, "count": len(seed), "knowledge": seed},
                  f, ensure_ascii=False, indent=2)

    size_kb = os.path.getsize(SEED_FILE) / 1024
    print(f"已导出 {len(seed)} 条知识 → {os.path.relpath(SEED_FILE, ROOT)}（{size_kb:.0f} KB）")
    print("个人记忆和向量都没有写进去，可以安全提交。")


def do_import():
    seed_data = _load_json(SEED_FILE, None)
    if seed_data is None:
        print(f"[错误] 找不到 {SEED_FILE}，确认已经 clone 到完整仓库")
        sys.exit(1)

    seed = seed_data.get("knowledge") or []
    local = _load_json(MEMORY_FILE, {"memories": [], "knowledge": []})
    local.setdefault("memories", [])
    local.setdefault("knowledge", [])

    existing = {item.get("id") for item in local["knowledge"] if item.get("id")}
    added = 0
    for item in seed:
        if item.get("id") in existing:
            continue
        local["knowledge"].append(dict(item))  # 不带 embedding，启动时自动补齐
        added += 1

    with open(MEMORY_FILE, "w", encoding="utf-8") as f:
        json.dump(local, f, ensure_ascii=False, indent=2)

    print(f"已导入 {added} 条（已有 {len(local['knowledge']) - added} 条，共 {len(local['knowledge'])} 条）")
    print(f"个人记忆保留 {len(local['memories'])} 条未动。")
    print("首次启动会为缺少向量的条目重算 embedding，请耐心等几十秒。")


if __name__ == "__main__":
    action = sys.argv[1] if len(sys.argv) > 1 else ""
    if action == "export":
        do_export()
    elif action == "import":
        do_import()
    else:
        print(__doc__)
        sys.exit(1)
