# -*- coding: utf-8 -*-
"""Smart Memory Agent 后端（FastAPI）。

大模型接入统一走 llm_config：默认豆包（火山方舟），
改 .env 里的 LLM_PROVIDER=deepseek 即可切回 DeepSeek。
"""

import os
import json
from concurrent.futures import ThreadPoolExecutor

import llm_config
from llm_config import chat as llm_chat
from llm_config import chat_json as llm_chat_json
import retrieval
from retrieval import HYBRID_ENABLED
import voice

# 国内下载 embedding 模型走镜像；.env 里的 HF_ENDPOINT 优先
os.environ.setdefault("HF_ENDPOINT", "https://hf-mirror.com")
os.environ["HF_HUB_DISABLE_SSL_VERIFY"] = "1"

from contextlib import asynccontextmanager
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from typing import Optional, List
import uuid

# 「记忆提取」「情绪分类」这两次辅助调用与主回复互不依赖，放线程池并行跑
_aux_pool = ThreadPoolExecutor(max_workers=4, thread_name_prefix="aux")

from json_memory_agent import (
    SmartMemoryAgent,
    PROVIDER,
    PROVIDER_LABEL,
    BASE_URL,
    CHAT_MODEL,
    JUDGE_MODEL,
    # 兼容旧代码里的名字
    DEEPSEEK_API_KEY,
    DEEPSEEK_BASE_URL,
    DEEPSEEK_CHAT_MODEL,
)

# 全局 agent 实例
agent: SmartMemoryAgent = None

@asynccontextmanager
async def lifespan(app: FastAPI):
    global agent
    agent = SmartMemoryAgent()
    print("SmartMemoryAgent 初始化完成")
    print("大模型配置：" + llm_config.describe())
    yield

app = FastAPI(title="Smart Memory Agent API", lifespan=lifespan)

_cors_origins = [
    o.strip() for o in os.getenv("CORS_ORIGINS", "").split(",") if o.strip()
] or ["*"]

app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# ============ 数据模型 ============

class ChatRequest(BaseModel):
    message: str
    history: Optional[List[dict]] = None

class ChatResponse(BaseModel):
    reply: str
    memory_update: str
    emotion: str = "neutral"

class MemoryUpdate(BaseModel):
    text: str
    trigger_keywords: Optional[List[str]] = None

class KnowledgeCreate(BaseModel):
    text: str

# ============ 情绪分类（驱动小猫喂食动画） ============

EMOTIONS = ("positive", "negative", "angry", "neutral")

def classify_emotion(text: str) -> str:
    """把用户消息分为 positive / negative / angry / neutral，失败时回退 neutral。"""
    import json as _json
    import re as _re
    try:
        s = llm_chat_json(
            [
                {"role": "system", "content": "你是情绪分类器，只输出 JSON，不要解释。"},
                {"role": "user", "content": (
                    '把这条消息的情绪分为四类之一：positive（开心、满足、平静等正面）、'
                    'negative（难过、焦虑、烦恼、委屈等负面但不含愤怒）、'
                    'angry（愤怒、暴躁、火大）、neutral（中性或无关）。'
                    '只输出 {"emotion":"分类"}\n\n消息：' + text
                )},
            ],
            model=CHAT_MODEL,
            temperature=0,
            max_tokens=64,
        )
        m = _re.search(r"\{.*\}", s, _re.S)
        emotion = _json.loads(m.group()).get("emotion", "neutral") if m else "neutral"
        return emotion if emotion in EMOTIONS else "neutral"
    except Exception as e:
        print(f"情绪分类失败: {e}")
        return "neutral"


# ============ 对话接口 ============

@app.get("/api/health")
async def health():
    return {
        "status": "ok",
        "provider": PROVIDER,
        "provider_label": PROVIDER_LABEL,
        "model": CHAT_MODEL,
        "judge_model": JUDGE_MODEL,
        "assistant_name": llm_config.ASSISTANT_NAME,
        "base_url": BASE_URL,
        "api_key_configured": llm_config.is_configured(),
        "retrieval": (
            f"hybrid(语义+BM25/{retrieval.FUSION.upper()})"
            if retrieval.HYBRID_ENABLED else "semantic-only"
        ),
        "deep_read": llm_config.DEEP_READ,
        "crisis_bypass": "regex(自杀/自伤/暴力/性侵)",
        "memories": len(agent.memories) if agent else 0,
        "knowledge": len(agent.knowledge) if agent else 0,
    }


