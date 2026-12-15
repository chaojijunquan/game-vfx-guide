#!/usr/bin/env python3
"""
record_gifs.py —— 从实验室 demo/vfx-lab.html 逐帧录 README 与指南用的 GIF，并截 images/lab-screenshot.png。

做法：每一帧都用 __lab.seek(t)（重置种子后按 1/60 固定步重放到 t，见 demo/engine/lab.js）再截画布，
所以同一命令两次录出的帧完全一样，和机器快慢无关。默认 ?forceWebGL=1&hud=0&paused=1&tier=high&seed=1
（WebGL2 后端：各家显卡画面最一致，见 source-notes/skill-content-plan.md §6）。
场景里的 extra 参数覆盖同名默认参数（URL 里每个键只出现一次：lab.js 的 URLSearchParams.get 只取第一个值，
重复的键会让 tier=med 之类的覆盖悄悄失效）。每段打开实验室后还会核对 __lab 的实际档位、种子、示范与开关和请求一致，不一致就报错退出。
例外是 gif12（HUD 读数特写，layout = hud）：读数按墙钟 15 Hz 采样、1 秒滑窗计闪光，逐帧 seek 会把峰值清零，
所以它实时播放、边播边截整页（画布 + HUD 读数行），再按截图时间戳重采样到固定帧率；读数和画面随机器快慢略有出入。

    python source-notes/record_gifs.py                    # 全部 GIF + 实验室截图（清掉不在清单里的旧 gif*.gif）
    python source-notes/record_gifs.py fireball shield    # 只录指定的
    python source-notes/record_gifs.py lab                # 只截实验室整页
    python source-notes/record_gifs.py --list             # 列出全部场景

依赖：playwright（Chrome 或 Playwright 自带 Chromium）、Pillow、ffmpeg（PATH 里的或 `pip install imageio-ffmpeg`）。
录完之后用 skills/game-vfx-eval/scripts/vfx_probe.py 逐个查光敏（每秒闪光次数、高亮屏占比），有 P0 不准入库。
"""
from __future__ import annotations

import io
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from urllib.parse import parse_qsl, urlencode

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tests" / "browser"))
from _harness import EnvError, browser_session  # noqa: E402

OUT = ROOT / "images"
LAB = "demo/vfx-lab.html"
BASE = "hud=0&paused=1&tier=high&seed=1&forceWebGL=1"
FPS = 20  # 默认帧率；快动作（刀光、像素冲刺）在场景里单写 fps 30
MAX_GIF_BYTES = 1_200_000  # 单个 GIF 上限（设计书 §6：≤1.2 MB，全部合计 ≤20 MB）
CANVAS = (960, 540)
LABEL_FG = (178, 184, 204)  # 标签用灰：Rec.601 亮度 < 200，不算进高亮屏占比
LABEL_BG = (14, 16, 29)


def clip(fx: str, t0: float, t1: float, label: tuple[str, str] = ("", ""), extra: str = "", crop=None) -> dict:
    """一段：示范 fx 从 t0 到 t1（秒，模拟时间）；label = (中文, 英文)；crop = 画布上的 (x, y, w, h)，默认整幅。"""
    return {"qs": merge_qs(f"fx={fx}&{BASE}", extra), "t0": t0, "t1": t1, "label": label, "crop": crop}


def merge_qs(base: str, extra: str = "") -> str:
    """合并查询串：extra 里的键覆盖 base 里的同名键，每个键只留一个（lab.js 的 URLSearchParams.get 只取第一个值）。"""
    params: dict[str, str] = {}
    for part in (base, extra):
        for k, v in parse_qsl(part, keep_blank_values=True):
            params[k] = v
    return urlencode(params, safe=",")


MID = (160, 90, 640, 360)    # 中景裁中间 2/3：特效在 480 宽里不至于太小
RIGHT = (320, 80, 640, 360)   # D1 命中点在画面右侧（木桩）；裁得再紧，放大后高亮屏占比会超过 8%
DASH = (150, 60, 760, 428)    # D7 冲刺起点到木桩

