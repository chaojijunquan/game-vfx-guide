#!/usr/bin/env python3
"""
fluid_check.py —— 流体核心的浏览器对拍（FLUID-DESIGN v1.6 §12.3；Playwright 无头，两种后端），驱动 tests/browser/fluid.html。

检查项（每项两后端各一遍，名字带 -webgpu / -webgl 后缀）：
  detect          S-F1：半浮点 R / RG / RGBA 渲染目标写已知值读回一致（回退阶梯第 1 级）
  direction       S-F2：在 (0.2, 0.2) 注入，读回最大值在左下象限
  per-pass-<cfg>  逐 pass 隔离对拍（第 3 次返修起的硬项，量法照审查意见）：GPU 一个 pass 一个 pass 跑并读回，CPU 同一 pass 的输入全部取 GPU 上一 pass 的读回，
                  输出按本机 GPU 写半浮点目标的舍入（detect 的 rounding）量化后逐元素比，违例数必须 0。逐元素合格 = |差| ≤ 1e-5（近零下限）
                  或 ≤ min(2 ulp, max(2e-3, 1 ulp))：量级 < 2 处 ≤ 2 ulp（比设计书 2e-3 还紧，审查要的 ulp 判据——2e-3 对量级 < 1 的通道太松，
                  浮力 × 1.03 只差 ~2e-3）；量级 ≥ 2 处 2e-3 不到 1 ulp、半精度表示不了，收紧到 ≤ 1 ulp。设计门槛只在表示不了的地方让位。
                  障碍 / 旋度 / forces / 散度 / 每次 Jacobi / 减梯度 / 状态平流（含反应、钩子、注入、出口侵蚀）/ 速度平流 各一行；
                  k1（k = 1，源 expand、盒平均、海绵与出口侵蚀）、k3hook（k = 3，测试反应钩子、参照系、冲量 expand）、
                  k4cup（k = 4，解析静态杯前倾 30° + 漂移 0.12 m、动态圆环）、lowBake（low，烘焙静态、噪声旋度、forces 里现算涡量约束、30 Hz）、
                  k1pull（第 4 次返修：发射体慢速横移，源回拉「只补不减」的扣减分支）
                  k1stop（发射体斜向移动后急停，源随动速度衰减）
  per-pass-mutant-<m>  变异对照（量法会红）：只给 GPU 的浮力 × 1.03（forces）/ 参照系速度偏 0.05 状态像素（shift）/ 源回拉退回原式（pull，配 k1pull）/ 错误放大急停注入（brake，配 k1stop），
                  同一量法必须在对应行报违例
  per-pass-chain-<cfg>  旧量法（同步后两边各走一步、链式比，差经 1/dx 放大）只记录
  end-to-end      关燃烧光滑组 30 步：最大差 ≤ 0.01、平均 ≤ 1e-3；燃烧组 90 步只比统计量（总量、分位 ≤ 5%，质心 ≤ 0.05 面片宽高）
  worst-nan       最坏输入 600 步（风 9 m/s、expand 6、8 个源、low）后 probe('nan') = 0
  nan-inject      S-F10：注入 0/0 后下一步读回 NaN = 0、被清成 0
  multi-step      S-F4：一帧 50 步与 50 帧各 1 步读回逐位相同
  residual        三档 probe('residual') ≤ FLUID_RESIDUAL_MAX
  seek-repeat     重复 seek / 实时 3 s 后 seek 逐位相同、换 seed 不同、重放期间 Math.random 调用 0 次
  pcg             pcgHash GPU = CPU（大格号、回绕、seed 0xFFFFFFFF），输出 < 1
  display-nodes   S-F12：1、2、3 步后显示节点读回 = 状态，节点 .value 是最新目标，programs 不增、Math.random 0 次、材质引用不变
  world-velocity  worldVelocity 与 CPU sampleVelocity 同点差 ≤ 2e-3
  top-smoke       顶部接力内沿的单位冷烟材质覆盖率与 CPU 原状态对照
  obstacle-edge   障碍距离场双线性跨格覆盖率
  smoke-normal    low 两步插值的烟受光法线方向
  smoke-shade     TSL smokeShade 与 smokeShadeCpu 差 ≤ 2/255（#28）
  aces            ACES 读回（画布截图）与 acesFilmicSRGB 差 ≤ 1/255
  tier-switch     运行中换档三连 high → med → low → high（两个在场 + 池内 + tiers { low: false }）：贴图数、programs、Math.random 不变，
                  每步 pass ≤ 新档预算、Jacobi 与 Node #19 一致（20/20 → 12/12 → 6/6 → 20/20）、总量差 ≤ 5%、low 头两帧显示总量差 ≤ 5%、NaN 0、
                  池内尺寸跟档、tier-off 在 low 时 1 × 1、升回 high restarted 且 30 步后与同 seed 新起逐位相同
  leak            建 / 销毁 20 次，贴图数回到原值；正向对照：建 3 个不释放贴图数必涨、释放后回落
  console         全程（含一帧 2000 个 pass）console error / warning 0 条
  fallback        §4.7 回退阶梯：本机探测级别（应为第 1 级）；第 2 级强制 RGBA16F 与第 1 级 30 步读回逐位相同；第 3 级（假探测 → CPU）能跑、HUD「流体：CPU 回退」
  reload          S-F5 跨页重载：新开一页同 seed 重放 120 步，哈希与第一页逐位相同
  gpu-info / perf / divergence  显卡、S-F3 / S-F11 步进吞吐（读回开销单列）、S-F8 两后端分岔读数（只记录）
  --hook <模块路径> --export <导出名>：只跑「状态平流 + 钩子」逐 pass 隔离对拍（同上量法，三个步号）与 600 步最坏输入 NaN（车道用）；
     核心自测：--hook /code/threejs/fluid/fluid-passes.js --export TEST_REACTION

用法：python tests/browser/fluid_check.py [--backend both|webgpu|webgl] [--channel chrome] [--only 名字,名字] [--shots 目录]
      python tests/browser/fluid_check.py --hook <模块路径> --export <导出名>
      --hook 的模块路径是站点根绝对路径（以 / 开头、不带盘符和反斜杠）。Git Bash（MSYS）会把 /code/... 这类参数改写成
      C:/Program Files/Git/code/...，在 Git Bash 里要先设 MSYS_NO_PATHCONV=1（PowerShell / cmd 不用）；路径不合格时直接报错退出 1。
退出码：0 全部通过；1 有失败项；2 环境问题（没装 playwright、浏览器或服务器起不来）。
"""
from __future__ import annotations

