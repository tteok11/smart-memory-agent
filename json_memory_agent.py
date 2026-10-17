# -*- coding: utf-8 -*-
"""Smart Memory Agent 的记忆核心：向量检索 + LLM 记忆提取 + 对话。

大模型接入统一走 llm_config（默认豆包 / 火山方舟，改 .env 里的
LLM_PROVIDER 就能切回 DeepSeek），本文件不再关心是哪家 API。
"""

import os
import json
import uuid

import numpy as np
import torch
from sentence_transformers import SentenceTransformer

import llm_config
from llm_config import chat as llm_chat
from llm_config import chat_json as llm_chat_json
from retrieval import HybridIndex
import crisis
import voice

# 国内下载 embedding 模型走镜像；.env 里的 HF_ENDPOINT 优先
os.environ.setdefault("HF_ENDPOINT", "https://hf-mirror.com")
os.environ["HF_HUB_DISABLE_SSL_VERIFY"] = "1"

# ---- 当前生效的模型配置（详见 .env.example）----
PROVIDER = llm_config.PROVIDER
PROVIDER_LABEL = llm_config.PROVIDER_LABEL
BASE_URL = llm_config.BASE_URL
CHAT_MODEL = llm_config.CHAT_MODEL
JUDGE_MODEL = llm_config.JUDGE_MODEL

# 兼容旧代码里的 DeepSeek 名字：现在统一指向"当前启用的供应商"
DEEPSEEK_API_KEY = llm_config.PRESET["api_key"]
DEEPSEEK_BASE_URL = BASE_URL
DEEPSEEK_CHAT_MODEL = CHAT_MODEL
DEEPSEEK_JUDGE_MODEL = JUDGE_MODEL

EMBEDDING_MODEL = os.getenv("EMBEDDING_MODEL", "sentence-transformers/all-MiniLM-L6-v2")
EMBEDDING_LOCAL_ONLY = os.getenv("EMBEDDING_LOCAL_FILES_ONLY", "false").lower() == "true"


