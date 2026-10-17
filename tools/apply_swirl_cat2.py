# -*- coding: utf-8 -*-
"""
瑞士卷配色 v2 —— 学习原图的连续色彩过渡：
原图里奶油黄 → 橙不是两块色，是色相连续渐变（H 大约 12→30）。
所以不再用硬掩码 + 羽化，而是按「原始色相」做连续插值：
  H=12（最橙的耳尖/尾尖）→ 巧克力棕（H10, S115, V122）
  H=27+（奶油黄身体）   → 樱花粉（H172, S≈66, V≈255）
中间地带自然落成「玫瑰灰→浅粉棕」的过渡，和瑞士卷粉棕交界的手感一致。
深色线条（眼睛/嘴）保持原样，不参与重映射。
另外按要求：粉色比上一版更亮、更淡。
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

    res = np.dstack([np.clip(out, 0, 255), a]).astype(np.uint8)
    Image.fromarray(res, 'RGBA').save(dst)
    print('done', dst)

for s, d in SRC:
    recolor(s, d)

# 预览
import os
bg = Image.open('frontend/public/assets/bg_swirl.jpg').resize((560, 560))
cat = Image.open('frontend/public/assets/cat_idle.png')
arr = np.array(cat)[..., 3]
ys, xs = np.where(arr > 10)
crop = cat.crop((xs.min(), ys.min(), xs.max() + 1, ys.max() + 1))
crop = crop.resize((int(crop.width * 400 / crop.height), 400), Image.LANCZOS)
bg.paste(crop, (280 - crop.width // 2, 280 - 200 + 40), crop)
bg.save('eval/cat_skins/swirl_preview.png')
print('preview ok')
