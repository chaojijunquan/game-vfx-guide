"""D11 流体火球 + 爆燃全套取证脚本（仅写仓外目录，支持 preview 快速出图与 final 全量含 3×480 短片 + 0.25× 慢放对照 + K3 审计）。

用法：
  python -B tests/browser/d11_shots.py --out <仓外目录> [--preview] [--seconds 8]
  不写 --out 就输出到 $VFX_OUT_DIR/vfx-d11，没设这个环境变量用系统临时目录。
"""
from __future__ import annotations

import argparse
import io
import json
import os
import sys
import tempfile
import time
from pathlib import Path

from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(HERE))

from _harness import browser_session  # noqa: E402
from lab_sections import common  # noqa: E402

LAB = "demo/vfx-lab.html"

REF_MANEKI = Path("D:/PROJ-AIs/AI-Gemini/AI-Gemini-Base/_ref_/fx/_bench/francosae__maneki-vfx/deck-explosion-detail-sheet.png")
DEFAULT_OUT = Path(os.environ.get("VFX_OUT_DIR") or tempfile.gettempdir()) / "vfx-d11"

JS_SEEK = """async (t) => {
  __lab.seek(t);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  return __vfx.demo().inspect();
}"""

JS_STEP_TO = """async (targetT) => {
  const cur = __lab.director.time;
  const dn = Math.round((targetT - cur) * 60);
  if (dn < 0) __lab.seek(targetT);
  else if (dn > 0) await __vfx.step(dn);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  return __vfx.demo().inspect();
}"""


def _grab(page) -> Image.Image:
    return Image.open(io.BytesIO(page.locator("#view canvas").screenshot())).convert("RGB")


def _label_tile(im: Image.Image, text: str, size: tuple[int, int] = (480, 270)) -> Image.Image:
    tile = im.convert("RGB").resize(size, Image.BILINEAR)
    draw = ImageDraw.Draw(tile)
    draw.rectangle([4, 4, min(size[0] - 4, 8 + len(text) * 8), 24], fill=(10, 12, 18))
    draw.text((8, 8), text, fill=(245, 240, 220))
    return tile


def _make_grid(tiles: list[Image.Image], cols: int, pad: int = 6) -> Image.Image:
    if not tiles:
        return Image.new("RGB", (64, 64), (12, 12, 16))
    tw, th = tiles[0].size
    rows = (len(tiles) + cols - 1) // cols
    W = cols * tw + (cols - 1) * pad
    H = rows * th + (rows - 1) * pad
    out = Image.new("RGB", (W, H), (14, 16, 22))
    for i, im in enumerate(tiles):
        r, c = divmod(i, cols)
        out.paste(im, (c * (tw + pad), r * (th + pad)))
    return out


def _open(page, base_url: str, qs: str):
    page.goto(f"{base_url}/{LAB}?{qs}", wait_until="load")
    page.wait_for_function("() => window.__lab && window.__lab.ready", timeout=90000)
    page.wait_for_timeout(150)


def _capture_strip(page, base_url: str, qs: str, times: list[float], labels: list[str], out_path: Path, cols: int = 4) -> list[Image.Image]:
    _open(page, base_url, qs)
    imgs = []
    tiles = []
    for i, t in enumerate(times):
        page.evaluate(JS_SEEK if i == 0 else JS_STEP_TO, t)
        im = _grab(page)
        imgs.append(im)
        tiles.append(_label_tile(im, labels[i]))
    _make_grid(tiles, cols).save(out_path)
    return imgs


