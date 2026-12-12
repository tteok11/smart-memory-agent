"""对后端做一次端到端验收：5 轮对话，测首字/总时长，检查回复是否漏 JSON、情绪是否回来。

不需要 GPU —— 假模型模式也能跑通，用于确认「链路没坏」；
接上真模型后跑同一份脚本，就能直接对比两个模式的首字延迟。

用法：
    python tools/check_agent.py
    python tools/check_agent.py --base http://127.0.0.1:8000 --turns 8
"""

from __future__ import annotations

import argparse
import json
import sys
import time
import urllib.error
import urllib.request
import uuid

TURNS = [
    ("我现在最怕的是今晚又睡不着，明天工作撑不住", "anxiety"),
    ("今天跟朋友吃了顿饭，好久没这么放松了", "relaxed"),
    ("算了，不想说了，说什么都没用", "helplessness"),
    ("谢谢你一直听我讲这些", "gratitude"),
    ("明天要交的东西还差一半，脑子有点乱", "anxiety"),
    ("我妈今天检查结果出来了，是良性的", "relaxed"),
    ("有时候觉得自己在这圈子里站不稳", "loneliness"),
    ("算了不聊了", "neutral"),
]

# 本机常配代理，localhost 请求必须绕开，否则会打到代理上
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def stream_chat(base: str, message: str, session: str, timeout: float = 120.0) -> dict:
    body = json.dumps({"message": message, "session_id": session}).encode("utf-8")
    req = urllib.request.Request(
        f"{base}/api/chat/stream", data=body,
        headers={"Content-Type": "application/json", "Accept": "text/event-stream"},
    )
    started = time.perf_counter()
    first = None
    reply, emotion, events = "", "", []

    with OPENER.open(req, timeout=timeout) as resp:
        event = None
        for raw in resp:
            line = raw.decode("utf-8", "replace").rstrip("\r\n")
            if line.startswith("event:"):
                event = line[6:].strip()
                events.append(event)
                continue
            if not line.startswith("data:"):
                continue
            payload = line[5:].strip()
            if event == "delta":
                try:
                    text = json.loads(payload).get("text", "")
                except json.JSONDecodeError:
                    text = ""
                if text and first is None:
                    first = time.perf_counter() - started
                reply += text
            elif event == "emotion":
                try:
                    emotion = json.loads(payload).get("emotion", "")
                except json.JSONDecodeError:
                    pass
    total = time.perf_counter() - started
    return {"reply": reply, "emotion": emotion, "first": first, "total": total, "events": events}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://127.0.0.1:8000")
    ap.add_argument("--turns", type=int, default=5)
    ap.add_argument("--timeout", type=float, default=120.0)
    args = ap.parse_args()

    base = args.base.rstrip("/")
    session = f"accept_{uuid.uuid4().hex[:8]}"
    turns = TURNS[: args.turns]

    print(f"目标 {base} | 会话 {session} | {len(turns)} 轮\n")
    header = f"{'#':<3}{'首字(s)':>9}{'总时长(s)':>11}{'情绪':>12}{'回复字数':>9}  状态"
    print(header)
    print("-" * len(header))

    failed = 0
    firsts, totals = [], []
    for idx, (message, expect) in enumerate(turns, start=1):
        try:
            res = stream_chat(base, message, session, args.timeout)
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            print(f"{idx:<3}{'-':>9}{'-':>11}{'-':>12}{'-':>9}  连接失败: {exc}")
            failed += 1
            continue

        problems = []
        if not res["reply"].strip():
            problems.append("空回复")
        if '{"' in res["reply"] or "user_profile" in res["reply"]:
            problems.append("JSON 泄漏")
        if not res["emotion"]:
            problems.append("缺情绪事件")
        if "reply_done" not in res["events"]:
            problems.append("缺 reply_done")

        first = res["first"] or res["total"]
        firsts.append(first)
        totals.append(res["total"])
        status = "OK" if not problems else " / ".join(problems)
        failed += 1 if problems else 0
        print(f"{idx:<3}{first:>9.2f}{res['total']:>11.2f}{res['emotion'] or '-':>12}"
              f"{len(res['reply']):>9}  {status}")

    print("-" * len(header))
    if firsts:
        print(f"平均首字 {sum(firsts) / len(firsts):.2f}s | "
              f"平均总时长 {sum(totals) / len(totals):.2f}s | "
              f"最长首字 {max(firsts):.2f}s")
    print("结论:", "全部通过" if failed == 0 else f"{failed} 轮有问题")
    sys.exit(0 if failed == 0 else 1)


if __name__ == "__main__":
    main()
