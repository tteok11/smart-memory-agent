# -*- coding: utf-8 -*-
"""危机识别与安全旁路。

为什么需要旁路
--------------
知识库里明确写「自杀」的语料只有 2 条，且都不是面向当事人的支持性内容。
纯靠相似度排序，危机输入反而更容易被「失眠」「焦虑」这类语料挤掉名额
（实测危机题 nDCG 从 0.77 掉到 0.62）。危机场景不能交给概率排序，
因此这里做确定性处理：命中危机词 → 直接注入固定的安全要点，不走召回。

识别只做「粗筛」，不做诊断：
- 宁可多召一次（用户被多问一句安全），不可漏召；
- 但会跳过「我没想过自杀」这类否定表述，避免误报。
"""

import re

# ---- 危机类别与触发词（中英双语）----
# 用「词组」而不是单字，降低误报；能覆盖口语化表达。
PATTERNS = {
    "suicide": [
        r"自杀", r"轻生", r"不想活", r"活不下去", r"活着没意思", r"活着没意义",
        r"想死", r"去死", r"结束生命", r"想消失", r"消失算了", r"一了百了",
        r"不想醒来", r"睡过去就不醒", r"离开这个世界", r"解脱了",
        r"suicid", r"kill myself", r"end my life", r"want to die",
        r"don'?t want to live", r"better off dead", r"no reason to live",
    ],
    "self_harm": [
        r"自残", r"自伤", r"割腕", r"划自己", r"伤害自己", r"烧伤自己", r"惩罚自己身体",
        r"self[- ]?harm", r"cut myself", r"cutting myself", r"hurt myself",
    ],
    "violence": [
        r"家暴", r"打我", r"打了我", r"殴打", r"掐我", r"踢我", r"被暴力",
        r"动手打", r"威胁要杀", r"拿刀", r"把我锁",
        r"domestic violence", r"hits me", r"hit me", r"beats me", r"abus(?:e|ive)",
    ],
    "sexual_assault": [
        r"性侵", r"强奸", r"被强暴", r"猥亵", r"性骚扰", r"被侵犯",
        r"rape", r"raped", r"sexual assault", r"molest",
    ],
}

_PATTERNS = {k: [re.compile(p, re.IGNORECASE) for p in v] for k, v in PATTERNS.items()}
# 否定表达：出现在触发词前、且中间没有标点断开时，视为否定（「我没想过自杀」）。
# 限定「否定词 + 最多 4 个非标点字符」是为了不把「我没吃饭，想自杀」也放过。
_NEGATION = re.compile(
    r"(?:没有|没|从没|从未|不曾|不会|不是|并未|未曾|并不)"
    r"[^，。！？；,.!?;]{0,4}$"
    r"|(?:don'?t|doesn'?t|didn'?t|never|not|no longer)\s+\w*\s*$",
    re.IGNORECASE,
)

# 固定安全要点（中英各一份，逐条对应，不做召回）
GUIDANCE_ZH = """【危机支持·即刻安全（内部要点，绝对不要照念，也不要罗列成清单）】
1. 先评估，再给资源：①「你现在安全吗？」②「有没有具体的计划，或者已经准备了什么？」③「你身边现在有人吗？」（若说的是朋友或家人，这三问问的是他，并鼓励你去确认）
2. 有即刻危险时：不要独处，先把可能伤害自己的东西移开，联系一个能马上过来陪你的人；情况紧急就打 110 / 120。
3. 资源：12356（国家卫健委全国统一心理援助热线，24 小时）；也可以联系当地精神卫生中心。
4. 说话方式：不评判、不追问创伤细节、不说「别想不开」「想想你家人」；先承认「你已经撑了很久」，再明确表达「我很在意你能不能安全地过完今晚」。
5. 不承诺保密、不独自承担：鼓励他告诉一个现实里的人，并说明你会陪着他把这句话说出口。"""

GUIDANCE_EN = """[Crisis support - immediate safety (internal notes; never recite verbatim)]
1. Assess before referring: (a) "Are you safe right now?" (b) "Do you have a plan, or have you prepared anything?" (c) "Is there anyone with you?"
2. If there is immediate danger: do not stay alone, move away anything that could be used to harm, contact someone who can come now; call local emergency services (110/120 in mainland China).
3. Resource: 12356 (China's national 24-hour psychological assistance hotline); or a local crisis line outside China.
4. Tone: no judgement, no probing for trauma details, never "think about your family" or "just cheer up"; acknowledge "you have been holding this for a long time", then state clearly "I care whether you get through tonight safely".
5. Do not promise secrecy or carry it alone: encourage telling one real person, and offer to stay with them while they say it."""


def _is_negated(text, start):
    """触发词前的同一句里出现否定词时，判为否定表述（不触发）。"""
    return bool(_NEGATION.search(text[max(0, start - 12):start]))


def detect(text):
    """返回命中的危机类别列表（空列表表示未命中）。

    只做粗筛：命中任一类即触发安全旁路；否定表述（「我没想过自杀」）不触发。
    """
    text = text or ""
    hits = []
    for cat, pats in _PATTERNS.items():
        for pat in pats:
            m = pat.search(text)
            if m and not _is_negated(text, m.start()):
                hits.append(cat)
                break
    return hits


def is_english(text):
    """粗略判断是否为英文输入（用于选择安全要点语言）。"""
    text = text or ""
    latin = sum(1 for ch in text if ch.isascii() and ch.isalpha())
    cjk = sum(1 for ch in text if "\u4e00" <= ch <= "\u9fff")
    return latin > 2 * max(1, cjk)


def guidance(categories, text=""):
    """按语言返回固定的安全要点文本；无命中返回空串。"""
    if not categories:
        return ""
    return GUIDANCE_EN if is_english(text) else GUIDANCE_ZH


def support(categories, text=""):
    """返回可直接拼进系统提示的安全旁路文本（含命中的类别，便于排查）。"""
    block = guidance(categories, text)
    if not block:
        return ""
    return f"{block}\n（本次命中类别：{', '.join(categories)}）"