# 每个场景：layout = seq（几段首尾相接）或 grid（几段同时播、左右并排）；size = 每格输出尺寸
SCENES: dict[str, dict] = {
    "hero": {"file": "gif00-hero-showcase.gif", "layout": "seq", "size": (480, 270), "clips": [
        clip("D1", 0.8, 1.8, ("D1 火球命中", "D1 fireball"), crop=RIGHT),
        clip("D2", 0.75, 1.55, ("D2 三连刀光", "D2 slash combo"), crop=MID),
        clip("D4", 1.0, 1.9, ("D4 护盾受击 · 精防", "D4 shield · perfect"), "grade=perfect", crop=MID),
        clip("D6", 1.3, 2.4, ("D6 预警法阵 → 陨石", "D6 telegraph → meteor"), crop=MID),
        clip("D7", 0.15, 1.05, ("D7 像素冲刺斩", "D7 pixel dash"), crop=DASH),
    ]},
    "fireball": {"file": "gif01-fireball-impact.gif", "layout": "seq", "size": (480, 270), "clips": [
        clip("D1", 0.0, 3.0, ("D1 蓄力 → 飞行 → 命中 → 转烟", "D1 charge, fly, hit, smoke")),
    ]},
    "slash": {"file": "gif02-slash-combo.gif", "layout": "seq", "size": (480, 270), "fps": 30, "clips": [
        clip("D2", 0.0, 1.8, ("D2 三连：first / link / final", "D2 first / link / final"), crop=MID),
    ]},
    "dissolve": {"file": "gif03-dissolve.gif", "layout": "seq", "size": (480, 270), "clips": [
        clip("D3", 0.4, 2.4, ("D3 溶解：从头往下、边缘发光", "D3 dissolve top-down"), "cam=close"),
    ]},
    "shield": {"file": "gif04-shield-normal-vs-perfect.gif", "layout": "grid", "size": (360, 203), "clips": [
        clip("D4", 0.9, 2.6, ("普通格挡", "normal block"), "grade=normal", crop=MID),
        clip("D4", 0.9, 2.6, ("精防", "perfect parry"), "grade=perfect", crop=MID),
    ]},
    "shockwave": {"file": "gif05-shockwave.gif", "layout": "seq", "size": (480, 270), "clips": [
        clip("D5", 0.4, 2.6, ("D5 地面环 + 屏幕冲击波 + 地裂", "D5 ring + screen wave + cracks"), crop=MID),
    ]},
    "meteor": {"file": "gif06-telegraph-meteor.gif", "layout": "seq", "size": (480, 270), "clips": [
        clip("D6", 0.0, 3.4, ("D6 法阵揭示 → 预警 → 陨石命中", "D6 sigil, warning, meteor"), crop=MID),
    ]},
    "pixel": {"file": "gif07-pixel-dash.gif", "layout": "seq", "size": (480, 270), "fps": 30, "clips": [
        clip("D7", 0.0, 1.4, ("D7 像素 on（场景 1/16 分辨率）", "D7 pixel on"), crop=DASH),
        clip("D7", 0.0, 1.4, ("D7 像素 off 对照", "D7 pixel off"), "pixel=0", crop=DASH),
    ]},
    "status": {"file": "gif08-status-ambient.gif", "layout": "seq", "size": (480, 270), "clips": [
        clip("D8", 0.0, 4.0, ("D8 冰冻 · 火把 · 拾取 · 可交互高亮", "D8 freeze, torches, pickup, hover")),
    ]},
    "tiers": {"file": "gif09-tiers-high-med-low.gif", "layout": "grid", "size": (320, 180), "clips": [
        clip("D1", 0.9, 2.5, ("high", "high"), crop=RIGHT),
        clip("D1", 0.9, 2.5, ("med", "med"), "tier=med", crop=RIGHT),
        clip("D1", 0.9, 2.5, ("low", "low"), "tier=low", crop=RIGHT),
    ]},
    "hitfeel": {"file": "gif10-hitfeel-off-vs-on.gif", "layout": "grid", "size": (360, 203), "fps": 30, "clips": [
        clip("D2", 0.0, 1.6, ("打击感 OFF", "hit-feel OFF"), "hitfeel=off", crop=MID),
        clip("D2", 0.0, 1.6, ("打击感 ON", "hit-feel ON"), crop=MID),
    ]},
    "reduced": {"file": "gif11-reduced-flash-off-vs-on.gif", "layout": "grid", "size": (360, 203), "clips": [
        clip("D4", 0.9, 2.6, ("普通模式", "normal"), "grade=perfect&reduced=", crop=MID),
        clip("D4", 0.9, 2.6, ("减闪 + 减动", "reduced flash + motion"), "grade=perfect&reduced=flash,motion", crop=MID),
    ]},
    "hud": {"file": "gif12-hud-meters.gif", "layout": "hud", "size": (480, 270), "fps": 12, "dur": 4.0,
            "qs": "fx=D4&grade=perfect&tier=high&seed=1&forceWebGL=1", "crop": MID,
            "label": ("D4 精防 · 实验室 HUD 读数（实时）", "D4 perfect · lab HUD meters (live)"),
            "rows": ["backend", "tier", "draw", "particles", "cover", "bright", "flash", "alarm", "hit"]},
    "noon": {"file": "gif13-noon-readability.gif", "layout": "grid", "size": (360, 203), "clips": [
        clip("D6", 0.0, 2.6, ("暗场", "dark"), crop=MID),
        clip("D6", 0.0, 2.6, ("正午", "noon"), "bg=noon", crop=MID),
    ]},
    "fluid_fire": {"file": "gif15-fluid-fire-ring.gif", "layout": "seq", "size": (480, 270), "fps": 16, "clips": [
        clip("D9", 2.1, 3.5, ("D9 金属环穿火盆（流体障碍搅动）", "D9 ring through brazier"), "seed=7", crop=(80, 45, 800, 450)),
        clip("D9", 6.7, 7.6, ("D9 火把急停甩过头", "D9 torch overshoot"), "seed=7", crop=(80, 45, 800, 450)),
        clip("D9", 2.2, 3.2, ("D9 ?view=sim 流体场视图", "D9 ?view=sim fluid view"), "seed=7&view=sim", crop=(80, 45, 800, 450)),
    ]},
    "fluid_stream": {"file": "gif16-fluid-stream.gif", "layout": "seq", "size": (480, 270), "fps": 16, "clips": [
        clip("D10", 2.2, 3.6, ("D10 溪流绕石 · 木棍 V 形尾流", "D10 stream + rocks + stick wake"), "seed=7"),
        clip("D10", 5.1, 6.7, ("D10 落石溅水 · 平移环波 · 湿岸", "D10 splash + ring wave + wet bank"), "seed=7"),
    ]},
    "fluid_fireball": {"file": "gif17-fluid-fireball-vs-particles.gif", "layout": "seq", "size": (480, 270), "fps": 18, "clips": [
        clip("D11", 0.25, 2.65, ("D11 流体火球（上）vs D1 图集（下）", "D11 fluid (top) vs D1 atlas (bottom)"), "d11=compare&seed=7&once=1"),
    ]},
    "lightning": {"file": "gif18-lightning-afterglow.gif", "layout": "seq", "size": (480, 270), "fps": 18, "clips": [
        clip("D12", 0.55, 2.75, ("D12 分形先导 → 主击冲击波 → 电离烟", "D12 leader → strike → ion smoke"), "seed=7", crop=(80, 20, 800, 450)),
    ]},
    "wind_blade": {"file": "gif19-wind-blade-dust-devil.gif", "layout": "seq", "size": (480, 270), "fps": 16, "clips": [
        clip("D13", 0.20, 1.65, ("D13 新月风刃 + 地面流体尾流", "D13 wind blade + ground wake"), "seed=7"),
        clip("D13", 3.20, 5.00, ("D13 赛璐璐尘卷 + 旋涡尘裙", "D13 cel dust devil + skirt"), "seed=7"),
    ]},
}


