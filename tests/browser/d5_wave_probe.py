#!/usr/bin/env python3
"""d5_wave_probe.py —— D5 P04 屏幕冲击波推开画面的实测像素位移与折叠检查（ART-D5-FIX P1 的量法；lab_check 第 14 项调它做门槛）。

量的是输出 shader 真正做的事，不是公式值：
  1. 实验室页 ?fx=D5&seed=1&tier=…&hud=0&meter=off&paused=1&once=1&evidence=1（&cam=close 为近景），画布按 960 × 540 显示，__lab.seek 到某时刻、钉住相机。
  2. 在场景最上面盖一张满屏的「坐标码」面片（只在这个量法里临时加进场景，量完拿掉）：灰度 = 0.06 + 0.7 · fract(x / 64)（x 码），
     另一遍是 fract(y / 64)（y 码）；x、y 是渲染目标里的像素坐标。用灰度是因为 ACES 色调映射会串通道（R、G 分开编码时 G 的码值随 R 走）。
     场景 pass 里每个像素的颜色就是它自己的坐标，输出 shader 按冲击波偏移采样后，画布上每个像素的颜色就告诉我们它实际取的是哪个像素 ——
     偏移量直接从像素里读出来。
  3. 同一帧每种码画两遍：冲击波照常（读数帧）、冲击波关掉（波源表这一刻返回空，标定帧）。标定帧的中间一行 / 一列给出「码值 → 像素坐标」的对照
     （色调映射、sRGB 都在里面，不用自己算），读数帧按它反解出每个像素的采样坐标 s(p)，位移 = s(p) − p（像素）。
     标定帧自己也反解一遍，位移应当是 0（量法自检：99.9 分位 < 0.75 px）。
  4. 位移场先做 5 × 5 中值滤波（去掉码值回绕处 1 px 宽的插值毛刺），再按 ±3 px 中心差分求映射 p → s(p) 的雅可比行列式 det：
     det <= 0 的地方采样点前后颠倒 = 画面折叠（审查看到的左右对称花纹）。读数：最大位移（px、屏高单位）、det 最小值（0.5 分位）、det <= 0 的像素数。
  5. 波峰离环前沿多远：页面给出地面上 16 个方向、0–3.2 m 每 2 cm 一个点的屏幕坐标，沿每个方向找位移最大的半径 ρ*，
     和这一刻环的前沿半径（M13 实例的 ringR）比，取各方向的中位数（只算位移 > 0.5 px 的方向）。

用法：
  python tests/browser/d5_wave_probe.py                          # 默认：high 档中景 + 近景，落地后 0–0.4 s 的几个时刻，打印 JSON
  python tests/browser/d5_wave_probe.py --tiers high,low --cams mid --times 0.5583,0.575
  python tests/browser/d5_wave_probe.py --out <仓外目录>          # 另把读数帧 / 标定帧与位移图存下来
退出码：0 量完；1 页面出错；2 环境问题（没装 playwright / Pillow、浏览器起不来）或输出目录在仓库里。
"""
from __future__ import annotations

import argparse
import io
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

ROOT = Path(__file__).resolve().parents[2]
LAB = "demo/vfx-lab.html"
PROBE_QS = "fx=D5&seed=1&hud=0&meter=off&paused=1&once=1&evidence=1"
LAND_S = 0.54  # D5 落地时刻（demo/engine/demos/d5.js D5_TIMES.land）
# 落地后 1、2、3、4、5、7 步与 0.15 / 0.2 / 0.3 / 0.4 s（环 0.42 s 收完）
PROBE_TIMES = tuple(round(LAND_S + k / 60, 4) for k in (1, 2, 3, 4, 5, 7)) + tuple(round(LAND_S + x, 4) for x in (0.15, 0.2, 0.3, 0.4))
CAMS = {"mid": "", "close": "&cam=close"}
PERIOD = 64  # 坐标码的周期（px）：位移不会超过半个周期（0.06 屏高 = 32.4 px 是 post.js 的总长上限，实测远小于它）
VIEW_W, VIEW_H = 960, 540

# 画布按 960 × 540 显示、钉住相机、渲染一帧
JS_SEEK = """async (t) => {
  const c = document.querySelector('#view canvas');
  c.style.width = '960px'; c.style.height = '540px'; c.style.maxWidth = 'none';
  __lab.seek(t);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  await window.__vfx.lockCamera();
  return { w: c.width, h: c.height };
}"""

