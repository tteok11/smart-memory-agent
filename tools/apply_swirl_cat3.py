# -*- coding: utf-8 -*-
"""
瑞士卷配色 v3 —— 在 v2（按色相连续插值）基础上，去掉脑门的棕色菱形斑。

做法：
  1. 用与原图一致的橙色掩码（H<26 & S>80）做连通域分析；
  2. 按重心相对位置挑出「脑门菱形斑」（rel x∈[0.42,0.66]、rel y∈[0.25,0.52]，
     三帧贴图位置几乎完全一致：bbox≈(1022,976) 90x279）；
  3. 把该区域用周边粉色 inpaint 填平（保留额头原本的明暗过渡），边缘羽化，
     这样棕色斑消失、额头和身体一样是渐变粉。
耳朵尖、尾尖的棕色保持不变（它们才是配色里的「棕」）。
"""
import numpy as np
import cv2
from PIL import Image

SRC = [
    ('eval/orig_cat/cat_idle.png', 'frontend/public/assets/cat_idle.png'),
    ('eval/orig_cat/cat_chew_1.png', 'frontend/public/assets/cat_chew_1.png'),
    ('eval/orig_cat/cat_chew_2.png', 'frontend/public/assets/cat_chew_2.png'),
]

# 粉：更亮、更淡（S 0.85 倍、V 1.1 倍于上一版）
PINK_H, PINK_S_K, PINK_V_K = 172, 77 / 75.3 * 0.85, 1.06 * 1.10
# 棕：按瑞士卷巧克力校准
BROWN_H, BROWN_S_K, BROWN_V_K = 10, 115 / 97.8, 0.62


def smoothstep(x):
    x = np.clip(x, 0, 1)
    return x * x * (3 - 2 * x)


def forehead_mask(rgb, a):
    """返回脑门菱形斑的掩码（uint8 0/255）。"""
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV).astype(np.float32)
    H, S, V = hsv[..., 0], hsv[..., 1], hsv[..., 2]
    m = ((H < 26) & (S > 80) & (V > 60) & (a > 100)).astype(np.uint8)
    m = cv2.morphologyEx(m, cv2.MORPH_CLOSE, np.ones((7, 7), np.uint8))
    n, lab, stats, cent = cv2.connectedComponentsWithStats(m, 8)

    ys, xs = np.where(a > 10)
    x0, y0 = xs.min(), ys.min()
    W = xs.max() - x0 + 1
    Hh = ys.max() - y0 + 1

    pick = None
    for i in range(1, n):
        if stats[i, cv2.CC_STAT_AREA] < 8000:
            continue
        cx, cy = cent[i]
        rx, ry = (cx - x0) / W, (cy - y0) / Hh
        if 0.42 <= rx <= 0.66 and 0.25 <= ry <= 0.52:
            pick = i
    if pick is None:
        print('  ! 没找到脑门斑')
        return np.zeros(a.shape, np.uint8)
    print(f'  脑门斑 bbox={stats[pick, :4]} area={stats[pick, cv2.CC_STAT_AREA]}')
    return (lab == pick).astype(np.uint8) * 255


def recolor(src, dst):
    im = np.array(Image.open(src).convert('RGBA'))
    a, rgb = im[..., 3], im[..., :3]
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV).astype(np.float32)
    H, S, V = hsv[..., 0], hsv[..., 1], hsv[..., 2]

    # w: 0=纯橙(耳尖/尾尖) 1=奶油黄(身体)，按原图色相连续过渡
    w = smoothstep((H - 12.0) / (27.0 - 12.0))[..., None]

    pink = cv2.cvtColor(np.stack([np.full_like(H, PINK_H),
                                  np.clip(S * PINK_S_K, 0, 255),
                                  np.clip(V * PINK_V_K, 0, 255)],
                                 axis=-1).astype(np.uint8), cv2.COLOR_HSV2RGB).astype(np.float32)
    brown = cv2.cvtColor(np.stack([np.full_like(H, BROWN_H),
                                   np.clip(S * BROWN_S_K, 0, 255),
                                   np.clip(V * BROWN_V_K, 0, 255)],
                                  axis=-1).astype(np.uint8), cv2.COLOR_HSV2RGB).astype(np.float32)

    out = brown * (1 - w) + pink * w
    # 深色线条（眼睛/嘴，又深又低饱和）保持原色
    keep = ((V < 95) | (S < 35))[..., None]
    out = np.where(keep, rgb.astype(np.float32), out)

    # —— 去掉脑门棕色菱形斑 ——
    fh = forehead_mask(rgb, a)
    core = cv2.dilate(fh, np.ones((13, 13), np.uint8), iterations=1)
    base = np.clip(out, 0, 255).astype(np.uint8)
    filled = cv2.inpaint(base, core, 25, cv2.INPAINT_TELEA).astype(np.float32)
    # 羽化：斑内 =1（全用填充），斑外 12px 渐变回原图
    soft = cv2.GaussianBlur(core.astype(np.float32) / 255.0, (0, 0), 6.0)[..., None]
    out = filled * soft + out * (1 - soft)

    res = np.dstack([np.clip(out, 0, 255), a]).astype(np.uint8)
    Image.fromarray(res, 'RGBA').save(dst)
    print('done', dst)


for s, d in SRC:
    print('>>', s)
    recolor(s, d)

# —— 预览：贴在背景图上，并额外输出一张「去斑前后」对比 ——
import os
os.makedirs('eval/cat_skins', exist_ok=True)
bg = Image.open('frontend/public/assets/bg_swirl.jpg').resize((560, 560))
cat = Image.open('frontend/public/assets/cat_idle.png')
arr = np.array(cat)[..., 3]
ys, xs = np.where(arr > 10)
crop = cat.crop((xs.min(), ys.min(), xs.max() + 1, ys.max() + 1))
crop = crop.resize((int(crop.width * 400 / crop.height), 400), Image.LANCZOS)
bg.paste(crop, (280 - crop.width // 2, 280 - 200 + 40), crop)
bg.save('eval/cat_skins/swirl_preview.png')

# 头像特写：只看头部，方便核对额头
head = cat.crop((int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1))
hw, hh = head.size
head = head.crop((0, 0, hw, int(hh * 0.55))).resize((520, int(520 * (hh * 0.55) / hw)), Image.LANCZOS)
canvas = Image.new('RGB', (head.width, head.height), (245, 250, 248))
canvas.paste(head, (0, 0), head)
canvas.save('eval/cat_skins/swirl_head.png')
print('preview ok')