import argparse
import io
import json
import re
import sys
from pathlib import Path
from urllib.parse import urlencode

from _harness import ConsoleLog, EnvError, browser_session, check, failed

PASS_TOL = 2e-3  # 设计书 §12.3 的绝对门槛
ISO_TOL = {"ulp": 2, "abs": 1e-5, "design": PASS_TOL}  # 隔离量法的逐元素判据（见文件头 per-pass 说明）
SMOOTH_MAX, SMOOTH_MEAN = 0.01, 1e-3
BURN_REL = 0.05
WORLDVEL_TOL = 2e-3
SMOKE_TOL = 2.0
ACES_TOL = 1.0
MASS_REL = 0.05
EXPECT_JACOBI = {"med": [12, 12], "low": [6, 6], "high": [20, 20]}  # 与 Node #19 的换档重排一致
TIMEOUT_MS = 600_000


def open_page(browser, base: str, be: str, extra: dict | None = None):
    params = {}
    if be == "webgl":
        params["forceWebGL"] = "1"
    if extra:
        params.update(extra)
    ctx = browser.new_context(viewport={"width": 480, "height": 540})
    page = ctx.new_page()
    page.set_default_timeout(TIMEOUT_MS)
    log = ConsoleLog(page)
    q = urlencode(params)
    page.goto(f"{base}/tests/browser/fluid.html" + (f"?{q}" if q else ""), wait_until="load")
    page.wait_for_function("window.__fluidReady === true", timeout=120_000)
    got = page.evaluate("window.__fluid.backend")
    if got != be:
        raise RuntimeError(f"后端没生效：要 {be}，页面是 {got}")
    return ctx, page, log


