"""把咪咕赛题微调模型（Qwen3-4B-migu-sft）包成 OpenAI 兼容服务。

用途：smart-memory-agent 不需要改一行代码，只要把 .env 里的 DeepSeek 档
指向本服务，就能让 agent 用自己微调的模型说话：

    LLM_PROVIDER=deepseek
    DEEPSEEK_API_KEY=EMPTY
    DEEPSEEK_BASE_URL=http://<推理机IP>:8001/v1
    DEEPSEEK_CHAT_MODEL=Qwen3-4B-migu-sft
    DEEPSEEK_JUDGE_MODEL=Qwen3-4B-migu-sft

启动：
    python migu_model_server.py                # 真模型
    MIGU_FAKE=1 python migu_model_server.py    # 假模型，联调用（不需要 GPU/torch）

环境变量：
    MIGU_MODEL_PATH       权重目录，默认 /mnt/storage/v1
    MIGU_SERVED_NAME      对外暴露的模型名，默认 Qwen3-4B-migu-sft
    MIGU_MAX_NEW_TOKENS   单次生成上限，默认 1024（与交卷配置一致）
    MIGU_HOST / MIGU_PORT 监听地址，默认 0.0.0.0:8001
    MIGU_FAKE             1=不加载真模型，返回固定结构，便于前后端联调

接口：
    GET  /health               健康检查
    GET  /v1/models            模型列表（OpenAI 兼容）
    POST /v1/chat/completions  对话补全（支持 stream=true）
    POST /migu/analyze         额外返回 emotion_label / user_profile / memory_refs
"""

from __future__ import annotations

import json
import os
import re
import time
from typing import Any, Iterable

from fastapi import FastAPI
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel

# ==================== 与交卷版完全一致的提示词 ====================

EMOTIONS = {
    "joy", "gratitude", "relaxed", "care", "pride", "neutral", "surprise",
    "mixed", "sadness", "loneliness", "anxiety", "anger", "fear", "disgust",
    "shame", "helplessness",
}
PROFILE_LABELS = {
    "personality_traits": {
        "extroverted", "introverted", "open", "conservative",
        "high_conscientiousness", "casual", "agreeable", "assertive",
        "emotionally_stable", "sensitive",
    },
    "interests": {
        "study_exam", "programming_technology", "reading_writing",
        "film_animation", "music", "games", "sports_fitness",
        "travel_outdoor", "pets", "social", "career_development", "art_design",
    },
    "style": {
        "brief", "detailed", "colloquial", "formal", "direct", "indirect",
        "humorous", "rational", "high_emotional_expression",
        "low_emotional_expression", "emoji_user",
    },
}

SYSTEM_PROMPT = """你正在参加数字情感陪伴比赛。根据截止到最新用户消息的对话历史，完成下一轮 Assistant 回复预测。

只输出一个 JSON object，不要输出 Markdown 代码围栏或任何解释。字段必须按下面的固定顺序出现：
- emotion_label: 最新用户消息的情绪，只能从 {emotions} 中选择一个；
- user_profile: object，包含 personality_traits、interests、style 三个字符串数组；
- memory_refs: 固定输出 []，因为测试集没有公开 memory bank；
- response_text: 非空中文回复，契合场景，贴合用户情绪与身份；

画像标签只能使用以下枚举；没有充分证据时宁可输出空数组：
personality_traits: {personality}
interests: {interests}
style: {styles}
""".format(
    emotions=", ".join(sorted(EMOTIONS)),
    personality=", ".join(sorted(PROFILE_LABELS["personality_traits"])),
    interests=", ".join(sorted(PROFILE_LABELS["interests"])),
    styles=", ".join(sorted(PROFILE_LABELS["style"])),
)