def find_ffmpeg() -> str:
    exe = shutil.which("ffmpeg")
    if exe:
        return exe
    try:
        import imageio_ffmpeg  # type: ignore
        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception as exc:
        raise SystemExit("ffmpeg not found: install ffmpeg or `pip install imageio-ffmpeg`") from exc


def load_font(size: int):
    """有 CJK 字体就用中文标签，没有就退回英文标签（返回 (font, use_zh)）。"""
    for p in ("C:/Windows/Fonts/msyh.ttc", "C:/Windows/Fonts/simhei.ttf", "/System/Library/Fonts/PingFang.ttc",
              "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc"):
        if Path(p).exists():
            return ImageFont.truetype(p, size), True
    return ImageFont.load_default(), False


def open_lab(page, base: str, qs: str) -> None:
    page.goto(f"{base}/{LAB}?{qs}", wait_until="load")
    page.wait_for_function("() => (window.__lab && window.__lab.ready) || /初始化失败/.test(document.getElementById('status')?.textContent || '')",
                           timeout=90000)
    status = page.evaluate("() => document.getElementById('status').textContent")
    if "初始化失败" in status:
        raise RuntimeError(f"lab init failed for {qs}: {status[:300]}")


def check_lab_state(page, qs: str) -> None:
    """核对实验室实际状态与请求一致：URL 里没有重复键；fx / tier / seed / bg / cam / hitfeel / reduced 和 __lab 读到的一致。
    不一致就抛错（之前 gif09 的 BASE 带 tier=high、extra 又追加 tier=med，三格实际都是 high，就是这类问题）。"""
    pairs = parse_qsl(qs, keep_blank_values=True)
    keys = [k for k, _ in pairs]
    dup = sorted({k for k in keys if keys.count(k) > 1})
    if dup:
        raise RuntimeError(f"duplicate query keys {dup} in {qs!r}")
    want = dict(pairs)
    got = page.evaluate("""() => { const L = window.__lab, P = L.params;
        return { fx: P.fx, tier: L.director.tier, auto: !!L.director.auto, seed: L.director.seed, bg: P.bg, cam: P.cam,
                 hitfeel: P.hitfeel, reducedFlash: P.reducedFlash, reducedMotion: P.reducedMotion,
                 search: Array.from(new URLSearchParams(location.search).keys()) }; }""")
    bad = []
    if len(got["search"]) != len(set(got["search"])):
        bad.append(f"page URL has duplicate keys {got['search']}")
    if "fx" in want and got["fx"] != want["fx"].upper():
        bad.append(f"fx {got['fx']} != {want['fx']}")
    if want.get("tier") in ("low", "med", "high") and (got["tier"] != want["tier"] or got["auto"]):
        bad.append(f"tier {got['tier']} (auto={got['auto']}) != {want['tier']}")
    if "seed" in want and int(got["seed"]) != (int(want["seed"]) & 0xFFFFFFFF):
        bad.append(f"seed {got['seed']} != {want['seed']}")
    for k in ("bg", "cam"):
        if k in want and got[k] != want[k]:
            bad.append(f"{k} {got[k]} != {want[k]}")
    if "hitfeel" in want and got["hitfeel"] != (want["hitfeel"] != "off"):
        bad.append(f"hitfeel {got['hitfeel']} != {want['hitfeel']}")
    if "reduced" in want:
        r = {s.strip() for s in want["reduced"].split(",")}
        if got["reducedFlash"] != ("flash" in r) or got["reducedMotion"] != ("motion" in r):
            bad.append(f"reduced flash={got['reducedFlash']} motion={got['reducedMotion']} != {want['reduced']!r}")
    if bad:
        raise RuntimeError(f"lab state mismatch for {qs!r}: " + "; ".join(bad) + " | got " + json.dumps(got))


