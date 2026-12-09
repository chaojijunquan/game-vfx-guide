#!/usr/bin/env python3
"""接触表。按固定步截 960×540，拼成给非作者看的一组图。截图只写系统临时目录。

用法：
  python tests/browser/contact_sheet.py --demo d1 --matrix --self-check
  python tests/browser/contact_sheet.py --demo d1 --seed 1 --bg scene --cam action

退出码与 lab_check.py 相同：0 通过，1 断言或页面失败，2 只用于环境（浏览器起不来）和仓内 --out。
"""
from __future__ import annotations

import argparse
import io
import json
import math
import sys
import tempfile
import time
from pathlib import Path

from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _harness import EnvError  # noqa: E402
from _metrics import expand_bbox, frame_metrics  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
LAB = "demo/vfx-lab.html"
FRAME_W, FRAME_H = 960, 540
SHEET_COLS, SHEET_ROWS = 5, 4
CELL = (320, 180)
DETAIL_CELL = (480, 270)
PHASE_WEIGHTS = (2, 8, 4, 4, 2)
RESAMPLE = Image.Resampling.LANCZOS

FILES = {
    "sheet.png": (1600, 720),
    "detail.png": (2400, 1080),
    "peak.png": (FRAME_W, FRAME_H),
    "peak_128.png": (128, 72),
    "strip.png": (2560, 180),
    "side.png": (FRAME_W, FRAME_H),
    "top.png": (FRAME_W, FRAME_H),
    "crowd.png": (1280, 180),
    "baseline.png": (FRAME_W, FRAME_H),
}

CAMS = ("action", "wuxia", "far", "iso", "fps", "shoulder", "side", "top")
CROP_WIDE = 0.60


def js_round(x: float) -> int:
    """与 JS Math.round 一致：半数朝 +∞。"""
    return int(math.floor(float(x) + 0.5))


def snap_time(t: float) -> float:
    return js_round(float(t) * 60) / 60.0


def to_step(t: float) -> int:
    return max(0, js_round(float(t) * 60))


def phase_counts(n: int) -> tuple[int, int, int, int, int]:
    """把 (2, 8, 4, 4, 2) 按最大余数法缩放到 n 帧。"""
    weights = PHASE_WEIGHTS
    total = sum(weights)
    if n <= 0:
        return (0, 0, 0, 0, 0)
    raw = [w * n / total for w in weights]
    base = [int(math.floor(x)) for x in raw]
    left = n - sum(base)
    order = sorted(range(len(weights)), key=lambda i: (-(raw[i] - base[i]), i))
    for i in order[:left]:
        base[i] += 1
    return (base[0], base[1], base[2], base[3], base[4])


def _uniform(a: float, b: float, k: int) -> list[float]:
    if k <= 0:
        return []
    if k == 1 or b < a:
        return [a] * k
    return [a + (b - a) * i / (k - 1) for i in range(k)]


def _strict(steps: list[int]) -> list[int]:
    out: list[int] = []
    prev = -1
    for s in steps:
        if s < 0:
            s = 0
        if s <= prev:
            s = prev + 1
        out.append(s)
        prev = s
    return out


def frame_steps(th, te, n: int = 20) -> list[int]:
    """命中时刻 Th、结束时刻 Te（秒）、帧数 → 严格递增的固定步号。

    Th 为空时从 0 到 Te 均匀取。Th、Te 先对齐到 1/60。撞步往后挪一步。
    """
    n = int(n)
    if n <= 0:
        return []
    if te is None:
        te = 0.0
    te_s = snap_time(te)
    if th is None:
        return _strict([to_step(t) for t in _uniform(0.0, te_s, n)])
    th_s = snap_time(th)
    dur = te_s - th_s
    counts = phase_counts(n)
    bounds = (
        (0.25 * th_s, 0.75 * th_s),
        (th_s - 2.0 / 60.0, th_s + 5.0 / 60.0),
        (th_s + 6.0 / 60.0, th_s + 0.35 * dur),
        (th_s + 0.35 * dur, th_s + 0.8 * dur),
        (th_s + 0.9 * dur, te_s - 1.0 / 60.0),
    )
    times: list[float] = []
    for (a, b), k in zip(bounds, counts):
        times.extend(_uniform(a, b, k))
    return _strict([to_step(t) for t in times])