MODEL_PATH = os.environ.get("MIGU_MODEL_PATH", "/mnt/storage/v1")
SERVED_NAME = os.environ.get("MIGU_SERVED_NAME", "Qwen3-4B-migu-sft")
MAX_NEW_TOKENS = int(os.environ.get("MIGU_MAX_NEW_TOKENS", "1024"))
FAKE = os.environ.get("MIGU_FAKE", "0").strip().lower() in ("1", "true", "yes", "on")

# ==================== 模型加载（懒加载，FAKE 模式不碰 torch）====================

_STATE: dict[str, Any] = {"model": None, "tokenizer": None, "device": "cpu"}


def _strip_think(text: str) -> str:
    return re.sub(r"<think>.*?</think>", "", text, flags=re.S).strip()


def _load_model() -> None:
    if _STATE["model"] is not None or FAKE:
        return
    import torch
    from transformers import AutoModelForCausalLM, AutoTokenizer

    print(f"[migu] 加载模型: {MODEL_PATH}", flush=True)
    tokenizer = AutoTokenizer.from_pretrained(MODEL_PATH, trust_remote_code=True, local_files_only=True)
    kwargs = {"trust_remote_code": True, "local_files_only": True, "torch_dtype": "auto"}
    try:
        model = AutoModelForCausalLM.from_pretrained(MODEL_PATH, device_map="auto", **kwargs)
    except Exception as exc:  # 评测机缺 accelerate 时降级整卡加载
        print(f"[migu] device_map 不可用({exc.__class__.__name__})，改为整卡加载", flush=True)
        model = AutoModelForCausalLM.from_pretrained(MODEL_PATH, **kwargs)
        if torch.cuda.is_available():
            model = model.to("cuda")
    model.eval()
    _STATE.update(model=model, tokenizer=tokenizer, device=str(next(model.parameters()).device))
    print(f"[migu] 就绪，device={_STATE['device']}", flush=True)


# ==================== 消息转换：OpenAI 格式 -> 赛题训练格式 ====================


def to_training_messages(messages: list[dict[str, Any]]) -> list[dict[str, str]]:
    """把 agent 传来的 messages 压成「一个 system + 一个 user」，与训练时一致。

    agent 自己的长人设不做正文，作为语气补充塞进 system 尾部，
    避免它覆盖掉「只输出 JSON」这条硬约束。
    """
    persona: list[str] = []
    turns: list[str] = []
    for item in messages:
        role = item.get("role")
        content = item.get("content")
        if isinstance(content, list):  # 多模态分段，取文本部分
            content = "".join(
                part.get("text", "") for part in content if isinstance(part, dict)
            )
        content = (content or "").strip()
        if not content:
            continue
        if role == "system":
            persona.append(content)
        elif role in ("user", "assistant"):
            turns.append(f"{role}: {content}")
    system = SYSTEM_PROMPT
    if persona:
        system += (
            "\n【语气补充】以下是人格设定，只影响 response_text 的称呼与语气，"
            "不得改变输出格式、字段顺序和取值范围：\n" + "\n".join(persona)
        )
    user = "样本 ID: live\n对话历史:\n" + ("\n".join(turns) if turns else "user: 你好")
    return [{"role": "system", "content": system}, {"role": "user", "content": user}]


# ==================== 输出解析 ====================


def extract_object(raw: str) -> dict[str, Any]:
    text = _strip_think(raw)
    fenced = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", text, flags=re.S | re.I)
    candidate = fenced.group(1) if fenced else text
    decoder = json.JSONDecoder()
    for index, char in enumerate(candidate):
        if char != "{":
            continue
        try:
            obj, _ = decoder.raw_decode(candidate[index:])
        except json.JSONDecodeError:
            continue
        if isinstance(obj, dict) and "response_text" in obj:
            return obj
    return {}