def shoot(page, t: float) -> Image.Image:
    page.evaluate("async (t) => { __lab.seek(t); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); }", t)
    return Image.open(io.BytesIO(page.locator("#view canvas").screenshot())).convert("RGB")


def panel(im: Image.Image, c: dict, size: tuple[int, int], font, use_zh: bool) -> Image.Image:
    if c["crop"]:
        x, y, w, h = c["crop"]
        im = im.crop((x, y, x + w, y + h))
    im = im.resize(size, Image.Resampling.LANCZOS)
    text = c["label"][0] if use_zh else c["label"][1]
    if text:
        dr = ImageDraw.Draw(im)
        tw = dr.textlength(text, font=font)
        dr.rectangle((4, 4, 12 + tw, 8 + font.size + 6), fill=LABEL_BG)
        dr.text((8, 6), text, fill=LABEL_FG, font=font)
    return im


def frames_of(page, base: str, c: dict, fps: int) -> list[Image.Image]:
    open_lab(page, base, c["qs"])
    check_lab_state(page, c["qs"])
    n = max(1, round((c["t1"] - c["t0"]) * fps))
    return [shoot(page, round(c["t0"] + k / fps, 4)) for k in range(n)]


def encode_gif(ffmpeg: str, frames: list[Image.Image], fps: int, out: Path) -> None:
    """调色板 GIF、不抖动（时间上稳定，不会给闪光计数添噪声）。超过 MAX_GIF_BYTES 就逐级减色；减到 48 色还超就报 WARN（该缩短片段了）。"""
    with tempfile.TemporaryDirectory() as tmp:
        d = Path(tmp)
        for i, f in enumerate(frames):
            f.save(d / f"f{i:04d}.png")
        for colors in (128, 96, 64, 48):
            graph = (f"split[a][b];[a]palettegen=max_colors={colors}:stats_mode=full:reserve_transparent=0[p];"
                     "[b][p]paletteuse=dither=none")
            subprocess.run([ffmpeg, "-y", "-loglevel", "error", "-framerate", str(fps), "-i", str(d / "f%04d.png"),
                            "-filter_complex", graph, "-loop", "0", str(out)], check=True)
            if out.stat().st_size <= MAX_GIF_BYTES:
                break
        tag = "" if out.stat().st_size <= MAX_GIF_BYTES else "  [WARN] over size cap"
        print(f"       palette {colors} colors{tag}")