def _build_messages(req: "ChatRequest"):
    """检索记忆/知识上下文并拼出完整的 messages。"""
    sections = agent.retrieve_sections(req.message)
    memory_ctx_raw = "\n".join(f"- {t}" for t in sections["memories"])
    memory_ctx = memory_ctx_raw or "（暂无）"
    kb_ctx = "\n".join(f"- {t}" for t in sections["knowledge"]) or "（本话题暂无相关范例，凭你的陪伴经验自然回应即可）"
    # 危机旁路：命中自杀/自伤/暴力/性侵信号时，固定安全要点单独成段（不走召回）
    crisis_ctx = (sections.get("crisis") or "").strip()
    crisis_block = f"{crisis_ctx}\n\n" if crisis_ctx else ""
    # 先做一次"治疗师督导式"的内部阅读（不输出给用户），让模型带着判断开口，
    # 而不是顺着表层话题接情绪、复述、反问。
    inner_read = llm_config.assess(
        req.message,
        history=req.history,
        memory_ctx=memory_ctx_raw,
    )
    # 身份声明放在最前面：否则模型被追问「你不是豆包吧」时会乱认身份（实测自称过 Kimi）
    system_prompt = llm_config.identity_prompt() + f"""【角色】
你是一位心理陪伴者，名字叫「{llm_config.ASSISTANT_NAME}」。你不是客服，也不是问答机器人——
你是一个认真想过才开口、有判断、有分量的人。用户愿意把心事说给你听，是因为你说的话能让他站稳一点。

""" + llm_config.companion_style() + "\n" + voice.voice_guide() + f"""
{crisis_block}【关于用户的长期记忆】（务必尊重这些事实，如称呼、身份、偏好）
{memory_ctx}

【心理陪伴知识库·可借鉴的范例】（与当前话题最相关的专业陪伴语料。学它的洞察角度和推进方式，不要学它的句式）
{kb_ctx}

""" + llm_config.hard_rules() + """
【其他通用要求】
1. 借鉴范例时，学它「从哪个角度切进去、往哪里推」，然后完全用自己的话重说一遍：不要照抄原文、不要罗列技巧名称、绝对不要出现「知识库 / 案例 / 咨询师 / 来访者」这类字眼。
2. 建议只给 1~2 条具体可做的小事，且必须满足硬规则 4（建议后置、等用户开口问）。
3. 不做诊断、不评判、不推荐药物。
4. 与当前话题无关的范例不要硬套；用户只是闲聊时，别硬凹深度，自然陪着说就好。
5. 长度按【说多少】那一节现场判断，不要默认写满。写完通读一遍，把最后一句总结性的话删掉，往往更好。
6. 少于 150 字就用一整段写完，不要用空行分段——空行会把三句话撑成一篇小作文。
""" + f"""
【这一轮的具体判断】（最后再看一遍，它管的是「这一轮」，与上面的通则冲突时以它为准）
{inner_read or '（本轮无额外判断：按上面的通则自然回应即可。）'}

【落笔前扫一眼】
这三类词出现就换掉：
- 「输 / 赢 / 低头 / 面子」——他的犹豫不是一场比赛。想安慰就说「就算他没回，也只是你想他了」。
- 「自尊 / 主动权 / 内耗 / 边界感 / 配得感」——这是文章里的词，不是他自己会说的话。
- 「你已经被……」「根本不是……的问题」——他要是问「我怎么没觉得」，你答不上来。
再看两个结构问题：
- 写到第三段就停下：前两段是不是已经说完了？第三段多半是又想说教，删掉更干净。
- 他没问「怎么办」，就不要给具体做法或话术（「你可以先……再跟他说……」）。说你的判断，然后停。
"""
    messages = [{"role": "system", "content": system_prompt}]
    if req.history:
        messages.extend(req.history)
    messages.append({"role": "user", "content": req.message})
    return messages


@app.post("/api/chat", response_model=ChatResponse)
async def chat_endpoint(req: ChatRequest):
    # 先更新记忆（这样本轮新记的内容也能参与检索）
    update_msg = agent.update_memory(req.message)
    # 检索上下文并生成回复（不再调用 agent.chat 避免双重 update_memory）
    messages = _build_messages(req)
    try:
        reply = llm_chat(
            messages,
            model=CHAT_MODEL,
            temperature=0.7,
            max_tokens=2048,
        )
    except Exception as e:
        reply = f"[对话出错] {e}"
    emotion = classify_emotion(req.message)
    return ChatResponse(reply=reply, memory_update=update_msg, emotion=emotion)


