"""四套图集定稿：每套各起两次全新的浏览器进程烘，比较 PNG 逐字节与浮点帧；写图集三档、接触表、清单与读数。

用法：python source-notes/art-tex/finalize.py <输出目录> [近景底图.png]
输出目录请放在仓库外（系统临时目录）；要进仓库的那几张由 pack.py 拷到 demo/assets/vfx-tex/。
给了近景底图（960 × 540 的场景截图）时另出「放进场景的合成示意」，不给就跳过。
"""
from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parent))
import bake as B  # noqa: E402

if len(sys.argv) < 2:
    sys.exit(__doc__)
OUT = Path(sys.argv[1]).resolve()
PLATE = Path(sys.argv[2]).resolve() if len(sys.argv) > 2 else None
NAMES = ["fire_loop", "explosion", "smoke", "dust"]
# 合成示意：在 D1 画面里（960 × 540 坐标）贴的位置、直径（像素）、旋转、乘色、亮度倍率、取哪几帧
MOCK = {
    "fire_loop": dict(at=(742, 252), size=112, rot=90, tint=(1, 1, 1), gain=1.8, frames=[6, 38]),
    "explosion": dict(at=(772, 248), size=104, rot=0, tint=(1, 1, 1), gain=1.8, frames=[5, 22]),
    "smoke": dict(at=(776, 236), size=112, rot=0, tint=(0.42, 0.40, 0.39), gain=1.0, frames=[14, 40]),
    "dust": dict(at=(764, 322), size=120, rot=0, tint=(0.62, 0.52, 0.42), gain=1.0, frames=[12, 34]),
}
CROP = (612, 178, 948, 367)  # 近景：靶子周围 336 × 189，放大到 960 × 540