HUD_ROW_H = 18      # 每行读数在 GIF 里占的高度（HUD 原始行高约 17.4 px，1:1 不缩放，保证小字可读）
HUD_PAD = 6


def hud_frames(browser, base: str, sc: dict, font, use_zh: bool) -> list[Image.Image]:
    """gif12：实时播放（不暂停、HUD 打开），连续截「画布 + HUD」，按时间戳最近邻重采样到 sc["fps"]。
    上半部 = 画布裁 sc["crop"] 缩到 sc["size"]；下半部 = sc["rows"] 指定的 HUD 读数行，原尺寸逐行贴上（加 t= 那行备注）。"""
    import time
    ctx = browser.new_context(viewport={"width": 1320, "height": 900}, device_scale_factor=1)
    page = ctx.new_page()
    try:
        open_lab(page, base, sc["qs"])
        check_lab_state(page, sc["qs"])
        geo = page.evaluate("""(keys) => {
            const r = (el) => { const b = el.getBoundingClientRect(); return [b.x, b.y, b.width, b.height]; };
            return { canvas: r(document.querySelector('#view canvas')), hud: r(document.getElementById('hud')),
                     rows: keys.map((k) => r(document.querySelector(`.hud-value[data-key="${k}"]`).parentElement)),
                     note: r(document.querySelector('#hud .hud-note')) };
        }""", sc["rows"])
        cx, cy, cw, ch = geo["canvas"]
        hx, hy, hw, hh = geo["hud"]
        x0, y0 = int(cx), int(cy)
        clip = {"x": x0, "y": y0, "width": int(max(cx + cw, hx + hw)) - x0 + 1, "height": int(hy + hh) - y0 + 1}
        page.wait_for_timeout(500)
        page.evaluate("() => __lab.replay()")
        shots: list[tuple[float, bytes]] = []
        t0 = time.perf_counter()
        while True:
            t = time.perf_counter() - t0
            if t > sc["dur"] + 0.1:
                break
            shots.append((t, page.screenshot(clip=clip)))
    finally:
        ctx.close()
    fps, size = sc["fps"], sc["size"]
    W = size[0]
    rows = [geo["rows"][i] for i in range(len(sc["rows"]))] + [geo["note"]]
    H = size[1] + HUD_PAD * 2 + HUD_ROW_H * len(rows)
    sx = int(round(min(r[0] for r in rows))) - x0
    out = []
    n = max(1, round(sc["dur"] * fps))
    for k in range(n):
        want = k / fps
        t, b = min(shots, key=lambda s: abs(s[0] - want))
        im = Image.open(io.BytesIO(b)).convert("RGB")
        x, y, w, h = sc["crop"]
        view = im.crop((int(cx) - x0 + x, int(cy) - y0 + y, int(cx) - x0 + x + w, int(cy) - y0 + y + h))
        top = panel(view, {"crop": None, "label": sc["label"]}, size, font, use_zh)
        sheet = Image.new("RGB", (W, H), LABEL_BG)
        sheet.paste(top, (0, 0))
        for j, (rx, ry, rw, rh) in enumerate(rows):
            ry0 = int(round(ry)) - y0
            strip = im.crop((sx, ry0, sx + W - 2 * HUD_PAD, ry0 + HUD_ROW_H))
            sheet.paste(strip, (HUD_PAD, size[1] + HUD_PAD + j * HUD_ROW_H))
        out.append(sheet)
    print(f"       live capture: {len(shots)} shots in {shots[-1][0]:.2f} s ({len(shots) / max(shots[-1][0], 1e-6):.1f}/s)")
    return out


