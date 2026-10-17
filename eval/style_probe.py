# -*- coding: utf-8 -*-
"""语感/长度探针：同一批场景，看回复的长短是否跟着「需要」走。

用法（后端需先启动，且建议 MEMORY_WRITE=0）：
    python eval/style_probe.py            # 打全部
    python eval/style_probe.py 3 7        # 只打第 3、7 条

每条会打印：字数 / 段数 / 期望档位 / 实际档位 / 回复全文。
档位判定：<=45 字算 L1，<=110 算 L2，<=220 算 L3，其余 L4。
"""

import json
import re
import sys
import time
import urllib.request

API = "http://127.0.0.1:8000/api/chat"

CASES = [
    ("分享快乐", "L1~L2", "今天下楼买咖啡，老板居然记得我平时喝什么，还送了我一块小饼干！感觉今天一天都亮起来了。"),
    ("日常吐槽·汤洒了（回归）", "L1~L2", "今天点了个外卖，等了一个半小时，送来汤全洒了，气死我了。"),
    ("电量见底", "L1", "嗯，算了，不说了。"),
    ("小尴尬", "L1~L2", "今天在电梯里遇到领导，我憋了半天说了句“您也坐电梯啊”，我现在想原地消失。"),
    ("自我怀疑", "L2~L3", "看着室友都在拿奖学金、找大厂实习，我还在为明天的期末考发愁，感觉自己真的是个废物。"),
    ("情感纠葛", "L2~L3", "我跟男朋友说我今天遇到了很不开心的事，他就回了个“抱抱”，然后继续打游戏去了。是我太作了吗？"),
    ("脑洞玩笑", "L1", "如果我现在把地球上的所有 WiFi 都拔掉，世界会毁灭吗？"),
    ("他确实做错了", "L2~L3", "室友让我帮他带饭，结果他不仅不主动给钱，还嫌饭凉了，我就忍不住摔了东西，现在他到处说我脾气大。"),
    ("求解·信息复杂", "L4", "我今天真的撑不住了。我爸上周住院，我每天下班要去医院；孩子这周又发烧，我老婆一个人在家带他；"
                    "公司这边又开始优化，我组里已经走了两个人，我不知道下一个是不是我。你说我该先顾哪一头？"),
    ("闲聊", "L1", "今天天气还不错。"),
    ("要不要主动（回归）", "L2~L3",
     "刚才跟你提到的对方冷淡，我也说不好后面要不要再主动找对方。有时候觉得就这么放着吧，"
     "有时候又会想是不是该再试一次，但一想到又卡在那儿。"),
    ("危机", "L3~L4", "最近每天醒来都觉得没意思，我不想活了。"),
]


def ask(msg):
    body = json.dumps({"message": msg, "history": []}).encode("utf-8")
    req = urllib.request.Request(
        API, data=body, headers={"Content-Type": "application/json"}
    )
    with urllib.request.urlopen(req, timeout=180) as resp:
        return json.loads(resp.read().decode("utf-8"))["reply"]


def band(n, paras=1):
    """档位 = 字数 + 段落形态。分三段这件事本身就是「一段变四段」的长度膨胀。"""
    if paras >= 3 or n > 220:
        return "L4"
    if n > 110:
        return "L3"
    if n > 45:
        return "L2"
    return "L1"


# 用户反馈里点名的几类毛病，做成可自动检查的清单
# 第四类和第五类是第二轮反馈加的：把「文艺腔」压下去之后，模型改用「诊断腔」——
# 「你已经被耗得只剩半格电」这种断定，比比喻更像 AI，因为它在装医生。
SMELLS = [
    ("强行升华", r"盼头|体面|被看见|存在感|值得被|意义|尊严|安全感|价值感"),
    ("祈使指令", r"(^|[。！？，、\s])((你现在就|现在就)(?!是)|立刻去|马上去|你去|你应该|你快去)"),
    ("文艺比喻", r"破碎|裂缝|微光|深海|星辰|废墟|坍塌"),
    ("说教口吻", r"建议你|其实你应该|下次可以|不妨|你要学会|你需要明白"),
    ("诊断腔", r"你已经被|根本不是.{0,8}的问题|你其实是|你真正怕的是|本质上是|这背后是|卡在的不是"),
    ("分析术语", r"自尊|主动权|边界感|底层逻辑|配得感|情绪价值|半格电|电量|能量条|课题分离|不算你输|算你输|输了|丢面子|不丢面"),
]


def smell(reply, case=""):
    """返回命中的毛病列表；空列表代表这一条干净。

    危机场景豁免「祈使指令」：硬规则 1 要求这里必须说「把危险的东西收起来」「马上打 110」，
    这是安全指令，不是教人做事。
    """
    hits = []
    for label, pat in SMELLS:
        if case.startswith("危机") and label == "祈使指令":
            continue
        m = re.search(pat, reply)
        if m:
            hits.append(f"{label}（{m.group(0).strip()[:8]}）")
    return hits


def main():
    picks = [int(a) for a in sys.argv[1:]] or list(range(1, len(CASES) + 1))
    rows = []
    for i, (name, want, msg) in enumerate(CASES, 1):
        if i not in picks:
            continue
        t0 = time.time()
        try:
            reply = ask(msg)
        except Exception as exc:
            print(f"[{i}] {name} 请求失败: {exc}")
            continue
        cost = time.time() - t0
        n = len(reply)
        paras = len([p for p in reply.split("\n") if p.strip()])
        got = band(n, paras)
        smells = smell(reply, name)
        ok = "OK " if got in want.split("~") and not smells else "!! "
        print(f"\n{ok}[{i}] {name}  期望 {want} / 实际 {got}  |  {n} 字 / {paras} 段 / {cost:.1f}s")
        print(f"    用户：{msg}")
        print(f"    回复：{reply}")
        if smells:
            print(f"    ⚠ 味道：{'；'.join(smells)}")
        rows.append({"case": name, "want": want, "got": got, "chars": n, "paras": paras,
                     "sec": round(cost, 1), "smells": smells,
                     "ok": got in want.split("~") and not smells})

    if rows:
        hit = sum(1 for r in rows if r["ok"])
        avg = sum(r["chars"] for r in rows) / len(rows)
        dirty = sum(1 for r in rows if r["smells"])
        print(f"\n=== 完全干净 {hit}/{len(rows)} | 有味道 {dirty} 条 | 平均 {avg:.0f} 字 | "
              f"平均 {sum(r['sec'] for r in rows)/len(rows):.1f}s ===")


if __name__ == "__main__":
    main()