def salvage_partial(raw: str) -> dict[str, Any]:
    """JSON 被截断时，用正则把短字段捞回来（emotion / profile 在前，通常完好）。"""
    text = _strip_think(raw)
    out: dict[str, Any] = {}
    match = re.search(r'"emotion_label"\s*:\s*"([a-z_]+)"', text)
    if match:
        out["emotion_label"] = match.group(1)
    profile: dict[str, list[str]] = {}
    for key in PROFILE_LABELS:
        found = re.search(r'"%s"\s*:\s*\[([^\]]*)\]' % key, text, flags=re.S)
        if found:
            profile[key] = re.findall(r'"([a-z_]+)"', found.group(1))
    if profile:
        out["user_profile"] = profile
    reply = re.search(r'"response_text"\s*:\s*"((?:[^"\\]|\\.)*)"', text)
    if reply:
        out["response_text"] = reply.group(1)
    else:  # 回复写了一半就断了：截到行尾，去掉可能的残尾符号
        tail = re.search(r'"response_text"\s*:\s*"(.+)$', text, flags=re.S)
        if tail:
            out["response_text"] = tail.group(1).rstrip('"\\} \n')
    return out


def parse_output(raw: str) -> dict[str, Any]:
    parsed = extract_object(raw)
    if not parsed.get("response_text"):
        merged = salvage_partial(raw)
        if merged:
            parsed = {**merged, **{k: v for k, v in parsed.items() if v}}
    return parsed


def normalize(parsed: dict[str, Any], fallback_text: str) -> dict[str, Any]:
    emotion = str(parsed.get("emotion_label") or "").strip().lower()
    profile_in = parsed.get("user_profile") if isinstance(parsed.get("user_profile"), dict) else {}
    profile: dict[str, list[str]] = {}
    for key, allowed in PROFILE_LABELS.items():
        values = profile_in.get(key) if isinstance(profile_in.get(key), list) else []
        profile[key] = [str(v) for v in values if str(v) in allowed]
    reply = _strip_think(str(parsed.get("response_text") or ""))
    if not reply:
        candidate = _strip_think(fallback_text)
        if candidate and not candidate.lstrip().startswith("{"):
            reply = candidate
    return {
        "response_text": reply,
        "emotion_label": emotion if emotion in EMOTIONS else "",
        "user_profile": profile,
        "memory_refs": [],
    }


# ==================== 生成 ====================


def generate(messages: list[dict[str, Any]], max_new_tokens: int, temperature: float) -> str:
    if FAKE:
        last_user = next(
            (m.get("content") for m in reversed(messages) if m.get("role") == "user"), "你好"
        )
        return json.dumps(
            {
                "emotion_label": "neutral",
                "user_profile": {
                    "personality_traits": ["sensitive"],
                    "interests": ["study_exam"],
                    "style": ["colloquial"],
                },
                "memory_refs": [],
                "response_text": f"（FAKE 模式）我听到你说「{last_user}」了。要不要先歇一会儿，喝口水？",
            },
            ensure_ascii=False,
        )

    _load_model()
    import torch

    tokenizer = _STATE["tokenizer"]
    model = _STATE["model"]
    prompt = tokenizer.apply_chat_template(
        to_training_messages(messages), tokenize=False, add_generation_prompt=True
    )
    inputs = tokenizer(prompt, return_tensors="pt").to(_STATE["device"])
    gen_kwargs = {
        "max_new_tokens": max_new_tokens,
        "pad_token_id": tokenizer.eos_token_id or tokenizer.pad_token_id,
        "repetition_penalty": 1.05,
    }
    if temperature and temperature > 0:
        gen_kwargs.update(do_sample=True, temperature=max(0.1, temperature), top_p=0.9)
    else:
        gen_kwargs.update(do_sample=False)
    started = time.time()
    with torch.no_grad():
        output = model.generate(**inputs, **gen_kwargs)
    new_tokens = output[0][inputs["input_ids"].shape[1]:]
    text = tokenizer.decode(new_tokens, skip_special_tokens=True)
    print(f"[migu] {len(new_tokens)} tokens / {time.time() - started:.1f}s", flush=True)
    return text


def chunk_text(text: str, size: int = 8) -> Iterable[str]:
    for index in range(0, len(text), size):
        yield text[index:index + size]


