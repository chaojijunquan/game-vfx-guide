#!/usr/bin/env python3
"""pack.py —— 把烘焙图集和 Gemini 单帧处理成运行时贴图，写进 demo/assets/vfx-tex/（含 manifest.json）。

用法（在仓库根）：
  python source-notes/art-tex/pack.py --baked <finalize.py 的输出目录>           重新生成全部运行时贴图
  python source-notes/art-tex/pack.py --baked <目录> --check                     只核对：重新生成的和仓里现有的逐字节一致才退出 0
  python source-notes/art-tex/pack.py --check                                    不给 --baked：只核对单帧那几张（烘焙图集跳过，写明 SKIP）

输入：
  --baked 目录里的 fire_loop_8x8_{512,256}.png、explosion_8x8_512.png（baker.js 烘出来的，原样拷贝）
  source-notes/art-tex/gen/*.png（Gemini 生成、经 proc_stage1.py 处理过的 512² 母版；来源见 source-notes/asset-sources.md）
输出口径：
  颜色贴图（srgb）：RGB = sRGB 编码的「线性、预乘 alpha」颜色，A = 线性不透明度；运行时按 sRGB 贴图采样，取到的就是线性预乘色
  粒子贴图（display）：字节同上，但运行时当普通数据采样（不让贴图单元解码），由粒子着色（K01 shade）和粒子颜色相乘后一起解码
  数据贴图（data）：各通道是线性数据，含义见 manifest.json 的 channels
  缩小一律在线性预乘空间做整数倍盒式平均；量化用 bake.py 的确定性抖动。同一份输入、同一版 Pillow 重跑逐字节一致。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(HERE))
import bake as B  # noqa: E402  只用 sRGB 编解码、抖动量化、盒式缩小
import slash as SL  # noqa: E402  D2 刀光带的三张贴图（全程序化）
import dissolve as DS  # noqa: E402  D3 溶解噪声与灰烬碎片（全程序化）
import shield as SH  # noqa: E402  D4 墨烟图集（全程序化）
import slam as SM  # noqa: E402  D5 卡通尘团图集（全程序化）

GEN = HERE / "gen"
DST = ROOT / "demo" / "assets" / "vfx-tex"
BAKED = ["fire_loop_8x8_512.png", "fire_loop_8x8_256.png", "explosion_8x8_512.png"]


def master(name: str) -> np.ndarray:
    """gen/ 的母版读成线性预乘 float（H×W×4）；灰度图读成 H×W。"""
    a = np.asarray(Image.open(GEN / f"{name}.png")).astype(np.float64) / 255.0
    if a.ndim == 2:
        return a
    rgb, al = B.srgb_decode(a[..., :3]), a[..., 3:]
    if name.endswith("_straight"):
        rgb = rgb * al
    return np.concatenate([rgb, al], -1)


def lum(rgb: np.ndarray) -> np.ndarray:
    return rgb[..., 0] * 0.2126 + rgb[..., 1] * 0.7152 + rgb[..., 2] * 0.0722


def box(x: np.ndarray, k: int) -> np.ndarray:
    if k == 1:
        return x
    h, w = x.shape[:2]
    return x.reshape(h // k, k, w // k, k, -1).mean((1, 3)).reshape((h // k, w // k) + x.shape[2:])


def color8(lin: np.ndarray) -> np.ndarray:
    return B.quantize(np.clip(lin, 0, None).astype(np.float32))


def grey_premul(name: str) -> np.ndarray:
    """有自阴影的烟 / 尘母版 → 中性灰预乘（颜色留给运行时乘）：明暗归一到最亮处约 1。"""
    m = master(name)
    a = m[..., 3]
    shade = lum(m[..., :3]) / np.maximum(a, 1e-3)
    norm = 1.0 / np.percentile(shade[a > 0.5], 98)
    g = np.clip(shade * norm, 0, 1) * a
    return np.stack([g, g, g, a], -1)


def blobs(alpha: np.ndarray, thr: float) -> list[tuple[float, float, float, float]]:
    """简单连通域（4 邻接，栈式填充）：返回 [(总 alpha, cx, cy, 半边长)]，按总 alpha 从大到小。"""
    h, w = alpha.shape
    mask = alpha > thr
    seen = np.zeros_like(mask)
    out = []
    for y0, x0 in zip(*np.nonzero(mask)):
        if seen[y0, x0]:
            continue
        stack, pts = [(int(y0), int(x0))], []
        seen[y0, x0] = True
        while stack:
            y, x = stack.pop()
            pts.append((y, x))
            for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                yy, xx = y + dy, x + dx
                if 0 <= yy < h and 0 <= xx < w and mask[yy, xx] and not seen[yy, xx]:
                    seen[yy, xx] = True
                    stack.append((yy, xx))
        ys, xs = np.array([p[0] for p in pts]), np.array([p[1] for p in pts])
        wgt = alpha[ys, xs]
        out.append((float(wgt.sum()), float((xs * wgt).sum() / wgt.sum()) + 0.5, float((ys * wgt).sum() / wgt.sum()) + 0.5,
                    float(max(xs.max() - xs.min(), ys.max() - ys.min()) + 1) / 2))
    return sorted(out, reverse=True)


def bilinear(img: np.ndarray, x: np.ndarray, y: np.ndarray, wrap: bool = False) -> np.ndarray:
    """按像素坐标（像素中心在 +0.5）双线性取样；wrap 时周期延拓，否则图外取 0。"""
    h, w = img.shape[:2]
    fx, fy = x - 0.5, y - 0.5
    x0, y0 = np.floor(fx).astype(np.int64), np.floor(fy).astype(np.int64)
    tx, ty = fx - x0, fy - y0
    if img.ndim == 3:
        tx, ty = tx[..., None], ty[..., None]

    def at(xi, yi):
        if wrap:
            return img[yi % h, xi % w]
        ok = (xi >= 0) & (xi < w) & (yi >= 0) & (yi < h)
        v = img[np.clip(yi, 0, h - 1), np.clip(xi, 0, w - 1)]
        return v * (ok[..., None] if img.ndim == 3 else ok)

    return (at(x0, y0) * (1 - tx) + at(x0 + 1, y0) * tx) * (1 - ty) + (at(x0, y0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1) * tx) * ty


def ember_sheet(cell: int) -> np.ndarray:
    """2 × 2 火星图集：从两张余烬母版里各取最亮的两颗，裁成方格、缩到 cell，格边收到 0。"""
    cells = []
    for name in ("c4_ember_01_premul", "c4_ember_05_premul"):
        m = master(name)
        for _, cx, cy, half in blobs(m[..., 3], 0.35)[:2]:
            r = max(10.0, half * 1.7)                       # 带上一圈光晕
            c = (np.arange(cell * 4) + 0.5) / (cell * 4)    # 先 4 倍超采样再盒式平均
            gx, gy = np.meshgrid(cx - r + 2 * r * c, cy - r + 2 * r * c)
            s = box(bilinear(m, gx, gy), 4)
            cc = (np.arange(cell) + 0.5) / cell * 2 - 1
            dx, dy = np.meshgrid(cc, cc)
            fade = np.clip((1.0 - np.sqrt(dx * dx + dy * dy)) / 0.22, 0, 1)
            # 光晕收紧：母版里每颗火星带一大圈四成亮的光晕，缩成几个像素的粒子后是一颗颗圆球（阶段 2 第 1 版看到的）；低 alpha 处压暗，芯不动
            tight = np.clip((s[..., 3] - 0.04) / 0.5, 0, 1) ** 1.3
            cells.append(s * (tight * fade * fade * (3 - 2 * fade))[..., None])
    top = np.concatenate(cells[:2], 1)
    return np.concatenate([top, np.concatenate(cells[2:], 1)], 0)


def norm01(t: np.ndarray) -> np.ndarray:
    lo, hi = np.percentile(t, [2, 98])
    return np.clip((t - lo) / (hi - lo), 0, 1)


def tiles(size: int) -> np.ndarray:
    """细节平铺图合包（数据贴图）：R = 细密卷曲湍流（c1_tile_00），G = 柔和分形团块（c1_tile_02），
    B = R 的低频版（先缩到 64 px 再周期双线性放回去，做 UV 扭曲用，原分辨率会把轮廓撕碎），A = 255。"""
    curl, soft = norm01(master("c1_tile_00_seamless")), norm01(master("c1_tile_02_seamless"))
    k = 512 // size
    low = box(curl[..., None], 8)[..., 0]                   # 64 × 64
    c = (np.arange(size) + 0.5) / size * 64
    gx, gy = np.meshgrid(c, c)
    lowu = norm01(bilinear(low, gx, gy, wrap=True))
    out = np.stack([box(curl[..., None], k)[..., 0], box(soft[..., None], k)[..., 0], lowu, np.ones((size, size))], -1)
    return (np.clip(out, 0, 1) * 255 + 0.5).astype(np.uint8)


def decal(size: int) -> np.ndarray:
    """地面贴花合包（数据贴图）：R = 焦痕明暗（线性亮度开平方存，暗部多留几级）、G = 焦痕不透明度、B = 放射裂纹遮罩、A = 255。"""
    s, c = master("c5_scorch_01_decal_straight"), master("c5_scorch_02_decal_straight")
    k = 512 // size
    sb, cb = box(s, k), box(c, k)
    shade = lum(sb[..., :3]) / np.maximum(sb[..., 3], 1e-3)
    out = np.stack([np.sqrt(np.clip(shade, 0, 1)), sb[..., 3], cb[..., 3], np.ones((size, size))], -1)
    return (np.clip(out, 0, 1) * 255 + 0.5).astype(np.uint8)


def cloud_track(atlas8: np.ndarray, cols: int = 8) -> list[list[float]]:
    """图集每帧云团的质心和均方根半径（格内 uv，y 向下）：组合爆炸把单帧火团摆到烘焙云团上用。"""
    cell = atlas8.shape[0] // cols
    a = atlas8[..., 3].astype(np.float64).reshape(cols, cell, cols, cell).transpose(0, 2, 1, 3).reshape(cols * cols, cell, cell) / 255.0
    c = (np.arange(cell) + 0.5) / cell
    out = []
    for w in a:
        m = w.sum()
        if m < 1.0 and out:  # 散尽的空帧：沿用上一帧（不让插值把位置拖到格子角上）
            out.append(list(out[-1]))
            continue
        m = max(m, 1e-6)
        cx, cy = float((w.sum(0) * c).sum() / m), float((w.sum(1) * c).sum() / m)
        r = float(np.sqrt(((w.sum(0) * (c - cx) ** 2).sum() + (w.sum(1) * (c - cy) ** 2).sum()) / m))
        out.append([round(cx, 4), round(cy, 4), round(r, 4)])
    return out


def rms_radius(lin: np.ndarray) -> float:
    w = lin[..., 3]
    c = (np.arange(w.shape[0]) + 0.5) / w.shape[0]
    return float(np.sqrt(((w.sum(0) * (c - 0.5) ** 2).sum() + (w.sum(1) * (c - 0.5) ** 2).sum()) / w.sum()))


def build(baked: Path | None) -> tuple[dict[str, bytes], dict]:
    """返回 {文件名: PNG 字节}（--baked 没给时不含烘焙图集）和 manifest。"""
    import io

    def png(arr: np.ndarray) -> bytes:
        buf = io.BytesIO()
        Image.fromarray(arr, "RGBA").save(buf, "PNG", optimize=False, compress_level=9)
        return buf.getvalue()

    files: dict[str, bytes] = {}
    fire, ball = master("c3_fire_00_premul"), master("c3_fire_07_premul")
    smoke, dust = grey_premul("c2t_smoke_00_straight"), grey_premul("c6t_dust_02_straight")
    files["fire_burst_256.png"] = png(color8(box(fire, 2)))
    files["fire_ball_256.png"] = png(color8(box(ball, 2)))
    files["smoke_puff_256.png"] = png(color8(box(smoke, 2)))
    files["dust_burst_256.png"] = png(color8(box(dust, 2)))
    files["ember_2x2_128.png"] = png(color8(ember_sheet(64)))
    files["ember_2x2_64.png"] = png(color8(ember_sheet(32)))
    files["decal_256.png"] = png(decal(256))
    files["decal_128.png"] = png(decal(128))
    files["tiles_256.png"] = png(tiles(256))
    files["tiles_128.png"] = png(tiles(128))
    for name, arr in SL.build().items():  # D2 刀光带：代码生成，不依赖 gen/ 里的母版
        files[name] = png(arr)
    for name, arr in DS.build().items():  # D3 溶解：代码生成
        files[name] = png(arr)
    for name, arr in SH.build().items():  # D4 护盾受击：代码生成
        files[name] = png(arr)
    for name, arr in SM.build().items():  # D5 落地冲击波：代码生成
        files[name] = png(arr)
    rows = np.nonzero(dust[..., 3].max(1) > 0.05)[0]
    track = None
    if baked is not None:
        for f in BAKED:
            files[f] = (baked / f).read_bytes()
        track = cloud_track(np.asarray(Image.open(baked / "explosion_8x8_512.png")))
    T = lambda high, med, low: {"high": high, "med": med, "low": low}
    manifest = {
        "version": 1,
        "note": "运行时贴图清单（pack.py 生成，勿手改）。color = srgb：RGB 是 sRGB 编码的线性预乘色、A 线性；color = display：字节同 srgb，交给粒子着色解码；color = data：线性数据。带 alpha = straight 的（刀光带贴图）RGB 是直通色、不预乘。行序：PNG 第 0 行在上。来源登记见 source-notes/asset-sources.md。",
        "textures": {
            "fire_loop": {"kind": "flipbook", "color": "srgb", "wrap": "clamp", "grid": [8, 8], "frames": 64, "fps": 30, "loop": True,
                          "files": T("fire_loop_8x8_512.png", "fire_loop_8x8_512.png", "fire_loop_8x8_256.png")},
            "explosion": {"kind": "flipbook", "color": "srgb", "wrap": "clamp", "grid": [8, 8], "frames": 64, "fps": 48, "loop": False,
                          "track": track, "files": T("explosion_8x8_512.png", "explosion_8x8_512.png", None)},
            "fire_burst": {"kind": "sprite", "color": "srgb", "wrap": "clamp", "rms_radius": round(rms_radius(fire), 4),
                           "files": T("fire_burst_256.png", "fire_burst_256.png", "fire_burst_256.png")},
            "fire_ball": {"kind": "sprite", "color": "srgb", "wrap": "clamp", "files": T("fire_ball_256.png", "fire_ball_256.png", "fire_ball_256.png")},
            "smoke_puff": {"kind": "sprite", "color": "srgb", "wrap": "clamp", "files": T(None, None, "smoke_puff_256.png")},
            "dust_burst": {"kind": "sprite", "color": "srgb", "wrap": "clamp", "base": round(float(rows.max() + 1) / dust.shape[0], 4),
                           "files": T("dust_burst_256.png", "dust_burst_256.png", None)},
            "ember": {"kind": "flipbook", "color": "display", "wrap": "clamp", "grid": [2, 2], "frames": 4, "fps": 0, "loop": False,
                      "files": T("ember_2x2_128.png", "ember_2x2_128.png", "ember_2x2_64.png")},
            "decal": {"kind": "data", "color": "data", "wrap": "clamp", "channels": "R 焦痕明暗（开平方存）· G 焦痕不透明度 · B 放射裂纹遮罩 · A 255",
                      "files": T("decal_256.png", "decal_256.png", "decal_128.png")},
            "tiles": {"kind": "data", "color": "data", "wrap": "repeat", "channels": "R 细密卷曲湍流 · G 柔和分形团块 · B R 的低频版（做 UV 扭曲）· A 255",
                      "files": T("tiles_256.png", "tiles_256.png", "tiles_128.png")},
            # D2 刀光带（slash.py，BladeRibbon 的 map：u = 年龄比例、v = 刀根 → 刀尖）。alpha = straight：RGB 是直通色（不预乘），BladeRibbon 自己乘透明度
            "slash_body": {"kind": "ribbon", "color": "srgb", "alpha": "straight", "wrap": "clamp",
                           "files": T("slash_body_1024.png", "slash_body_512.png", "slash_body_512.png")},
            "slash_edge": {"kind": "ribbon", "color": "srgb", "alpha": "straight", "wrap": "clamp",
                           "files": T("slash_edge_512.png", "slash_edge_256.png", None)},
            "slash_glow": {"kind": "ribbon", "color": "srgb", "alpha": "straight", "wrap": "clamp",
                           "files": T("slash_glow_128.png", "slash_glow_128.png", None)},
            # D3 溶解（dissolve.py）。溶解噪声按物体空间三向投影采样（M01-dissolve.js），CPU 端找溶解边也读这份字节
            "dissolve_noise": {"kind": "data", "color": "data", "wrap": "repeat",
                               "channels": "R 溶解前沿（域扭曲分形噪声）· G 裂纹（Worley F2 − F1，胞边 0）· B 细颗粒 · A 255",
                               "files": T("dissolve_noise_256.png", "dissolve_noise_256.png", "dissolve_noise_128.png")},
            "ash_flakes": {"kind": "data", "color": "data", "wrap": "clamp", "grid": [4, 4], "frames": 16,
                           "channels": "每格一片不规则灰烬碎片：R 烧边（离边缘越近越亮）· G 颗粒明暗 · B 折痕受光 · A 覆盖度",
                           "files": T("ash_flakes_4x4_256.png", "ash_flakes_4x4_256.png", "ash_flakes_4x4_128.png")},
            # D4 护盾受击（shield.py）。格挡精防档的墨烟（C07-parry.js inkNode 按通道配色、按 B 侵蚀）
            "ink_puff": {"kind": "data", "color": "data", "wrap": "clamp", "grid": [2, 2], "frames": 4,
                         "channels": "每格一团墨烟：R 浓淡 · G 团块受光 · B 侵蚀键（边缘低、团心高）· A 覆盖度",
                         "files": T("ink_puff_2x2_256.png", "ink_puff_2x2_256.png", "ink_puff_2x2_128.png")},
            # D5 落地冲击波（slam.py）。卡通扬尘（M13-ground-slam.js dustNode 按 G 分 3 档色阶、按 B 侵蚀；low 档不出扬尘）
            "toon_dust": {"kind": "data", "color": "data", "wrap": "clamp", "grid": [2, 2], "frames": 4,
                          "channels": "每格一团卡通尘团：R 厚度 · G 球冠受光 · B 侵蚀键（团心高）· A 硬边覆盖度",
                          "files": T("toon_dust_2x2_256.png", "toon_dust_2x2_256.png", "toon_dust_2x2_128.png")},
        },
    }
    return files, manifest


def main() -> int:
    ap = argparse.ArgumentParser(description="Build runtime VFX textures into demo/assets/vfx-tex/.")
    ap.add_argument("--baked", help="finalize.py 的输出目录（烘焙图集）")
    ap.add_argument("--check", action="store_true", help="只核对，不写文件")
    a = ap.parse_args()
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError):
            pass
    baked = Path(a.baked).resolve() if a.baked else None
    if baked is not None and not all((baked / f).is_file() for f in BAKED):
        print(f"[ERROR] {baked} 里缺烘焙图集：{BAKED}")
        return 2
    files, manifest = build(baked)
    if baked is None and not a.check:
        print("[ERROR] 生成全部贴图要给 --baked（烘焙图集目录）；只核对单帧用 --check")
        return 2
    sha = lambda b: hashlib.sha1(b).hexdigest()
    if a.check:
        bad = 0
        for name, data in sorted(files.items()):
            p = DST / name
            if not p.is_file():
                print(f"[DRIFT] 仓里缺 {name}")
                bad += 1
            elif p.read_bytes() != data:
                same_px = np.array_equal(np.asarray(Image.open(p)), np.asarray(Image.open(__import__('io').BytesIO(data))))
                print(f"[DRIFT] {name} 字节不一致（像素{'一致，只是 PNG 压缩不同' if same_px else '也不一致'}）")
                bad += 1
            else:
                print(f"[SAME] {name} sha1 {sha(data)[:12]}")
        for q in sorted(DST.glob("*.png")):
            if q.name not in files and not (baked is None and q.name in BAKED):
                print(f"[DRIFT] 仓里多出 {q.name}（清单里没有）")
                bad += 1
        if baked is None:
            for f in BAKED:
                print(f"[SKIP] {f}（没给 --baked，烘焙图集没核对）")
        else:
            cur = json.loads((DST / "manifest.json").read_text(encoding="utf-8"))
            if cur != json.loads(json.dumps(manifest)):
                print("[DRIFT] manifest.json 和重新生成的不一致")
                bad += 1
            else:
                print("[SAME] manifest.json")
        print(f"[{'FAIL' if bad else 'PASS'}] {len(files)} 个文件，{bad} 处不一致")
        return 1 if bad else 0
    DST.mkdir(parents=True, exist_ok=True)
    for q in sorted(DST.glob("*.png")):
        if q.name not in files:
            q.unlink()
            print(f"删掉不在清单里的旧文件 {q.name}")
    for name, data in sorted(files.items()):
        (DST / name).write_bytes(data)
        im = Image.open(DST / name)
        print(f"{name}  {im.size[0]}×{im.size[1]}  {len(data) / 1024:.1f} KB  sha1 {sha(data)}")
    (DST / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent="\t") + "\n", encoding="utf-8", newline="\n")
    print(f"manifest.json  {len(manifest['textures'])} 项  → {DST}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