def sprite_over(plate_lin: np.ndarray, q8: np.ndarray, cx: float, cy: float, size: float, rot: int, tint, gain: float) -> None:
    """把一帧（uint8 预乘）按预乘 over 合到线性的底图上（原地改）。放大用双线性（和 GPU 采样一样）。"""
    # 注意：Pillow 对 RGBA 做非最近邻缩放时会先乘 alpha、缩完再除回去；图集已经是预乘的，那样会把低 alpha 的边糊成一级一级的色块。
    # 所以四个通道各自按浮点缩放（等价于 GPU 对预乘贴图做双线性）。
    arr = np.rot90(q8, rot // 90) if rot else q8
    s = max(2, int(round(size)))
    f = np.stack([np.asarray(Image.fromarray(arr[..., c].astype(np.float32), "F").resize((s, s), Image.BILINEAR)) for c in range(4)], axis=-1).astype(np.float64) / 255.0
    rgb = B.srgb_decode(f[..., :3]) * np.array(tint) * gain
    a = f[..., 3:]
    x0, y0 = int(round(cx - s / 2)), int(round(cy - s / 2))
    H, W, _ = plate_lin.shape
    xs, ys = max(0, x0), max(0, y0)
    xe, ye = min(W, x0 + s), min(H, y0 + s)
    sub = plate_lin[ys:ye, xs:xe]
    sub[:] = rgb[ys - y0:ye - y0, xs - x0:xe - x0] + (1.0 - a[ys - y0:ye - y0, xs - x0:xe - x0]) * sub


def mock(name: str, f8: np.ndarray) -> Image.Image:
    m = MOCK[name]
    k = 960 / (CROP[2] - CROP[0])
    base = Image.open(PLATE).convert("RGB").crop(CROP).resize((960, 540), Image.LANCZOS)
    panels = []
    for fi in m["frames"]:
        lin = B.srgb_decode(np.asarray(base).astype(np.float64) / 255.0)
        sprite_over(lin, f8[fi], (m["at"][0] - CROP[0]) * k, (m["at"][1] - CROP[1]) * k, m["size"] * k, m["rot"], m["tint"], m["gain"])
        lin = 1.0 - np.exp(-lin * 1.0) if m["gain"] > 1 else lin  # 发光的那两套压一下高光，免得直接削顶
        im = Image.fromarray((B.srgb_encode(lin) * 255 + 0.5).astype(np.uint8))
        ImageDraw.Draw(im).text((6, 4), f"{name} #{fi}  格子 128 px → {m['size'] * k:.0f} px（{m['size'] * k / 128:.1f} 倍）", fill=(200, 205, 215))
        panels.append(im)
    out = Image.new("RGB", (960 * len(panels), 540))
    for i, im in enumerate(panels):
        out.paste(im, (960 * i, 0))
    return out


def seam(frames: np.ndarray) -> dict:
    """循环接缝：相邻帧的平均绝对差，和「最后一帧 → 第 0 帧」的差比一比。"""
    d = [float(np.abs(frames[(i + 1) % len(frames)] - frames[i]).mean()) for i in range(len(frames))]
    inner = np.array(d[:-1])
    return {"wrap_diff": round(d[-1], 5), "inner_mean": round(float(inner.mean()), 5), "inner_min": round(float(inner.min()), 5), "inner_max": round(float(inner.max()), 5)}


def main() -> int:
    OUT.mkdir(parents=True, exist_ok=True)
    summary = {}
    for name in NAMES:
        runs = []
        for k in range(2):
            with B.Browser() as b:
                frames, info = B.bake(b.page, name, {}, 128, 3)
                logs = list(b.logs)
            if k == 0:
                res = B.save_set(frames, info, OUT, name)
                first = frames
            else:
                res = B.save_set(frames, info, OUT / "_run2", name)
            runs.append({"res": res, "proc": b.proc_report, "console": logs})
        same = {t: runs[0]["res"][t]["sha256"] == runs[1]["res"][t]["sha256"] for t in runs[0]["res"]}
        fdiff = float(np.abs(first - frames).max())
        f8 = np.stack([B.quantize(f.astype(np.float64)) for f in first])
        n = len(f8)
        picks = [round(i * (n - 1) / 15) for i in range(16)]
        B.contact(f8, picks, 2, 8, f"{name}  {n} 帧 @{info['fps']} fps  8x8  格子 128 px（接触表 2 倍）").save(OUT / f"{name}_sheet.png")
        if PLATE is not None and PLATE.is_file():
            mock(name, f8).save(OUT / f"{name}_d1_mock.png")
        a = first[..., 3]
        white = (first[..., :3].min(axis=-1) > 0.8) & (a > 0.02)
        st = {"frames": n, "fps": info["fps"], "seconds": round(n / info["fps"], 3), "N": info["N"], "bake_seconds": info["seconds"], "renderer": info["renderer"],
              "atlases": runs[0]["res"], "determinism": {"two_fresh_browser_runs_png_identical": same, "float_max_abs_diff": fdiff},
              "edge_alpha_max": round(float(max(a[:, 0].max(), a[:, -1].max(), a[:, :, 0].max(), a[:, :, -1].max())), 5),
              "near_edge_alpha_max_4px": round(float(max(a[:, 4].max(), a[:, -5].max(), a[:, :, 4].max(), a[:, :, -5].max())), 4),
              "cover_max": round(float((a > 0.02).mean(axis=(1, 2)).max()), 3), "last_frame_alpha_max": round(float(a[-1].max()), 4),
              "near_white_share_of_covered_max": round(float((white.sum(axis=(1, 2)) / np.maximum(1, (a > 0.02).sum(axis=(1, 2)))).max()), 4),
              "proc": [r["proc"] for r in runs], "console": [r["console"] for r in runs]}
        if info["params"].get("loop"):
            st["loop_seam"] = seam(first)
        info["atlases"] = runs[0]["res"]
        info["layout"] = {"cols": 8, "rows": (n + 7) // 8, "order": "帧 0 在左上，行优先", "encoding": "RGB = sRGB 编码的线性预乘色；A = 线性不透明度", "loop": bool(info["params"].get("loop"))}
        (OUT / f"{name}_manifest.json").write_text(json.dumps(info, ensure_ascii=False, indent=1), encoding="utf-8")
        summary[name] = st
        print(name, json.dumps({k: v for k, v in st.items() if k not in ("atlases", "renderer", "proc", "console")}, ensure_ascii=False))
        print("   ", {t: (v["size"], v["gpu_kb_rgba8"], v["png_kb"]) for t, v in st["atlases"].items()}, "proc", st["proc"], "console", st["console"])
    (OUT / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=1), encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