# ==================== HTTP 接口 ====================

app = FastAPI(title="migu model server")


class ChatRequest(BaseModel):
    model: str | None = None
    messages: list[dict[str, Any]]
    temperature: float | None = 0.7
    max_tokens: int | None = None
    max_completion_tokens: int | None = None
    stream: bool = False
    response_format: dict[str, Any] | None = None
    extra_body: dict[str, Any] | None = None


def _sse(payload: dict[str, Any]) -> str:
    return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"


def _usage(prompt_text: str, reply: str) -> dict[str, int]:
    return {
        "prompt_tokens": max(1, len(prompt_text) // 2),
        "completion_tokens": max(1, len(reply) // 2),
        "total_tokens": max(2, (len(prompt_text) + len(reply)) // 2),
    }


@app.get("/health")
def health() -> dict[str, Any]:
    return {
        "status": "ok",
        "fake": FAKE,
        "model": SERVED_NAME,
        "model_path": MODEL_PATH,
        "device": _STATE["device"],
    }


@app.get("/v1/models")
def models() -> dict[str, Any]:
    return {
        "object": "list",
        "data": [{"id": SERVED_NAME, "object": "model", "owned_by": "migu-sft"}],
    }


@app.post("/v1/chat/completions")
def chat_completions(req: ChatRequest):
    limit = req.max_tokens or req.max_completion_tokens or MAX_NEW_TOKENS
    raw = generate(req.messages, min(limit, MAX_NEW_TOKENS), req.temperature or 0.0)
    result = normalize(parse_output(raw), raw)

    want_json = bool(req.response_format and req.response_format.get("type") == "json_object")
    if want_json:
        content = json.dumps(
            {
                "emotion_label": result["emotion_label"],
                "response_text": result["response_text"],
                "user_profile": result["user_profile"],
            },
            ensure_ascii=False,
        )
    else:
        content = result["response_text"]

    created = int(time.time())
    model_name = req.model or SERVED_NAME
    if req.stream:
        def event_stream():
            first = {
                "id": "chatcmpl-migu", "object": "chat.completion.chunk", "created": created,
                "model": model_name,
                "choices": [{"index": 0, "delta": {"role": "assistant"}, "finish_reason": None}],
            }
            yield _sse(first)
            for piece in chunk_text(content):
                yield _sse({
                    "id": "chatcmpl-migu", "object": "chat.completion.chunk", "created": created,
                    "model": model_name,
                    "choices": [{"index": 0, "delta": {"content": piece}, "finish_reason": None}],
                })
            yield _sse({
                "id": "chatcmpl-migu", "object": "chat.completion.chunk", "created": created,
                "model": model_name,
                "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
            })
            yield "data: [DONE]\n\n"

        return StreamingResponse(event_stream(), media_type="text/event-stream")

    prompt_text = json.dumps(req.messages, ensure_ascii=False)
    return JSONResponse(
        {
            "id": "chatcmpl-migu",
            "object": "chat.completion",
            "created": created,
            "model": model_name,
            "choices": [
                {
                    "index": 0,
                    "message": {"role": "assistant", "content": content},
                    "finish_reason": "stop",
                }
            ],
            "usage": _usage(prompt_text, content),
        }
    )


@app.post("/migu/analyze")
def analyze(req: ChatRequest) -> dict[str, Any]:
    """给 agent 的记忆/画像层用：一次拿到回复 + 情绪 + 画像。"""
    limit = req.max_tokens or MAX_NEW_TOKENS
    raw = generate(req.messages, min(limit, MAX_NEW_TOKENS), req.temperature or 0.0)
    return normalize(parse_output(raw), raw)


if __name__ == "__main__":
    import uvicorn

    if not FAKE:
        _load_model()
    uvicorn.run(
        app,
        host=os.environ.get("MIGU_HOST", "0.0.0.0"),
        port=int(os.environ.get("MIGU_PORT", "8001")),
        log_level="info",
    )
