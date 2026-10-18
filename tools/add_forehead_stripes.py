# -*- coding: utf-8 -*-
"""给瑞士卷粉猫的额头加三条棕色条纹（参考 LPS 玩具猫的额头斑纹）。

条纹形态：中间一条最长、两侧稍短且位置略低，圆头、向下渐细的泪滴形；
颜色取自耳尖的可可棕，并乘上贴图局部明暗（低多边形切面光影），边缘羽化，
让条纹像是长在皮肤上而不是贴纸。

对 idle / chew_1 / chew_2 三帧用同一组坐标（三帧头部位置一致）。
"""
import cv2
import numpy as np
from PIL import Image

BROWN = np.array([151.0, 100.0, 88.0])  # 耳尖可可棕中位数

# 条纹定义: (中心x, 顶部y, 底部y, 最大半宽)
STRIPES = [
    (1067, 968, 1240, 20),   # 中：最长、最高
    (1020, 1046, 1205, 15),  # 左：稍短、稍低
    (1114, 1046, 1205, 15),  # 右：稍短、稍低
]


def stripe_mask(h, w):
    """三条泪滴形条纹的浮点掩码（0-1）。"""
    m = np.zeros((h, w), np.float32)
    yy = np.arange(h, dtype=np.float32)
    for (cx, y0, y1, hw) in STRIPES:
        L = y1 - y0
        t = np.clip((yy - y0) / L, 0.0, 1.0)
        # 宽度轮廓：顶部圆帽 → 饱满 → 向下渐细收圆
        f = np.empty_like(t)
        cap = 0.10
        top = t < cap
        f[top] = np.sqrt(np.clip(1 - ((cap - t[top]) / cap) ** 2, 0, 1))
        tt = (t[~top] - cap) / (1 - cap)
        f[~top] = np.sqrt(np.clip(1 - tt ** 2.6, 0, 1)) * 0.92 + 0.08
        for y in range(max(0, y0 - 2), min(h, y1 + 2)):
            hw_y = hw * f[y]
            xi0, xi1 = int(cx - hw_y), int(cx + hw_y) + 1
            m[y, max(0, xi0):xi1] = 1.0
    return m


def apply(path):
    im = np.array(Image.open(path).convert('RGBA'))
    h, w = im.shape[:2]
    rgb = im[..., :3].astype(np.float32)

    # 局部明暗（低多边形切面）：V 通道强模糊后归一化
    V = cv2.cvtColor(rgb.astype(np.uint8), cv2.COLOR_RGB2HSV)[..., 2].astype(np.float32)
    V_blur = cv2.GaussianBlur(V, (0, 0), 9.0)
    zone_med = np.median(V_blur[960:1280, 1000:1135])
    shade = np.clip(V_blur / max(zone_med, 1.0), 0.78, 1.12)[..., None]

    m = stripe_mask(h, w)
    m = cv2.GaussianBlur(m, (0, 0), 2.2)[..., None]  # 羽化边缘

    stripe_col = np.clip(BROWN[None, None, :] * shade, 0, 255)
    out = rgb * (1 - m) + stripe_col * m
    im[..., :3] = np.clip(out, 0, 255).astype(np.uint8)
    Image.fromarray(im).save(path)
    print('done', path)


if __name__ == '__main__':
    for name in ['cat_idle', 'cat_chew_1', 'cat_chew_2']:
        apply(f'frontend/public/assets/{name}.png')

    # 额头特写预览
    cat = Image.open('frontend/public/assets/cat_idle.png').convert('RGBA')
    crop = cat.crop((880, 820, 1260, 1400))
    crop = crop.resize((400, int(400 * crop.height / crop.width)), Image.LANCZOS)
    canvas = Image.new('RGB', crop.size, (245, 250, 248))
    canvas.paste(crop, (0, 0), crop)
    canvas.save('eval/cat_skins/stripes_forehead.png')
    print('preview saved')