def _audit_k3_from_frames(clip_dir: Path, prefix: str, clean_ref: Image.Image, n_frames: int) -> dict:
    """严格按 G6 §3.0 K3 全分辨率口径：
    相对同视角无特效基准帧通道差 > 24 视为特效像素；取特效面积峰值帧后第 3 帧起，
    三通道均 ≥ 243 的饱和白像素占特效像素比例最大值 ≤ 15%。"""
    cw, ch = clean_ref.size
    cpx = clean_ref.convert("RGB").load()
    fx_counts = []
    white_pcts = []
    for k in range(n_frames):
        im = Image.open(clip_dir / f"{prefix}-{k:04d}.png").convert("RGB")
        px = im.load()
        fx = 0
        sat_w = 0
        for y in range(ch):
            for x in range(cw):
                r, g, b = px[x, y]
                cr, cg, cb = cpx[x, y]
                if max(abs(r - cr), abs(g - cg), abs(b - cb)) > 24:
                    fx += 1
                    if r >= 243 and g >= 243 and b >= 243:
                        sat_w += 1
        fx_counts.append(fx)
        white_pcts.append((100.0 * sat_w / fx) if fx > 0 else 0.0)
    peak_idx = max(range(n_frames), key=lambda i: fx_counts[i]) if n_frames else 0
    post3 = white_pcts[peak_idx + 3:] if peak_idx + 3 < n_frames else []
    max_post3 = max(post3) if post3 else 0.0
    return {
        "frames": n_frames,
        "peakAreaFrame": peak_idx,
        "peakAreaPx": fx_counts[peak_idx] if n_frames else 0,
        "maxWhitePctPost3": round(max_post3, 3),
        "limitPct": 15.0,
        "k3Pass": max_post3 <= 15.0,
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=str(DEFAULT_OUT))
    ap.add_argument("--preview", action="store_true", help="快速预览模式：只拍静态对照图，跳过 3×480 短片与 0.25x 慢放")
    ap.add_argument("--seconds", type=float, default=8.0, help="60 fps 短片时长（默认 8 s / 480 帧）")
    args = ap.parse_args()

    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    t0 = time.perf_counter()

    key_times = [0.40, 0.72, 0.95, 1.06, 1.1333, 1.25, 1.55, 2.20]
    key_labels = ["0.40s charge", "0.72s launch", "0.95s flight", "1.06s tail+relay", "1.13s HIT handoff", "1.25s expand", "1.55s roll+ring", "2.20s mushroom"]

    page_errors: list[str] = []
    console_errors: list[str] = []
    with browser_session("chrome") as (browser, base_url, _info):
        ctx = browser.new_context(viewport={"width": 960, "height": 540}, device_scale_factor=1)
        page = ctx.new_page()
        page.on("pageerror", lambda err: page_errors.append(str(err)))
        page.on("console", lambda msg: console_errors.append(msg.text) if msg.type == "error" else None)
        # 1) 中景 8 格关键节拍图（high 暗场）
        mid_imgs = _capture_strip(page, base_url, "fx=D11&tier=high&seed=7&paused=1&hud=0&once=1", key_times, key_labels, out_dir / "mid_strip.png", cols=4)
        mid_imgs[2].save(out_dir / "shot_flight_095.png")
        mid_imgs[4].save(out_dir / "shot_hit_113.png")
        mid_imgs[5].save(out_dir / "shot_expand_125.png")
        mid_imgs[6].save(out_dir / "shot_roll_155.png")
        mid_imgs[7].save(out_dir / "shot_mushroom_220.png")

        # 2) 近景 8 格（cam=close）
        _capture_strip(page, base_url, "fx=D11&tier=high&seed=7&paused=1&hud=0&once=1&cam=close", key_times, [f"close {s}" for s in key_labels], out_dir / "near_strip.png", cols=4)

        # 3) 正午暗场对比页（mid + close）
        noon_imgs = _capture_strip(page, base_url, "fx=D11&tier=high&seed=7&paused=1&hud=0&once=1&bg=noon", [0.40, 0.95, 1.1333, 1.45],
                                   ["noon 0.40s", "noon 0.95s", "noon 1.13s HIT", "noon 1.45s"], out_dir / "noon_strip.png", cols=4)
        _make_grid([
            _label_tile(mid_imgs[2], "dark 0.95s flight"),
            _label_tile(mid_imgs[4], "dark 1.13s HIT"),
            _label_tile(mid_imgs[6], "dark 1.55s blast"),
            _label_tile(noon_imgs[1], "noon 0.95s flight"),
            _label_tile(noon_imgs[2], "noon 1.13s HIT"),
            _label_tile(noon_imgs[3], "noon 1.45s blast"),
        ], cols=3).save(out_dir / "noon_compare.png")

        # 4) 三档同帧横排对照（high / med / low × 4 关键时刻）
        tier_tiles = []
        tier_ts = [0.40, 0.95, 1.1333, 1.55]
        for tier in ("high", "med", "low"):
            _open(page, base_url, f"fx=D11&tier={tier}&seed=7&paused=1&hud=0&once=1")
            for i, t in enumerate(tier_ts):
                page.evaluate(JS_SEEK if i == 0 else JS_STEP_TO, t)
                tier_tiles.append(_label_tile(_grab(page), f"{tier} {t:.2f}s"))
        _make_grid(tier_tiles, cols=4).save(out_dir / "tiers_compare.png")

        # 5) ?d11=compare 并排对照 D1 图集火球（6 关键时刻）
        _capture_strip(page, base_url, "fx=D11&tier=high&seed=7&paused=1&hud=0&once=1&d11=compare",
                       [0.40, 0.88, 1.00, 1.1333, 1.38, 1.90],
                       ["cmp 0.40s charge", "cmp 0.88s flight", "cmp 1.00s tail", "cmp 1.13s HIT", "cmp 1.38s roll", "cmp 1.90s rise"],
                       out_dir / "compare_d1_strip.png", cols=3)

        # 6) 迎面机位 cam=fps + 侧面 cam=side + action
        fps_tiles = []
        for cam in ("fps", "side", "action"):
            _open(page, base_url, f"fx=D11&tier=high&seed=7&paused=1&hud=0&once=1&cam={cam}")
            for i, t in enumerate([0.95, 1.1333]):
                page.evaluate(JS_SEEK if i == 0 else JS_STEP_TO, t)
                fps_tiles.append(_label_tile(_grab(page), f"cam={cam} {t:.2f}s"))
        _make_grid(fps_tiles, cols=3).save(out_dir / "cams_fps_side_action.png")

        # 7) ?view=sim 流体调试视图对照
        _capture_strip(page, base_url, "fx=D11&tier=high&seed=7&paused=1&hud=0&once=1&view=sim",
                       [0.40, 0.98, 1.1333, 1.45],
                       ["sim 0.40s swirl", "sim 0.98s tail", "sim 1.13s copyFrom", "sim 1.45s wall roll"],
                       out_dir / "view_sim_strip.png", cols=4)

        # 8) 连放退路与被拒暗画取证（?gap=0.5）
        _capture_strip(page, base_url, "fx=D11&tier=high&seed=7&paused=1&hud=0&gap=0.5",
                       [1.1333, 1.45, 1.65, 2.15],
                       ["gap0.5 1.13s #1 HIT", "gap0.5 1.45s #2 dim flight", "gap0.5 1.65s #2 fallback", "gap0.5 2.15s #3+blast"],
                       out_dir / "rapid_fallback_strip.png", cols=4)

        # 9) WebGL2 对照（?forceWebGL=1）
        _capture_strip(page, base_url, "fx=D11&tier=high&seed=7&paused=1&hud=0&once=1&forceWebGL=1",
                       [0.40, 0.95, 1.1333, 1.55],
                       ["WebGL2 0.40s", "WebGL2 0.95s", "WebGL2 1.13s HIT", "WebGL2 1.55s"],
                       out_dir / "webgl2_strip.png", cols=4)

        # 10) 与成品锚点 deck-explosion-detail-sheet.png 并排对照页
        if REF_MANEKI.exists():
            common.ref_side_by_side(
                [mid_imgs[4], mid_imgs[5], mid_imgs[6], mid_imgs[7]],
                REF_MANEKI,
                out_dir / "ref_maneki_side_by_side.png",
                height=360,
                labels=["D11 HIT", "D11 expand", "D11 roll", "D11 rise", "maneki ref"],
            )

        # 11) 2 种子 × 暗场 / 游戏场景（bg=scene）接触表
        contact_tiles = []
        for bg in ("dark", "scene"):
            for seed in (1, 7):
                _open(page, base_url, f"fx=D11&tier=high&seed={seed}&paused=1&hud=0&once=1&bg={bg}")
                for i, t in enumerate([0.95, 1.1333, 1.55]):
                    page.evaluate(JS_SEEK if i == 0 else JS_STEP_TO, t)
                    contact_tiles.append(_label_tile(_grab(page), f"{bg} s{seed} {t:.2f}s"))
        _make_grid(contact_tiles, cols=3).save(out_dir / "contact_dark_scene.png")

        # 12) final 模式：3×480 帧 60 fps 短片 + 同视角无特效基准帧 + K3 审计 + 0.25x 并排慢放（1/240 s seek）
        k3_summary = {}
        if not args.preview:
            for tier in ("high", "med", "low"):
                _open(page, base_url, f"fx=D11&tier={tier}&seed=7&paused=1&hud=0&noeffect=1")
                page.evaluate(JS_SEEK, 0.05)
                clean_im = _grab(page)
                clean_im.save(out_dir / f"clean_ref_{tier}.png")

                clip_dir = out_dir / f"clip60_{tier}"
                clip_dir.mkdir(parents=True, exist_ok=True)
                n_frames = int(round(args.seconds * 60))
                _open(page, base_url, f"fx=D11&tier={tier}&seed=7&paused=1&hud=0")
                page.evaluate(JS_SEEK, 0.0)
                canvas = page.locator("#view canvas")
                for k in range(n_frames):
                    if k > 0:
                        page.evaluate("async () => { await __vfx.step(1); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); }")
                    canvas.screenshot(path=str(clip_dir / f"clip-{k:04d}.png"))
                (clip_dir / "clip.json").write_text(json.dumps({"t0": 0.0, "fps": 60, "frames": n_frames, "tier": tier}, ensure_ascii=False), encoding="utf-8", newline="\n")
                k3_summary[tier] = _audit_k3_from_frames(clip_dir, "clip", clean_im, n_frames)

            (out_dir / "k3_summary.json").write_text(json.dumps(k3_summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")

            # 0.25× 慢放对照（?d11=compare，0.80–1.80 s 按 1/240 s = 240 帧 seek，不改 lab.js）
            slow_dir = out_dir / "compare_025x"
            slow_dir.mkdir(parents=True, exist_ok=True)
            _open(page, base_url, "fx=D11&tier=high&seed=7&paused=1&hud=0&once=1&d11=compare")
            canvas = page.locator("#view canvas")
            slow_frames = 240
            for k in range(slow_frames):
                t = 0.80 + k / 240.0
                page.evaluate(JS_SEEK, t)
                canvas.screenshot(path=str(slow_dir / f"slow-{k:04d}.png"))
            (slow_dir / "slow.json").write_text(json.dumps({"t0": 0.80, "stepS": 1 / 240.0, "frames": slow_frames, "speed": "0.25x"}, ensure_ascii=False), encoding="utf-8", newline="\n")
        ctx.close()

    all_errors = [f"pageerror: {e}" for e in page_errors] + [f"console.error: {e}" for e in console_errors]
    print(json.dumps({
        "out": str(out_dir),
        "preview": args.preview,
        "wall_s": round(time.perf_counter() - t0, 2),
        "k3": k3_summary,
        "errors": all_errors,
    }, ensure_ascii=False))
    if all_errors:
        for e in all_errors:
            print(e, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