def record_scene(page, base: str, name: str, ffmpeg: str, browser=None) -> None:
    sc = SCENES[name]
    size = sc["size"]
    fps = sc.get("fps", FPS)
    font, use_zh = load_font(15 if size[0] >= 480 else 13)
    if sc["layout"] == "hud":
        frames = hud_frames(browser, base, sc, font, use_zh)
    elif sc["layout"] == "seq":
        frames = [panel(im, c, size, font, use_zh) for c in sc["clips"] for im in frames_of(page, base, c, fps)]
    else:
        cols = [[panel(im, c, size, font, use_zh) for im in frames_of(page, base, c, fps)] for c in sc["clips"]]
        n = min(len(col) for col in cols)
        gap = 4
        frames = []
        for k in range(n):
            sheet = Image.new("RGB", (size[0] * len(cols) + gap * (len(cols) - 1), size[1]), LABEL_BG)
            for j, col in enumerate(cols):
                sheet.paste(col[k], (j * (size[0] + gap), 0))
            frames.append(sheet)
    out = OUT / sc["file"]
    encode_gif(ffmpeg, frames, fps, out)
    print(f"  [OK] {out.name}: {len(frames)} frames @ {fps} fps, {frames[0].size[0]}x{frames[0].size[1]}, {out.stat().st_size / 1024:.0f} KB")


def capture_lab(browser, base: str) -> None:
    """实验室整页（WebGPU 主线、HUD 打开）：D6 陨石命中后，读数已采样过。"""
    ctx = browser.new_context(viewport={"width": 1320, "height": 900}, device_scale_factor=1)
    page = ctx.new_page()
    try:
        open_lab(page, base, "fx=D6&seed=1&tier=high")
        page.wait_for_timeout(2500)  # 实时播一会儿，让 HUD 读数与峰值有值
        page.evaluate("async () => { __lab.seek(1.75); await new Promise((r) => setTimeout(r, 600)); }")
        out = OUT / "lab-screenshot.png"
        page.screenshot(path=str(out), full_page=False)
        print(f"  [OK] {out.name}: {out.stat().st_size / 1024:.0f} KB")
    finally:
        ctx.close()


def main(argv: list[str]) -> int:
    if "--list" in argv:
        for k, v in SCENES.items():
            print(f"{k:10s} {v['file']}")
        return 0
    names = [a for a in argv if a != "lab"] if argv else list(SCENES)
    want_lab = not argv or "lab" in argv
    bad = [n for n in names if n not in SCENES]
    if bad:
        print(f"unknown scene(s): {bad}; choose from {list(SCENES)} or 'lab'")
        return 2
    OUT.mkdir(parents=True, exist_ok=True)
    if not argv:
        valid = {v["file"] for v in SCENES.values()}
        for p in OUT.glob("gif*.gif"):
            if p.name not in valid:
                p.unlink()
                print(f"  [CLEAN] removed stale {p.name}")
    ffmpeg = find_ffmpeg() if names else ""
    try:
        with browser_session() as (browser, base, _info):
            if names:
                ctx = browser.new_context(viewport={"width": 1400, "height": 900}, device_scale_factor=1)
                page = ctx.new_page()
                errors: list[str] = []
                page.on("pageerror", lambda e: errors.append(str(e)[:200]))
                for n in names:
                    record_scene(page, base, n, ffmpeg, browser)
                ctx.close()
                if errors:
                    print("[WARN] page errors:", errors[:5])
            if want_lab:
                capture_lab(browser, base)
    except EnvError as e:
        print(f"[ENV] {e}")
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
