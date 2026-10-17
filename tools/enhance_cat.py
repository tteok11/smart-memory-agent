# -*- coding: utf-8 -*-
"""
enhance_cat.py —— 呼噜呼噜贴图「陶瓷质感」处理
目标：Pottery / Nomad 初始球那种干净无颗粒、但保留低多边形面块与阴影的质感
1) 清掉尾巴/身体/脸部轮廓三角区里的奶油色残留填充（本该透明）
2) 边缘去杂（defringe）：轮廓上一圈暗色 JPEG 杂边用内部颜色修补
3) 内部保边平滑：双边滤波压平残余噪点，面块与阴影对比原样保留
4) 2x 放大 + 轮廓重制：alpha 高斯后重新抗锯齿，消掉放大产生的阶梯
   （不做锐化——锐化会把颗粒感加回来）
用法: python tools/enhance_cat.py [--dry]
"""
import os
import numpy as np
import cv2
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ASSETS = os.path.join(ROOT, 'frontend', 'public', 'assets')

# 三角区残留的多边形（cat_idle 原图 1024 坐标；三张表情布局一致，共用）
WEDGE_POLY = [
    (364, 809), (449, 807), (447, 830), (443, 855),
    (433, 871), (408, 872), (386, 850), (371, 830),
]

# 待处理的三张表情
CATS = ['cat_idle.png', 'cat_chew_1.png', 'cat_chew_2.png']

SCALE = 2  # 输出 = 原图 x2


def clean_wedge(im_rgba):
    """把三角区残留多边形内部清成透明；边缘 1.5px 羽化避免硬边"""
    a = np.array(im_rgba)
    mask = Image.new('L', im_rgba.size, 0)
    d = ImageDraw.Draw(mask)
    d.polygon(WEDGE_POLY, fill=255)
    m = np.asarray(mask).astype(np.float32) / 255.0
    m = cv2.GaussianBlur(m, (5, 5), 1.2)   # 羽化
    a[..., 3] = (a[..., 3].astype(np.float32) * (1 - m)).astype(np.uint8)
    return Image.fromarray(a)


def enhance(path, dry=False):
    im = Image.open(path).convert('RGBA')
    im = clean_wedge(im)

    if dry:
        return im

    arr = np.array(im)
    rgb = arr[..., :3]
    alpha = arr[..., 3]

    # ---- 先在原分辨率上去杂边：alpha 半透明/低值带的颜色常带 JPEG 脏色 ----
    # 边缘带 = alpha 在 (0, 250) 的像素 + 实体边缘 1px
    edge_band = ((alpha > 0) & (alpha < 250)).astype(np.uint8) * 255
    edge_band = cv2.dilate(edge_band, np.ones((3, 3), np.uint8), iterations=1)
    if edge_band.any():
        # 用周围干净像素修补这些边缘带颜色（只修 RGB，不动 alpha）
        rgb = cv2.inpaint(rgb, edge_band, 4, cv2.INPAINT_TELEA)

    # ---- 2x 放大 ----
    up = cv2.resize(rgb, None, fx=SCALE, fy=SCALE, interpolation=cv2.INTER_CUBIC)
    up_a = cv2.resize(alpha, None, fx=SCALE, fy=SCALE, interpolation=cv2.INTER_CUBIC)

    # ---- 内部保边平滑：双边滤波，压平噪点、保留面块边界与阴影对比 ----
    up = cv2.bilateralFilter(up, d=9, sigmaColor=16, sigmaSpace=7)

    # ---- 轮廓重制：alpha 轻高斯后做平滑阶梯（smoothstep），消掉放大的锯齿抖动 ----
    af = up_a.astype(np.float32) / 255.0
    af = cv2.GaussianBlur(af, (0, 0), 0.9)
    af = np.clip((af - 0.35) / 0.30, 0, 1)      # smoothstep：0.35~0.65 之间平滑过渡
    af = af * af * (3 - 2 * af)
    up_a = (af * 255).astype(np.uint8)

    out = np.dstack([up, up_a])
    return Image.fromarray(out, 'RGBA')


def preview_on_green(im, out_path, box=None, scale=3):
    """放大局部衬绿底预览，检查残留清理与质感"""
    if box:
        crop = im.crop(box)
    else:
        crop = im
    w, h = crop.size
    crop = crop.resize((int(w * scale), int(h * scale)), Image.NEAREST)
    bg = Image.new('RGBA', crop.size, (80, 200, 120, 255))
    Image.alpha_composite(bg, crop).convert('RGB').save(out_path)


def main():
    dry = '--dry' in os.sys.argv
    box = (330, 770, 480, 920)  # 三角区检查窗口
    for name in CATS:
        src = os.path.join(ASSETS, name)
        bak = src + '.orig.bak'
        if not os.path.exists(bak):
            os.replace(src, bak)   # 原图只备份一次，可反复重跑
        im = enhance(bak, dry=dry)
        im.save(src)
        print(name, '->', im.size, '(dry)' if dry else '(enhanced)')
        preview_on_green(im, os.path.join(ROOT, 'eval', 'food_cuts', 'check_' + name),
                         box=(box[0] * SCALE, box[1] * SCALE, box[2] * SCALE, box[3] * SCALE), scale=2)

    # 额外生成整猫与轮廓细节预览，便于检查陶瓷质感
    im = Image.open(os.path.join(ASSETS, CATS[0])).convert('RGBA')
    bg = Image.new('RGBA', im.size, (255, 255, 255, 255))
    full = Image.alpha_composite(bg, im).convert('RGB').resize((640, 640), Image.LANCZOS)
    full.save(os.path.join(ROOT, 'eval', 'food_cuts', 'cat_full_preview.png'))
    # 耳朵轮廓放大（锯齿检查）
    preview_on_green(im, os.path.join(ROOT, 'eval', 'food_cuts', 'cat_edge_zoom.png'),
                     box=(480, 560, 760, 840), scale=2)
    print('previews saved')


if __name__ == '__main__':
    main()
