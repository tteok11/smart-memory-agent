# -*- coding: utf-8 -*-
"""
enhance_cat.py —— 呼噜呼噜贴图高清化 + 三角区残留清理
1) 清掉尾巴/身体/脸部轮廓三角区里的奶油色残留填充（本该透明）
2) 去颗粒（边缘保制的非局部均值去噪，陶瓷的低频光影不受影响）
3) 2x 放大到 2048 + 轻度锐化，只提清晰度，不改明暗对比和质感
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

    # ---- 去颗粒：非局部均值去色噪（h 小，只压细碎噪点，保住陶瓷光影的面块） ----
    den = cv2.fastNlMeansDenoisingColored(rgb, None, h=4, hColor=4,
                                          templateWindowSize=7, searchWindowSize=21)

    # ---- 2x 放大 ----
    up = cv2.resize(den, None, fx=2, fy=2, interpolation=cv2.INTER_CUBIC)
    up_a = cv2.resize(alpha, None, fx=2, fy=2, interpolation=cv2.INTER_CUBIC)

    # ---- 轻度锐化：只把低频放大带来的糊感收回来，不加对比 ----
    blur = cv2.GaussianBlur(up, (0, 0), 1.6)
    sharp = cv2.addWeighted(up, 1.45, blur, -0.45, 0)

    out = np.dstack([sharp, up_a])
    return Image.fromarray(out, 'RGBA')


def preview_on_green(im, out_path, box=None, scale=3):
    """放大局部衬绿底预览，检查残留清理与质感"""
    if box:
        crop = im.crop(box)
    else:
        crop = im
    w, h = crop.size
    crop = crop.resize((w * scale, h * scale), Image.NEAREST)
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
                         box=(box[0] * 2, box[1] * 2, box[2] * 2, box[3] * 2), scale=2)


if __name__ == '__main__':
    main()