# 坐标码面片：开 / 关。冲击波：on = 照常，off = 波源表这一刻返回空（只改这个 Director 的波源表实例，关掉时删掉覆盖）
JS_PROBE = """async (o) => {
  const W = await import('three/webgpu');
  const T = await import('three/tsl');
  const P04 = await import('../code/threejs/recipes/P04-screen-wave.js');
  const d = __lab.director;
  if (window.__d5probe && o.probe && window.__d5probe.userData.axis !== o.axis) {
    d.scene.remove(window.__d5probe);
    window.__d5probe.geometry.dispose();
    window.__d5probe.material.dispose();
    window.__d5probe = null;
  }
  if (o.probe && !window.__d5probe) {
    const m = new W.MeshBasicNodeMaterial({ transparent: true, depthTest: false, depthWrite: false });
    m.blending = W.NoBlending;
    const sc = T.screenCoordinate;
    m.colorNode = T.vec3(T.fract(T.select(T.uniform(o.axis === 'y' ? 1 : 0).greaterThan(0.5), sc.y, sc.x).div(%(P)d)).mul(0.7).add(0.06));
    m.vertexNode = T.vec4(T.positionGeometry.xy, 0, 1);
    const mesh = new W.Mesh(new W.PlaneGeometry(2, 2), m);
    mesh.frustumCulled = false;
    mesh.renderOrder = 1e9;
    mesh.name = 'd5-wave-probe';
    mesh.userData.axis = o.axis;
    d.scene.add(mesh);
    window.__d5probe = mesh;
  } else if (!o.probe && window.__d5probe) {
    d.scene.remove(window.__d5probe);
    window.__d5probe.geometry.dispose();
    window.__d5probe.material.dispose();
    window.__d5probe = null;
  }
  const bus = P04.screenWaveBus(d);
  if (o.wave) delete bus.read; else bus.read = () => [];
  await window.__vfx.lockCamera();
  return __lab.screenWaveAmps();
}""" % {"P": PERIOD}

# 地面上 16 个方向、0–3.2 m 每 2 cm 的屏幕坐标（画布像素），和环的前沿半径
JS_GEOM = """() => {
  const d = __lab.director;
  const inst = d._all.find((i) => i.def.id === 'slam' && i.slot);
  if (!inst) return null;
  const cam = d.camera, c = document.querySelector('#view canvas');
  cam.updateMatrixWorld();
  const V = inst.center.clone();
  const rays = [];
  for (let k = 0; k < 16; k++) {
    const a = k * Math.PI * 2 / 16, pts = [];
    for (let i = 0; i <= 160; i++) {
      const r = i * 0.02;
      const p = V.clone().set(inst.center.x + Math.cos(a) * r, inst.center.y + 0.012, inst.center.z + Math.sin(a) * r).project(cam);
      pts.push([(p.x + 1) * 0.5 * c.width, (1 - p.y) * 0.5 * c.height]);
    }
    rays.push(pts);
  }
  return { ringR: inst.U.ringR.value, t: inst.t, rays, wavePeak: inst.wavePeak };
}"""


def _load(imx, imy):
    """x 码截图、y 码截图 → (宽, 高, x 码列表, y 码列表)（取 G 通道）；画布截图带 1 px 边框时去掉。"""
    out = []
    for im in (imx, imy):
        im = im.convert("RGB")
        w, h = im.size
        if (w, h) == (VIEW_W + 2, VIEW_H + 2):
            im = im.crop((1, 1, w - 1, h - 1))
            w, h = im.size
        out.append(list(im.split()[1].getdata()))
    return w, h, out[0], out[1]


def _runs(codes: list[int]) -> list[tuple[int, int]]:
    """标定行（列）里按码值回绕切成一段段单调上升的区间 [a, b]。"""
    cuts = [0]
    for i in range(1, len(codes)):
        if codes[i] < codes[i - 1] - 40:
            cuts.append(i)
    cuts.append(len(codes))
    return [(cuts[k], cuts[k + 1] - 1) for k in range(len(cuts) - 1) if cuts[k + 1] - cuts[k] >= 4]