class SmartMemoryAgent:
    """带长期记忆与知识库检索的对话 Agent。"""
    def __init__(self, path=None):
        self.path = path or os.getenv("MEMORY_FILE", "memory.json")
        self.encoder = SentenceTransformer(
            EMBEDDING_MODEL, local_files_only=EMBEDDING_LOCAL_ONLY
        )
        self.memories = self._load()
        self.threshold = float(os.getenv("MEMORY_DEDUP_THRESHOLD", "0.85"))
        self.sim_threshold = float(os.getenv("MEMORY_SIMILARITY_THRESHOLD", "0.4"))
        self._ensure_knowledge_embeddings()
        self._build_indexes()

    def _load(self):
        try:
            with open(self.path, encoding="utf-8") as f:
                data = json.load(f)
                self.memories = data.get("memories", [])
                self.knowledge = data.get("knowledge", [])
                return self.memories
        except Exception:
            self.memories = []
            self.knowledge = []
            return []

    def _save(self):
        with open(self.path, "w", encoding="utf-8") as f:
            json.dump(
                {"memories": self.memories, "knowledge": self.knowledge},
                f,
                indent=2,
                ensure_ascii=False,
            )
        # 数据变了，混合检索索引随之重建（几百条数据，毫秒级）
        self._build_indexes()

    def _build_indexes(self):
        """构建混合检索索引：知识库 + 条件记忆各一个（语义矩阵 + BM25）。

        数据写入后调用，保证新记忆立刻可被检索。
        """
        self._kb_index = HybridIndex(
            [k.get("text", "") for k in self.knowledge],
            [k.get("embedding") for k in self.knowledge],
        )
        self._kb_vectors = [
            np.asarray(k["embedding"], dtype=np.float32) if k.get("embedding") else None
            for k in self.knowledge
        ]
        self._cond_items = [m for m in self.memories if m.get("type") == "conditional"]
        self._cond_index = HybridIndex(
            [m.get("text", "") for m in self._cond_items],
            [m.get("embedding") for m in self._cond_items],
        )
        # 危机支持语料单独建索引：命中危机时只在这批里选范例，
        # 避免「失眠」「内耗」这类主题相近但不对口的语料挤进来。
        self._crisis_items = [
            (i, k) for i, k in enumerate(self.knowledge)
            if k.get("text", "").startswith("【陪伴范例·危机支持")
        ]
        self._crisis_index = HybridIndex(
            [k.get("text", "") for _, k in self._crisis_items],
            [k.get("embedding") for _, k in self._crisis_items],
        )

    def _cos_sim(self, a, b):
        return np.dot(a, b) / (np.linalg.norm(a) * np.linalg.norm(b))

    def _ensure_knowledge_embeddings(self):
        updated = False
        for item in self.knowledge:
            if "embedding" not in item or not item["embedding"]:
                # 计算 embedding
                item["embedding"] = self.encoder.encode(item["text"]).tolist()
                updated = True
        if updated:
            self._save()

    def retrieve_sections(self, query, mem_top_k=5, kb_top_k=4):
        """混合检索并分组返回：用户长期记忆 与 心理陪伴知识库。

        检索策略（双剑合璧）：
        - 语义路：embedding 余弦，负责同义改写（「睡不着」↔「失眠」）；
        - 关键词路：BM25，负责字面命中（术语、专名、罕见词）；
        - 两路归一化后加权融合（语义 0.65 / 关键词 0.35，可用环境变量调）。
        HYBRID_RETRIEVAL=0 时整体退回纯语义，便于 A/B 对比。

        危机旁路：命中自杀/自伤/暴力/性侵等信号时，不再依赖相似度排序，
        直接返回固定的即刻安全要点（见 crisis.py），知识库范例减到 2 条，
        避免「失眠」「焦虑」类语料挤占危机语料的位置。
        """
        query_vec = self.encoder.encode(query)
        crisis_cats = crisis.detect(query)

        # --- 条件记忆：混合召回（全局记忆无条件注入，不参与检索） ---
        cond_hits = self._cond_index.search(query, query_vec=query_vec, top_k=mem_top_k)
        memory_texts = (
            [m["text"] for m in self.memories if m["type"] == "global"]
            + [self._cond_items[i]["text"] for _, _, i in cond_hits]
        )

        # --- 知识库：混合召回 + 近重复过滤 ---
        if crisis_cats:
            return {
                "memories": memory_texts,
                "knowledge": [
                    self._crisis_items[i][1].get("text", "")
                    for _f, _s, i in self._crisis_index.search(
                        query, query_vec=query_vec, top_k=2
                    )
                ],
                "crisis": crisis.support(crisis_cats, query),
                "crisis_categories": crisis_cats,
            }

        # 多召回几条再过滤，防止去重后不足 kb_top_k
        hits = self._kb_index.search(query, query_vec=query_vec, top_k=kb_top_k * 4)
        picked = []  # [(text, normalized_vec)]
        for _fused, _sim, idx in hits:
            text = self.knowledge[idx].get("text", "")
            vec = self._kb_vectors[idx]
            # 近重复：与已选条目余弦 > 0.9 的只留分最高的一条
            if any(
                vec is not None and pv is not None and float(np.dot(vec, pv)) > 0.9
                for _, pv in picked
            ):
                continue
            picked.append((text, vec))
            if len(picked) >= kb_top_k:
                break

        return {
            "memories": memory_texts,
            "knowledge": [t for t, _ in picked],
            # 安全旁路文本（无命中为空串）；由提示词层单独成段，不混进「范例」
            "crisis": crisis.support(crisis_cats, query),
            "crisis_categories": crisis_cats,
        }

    def update_memory(self, user_input):
        # 评测/压测时设 MEMORY_WRITE=0，避免测试语料污染真实记忆库
        """从一轮用户输入里提取可长期保存的记忆，去重后写入。"""
        if os.getenv("MEMORY_WRITE", "1").strip().lower() in ("0", "false", "no", "off"):
            return "（评测模式，跳过记忆写入）"
        # 调用LLM裁判（需替换为真实调用）
        judge_results = self._call_llm_judge(user_input)
        if not judge_results:
            return "无新记忆"

        updated_count = 0
        for item in judge_results:
            new_text = item["content"]
            new_type = item["type"]
            new_vec = self.encoder.encode(new_text).tolist()

            # 去重与覆盖
            replaced = False
            for i, m in enumerate(self.memories):
                if m["type"] == new_type and self._cos_sim(new_vec, m["embedding"]) > self.threshold:
                    self.memories[i]["text"] = new_text
                    self.memories[i]["embedding"] = new_vec
                    if new_type == "conditional" and "trigger" in item:
                        self.memories[i]["trigger_keywords"] = item["trigger"].split(",")
                    replaced = True
                    updated_count += 1
                    break
            if not replaced:
                # 新增
                entry = {"id": str(uuid.uuid4()), "type": new_type, "text": new_text, "embedding": new_vec}
                if new_type == "conditional" and "trigger" in item:
                    entry["trigger_keywords"] = item["trigger"].split(",")
                self.memories.append(entry)
                updated_count += 1

        self._save()
        return f"已更新 {updated_count} 条记忆"

    def _call_llm_judge(self, text):
        """
        调用大模型判断用户输入是否需要记忆（当前供应商见 llm_config）。
        返回: list 或 None
        """
        # 设计“裁判”提示词
        system_prompt = """
        你是一个记忆管理助手。你的任务是根据用户的输入，提取所有需要长期记住的信息。

        判断规则：
        1. 如果输入包含需要长期记住的称呼、身份、偏好、规则、风格等通用信息，提取为 "global" 类型。
        2. 如果输入包含特定场景下的规则或偏好（例如指明做某件特定事情时，或根据上下文推断用户意指做当前这件事情时），提取为 "conditional" 类型。
        3. 如果没有任何需要记忆的信息，返回空数组 []。

        返回格式：一个 JSON 数组，每个元素是：
        - 通用信息：{"type": "global", "content": "提取出的内容"}
        - 场景信息：{"type": "conditional", "content": "提取出的内容", "trigger": "触发场景关键词，用逗号分隔"}

        请只返回 JSON 数组，不要有其他解释。

        """
        try:
            result_str = llm_chat_json(
                [
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": text},
                ],
                model=JUDGE_MODEL,
                temperature=0.1,
                max_tokens=1024,
            )
            result = json.loads(result_str)
            return self._normalize_judge_result(result)

        except Exception as e:
            print(f"调用 API 出错: {e}")
            return None

    @staticmethod
    def _normalize_judge_result(result):
        """把模型返回的各种 JSON 形状统一成 [{type, content, ...}] 列表。

        兼容：JSON 数组 / 单个对象 / {"memories": [...]} 之类的包装对象。
        """
        items = None
        if isinstance(result, list):
            items = result
        elif isinstance(result, dict):
            if "content" in result or "text" in result:
                items = [result]
            else:
                for key in ("memories", "data", "items", "results"):
                    if isinstance(result.get(key), list):
                        items = result[key]
                        break

        if not items:
            return None

        cleaned = []
        for item in items:
            if not isinstance(item, dict):
                continue
            content = item.get("content") or item.get("text")
            if not content:
                continue
            cleaned.append({
                "type": item.get("type", "global"),
                "content": content,
                "trigger": item.get("trigger", ""),
            })
        return cleaned or None

    def chat(self, user_input, history=None):
        """
        生成回复，自动注入记忆上下文。
        history: 可选，多轮对话的历史消息列表（OpenAI 格式）
        """
        # 1. 先更新记忆（基于当前输入）
        update_msg = self.update_memory(user_input)
        print(f"[记忆更新] {update_msg}")

        # 2. 检索相关上下文（记忆 + 知识库分开）
        sections = self.retrieve_sections(user_input)
        print(f"[检索到的记忆] {len(sections['memories'])} 条 | 知识库范例 {len(sections['knowledge'])} 条")

        # 3. 构建系统提示（与 server.py 的 _build_messages 保持一致的角色设定）
        memory_ctx = "\n".join(f"- {t}" for t in sections["memories"]) or "（暂无）"
        kb_ctx = "\n".join(f"- {t}" for t in sections["knowledge"]) or "（本话题暂无相关范例）"
        crisis_ctx = (sections.get("crisis") or "").strip()
        crisis_block = f"\n{crisis_ctx}\n" if crisis_ctx else ""
        inner_read = llm_config.assess(user_input, history=history, memory_ctx=memory_ctx)
        system_prompt = llm_config.identity_prompt() + f"""
【角色】
你是一位心理陪伴者，名字叫「{llm_config.ASSISTANT_NAME}」。你不是客服，也不是问答机器人——
你是一个认真想过才开口、有判断、有分量的人。

""" + llm_config.companion_style() + "\n" + voice.voice_guide() + f"""
{crisis_block}
【关于用户的长期记忆】
{memory_ctx}

【心理陪伴知识库·可借鉴的范例】（学它的洞察角度和推进方式，不要学句式；用自己的话重新说，不要照抄、不要提及知识库）
{kb_ctx}

""" + llm_config.hard_rules() + f"""

【这一轮的具体判断】（最后再看一遍，它管的是「这一轮」）
{inner_read or '（本轮无额外判断：按上面的通则自然回应即可。）'}
"""
        # 4. 构建消息列表
        messages = [{"role": "system", "content": system_prompt}]
        if history:
            messages.extend(history)
        messages.append({"role": "user", "content": user_input})

        # 5. 调用主模型
        try:
            return llm_chat(
                messages,
                model=CHAT_MODEL,
                temperature=0.7,
                max_tokens=2048,
            )
        except Exception as e:
            return f"[对话出错] {e}"


if __name__ == "__main__":
    agent = SmartMemoryAgent()
    print("🧠 智能记忆 Agent 已启动（" + llm_config.describe() + "）")
    print("输入 'exit' 退出。")
    history = []  # 用于多轮对话上下文

    while True:
        user_input = input("\n👤 你: ")
        if user_input.lower() in ["exit", "quit"]:
            print("👋 再见！")
            break

        reply = agent.chat(user_input, history)
        print(f"🤖 Agent: {reply}")

        # 将本轮对话加入历史（保持 OpenAI 格式）
        history.append({"role": "user", "content": user_input})
        history.append({"role": "assistant", "content": reply})
        # 为避免上下文过长，保留最近10轮（20条消息）
        if len(history) > 100:
            history = history[-100:]
