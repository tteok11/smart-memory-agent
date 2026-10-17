# -*- coding: utf-8 -*-
"""多轮探针：看第二轮会不会「重复上一轮的判断」，以及长度会不会跟着他的状态缩。

用法：python eval/multiturn_probe.py
"""

import json
import urllib.request

API = "http://127.0.0.1:8000/api/chat"


def ask(msg, history):
    body = json.dumps({"message": msg, "history": history}).encode("utf-8")
    req = urllib.request.Request(
        API, data=body, headers={"Content-Type": "application/json"}
    )
    with urllib.request.urlopen(req, timeout=180) as resp:
        return json.loads(resp.read().decode("utf-8"))["reply"]


def run(title, turns):
    print(f"\n========== {title} ==========")
    history = []
    for msg in turns:
        reply = ask(msg, history)
        print(f"\n用户：{msg}")
        print(f"回复（{len(reply)} 字 / {len([p for p in reply.split(chr(10)) if p.strip()])} 段）：{reply}")
        history.append({"role": "user", "content": msg})
        history.append({"role": "assistant", "content": reply})


if __name__ == "__main__":
    # 第一轮给一点分量，第二轮他明显没力气了 —— 看会不会硬塞第二轮大道理
    run("同一件事，三轮里他在往下掉", [
        "我跟了三年的项目，昨天开会直接被砍了。我在会上什么也没说，回来在楼下坐了半小时。",
        "嗯。反正也没办法了。",
        "你说我是不是该换个方向了？",
    ])
