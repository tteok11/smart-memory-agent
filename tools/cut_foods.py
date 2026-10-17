"""
tools/cut_foods.py —— 从白底贴纸图集里抠出单个食物

用法:
    python tools/cut_foods.py analyze   # 只分析：分割 + 输出清单 + 拼贴预览图
    python tools/cut_foods.py export    # 正式导出到 frontend/public/assets/food/

流程:
  1) 四角采样背景色，只把「与图像边缘连通」的相近色当背景（保护食物内部的白色）
  2) 前景轻度膨胀合并分离部件（吸管/签子），再做连通域分割
  3) 疑似粘连的大块（贴纸挨太近）用 距离变换 + 分水岭 切开
  4) 过滤小碎片；retro 图按 3列x4行 网格剔除第一行第 2、3 个（蜗牛蛋糕卷、咖啡机）
  5) 统一缩放到 max 边 ~320px（与现有 food_1~9 相近）
"""
import os
import sys
import json
import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage
from skimage.feature import peak_local_max
from skimage.segmentation import watershed

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, 'eval', 'food_cuts')
PREVIEW = os.path.join(OUT_DIR, 'preview.png')
FINAL_DIR = os.path.join(ROOT, 'frontend', 'public', 'assets', 'food')

TARGET_MAX = 320   # 导出时最长边的目标像素
MIN_SIZE = 46      # 最长边小于该尺寸的碎片丢弃
BG_TOL = 32        # 与背景色的欧氏距离阈值
DILATE = 3         # 部件合并膨胀次数
WS_BIG = 58000     # 像素数超过该值的组件视为疑似粘连，走分水岭
WS_FILL = 0.45     # bbox 填充率低于该值且 bbox 够大、像素够多也走分水岭
WS_FILL_MIN_PX = 40000  # fill 触发条件同时要求的最低像素数（防止切开樱桃串这类细长形单体）
WS_MIN_DIST = 48   # 分水岭种子最小间距

# (源图路径, 是否为 retro 图需要特殊剔除)
SOURCES = [
    (r'C:\Users\HP\Downloads\下载 (5).jpg', False),
    (r'C:\Users\HP\Downloads\下载 (4).jpg', False),
    (r'C:\Users\HP\Downloads\下载 (3).jpg', False),
    (r'C:\Users\HP\Downloads\wallpaper food🤤.jpg', False),
    (r'C:\Users\HP\Downloads\下载 (2).jpg', False),
    (r'C:\Users\HP\Downloads\下载 (1).jpg', False),
    (r'C:\Users\HP\Downloads\#retro #90s #lowpoly #food #lowpolyfood #nostagia.jpg', True),
]

# 人工修正：分水岭把同一个食物切成两半时，在这里指定两个中心点让它们重新合并
# 格式: { 源图文件名关键字: [(cx1, cy1, cx2, cy2), ...] }（全图坐标，两点落进的切片会被合并）
MERGE_HINTS = {}