def _inverse(codes: list[int]) -> list[tuple[int, int, list]]:
    """每段做一张「码值 0..255 → 坐标（像素中心为整数）」的表（段内线性插值；段外 None）。"""
    out = []
    for a, b in _runs(codes):
        tab: list = [None] * 256
        for i in range(a, b):
            c0, c1 = codes[i], codes[i + 1]
            if c1 < c0:
                continue
            if c1 == c0:
                if tab[c0] is None:
                    tab[c0] = i + 0.5
                continue
            for c in range(c0, c1 + 1):
                tab[c] = i + (c - c0) / (c1 - c0)
        out.append((a, b, tab))
    return out


def _decode(v: int, p: int, inv: list) -> float | None:
    """码值 v 在像素 p 处 → 离 p 最近的那个候选坐标。"""
    best = None
    for a, b, tab in inv:
        if b < p - PERIOD or a > p + PERIOD:
            continue
        x = tab[v]
        if x is not None and (best is None or abs(x - p) < abs(best - p)):
            best = x
    return best


def _median(vals: list) -> float | None:
    v = sorted(x for x in vals if x is not None)
    if not v:
        return None
    return v[len(v) // 2]


def displacement(wave_xy, ident_xy, roi=None) -> dict:
    """读数帧（x 码、y 码两张）+ 标定帧（同）→ 位移场与折叠读数。roi = (x0, y0, x1, y1)（像素，含端点；缺省整幅去掉 8 px 边）。"""
    w, h, rw, gw = _load(*wave_xy)
    w2, h2, ri, gi = _load(*ident_xy)
    if (w, h) != (w2, h2):
        raise ValueError("两帧尺寸不同")
    yc, xc = h // 2, w // 2
    inv_x = _inverse([ri[yc * w + i] for i in range(w)])
    inv_y = _inverse([gi[j * w + xc] for j in range(h)])
    x0, y0, x1, y1 = roi or (8, 8, w - 9, h - 9)
    x0, y0, x1, y1 = max(8, int(x0)), max(8, int(y0)), min(w - 9, int(x1)), min(h - 9, int(y1))
    nx, ny = x1 - x0 + 1, y1 - y0 + 1

    def field(rr, gg):
        dx = [[None] * nx for _ in range(ny)]
        dy = [[None] * nx for _ in range(ny)]
        for j in range(ny):
            y = y0 + j
            for i in range(nx):
                x = x0 + i
                k = y * w + x
                sx = _decode(rr[k], x, inv_x)
                sy = _decode(gg[k], y, inv_y)
                if sx is not None and sy is not None:
                    dx[j][i] = sx - x
                    dy[j][i] = sy - y
        return dx, dy

    def med5(f):
        out = [[None] * nx for _ in range(ny)]
        for j in range(ny):
            for i in range(nx):
                vals = [f[jj][ii] for jj in range(max(0, j - 2), min(ny, j + 3)) for ii in range(max(0, i - 2), min(nx, i + 3))]
                out[j][i] = _median(vals)
        return out

    def mag_max(dx, dy):
        best, at = 0.0, None
        for j in range(ny):
            for i in range(nx):
                if dx[j][i] is None or dy[j][i] is None:
                    continue
                m = (dx[j][i] ** 2 + dy[j][i] ** 2) ** 0.5
                if m > best:
                    best, at = m, (x0 + i, y0 + j)
        return best, at

    # 自检：标定帧自己反解，位移应当是 0
    sdx, sdy = field(ri, gi)
    self_err = sorted(((sdx[j][i] ** 2 + sdy[j][i] ** 2) ** 0.5) for j in range(ny) for i in range(nx) if sdx[j][i] is not None and sdy[j][i] is not None)
    self_p999 = self_err[int(0.999 * (len(self_err) - 1))] if self_err else None

    dx, dy = field(rw, gw)
    valid = sum(1 for j in range(ny) for i in range(nx) if dx[j][i] is not None)
    mdx, mdy = med5(dx), med5(dy)
    peak, peak_at = mag_max(mdx, mdy)
    # 雅可比行列式：s(p) = p + d(p)，±3 px 中心差分
    S = 3
    dets = []
    fold_px = 0
    for j in range(S, ny - S):
        for i in range(S, nx - S):
            a = (mdx[j][i + S], mdx[j][i - S], mdx[j + S][i], mdx[j - S][i], mdy[j][i + S], mdy[j][i - S], mdy[j + S][i], mdy[j - S][i])
            if any(v is None for v in a):
                continue
            dxx, dxy = (a[0] - a[1]) / (2 * S), (a[2] - a[3]) / (2 * S)
            dyx, dyy = (a[4] - a[5]) / (2 * S), (a[6] - a[7]) / (2 * S)
            det = (1 + dxx) * (1 + dyy) - dxy * dyx
            dets.append(det)
            if det <= 0:
                fold_px += 1
    dets.sort()
    return {
        "w": w, "h": h, "roi": [x0, y0, x1, y1], "valid": valid, "px": nx * ny,
        "peak_px": round(peak, 2), "peak_screen_h": round(peak / h, 5), "peak_at": peak_at,
        "det_min": round(dets[0], 3) if dets else None, "det_p005": round(dets[int(0.005 * (len(dets) - 1))], 3) if dets else None,
        "fold_px": fold_px, "self_check_p999_px": round(self_p999, 3) if self_p999 is not None else None,
        "_field": (mdx, mdy, x0, y0),
    }


def peak_vs_front(res: dict, geom: dict) -> dict:
    """沿地面 16 个方向找位移最大的半径 ρ*（米），和环前沿半径比。只算这一方向最大位移 > 0.5 px 的方向。"""
    mdx, mdy, x0, y0 = res["_field"]
    ny, nx = len(mdx), len(mdx[0]) if mdx else 0
    deltas = []
    for pts in geom["rays"]:
        best, rho = 0.0, None
        for k, (px, py) in enumerate(pts):
            i, j = int(round(px - 0.5)) - x0, int(round(py - 0.5)) - y0
            if not (0 <= i < nx and 0 <= j < ny) or mdx[j][i] is None or mdy[j][i] is None:
                continue
            m = (mdx[j][i] ** 2 + mdy[j][i] ** 2) ** 0.5
            if m > best:
                best, rho = m, k * 0.02
        if best > 0.5 and rho is not None:
            deltas.append(rho - geom["ringR"])
    deltas.sort()
    return {"ringR_m": round(geom["ringR"], 3), "rays": len(deltas),
            "peak_minus_front_m": round(deltas[len(deltas) // 2], 3) if deltas else None,
            "spread_m": [round(deltas[0], 3), round(deltas[-1], 3)] if deltas else None}


def roi_of(geom: dict, w: int, h: int, pad: int = 24) -> tuple[int, int, int, int]:
    """环（前沿外 0.6 m 以内）投到屏幕上的包围盒。"""
    xs, ys = [], []
    lim = geom["ringR"] + 0.6
    for pts in geom["rays"]:
        for k, (px, py) in enumerate(pts):
            if k * 0.02 <= lim:
                xs.append(px)
                ys.append(py)
    return (max(0, int(min(xs)) - pad), max(0, int(min(ys)) - pad), min(w - 1, int(max(xs)) + pad), min(h - 1, int(max(ys)) + pad))


def shot(page):
    from PIL import Image

    return Image.open(io.BytesIO(page.locator("#view canvas").screenshot(type="png"))).convert("RGB")


def open_case(page, base: str, tier: str, cam: str, extra: str = "") -> None:
    page.goto(f"{base}/{LAB}?{PROBE_QS}&tier={tier}{CAMS[cam]}{extra}", wait_until="load")
    page.wait_for_function("() => (window.__lab && window.__lab.ready && window.__vfx) || /初始化失败/.test(document.getElementById('status')?.textContent || '')", timeout=90000)
    status = page.evaluate("() => document.getElementById('status')?.textContent || ''")
    if "初始化失败" in status:
        raise RuntimeError(status[:600])


def measure_time(page, t: float, save: Path | None = None, tag: str = "") -> dict:
    size = page.evaluate(JS_SEEK, t)
    geom = page.evaluate(JS_GEOM)
    ident, wave = [], []
    for axis in ("x", "y"):
        amps_off = page.evaluate(JS_PROBE, {"probe": True, "wave": False, "axis": axis})
        ident.append(shot(page))
        amps_on = page.evaluate(JS_PROBE, {"probe": True, "wave": True, "axis": axis})
        wave.append(shot(page))
    page.evaluate(JS_PROBE, {"probe": False, "wave": True, "axis": "x"})
    if geom is None:
        return {"t": t, "error": "没有在场的落地实例"}
    roi = roi_of(geom, size["w"], size["h"])
    res = displacement(wave, ident, roi)
    res.update(peak_vs_front(res, geom))
    res["t"] = t
    res["t_after_land"] = round(geom["t"], 4)
    res["amps"] = amps_on
    res["amps_off"] = amps_off
    res["wavePeak_formula"] = geom["wavePeak"]
    if save is not None:
        wave[0].save(save / f"d5_wave_{tag}_t{t:.4f}_probe_x.png")
        ident[0].save(save / f"d5_wave_{tag}_t{t:.4f}_ident_x.png")
        _save_map(res, save / f"d5_wave_{tag}_t{t:.4f}_disp.png")
    res.pop("_field")
    return res


def _save_map(res: dict, path: Path) -> None:
    """位移大小的灰度图（8 px = 白），看波带落在哪。"""
    from PIL import Image

    mdx, mdy, _x0, _y0 = res["_field"]
    ny, nx = len(mdx), len(mdx[0])
    im = Image.new("L", (nx, ny))
    im.putdata([0 if mdx[j][i] is None else min(255, int(((mdx[j][i] ** 2 + mdy[j][i] ** 2) ** 0.5) * 32)) for j in range(ny) for i in range(nx)])
    im.save(path)


def measure_case(page, base: str, tier: str, cam: str, times=PROBE_TIMES, extra: str = "", save: Path | None = None) -> dict:
    open_case(page, base, tier, cam, extra)
    rows = [measure_time(page, t, save, f"{tier}_{cam}") for t in times]
    ok_rows = [r for r in rows if "error" not in r]
    fronts = [abs(r["peak_minus_front_m"]) for r in ok_rows if r.get("peak_minus_front_m") is not None]
    return {
        "tier": tier, "cam": cam, "backend": page.evaluate("() => __lab.backend"),
        "peak_px": max((r["peak_px"] for r in ok_rows), default=0.0),
        "peak_screen_h": max((r["peak_screen_h"] for r in ok_rows), default=0.0),
        "fold_px": sum(r["fold_px"] for r in ok_rows),
        "det_min": min((r["det_min"] for r in ok_rows if r["det_min"] is not None), default=None),
        "self_check_p999_px": max((r["self_check_p999_px"] or 0) for r in ok_rows) if ok_rows else None,
        "front_abs_max_m": max(fronts) if fronts else None,
        "rows": rows,
    }


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--tiers", default="high")
    ap.add_argument("--cams", default="mid,close")
    ap.add_argument("--times", help="逗号分隔的绝对时刻（秒）；缺省落地后 1–9 步与 0.15 / 0.2 / 0.3 / 0.4 s")
    ap.add_argument("--out", help="另把读数帧 / 标定帧 / 位移图存到这个目录（只许仓库外）")
    ap.add_argument("--extra", default="", help="附加到地址栏的参数（例如 &forceWebGL=1）")
    ap.add_argument("--channel", default="chrome")
    a = ap.parse_args()
    try:
        from PIL import Image  # noqa: F401
    except ImportError:
        print("没装 Pillow", file=sys.stderr)
        return 2
    save = None
    if a.out:
        save = Path(a.out).resolve()
        if save == ROOT or ROOT in save.parents:
            print("输出目录不能在仓库里", file=sys.stderr)
            return 2
        save.mkdir(parents=True, exist_ok=True)
    times = tuple(float(x) for x in a.times.split(",")) if a.times else PROBE_TIMES
    from _harness import EnvError, browser_session  # noqa: E402

    res, errors = [], []
    try:
        with browser_session(a.channel, False) as (browser, base, _srv):
            ctx = browser.new_context(viewport={"width": 1400, "height": 900}, device_scale_factor=1)
            page = ctx.new_page()
            page.on("pageerror", lambda e: errors.append(f"pageerror: {str(e)[:200]}"))
            page.on("console", lambda m: m.type == "error" and errors.append(f"error: {m.text[:200]}"))
            for tier in [x for x in a.tiers.split(",") if x]:
                for cam in [x for x in a.cams.split(",") if x]:
                    res.append(measure_case(page, base, tier, cam, times, a.extra, save))
            ctx.close()
    except EnvError as e:
        print(f"环境问题：{e}", file=sys.stderr)
        return 2
    except RuntimeError as e:
        errors.append(str(e)[:600])
    print(json.dumps({"cases": res, "errors": errors}, ensure_ascii=False))
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
