#!/usr/bin/env python3
"""
lab_check.py —— 特效实验室（demo/vfx-lab.html）浏览器验收，Playwright 无头、后台运行，可重跑。

自己起只读静态服务器（127.0.0.1 随机端口），跑完自己关；不碰用户的浏览器窗口。
六项检查（对应 P2 任务书 D 节）：
  1 load      两种后端都能播 D1：__lab 就绪、后端名对、console 无 error / warning、无 pageerror；各截一张图
  2 tiers     high / med / low 各跑两个循环（按模拟时间 7.4 s），读 meter 峰值：
              高亮 <= 10%（> 8% 记 warn）、闪光 <= 3 次/秒、全屏警报 0；同时记 draw call、粒子峰值、平均帧
  3 determinism  同一 URL（?fx=D1&t=1.2&seed=7&paused=1&hud=0）加载两次，读回哈希相同、逐像素差 0
  4 parity    同参数 WebGPU 与 WebGL2 读回：平均绝对差 <= 6/255、高亮差 <= 1 个百分点（另测命中帧 t=1.25）
  5 reduced   命中帧 t=1.25：?reduced=flash 的平均亮度和峰值块相对亮度都低于默认
  6 hitfeel   ?hitfeel=off：hit 事件照发、相机偏移 0、顿帧 0 帧；默认开启时两者都 > 0
  1b warmup   预热后首播：__lab 就绪后 2 s 内最长帧 <= 50 ms（60 Hz 掉一帧 33 ms 可以接受，超过 50 ms 是看得出的卡顿；
              预热不等 GPU 编译时实测 340–700 ms）
  7 engine    tests/browser/engine_check.py 的全部检查（三种接法 × 两种后端、三项泄漏浸泡、池不够时首轮 = 重放、
              句柄代号、预热后最长帧、档位发射比、顿帧冻结、减动 shake、尺度、跟随、每帧深度拷贝数……），--skip-engine 跳过
比对一律用页面里的读回数据（__lab.capture / __lab.compare），不靠截图。

用法：
  python tests/browser/lab_check.py                       # 两种后端，结果 JSON 打到 stdout
  python tests/browser/lab_check.py --backend webgl       # 只测 WebGL2（?forceWebGL=1）
  python tests/browser/lab_check.py --shots <目录>        # 截图目录（默认系统临时目录，不进仓）
  python tests/browser/lab_check.py --strict              # 有 skip 也算失败
  python tests/browser/lab_check.py --only-sheet          # 只导出 D1 接触表（美术迭代用）
  python tests/browser/lab_check.py --budget-out <文件>   # 另把 high 档实测预算 JSON 写出来

另外导出 D1 接触表 d1-contact-sheet.png（生命周期内按模拟时间均匀取 12 帧，3 列 × 4 行，宽 1278），存截图目录。

浏览器：默认 channel="chrome"（本机正式版 Chrome 的无头模式，能拿到硬件 WebGPU 适配器）；
--channel chromium 用 Playwright 自带的 Chromium。拿不到 WebGPU 时 WebGPU 相关项记 skip（--strict 下算失败）。
退出码：0 全部通过；1 有失败项（页面初始化失败、超时、断言失败都算）；2 只用于环境问题（没装 playwright、浏览器起不来、
服务器起不来）。verify_repo.py --browser 把 2 记 SKIP、把 1 记 FAIL。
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

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _harness import EnvError, browser_session, check, failed  # noqa: E402
import engine_check  # noqa: E402

LAB = "demo/vfx-lab.html"
MAX_FRAME_AFTER_WARMUP_MS = engine_check.MAX_FRAME_AFTER_WARMUP_MS
RED = {"bright_pct": 10.0, "bright_warn_pct": 8.0, "flashes_per_s": 3, "parity_mad": 6.0, "parity_bright_pp": 1.0}
DET_QS = "fx=D1&t=1.2&seed=7&paused=1&hud=0"
IMPACT_QS = "fx=D1&t=1.25&seed=1&paused=1&hud=0"
CYCLE_SIM_S = 7.4

JS_WAIT_SIM = """async (simT) => {
  __lab.replay();
  const t0 = performance.now(); let frames = 0, maxFrame = 0, last = t0;
  await new Promise((res, rej) => {
    const f = () => {
      const n = performance.now(); const d = n - last; last = n; frames++; if (d > maxFrame) maxFrame = d;
      if (__lab.director.time >= simT) res();
      else if (n - t0 > 120000) rej(new Error('模拟时间 120 s 内没走到 ' + simT));
      else requestAnimationFrame(f);
    };
    requestAnimationFrame(f);
  });
  const wall = performance.now() - t0, p = __lab.meterPeaks(), s = __lab.stats();
  return { tier: s.tier, backend: s.backend, simT: +s.time.toFixed(2), wallMs: Math.round(wall), frames,
    avgFrameMs: +(wall / frames).toFixed(2), maxFrameMs: +maxFrame.toFixed(1),
    peakBrightPct: +p.brightPct.toFixed(3), peakCoveragePct: +p.coveragePct.toFixed(2), peakFlashesPerS: p.flashes1s,
    alarms: p.alarms, alarmReasons: p.alarmReasons, meterSamples: p.samples, peakDrawCalls: p.peaks.drawCalls,
    peakParticles: s.peakParticles, gpuPeakMs: p.peaks.gpuMs };
}"""

JS_HITFEEL = """async (simT) => {
  __lab.replay();
  const cam = __lab.director.camera; const bx = __lab.cameraBase.x, by = __lab.cameraBase.y, bz = __lab.cameraBase.z;
  let maxOff = 0, stopFrames = 0, maxTrauma = 0; const t0 = performance.now();
  await new Promise((res, rej) => {
    const f = () => {
      const p = cam.position; const d = Math.hypot(p.x - bx, p.y - by, p.z - bz); if (d > maxOff) maxOff = d;
      const h = __lab.hitfeel(); if (h.hitStopActive) stopFrames++; if (h.trauma > maxTrauma) maxTrauma = h.trauma;
      if (__lab.director.time >= simT) res();
      else if (performance.now() - t0 > 120000) rej(new Error('timeout'));
      else requestAnimationFrame(f);
    };
    requestAnimationFrame(f);
  });
  return { maxCamOffset: +maxOff.toFixed(5), stopFrames, maxTrauma: +maxTrauma.toFixed(3), hits: __lab.hitfeel().hits, lastHit: __lab.lastHit() };
}"""

JS_PEAK_BLOCK = """(label) => {
  const A = JSON.parse(localStorage.getItem('vfxlab:cap:' + label)); const s = atob(A.b64); const w = A.w, h = A.h, B = 8;
  const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
  let mx = 0;
  for (let by = 0; by < Math.floor(h / B); by++) for (let bx = 0; bx < Math.floor(w / B); bx++) {
    let L = 0;
    for (let y = 0; y < B; y++) for (let x = 0; x < B; x++) {
      const i = ((by * B + y) * w + bx * B + x) * 4;
      L += 0.2126 * lin(s.charCodeAt(i)) + 0.7152 * lin(s.charCodeAt(i + 1)) + 0.0722 * lin(s.charCodeAt(i + 2));
    }
    L /= B * B; if (L > mx) mx = L;
  }
  return +mx.toFixed(4);
}"""


class Lab:
    def __init__(self, page, base: str, shots: Path):
        self.page, self.base, self.shots = page, base, shots
        self.console: list[dict] = []
        page.on("console", self._on_console)
        page.on("pageerror", lambda e: self.console.append({"type": "pageerror", "text": str(e)[:300]}))
        page.on("response", lambda r: r.status >= 400 and self.console.append({"type": "http", "text": f"{r.status} {r.url}"}))

    def _on_console(self, msg) -> None:
        if msg.type in ("error", "warning") or "SMOKE" in msg.text:
            self.console.append({"type": msg.type, "text": msg.text[:300], "url": (msg.location or {}).get("url", "")})

    def open(self, qs: str) -> dict:
        self.console.clear()
        self.page.goto(f"{self.base}/{LAB}?{qs}", wait_until="load")
        self.page.wait_for_function("() => (window.__lab && window.__lab.ready) || /初始化失败/.test(document.getElementById('status')?.textContent || '')", timeout=90000)
        status = self.page.evaluate("() => document.getElementById('status').textContent")
        if "初始化失败" in status:
            raise RuntimeError(status)
        self.page.wait_for_timeout(500)
        return self.page.evaluate("() => ({ backend: __lab.backend, tier: __lab.director.tier, caps: __lab.director.caps })")

    def max_frame_after_ready(self, window_ms: float = 2000) -> dict:
        """就绪后 window_ms 内的帧间隔（init script 记录的 rAF 时间戳）。"""
        return self.page.evaluate("""(w) => { const t = window.__rafTimes || [], r = __lab.readyAt; let mx = 0, n = 0;
          for (let i = 1; i < t.length; i++) if (t[i] > r && t[i] <= r + w) { mx = Math.max(mx, t[i] - t[i - 1]); n++; }
          return { maxFrameMs: +mx.toFixed(1), frames: n }; }""", window_ms)

    def capture(self, label: str) -> dict:
        return self.page.evaluate("async (l) => await __lab.capture(l)", label)

    def compare(self, a: str, b: str) -> dict:
        return self.page.evaluate("([a, b]) => __lab.compare(a, b)", [a, b])


def contact_sheet(lab: "Lab", extra_qs: str, shots: Path, frames: int = 12, t0: float = 0.1, t1: float = 3.4,
                  cols: int = 3, width: int = 1278, bg: str = "dark") -> dict:
    """D1 接触表：整个生命周期按模拟时间均匀取 frames 帧（__lab.seek），拼成一张宽 <= 1280 的 PNG。"""
    try:
        from PIL import Image, ImageDraw
    except ImportError:
        return {"skipped": "没装 Pillow，接触表跳过"}
    lab.open(f"fx=D1&seed=1&tier=high&hud=0&meter=off&bg={bg}" + extra_qs)
    canvas = lab.page.locator("#view canvas")
    times = [round(t0 + (t1 - t0) * i / (frames - 1), 3) for i in range(frames)]
    cw = width // cols
    ch = round(cw * 9 / 16)
    sheet = Image.new("RGB", (cw * cols, ch * math.ceil(frames / cols)), (10, 12, 20))
    for i, t in enumerate(times):
        lab.page.evaluate("async (t) => { __lab.seek(t); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); }", t)
        img = Image.open(io.BytesIO(canvas.screenshot())).convert("RGB").resize((cw, ch), Image.LANCZOS)
        d = ImageDraw.Draw(img)
        d.rectangle([0, 0, 74, 15], fill=(0, 0, 0))
        d.text((4, 2), f"t={t:.2f}s", fill=(255, 220, 120))
        sheet.paste(img, ((i % cols) * cw, (i // cols) * ch))
    path = shots / ("d1-contact-sheet.png" if bg == "dark" else f"d1-contact-sheet-{bg}.png")
    sheet.save(path)
    return {"path": str(path), "bg": bg, "times": times, "size": list(sheet.size), "console": list(lab.console)}


RAF_INIT = "window.__rafTimes = []; (function f(t) { window.__rafTimes.push(performance.now()); requestAnimationFrame(f); })();"

# 机位断言：距离 / 俯角按舞台脚点算，允许 1%。视线须朝向注视点（点积）。
JS_CAM_DOT = """() => {
  const info = __vfx.camInfo();
  const c = __lab.director.camera;
  c.updateMatrixWorld(true);
  const e = c.matrixWorld.elements;
  const fx = -e[8], fy = -e[9], fz = -e[10];
  const dx = info.target[0] - info.position[0], dy = info.target[1] - info.position[1], dz = info.target[2] - info.position[2];
  const len = Math.hypot(dx, dy, dz) || 1;
  return { info, dot: (fx * dx + fy * dy + fz * dz) / len, right: [e[0], e[1], e[2]] };
}"""

_CAM_ORDER = ("action", "wuxia", "far", "iso", "fps", "shoulder", "side", "top")


def _expected_cams() -> dict:
    """dark 舞台脚点：攻击者 (-4.3, 0, 0.2)，目标 (4.3, 0, 0)，胸口在目标上方 1 m。"""
    ax, az, tx, tz = -4.3, 0.2, 4.3, 0.0
    fdx, fdz = tx - ax, tz - az
    fl = math.hypot(fdx, fdz)
    fx, fz = fdx / fl, fdz / fl
    # 右 = 前 × 上 = (-fz, fx)。(fz, -fx) 是左，和镜像机位分不开。
    rx, rz = -fz, fx

    def dist_pitch(px, py, pz, lx, ly, lz):
        dx, dy, dz = lx - px, ly - py, lz - pz
        horiz = math.hypot(dx, dz)
        return math.hypot(horiz, dy), math.degrees(math.atan2(-dy, horiz))

    fps_d, fps_p = dist_pitch(ax, 1.6, az, tx, 1.0, 0.0)
    sh_d, sh_p = dist_pitch(ax + rx * 0.5 - fx * 1.5, 1.7, az + rz * 0.5 - fz * 1.5, tx, 1.0, 0.0)
    return {
        "action": {"fov": 45, "distance": 7.5, "pitch": 20},
        "wuxia": {"fov": 45, "distance": 8.5, "pitch": 17},
        "far": {"fov": 40, "distance": 22, "pitch": 30},
        "iso": {"fov": 35, "distance": 14, "pitch": 50},
        "fps": {"fov": 80, "distance": fps_d, "pitch": fps_p},
        "shoulder": {"fov": 60, "distance": sh_d, "pitch": sh_p},
        "side": {"fov": 45, "distance": 8.0, "pitch": 0.0},
        "top": {"fov": 45, "distance": 12.0, "pitch": 90.0},
    }


def run(args) -> dict:
    """浏览器、服务器起不来时 browser_session 抛 EnvError（退出码 2）；之后的任何异常都记成失败项（退出码 1）。"""
    shots = Path(args.shots) if args.shots else Path(tempfile.gettempdir()) / "vfx-lab-shots"
    shots.mkdir(parents=True, exist_ok=True)
    method = f"Playwright 无头（channel={args.channel}）"
    results: list[dict] = []
    out: dict = {"shots": str(shots), "results": results}

    def guarded(name: str, fn) -> None:
        try:
            fn()
        except Exception as e:  # 页面初始化失败、超时、断言异常：失败项，不是环境问题
            results.append(failed(name, method, e))

    with browser_session(args.channel, args.headed) as (browser, base, info):
        out["server"] = info
        ctx = browser.new_context(viewport={"width": 1400, "height": 900})
        ctx.add_init_script(RAF_INIT)
        page = ctx.new_page()
        lab = Lab(page, base, shots)
        want = {"both": ["webgpu", "webgl"], "webgpu": ["webgpu"], "webgl": ["webgl"]}[args.backend]
        have: list[str] = []
        fq = (lambda be: "&forceWebGL=1" if be == "webgl" else "")  # noqa: E731

        # 1 load + 1b 预热后首播最长帧
        for be in want:
            def load(be=be):
                qs = "fx=D1&tier=high&meter=full&seed=1" + fq(be)
                info_ = lab.open(qs)
                expected = "WebGPU" if be == "webgpu" else "WebGL2"
                page.wait_for_timeout(1500)
                warm = lab.max_frame_after_ready(2000)
                shot = shots / f"d1-{be}.png"
                page.screenshot(path=str(shot))
                if be == "webgpu" and info_["backend"] != "WebGPU":
                    results.append(check(f"1-load-{be}", None, method, reason=f"无头模式拿不到 WebGPU（实际 {info_['backend']}），改用 claude-in-chrome 验证", backend=info_["backend"]))
                    return
                ok = info_["backend"] == expected and not lab.console
                results.append(check(f"1-load-{be}", ok, method, backend=info_["backend"], caps=info_["caps"], console=list(lab.console), screenshot=str(shot)))
                results.append(check(f"1b-warmup-maxframe-{be}", warm["maxFrameMs"] <= MAX_FRAME_AFTER_WARMUP_MS and warm["frames"] > 60, method,
                                     limitMs=MAX_FRAME_AFTER_WARMUP_MS, **warm))
                if ok:
                    have.append(be)
            guarded(f"1-load-{be}", load)
        primary = "webgpu" if "webgpu" in have else ("webgl" if "webgl" in have else None)

        if args.only_sheet:
            out["contact_sheet"] = contact_sheet(lab, fq(primary), shots, bg=args.sheet_bg) if primary else {"skipped": "没有可用后端"}
            return out

        # 2 tiers
        if primary:
            for tier in ("high", "med", "low"):
                def tiers(tier=tier):
                    lab.open(f"fx=D1&tier={tier}&meter=full&seed=1{fq(primary)}")
                    r = page.evaluate(JS_WAIT_SIM, CYCLE_SIM_S)
                    ok = (r["peakBrightPct"] <= RED["bright_pct"] and r["peakFlashesPerS"] <= RED["flashes_per_s"]
                          and r["alarms"] == 0 and r["meterSamples"] > 0 and not lab.console)
                    results.append(check(f"2-tier-{tier}", ok, method, warn=r["peakBrightPct"] > RED["bright_warn_pct"], console=list(lab.console), **r))
                    if tier == "high" and args.budget_out:
                        budget = page.evaluate("() => __lab.budgetJson()")
                        budget["_meta"]["exported_by"] = (f"python tests/browser/lab_check.py --budget-out，{time.strftime('%Y-%m-%d')}，{method}，"
                                                          f"?fx=D1&tier=high&meter=full&seed=1{fq(primary)}，两个完整循环（模拟 {CYCLE_SIM_S} s）")
                        Path(args.budget_out).write_text(json.dumps(budget, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
                        out["budget_out"] = args.budget_out
                guarded(f"2-tier-{tier}", tiers)
        else:
            results.append(check("2-tiers", None, method, reason="没有可用后端"))

        # 3 determinism
        def det():
            lab.open(DET_QS + fq(primary))
            a = lab.capture("detA")
            lab.open(DET_QS + fq(primary) + "&r=2")
            b = lab.capture("detB")
            c = lab.compare("detA", "detB")
            match = a["hash"] == b["hash"] and c.get("maxAbsDiff") == 0
            results.append(check("3-determinism", match, method, backend=a["backend"], hashA=a["hash"], hashB=b["hash"],
                                 brightPct=a.get("brightPct"), compare=c))
            if a.get("backend") == "WebGPU":
                golden_ok = a["hash"] == "6af8da4d" and abs(float(a["brightPct"]) - 1.6547) < 5e-5
                results.append(check("3-determinism-golden", golden_ok, method, backend=a["backend"],
                                     hashA=a["hash"], brightPct=a.get("brightPct"),
                                     goldenHash="6af8da4d", goldenBrightPct=1.6547))
            else:
                results.append(check("3-determinism-golden", None, method, backend=a.get("backend"),
                                     reason="主后端不是 WebGPU，跳过基准哈希 6af8da4d 与 t=1.2 高亮 1.6547% 的对照"))
        if primary:
            guarded("3-determinism", det)

        # 4 parity
        if "webgpu" in have and "webgl" in have:
            for tag, qs in (("t1.2", DET_QS), ("t1.25-impact", IMPACT_QS)):
                def parity(tag=tag, qs=qs):
                    lab.open(qs)
                    lab.capture(f"par-gpu-{tag}")
                    lab.open(qs + "&forceWebGL=1")
                    lab.capture(f"par-gl-{tag}")
                    c = lab.compare(f"par-gpu-{tag}", f"par-gl-{tag}")
                    ok = "error" not in c and c["meanAbsDiff"] <= RED["parity_mad"] and c["brightPctDiff"] <= RED["parity_bright_pp"]
                    results.append(check(f"4-parity-{tag}", ok, method, compare=c))
                guarded(f"4-parity-{tag}", parity)
        else:
            results.append(check("4-parity", None, method, reason="需要两种后端都可用"))

        # 5 reduced flash
        def reduced():
            lab.open(IMPACT_QS + fq(primary))
            n = lab.capture("redN")
            lab.open(IMPACT_QS + fq(primary) + "&reduced=flash")
            r = lab.capture("redR")
            bn, br = page.evaluate(JS_PEAK_BLOCK, "redN"), page.evaluate(JS_PEAK_BLOCK, "redR")
            ok = r["meanRGB"] < n["meanRGB"] and br < bn and r["brightPct"] <= n["brightPct"]
            results.append(check("5-reduced-flash", ok, method, backend=n["backend"],
                                 normal={"meanRGB": n["meanRGB"], "brightPct": n["brightPct"], "peakBlockRelLum": bn},
                                 reduced={"meanRGB": r["meanRGB"], "brightPct": r["brightPct"], "peakBlockRelLum": br}))
        if primary:
            guarded("5-reduced-flash", reduced)

        # 6 hitfeel
        def hitfeel():
            lab.open("fx=D1&seed=1&meter=off&hitfeel=off" + fq(primary))
            off = page.evaluate(JS_HITFEEL, 3.7)
            lab.open("fx=D1&seed=1&meter=off" + fq(primary))
            on = page.evaluate(JS_HITFEEL, 3.7)
            ok = (off["hits"] >= 1 and off["maxCamOffset"] == 0 and off["stopFrames"] == 0
                  and on["maxCamOffset"] > 0 and on["stopFrames"] > 0)
            results.append(check("6-hitfeel-off", ok, method, off=off, on=on))
        if primary:
            guarded("6-hitfeel-off", hitfeel)

        # 8 场景地面、机位、步进、混战。原有断言不改。
        if primary:
            cams = _expected_cams()

            def scene_ground():
                import io
                from PIL import Image
                from _metrics import foreground_ground_lum
                lab.open("fx=D1&bg=scene&paused=1&hud=0&meter=off&tier=high" + fq(primary))
                raw = page.locator("#view canvas").screenshot()
                (shots / "scene-baseline.png").write_bytes(raw)
                im = Image.open(io.BytesIO(raw)).convert("RGB")
                lum = foreground_ground_lum(im)
                errs = [c for c in lab.console if c["type"] in ("error", "pageerror", "http")]
                out["scene_ground_rel_lum"] = round(lum, 4)
                results.append(check("8-scene-ground", 0.06 <= lum <= 0.12 and not errs, method,
                                      meanRelLum=round(lum, 4), size=list(im.size), console=errs))
            guarded("8-scene-ground", scene_ground)

            for name in _CAM_ORDER:
                def one_cam(name=name):
                    lab.open(f"fx=D1&bg=dark&paused=1&hud=0&meter=off&tier=high&cam={name}" + fq(primary))
                    got = page.evaluate(JS_CAM_DOT)
                    info, exp = got["info"], cams[name]
                    dist_ok = abs(info["distance"] - exp["distance"]) <= 0.01 * exp["distance"]
                    pitch_ok = abs(info["pitchDeg"] - exp["pitch"]) <= max(0.05, 0.01 * abs(exp["pitch"]))
                    fov_ok = abs(info["fov"] - exp["fov"]) <= 0.01
                    px, pz = info["position"][0], info["position"][2]
                    lx, lz = info["target"][0], info["target"][2]
                    ax, az = -4.3, 0.2
                    fdx, fdz = 8.6, -0.2
                    flen = math.hypot(fdx, fdz)
                    fx, fz = fdx / flen, fdz / flen
                    rx, rz = -fz, fx
                    lat_look = (px - lx) * rx + (pz - lz) * rz
                    lat_atk = (px - ax) * rx + (pz - az) * rz
                    behind = (px - ax) * fx + (pz - az) * fz
                    if name == "shoulder":
                        side_ok = abs(lat_atk - 0.5) <= 0.05 and behind < -1.0
                    elif name in ("fps", "top"):
                        cr = got["right"]
                        side_ok = cr[0] * rx + cr[2] * rz > 0.5
                    else:
                        side_ok = lat_look > 0
                    errs = [c for c in lab.console if c["type"] in ("error", "pageerror", "http")]
                    ok = dist_ok and pitch_ok and fov_ok and side_ok and info.get("preset") == name and got["dot"] >= 0.999 and not errs
                    results.append(check(
                        f"8-cam-{name}", ok, method, expected=exp,
                        distance=info["distance"], pitchDeg=info["pitchDeg"], fov=info["fov"],
                        preset=info.get("preset"), dot=round(got["dot"], 6),
                        lateral=round(lat_atk if name == "shoulder" else lat_look, 4),
                        behind=round(behind, 4), sideOk=side_ok, console=errs,
                    ))
                guarded(f"8-cam-{name}", one_cam)

            def step_det():
                import io
                from PIL import Image
                qs = "fx=D1&seed=7&paused=1&hud=0" + fq(primary)

                def grab():
                    lab.open(qs)
                    frame0 = page.evaluate("() => __lab.director.steps")
                    still = Image.open(io.BytesIO(page.locator("#view canvas").screenshot())).convert("RGB").tobytes()
                    page.evaluate("async () => await __vfx.step(120)")
                    frame1 = page.evaluate("() => __lab.director.steps")
                    im = Image.open(io.BytesIO(page.locator("#view canvas").screenshot())).convert("RGB")
                    errs = [c for c in lab.console if c["type"] in ("error", "pageerror", "http")]
                    return frame0, still, frame1, im.tobytes(), im.size, errs

                a, b = grab(), grab()
                moved = a[0] == 0 and a[2] == 120 and a[1] != a[3]
                ok = moved and a[3] == b[3] and a[4] == b[4] and not a[5] and not b[5]
                results.append(check("8-step-determinism", ok, method, frame0=a[0], frame1=a[2], moved=moved, size=list(a[4]), console=a[5] + b[5]))
            guarded("8-step-determinism", step_det)

            def crowd():
                lab.open("fx=D1&crowd=3&paused=1&hud=0&meter=off&tier=high&seed=1" + fq(primary))
                info = page.evaluate("""() => {
                  const hitStep = Math.round(__vfx.hitTime * 60);
                  const d = __lab.director;
                  const balls = () => {
                    const out = [];
                    for (const inst of d._all) {
                      if (!inst.slot || inst.def.id !== 'fireball' || inst.phase !== 'flight') continue;
                      out.push([Math.round(inst.from.x * 1000) / 1000, Math.round(inst.from.z * 1000) / 1000]);
                    }
                    return out;
                  };
                  let found = null;
                  while (d.steps + 1 < hitStep) {
                    d.step();
                    const list = balls();
                    const keys = new Set(list.map((p) => p[0] + ',' + p[1]));
                    if (list.length >= 3 && keys.size >= 3) { found = list; break; }
                  }
                  const ring = d.scene.getObjectByName('warn-ring');
                  const outer = ring && ring.geometry && ring.geometry.parameters ? ring.geometry.parameters.outerRadius : null;
                  return {
                    frame: d.steps, hitStep, balls: found,
                    ring: !!(ring && ring.visible && ring.material && ring.material.opacity === 0.5 && outer === 3)
                  };
                }""")
                errs = [c for c in lab.console if c["type"] in ("error", "pageerror", "http")]
                balls = info.get("balls") or []
                ok = (isinstance(balls, list) and len(balls) >= 3 and info["frame"] < info["hitStep"]
                      and info["ring"] and not errs)
                results.append(check("8-crowd", ok, method, console=errs, **info))
            guarded("8-crowd", crowd)

            def shake_crop():
                import io
                from PIL import Image
                from _metrics import expand_bbox, frame_metrics
                base_qs = "fx=D1&seed=1&paused=1&hud=0&meter=off&tier=high&bg=scene&cam=shoulder" + fq(primary)

                def patch_shift(a, b, x, y, size=36, radius=8):
                    w, h = a.size
                    if x < radius or y < radius or x + size + radius > w or y + size + radius > h:
                        return 0
                    src = a.crop((x, y, x + size, y + size)).tobytes()
                    best_at = (0, 0)
                    best = None
                    for dy in range(-radius, radius + 1):
                        for dx in range(-radius, radius + 1):
                            samp = b.crop((x + dx, y + dy, x + dx + size, y + dy + size)).tobytes()
                            sad = 0
                            for p, q in zip(src, samp):
                                sad += abs(p - q)
                            if best is None or sad < best:
                                best = sad
                                best_at = (dx, dy)
                    return max(abs(best_at[0]), abs(best_at[1]))

                def bg_shift(a, b):
                    w, h = b.size
                    spots = ((20, 20), (w - 64, 20), (20, h - 64), (w - 64, h - 64))
                    return max(patch_shift(a, b, x, y) for x, y in spots)

                def edges(p, q):
                    return max(max(abs(a - b) for a, b in zip(p, q)), 0)

                lab.open(base_qs)
                found = page.evaluate("""async () => {
                  const base = __lab.cameraBase;
                  const cam = __lab.director.camera;
                  const hit = Math.round(__vfx.hitTime * 60);
                  let best = -1, bestStep = hit;
                  for (let s = hit; s <= hit + 12; s++) {
                    await __vfx.step(s - __lab.director.steps);
                    const off = Math.hypot(cam.position.x - base.x, cam.position.y - base.y, cam.position.z - base.z);
                    if (off > best) { best = off; bestStep = __lab.director.steps; }
                  }
                  return { bestStep, best };
                }""")

                def crop(extra, lock):
                    lab.open(base_qs + extra)
                    baseline = Image.open(io.BytesIO(page.locator("#view canvas").screenshot())).convert("RGB")
                    info = page.evaluate("""async (arg) => {
                      await __vfx.step(arg.step - __lab.director.steps);
                      if (arg.lock) await __vfx.lockCamera();
                      const base = __lab.cameraBase, cam = __lab.director.camera;
                      return {
                        step: __lab.director.steps,
                        off: Math.hypot(cam.position.x - base.x, cam.position.y - base.y, cam.position.z - base.z)
                      };
                    }""", {"step": found["bestStep"], "lock": lock})
                    frame = Image.open(io.BytesIO(page.locator("#view canvas").screenshot())).convert("RGB")
                    m = frame_metrics(frame, baseline, baseline)
                    b = m["bbox"] if m["bbox"] else (-1, 0, -1, 0)
                    raw = (b[0], b[1], b[2] - b[0] + 1, b[3] - b[1] + 1) if b[2] >= b[0] else (0, 0, frame.size[0], frame.size[1])
                    box = expand_bbox(b[0], b[1], b[2], b[3], frame.size[0], frame.size[1])
                    errs = [c for c in lab.console if c["type"] in ("error", "pageerror", "http")]
                    return raw, box, info, errs, bg_shift(baseline, frame)

                free = crop("", False)
                locked = crop("", True)
                still = crop("&evidence=1", False)
                delta = max(edges(locked[0], still[0]), edges(locked[1], still[1]))
                free_delta = max(edges(free[0], still[0]), edges(free[1], still[1]))
                errs = free[3] + locked[3] + still[3]
                # 不钉相机时，裁框要明显变大，或背景块的位移要大于钉住之后。两边一样大的块匹配不算。
                seen = free_delta > 4 or free[4] > locked[4]
                ok = delta <= 4 and seen and found["best"] > 0.004 and not errs
                results.append(check("8-shake-crop", ok, method, delta=delta, freeDelta=free_delta, seen=seen,
                                      camOff=round(found["best"], 5), step=found["bestStep"],
                                      rawLock=list(locked[0]), rawStill=list(still[0]), rawFree=list(free[0]),
                                      shiftFree=free[4], shiftLock=locked[4], console=errs))
            guarded("8-shake-crop", shake_crop)

        # D1 接触表（不是检查项，只导出图给人看）
        if primary and not args.no_sheet:
            def sheet():
                out["contact_sheet"] = contact_sheet(lab, fq(primary), shots, bg=args.sheet_bg)
            guarded("contact-sheet", sheet)
        ctx.close()

        # 7 引擎接入检查（engine_check.py，最小游戏页 tests/browser/game.html）
        if not args.skip_engine:
            for be in want:
                if be in have:
                    engine_check.run_backend(browser, base, be, None, results)
                else:
                    results.append(check(f"7-engine-{be}", None, method, reason="该后端在 1-load 没通过，引擎检查跳过"))
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description="vfx-lab browser checks (Playwright, headless)")
    ap.add_argument("--backend", choices=["both", "webgpu", "webgl"], default="both")
    ap.add_argument("--channel", default="chrome", help="chrome（默认，本机 Chrome 无头）/ msedge / chromium（Playwright 自带）")
    ap.add_argument("--shots", help="截图目录（默认系统临时目录下 vfx-lab-shots，不进仓）")
    ap.add_argument("--strict", action="store_true", help="有 skip 也算失败")
    ap.add_argument("--headed", action="store_true", help="调试用：显示浏览器窗口")
    ap.add_argument("--no-sheet", action="store_true", help="不导出 D1 接触表")
    ap.add_argument("--sheet-bg", choices=["dark", "noon"], default="dark", help="接触表用的背景（默认 dark）")
    ap.add_argument("--budget-out", help="把 high 档两轮实测的 __lab.budgetJson() 写到这个路径（vfx_budget_check.py 的输入格式）")
    ap.add_argument("--only-sheet", action="store_true", help="只导出接触表，跳过六项检查（美术迭代用）")
    ap.add_argument("--skip-engine", action="store_true", help="跳过第 7 项引擎接入检查（engine_check.py）")
    args = ap.parse_args()
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, ValueError):
        pass
    try:
        out = run(args)
    except EnvError as e:  # 只有这一类算环境问题
        print(json.dumps({"env_error": str(e)[:500]}, ensure_ascii=False, indent=1))
        return 2
    except Exception as e:  # 其余意外：失败，不是 SKIP
        print(json.dumps({"error": f"{type(e).__name__}: {e}"[:500], "summary": {"pass": 0, "fail": 1, "skip": 0}}, ensure_ascii=False, indent=1))
        return 1
    statuses = [r["status"] for r in out["results"]]
    out["summary"] = {s: statuses.count(s) for s in ("pass", "fail", "skip")}
    print(json.dumps(out, ensure_ascii=False, indent=1))
    if "fail" in statuses or not statuses or (args.strict and "skip" in statuses):
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