def watershed_split(mask):
    """对疑似粘连的组件 mask 用距离变换+分水岭切成若干块，返回 [mask] 列表"""
    dist = ndimage.distance_transform_edt(mask)
    h, w = mask.shape
    # 种子间距随组件尺寸自适应，并设上下限：
    # 太小会把一个食物（如两颗樱桃的连线结构）切成几半；太大则贴回粘连的多个食物
    min_d = max(60, min(140, min(h, w) // 3))
    coords = peak_local_max(dist, min_distance=min_d, labels=mask, exclude_border=False)
    mk = np.zeros(mask.shape, dtype=np.int32)
    for i, (y, x) in enumerate(coords, start=1):
        mk[y, x] = i
    if mk.max() < 2:
        return [mask]
    labels = watershed(-dist, mk, mask=mask)
    out = []
    for i in range(1, mk.max() + 1):
        part = labels == i
        if part.sum() > 2600:  # 切出来的碎屑丢弃
            out.append(part)
    return out if out else [mask]


def extract_foods(path):
    """返回 [(cropRGBA, bbox, img_w, img_h)]，bbox=(x0,y0,x1,y1)"""
    im = Image.open(path).convert('RGB')
    W, H = im.size
    a = np.asarray(im).astype(np.int16)

    hints = []
    for key, pairs in MERGE_HINTS.items():
        if key in os.path.basename(path):
            hints = pairs

    corners = np.concatenate([
        a[:8, :8].reshape(-1, 3), a[:8, -8:].reshape(-1, 3),
        a[-8:, :8].reshape(-1, 3), a[-8:, -8:].reshape(-1, 3),
    ])
    bg = np.median(corners, axis=0)

    dist = np.sqrt(((a - bg) ** 2).sum(axis=2))
    near_bg = dist < BG_TOL
    lbl, n = ndimage.label(near_bg)
    edge_labels = set(np.unique(np.concatenate([
        lbl[0, :], lbl[-1, :], lbl[:, 0], lbl[:, -1]
    ])))
    edge_labels.discard(0)
    fg = ~np.isin(lbl, list(edge_labels))

    fg_dil = ndimage.binary_dilation(fg, iterations=DILATE)
    obj_lbl, obj_n = ndimage.label(fg_dil)

    pieces = []
    for i in range(1, obj_n + 1):
        comp = obj_lbl == i
        size = int(comp.sum())
        if size < 400:
            continue
        ys, xs = np.where(comp)
        bw, bh = int(xs.max() - xs.min() + 1), int(ys.max() - ys.min() + 1)
        if max(bw, bh) < MIN_SIZE:
            continue
        fill = size / (bw * bh)
        if size > WS_BIG or (fill < WS_FILL and max(bw, bh) > 230 and size > WS_FILL_MIN_PX):
            # 疑似粘连：分水岭切开；只在组件内部做，省时间
            y0c, y1c, x0c, x1c = ys.min(), ys.max() + 1, xs.min(), xs.max() + 1
            sub = comp[y0c:y1c, x0c:x1c]
            for part in watershed_split(sub):
                full = np.zeros(a.shape[:2], dtype=bool)  # 映射回全图坐标
                full[y0c:y1c, x0c:x1c] = part
                pys, pxs = np.where(full)
                pieces.append((full, (int(pxs.min()), int(pys.min()),
                                      int(pxs.max()), int(pys.max()))))
        else:
            pieces.append((comp, (int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max()))))

    # 人工合并：把被分水岭误切的两半拼回去
    if hints:
        for cx1, cy1, cx2, cy2 in hints:
            ai = bi = None
            for k, (m, bb) in enumerate(pieces):
                if bb[0] <= cx1 <= bb[2] and bb[1] <= cy1 <= bb[3]:
                    ai = k
                if bb[0] <= cx2 <= bb[2] and bb[1] <= cy2 <= bb[3]:
                    bi = k
            if ai is not None and bi is not None and ai != bi:
                ma, _ = pieces[ai]
                mb, _ = pieces[bi]
                pieces[ai] = (ma | mb, None)
                pieces[bi] = (None, None)
        pieces = [p for p in pieces if p[0] is not None]
        # 合并后 bbox 需要重算
        pieces = [(m, None) if bb is None else (m, bb) for m, bb in pieces]

    crops = []
    for mask, bbox_hint in pieces:
        if bbox_hint is not None:
            x0, y0, x1, y1 = bbox_hint
        else:
            ys, xs = np.where(mask)
            x0, y0, x1, y1 = int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())
        bw, bh = x1 - x0 + 1, y1 - y0 + 1
        size = int(mask.sum())
        if max(bw, bh) < MIN_SIZE or size < 1500 or size < 0.18 * bw * bh:
            continue
        pad = 2
        x0p, y0p = max(0, x0 - pad), max(0, y0 - pad)
        x1p, y1p = min(W, x1 + pad + 1), min(H, y1 + pad + 1)
        crop = np.zeros((y1p - y0p, x1p - x0p, 4), dtype=np.uint8)
        crop[..., :3] = a[y0p:y1p, x0p:x1p]
        alpha = mask[y0p:y1p, x0p:x1p].astype(np.uint8) * 255
        alpha = ndimage.binary_dilation(alpha > 0, iterations=1).astype(np.uint8) * 255
        # 清理切片内的孤立小块：贴纸挨太近时，邻物的边角可能混进 alpha
        albl, an = ndimage.label(alpha > 0)
        if an > 1:
            asizes = ndimage.sum(alpha > 0, albl, range(1, an + 1))
            main = int(asizes.argmax()) + 1
            for k in range(1, an + 1):
                if k != main and asizes[k - 1] < 0.25 * asizes[main - 1]:
                    alpha[albl == k] = 0
        crop[..., 3] = alpha
        crops.append((Image.fromarray(crop, 'RGBA'), (x0, y0, x1, y1)))

    # 阅读顺序：按行（60px 一档）再按列
    crops.sort(key=lambda c: (c[1][1] // 60, c[1][0]))
    return crops, W, H


def drop_retro_row1(crops, img_w, img_h):
    """retro 图 3列x4行网格：剔除第一行的第 2、3 个（中心落在这两个格子的组件）"""
    keep, removed = [], []
    for c in crops:
        x0, y0, x1, y1 = c[1]
        cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
        row = min(3, int(cy / (img_h / 4)))
        col = min(2, int(cx / (img_w / 3)))
        if row == 0 and col in (1, 2):
            removed.append(c)
        else:
            keep.append(c)
    return keep, removed


def run(mode):
    os.makedirs(OUT_DIR, exist_ok=True)
    all_items = []
    report = []
    for path, is_retro in SOURCES:
        name = os.path.basename(path)
        crops, W, H = extract_foods(path)
        removed = []
        if is_retro:
            crops, removed = drop_retro_row1(crops, W, H)
        report.append({'source': name, 'count': len(crops),
                       'removed': [c[1] for c in removed]})
        for crop, bbox in crops:
            all_items.append({'img': crop, 'src': name, 'bbox': bbox})

    cols = 8
    cell = 140
    rows = (len(all_items) + cols - 1) // cols
    sheet = Image.new('RGBA', (cols * cell, rows * (cell + 18)), (240, 248, 246, 255))
    dr = ImageDraw.Draw(sheet)
    manifest = []
    for idx, item in enumerate(all_items):
        im = item['img'].copy()
        im.thumbnail((cell - 10, cell - 10))
        cx, cy = (idx % cols) * cell, (idx // cols) * (cell + 18)
        sheet.paste(im, (cx + (cell - im.width) // 2, cy + (cell - im.height) // 2), im)
        dr.text((cx + 4, cy + cell + 2), f'#{idx}', fill=(60, 90, 85, 255))
        manifest.append({'idx': idx, 'src': item['src'], 'bbox': item['bbox'],
                         'size': list(item['img'].size)})

    if mode == 'analyze':
        sheet.save(PREVIEW)
        cuts_dir = os.path.join(OUT_DIR, 'cuts')
        os.makedirs(cuts_dir, exist_ok=True)
        for idx, item in enumerate(all_items):
            item['img'].save(os.path.join(cuts_dir, f'idx_{idx:03d}.png'))
        with open(os.path.join(OUT_DIR, 'manifest.json'), 'w', encoding='utf-8') as f:
            json.dump(manifest, f, ensure_ascii=False, indent=1)
        print(f'total={len(all_items)}  preview -> {PREVIEW}')
        for r in report:
            extra = f"  剔除bbox={r['removed']}" if r['removed'] else ''
            print(f"  {r['source']}: {r['count']} 个{extra}")
        return

    os.makedirs(FINAL_DIR, exist_ok=True)
    existing = [f for f in os.listdir(FINAL_DIR) if f.startswith('food_')]
    start = max([int(f[5:7].split('.')[0]) for f in existing] + [0]) + 1
    saved = []
    for i, item in enumerate(all_items):
        im = item['img']
        scale = TARGET_MAX / max(im.size)
        if scale < 1:
            im = im.resize((max(1, round(im.width * scale)), max(1, round(im.height * scale))), Image.LANCZOS)
        out = os.path.join(FINAL_DIR, f'food_{start + i}.png')
        im.save(out)
        saved.append(os.path.basename(out))
    print(f'saved {len(saved)} -> food_{start}.png ~ food_{start + len(saved) - 1}.png')


if __name__ == '__main__':
    run(sys.argv[1] if len(sys.argv) > 1 else 'analyze')