def frame_phases(th, n: int = 20) -> list[str]:
    n = int(n)
    if th is None:
        return ["uniform"] * n
    names = ("telegraph", "impact", "body", "tail", "fade")
    out: list[str] = []
    for name, k in zip(names, phase_counts(n)):
        out.extend([name] * k)
    return out


def strip_indices(phases: list[str]) -> list[int]:
    """冲击条用的帧下标。有命中窗时用那 8 帧；没有命中时间时从均匀序列里另取 8 帧。"""
    impact = [i for i, name in enumerate(phases) if name == "impact"]
    if impact:
        return impact
    n = len(phases)
    if n <= 0:
        return []
    if n <= 8:
        return list(range(n))
    out: list[int] = []
    prev = -1
    for i in range(8):
        s = js_round(i * (n - 1) / 7)
        if s <= prev:
            s = prev + 1
        if s >= n:
            s = n - 1
        out.append(s)
        prev = s
    return out


def peak_index(phases: list[str], bright: list[float]) -> int:
    """有命中窗时在冲击条里挑最亮帧。没有命中时间时扫描全部帧，不限于冲击条那 8 帧。"""
    if any(name == "impact" for name in phases):
        pool = [i for i, name in enumerate(phases) if name == "impact"]
    else:
        pool = list(range(len(bright)))
    if not pool:
        return 0
    return max(pool, key=lambda i: (bright[i], -i))


def is_gpu_environment(text: str) -> bool:
    """只有拿不到适配器或建上下文失败才算环境问题。报文里带 gpu / webgl 不够。"""
    low = text.lower()
    if "unable to create webgpu adapter" in low:
        return True
    if "unable to create webgl" in low or "failed to create webgl" in low:
        return True
    names_api = "webgl" in low or "webgpu" in low
    failed = "fail" in low or "unable" in low or "could not" in low
    return names_api and "context" in low and failed


def classify_capture(requested_demo: str, requested_cam: str | None, actual: dict) -> str:
    """ok：请求与页面一致。param：未知示范或机位（退出码 2）。mismatch：回退后不一致（退出码 1）。"""
    if requested_cam is not None and requested_cam not in CAMS:
        return "param"
    if not actual.get("demoKnown", False) or not actual.get("camKnown", False):
        return "param"
    if actual.get("demo") != requested_demo or actual.get("cam") != requested_cam:
        return "mismatch"
    return "ok"


def output_is_inside_repo(path: Path) -> bool:
    """resolve() 会跟着符号链接走到最终路径。"""
    try:
        path.resolve().relative_to(ROOT.resolve())
        return True
    except ValueError:
        return False


def assert_outside_repo(path: Path) -> None:
    if output_is_inside_repo(path):
        raise EnvError(f"产物落在仓库内，拒绝写入：{path}")


def _q(x: float) -> float:
    return round(float(x), 6)


def _png_bytes(im: Image.Image) -> bytes:
    buf = io.BytesIO()
    im.save(buf, format="PNG", compress_level=3)
    return buf.getvalue()