# ============ 流式对话（前端实际走这条） ============

def _sse(event: str, data: dict) -> str:
    """把一条消息打包成 SSE 帧。data 用单行 JSON，避免换行破坏分帧。"""
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


@app.post("/api/chat/stream")
def chat_stream_endpoint(req: ChatRequest):
    """流式对话：主回复边生成边推给前端，首字不用等整段回复。

    与 /api/chat 的区别：
    - 主回复走流式，第一个字生成出来就发给前端（实测 ~1s）
    - 「记忆提取」「情绪分类」丢线程池并行跑，结果在回复结束后补发
    这样总耗时从「三次串行相加」变成「取三者最大值」。
    """
    def gen():
        try:
            messages = _build_messages(req)
        except Exception as e:
            yield _sse("error", {"message": f"[初始化失败] {e}"})
            yield _sse("end", {})
            return

        # 先在后台并行启动两次辅助调用
        mem_future = _aux_pool.submit(agent.update_memory, req.message)
        emo_future = _aux_pool.submit(classify_emotion, req.message)

        got_reply = False
        try:
            for piece in llm_config.chat_stream(
                messages, model=CHAT_MODEL, temperature=0.7, max_tokens=2048
            ):
                got_reply = True
                yield _sse("delta", {"text": piece})
        except Exception as e:
            yield _sse("error", {"message": f"[对话出错] {e}"})

        yield _sse("reply_done", {"ok": got_reply})

        try:
            yield _sse("memory", {"memory_update": mem_future.result(timeout=60)})
        except Exception as e:
            print(f"记忆提取失败: {e}")
            yield _sse("memory", {"memory_update": "无新记忆"})

        try:
            yield _sse("emotion", {"emotion": emo_future.result(timeout=60)})
        except Exception as e:
            print(f"情绪分类失败: {e}")
            yield _sse("emotion", {"emotion": "neutral"})

        yield _sse("end", {})

    return StreamingResponse(
        gen(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )

# ============ 记忆管理接口 ============

@app.get("/api/memories")
async def get_memories():
    return [
        {
            "id": m.get("id", str(uuid.uuid4())),
            "type": m["type"],
            "text": m["text"],
            "trigger_keywords": m.get("trigger_keywords", []),
        }
        for m in agent.memories
    ]

@app.put("/api/memories/{memory_id}")
async def update_memory(memory_id: str, req: MemoryUpdate):
    for m in agent.memories:
        if m.get("id") == memory_id:
            m["text"] = req.text
            m["embedding"] = agent.encoder.encode(req.text).tolist()
            if req.trigger_keywords is not None and m["type"] == "conditional":
                m["trigger_keywords"] = req.trigger_keywords
            agent._save()
            return {"status": "ok", "id": memory_id}
    raise HTTPException(status_code=404, detail="记忆不存在")

@app.delete("/api/memories/{memory_id}")
async def delete_memory(memory_id: str):
    for i, m in enumerate(agent.memories):
        if m.get("id") == memory_id:
            agent.memories.pop(i)
            agent._save()
            return {"status": "ok"}
    raise HTTPException(status_code=404, detail="记忆不存在")

# ============ 知识库接口 ============

@app.get("/api/knowledge")
async def get_knowledge():
    return [
        {
            "id": k.get("id", str(uuid.uuid4())),
            "text": k["text"],
        }
        for k in agent.knowledge
    ]

@app.post("/api/knowledge")
async def add_knowledge(req: KnowledgeCreate):
    new_id = str(uuid.uuid4())
    entry = {
        "id": new_id,
        "text": req.text,
        "embedding": agent.encoder.encode(req.text).tolist(),
    }
    agent.knowledge.append(entry)
    agent._save()
    return {"status": "ok", "id": new_id}

@app.delete("/api/knowledge/{knowledge_id}")
async def delete_knowledge(knowledge_id: str):
    for i, k in enumerate(agent.knowledge):
        if k.get("id") == knowledge_id:
            agent.knowledge.pop(i)
            agent._save()
            return {"status": "ok"}
    raise HTTPException(status_code=404, detail="知识条目不存在")

# ============ 启动 ============

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(
        app,
        host=os.getenv("HOST", "0.0.0.0"),
        port=int(os.getenv("PORT", "8000")),
    )
