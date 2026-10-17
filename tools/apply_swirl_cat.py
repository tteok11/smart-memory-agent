# -*- coding: utf-8 -*-
"""
把猫改成「瑞士卷」配色：黄色身体 → 粉色，橙色耳朵/额斑/尾巴 → 棕色。
参考色（来自食物图）：粉 #f2a9bd (HSV 172,77,242)，棕 #7a5643 (HSV 10,115,122)。
保留原明暗结构，只换色相并按比例缩放饱和度/明度；边缘羽化过渡。
"""
import numpy as np
import cv2
from PIL import Image

FILES = [
    'frontend/public/assets/cat_idle.png',
    'frontend/public/assets/cat_chew_1.png',
    'frontend/public/assets/cat_chew_2.png',
]

PINK_H, PINK_S = 172, 77          # 粉
BROWN_H, BROWN_S, BROWN_V = 10, 115, 122   # 棕

def recolor_file(path):
    im = np.array(Image.open(path).convert('RGBA'))
    a, rgb = im[..., 3], im[..., :3]
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV).astype(np.float32)
    H, S, V = hsv[..., 0], hsv[..., 1], hsv[..., 2]
    solid = a > 200

    acc = (solid & (H < 24) & (S > 80)).astype(np.uint8) * 255
    acc = cv2.morphologyEx(acc, cv2.MORPH_OPEN, np.ones((7, 7), np.uint8))
    acc = cv2.morphologyEx(acc, cv2.MORPH_CLOSE, np.ones((15, 15), np.uint8))
    m = cv2.GaussianBlur(acc.astype(np.float32) / 255.0, (0, 0), 5)[..., None]

    # 身体：黄 → 粉（S 基本保留，V 轻微提亮对齐瑞士卷的粉）
    body = np.stack([
        np.full_like(H, PINK_H),
        np.clip(S * (PINK_S / 75.3), 0, 255),
        np.clip(V * 1.06, 0, 255),
    ], axis=-1)
    body_rgb = cv2.cvtColor(body.astype(np.uint8), cv2.COLOR_HSV2RGB).astype(np.float32)

    # 第二色：橙 → 棕（明显压暗，对齐巧克力棕）
    accc = np.stack([
        np.full_like(H, BROWN_H),
        np.clip(S * (BROWN_S / 97.8), 0, 255),
        np.clip(V * (BROWN_V / 205.3), 0, 255),
    ], axis=-1)
    acc_rgb = cv2.cvtColor(accc.astype(np.uint8), cv2.COLOR_HSV2RGB).astype(np.float32)

    out = body_rgb * (1 - m) + acc_rgb * m
    res = np.dstack([np.clip(out, 0, 255), a]).astype(np.uint8)
    Image.fromarray(res, 'RGBA').save(path)
    print('done', path)

for f in FILES:
    recolor_file(f)