def _save(im: Image.Image, path: Path) -> None:
    assert_outside_repo(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    assert_outside_repo(path)
    path.write_bytes(_png_bytes(im))


def _grid(images: list[Image.Image], cols: int, cell: tuple[int, int]) -> Image.Image:
    rows = math.ceil(len(images) / cols) if images else 1
    sheet = Image.new("RGB", (cols * cell[0], rows * cell[1]), (0, 0, 0))
    for i, im in enumerate(images):
        cell_im = im if im.size == cell else im.resize(cell, RESAMPLE)
        sheet.paste(cell_im, ((i % cols) * cell[0], (i // cols) * cell[1]))
    return sheet


def _label_sheet(images: list[Image.Image], steps: list[int]) -> Image.Image:
    cells = []
    for im, step in zip(images, steps):
        cell = im.resize(CELL, RESAMPLE)
        ms = js_round(step * 1000 / 60)
        text = f"#{step} {ms}"
        draw = ImageDraw.Draw(cell)
        x, y = 4, 3
        for ox in (-1, 0, 1):
            for oy in (-1, 0, 1):
                if ox or oy:
                    draw.text((x + ox, y + oy), text, fill=(0, 0, 0))
        draw.text((x, y), text, fill=(255, 255, 255))
        cells.append(cell)
    return _grid(cells, SHEET_COLS, CELL)


def _detail(images: list[Image.Image], box: tuple[int, int, int, int]) -> Image.Image:
    x, y, w, h = box
    cropped = [im.crop((x, y, x + w, y + h)) for im in images]
    return _grid(cropped, SHEET_COLS, DETAIL_CELL)


def _row(images: list[Image.Image], cell: tuple[int, int] = CELL) -> Image.Image:
    return _grid(images, len(images) or 1, cell)


def _union(metrics: list[dict], key: str = "bbox", indices: list[int] | None = None) -> tuple[int, int, int, int]:
    minx, miny, maxx, maxy = 10 ** 9, 10 ** 9, -1, -1
    chosen = metrics if indices is None else [metrics[i] for i in indices]
    for m in chosen:
        b = m.get(key)
        if not b:
            continue
        minx = min(minx, b[0])
        miny = min(miny, b[1])
        maxx = max(maxx, b[2])
        maxy = max(maxy, b[3])
    return minx, miny, maxx, maxy


def crop_ratio(box: tuple[int, int, int, int], w: int = FRAME_W, h: int = FRAME_H) -> float:
    return (box[2] * box[3]) / (w * h) if w and h else 1.0


def crop_is_wide(box: tuple[int, int, int, int], w: int = FRAME_W, h: int = FRAME_H) -> bool:
    return crop_ratio(box, w, h) > CROP_WIDE


def _qs(fx: str, seed: int, bg: str, cam: str | None, extra: str = "") -> str:
    parts = [f"fx={fx}", f"seed={seed}", f"bg={bg}", "tier=high", "hud=0", "meter=off", "paused=1", "once=1", "evidence=1"]
    if cam:
        parts.append(f"cam={cam}")
    if extra:
        parts.append(extra)
    return "&".join(parts)


def _crowd_steps(peak: int) -> list[int]:
    """峰值步前 1 帧、峰值、后 2 帧。峰值在 0 时改成 0..3。"""
    raw = [peak - 1, peak, peak + 1, peak + 2]
    out: list[int] = []
    prev = -1
    for s in raw:
        if s < 0:
            s = 0
        if s <= prev:
            s = prev + 1
        out.append(s)
        prev = s
    return out


class SheetError(RuntimeError):
    """页面、断言或脚本失败。退出码 1。"""


def _open(page, base: str, qs: str, console) -> dict:
    console.clear()
    page.goto(f"{base}/{LAB}?{qs}", wait_until="load")
    page.wait_for_function(
        "() => (window.__lab && window.__lab.ready && window.__vfx) || /初始化失败/.test(document.getElementById('status')?.textContent || '')",
        timeout=90000,
    )
    status = page.evaluate("() => document.getElementById('status')?.textContent || ''")
    if "初始化失败" in status:
        if _gpu_environment(status):
            raise EnvError(status)
        raise SheetError(status)
    page.wait_for_timeout(200)
    _page_errors(console)
    origin = page.evaluate(
        "() => ({ frame: __lab.director.steps, t: __lab.director.time, hitTime: __vfx.hitTime, endTime: __vfx.endTime, actual: __vfx.actual() })"
    )
    if origin["frame"] != 0:
        raise SheetError(f"paused load is not at frame 0: {origin}")
    return origin


def _force_canvas(page) -> None:
    page.evaluate("""() => {
      const c = document.querySelector('#view canvas');
      if (!c) return;
      c.style.width = '960px';
      c.style.height = '540px';
      c.style.border = '0';
      c.style.maxWidth = 'none';
      c.style.boxSizing = 'content-box';
    }""")


def _gpu_environment(text: str) -> bool:
    return is_gpu_environment(text)


def _page_errors(console) -> None:
    bad = [c for c in console.snapshot() if c.get("type") in ("error", "pageerror", "http")]
    if bad:
        raise SheetError(json.dumps(bad, ensure_ascii=False)[:500])


def _require_actual(origin: dict, fx: str, cam: str | None) -> None:
    actual = origin.get("actual") or {}
    kind = classify_capture(fx, cam, actual)
    if kind == "param":
        raise EnvError(f"bad param: requested demo={fx} cam={cam} actual={actual}")
    if kind == "mismatch":
        raise SheetError(f"requested demo={fx} cam={cam} but page applied {actual}")


def _shoot(page) -> Image.Image:
    _force_canvas(page)
    page.evaluate("async () => { await window.__vfx.lockCamera(); }")
    page.evaluate("() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))")
    raw = page.locator("#view canvas").screenshot(type="png")
    im = Image.open(io.BytesIO(raw)).convert("RGB")
    if im.size != (FRAME_W, FRAME_H):
        info = page.evaluate("""() => {
          const c = document.querySelector('#view canvas');
          return { buf: [c.width, c.height], dpr: window.devicePixelRatio };
        }""")
        raise SheetError(f"screenshot {im.size[0]}x{im.size[1]}, want {FRAME_W}x{FRAME_H}, canvas {info}")
    return im


def _step_to(page, target: int, current: int) -> int:
    delta = target - current
    if delta < 0:
        raise SheetError(f"step went backwards: {current} -> {target}")
    if delta == 0:
        return current
    info = page.evaluate("async (n) => await window.__vfx.step(n)", delta)
    if info["frame"] != target:
        raise SheetError(f"step landed on {info['frame']}, want {target}")
    return target


def _metrics_of(frames: list[Image.Image], baseline: Image.Image) -> list[dict]:
    out = []
    previous = baseline
    for fr in frames:
        m = frame_metrics(fr, baseline, previous)
        out.append(m)
        previous = fr
    return out


def _public_metrics(m: dict) -> dict:
    return {k: _q(m[k]) for k in (
        "effect_ratio", "bright_ratio", "near_white_ratio", "mean_rel_lum", "delta_rel_lum", "blocks_brighter_ratio"
    )}


def _probe_devices(page) -> None:
    """两种上下文都建不起来才是环境问题。只有 WebGPU 没有时，实验室会退回 WebGL。"""
    page.goto("about:blank", wait_until="load")
    info = page.evaluate("""async () => {
      const out = { webgpu: false, webgl: false, detail: '' };
      if (navigator.gpu && navigator.gpu.requestAdapter) {
        try { out.webgpu = !!(await navigator.gpu.requestAdapter()); }
        catch (e) { out.detail = String(e && e.message || e); }
      }
      if (!out.webgpu) out.detail = out.detail || 'Unable to create WebGPU adapter';
      try {
        const c = document.createElement('canvas');
        out.webgl = !!(c.getContext('webgl2') || c.getContext('webgl'));
        if (!out.webgl) out.detail += '; Unable to create WebGL context';
      } catch (e) {
        out.webgl = false;
        out.detail = String(e && e.message || e);
      }
      return out;
    }""")
    if not info["webgpu"] and not info["webgl"]:
        raise EnvError(info.get("detail") or "Unable to create WebGPU adapter")


def _read_dissipation(page) -> dict | None:
    return page.evaluate("() => (window.__vfx.measureEnd ? window.__vfx.measureEnd() : null)")


def _capture_frames(page, base, qs, console, fx: str, cam: str | None) -> tuple[dict, Image.Image, list[Image.Image], list[int], list[str]]:
    origin = _open(page, base, qs, console)
    _require_actual(origin, fx, cam)
    measured = _read_dissipation(page)
    end_step = None
    if measured:
        if measured.get("timeout") or measured.get("active") != 0:
            raise SheetError(f"dissipation end not reached: {measured}")
        if measured.get("casts") != 1:
            raise SheetError(f"casts at dissipation want 1, got {measured.get('casts')}")
        origin = _open(page, base, qs, console)
        _require_actual(origin, fx, cam)
        origin["endTime"] = measured["time"]
        end_step = measured["steps"]
    baseline = _shoot(page)
    th, te = origin["hitTime"], origin["endTime"]
    steps = frame_steps(th, te, 20)
    phases = frame_phases(th, 20)
    if len(steps) != 20 or steps != _strict(list(steps)):
        raise SheetError(f"frame plan is not 20 strictly increasing steps: {steps}")
    frames: list[Image.Image] = []
    current = 0
    for step in steps:
        current = _step_to(page, step, current)
        frames.append(_shoot(page))
    if end_step is not None:
        tail = page.evaluate("""(endStep) => {
          const d = __lab.director;
          while (d.steps < endStep) d.step();
          const at = d.kernel.activeCount;
          d.step();
          return { at, after: d.kernel.activeCount, casts: __vfx.casts() };
        }""", end_step)
        if tail["at"] != 0 or tail["after"] != 0 or tail["casts"] != 1:
            raise SheetError(f"residual after last frame: {tail}")
    _page_errors(console)
    return origin, baseline, frames, steps, phases


def _write_group(page, base, console, dest: Path, fx: str, seed: int, bg: str, cam: str | None) -> dict:
    assert_outside_repo(dest)
    origin, baseline, frames, steps, phases = _capture_frames(page, base, _qs(fx, seed, bg, cam), console, fx, cam)
    metrics = _metrics_of(frames, baseline)
    impact = strip_indices(phases)
    if len(impact) != 8:
        raise SheetError(f"impact strip wants 8 frames, got {len(impact)}")
    body_pool = impact if any(name == "impact" for name in phases) else list(range(len(metrics)))
    box = expand_bbox(*_union(metrics, "body_bbox", body_pool), FRAME_W, FRAME_H)
    wide = crop_is_wide(box)
    peak_i = peak_index(phases, [m["bright_ratio"] for m in metrics])
    peak_step = steps[peak_i]

    frames_dir = dest / "frames"
    for i, im in enumerate(frames):
        _save(im, frames_dir / f"{i:02d}.png")
    _save(baseline, dest / "baseline.png")
    _save(_label_sheet(frames, steps), dest / "sheet.png")
    _save(_detail(frames, box), dest / "detail.png")
    _save(frames[peak_i], dest / "peak.png")
    _save(frames[peak_i].resize((128, 72), RESAMPLE), dest / "peak_128.png")
    _save(_row([frames[i] for i in impact]), dest / "strip.png")

    for preset, filename in (("side", "side.png"), ("top", "top.png")):
        opened = _open(page, base, _qs(fx, seed, bg, preset), console)
        _require_actual(opened, fx, preset)
        _step_to(page, peak_step, 0)
        _save(_shoot(page), dest / filename)
        _page_errors(console)

    crowd_steps = _crowd_steps(peak_step)
    opened = _open(page, base, _qs(fx, seed, bg, cam, "crowd=3"), console)
    _require_actual(opened, fx, cam)
    current = 0
    crowd_frames = []
    for step in crowd_steps:
        current = _step_to(page, step, current)
        crowd_frames.append(_shoot(page))
    _page_errors(console)
    _save(_row(crowd_frames), dest / "crowd.png")

    actual = origin["actual"]
    manifest = {
        "demo": actual["demo"],
        "seed": seed,
        "bg": bg,
        "cam": actual["cam"],
        "tier": "high",
        "hitTime": origin["hitTime"],
        "endTime": origin["endTime"],
        "peakIndex": peak_i,
        "peakStep": peak_step,
        "impactIndices": impact,
        "crop": list(box),
        "cropRatio": _q(crop_ratio(box)),
        "crop_wide": wide,
        "crowdSteps": crowd_steps,
        "frames": [
            {
                "index": i,
                "phase": phases[i],
                "step": steps[i],
                "ms": js_round(steps[i] * 1000 / 60),
                "file": f"frames/{i:02d}.png",
                **_public_metrics(metrics[i]),
            }
            for i in range(20)
        ],
    }
    manifest_path = dest / "manifest.json"
    assert_outside_repo(manifest_path)
    manifest_path.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n"
    )
    return manifest


def _check_group(dest: Path) -> list[str]:
    problems = []
    for name, size in FILES.items():
        path = dest / name
        if not path.is_file():
            problems.append(f"missing {name}")
            continue
        with Image.open(path) as im:
            if im.size != size:
                problems.append(f"{name} size {im.size} want {size}")
    manifest_path = dest / "manifest.json"
    if not manifest_path.is_file():
        problems.append("missing manifest.json")
        return problems
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    frames = manifest.get("frames") or []
    if len(frames) != 20:
        problems.append(f"manifest frames {len(frames)}")
    steps = [f.get("step") for f in frames]
    if steps != sorted(steps) or len(set(steps)) != len(steps):
        problems.append(f"steps not strictly increasing: {steps}")
    crop = manifest.get("crop") or []
    if len(crop) != 4:
        problems.append("missing crop")
    else:
        ratio = crop_ratio((crop[0], crop[1], crop[2], crop[3]))
        if manifest.get("crop_wide") is not (ratio > CROP_WIDE):
            problems.append(f"crop_wide {manifest.get('crop_wide')} ratio {ratio}")
        if manifest.get("demo") == "D1" and ratio > CROP_WIDE:
            problems.append(f"D1 impact crop ratio {ratio}")
    for i, frame in enumerate(frames):
        rel = frame.get("file")
        if not rel or not (dest / rel).is_file():
            problems.append(f"missing frame file {rel}")
        elif i < 20:
            with Image.open(dest / rel) as im:
                if im.size != (FRAME_W, FRAME_H):
                    problems.append(f"{rel} size {im.size}")
    return problems


def _sheet_bytes(page, base, console, fx, seed, bg, cam) -> bytes:
    _origin, _baseline, frames, steps, _phases = _capture_frames(page, base, _qs(fx, seed, bg, cam), console, fx, cam)
    return _png_bytes(_label_sheet(frames, steps))


def _default_out(demo: str) -> Path:
    stamp = time.strftime("%Y%m%d-%H%M%S")
    dest = Path(tempfile.gettempdir()) / "vfx-sheets" / demo / stamp
    n = 0
    while dest.exists():
        n += 1
        dest = Path(tempfile.gettempdir()) / "vfx-sheets" / demo / f"{stamp}-{n}"
    return dest


def run(args) -> dict:
    from _harness import EnvError, browser_session, ConsoleLog

    demo = args.demo.strip().lower()
    fx = demo.upper()
    if args.matrix:
        cam = args.cam or "action"
        groups = [(seed, bg, cam) for seed in (1, 2) for bg in ("dark", "scene")]
    else:
        groups = [(args.seed, args.bg, args.cam)]
    out = Path(args.out) if args.out else _default_out(demo)
    assert_outside_repo(out)
    out.mkdir(parents=True, exist_ok=True)
    written = []
    with browser_session(args.channel, False) as (browser, base, info):
        ctx = browser.new_context(viewport={"width": 1400, "height": 900}, device_scale_factor=1)
        page = ctx.new_page()
        console = ConsoleLog(page)
        _probe_devices(page)
        try:
            for seed, bg, cam in groups:
                dest = out / f"seed{seed}-{bg}-{cam or 'default'}"
                manifest = _write_group(page, base, console, dest, fx, seed, bg, cam)
                peak = manifest["frames"][manifest["peakIndex"]]
                written.append({
                    "dir": str(dest),
                    "seed": seed,
                    "bg": bg,
                    "cam": cam or "default",
                    "peakStep": manifest["peakStep"],
                    "bright_ratio": peak["bright_ratio"],
                    "near_white_ratio": peak["near_white_ratio"],
                    "cropRatio": manifest.get("cropRatio"),
                    "crop_wide": manifest.get("crop_wide"),
                })
            if args.self_check:
                for seed, bg, cam in groups:
                    dest = out / f"seed{seed}-{bg}-{cam or 'default'}"
                    problems = _check_group(dest)
                    if problems:
                        raise SheetError(f"{dest.name}: " + "; ".join(problems))
                    again = _sheet_bytes(page, base, console, fx, seed, bg, cam)
                    first = (dest / "sheet.png").read_bytes()
                    if again != first:
                        raise SheetError(f"{dest.name}: sheet.png rerun is not byte-identical")
        finally:
            ctx.close()
        info_out = dict(info)
    return {"out": str(out.resolve()), "groups": written, "server": info_out}


def main() -> int:
    from _harness import EnvError

    ap = argparse.ArgumentParser(description="VFX lab contact sheets (Playwright, headless)")
    ap.add_argument("--demo", required=True, help="示范 id，例如 d1")
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--bg", choices=["dark", "scene", "noon"], default="dark")
    ap.add_argument("--cam", default=None, help="机位。--matrix 缺省 action；否则缺省为页面默认机位")
    ap.add_argument("--out", default=None, help="输出目录。必须在仓库外。缺省为系统临时目录")
    ap.add_argument("--matrix", action="store_true", help="seed {1,2} × 背景 {dark, scene}")
    ap.add_argument("--self-check", action="store_true", help="核对文件、尺寸、步号，并重跑 sheet.png")
    ap.add_argument("--channel", default="chrome")
    args = ap.parse_args()
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, ValueError):
        pass
    try:
        out = run(args)
    except EnvError as e:
        print(json.dumps({"env_error": str(e)[:500]}, ensure_ascii=False))
        return 2
    except Exception as e:
        print(json.dumps({"error": f"{type(e).__name__}: {e}"[:800]}, ensure_ascii=False))
        return 1
    print(json.dumps(out, ensure_ascii=False, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