def ev(page, expr: str, *args):
    return page.evaluate(expr, *args) if args else page.evaluate(expr)


def aces_check(page, be: str) -> dict:
    from PIL import Image
    r = ev(page, "async () => await window.__fluid.acesPatches()")
    png = page.locator("canvas").screenshot()
    img = Image.open(io.BytesIO(png)).convert("RGB")
    worst, rows = 0.0, []
    for p in r["list"]:
        x, y, w, h = p["rect"]
        px = [img.getpixel((x + i, y + j)) for j in range(h) for i in range(w)]
        med = [sorted(c[k] for c in px)[len(px) // 2] for k in range(3)]
        d = max(abs(med[k] - p["expect"][k]) for k in range(3))
        worst = max(worst, d)
        rows.append({"name": p["name"], "got": med, "expect": [round(v, 2) for v in p["expect"]], "diff": round(d, 2)})
    bad = [x for x in rows if x["diff"] > ACES_TOL]
    return check(f"aces-{be}", worst <= ACES_TOL, "画布截图色块中位数 vs acesFilmicSRGB（0–255）", worst=round(worst, 3), bad=bad[:8], n=len(rows))


def top_metrics(fluid, clean, info):
    from lab_sections import common
    w, h, af = common.alpha_map(fluid, clean)
    inner = common.handoff_inner_alpha(af, w, h, info["inner"], (0, -1), info["pxPerM"])
    return {**common.exit_cut_metrics(fluid, clean, info["quad"], "top"), "innerAlpha": inner}


def run_backend(browser, base: str, be: str, only: set | None, results: list, shots: Path | None) -> dict:
    want = lambda n: (not only) or n in only  # noqa: E731
    rec: dict = {}
    ctx, page, log = open_page(browser, base, be)
    try:
        def guarded(name: str, fn):
            if not want(name):
                return
            try:
                results.append(fn())
            except Exception as e:  # noqa: BLE001 —— 单项失败不影响其他项
                results.append(failed(f"{name}-{be}", "page.evaluate", e))

        def detect():
            r = ev(page, "async () => await window.__fluid.detect()")
            ok = bool(r.pop("ok"))
            return check(f"detect-{be}", ok, "4×4 半浮点目标写已知值读回", **r)
        guarded("detect", detect)

        def direction():
            r = ev(page, "async () => await window.__fluid.direction()")
            ok = bool(r.pop("ok"))
            return check(f"direction-{be}", ok, "(0.2, 0.2) 注入 → 最大值在左下象限", **r)
        guarded("direction", direction)

        def iso_rows(r):
            return {k: {"abs": round(v["max"], 6), "ulpMax": round(v["ulpMax"], 2), "at": round(v["at"], 4), "exact": round(v["exact"], 4), "le1": round(v["le1"], 4),
                        "viol": v["viol"], "violMaxUlp": round(v["violMaxUlp"], 1), "violAt": v["violAt"]} for k, v in r["rows"].items()}

        for cfg in ("k1", "k3hook", "k4cup", "lowBake", "k1pull", "k1stop"):
            def pp(cfg=cfg):
                r = ev(page, "async (a) => await window.__fluid.perPassIsolated(a[0], 12, null, a[1])", [cfg, ISO_TOL])
                return check(f"per-pass-{cfg}-{be}", r["violations"] == 0,
                             f"隔离逐 pass：逐元素 |差| ≤ {ISO_TOL['abs']} 或 ≤ min({ISO_TOL['ulp']} ulp, max({PASS_TOL}, 1 ulp))，违例 0（tier {r['tier']}、k {r['k']}、CPU 量化 {r['quantize']}）；abs 列是最大绝对差",
                             violations=r["violations"], worstAbs=r["worst"], worstUlp=r["worstUlp"], rows=iso_rows(r))
            guarded(f"per-pass-{cfg}", pp)

        for mut, row, mcfg in (("forces", "forces", "k1"), ("shift", "advectState", "k1"), ("pull", "forces", "k1pull"), ("brake", "forces", "k1stop")):
            def mt(mut=mut, row=row, mcfg=mcfg):
                r = ev(page, "async (a) => await window.__fluid.perPassIsolated(a[2], 12, a[0], a[1])", [mut, ISO_TOL, mcfg])
                rows = r["rows"]
                before = [k for k in ("obstacle", "curl") if k in rows and rows[k]["viol"]]
                ok = rows[row]["viol"] > 0 and not before
                return check(f"per-pass-mutant-{mut}-{be}", ok, f"变异对照：只改 GPU（{mut}），同一量法必须在 {row} 行报违例、之前的行不报",
                             violations=r["violations"], hit=rows[row]["viol"], hitMaxUlp=round(rows[row]["violMaxUlp"], 1), hitAbs=rows[row]["max"], falseBefore=before)
            guarded(f"per-pass-mutant-{mut}", mt)

        def e2e():
            r = ev(page, "async () => await window.__fluid.endToEnd()")
            sm, bu = r["smooth"], r["burn"]["rel"]
            ok = sm["max"] <= SMOOTH_MAX and sm["mean"] <= SMOOTH_MEAN and bu["total"] <= BURN_REL and bu["q50"] <= BURN_REL and bu["q90"] <= BURN_REL and bu["cx"] <= 0.05 and bu["cy"] <= 0.05
            return check(f"end-to-end-{be}", ok, "光滑组逐点、燃烧组统计量", smooth=sm, burn=bu)
        guarded("end-to-end", e2e)

        def worst():
            r = ev(page, "async () => await window.__fluid.worst()")
            return check(f"worst-nan-{be}", r["nan"] == 0, "最坏输入 600 步后 NaN 计数", **r)
        guarded("worst-nan", worst)

        def nan_inject():
            r = ev(page, "async () => await window.__fluid.nanInject()")
            return check(f"nan-inject-{be}", r["nan"] == 0 and r["maxTempAfter"] == 0, "注入 0/0 后读回（位模式清零）", **r)
        guarded("nan-inject", nan_inject)

        def multi():
            r = ev(page, "async () => await window.__fluid.multiStep()")
            return check(f"multi-step-{be}", bool(r["same"]), "一帧 50 步 vs 50 帧各 1 步哈希", **r)
        guarded("multi-step", multi)

        def resid():
            r = ev(page, "async () => await window.__fluid.residual()")
            ok = all(v["residual"] <= v["max"] for v in r.values())
            return check(f"residual-{be}", ok, "60 步 probe('residual') 的最大值 ≤ FLUID_RESIDUAL_MAX", **r)
        guarded("residual", resid)

        def seek():
            r = ev(page, "async () => await window.__fluid.seekRepeat()")
            ok = r["twice"] and r["afterRealtime"] and r["otherSeedDiffers"] and r["randomCalls"] == 0
            return check(f"seek-repeat-{be}", ok, "reset 重放哈希 / Math.random 计数", **r)
        guarded("seek-repeat", seek)

        def pcg():
            r = ev(page, "async () => await window.__fluid.pcgTable()")
            return check(f"pcg-{be}", r["mismatch"] == 0 and r["belowOne"], "GPU pcgHashU 与 CPU 逐位", **r)
        guarded("pcg", pcg)

        def disp():
            r = ev(page, "async () => await window.__fluid.displayNodes()")
            # programs 计数读 renderer._pipelines（r187 的 renderer.info 没有 programs）；读不到页面直接抛错，不再见 None 放行（第 2 次返修 P1）。
            # control：另建一张新源码材质渲一次，计数必须增加——证明这个计数器看得见重编译
            ok = all(x["maxDiff"] <= 1e-3 and x["nodeIsLatest"] for x in r["rows"]) and r["randomCalls"] == 0 and r["materialSame"] \
                and r["programsBefore"] is not None and r["programsAfter"] == r["programsBefore"] and r["control"]["detected"]
            return check(f"display-nodes-{be}", ok, "显示节点读回 vs 状态读回；着色器程序数不增（对照：新源码必增）、Math.random、材质引用", **r)
        guarded("display-nodes", disp)

        def wv():
            r = ev(page, "async () => await window.__fluid.worldVel()")
            return check(f"world-velocity-{be}", r["maxDiff"] <= WORLDVEL_TOL, "worldVelocity vs sampleVelocity", **r)
        guarded("world-velocity", wv)

        def top_smoke():
            r = ev(page, "async () => await window.__fluid.topSmoke()")
            return check(f"top-smoke-{be}", r["n"] > 0 and r["maxDiff"] < 1e-5,
                         "开放顶边内沿向内 0.05 m，冷烟材质覆盖率与原状态一致", **r)
        guarded("top-smoke", top_smoke)

        def obstacle_edge():
            values = ev(page, "async () => await window.__fluid.obstacleEdge()")
            expected = [0, 0.15625, 0.84375, 1]
            ok = len(values) == 4 and all(abs(a - b) < 1e-5 for a, b in zip(values, expected))
            return check(f"obstacle-edge-{be}", ok, "跨格 SDF 必须有连续的软边覆盖率", coverage=values)
        guarded("obstacle-edge", obstacle_edge)

        def smoke_normal():
            r = ev(page, "async () => await window.__fluid.smokeNormal()")
            return check(f"smoke-normal-{be}", r["x25"] > 0.8 and r["x75"] < -0.8 and r["ripple"] < 0.3,
                         "两帧密度梯度相反，low 强边缘随显示权重翻转，弱波纹不产生同幅明暗", **r)
        guarded("smoke-normal", smoke_normal)

        def smoke():
            r = ev(page, "async () => await window.__fluid.smokeTable()")
            return check(f"smoke-shade-{be}", r["maxDiff255"] <= SMOKE_TOL, "TSL smokeShade vs smokeShadeCpu（×255）", **r)
        guarded("smoke-shade", smoke)

        def tiers():
            r = ev(page, "async () => await window.__fluid.tierSwitch()")
            errs = []
            if r["texturesAfter"] != r["texturesBefore"]:
                errs.append("贴图数变了")
            if r["programsBefore"] is None or r["programsAfter"] != r["programsBefore"]:
                errs.append(f"着色器程序数 {r['programsBefore']} → {r['programsAfter']}（换档后首步编译）")
            if not r["control"]["detected"]:
                errs.append(f"重编译对照没被计数器看见：{r['control']}")
            if not r["coldControl"]["detected"]:
                errs.append(f"没 warm 的 sim 换档时程序数没增（量法无效）：{r['coldControl']}")
            if r["randomCalls"] != 0:
                errs.append("换档期间调了 Math.random")
            for s in r["seq"]:
                if s["passes"] > s["budget"]:
                    errs.append(f"{s['tier']} pass {s['passes']} > {s['budget']}")
                if s["jacobi"] != EXPECT_JACOBI[s["tier"]]:
                    errs.append(f"{s['tier']} Jacobi {s['jacobi']} ≠ {EXPECT_JACOBI[s['tier']]}")
                if s["massRel"] > MASS_REL:
                    errs.append(f"{s['tier']} 换档总量差 {s['massRel']:.3f}")
                if s["dispRel"] > MASS_REL:
                    errs.append(f"{s['tier']} 换档后头两帧显示总量差 {s['dispRel']:.3f}（显示节点 sampleState 读回）")
                want_mix = [0.25, 0.75] if s["tier"] == "low" else [1, 1]
                if sorted(s["dispMix"]) != want_mix:
                    errs.append(f"{s['tier']} 头两帧显示权重 {s['dispMix']} ≠ {want_mix}（low 两步插值没落到显示节点）")
                if s["nan"]:
                    errs.append(f"{s['tier']} NaN {s['nan']}")
                if s["poolSize"] != s["poolExpect"]:
                    errs.append(f"池内尺寸 {s['poolSize']} ≠ {s['poolExpect']}")
            if r["offLow"]["reason"] != "tier-off" or r["offLowSize"] != [1, 1]:
                errs.append(f"tier-off：{r['offLow']} {r['offLowSize']}")
            if not r["offHigh"].get("restarted"):
                errs.append("升档没有 restarted")
            if not r["restartSame"]:
                errs.append("restarted 后 30 步与同 seed 新起不同")
            return check(f"tier-switch-{be}", not errs, "运行中换档三连（v1.5 / v1.6）", errors=errs, seq=r["seq"], textures=[r["texturesBefore"], r["texturesAfter"]],
                         programs=[r["programsBefore"], r["programsAfter"]], control=r["control"], coldControl=r["coldControl"], randomCalls=r["randomCalls"], offLow=r["offLow"], offHigh=r["offHigh"])
        guarded("tier-switch", tiers)

        def leak():
            r = ev(page, "async () => await window.__fluid.leak()")
            c = r["control"]
            return check(f"leak-{be}", r["after"] == r["before"] and c["grew"] and c["released"] == r["after"],
                         "建 / 销毁 20 次后 renderer.info.memory.textures 回原值；对照：3 个不释放必涨、释放后回落", **r)
        guarded("leak", leak)

        def flood():
            log.clear()
            r = ev(page, "async () => await window.__fluid.flood()")
            items = log.snapshot()
            return check(f"console-flood-{be}", not items, "一帧 2000 个 pass 后 console error / warning", passes=r["passes"], items=items[:5])
        guarded("console-flood", flood)

        if want("aces"):
            try:
                results.append(aces_check(page, be))
            except Exception as e:  # noqa: BLE001
                results.append(failed(f"aces-{be}", "截图", e))

        if want("perf"):
            try:
                rec["perf"] = ev(page, "async () => await window.__fluid.perf()")
                results.append(check(f"perf-{be}", None, "S-F3 / S-F11 只记录", **rec["perf"]))
            except Exception as e:  # noqa: BLE001
                results.append(failed(f"perf-{be}", "page.evaluate", e))
        if want("divergence"):
            try:
                rec["divergence"] = ev(page, "async () => await window.__fluid.divergence()")
            except Exception as e:  # noqa: BLE001
                results.append(failed(f"divergence-{be}", "page.evaluate", e))

        def fallback():
            r = ev(page, "async () => await window.__fluid.fallback()")
            ok = r["autoLevel"] == 1 and r["autoNote"] == "" and r["autoBackend"] == "gpu" and r["rgbaLevel"] == 2 and "RGBA16F" in r["rgbaNote"] and r["rgbaSame"] \
                and r["rgbaKB"] > r["nativeKB"] and r["cpuLevel"] == 3 and r["cpuNote"] == "流体：CPU 回退" and r["cpuBackend"] == "cpu" and r["cpuHz"] == 30 and r["cpuSteps"] > 0
            return check(f"fallback-{be}", ok, "§4.7 本机第 1 级；第 2 级 RGBA16F 与第 1 级逐位相同；第 3 级 CPU 回退能跑、HUD 文本", **r)
        guarded("fallback", fallback)

        for cfg in ("k1", "k3hook", "k4cup", "lowBake"):
            def chain(cfg=cfg):
                r = ev(page, "async (n) => await window.__fluid.perPass(n)", cfg)
                rows = [{k: ([round(v["max"], 6), round(v["ulp"], 2), round(v["mag"], 3)] if isinstance(v, dict) else v) for k, v in row.items() if k not in ("worst", "worstUlp")} for row in r["rows"]]
                return check(f"per-pass-chain-{cfg}-{be}", None, "只记录：旧量法（同步后两边各走一步、链式比，前面 pass 的差经 1/dx 放大）；行内 [abs, ulp, |cpu|]",
                             worst=r["worst"], worstUlp=r["worstUlp"], rows=rows)
            guarded(f"per-pass-chain-{cfg}", chain)

        if want("gpu-info"):
            try:
                rec["gpu"] = ev(page, "async () => await window.__fluid.gpuInfo()")
                results.append(check(f"gpu-info-{be}", None, "显卡（只记录）", **rec["gpu"]))
            except Exception as e:  # noqa: BLE001
                results.append(failed(f"gpu-info-{be}", "page.evaluate", e))

        if want("reload"):
            try:
                rec["seekHash"] = ev(page, "async () => (await window.__fluid.seekRepeat()).hash")
            except Exception as e:  # noqa: BLE001
                results.append(failed(f"reload-{be}", "page.evaluate", e))

        results.append(check(f"console-{be}", not log.snapshot(), "全程 console error / warning / pageerror", items=log.snapshot()[:8]))
    finally:
        ctx.close()
    if want("reload") and rec.get("seekHash"):
        c2, p2, l2 = open_page(browser, base, be)
        try:
            h2 = ev(p2, "async () => (await window.__fluid.seekRepeat()).hash")
            results.append(check(f"reload-{be}", h2 == rec["seekHash"], "S-F5 跨页重载：新开一页同 seed 重放 120 步，状态哈希与第一页相同",
                                 first=rec["seekHash"], second=h2, console=l2.snapshot()[:3]))
        except Exception as e:  # noqa: BLE001
            results.append(failed(f"reload-{be}", "page.evaluate", e))
        finally:
            c2.close()
    # 截图时额外量实际面片的顶部切口。debug 为原状态伪彩，接力只取 fire 的 innerAlpha。
    if shots is not None and want("showcase"):
        shots_list = [(v, "high", "mid") for v in ("fire", "noon", "gust", "debug", "nosmoke", "tuned")] \
            + [("debug", "low", "mid")] + [("fire", t, "mid") for t in ("med", "low")] + [("fire", "high", "close"), ("tuned", "high", "close"), ("tuned", "low", "mid")]
        for view, tier, cam in shots_list:
            tag = f"{view}-{tier}-{cam}"
            c2, p2, l2 = open_page(browser, base, be)
            try:
                info = ev(p2, "async (a) => await window.__fluid.showcase(a[0], a[1], a[2])", [view, tier, cam])
                png = p2.locator("canvas").screenshot(path=str(shots / f"fluid-{tag}-{be}.png"))
                if view in ("fire", "debug", "tuned") and tier in ("high", "low") and cam == "mid":
                    from PIL import Image
                    ev(p2, "() => window.__fluid.cleanFrame()")
                    clean = p2.locator("canvas").screenshot(path=str(shots / f"clean-{tag}-{be}.png"))
                    metrics = top_metrics(Image.open(io.BytesIO(png)), Image.open(io.BytesIO(clean)), info)
                    rec.setdefault("top", {})[tag] = metrics
                    results.append(check(f"top-{tag}-{be}", metrics["ok"] and metrics["cols"] >= 4,
                                         "同机位去流体基线，顶部 4 px 条带与 p90−p10", **{k: v for k, v in metrics.items() if k != "ok"}))
                rec.setdefault("showcase", {})[tag] = {"png": str(shots / f"fluid-{tag}-{be}.png"), "res": info["info"]["res"], "allocatedKB": info["info"]["allocatedKB"]}
            except Exception as e:  # noqa: BLE001
                results.append(failed(f"showcase-{tag}-{be}", "截图", e))
            finally:
                c2.close()
    return rec


def run_hook(browser, base: str, be: str, path: str, name: str, results: list) -> None:
    ctx, page, log = open_page(browser, base, be, {"hook": path, "export": name})
    try:
        req = ev(page, "window.__fluid.hookRequest")
        if not req or req.get("path") != path or req.get("name") != name:
            raise RuntimeError(f"URL 参数没生效：{req}")
        r = ev(page, "async (a) => await window.__fluid.hook(a[0], a[1], a[2])", [path, name, ISO_TOL])
        rows = [{"abs": round(x["max"], 6), "ulpMax": round(x["ulpMax"], 2), "exact": round(x["exact"], 4), "viol": x["viol"], "violMaxUlp": round(x["violMaxUlp"], 1), "violAt": x["violAt"]}
                for x in r["advectState"]]
        results.append(check(f"hook-advect-state-{be}", r["violations"] == 0,
                             f"状态平流 + 钩子隔离逐 pass（三个步号）：逐元素 |差| ≤ {ISO_TOL['abs']} 或 ≤ min({ISO_TOL['ulp']} ulp, max({PASS_TOL}, 1 ulp))，违例 0（CPU 量化 {r['quantize']}）",
                             violations=r["violations"], worstAbs=r["worst"], rows=rows))
        results.append(check(f"hook-worst-nan-{be}", r["nan600"] == 0, "600 步最坏输入 NaN", nan=r["nan600"]))
        results.append(check(f"hook-console-{be}", not log.snapshot(), "console", items=log.snapshot()[:5]))
    except Exception as e:  # noqa: BLE001
        results.append(failed(f"hook-{be}", "page.evaluate", e))
    finally:
        ctx.close()


def hook_path_ok(path: str) -> bool:
    """--hook 只收站点根绝对路径：以单个 / 开头，不带盘符（C:）、反斜杠、..，不以 // 开头（第 2 次返修：MSYS 路径改写会把 /code/... 变成 C:/Program Files/Git/code/...）。"""
    return (path.startswith("/") and not path.startswith("//") and "\\" not in path and ".." not in path.split("/")
            and not re.match(r"^/?[A-Za-z]:", path) and path.endswith((".js", ".mjs")))


def main() -> int:
    ap = argparse.ArgumentParser(description="fluid core browser parity checks (Playwright, headless)")
    ap.add_argument("--backend", choices=["both", "webgpu", "webgl"], default="both")
    ap.add_argument("--channel", default="chrome")
    ap.add_argument("--only", help="只跑这些检查（逗号分隔，不带后端后缀）")
    ap.add_argument("--hook", help="车道钩子模块路径（站点根绝对路径，如 /code/threejs/recipes/F02-water-stream.js）")
    ap.add_argument("--export", dest="export_name", help="钩子导出名（{ tsl, cpu }）")
    ap.add_argument("--shots", help="把显示截图（火 / 正午 / 阵风 / 调试视图）存到这个目录")
    ap.add_argument("--out", help="把完整 JSON 结果另写一份到这个文件")
    args = ap.parse_args()
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, ValueError):
        pass
    if bool(args.hook) != bool(args.export_name):
        print(json.dumps({"error": "--hook 与 --export 要一起给"}, ensure_ascii=False))
        return 1
    if args.hook and not hook_path_ok(args.hook):
        print(json.dumps({"error": f"--hook 路径不合格：{args.hook!r}。要站点根绝对路径（以 / 开头，如 /code/threejs/recipes/F02-water-stream.js），"
                                   "不带盘符、反斜杠或 //。在 Git Bash 里 MSYS 会把 /code/... 改写成 C:/Program Files/Git/code/...，先设 MSYS_NO_PATHCONV=1 再跑"},
                         ensure_ascii=False))
        return 1
    only = set(args.only.split(",")) if args.only else None
    shots = Path(args.shots) if args.shots else None
    if shots:
        shots.mkdir(parents=True, exist_ok=True)
    results: list[dict] = []
    out: dict = {"results": results, "records": {}}
    try:
        with browser_session(args.channel) as (browser, base, info):
            out["server"] = info
            for be in {"both": ["webgpu", "webgl"], "webgpu": ["webgpu"], "webgl": ["webgl"]}[args.backend]:
                if args.hook:
                    run_hook(browser, base, be, args.hook, args.export_name, results)
                else:
                    out["records"][be] = run_backend(browser, base, be, only, results, shots)
    except EnvError as e:
        print(json.dumps({"env_error": str(e)}, ensure_ascii=False, indent=1))
        return 2
    recs = out["records"]
    if "webgpu" in recs and "webgl" in recs and recs["webgpu"].get("divergence") and recs["webgl"].get("divergence"):
        a, b = recs["webgpu"]["divergence"], recs["webgl"]["divergence"]
        out["sf8"] = [{"t": x["t"], "massRel": abs(x["mass"] - y["mass"]) / max(abs(y["mass"]), 1e-9), "cxDiff": abs(x["cx"] - y["cx"]), "sameHash": x["hash"] == y["hash"]} for x, y in zip(a, b)]
    statuses = [r["status"] for r in results]
    out["summary"] = {s: statuses.count(s) for s in ("pass", "fail", "skip")}
    text = json.dumps(out, ensure_ascii=False, indent=1)
    if args.out:
        Path(args.out).write_text(text, encoding="utf-8", newline="\n")
    print(text)
    return 1 if "fail" in statuses or not results else 0


if __name__ == "__main__":
    sys.exit(main())
