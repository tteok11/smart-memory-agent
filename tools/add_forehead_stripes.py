# -*- coding: utf-8 -*-
"""猫头顶三条棕色条纹 v2：贴着头顶上边缘、顺着头部轮廓的弧形条纹。

与 v1 的区别：
1. 位置从额头(y≈968-1240)上移到头顶(贴着两耳之间的上边缘, y≈850-960)；
2. 条纹不再竖直，而是沿头顶轮廓线平行弯曲（自动提取轮廓并平滑）；
3. 增加脊状光影：条纹上缘略亮、下缘略暗，模拟凸起贴合头部圆面的立体感。

从 eval/orig_cat/v3_before_stripes/ 的干净贴图重新生成（不含 v1 额头条纹）。
"""
import cv2
import numpy as np
from PIL import Image

BROWN = np.array([151.0, 100.0, 88.0])   # 耳尖可可棕
CLEAN_DIR = 'eval/orig_cat/v3_before_stripes'

# 条纹定义: (x起点, x终点, 距头顶轮廓的偏移, 最大半厚)
STRIPES = [
    (930, 1105, 40, 17),   # 中：最长、最贴近头顶边缘
    (852, 962, 100, 13),   # 左：稍短、稍低
    (1022, 1105, 100, 13), # 右：稍短、稍低
]


def crown_edge(a, x0=700, x1=1320):
    """头顶上边缘 y(x)，插值+平滑。"""
    xs = np.arange(x0, x1, 4)
    ys = []
    for x in xs:
        col = np.where(a[:, x] > 128)[0]
        ys.append(col.min() if len(col) else 0)
    ys = np.array(ys, np.float32)
    ys = cv2.GaussianBlur(ys.reshape(1, -1), (0, 0), 6.0).ravel()
    return lambda xq: float(np.interp(xq, xs, ys))


def lens(t, p=0.45):
    """沿条纹方向的厚度轮廓：中段饱满、两端圆收。"""
    return float(np.clip(1 - (2 * t - 1) ** 2, 0, 1) ** p)


def stripe_mask_shade(a, h, w):
    """返回 (掩码0-1, 脊状明暗系数0-~1.2)。"""
    m = np.zeros((h, w), np.float32)
    ridge = np.ones((h, w), np.float32)
    edge = crown_edge(a)
    for (sx0, sx1, off, HT) in STRIPES:
        for x in range(sx0, sx1 + 1):
            t = (x - sx0) / (sx1 - sx0)
            ht = HT * lens(t)
            if ht < 1.5:
                continue
            yc = edge(x) + off
            y0, y1 = int(yc - ht), int(yc + ht) + 1
            yy = np.arange(y0, y1)
            frac = (yy - (yc - ht)) / (2 * ht)          # 0=上缘 1=下缘
            rr = 1.10 - 0.24 * frac                     # 上亮下暗的脊状光影
            valid = (yy >= 0) & (yy < h)
            m[yy[valid], x] = np.maximum(m[yy[valid], x], 1.0)
            ridge[yy[valid], x] = np.minimum(ridge[yy[valid], x], rr[valid])
    return m, ridge


def apply(name):
    src = f'{CLEAN_DIR}/{name}.png'
    dst = f'frontend/public/assets/{name}.png'
    im = np.array(Image.open(src).convert('RGBA'))
    h, w = im.shape[:2]
    rgb = im[..., :3].astype(np.float32)

    # 局部明暗（低多边形切面光影）
    V = cv2.cvtColor(rgb.astype(np.uint8), cv2.COLOR_RGB2HSV)[..., 2].astype(np.float32)
    V_blur = cv2.GaussianBlur(V, (0, 0), 9.0)
    zone_med = np.median(V_blur[820:1000, 880:1120])
    shade = np.clip(V_blur / max(zone_med, 1.0), 0.78, 1.12)[..., None]

    m, ridge = stripe_mask_shade(im[..., 3], h, w)
    m = cv2.GaussianBlur(m, (0, 0), 2.0)[..., None]
    ridge = cv2.GaussianBlur(ridge, (0, 0), 3.0)[..., None]

    stripe_col = np.clip(BROWN[None, None, :] * shade * ridge, 0, 255)
    out = rgb * (1 - m) + stripe_col * m
    im[..., :3] = np.clip(out, 0, 255).astype(np.uint8)
    Image.fromarray(im).save(dst)
    print('done', dst)


if __name__ == '__main__':
    for name in ['cat_idle', 'cat_chew_1', 'cat_chew_2']:
        apply(name)

    cat = Image.open('frontend/public/assets/cat_idle.png').convert('RGBA')
    crop = cat.crop((760, 680, 1360, 1360))
    crop = crop.resize((420, int(420 * crop.height / crop.width)), Image.LANCZOS)
    canvas = Image.new('RGB', crop.size, (245, 250, 248))
    canvas.paste(crop, (0, 0), crop)
    canvas.save('eval/cat_skins/stripes_crown.png')
    print('preview saved')
