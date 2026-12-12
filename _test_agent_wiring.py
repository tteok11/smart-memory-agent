"""端到端联调：让 agent 的 llm_config 直接打我们自己的模型服务。

不改 llm_config.py 一行代码——只把 .env 里 DeepSeek 那一档的 base_url
指到本地服务即可（供应商名字叫 DeepSeek，实际请求发给我们自己的 4B）。
"""

import os
import subprocess
import sys
import time

import httpx

PORT = 8011
BASE = f"http://127.0.0.1:{PORT}"

proc = subprocess.Popen(
    [sys.executable, "migu_model_server.py"],
    env={**os.environ, "MIGU_FAKE": "1", "MIGU_PORT": str(PORT)},
    stdout=subprocess.DEVNULL,
    stderr=subprocess.STDOUT,
)

passed = failed = 0


def check(name, cond, detail=""):
    global passed, failed
    if cond:
        passed += 1
        print(f"[PASS] {name} {detail}")
    else:
        failed += 1
        print(f"[FAIL] {name} {detail}")


try:
    ready = False
    for _ in range(60):
        try:
            if httpx.get(f"{BASE}/health", timeout=1.0).status_code == 200:
                ready = True
                break
        except Exception:
            time.sleep(0.2)
    check("server-up", ready, BASE)

    os.environ.update(
        LLM_PROVIDER="deepseek",
        DEEPSEEK_API_KEY="EMPTY",
        DEEPSEEK_BASE_URL=f"{BASE}/v1",
        DEEPSEEK_CHAT_MODEL="Qwen3-4B-migu-sft",
        DEEPSEEK_JUDGE_MODEL="Qwen3-4B-migu-sft",
    )

    import llm_config

    check("provider", llm_config.BASE_URL == f"{BASE}/v1" and llm_config.CHAT_MODEL == "Qwen3-4B-migu-sft",
          f"{llm_config.PROVIDER_LABEL} -> {llm_config.BASE_URL}")

    reply = llm_config.chat([
        {"role": "system", "content": "你是小猫，语气温柔，称呼对方为「你」。"},
        {"role": "user", "content": "我今天面试挂了，感觉自己一无是处"},
    ])
    check("agent-chat", bool(reply) and "{" not in reply, reply[:50])

    raw = llm_config.chat_json([{"role": "user", "content": "我今天面试挂了"}])
    check("agent-chat_json", raw.lstrip().startswith("{"), raw[:60])

    chunks = list(llm_config.chat_stream([{"role": "user", "content": "你好呀"}]))
    joined = "".join(chunks)
    check("agent-stream", len(chunks) >= 2 and bool(joined.strip()), f"chunks={len(chunks)}")

    print(f"\nRESULT: {passed} passed, {failed} failed")
finally:
    proc.terminate()
    try:
        proc.wait(timeout=5)
    except Exception:
        proc.kill()

raise SystemExit(0 if failed == 0 else 1)
