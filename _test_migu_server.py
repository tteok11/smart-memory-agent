"""migu_model_server 的本地联调测试（FAKE 模式，不需要 GPU）。"""

import json
import os

os.environ["MIGU_FAKE"] = "1"

from fastapi.testclient import TestClient

import migu_model_server as srv

client = TestClient(srv.app)
passed = failed = 0


def check(name, cond, detail=""):
    global passed, failed
    if cond:
        passed += 1
        print(f"[PASS] {name} {detail}")
    else:
        failed += 1
        print(f"[FAIL] {name} {detail}")


# 1 健康检查
r = client.get("/health")
check("health", r.status_code == 200 and r.json()["status"] == "ok", r.json())

# 2 模型列表
r = client.get("/v1/models")
check("models", r.status_code == 200 and r.json()["data"][0]["id"] == srv.SERVED_NAME)

# 3 非流式对话（默认返回纯文本）
r = client.post("/v1/chat/completions", json={
    "messages": [
        {"role": "system", "content": "你是小猫，说话要简短。"},
        {"role": "user", "content": "我最近好累"},
    ],
    "max_tokens": 256,
})
body = r.json()
content = body["choices"][0]["message"]["content"]
check("chat", r.status_code == 200 and content and "FAKE" in content, content[:40])
check("chat-usage", body["usage"]["total_tokens"] > 0, str(body["usage"]))

# 4 json_object 模式返回三字段
r = client.post("/v1/chat/completions", json={
    "messages": [{"role": "user", "content": "我最近好累"}],
    "response_format": {"type": "json_object"},
})
parsed = json.loads(r.json()["choices"][0]["message"]["content"])
check("json-mode", set(parsed) == {"emotion_label", "response_text", "user_profile"}, str(list(parsed)))

# 5 流式：应有多个 chunk 且以 [DONE] 结尾
with client.stream("POST", "/v1/chat/completions", json={
    "messages": [{"role": "user", "content": "你好"}],
    "stream": True,
}) as resp:
    lines = [ln for ln in resp.iter_lines() if ln]
chunks = [ln for ln in lines if ln.startswith("data: ") and "[DONE]" not in ln]
check("stream", len(chunks) >= 3 and lines[-1] == "data: [DONE]", f"chunks={len(chunks)}")
first = json.loads(chunks[0][6:])
check("stream-role", first["choices"][0]["delta"].get("role") == "assistant")

# 6 analyze 返回四字段，且非法枚举被过滤
r = client.post("/migu/analyze", json={"messages": [{"role": "user", "content": "我最近好累"}]})
data = r.json()
check("analyze-keys", set(data) == {"response_text", "emotion_label", "user_profile", "memory_refs"}, str(list(data)))
check("analyze-enum", data["emotion_label"] in srv.EMOTIONS, data["emotion_label"])
check("analyze-profile", data["user_profile"]["interests"] == ["study_exam"], str(data["user_profile"]))

# 7 消息压平：system 人设进 system，其余按 user/assistant 顺序拼
msgs = srv.to_training_messages([
    {"role": "system", "content": "你是小猫"},
    {"role": "user", "content": "你好"},
    {"role": "assistant", "content": "你好呀"},
    {"role": "user", "content": "今天好累"},
])
check("flatten-len", len(msgs) == 2, str(len(msgs)))
check("flatten-system", msgs[0]["role"] == "system" and "你是小猫" in msgs[0]["content"] and "情绪" in msgs[0]["content"])
check("flatten-user", msgs[1]["content"].count("\n") == 4 and "user: 今天好累" in msgs[1]["content"])

# 8 解析：截断 JSON 里仍能捞到 emotion / 非法枚举被清空
raw_cut = '{"emotion_label": "anxiety", "user_profile": {"interests": ["music", "bogus"]}, "response_text": "先别急'
norm = srv.normalize(srv.parse_output(raw_cut), raw_cut)
check("salvage", norm["emotion_label"] == "anxiety" and norm["user_profile"]["interests"] == ["music"], str(norm))

norm2 = srv.normalize({"emotion_label": "panic", "response_text": "嗯"}, "")
check("enum-clean", norm2["emotion_label"] == "", norm2["emotion_label"])

# 9 纯文本兜底
check("plain-text", srv.normalize({}, "我在这里陪你。")["response_text"] == "我在这里陪你。")

# 10 截断的 JSON 不能把原始 JSON 当回复吐出去
trunc = '{"emotion_label": "sadness", "user_profile": {}, "response_text": "我在'
n3 = srv.normalize(srv.parse_output(trunc), trunc)
check("no-json-leak", not n3["response_text"].lstrip().startswith("{"), repr(n3["response_text"]))
check("trunc-reply", n3["response_text"] == "我在", repr(n3["response_text"]))

print(f"\nRESULT: {passed} passed, {failed} failed")
raise SystemExit(0 if failed == 0 else 1)
