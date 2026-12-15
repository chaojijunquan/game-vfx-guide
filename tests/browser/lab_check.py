#!/usr/bin/env python3
"""
lab_check.py —— 特效实验室（demo/vfx-lab.html）浏览器验收，Playwright 无头、后台运行，可重跑。

自己起只读静态服务器（127.0.0.1 随机端口），跑完自己关；不碰用户的浏览器窗口。
六项检查（对应 P2 任务书 D 节）：
  1 load      两种后端都能播 D1：__lab 就绪、后端名对、console 无 error / warning、无 pageerror；各截一张图
  2 tiers     high / med / low 各跑两个循环（按模拟时间 7.4 s），读 meter 峰值：
              高亮 <= 10%（> 8% 记 warn）、闪光 <= 3 次/秒、全屏警报 0；同时记 draw call、粒子峰值、平均帧
              2-distortion-<档>：high / med 管线开扰动通道、t=1.2 时扭曲波网格在这一帧会画的单元里；low 两样都没有
  3 determinism  同一 URL（?fx=D1&t=1.2&seed=7&paused=1&hud=0）加载两次，读回哈希相同、逐像素差 0；WebGPU 下对照金标哈希，
              另对照飞行段金标（?fx=D1&t=0.9&seed=1&paused=1&hud=0&tier=high，3-determinism-golden-flight）
  4 parity    同参数 WebGPU 与 WebGL2 读回：平均绝对差 <= 6/255、高亮差 <= 1 个百分点（另测命中帧 t=1.25）
  5 reduced   命中帧 t=1.25：?reduced=flash 的平均亮度和峰值块相对亮度都低于默认
  6 hitfeel   ?hitfeel=off：hit 事件照发、相机偏移 0、顿帧 0 帧；默认开启时两者都 > 0
  1b warmup   预热后首播：__lab 就绪后 2 s 内最长帧 <= 50 ms（60 Hz 掉一帧 33 ms 可以接受，超过 50 ms 是看得出的卡顿；
              预热不等 GPU 编译时实测 340–700 ms）。每次用全新用户目录的独立浏览器测（不吃前面页面的着色器缓存）
  9 caps      能力验证示范 ?demo=caps（P2C-ENG-1，tests/browser/_caps.py）：E1 自定义着色……每格一组断言，两种后端，console 0
  10 overdraw overdraw 诊断模式（code/threejs/overdraw.js，ENG-2a），两种后端：初始化自测（已知 2 / 1 / 40 层）通过；命中帧两种计数都有读数
              （p95 > 0，不是 0 也不是 N/A）、逐单元相加 = 整组一起画；开关诊断模式前后画面逐像素一致、全部特效材质的混合状态一致；
              HUD 两行有数，标成不可用后显示 N/A（不显示 0）；两种后端 rasterized 的 p95 / 最大值相同
  11 d2       D2「三连刀光」：两种后端加载；三档红线（高亮、闪光、全屏警报）；hit 事件 role = first / link / final、色差脉冲峰值、
              刀光带列数与相邻段夹角、low 档只画刀身一条带也不发色差、减动模式不发色差、hitfeel=off 时顿帧 0 步；
              同一页 seek 两遍与重新加载的读回哈希一致，WebGPU 下对照全段金标（5 个时刻）；两种后端对照
  12 d3      D3「溶解消失」：两种后端加载（页面默认机位 mid、报告为默认）；三档红线（高亮 <= 3%、闪光、全屏警报）；
              溶解节奏（0.35 s 出场、1.6 s 后角色藏起、整段在 N9 的 1.6–3.6 s 里）、阈值走到终点、藏起后不再发射、三个粒子系统、
              low 档不出魂烟也没有 bloom、层清单、暗角 0.4；确定性与全段金标（5 个时刻）；两种后端对照
  13 d4      D4「护盾受击」：两种后端加载；三档 × 普通 / 精防的红线（高亮 <= 8%、闪光、全屏警报；中景、近景、连挡近景、正午近景、正午连挡近景各量一遍）；
              各种格挡节奏 × 背景的近景闪光 <= 3（?vgap= 0.15–0.4 s 每 0.05 s 一档加 0.27 s，暗场与正午，种子 1 / 2 / 3；正午连挡另要高亮 <= 8%）；6 次格挡用 6 个不同的槽、
              hit 事件顿帧建议值 65 / 85 ms（?vgap= 0.22 / 0.24 / 0.25 s 另查顿帧压进间隔：放行的每一击都有，ART-D4-P2）、每次格挡 1.0–1.1 s 回收（N11）、火花 70 / 105（× 档位乘子）、精防层按档开关（热浪只 high，
              拖尾丝、碎屑 med 及以上，暗火花三档）、顿帧期间没有冻着的火花、碎 70 片、命中点在椭球面上、同时在场 <= 4、层清单；N / P 键；
              正午中景的受击波纹读得出（d4_ripple_probe.py 的量法，参照受击前的干净帧：正午不低于暗场、拖尾短；暗场不变弱、不变脏；
              正午精防不低于暗场精防的 0.9 倍；ART-D4-FIX6 起格挡的闪光面片、热浪藏起来量，带闪光的读数只记不判，只有正午精防带闪光另有不回退的下限）；
              确定性与全段金标（普通 5 个时刻 + 精防 2 个时刻）；两种后端对照；--d4-budget-out 时 overdraw 中景、近景各量一遍
  14 d5      D5「落地冲击波」：两种后端加载；三档红线（闪光 0、全屏警报 0、高亮 <= 10%）；一次 hit（role slam、顿帧 70 ms）、落地前 0.24 s 出场、
              落地后 3.36 s 回收（N3 / N13）、环 0.42 s（N1）、发射器数（high / med 3、low 1）、low 不出扬尘与尘冠、碎石块数、
              P04 冲击波峰值 <= 0.06 且三档都写进输出 shader、减动 × 0.35、地裂 4–7 条、落点偏移 <= 0.35 m、层清单；
              P04 实测（d5_wave_probe.py 坐标码量法：不折叠、推开 1.5 px–0.06 屏高、波峰离环前沿 <= 0.15 m）；确定性与全段金标（5 个时刻）；
              两种后端对照；--d5-budget-out 时 overdraw 中景、近景各量一遍
  15 d6      D6「预警法阵 → 陨石」：两种后端加载；三档红线（高亮 <= 8%、闪光、全屏警报；中景、近景各量）；闪光矩阵（ART-D6-FIX：种子 3 / 4 / 7 ×
              连放间隔 0.3 / 0.4 / 0.5 s × 近景 / 正午近景 / 中景 × 三档，另加 WebGL2 high，每组 8 s，记实际用到的种子）的闪光与高亮；预警读得出（外圈揭示过半那一步对照施放前的干净帧数预警红像素）到命中 >= 1.4 s（N12 0.8–1.8 s）、
              sight → hit 1.45 s、命中后 2.0–3.4 s（N3）、总长 3.6–6.5 s（N7）、贴地环停在预警圈上、compute 击飞只在 high + WebGPU、
              冲击壳 / 尘团 / 余烬按档开关、发射器数、碎石块数、地裂 6–8 条、层清单、console 无 error / warning（共享计时的已知警告除外）；
              连放时闪光闸 + Director 限流（ART-D6-FIX2：任意 1.1 s 窗最多两段闪光，放行的两发隔 > 2.0 s，1 秒窗里最多 1 发放行；被限流的不点灯、不放余烬）；
              命中那一帧不比前一帧暗（ART-D6-FIX2：三档 × 中景 / 近景 + 正午近景，平均 RGB >= 0.97 倍、高亮 >= 0.8 倍）；
              确定性与全段金标（5 个时刻）；两种后端对照；--d6-budget-out 时 overdraw 中景、近景各量一遍
  7 engine    tests/browser/engine_check.py 的全部检查（三种接法 × 两种后端、三项泄漏浸泡、池不够时首轮 = 重放、
              句柄代号、预热后最长帧、档位发射比、顿帧冻结、减动 shake、尺度、跟随、每帧深度拷贝数……），--skip-engine 跳过
比对一律用页面里的读回数据（__lab.capture / __lab.compare），不靠截图。

用法：
  python tests/browser/lab_check.py                       # 两种后端，结果 JSON 打到 stdout
  python tests/browser/lab_check.py --backend webgl       # 只测 WebGL2（?forceWebGL=1）
  python tests/browser/lab_check.py --shots <目录>        # 截图目录（默认系统临时目录，不进仓）
  python tests/browser/lab_check.py --strict              # 有 skip 也算失败
  python tests/browser/lab_check.py --only-sheet          # 只导出 D1 接触表（美术迭代用）
  python tests/browser/lab_check.py --budget-out <文件>   # 另把 high 档实测预算 JSON 写出来（附 med / low 档读数、overdraw 层数实测）
  python tests/browser/lab_check.py --only-d2 --d2-budget-out <文件>   # 只跑 D2 那一项并导出 D2 预算 JSON（demo/engine/demos/d2.budget.json）
  python tests/browser/lab_check.py --only-d3 --d3-budget-out <文件>   # 只跑 D3 那一项并导出 D3 预算 JSON（demo/engine/demos/d3.budget.json）
  python tests/browser/lab_check.py --only-d4 --d4-budget-out <文件>   # 只跑 D4 那一项并导出 D4 预算 JSON（demo/engine/demos/d4.budget.json）
  python tests/browser/lab_check.py --only-d5 --d5-budget-out <文件>   # 只跑 D5 那一项并导出 D5 预算 JSON（demo/engine/demos/d5.budget.json）
  python tests/browser/lab_check.py --only-d6 --d6-budget-out <文件>   # 只跑 D6 那一项并导出 D6 预算 JSON（demo/engine/demos/d6.budget.json）
  python tests/browser/lab_check.py --budget-out <文件> --budget-tier-dir <目录>  # 另把三档各一份预算 JSON 写进目录（d1.budget.<档>.json）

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
from _harness import ConsoleLog, EnvError, browser_session, check, failed, fresh_profile  # noqa: E402
import _caps  # noqa: E402
import engine_check  # noqa: E402
import lab_sections  # noqa: E402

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

# D1 预算导出用（--budget-out）：overdraw 用 GPU 诊断模式实测（code/threejs/overdraw.js，设计书 §3.4 / §5.1）。
# 按固定步从 0 走到全部特效回收（上限 900 步），每一步把特效单独画进 1/4 分辨率离屏目标数层数，按特效组（D1-fireball / D1-impact）各量一份；
# 预算口径 = 层数读数 layers（rasterized；第 N 高像素的层数，N 按 320×180 下 64 等比缩放，ENG-2b-FIX2），overdraw_layers 取整段里最大的那一帧的 layers。
# 之后在每组的峰值帧逐单元拆开（breakdown）。
JS_OVERDRAW_GPU = """async (o) => {
  const od = __lab.overdraw, d = __lab.director;
  if (!(await od.init())) return { available: false, backend: __lab.backend, error: od.error };
  __lab.seek(0);
  const frames = []; let started = false;
  const slim = (st) => ({ layers: st.layers, layersFrom: st.layersFrom, nth: st.nth, nthLayers: st.nthLayers, layersMulti: st.layersMulti,
    layersMultiFrom: st.layersMultiFrom, p95: st.p95, p95Multi: st.p95Multi, multiCovered: st.multiCovered,
    max: st.max, fragmentsPerCovered: +st.fragmentsPerCovered.toFixed(4), coveredPct: +st.coveredPct.toFixed(4),
    covered: st.covered, fragments: st.fragments, saturated: st.saturated, hotPct: Object.fromEntries(Object.entries(st.hotPct).map(([k, v]) => [k, +v.toFixed(4)])) });
  const pair = (g) => ({ rasterized: slim(g.rasterized), surviving: slim(g.surviving) });
  let w = 0, h = 0, shared = new Set(), unsupported = new Set(), discard = 0;
  for (let s = 0; s <= o.maxStep; s += o.every) {
    if (s > d.steps) await __vfx.step(s - d.steps);
    if (d.kernel.activeCount > 0) started = true;
    const m = await od.measure({ groups: true });
    if (!m) return { available: false, backend: __lab.backend, error: od.error || 'measure 返回空' };
    w = m.w; h = m.h; m.sharedBatches.forEach((x) => shared.add(x)); m.unsupported.forEach((x) => unsupported.add(x)); discard = Math.max(discard, m.discard);
    const groups = {}; for (const [k, g] of Object.entries(m.groups)) groups[k] = pair(g);
    frames.push({ step: m.step, t: m.t, total: pair(m.total), groups });
    if (started && d.kernel.activeCount === 0) break;
  }
  return { available: true, backend: __lab.backend, tier: d.tier, scale: 0.5, size: [w, h], everySteps: o.every, untilStep: d.steps, frames,
    sharedBatches: [...shared], unsupported: [...unsupported], discard };
}"""

JS_OVERDRAW_BREAKDOWN = """async (steps) => {
  const out = {};
  for (const [name, step] of Object.entries(steps)) {
    __lab.seek(step / 60);
    __lab.director.beforeRender(); // seek 只推模拟；扰动网格等的可见性在 beforeRender 里定，拆分前先同步（和正常出图那一帧一样）
    const b = await __lab.overdraw.breakdown();
    const g = b && b.groups[name];
    out[name] = g ? { step: b.step, t: b.t, layers: g.layers, p95: g.p95, p95Multi: g.p95Multi, max: g.max, fragmentsPerCovered: g.fragmentsPerCovered, coveredPct: g.coveredPct,
      hotPixels: g.hotPixels, sumCheckMaxAbsDiff: g.sumCheck.maxAbsDiff, units: g.units } : null;
  }
  return out;
}"""

# 第 10 条（ENG-2b）的直接断言：管线开关 + 扭曲波网格在这一帧真会画的单元里（Director.renderUnits，beforeRender 定可见性）
JS_DISTORTION_ON = """() => { __lab.director.beforeRender(); const opt = __lab.pipeOptions();
  const waves = __lab.director.renderUnits().filter((u) => /wave/i.test(u.name));
  return { distortion: opt.distortion === true, wave: waves.length > 0, waveUnits: waves.length, units: waves.map((u) => u.name), t: __lab.director.time }; }"""

OVERDRAW_METRIC = ("层数读数 = 第 N 高像素的层数（rasterized 计数；N = 参考分辨率 320×180 下 64，按离屏目标像素数等比缩放、至少 16；覆盖像素少于 N 时"
                   "取覆盖区逐像素 p95；source-notes/skill-content-plan.md §5.1。口径修订：ENG-2b-FIX 把只取覆盖区 p95 改成 max(覆盖区 p95, 层数 >= 2 的 p95)，"
                   "两者都会被大而薄的面片稀释，ENG-2b-FIX2 改成第 N 高，加层只增不减），取整段特效里最大的那一帧；"
                   "量法 §3.4：特效材质输出换成常量 1/255、One + One 加法混合，只画特效，渲到 1/4 分辨率（宽高各 1/2）离屏目标读回 R 通道")
OVERDRAW_FILLED = ("overdraw_layers = " + OVERDRAW_METRIC + "。GPU 诊断模式实测（code/threejs/overdraw.js，lab_check.py --budget-out 逐步量），"
                   "明细（最大值、fragments/covered、取值帧、surviving 计数、逐单元拆分）在 _meta.overdraw。原来的 CPU 包围盒上界估计已去掉（不是预算口径）")
# 手机档对照：vfx_budget_check.py 的 mobile / high 上限（单特效 draw call、发射器、overdraw 层数）。
MOBILE_LIMITS = {"draw_calls": 15, "emitters": 4, "overdraw_layers": 3}


def _pc_overdraw_limits() -> dict[str, int]:
    """PC 三档的 overdraw 上限，照 skills/game-vfx-budget/scripts/vfx_budget_check.py 的 DEFAULT_LIMITS（overdraw_hot_area 按它算）。"""
    import importlib.util
    path = Path(__file__).resolve().parents[2] / "skills" / "game-vfx-budget" / "scripts" / "vfx_budget_check.py"
    spec = importlib.util.spec_from_file_location("_vfx_budget_check", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return {t: int(v["max_overdraw_layers"]) for t, v in mod.DEFAULT_LIMITS["pc"].items()}


PC_OVERDRAW_LIMITS = _pc_overdraw_limits()


def overdraw_peaks(frames: list[dict]) -> dict:
    """逐帧 overdraw 读数 → 每组（及 scene = 全部特效）rasterized 层数读数 layers 最大的那一帧（旧读数没有 layers 时按 p95）。

    layers 相同时取单像素最大值更大的那一帧，再相同取最早的。peakMax 是整段里单像素最大值的最大值（不一定在峰值那一帧）；
    hotPct 每个阈值各取整段最大（层数超过 3 / 4 / 5 层的像素占屏比，参考读数）。
    saturated：整段里任何一帧读数封顶（有像素 >= 255 层，rasterized 或 surviving）—— 8 位通道数不上去，那几帧的 p95 可能偏低，峰值帧也可能挑错。
    """
    out: dict = {}
    for f in frames:
        items = list((f.get("groups") or {}).items()) + [("scene", f["total"])]
        for name, g in items:
            r, sv = g["rasterized"], g["surviving"]
            lay, slay = r.get("layers", r["p95"]), sv.get("layers", sv["p95"])
            cur = out.get(name)
            peak_max = max(cur["peakMax"], r["max"]) if cur else r["max"]
            sat = bool(cur and cur["saturated"]) or bool(r.get("saturated")) or bool(sv.get("saturated"))
            hot = dict(cur["hotPct"]) if cur else {}
            for k, v in (r.get("hotPct") or {}).items():
                hot[str(k)] = max(hot.get(str(k), 0), v)
            if cur is None or (lay, r["max"]) > (cur["layers"], cur["max"]):
                out[name] = {"layers": lay, "layersFrom": r.get("layersFrom"), "nth": r.get("nth"), "layersMulti": r.get("layersMulti"),
                             "p95": r["p95"], "p95Multi": r.get("p95Multi"), "max": r["max"],
                             "fragmentsPerCovered": r["fragmentsPerCovered"], "coveredPct": r["coveredPct"],
                             "step": f["step"], "t": f["t"], "survivingLayers": slay, "survivingP95": sv["p95"], "survivingMax": sv["max"],
                             "survivingFragmentsPerCovered": sv["fragmentsPerCovered"]}
            out[name]["peakMax"] = peak_max
            out[name]["saturated"] = sat
            out[name]["hotPct"] = hot
    return out


def _hot_area(pk: dict, tier: str):
    """overdraw_hot_area：层数超过本档 PC 上限的像素占屏比（%，整段最大），参考读数，不进判定。没量到返回 None。"""
    v = (pk.get("hotPct") or {}).get(str(PC_OVERDRAW_LIMITS.get(tier, 5)))
    return round(v, 4) if isinstance(v, (int, float)) else None


def _od_row(pk: dict, tier: str) -> dict:
    return {"layers": pk["layers"], "layers_from": pk.get("layersFrom"), "nth_n": pk.get("nth"), "layers_multi": pk.get("layersMulti"),
            "covered_p95": pk["p95"], "p95_multi": pk.get("p95Multi"), "max": pk["max"],
            "fragments_per_covered": round(pk["fragmentsPerCovered"], 3), "covered_pct": round(pk["coveredPct"], 3),
            "step": pk["step"], "t_s": round(pk["t"], 4), "surviving_layers": pk["survivingLayers"], "surviving_p95": pk["survivingP95"],
            "surviving_max": pk["survivingMax"], "peak_max": pk["peakMax"], "saturated": pk["saturated"],
            "hot_area_limit": PC_OVERDRAW_LIMITS.get(tier, 5), "hot_area_pct": _hot_area(pk, tier)}


D1_MOBILE_NOTE = "手机用 low 档（没有 bloom 与扭曲、贴图取小图、爆炸用纯单帧不加载烘焙图集、不画尘团、粒子约三成）。"
D2_MOBILE_NOTE = "手机用 low 档（只画刀身一层：不画柔光层和 gold 层、不发色差脉冲、没有 bloom、刀身贴图取小图、细分段数减半、火花约三成）。"


def d1_budget(budgets: dict, overdraw: dict, exported_by: str, tier: str = "high", mobile_note: str = D1_MOBILE_NOTE) -> dict:
    """tier 档的预算 JSON + 三档读数（D1、D2 共用）。budgets：{档: __lab.budgetJson()}；overdraw：{档: JS_OVERDRAW_GPU 的结果（可带 breakdown）}。"""
    out = json.loads(json.dumps(budgets[tier]))
    meta = out["_meta"]
    meta.pop("overdraw_bbox_upper_bound_not_budget_metric", None)
    peaks = {t: overdraw_peaks(o["frames"]) for t, o in overdraw.items() if o and o.get("available") and o.get("frames")}
    pk = peaks.get(tier)
    for fx in out["effects"]:
        fx.pop("overdraw_layers", None)
        fx.pop("overdraw_hot_area", None)
        if pk and fx["id"] in pk:
            fx["overdraw_layers"] = pk[fx["id"]]["layers"]
            fx["overdraw_hot_area"] = _hot_area(pk[fx["id"]], tier)
    out["scene"].pop("overdraw_layers", None)
    od = overdraw.get(tier) or {}
    if pk:
        meta["overdraw_layers"] = OVERDRAW_FILLED
        meta["overdraw"] = {
            "metric": OVERDRAW_METRIC,
            "backend": od.get("backend"),
            "scale": od.get("scale"),
            "size": od.get("size"),
            "every_steps": od.get("everySteps"),
            "until_step": od.get("untilStep"),
            "tiers": {t: {name: _od_row(v, t) for name, v in p.items()} for t, p in peaks.items()},
            "shared_batches": od.get("sharedBatches", []),
            "unsupported": od.get("unsupported", []),
            "discard_materials": od.get("discard", 0),
            "breakdown": od.get("breakdown"),
            # 读数封顶的组（本档）：有像素 >= 255 层，8 位通道数不上去 —— 这些组的 p95 / 最大值是下限，不是实数
            "saturated": sorted(name for name, v in pk.items() if v["saturated"]),
            "note": ("surviving = 输出看得见的片元（按材质原来的混合方式比：普通混合看 a、加法 SrcAlpha + One 看 max(rgb) × a、纯加法看 max(rgb)、"
                     "预乘看 max(a, rgb)，> 0.02 算看得见；meters.js survivingRule），只作参考，不对上限；saturated 列出读数封顶 255 层的组；离屏目标没有深度缓冲，"
                     "特效之间、特效与场景之间都不做深度剔除。layers 是层数读数（预算口径，第 N 高，nth_n = N；layers_from = nth / covered），"
                     "参考读数：layers_multi = max(覆盖区 p95, 层数 >= 2 的 p95)（上一版口径），covered_p95 = 覆盖区 p95，p95_multi = 层数 >= 2 的像素的 p95；"
                     "hot_area_pct = 层数超过本档 PC 上限（hot_area_limit）的像素占屏比，参考读数、不进判定；扭曲波等扰动网格照常计入。"
                     "breakdown 是峰值帧逐单元拆开：hotMean = 这个单元在本组层数 >= layers 的像素上平均贡献几层，"
                     "layersWithout / p95Without = 去掉它之后本组的层数读数 / 覆盖区 p95；sumCheckMaxAbsDiff = 逐单元层数图相加与整组一起画的最大差（应为 0）"),
        }
    else:
        why = od.get("error") or "没有量"
        meta["overdraw_layers"] = (f"未测：GPU 诊断模式读不到（{why}）。字段留空，预算脚本记 P2 FIELD_MISSING；不填 0，"
                                   "也不拿 CPU 包围盒估计代替（不是预算口径）")
        meta.pop("overdraw", None)
    tiers = {}
    for t, b in budgets.items():
        row = {fx["id"]: {k: fx.get(k) for k in ("particles", "emitters", "draw_calls", "draw_calls_max", "texture_kb", "duration_ms", "bright_coverage_pct")}
               for fx in b["effects"]}
        for fid, v in row.items():
            if peaks.get(t) and fid in peaks[t]:
                v["overdraw_layers"] = peaks[t][fid]["layers"]
                v["overdraw_hot_area"] = _hot_area(peaks[t][fid], t)
        row["scene"] = {k: b["scene"].get(k) for k in ("global_particles", "frame_draw_calls", "bright_coverage_pct", "peak_concurrent_effects")}
        row["peak_flashes_per_s"] = b["_meta"].get("peak_flashes_per_s")
        tiers[t] = row
    meta["tiers"] = tiers
    low = tiers.get("low")
    if low:
        over = {fid: {k: v[k] for k in MOBILE_LIMITS if isinstance(v.get(k), (int, float)) and v[k] > MOBILE_LIMITS[k]}
                for fid, v in low.items() if isinstance(v, dict) and "draw_calls" in v}
        meta["mobile_tier"] = {
            "tier": "low",
            "note": (mobile_note + "本文件的顶层数字是 " + tier + " 档；low 档读数在 tiers.low，"
                     "按 vfx_budget_check.py 的 mobile / high 上限对照 draw call、发射器与 overdraw 层数"),
            "limits": MOBILE_LIMITS,
            "over_limit": {k: v for k, v in over.items() if v},
        }
    meta["exported_by"] = exported_by
    return out


# 10 overdraw：命中帧（t = 1.25）暂停 → 截取 A → 打开诊断模式（实时采样 + 手动量一次 + 逐单元拆分）→ 关掉 → 截取 B，
# A / B 逐像素比对；混合状态快照前后比对；开着时读 HUD 两行；最后标成不可用，HUD 应显示 N/A。
OVERDRAW_QS = "fx=D1&t=1.25&seed=1&paused=1&meter=on&tier=high"
JS_OVERDRAW_CHECK = """async () => {
  const od = __lab.overdraw;
  const hudRows = () => [...document.querySelectorAll('.hud-value')].filter((v) => /^od/.test(v.dataset.key)).map((v) => ({ key: v.dataset.key, text: v.textContent, cls: v.className }));
  const idle = hudRows();
  const snap0 = JSON.stringify(od.blendSnapshot());
  const a = await __lab.capture('odA');
  const live = await od.setLive(true);
  await new Promise((r) => setTimeout(r, 700));
  const m = await od.measure({ groups: true });
  const bd = await od.breakdown();
  const hudLive = hudRows();
  const samples = od.peaks().samples;
  await od.setLive(false);
  await new Promise((r) => setTimeout(r, 200));
  const snap1 = JSON.stringify(od.blendSnapshot());
  const b = await __lab.capture('odB');
  const c = __lab.compare('odA', 'odB');
  od.markUnavailable('模拟：后端不支持读回');
  await new Promise((r) => setTimeout(r, 300));
  const hudNA = hudRows();
  const slim = (st) => st && { p95: st.p95, max: st.max, fragments: st.fragments, covered: st.covered, coveredPct: +st.coveredPct.toFixed(3), fragmentsPerCovered: +st.fragmentsPerCovered.toFixed(3) };
  return { live, selfTest: od.selfTest(), samples, snapEqual: snap0 === snap1, compare: c, step: m && m.step,
    total: m && { rasterized: slim(m.total.rasterized), surviving: slim(m.total.surviving) },
    groups: m && Object.fromEntries(Object.entries(m.groups).map(([k, g]) => [k, { rasterized: slim(g.rasterized), surviving: slim(g.surviving) }])),
    unsupported: m && m.unsupported, sumCheck: bd && Object.fromEntries(Object.entries(bd.groups).map(([k, g]) => [k, g.sumCheck.maxAbsDiff])),
    hudIdle: idle, hudLive, hudNA };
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


def shake_boxes(m: dict, w: int, h: int) -> tuple[tuple[int, int, int, int], tuple[int, int, int, int]]:
    """钉相机反证用的裁框：(本体框 x, y, w, h, 外扩后的裁框)。

    用接触表实际用的特效本体框（body_bbox，_metrics.body_crop），不用「任何差异」框（bbox，被照亮的地面会让它满屏）。
    没有本体时两者都是整帧。
    """
    from _metrics import body_crop
    b = m.get("body_bbox")
    raw = (b[0], b[1], b[2] - b[0] + 1, b[3] - b[1] + 1) if b else (0, 0, w, h)
    return raw, body_crop([m], w, h)


# D1 基准读回（?fx=D1&t=1.2&seed=7&paused=1&hud=0，WebGPU）。P2C-ENG-1 E4 把 bloom 默认改成 0.35 / 0.25 / 0.8 + 预夹 9 后重录：
# 原 6af8da4d / 1.6547% → 5a80fe7d / 1.6249%（2026-12-09，本机 Chrome 无头）。
# ART-D1 美术返工后重录：D1 的画面整个换了（爆心改成七色标火球团、拖尾改成火舌 + 光团尾、焦痕改成三层裂纹贴花），
# 5a80fe7d / 1.6249% → 3b6c078f / 1.3753%（2026-12-09，本机 Chrome 无头）。引擎与管线没动。
# ART-D1 第 7 版（放射火花线、火焰本体、尘环受光、暖色星芒）：3b6c078f / 1.3753% → 6de2963b / 1.3645%（同日，同环境）。
# ART-D1 第 8 版（第 7 版审查后：地面环打断并收亮度、尘环提前、拖尾改烟丝、迎风缘撕开、白芯泪滴形、预兆环加宽起伏、烟团各不相同、
# 网格合并）：6de2963b / 1.3645% → 4a85998a / 1.1746%（同日，同环境）。阈值没动。
# ENG-2b 第 10 条：实验室 D1 管线 high / med 档打开扰动通道（lab.js pipelineOptions），冲击的扭曲波（C01 wave，命中后 0–0.4 s）第一次画出来：
# 4a85998a / 1.1746% → 5e5b5b21 / 1.1719%（同日，同环境）。只有 high / med 档命中后 0.4 s 内的帧变了（目标和地面网格被扭曲波偏移采样）；
# low 档、命中之前的帧逐像素不变（D1 两种后端 × 两档 × 3 个 seed 共 28 帧对照）。其余 ENG-2b 改动前后 D1 逐像素不变。
# ART-TEX 阶段 2：D1 改用贴图配方（C02b / C01b：烘焙序列帧 + 单帧精灵 + 运行时细节平铺图，贴图在 demo/assets/vfx-tex/），画面整个换了：
# 5e5b5b21 / 1.1719% → 5fc734d3 / 1.7768%（2026-12-09，本机 Chrome 无头）。引擎核心与管线没动；全程序化的旧画法还在 game.html 里用。
GOLDEN_HASH = "5fc734d3"
GOLDEN_BRIGHT = 1.7768
# 飞行段金标（ENG-2b-FIX2，审查 P2）：上面那一帧在命中之后，弹体已停发烟丝，按距离补发粒子这类回归在那一帧看不出来。
# t = 0.9 high 档 seed 1：火球在飞、每步都在补发烟丝（ENG-2b-FIX 改出生帧后这一帧多了一条暗红烟丝：d81e804f → 5330d5f0）。
GOLDEN_FLIGHT_QS = "fx=D1&t=0.9&seed=1&paused=1&hud=0&tier=high"
# ART-TEX 阶段 2（同上）：5330d5f0 / 0.5317% → ce1703f7 / 0.3472%。这一帧火球在飞：火舌序列帧、火团头、按路程累积补发的烟丝都在画。
GOLDEN_FLIGHT_HASH = "ce1703f7"
GOLDEN_FLIGHT_BRIGHT = 0.3472


# ---------------------------------------------------------------------------
# D2「三连刀光」（ART-D2）：T1 三层刀光带 + M11 Smash + P02 色差脉冲
# ---------------------------------------------------------------------------
D2_QS = "fx=D2&seed=7&paused=1&hud=0"
D2_CYCLE_SIM_S = 6.2  # 两轮三连（每轮 3 s）
# 全段金标（WebGPU，?fx=D2&seed=7&paused=1&hud=0，__lab.seek 到各时刻读回）：first 命中后 / link 挥砍中 / final 命中帧之后（Smash 白环、色差脉冲）/
# 碎片飞出 / 尾巴消散。和 D1 的两条金标一样，画面有意改动时重录并在这里写明原因。
D2_GOLDEN_TIMES = (0.2, 0.5, 0.9, 1.05, 1.3)
D2_GOLDEN: dict[str, tuple[str, float]] = {
    # 2026-12-09 ART-D2-FIX 重录（Chrome 稳定版 headless，WebGPU）。画面有意改动：刀头收尖（贴图里的弧形前缘）、月牙两头收得更长更尖、
    # 拖尾寿命 0.36 → 0.24 s（终结击 0.432 → 0.252 s）、Smash 的 6 片尖叶换成不等边的冰蓝碎片。
    # 首次录制（ART-D2，dec5399）的值：84630597 / fd09d722 / d9428758 / 60bf1a8f / 927610a2
    "0.2": ("f537a091", 0.803),
    "0.5": ("10c28ae7", 1.0552),
    "0.9": ("7a6e7cb7", 2.2163),
    "1.05": ("ca66c046", 1.3129),
    "1.3": ("3dcd7630", 0.0244),
}
D2_PARITY_TIMES = (0.5, 0.9)

JS_D2_SEEK_CAPTURE = """async (ts) => {
  const out = [];
  for (const t of ts) {
    __lab.seek(t);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const c = await __lab.capture('d2-' + t);
    out.push({ t, hash: c.hash, brightPct: c.brightPct, backend: c.backend, tier: c.tier, time: c.time });
  }
  return out;
}"""

# 结构与事件：从 0 逐步走完一套三连，记 hit 事件、色差强度峰值、刀光带的列数与相邻段夹角、顿帧步数、层清单
JS_D2_RUN = """async (o) => {
  const d = __lab.director, hits = [];
  d.on('hit', (e) => hits.push({ t: +e.t.toFixed(4), role: e.role, index: e.index, power: e.power, hitStop: e.hitStop, shake: +e.shake.toFixed(3), source: e.source }));
  __lab.seek(0);
  let chroma = 0, turn = 0, cols = 0, goldCols = 0, dc = 0, stops = 0, hasGold = false;
  for (let s = 0; s < o.steps; s++) {
    await __vfx.step(1);
    chroma = Math.max(chroma, d.chromaValue());
    if (__lab.hitfeel().hitStopActive) stops++;
    dc = Math.max(dc, d.footprintLive().drawCalls);
    for (const inst of d._all) {
      if (inst.def.id !== 'slash') continue;
      hasGold = hasGold || !!inst.gold;
      if (!inst.slot || !inst.slot.active) continue;
      if (inst.body.columns >= 3) { turn = Math.max(turn, inst.body.turn(1).max); cols = Math.max(cols, inst.body.columns); }
      if (inst.gold) goldCols = Math.max(goldCols, inst.gold.columns);
    }
  }
  const m = d.layerManifest('slash');
  const mod = await import('/code/threejs/recipes/T1-blade-slash.js');
  const P = mod.slashProfile;
  return { hits, chroma: +chroma.toFixed(3), turn: +turn.toFixed(2), cols, goldCols, hasGold, drawCalls: dc, stopSteps: stops,
    strips: (d.strips('slash') || []).map((x) => x.name), lint: m ? m.lint.map((x) => x.code) : null,
    layerRoles: m ? [...new Set(m.layers.map((l) => l.role))] : [], tier: d.tier, backend: __lab.backend, pipeCa: __lab.pipeOptions().ca === true,
    profile: [P(0), P(0.1), P(0.4), P(0.9), P(1)].map((v) => +v.toFixed(3)), flashTimes: null, active: d.kernel.activeCount };
}"""


# 色差脉冲播到一半切开关（ART-D2-FIX 第 4 条）：走到终结击命中后两步（脉冲在场），先确认读数 > 0；
# 再按 o.cut 切一下 —— 'motion' 打开减动、'low' 切到 low 档 —— 当场读 chromaValue() 必须是 0；切回来以后也不接着播剩下的半截。
JS_D2_CHROMA_CUT = """async (o) => {
  const d = __lab.director;
  __lab.seek(0);
  let before = 0, at = -1;
  for (let s = 1; s <= 90; s++) {
    await __vfx.step(1);
    const v = d.chromaValue();
    if (v > 0.2) { before = v; at = s; break; }
  }
  if (at < 0) return { before: 0, at };
  await __vfx.step(1);
  const mid = d.chromaValue();
  if (o.cut === 'motion') d.setSafety({ reducedMotion: true }); else d.setTier('low');
  const cut = d.chromaValue();
  await __vfx.step(1);
  const next = d.chromaValue();
  if (o.cut === 'motion') d.setSafety({ reducedMotion: false }); else d.setTier('high');
  const back = d.chromaValue();
  await __vfx.step(1);
  return { at, before: +before.toFixed(3), mid: +mid.toFixed(3), cut, next, back, after: d.chromaValue(), cancelled: d.chromaPulse.stats.cancelled, console: null };
}"""


# 单次刀光弧的屏占比：逐步走完一套三连，每一步对每个在场的 slash 实例单独量一次 —— 把别的实例（另外两刀、Smash）整组藏起来，
# 读 overdraw 诊断 surviving 计数的覆盖率（输出看得见的像素占离屏目标的比例），量完恢复。火花在共用的粒子批里藏不掉，算在里面（几个像素）。
JS_D2_ARC = """async (o) => {
  const od = __lab.overdraw, d = __lab.director;
  if (!(await od.init())) return { available: false, backend: __lab.backend, error: od.error };
  __lab.seek(0);
  const best = {}; let started = false, all = 0, allStep = 0;
  for (let s = 1; s <= o.maxStep; s++) {
    await __vfx.step(1);
    const live = d._all.filter((i) => i.slot && i.slot.active);
    const slashes = live.filter((i) => i.def.id === 'slash');
    if (!live.length) { if (started) break; continue; }
    started = true;
    const whole = await od.measure({ groups: false });
    if (whole.total.surviving.coveredPct > all) { all = whole.total.surviving.coveredPct; allStep = whole.step; }
    for (const me of slashes) {
      const saved = live.map((i) => i.group.visible);
      live.forEach((i) => { if (i !== me) i.group.visible = false; });
      const m = await od.measure({ groups: false });
      live.forEach((i, k) => { i.group.visible = saved[k]; });
      const role = me.params.role, pct = m.total.surviving.coveredPct;
      if (!best[role] || pct > best[role].covered_pct) best[role] = { covered_pct: +pct.toFixed(3), step: m.step, t_s: m.t, layers: m.total.surviving.layers };
    }
  }
  return { available: true, backend: __lab.backend, tier: d.tier, arcs: best, combo_peak: { covered_pct: +all.toFixed(3), step: allStep } };
}"""
D2_ARC_LIMIT_PCT = 5.0  # 设计书 §3.2 D2 行：单次刀光弧屏占 <= 5%


def run_d2(lab: "Lab", page, have: list[str], primary: str | None, fq, method: str, results: list[dict], guarded, args, out: dict) -> None:
    """D2 的浏览器检查：加载、三档红线、hit 事件与结构、确定性与全段金标、两种后端对照；--d2-budget-out 时另导出预算 JSON。"""
    if not primary:
        results.append(check("11-d2", None, method, reason="没有可用后端"))
        return
    for be in have:
        def load(be=be):
            info_ = lab.open(f"fx=D2&tier=high&meter=full&seed=1{fq(be)}")
            page.wait_for_timeout(1200)
            actual = page.evaluate("() => __vfx.actual()")
            ok = actual["demo"] == "D2" and info_["backend"] == ("WebGPU" if be == "webgpu" else "WebGL2") and not lab.console
            results.append(check(f"11-d2-load-{be}", ok, method, backend=info_["backend"], demo=actual["demo"], console=list(lab.console)))
        guarded(f"11-d2-load-{be}", load)

    budgets, overdraw, arcs = {}, {}, {}
    for tier in ("high", "med", "low"):
        def tiers(tier=tier):
            lab.open(f"fx=D2&tier={tier}&meter=full&seed=1{fq(primary)}")
            r = page.evaluate(JS_WAIT_SIM, D2_CYCLE_SIM_S)
            ok = (r["peakBrightPct"] <= RED["bright_pct"] and r["peakFlashesPerS"] <= RED["flashes_per_s"]
                  and r["alarms"] == 0 and r["meterSamples"] > 0 and not lab.console)
            results.append(check(f"11-d2-tier-{tier}", ok, method, warn=r["peakBrightPct"] > RED["bright_warn_pct"], console=list(lab.console), **r))
            if args.d2_budget_out:
                budgets[tier] = page.evaluate("() => __lab.budgetJson()")
                lab.open(f"fx=D2&tier={tier}&seed=1&meter=overdraw&paused=1&once=1&evidence=1&hud=0{fq(primary)}")
                g = page.evaluate(JS_OVERDRAW_GPU, {"every": 1, "maxStep": 900})
                if g.get("available"):
                    pk = overdraw_peaks(g["frames"])
                    g["breakdown"] = page.evaluate(JS_OVERDRAW_BREAKDOWN, {k: v["step"] for k, v in pk.items() if k != "scene"})
                overdraw[tier] = g
        guarded(f"11-d2-tier-{tier}", tiers)

        def arc(tier=tier):
            lab.open(f"fx=D2&tier={tier}&seed=1&meter=overdraw&paused=1&once=1&evidence=1&hud=0{fq(primary)}")
            r = page.evaluate(JS_D2_ARC, {"maxStep": 200})
            arcs[tier] = r
            if not r.get("available"):
                results.append(check(f"11-d2-arc-{tier}", None, method, reason="overdraw 诊断模式不可用：" + str(r.get("error"))))
                return
            got = r["arcs"]
            ok = sorted(got) == ["final", "first", "link"] and all(v["covered_pct"] <= D2_ARC_LIMIT_PCT for v in got.values()) and not lab.console
            results.append(check(f"11-d2-arc-{tier}", ok, method, limit_pct=D2_ARC_LIMIT_PCT, console=list(lab.console), **r))
        guarded(f"11-d2-arc-{tier}", arc)

    # hit 事件（role = first / link / final）、色差脉冲、刀光带结构；low 档与减动模式的裁剪
    runs: dict = {}
    for tag, qs in (("high", "tier=high"), ("low", "tier=low"), ("reduced-motion", "tier=high&reduced=motion"), ("hitfeel-off", "tier=high&hitfeel=off")):
        def structure(tag=tag, qs=qs):
            lab.open(f"fx=D2&{qs}&seed=1&paused=1&once=1&evidence=1&hud=0&meter=off{fq(primary)}")
            r = page.evaluate(JS_D2_RUN, {"steps": 120})
            runs[tag] = r
            roles = [h["role"] for h in r["hits"]]
            ts = [h["t"] for h in r["hits"]]
            common = (roles == ["first", "link", "final"] and [h["index"] for h in r["hits"]] == [0, 1, 2] and all(h["source"] == "slash" for h in r["hits"])
                      and ts == sorted(ts) and ts[-1] - ts[0] <= 0.75 and r["lint"] == [] and r["cols"] >= 150
                      and r["turn"] <= 6.0 and r["profile"][0] == 0 and r["profile"][4] == 0 and r["profile"][2] == 1 and not lab.console)
            if tag == "high":
                ok = common and r["strips"] == ["body", "inner", "gold"] and r["goldCols"] > 0 and 0.3 < r["chroma"] <= 0.4 and r["pipeCa"] and r["stopSteps"] > 0
            elif tag == "low":
                ok = common and r["strips"] == ["body"] and not r["hasGold"] and r["chroma"] == 0 and not r["pipeCa"]
            elif tag == "reduced-motion":
                ok = common and r["chroma"] == 0 and r["goldCols"] > 0
            else:  # hitfeel=off：事件照发，顿帧 0 步
                ok = common and r["stopSteps"] == 0 and 0.3 < r["chroma"] <= 0.4
            results.append(check(f"11-d2-run-{tag}", ok, method, console=list(lab.console), **r))
        guarded(f"11-d2-run-{tag}", structure)

    # 色差脉冲中途切到减动 / low 档：当帧归零，切回来不续播
    for cut in ("motion", "low"):
        def chroma_cut(cut=cut):
            lab.open(f"fx=D2&tier=high&seed=1&paused=1&once=1&evidence=1&hud=0&meter=off{fq(primary)}")
            r = page.evaluate(JS_D2_CHROMA_CUT, {"cut": cut})
            ok = (r.get("at", -1) > 0 and r["before"] > 0.2 and r["mid"] > 0.1 and r["cut"] == 0 and r["next"] == 0 and r["back"] == 0 and r["after"] == 0
                  and r["cancelled"] == 1 and not lab.console)
            results.append(check(f"11-d2-chroma-cut-{cut}", ok, method, console=list(lab.console), **{k: v for k, v in r.items() if k != "console"}))
        guarded(f"11-d2-chroma-cut-{cut}", chroma_cut)

    # 确定性 + 全段金标：同一页 seek 两遍、换一页再来一遍，哈希都相同；WebGPU 下对照金标
    def det():
        lab.open(D2_QS + fq(primary))
        a = page.evaluate(JS_D2_SEEK_CAPTURE, list(D2_GOLDEN_TIMES))
        b = page.evaluate(JS_D2_SEEK_CAPTURE, list(D2_GOLDEN_TIMES))
        lab.open(D2_QS + fq(primary) + "&r=2")
        c = page.evaluate(JS_D2_SEEK_CAPTURE, list(D2_GOLDEN_TIMES))
        lab.open(D2_QS + f"&t={D2_GOLDEN_TIMES[2]}" + fq(primary))
        d = lab.capture("d2-load")
        ha, hb, hc = [x["hash"] for x in a], [x["hash"] for x in b], [x["hash"] for x in c]
        ok = ha == hb == hc and d["hash"] == ha[2] and len(set(ha)) == len(ha) and not lab.console
        results.append(check("11-d2-determinism", ok, method, backend=a[0]["backend"], seekA=ha, seekB=hb, reload=hc, loadAtT=d["hash"], console=list(lab.console)))
        out["d2_frames"] = {str(x["t"]): [x["hash"], x["brightPct"]] for x in a}
        if a[0]["backend"] == "WebGPU":
            got = {str(x["t"]): (x["hash"], float(x["brightPct"])) for x in a}
            good = bool(D2_GOLDEN) and all(k in got and got[k][0] == v[0] and abs(got[k][1] - v[1]) < 5e-5 for k, v in D2_GOLDEN.items()) and len(D2_GOLDEN) == len(D2_GOLDEN_TIMES)
            results.append(check("11-d2-golden", good, method, backend="WebGPU", got={k: list(v) for k, v in got.items()}, golden={k: list(v) for k, v in D2_GOLDEN.items()}))
        else:
            results.append(check("11-d2-golden", None, method, backend=a[0]["backend"], reason="主后端不是 WebGPU，跳过 D2 全段金标对照"))
    guarded("11-d2-determinism", det)

    if "webgpu" in have and "webgl" in have:
        for t in D2_PARITY_TIMES:
            def parity(t=t):
                lab.open(D2_QS + f"&t={t}")
                lab.capture(f"d2-par-gpu-{t}")
                lab.open(D2_QS + f"&t={t}&forceWebGL=1")
                lab.capture(f"d2-par-gl-{t}")
                c = lab.compare(f"d2-par-gpu-{t}", f"d2-par-gl-{t}")
                ok = "error" not in c and c["meanAbsDiff"] <= RED["parity_mad"] and c["brightPctDiff"] <= RED["parity_bright_pp"]
                results.append(check(f"11-d2-parity-t{t}", ok, method, compare=c))
            guarded(f"11-d2-parity-t{t}", parity)
    else:
        results.append(check("11-d2-parity", None, method, reason="需要两种后端都可用"))

    if args.d2_budget_out and len(budgets) == 3:
        by = (f"python tests/browser/lab_check.py --d2-budget-out，{time.strftime('%Y-%m-%d')}，{method}，"
              f"?fx=D2&tier=high|med|low&meter=full&seed=1{fq(primary)}，每档两轮完整三连（模拟 {D2_CYCLE_SIM_S} s）；"
              f"overdraw：?meter=overdraw&paused=1&once=1&evidence=1 按固定步逐步量")
        doc = d1_budget(budgets, overdraw, by, "high", D2_MOBILE_NOTE)
        doc["_meta"]["d2"] = {
            "arc_cover": {t: {"arcs": r.get("arcs"), "combo_peak": r.get("combo_peak")} for t, r in arcs.items() if r.get("available")},
            "arc_cover_limit_pct": D2_ARC_LIMIT_PCT,
            "arc_cover_note": ("单次刀光弧屏占（设计书 §3.2 D2 期望 <= 5%）：逐步走完一套三连，每一步把别的实例（另外两刀、Smash）藏起来，只留这一刀（三条带 + 星芒；"
                               "火花在共用的粒子批里藏不掉，算在里面），读 overdraw 诊断模式 surviving 计数的覆盖率（输出看得见的像素占离屏目标的比例），"
                               "每刀取整段里最大的那一步。combo_peak 是不藏任何东西时整套三连的峰值（终结击的刀光 + Smash 白环与碎片 + 火花同屏），不是单刀的数。"
                               "相机是实验室默认机位（侧面中景）"),
            "hits": {k: v["hits"] for k, v in runs.items() if k in ("high", "hitfeel-off")},
            "chroma_peak": {k: v["chroma"] for k, v in runs.items()},
            "flash_note": "flash_times_ms = 示范实测的三次 hit 事件时刻（demo.flashTimes()，每次命中向 Director 申请一次局部闪光）；起手的剑尖星芒是很小的局部亮点，不计",
            # 预算脚本只认 effects[] 里的通用字段（粒子 / 发射器 / overdraw / draw call / 后处理 pass / 贴图 / 闪光 / 高亮），没有「条带」这一项：
            # 三条刀光带各是一个网格，算在 draw_calls 和 overdraw_layers 里（都是实测）；色差是管线里的一个全屏 pass，算在 post_passes 里。
            "post_passes": {t: (b["effects"][0].get("post_passes") if b.get("effects") else None) for t, b in budgets.items()},
            "strips": {t: [x.get("name") for x in (b["effects"][0].get("strips") or [])] if b.get("effects") else None for t, b in budgets.items()},
            "budget_note": ("post_passes 按「项」算：管线里打开的全屏 pass（pipe.passCount：扰动采样、选择性 bloom 各 1 项）+ 色差 1 项"
                            "（色差并在合成那一步里、不另开全屏 pass，pipe.passCount 不算它，导出时补记，lab.js）；low 档不开 bloom 和色差。"
                            "手机对照 low 档的读数，mobile / high 的上限是 2。strips = 这一档真建出来的刀光带（low 只有 body）。draw_calls_max 按同一时刻两刀在场算"
                            "（示范 groupMeta.instances，lab.js），所以 draw_calls（实测峰值）<= draw_calls_max；预算脚本没有顶点数 / 条带数的上限项，"
                            "刀光带的列数另记在 lab_check 的 11-d2-run-* 里（high 约 680 列 × 3 条 × 2 刀）"),
        }
        shape = {t: {"draw_calls": b["effects"][0].get("draw_calls"), "draw_calls_max": b["effects"][0].get("draw_calls_max"),
                     "post_passes": b["effects"][0].get("post_passes"), "strips": len(b["effects"][0].get("strips") or [])} for t, b in budgets.items()}
        shape_ok = (all(v["draw_calls"] is not None and v["draw_calls_max"] is not None and v["draw_calls"] <= v["draw_calls_max"] for v in shape.values())
                    and shape["high"]["post_passes"] == 3 and shape["med"]["post_passes"] == 3 and shape["low"]["post_passes"] <= 2
                    and shape["high"]["strips"] == 3 and shape["med"]["strips"] == 3 and shape["low"]["strips"] == 1)
        results.append(check("11-d2-budget-shape", shape_ok, method, **shape))
        Path(args.d2_budget_out).write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
        out["d2_budget_out"] = args.d2_budget_out


# ---------------------------------------------------------------------------
# D3「溶解消失」（ART-D3）：M01 溶解（角色材质 maskNode + 边缘发光壳 + 余烬 / 灰烬 / 魂烟 + 前沿光源）+ P12 常驻暗角
# ---------------------------------------------------------------------------
D3_QS = "fx=D3&seed=7&paused=1&hud=0"
D3_CYCLE_SIM_S = 4.6  # 一轮（4.2 s）多一点：角色站 0.35 s → 溶解 1.6 s → 粒子散完约 1.35 s
D3_BRIGHT_LIMIT_PCT = 3.0  # 设计书 §3.2 D3 行：期望读数 高亮峰值 <= 3%
D3_N9_WINDOW_S = (1.6, 3.6)  # vfx-matrix §1.3 N9：1.6–3.6 s
D3_VIGNETTE = 0.4  # 设计书 §3.2 D3 行：常驻暗角 0.4
D3_MOBILE_NOTE = "手机用 low 档（没有 bloom、边缘发光壳不进 bloom、不出魂烟、余烬与灰烬约三成、撒点 800、贴图取 128 小图；暗角照开）。"
# 全段金标（WebGPU，?fx=D3&seed=7&paused=1&hud=0，__lab.seek 到各时刻读回）：前沿刚烧进兜帽 / 肩膀 / 躯干中段 / 腿 / 只剩飘散的灰。
# 画面有意改动时重录并在这里写明原因。
D3_GOLDEN_TIMES = (0.5, 0.95, 1.25, 1.6, 2.2)
D3_GOLDEN: dict[str, tuple[str, float]] = {
    # 2026-12-10 ART-D3 首次录制（Chrome 稳定版 headless，WebGPU）
    "0.5": ("ae530ba2", 0.0),
    "0.95": ("36f6dbf3", 0.0868),
    "1.25": ("e199550a", 0.1736),
    "1.6": ("207170fe", 0.0922),
    "2.2": ("09e40f12", 0.0),
}
D3_PARITY_TIMES = (0.95, 1.25)
# 截取存在 localStorage（同源每个约 200 K 字符，配额约 5 M 字符）。整套跑下来 D1、D2 留下的截取已经占了大半，
# D3 再存十张会超配额（存不进去时 capture 照样返回哈希，只是 compare 找不到）。D3 用完自己的就删，不占后面第 10 项的位置。
JS_DROP_CAPS = """(prefix) => {
  const ks = [];
  for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith('vfxlab:cap:' + prefix)) ks.push(k); }
  for (const k of ks) localStorage.removeItem(k);
  return ks.length;
}"""

JS_D3_SEEK_CAPTURE = """async (ts) => {
  const out = [];
  for (const t of ts) {
    __lab.seek(t);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const c = await __lab.capture('d3-' + t);
    out.push({ t, hash: c.hash, brightPct: c.brightPct, backend: c.backend, tier: c.tier, time: c.time });
  }
  return out;
}"""

# 结构与节奏：从 0 逐步走完一轮（once），记溶解实例出场 / 角色藏起 / 全部回收的步号、三个粒子系统的峰值、阈值走完没有、层清单、管线的暗角
JS_D3_RUN = """async (o) => {
  const d = __lab.director;
  __lab.seek(0);
  const subj = d.scene.getObjectByName('revenant');
  const D = subj.material.userData.dissolve;
  const vis0 = subj.visible, thr0 = D.thr.value;
  let first = -1, gone = -1, end = -1, shellSteps = 0, ember = 0, ash = 0, wisp = 0, light = 0, dc = 0, emitAfterGone = 0;
  for (let s = 1; s <= o.steps; s++) {
    await __vfx.step(1);
    dc = Math.max(dc, d.footprintLive().drawCalls);
    const inst = d._all.find((i) => i.def.id === 'dissolve' && i.slot && i.slot.active);
    if (inst) {
      if (first < 0) first = s;
      if (inst.shell.visible) shellSteps++;
      ember = Math.max(ember, inst.embers.ps.particleNum);
      ash = Math.max(ash, inst.ash.ps.particleNum);
      wisp = Math.max(wisp, inst.wisp.ps.particleNum);
      if (inst.light && inst.light.active) light = Math.max(light, inst.light.light.intensity);
      if (gone > 0) emitAfterGone = Math.max(emitAfterGone, inst.embers.phase + inst.ash.phase + inst.wisp.phase);
    }
    if (first > 0 && gone < 0 && !subj.visible) gone = s;
    if (first > 0 && end < 0 && d.kernel.activeCount === 0) { end = s; break; }
  }
  const m = d.layerManifest('dissolve');
  const core = await import('/code/threejs/recipes/dissolve-core.js');
  const inst = d._all.find((i) => i.def.id === 'dissolve');
  const range = inst && inst.range ? inst.range : null;
  return { first, gone, end, shellSteps, ember, ash, wisp, light: +light.toFixed(3), drawCalls: dc, emitAfterGone,
    vis0, thr0, thrEnd: +D.thr.value.toFixed(4), rangeEnd: range ? +range[1].toFixed(4) : null, visEnd: subj.visible,
    casts: __vfx.casts(), lint: m ? m.lint.map((x) => x.code) : null, layerRoles: m ? [...new Set(m.layers.map((l) => l.role))] : [],
    vignette: __lab.pipeOptions().vignette, bloom: !!__lab.pipeOptions().bloom, tier: d.tier, backend: __lab.backend,
    duration: core.DISSOLVE.duration, edge: core.DISSOLVE.edge, active: d.kernel.activeCount };
}"""


def run_d3(lab: "Lab", page, have: list[str], primary: str | None, fq, method: str, results: list[dict], guarded, args, out: dict) -> None:
    """D3 的浏览器检查：加载、三档红线（高亮 <= 3%）、溶解节奏与结构、确定性与全段金标、两种后端对照；--d3-budget-out 时另导出预算 JSON。"""
    if not primary:
        results.append(check("12-d3", None, method, reason="没有可用后端"))
        return
    for be in have:
        def load(be=be):
            info_ = lab.open(f"fx=D3&tier=high&meter=full&seed=1{fq(be)}")
            page.wait_for_timeout(1200)
            actual = page.evaluate("() => __vfx.actual()")
            ok = actual["demo"] == "D3" and actual["cam"] is None and info_["backend"] == ("WebGPU" if be == "webgpu" else "WebGL2") and not lab.console
            results.append(check(f"12-d3-load-{be}", ok, method, backend=info_["backend"], demo=actual["demo"], cam=actual["cam"], console=list(lab.console)))
        guarded(f"12-d3-load-{be}", load)

    budgets, overdraw = {}, {}
    for tier in ("high", "med", "low"):
        def tiers(tier=tier):
            lab.open(f"fx=D3&tier={tier}&meter=full&seed=1{fq(primary)}")
            r = page.evaluate(JS_WAIT_SIM, D3_CYCLE_SIM_S)
            ok = (r["peakBrightPct"] <= D3_BRIGHT_LIMIT_PCT and r["peakFlashesPerS"] <= RED["flashes_per_s"]
                  and r["alarms"] == 0 and r["meterSamples"] > 0 and r["peakParticles"] > 0 and not lab.console)
            results.append(check(f"12-d3-tier-{tier}", ok, method, bright_limit_pct=D3_BRIGHT_LIMIT_PCT, console=list(lab.console), **r))
            if args.d3_budget_out:
                budgets[tier] = page.evaluate("() => __lab.budgetJson()")
                lab.open(f"fx=D3&tier={tier}&seed=1&meter=overdraw&paused=1&once=1&evidence=1&hud=0{fq(primary)}")
                g = page.evaluate(JS_OVERDRAW_GPU, {"every": 1, "maxStep": 900})
                if g.get("available"):
                    pk = overdraw_peaks(g["frames"])
                    g["breakdown"] = page.evaluate(JS_OVERDRAW_BREAKDOWN, {k: v["step"] for k, v in pk.items() if k != "scene"})
                overdraw[tier] = g
        guarded(f"12-d3-tier-{tier}", tiers)

    # 溶解节奏与结构：0.35 s 出场、1.6 s 后角色藏起、整段在 N9 的 1.6–3.6 s 里；三个粒子系统都出了（low 档不出魂烟）；
    # 阈值走到终点（全部吃掉）、角色藏起后不再发射；层清单没有问题、role >= 5；暗角三档都开、low 档没有 bloom
    runs: dict = {}
    for tag in ("high", "low"):
        def structure(tag=tag):
            lab.open(f"fx=D3&tier={tag}&seed=1&paused=1&once=1&evidence=1&hud=0&meter=off{fq(primary)}")
            r = page.evaluate(JS_D3_RUN, {"steps": 400})
            runs[tag] = r
            start, dur = round(0.35 * 60), round(r["duration"] * 60)
            span = (r["end"] - r["first"]) / 60 if r["first"] > 0 and r["end"] > 0 else None
            ok = (r["vis0"] and r["thr0"] == -1 and abs(r["first"] - start) <= 1 and r["gone"] > 0 and abs(r["gone"] - r["first"] - dur) <= 2
                  and span is not None and D3_N9_WINDOW_S[0] <= span <= D3_N9_WINDOW_S[1] and not r["visEnd"]
                  and r["rangeEnd"] is not None and abs(r["thrEnd"] - r["rangeEnd"]) < 1e-3 and r["emitAfterGone"] == 0
                  and r["ember"] > 0 and r["ash"] > 0 and r["shellSteps"] >= dur - 2 and r["light"] > 0 and r["casts"] == 1
                  and r["lint"] == [] and len(r["layerRoles"]) >= 5 and r["vignette"] == D3_VIGNETTE and r["active"] == 0 and not lab.console)
            ok = ok and ((r["wisp"] > 0 and r["bloom"]) if tag == "high" else (r["wisp"] == 0 and not r["bloom"]))
            results.append(check(f"12-d3-run-{tag}", ok, method, span_s=span, console=list(lab.console), **r))
        guarded(f"12-d3-run-{tag}", structure)

    # 确定性 + 全段金标：同一页 seek 两遍、换一页再来一遍，哈希都相同；WebGPU 下对照金标
    def det():
        lab.open(D3_QS + fq(primary))
        a = page.evaluate(JS_D3_SEEK_CAPTURE, list(D3_GOLDEN_TIMES))
        b = page.evaluate(JS_D3_SEEK_CAPTURE, list(D3_GOLDEN_TIMES))
        lab.open(D3_QS + fq(primary) + "&r=2")
        c = page.evaluate(JS_D3_SEEK_CAPTURE, list(D3_GOLDEN_TIMES))
        lab.open(D3_QS + f"&t={D3_GOLDEN_TIMES[2]}" + fq(primary))
        d = lab.capture("d3-load")
        ha, hb, hc = [x["hash"] for x in a], [x["hash"] for x in b], [x["hash"] for x in c]
        ok = ha == hb == hc and d["hash"] == ha[2] and len(set(ha)) == len(ha) and not lab.console
        results.append(check("12-d3-determinism", ok, method, backend=a[0]["backend"], seekA=ha, seekB=hb, reload=hc, loadAtT=d["hash"], console=list(lab.console)))
        out["d3_frames"] = {str(x["t"]): [x["hash"], x["brightPct"]] for x in a}
        if a[0]["backend"] == "WebGPU":
            got = {str(x["t"]): (x["hash"], float(x["brightPct"])) for x in a}
            good = bool(D3_GOLDEN) and all(k in got and got[k][0] == v[0] and abs(got[k][1] - v[1]) < 5e-5 for k, v in D3_GOLDEN.items()) and len(D3_GOLDEN) == len(D3_GOLDEN_TIMES)
            results.append(check("12-d3-golden", good, method, backend="WebGPU", got={k: list(v) for k, v in got.items()}, golden={k: list(v) for k, v in D3_GOLDEN.items()}))
        else:
            results.append(check("12-d3-golden", None, method, backend=a[0]["backend"], reason="主后端不是 WebGPU，跳过 D3 全段金标对照"))
    guarded("12-d3-determinism", det)

    # 确定性那几张截取只用了哈希，先删掉腾出配额（见 JS_DROP_CAPS）
    guarded("12-d3-drop-caps", lambda: page.evaluate(JS_DROP_CAPS, "d3-"))
    if "webgpu" in have and "webgl" in have:
        for t in D3_PARITY_TIMES:
            def parity(t=t):
                lab.open(D3_QS + f"&t={t}")
                ga = lab.capture(f"d3-par-gpu-{t}")
                lab.open(D3_QS + f"&t={t}&forceWebGL=1")
                gb = lab.capture(f"d3-par-gl-{t}")
                c = lab.compare(f"d3-par-gpu-{t}", f"d3-par-gl-{t}")
                page.evaluate(JS_DROP_CAPS, f"d3-par-")
                store = [x.get("storeError") for x in (ga, gb) if x.get("storeError")]
                ok = "error" not in c and c["meanAbsDiff"] <= RED["parity_mad"] and c["brightPctDiff"] <= RED["parity_bright_pp"]
                results.append(check(f"12-d3-parity-t{t}", ok, method, compare=c, **({"storeError": store} if store else {})))
            guarded(f"12-d3-parity-t{t}", parity)
    else:
        results.append(check("12-d3-parity", None, method, reason="需要两种后端都可用"))

    if args.d3_budget_out and len(budgets) == 3:
        by = (f"python tests/browser/lab_check.py --d3-budget-out，{time.strftime('%Y-%m-%d')}，{method}，"
              f"?fx=D3&tier=high|med|low&meter=full&seed=1{fq(primary)}，每档一轮完整溶解（模拟 {D3_CYCLE_SIM_S} s）；"
              f"overdraw：?meter=overdraw&paused=1&once=1&evidence=1 按固定步逐步量")
        doc = d1_budget(budgets, overdraw, by, "high", D3_MOBILE_NOTE)
        peaks = {t: overdraw_peaks(o["frames"]) for t, o in overdraw.items() if o and o.get("available") and o.get("frames")}
        doc["_meta"]["d3"] = {
            "bright_limit_pct": D3_BRIGHT_LIMIT_PCT,
            "bright_note": "设计书 §3.2 D3 行的期望读数：高亮峰值 <= 3%（比通用红线 10% 严）；bright_coverage_pct 是整段（bright: 'all'）峰值",
            "n9_window_s": list(D3_N9_WINDOW_S),
            "timing": {k: {"start_step": v["first"], "subject_gone_step": v["gone"], "end_step": v["end"],
                           "span_s": round((v["end"] - v["first"]) / 60, 3) if v["first"] > 0 and v["end"] > 0 else None} for k, v in runs.items()},
            "timing_note": "溶解实例在本轮 0.35 s 出场，1.6 s 后主体溶解完（角色藏起），粒子散完 = 导演层活跃数归零；span_s 落在 N9 模板 1.6–3.6 s 里",
            "particles_peak": {k: {"embers": v["ember"], "ash": v["ash"], "wisp": v["wisp"]} for k, v in runs.items()},
            "vignette": D3_VIGNETTE,
            "flash_note": "没有闪光（溶解是持续 1.6 s 的边缘亮线，不申请局部闪光；flashes = []）",
            "post_passes": {t: (b["effects"][0].get("post_passes") if b.get("effects") else None) for t, b in budgets.items()},
            "budget_note": ("post_passes 按「项」算：管线里打开的全屏 pass（pipe.passCount：扰动采样、选择性 bloom 各 1 项）+ 暗角 1 项"
                            "（暗角并在合成那一步里、不另开全屏 pass，pipe.passCount 不算它，导出时补记，lab.js）；low 档没有 bloom 和扰动，只剩暗角。"
                            "draw_calls 只数特效（发光壳 1 + 三个粒子批）；被溶解的角色是游戏自己的网格（材质里多了 maskNode 和烧焦着色），不算特效的 draw call"),
        }
        shape = {t: {"draw_calls": b["effects"][0].get("draw_calls"), "draw_calls_max": b["effects"][0].get("draw_calls_max"),
                     "post_passes": b["effects"][0].get("post_passes"), "bright": b["effects"][0].get("bright_coverage_pct"),
                     "overdraw": (peaks.get(t) or {}).get("D3-dissolve", {}).get("layers")} for t, b in budgets.items()}
        shape_ok = (all(v["draw_calls"] is not None and v["draw_calls_max"] is not None and v["draw_calls"] <= v["draw_calls_max"] for v in shape.values())
                    and shape["high"]["post_passes"] == 3 and shape["med"]["post_passes"] == 3 and shape["low"]["post_passes"] == 1
                    and all(v["bright"] is not None and v["bright"] <= D3_BRIGHT_LIMIT_PCT for v in shape.values())
                    and all(v["overdraw"] is not None and v["overdraw"] <= PC_OVERDRAW_LIMITS[t] for t, v in shape.items()))
        results.append(check("12-d3-budget-shape", shape_ok, method, limits=PC_OVERDRAW_LIMITS, **shape))
        Path(args.d3_budget_out).write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
        out["d3_budget_out"] = args.d3_budget_out


# ---------------------------------------------------------------------------
# D4「护盾受击」（ART-D4）：M03 护盾（受击环形缓冲 6 槽、出场 outBack、碎 70 片）+ C07 格挡命中（普通 / 精防两档）
# ---------------------------------------------------------------------------
D4_QS = "fx=D4&seed=7&paused=1&hud=0"
D4_QS_PERFECT = D4_QS + "&grade=perfect"
D4_CYCLE_SIM_S = 4.8  # 一轮（4.4 s）多一点：出场 → 6 次格挡 → 3.15 s 收场、碎裂散完约 4.3 s
D4_BRIGHT_LIMIT_PCT = 8.0  # 设计书 §3.2 D4 行：期望读数 高亮峰值 <= 8%
D4_N11_WINDOW_S = (1.0, 1.1)  # vfx-matrix N11：格挡 1.0–1.1 s
D4_HITSTOP = {"normal": 0.065, "perfect": 0.085}
D4_SPARKS = {"normal": 70, "perfect": 105}
D4_MOBILE_NOTE = ("手机用 low 档（没有 bloom 与扰动：护盾只画正面、不出热浪、不画贴地冲击环；精防不出拖尾丝、碎屑（这两个发射器 low 档不建；"
                  "格挡组 3 个发射器）；火花、暗火花、碎裂光点约三成、贴图取 128 小图；碎片 70 片照出，一次绘制）。")
# 正午中景普通档的受击波纹（ART-D4-FIX3 P1，ART-D4-FIX4 换参照帧；量法见 tests/browser/d4_ripple_probe.py 与 p2-notes §13.9 / §13.10）：
# 0.650 s 对受击前的干净帧 0.533 s（原来对 0.900 s，那一帧正午的波纹还残留，门槛有一部分靠拖尾垫），变化像素（|ΔY| > 13）与亮度增量
# （ΔY 的 99.5 分位）正午都不低于暗场；暗场普通档的变化、增量不低于、变暗像素不高于 ART-D4-FIX3（7738884）同一量法的读数
# （1460、+43、7；亮场景的改动在暗场是 0）。只在 WebGPU 下判
# ART-D4-FIX6 起量的时候把格挡的闪光面片和热浪藏起来（JS_D4_HIDE_PARRY_FLASH；护盾的波纹、结晶、白热点和格挡的受击光照旧）：
# 闪光改成在顿帧里定格（C07 PARRY_LOOK.flash.hold），精防首击后 0.1 s 那一帧正在顿帧里，白热的星芒、闪光圈整团盖在受击点上，
# 这一帧量到的成了闪光，不是波纹（带闪光量：暗场精防增量 +109 → +125、正午 +100 → +94，0.75 倍）；原量法「闪光正午、暗场一样、不影响比较」的前提也不成立
# （加法闪光叠在亮背景上被色调映射压扁）。藏掉以后 HEAD（7b2e7a2）与本轮四组读数逐项相同（定格没动护盾），暗场下限按新量法在 HEAD 上重取。
# 带闪光的原量法读数另记在 out["d4_ripple_with_flash"]，只记不判
D4_RIPPLE_DARK = {"changed": 1167, "inc": 36.0, "darker": 9}
# 页面里把格挡（C07 ParryInstance）每一步更新完的闪光面片、热浪藏起来；返回 true = 装上了。只在量波纹那一页里装，量完就卸
# （JS_D4_SHOW_PARRY_FLASH），换页（page.goto）后模块重新加载，本来也不会带过去；13-d4-ripple-hide-scope 断言这两点
JS_D4_HIDE_PARRY_FLASH = """async () => {
  const C07 = await import(new URL('../code/threejs/recipes/C07-parry.js', location.href).href);
  const P = C07.ParryInstance.prototype;
  if (!P.__fix6NoFlash) {
    const up = P.update;
    P.update = function (dt) { const r = up.call(this, dt); this.flashMesh.visible = false; this.showDistortion(this.haze, false); return r; };
    P.__fix6NoFlash = up;
  }
  return true;
}"""
# 卸掉上面的开关，返回 { removed（这次卸掉了）, clean（原型上已经没有开关、update 是原来那个） }
JS_D4_SHOW_PARRY_FLASH = """async () => {
  const C07 = await import(new URL('../code/threejs/recipes/C07-parry.js', location.href).href);
  const P = C07.ParryInstance.prototype;
  const had = !!P.__fix6NoFlash;
  if (had) { P.update = P.__fix6NoFlash; delete P.__fix6NoFlash; }
  return { removed: had, clean: !('__fix6NoFlash' in P) && !/flashMesh[.]visible = false; this[.]showDistortion/.test(String(P.update)) };
}"""
# 当前页的开关状态与格挡闪光面片可见性（scope 断言用）：flag = 原型上还挂着开关；visible = 场上格挡实例里闪光面片可见的个数
JS_D4_PARRY_FLASH_STATE = """async () => {
  const C07 = await import(new URL('../code/threejs/recipes/C07-parry.js', location.href).href);
  const P = C07.ParryInstance.prototype;
  const insts = (__lab.director._all || []).filter((i) => i instanceof C07.ParryInstance && i.slot && i.slot.active);
  return { flag: '__fix6NoFlash' in P || /flashMesh[.]visible = false; this[.]showDistortion/.test(String(P.update)), parries: insts.length,
    visible: insts.filter((i) => i.flashMesh.visible).length };
}"""


def _d4_ripple_case(page, base: str, case: str, extra: str, hide_flash: bool) -> dict:
    """d4_ripple_probe 同一量法（参照 0.533 s、受击 0.650 s、拖尾 0.900 s）；hide_flash = 先把格挡的闪光面片、热浪藏起来再走（ART-D4-FIX6）。"""
    from d4_ripple_probe import open_case, shoot, ripple_metric
    open_case(page, base, case, extra)
    hidden = page.evaluate(JS_D4_HIDE_PARRY_FLASH) if hide_flash else False
    ref, hit, tail = shoot(page)
    r = ripple_metric(hit, ref)
    r["tail"] = {k: v for k, v in ripple_metric(tail, ref).items() if k != "px"}
    r["backend"] = page.evaluate("() => __lab.backend")
    r["flashHidden"] = hidden
    if hide_flash:  # 量完就卸（同一页后面不再用到，也照卸）
        r["flashRestored"] = page.evaluate(JS_D4_SHOW_PARRY_FLASH)
    return r
# 正午拖尾（0.900 s 对同一张干净帧，ART-D4-FIX4：亮场景的波带、细亮线、衬底按更快的包络衰减）：变化像素 <= 受击那一帧的 0.75 倍、
# 亮度增量 <= 0.5 倍（ART-D4-FIX3 是 1391 / 1454 = 0.96、+31 / +46 = 0.67；暗场 0.49 / 0.30）
D4_RIPPLE_TAIL = {"changed": 0.75, "inc": 0.5}
# 连挡近景（?volley=1&cam=close：6 下挤在 0.6 s 里，第 4 击起 Director 不放行闪光，护盾上的白热、结晶跟着放行系数走）与正午近景
# （&bg=noon&cam=close：高亮峰值在碎裂那一下，亮背景透过盾面）的红线（ART-D4-FIX4）：三档 × 普通 / 精防各量一遍，高亮 <= 8%、闪光 <= 3 次/秒、
# 全屏警报 0。改前 high 档读数：连挡近景精防闪光 4、正午近景高亮 9.63 / 9.64%。不进预算 JSON 的组读数（预算按暗场中景 / 近景）
# ART-D4-FIX5 加正午连挡近景（&cam=close&volley=1&bg=noon）：被限流的那几击在正午的宽带网格线、细亮线、深紫衬底也乘放行系数，
# 火花、电弧碎光、拖尾丝不出，震屏、顿帧给 0，放行的几击顿帧也不续上（原来一串顿帧把前 3 击的火花冻到最后一起喷）。
# 改前读数（同一量法，lab_check 一次）：high 精防闪光 4、高亮 10.93%；med 精防 4；low 精防 5
D4_EXTRA_CAMS = (("-volley-close", "&cam=close&volley=1"), ("-noon-close", "&cam=close&bg=noon"), ("-noon-volley-close", "&cam=close&volley=1&bg=noon"))
# 各种格挡节奏 × 背景的近景闪光（ART-D4-FIX5）：high 档精防（闪光读数最高的一档），?vgap= 按间隔排 6 下，每种节奏换种子量，闪光 <= 3 次/秒、
# 全屏警报 0（高亮另由 D4_EXTRA_CAMS 与三档红线管）。改前读数（lab_check 一次）：间隔 0.2 s 种子 1 = 4、间隔 0.15 / 0.2 s 正午 = 4、
# 正午连挡种子 2 = 4；间隔 0.15 s 种子 1 单跑 4、这一次 3（闪光计按墙钟帧采样，会差 1）。常规节奏种子 2 暗场单跑读 3 / 4 交替
# （碎裂前沿收拢到盾的另一头时又亮一下：第 6 击的星芒、火花 + 碎裂两下）。
# ART-D4-FIX6 扩成扫描（复审实测 0.27 / 0.3 s 暗场读 4，原来只量 0.15 / 0.2 s 和常规节奏，漏掉了中间这一段）：间隔 0.15–0.4 s 每 0.05 s 一档、
# 另加 0.27 s（0.4 s 就是常规节奏，不带 vgap），暗场、正午各一遍，每档种子 1 / 2 / 3；另加正午连挡种子 1 / 2 / 3，这几行另判高亮 <= 8%
# （复审：正午连挡种子 2 高亮 8.41%）。改前读数（HEAD 7b2e7a2，逐帧步进重放、同一个 FlashMeter，和实时读数逐帧对得上）：暗场 0.25 s 种子 1 / 2 / 3
# = 3 / 4 / 2、0.27 s = 4 / 4 / 3、0.3 s = 4 / 3 / 3，其余各档 <= 3；正午各档 <= 3；正午连挡高亮 7.92 / 8.41 / 7.29%。
# 根因：放行的一击在近景是两次亮度跳变 —— 星芒 + 闪光圈接触后 +0.017 s 亮、+0.07 s 暗，顿帧放开后火花 +0.13 s 又亮一下（C07 PARRY_LOOK.flash.hold）。
# (标签, 附加参数, 种子)
D4_RHYTHM_GAPS = (0.15, 0.2, 0.25, 0.27, 0.3, 0.35, 0.4)
D4_RHYTHM_SEEDS = (1, 2, 3)
D4_FLASH_RHYTHMS = tuple(
    (("regular" if g == 0.4 else f"vgap{g}") + ("-noon" if bg else ""), ("" if g == 0.4 else f"&vgap={g}") + bg, D4_RHYTHM_SEEDS)
    for bg in ("", "&bg=noon") for g in D4_RHYTHM_GAPS
) + (("volley-noon", "&volley=1&bg=noon", D4_RHYTHM_SEEDS),)
D4_RHYTHM_BRIGHT = frozenset({"volley-noon"})  # 这几种节奏另判高亮 <= D4_BRIGHT_LIMIT_PCT
# 正午中景精防的受击读数不低于暗场精防的 0.9 倍（变化像素、亮度增量两项，d4_ripple_probe.py 同一量法；ART-D4-FIX5）。
# 改前：正午 2545 / +95、暗场 2704 / +109（增量 0.87 倍）。ART-D4-FIX6 起藏掉格挡闪光面片、热浪再量（见 D4_RIPPLE_DARK 上面的注释）
D4_RIPPLE_PERFECT_RATIO = 0.9
# 正午中景精防带闪光的读数（原量法，不藏格挡闪光面片）不回退的锁（ART-D4-P2）：上面那条比值门槛按藏掉闪光的读数判，带闪光的读数原来只记不判，
# ART-D4-FIX6 这一轮从 2631 / +100 掉到 2182 / +94 没有门槛卡住。下限 = 当前读数（7b6eedd，rev6 lab_check）× 0.9：变化像素 >= 1963.8、增量 >= 84.6
D4_RIPPLE_NOON_PERFECT_FLASH = {"changed": 2182, "inc": 94.0}
D4_RIPPLE_NOON_PERFECT_FLASH_KEEP = 0.9
# 顿帧压进间隔（ART-D4-P2）：?vgap= 按间隔排 6 下，逐步走完一轮记每一击 hit 事件的顿帧建议值和放行与否。放行的一击顿帧 = min(hitStop, 离上一个放行的一击的间隔 − stopRest)，
# 第一击满额；间隔 > stopRest 的放行几击都不能是 0（改前 0.22 s 精防 85 / 0 / 85 ms、0.24 s 85 / 85 / 0 ms，一击有一击没有）。
# 0.25 s 精防（ART-D4-FIX6 已关：85 / 85 / 85）、0.22 s 普通（65 ms 够得着）照旧满额。(标签, 格挡档, 间隔)
D4_HITSTOP_GAPS = (("perfect-0.22", "perfect", 0.22), ("perfect-0.24", "perfect", 0.24), ("perfect-0.25", "perfect", 0.25), ("normal-0.22", "normal", 0.22))
# 全段金标（WebGPU，?fx=D4&seed=7&paused=1&hud=0，__lab.seek 到各时刻读回）：普通档首击星芒 / 首击波纹与火花 / 第二击接触 / 第五击后 / 碎裂；
# 精防档（&grade=perfect）首击波纹与火花 / 第二击接触。画面有意改动时重录并在这里写明原因。
# 2026-12-10 ART-D4 首录（碎裂光源挪到盾面外、碎屑寿命 0.7 s 之后）。
# 2026-12-10 ART-D4-FIX 重录：6 槽取 max、波前 1.05 rad、精防结晶与回波、亮场景衬底（暗场为 0）、参差的出场前沿、碎裂沿盾面往外传 +
#   贴地冲击环、70 片各不相同的碎片、不规则闪光圈、命中光偏紫变弱、墨烟三档都不出、热浪满幅。
# 2026-12-11 ART-D4-FIX3 重录 1.0 / 2.3 / 3.5 s 与精防 1.0 s：连击让位（新的一击落下时老的波纹、结晶压暗）、贴地冲击环后带收窄、
#   0.45 s 提早淡完、外沿不再起锯齿。0.6 / 0.75 s 两档不变（暗场、第二击之前：亮场景的改动在暗场是 0，让位还没起作用）。
# 2026-12-11 ART-D4-FIX5 重录 3.5 s 与精防 1.0 s：碎裂前沿走到盾的另一头之前淡掉（3.5 s 4e91395b → 59653d4a）、精防结晶张开 0.07 → 0.03 s
#   （1.0 s 是第二击后 0.05 s，72e82651 → 7dd4a0bd）。其余 5 个时刻不变（暗场；常规节奏每击都放行、顿帧照给）。
# 2026-12-12 ART-D4-FIX6 重录 0.6 / 0.75 / 1.0 / 2.3 s 与精防 0.75 / 1.0 s：闪光在顿帧里定格（星芒、闪光圈、白热芯停在接触后 0.017 s，
#   火花喷出后接着播；雾和冲击纹放开后 3 倍速散；热浪定格那一段不出、放开后 0.1 s 淡入）。这几个时刻都落在某一击的顿帧里或闪光还没播完：
#   0.6 s 38bf2cdf → 969b874e、0.75 s a0530179 → 2601a7f3、1.0 s b89f2116 → f81a0e4f、2.3 s 5c2b2c93 → c2042cff、
#   精防 0.75 s 5ae3100f → 021ebeeb、精防 1.0 s 7dd4a0bd → be6893c5。3.5 s（碎裂，没有格挡闪光）不变。
D4_GOLDEN_TIMES = (0.6, 0.75, 1.0, 2.3, 3.5)
D4_GOLDEN_PERFECT_TIMES = (0.75, 1.0)
D4_GOLDEN: dict[str, tuple[str, float]] = {
    "0.6": ("969b874e", 0.1411), "0.75": ("2601a7f3", 0.0190), "1": ("f81a0e4f", 0.1546), "2.3": ("c2042cff", 0.0109), "3.5": ("59653d4a", 0.3364),
}
D4_GOLDEN_PERFECT: dict[str, tuple[str, float]] = {"0.75": ("021ebeeb", 0.2550), "1": ("be6893c5", 0.4178)}
D4_PARITY_TIMES = (0.75, 3.5)

JS_D4_SEEK_CAPTURE = """async (o) => {
  const out = [];
  for (const t of o.ts) {
    __lab.seek(t);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const c = await __lab.capture(o.prefix + t);
    out.push({ t, hash: c.hash, brightPct: c.brightPct, backend: c.backend, tier: c.tier, time: c.time });
  }
  return out;
}"""

# 结构与节奏：从 0 逐步走完一轮（once），逐个格挡实例记出场 / 回收步号与各系统峰值、热浪开没开；护盾的碎片数、碎裂光点；
# hit 事件（顿帧 / 震屏建议值）；示范自报的命中槽号与放行的闪光；命中点是否在椭球面上；同时在场实例数；层清单
JS_D4_RUN = """async (o) => {
  const d = __lab.director;
  __lab.seek(0);
  const hits = [];
  d.on('hit', (e) => hits.push({ t: +e.t.toFixed(4), role: e.role, hitStop: e.hitStop, shake: +e.shake.toFixed(4), power: e.power, source: e.source, index: e.index }));
  const par = new Map();
  let shards = 0, motes = 0, conc = 0, end = -1, started = false, shieldInfo = null, sparksBeforeRelease = 0, bubbleSteps = 0;
  for (let s = 1; s <= o.steps; s++) {
    await __vfx.step(1);
    d.beforeRender();
    conc = Math.max(conc, d.kernel.activeCount);
    if (d.kernel.activeCount > 0) started = true;
    for (const inst of d._all) {
      if (inst.def.id === 'parry' && inst.slot && inst.slot.active) {
        const k = inst.spawnIndex;
        let r = par.get(k);
        if (!r) { r = { index: k, first: s, end: -1, grade: inst.grade, sparks: 0, arcs: 0, strands: 0, inkSparks: 0, debris: 0, haze: 0, flashMesh: 0, ringSlot: inst.ringSlot, emitters: 0, ink: inst.ink !== undefined }; par.set(k, r); }
        r.sparks = Math.max(r.sparks, inst.sparks.ps.particleNum);
        r.arcs = Math.max(r.arcs, inst.arcs.ps.particleNum);
        const pn = (e) => (e ? e.ps.particleNum : 0); // 拖尾丝、碎屑 low 档不建（null）
        r.strands = Math.max(r.strands, pn(inst.strands));
        r.inkSparks = Math.max(r.inkSparks, pn(inst.inkSparks));
        r.debris = Math.max(r.debris, pn(inst.debris));
        r.emitters = inst.systems.length;
        if (inst.haze.visible) r.haze++;
        if (inst.flashMesh.visible) r.flashMesh++;
        if (!inst.burst && inst.sparks.ps.particleNum > 0) sparksBeforeRelease++;
      }
      if (inst.def.id === 'shield' && inst.slot && inst.slot.active) {
        if (inst.bubble.visible) bubbleSteps++;
        shards = Math.max(shards, inst.shards.visible ? inst.shardLive : 0);
        motes = Math.max(motes, inst.motes.ps.particleNum);
        if (!shieldInfo && s >= 60) shieldInfo = inst.inspect();
      }
    }
    for (const [k, r] of par) if (r.end < 0 && !d._all.some((i) => i.def.id === 'parry' && i.spawnIndex === k && i.slot && i.slot.active)) r.end = s;
    if (started && end < 0 && d.kernel.activeCount === 0) { end = s; break; }
  }
  const insp = __vfx.demo();
  const onSurface = (insp.hits || []).map((h) => {
    if (!shieldInfo) return null;
    const c = shieldInfo.center, r = shieldInfo.radii, p = h.point;
    return +Math.abs(((p[0] - c[0]) / r.rx) ** 2 + ((p[1] - c[1]) / r.ry) ** 2 + ((p[2] - c[2]) / r.rx) ** 2 - 1).toExponential(2);
  });
  const lint = (id) => { const m = d.layerManifest(id); return m ? { lint: m.lint.map((x) => x.code), roles: [...new Set(m.layers.map((l) => l.role))] } : null; };
  return { parries: [...par.values()], hits, shards, motes, conc, end, bubbleSteps, sparksBeforeRelease, onSurface,
    demo: { grade: insp.grade, hits: insp.hits.map((h) => ({ t: h.t, slot: h.slot, flash: h.flash, grade: h.grade })), brk: insp.break, flashTimes: insp.flashTimes },
    lintParry: lint('parry'), lintShield: lint('shield'), tier: d.tier, backend: __lab.backend, bloom: !!__lab.pipeOptions().bloom,
    distortion: !!__lab.pipeOptions().distortion, active: d.kernel.activeCount, casts: __vfx.casts() };
}"""


# 逐步走完一轮（once），记每一击 hit 事件（接触时刻、顿帧建议值）、示范自报的放行系数；另读 C07 的 stopRest 与各档 hitStop
JS_D4_HITSTOPS = """async (o) => {
  const d = __lab.director;
  const C07 = await import(new URL('../code/threejs/recipes/C07-parry.js', location.href).href);
  __lab.seek(0);
  const ev = [];
  d.on('hit', (e) => { if (e.source === 'parry') ev.push({ t: +e.t.toFixed(5), hitStop: +e.hitStop.toFixed(5), role: e.role }); });
  let started = false;
  for (let s = 1; s <= o.steps; s++) {
    await __vfx.step(1);
    if (d.kernel.activeCount > 0) started = true;
    if (started && d.kernel.activeCount === 0) break;
  }
  const hits = __vfx.demo().hits.filter((h) => h.cycle === 1).map((h) => ({ t: +h.t.toFixed(5), flash: +(+h.flash).toFixed(3) }));
  return { ev, hits, stopRest: C07.PARRY_LOOK.stopRest, hitStop: { normal: C07.PARRY.grades.normal.hitStop, perfect: C07.PARRY.grades.perfect.hitStop } };
}"""


def _d4_hitstop_expect(ev: list[dict], hits: list[dict], hit_stop: float, rest: float) -> list[float]:
    """每一击的期望顿帧（ART-D4-P2）：没放行 0；第一个放行的满额；其余 min(hitStop, 离上一个放行的一击的间隔 − stopRest)，<= 0 给 0。"""
    want, last = [], None
    for e, h in zip(ev, hits):
        if h["flash"] <= 0:
            want.append(0.0)
            continue
        x = hit_stop if last is None else min(hit_stop, e["t"] - last - rest)
        last = e["t"]
        want.append(x if x > 1e-9 else 0.0)
    return want


def _d4_run_ok(r: dict, tier: str, grade: str, hitfeel: bool = True) -> tuple[bool, dict]:
    """JS_D4_RUN 的结果按档位 / 格挡档判：6 次格挡用 6 个不同的槽、hit 事件的顿帧建议值、每次格挡 1.0–1.1 s 回收、火花颗数、
    精防层按档开关（热浪只 high；拖尾丝、碎屑 med 及以上；暗火花三档；墨烟的代码已删）、格挡实例的发射器数（low 3、其余 5）、70 片碎片、
    命中点在椭球面上、同时在场 <= 4、层清单。"""
    ps = r["parries"]
    spans = [round((p["end"] - p["first"]) / 60, 4) for p in ps if p["end"] > 0]
    slots = [h["slot"] for h in r["demo"]["hits"]]
    ev = [h for h in r["hits"] if h["source"] == "parry"]
    mul = {"high": 1.0, "med": 0.6, "low": 0.3}[tier]
    want_sparks = round(D4_SPARKS[grade] * mul)
    perfect = grade == "perfect"
    layer = {
        "strands": perfect and tier in ("high", "med"),
        "debris": perfect and tier in ("high", "med"),
        "inkSparks": perfect,
        "haze": perfect and tier == "high",
    }
    got = {k: [p[k] > 0 for p in ps] for k in layer}
    facts = {
        "spans_s": spans, "slots": slots, "hitStops": [h["hitStop"] for h in ev], "roles": sorted({h["role"] for h in ev}),
        "sparks": [p["sparks"] for p in ps], "want_sparks": want_sparks, "layers_on": {k: all(v) if layer[k] else not any(v) for k, v in got.items()},
        "emitters": sorted({p.get("emitters") for p in ps}), "want_emitters": 3 if tier == "low" else 5,
    }
    ok = (len(ps) == 6 and len(spans) == 6 and all(D4_N11_WINDOW_S[0] <= s <= D4_N11_WINDOW_S[1] for s in spans)
          and len(slots) == 6 and len(set(slots)) == 6
          and len(ev) == 6 and all(abs(h["hitStop"] - D4_HITSTOP[grade]) < 1e-9 for h in ev)
          and facts["roles"] == (["perfect"] if perfect else ["block"])
          and all(abs(n - want_sparks) <= 1 for n in facts["sparks"])
          and all(facts["layers_on"].values()) and all(p["arcs"] > 0 and p["flashMesh"] > 0 and not p["ink"] for p in ps)
          and facts["emitters"] == [facts["want_emitters"]]
          and r["shards"] == 70 and r["motes"] > 0 and r["demo"]["brk"] and r["demo"]["brk"]["shards"] == 70
          and all(x is not None and x < 1e-6 for x in r["onSurface"]) and len(r["onSurface"]) == 6
          and r["conc"] <= 4 and r["end"] > 0 and r["active"] == 0 and r["casts"] == 1
          and r["lintParry"]["lint"] == [] and r["lintShield"]["lint"] == [] and len(r["lintParry"]["roles"]) >= 5 and len(r["lintShield"]["roles"]) >= 5
          and r["bloom"] == (tier != "low") and r["distortion"] == (tier != "low"))
    # 顿帧：游戏执行顿帧时（hitfeel 开）火花在顿帧结束那一步才发出，冻着的那几帧没有火花；hitfeel=off 时接触后下一步就发
    ok = ok and r["sparksBeforeRelease"] == 0
    return ok, facts


def _d4_merge_peaks(mid: dict, close: dict) -> dict:
    """中景、近景两套 overdraw 峰值 → 每档每组取层数读数大的那一套（相同取中景），并记下取自哪个机位（cam）。"""
    out: dict = {}
    for t in set(mid) | set(close):
        a, b = mid.get(t) or {}, close.get(t) or {}
        row = {}
        for name in set(a) | set(b):
            x, y = a.get(name), b.get(name)
            pick, cam = (x, "mid") if y is None or (x is not None and (x["layers"], x["max"]) >= (y["layers"], y["max"])) else (y, "close")
            row[name] = dict(pick, cam=cam)
        out[t] = row
    return out


def _d4_apply_peaks(doc: dict, peaks: dict, tier: str) -> None:
    """把合并后的 overdraw 峰值写回预算 JSON：顶层各组（tier 档）、_meta.tiers 各档各组；手机档超限清单按新读数重算。"""
    pk = peaks.get(tier) or {}
    for fx in doc["effects"]:
        if fx["id"] in pk:
            fx["overdraw_layers"] = pk[fx["id"]]["layers"]
            fx["overdraw_hot_area"] = _hot_area(pk[fx["id"]], tier)
    tiers = doc["_meta"].get("tiers") or {}
    for t, row in tiers.items():
        for fid, v in row.items():
            if isinstance(v, dict) and fid in (peaks.get(t) or {}):
                v["overdraw_layers"] = peaks[t][fid]["layers"]
                v["overdraw_hot_area"] = _hot_area(peaks[t][fid], t)
                v["overdraw_cam"] = peaks[t][fid].get("cam")
    low = tiers.get("low")
    if low and "mobile_tier" in doc["_meta"]:
        over = {fid: {k: v[k] for k in MOBILE_LIMITS if isinstance(v.get(k), (int, float)) and v[k] > MOBILE_LIMITS[k]}
                for fid, v in low.items() if isinstance(v, dict) and "draw_calls" in v}
        doc["_meta"]["mobile_tier"]["over_limit"] = {k: v for k, v in over.items() if v}


def _d4_apply_bright(doc: dict, mid: dict, close: dict, tier: str) -> dict:
    """高亮屏占比、闪光每秒峰值：中景（mid，导出时的那份 budgetJson）与近景（close）各档各组取大的写回预算 JSON（顶层按 tier 档），
    返回 { 档: { 组: { mid, close } } } 的对照表。"""
    def fx_bright(b: dict) -> dict:
        row = {fx["id"]: fx.get("bright_coverage_pct") for fx in b.get("effects", [])}
        row["scene"] = (b.get("scene") or {}).get("bright_coverage_pct")
        row["flashes"] = (b.get("_meta") or {}).get("peak_flashes_per_s")
        return row
    big = lambda x, y: y if x is None else x if y is None else max(x, y)  # noqa: E731
    table: dict = {}
    tiers = doc["_meta"].get("tiers") or {}
    for t in set(mid) | set(close):
        a, b = fx_bright(mid.get(t) or {}), fx_bright(close.get(t) or {})
        table[t] = {k: {"mid": a.get(k), "close": b.get(k)} for k in sorted(set(a) | set(b))}
        row = tiers.get(t) or {}
        for k in table[t]:
            v = big(a.get(k), b.get(k))
            if k == "flashes":
                if "peak_flashes_per_s" in row:
                    row["peak_flashes_per_s"] = v
            elif isinstance(row.get(k), dict):
                row[k]["bright_coverage_pct"] = v
                row[k]["bright_cam"] = "close" if (b.get(k) or 0) > (a.get(k) or 0) else "mid"
        if t == tier:
            for fx in doc["effects"]:
                if fx["id"] in table[t]:
                    fx["bright_coverage_pct"] = big(a.get(fx["id"]), b.get(fx["id"]))
            if isinstance(doc.get("scene"), dict) and "bright_coverage_pct" in doc["scene"]:
                doc["scene"]["bright_coverage_pct"] = big(a.get("scene"), b.get("scene"))
            if "peak_flashes_per_s" in doc["_meta"]:
                doc["_meta"]["peak_flashes_per_s"] = big(a.get("flashes"), b.get("flashes"))
    return table


def run_d4(lab: "Lab", page, have: list[str], primary: str | None, fq, method: str, results: list[dict], guarded, args, out: dict) -> None:
    """D4 的浏览器检查：加载、三档 × 两档格挡的红线（高亮 <= 8%）、结构与节奏、N / P 键、确定性与全段金标、两种后端对照；
    --d4-budget-out 时另导出预算 JSON（精防档：两档里层数最多、最亮的那一档）。"""
    if not primary:
        results.append(check("13-d4", None, method, reason="没有可用后端"))
        return
    for be in have:
        def load(be=be):
            info_ = lab.open(f"fx=D4&tier=high&meter=full&seed=1{fq(be)}")
            page.wait_for_timeout(1200)
            actual = page.evaluate("() => __vfx.actual()")
            ok = actual["demo"] == "D4" and actual["cam"] is None and info_["backend"] == ("WebGPU" if be == "webgpu" else "WebGL2") and not lab.console
            results.append(check(f"13-d4-load-{be}", ok, method, backend=info_["backend"], demo=actual["demo"], cam=actual["cam"], console=list(lab.console)))
        guarded(f"13-d4-load-{be}", load)

    budgets, budgets_close, overdraw, overdraw_close, readings, readings_close = {}, {}, {}, {}, {}, {}
    readings_extra: dict = {tag.strip("-"): {} for tag, _ in D4_EXTRA_CAMS}
    for tier in ("high", "med", "low"):
        for grade in ("normal", "perfect"):
            def tiers(tier=tier, grade=grade):
                # 高亮、闪光中景（页面默认机位）、近景（&cam=close）各量一遍（ART-D4-FIX3：原来只量中景）；预算取两者里大的
                for cam, tag, store, bstore in (("", "", readings, budgets), ("&cam=close", "-close", readings_close, budgets_close)):
                    lab.open(f"fx=D4&tier={tier}&meter=full&seed=1&grade={grade}{cam}{fq(primary)}")
                    r = page.evaluate(JS_WAIT_SIM, D4_CYCLE_SIM_S)
                    ok = (r["peakBrightPct"] <= D4_BRIGHT_LIMIT_PCT and r["peakFlashesPerS"] <= RED["flashes_per_s"]
                          and r["alarms"] == 0 and r["meterSamples"] > 0 and r["peakParticles"] > 0 and not lab.console)
                    store[f"{tier}-{grade}"] = {"peakBrightPct": r["peakBrightPct"], "peakFlashesPerS": r["peakFlashesPerS"], "alarms": r["alarms"], "peakParticles": r["peakParticles"]}
                    results.append(check(f"13-d4-tier-{tier}-{grade}{tag}", ok, method, bright_limit_pct=D4_BRIGHT_LIMIT_PCT, console=list(lab.console), **r))
                    if args.d4_budget_out and grade == "perfect":
                        bstore[tier] = page.evaluate("() => __lab.budgetJson()")
                # 连挡近景、正午近景（ART-D4-FIX4）：同一套红线，读数另记（不进预算的组读数）
                for tag, q in D4_EXTRA_CAMS:
                    lab.open(f"fx=D4&tier={tier}&meter=full&seed=1&grade={grade}{q}{fq(primary)}")
                    r = page.evaluate(JS_WAIT_SIM, D4_CYCLE_SIM_S)
                    ok = (r["peakBrightPct"] <= D4_BRIGHT_LIMIT_PCT and r["peakFlashesPerS"] <= RED["flashes_per_s"]
                          and r["alarms"] == 0 and r["meterSamples"] > 0 and r["peakParticles"] > 0 and not lab.console)
                    readings_extra[tag.strip("-")][f"{tier}-{grade}"] = {"peakBrightPct": r["peakBrightPct"], "peakFlashesPerS": r["peakFlashesPerS"], "alarms": r["alarms"]}
                    results.append(check(f"13-d4-tier-{tier}-{grade}{tag}", ok, method, bright_limit_pct=D4_BRIGHT_LIMIT_PCT, console=list(lab.console), **r))
                if args.d4_budget_out and grade == "perfect":
                    # overdraw 中景（页面默认机位）、近景（?cam=close）各量一遍；预算取两者里大的那个（ART-D4-FIX）
                    for cam, store in (("", overdraw), ("&cam=close", overdraw_close)):
                        lab.open(f"fx=D4&tier={tier}&seed=1&grade=perfect&meter=overdraw&paused=1&once=1&evidence=1&hud=0{cam}{fq(primary)}")
                        g = page.evaluate(JS_OVERDRAW_GPU, {"every": 1, "maxStep": 600})
                        if g.get("available"):
                            pk = overdraw_peaks(g["frames"])
                            g["breakdown"] = page.evaluate(JS_OVERDRAW_BREAKDOWN, {k: v["step"] for k, v in pk.items() if k != "scene"})
                        store[tier] = g
            guarded(f"13-d4-tier-{tier}-{grade}", tiers)

    # 各种格挡节奏 × 背景的近景闪光（ART-D4-FIX5，见 D4_FLASH_RHYTHMS）：high 档精防，每种节奏换种子量，闪光 <= 3 次/秒、全屏警报 0
    readings_rhythm: dict = {}
    for tag, q, seeds in D4_FLASH_RHYTHMS:
        for seed in seeds:
            def rhythm(tag=tag, q=q, seed=seed):
                lab.open(f"fx=D4&tier=high&meter=full&seed={seed}&grade=perfect&cam=close{q}{fq(primary)}")
                r = page.evaluate(JS_WAIT_SIM, D4_CYCLE_SIM_S)
                # 页面实际用的种子和格挡间隔读回来核对（ART-D4-FIX6：复审的探针 URL 里 seed= 写了两次，lab.js 取第一个，换种子没生效）
                act = page.evaluate("() => ({ seed: __lab.director.seed, hits: __vfx.demo().hits.filter((h) => h.cycle === 1).map((h) => +h.t.toFixed(4)) })")
                want_gap = float(q.split("vgap=")[1].split("&")[0]) if "vgap=" in q else 0.1 if "volley=1" in q else 0.4
                gaps = [b - a for a, b in zip(act["hits"], act["hits"][1:])]
                seed_ok = act["seed"] == seed and len(act["hits"]) == 6 and all(abs(g - want_gap) <= 1 / 60 + 1e-6 for g in gaps)
                ok = (r["peakFlashesPerS"] <= RED["flashes_per_s"] and r["alarms"] == 0 and r["meterSamples"] > 0 and not lab.console
                      and seed_ok)
                bright = tag in D4_RHYTHM_BRIGHT  # 正午连挡另判高亮（ART-D4-FIX6）
                if bright:
                    ok = ok and r["peakBrightPct"] <= D4_BRIGHT_LIMIT_PCT
                readings_rhythm[f"{tag}-s{seed}"] = {"peakFlashesPerS": r["peakFlashesPerS"], "peakBrightPct": r["peakBrightPct"], "alarms": r["alarms"],
                                                     "seed_actual": act["seed"], "hit_times": act["hits"]}
                results.append(check(f"13-d4-rhythm-{tag}-s{seed}", ok, method, console=list(lab.console), seedActual=act["seed"], hitTimes=act["hits"],
                                     wantGap=want_gap,
                                     **({"bright_limit_pct": D4_BRIGHT_LIMIT_PCT} if bright else {}), **r))
            guarded(f"13-d4-rhythm-{tag}-s{seed}", rhythm)

    # 顿帧压进间隔（ART-D4-P2，见 D4_HITSTOP_GAPS）：放行的每一击顿帧 = 期望值（_d4_hitstop_expect），间隔 > stopRest 的不能是 0
    for tag, grade, gap in D4_HITSTOP_GAPS:
        def hitstops(tag=tag, grade=grade, gap=gap):
            lab.open(f"fx=D4&tier=high&grade={grade}&seed=1&paused=1&once=1&evidence=1&hud=0&meter=off&vgap={gap}{fq(primary)}")
            r = page.evaluate(JS_D4_HITSTOPS, {"steps": 330})
            H, rest = r["hitStop"][grade], r["stopRest"]
            ev, hits = r["ev"], r["hits"]
            want = _d4_hitstop_expect(ev, hits, H, rest)
            got = [e["hitStop"] for e in ev]
            gaps = [round(b["t"] - a["t"], 4) for a, b in zip(ev, ev[1:])]
            granted = [h["flash"] > 0 for h in hits]
            nonzero = all(g > 0 for g, ok_ in zip(got, granted) if ok_)
            ok = (len(ev) == 6 and len(hits) == 6 and all(abs(a["t"] - b["t"]) < 1e-4 for a, b in zip(ev, hits))
                  and all(abs(g - w) < 1e-4 for g, w in zip(got, want)) and nonzero and sum(granted) >= 3
                  and all(abs(x - gap) <= 1 / 60 + 1e-6 for x in gaps) and not lab.console)
            if gap >= 0.25 or grade == "normal":  # 间隔够 hitStop + stopRest：放行的每一击满额
                ok = ok and all(abs(g - H) < 1e-4 for g, ok_ in zip(got, granted) if ok_)
            out.setdefault("d4_hitstops", {})[tag] = {"hitStopsMs": [round(g * 1000, 1) for g in got], "granted": granted, "gaps": gaps}
            results.append(check(f"13-d4-hitstop-{tag}", ok, method, hitStopsMs=[round(g * 1000, 1) for g in got], wantMs=[round(w * 1000, 1) for w in want],
                                 granted=granted, gaps=gaps, stopRest=rest, hitStop=H, console=list(lab.console)))
        guarded(f"13-d4-hitstop-{tag}", hitstops)

    # 结构与节奏（见 _d4_run_ok）：high 两档、med / low 精防，另跑一次 hitfeel=off（游戏不执行顿帧：火花接触后下一步就发）
    runs: dict = {}
    for tag, tier, grade, extra in (("high-normal", "high", "normal", ""), ("high-perfect", "high", "perfect", ""), ("med-perfect", "med", "perfect", ""),
                                   ("low-perfect", "low", "perfect", ""), ("high-normal-nohitfeel", "high", "normal", "&hitfeel=off")):
        def structure(tag=tag, tier=tier, grade=grade, extra=extra):
            lab.open(f"fx=D4&tier={tier}&grade={grade}&seed=1&paused=1&once=1&evidence=1&hud=0&meter=off{extra}{fq(primary)}")
            r = page.evaluate(JS_D4_RUN, {"steps": 330})
            runs[tag] = r
            ok, facts = _d4_run_ok(r, tier, grade)
            if extra:  # 不执行顿帧：火花在接触后 1 步内发出（每次格挡的火花出生步 - 出场步 <= 1 由 sparksBeforeRelease == 0 与火花颗数一起保证）
                ok = ok and all(p["sparks"] > 0 for p in r["parries"])
            results.append(check(f"13-d4-run-{tag}", ok, method, console=list(lab.console), facts=facts,
                                 **{k: v for k, v in r.items() if k not in ("parries", "hits")}, parries=r["parries"], hit_events=r["hits"]))
        guarded(f"13-d4-run-{tag}", structure)

    # 正午中景普通档的受击波纹读得出（ART-D4-FIX3 P1，ART-D4-FIX4 换参照帧，量法见 d4_ripple_probe.py；ART-D4-FIX6 起藏掉格挡闪光面片、热浪再量）：
    # 正午不低于暗场；暗场普通档不变弱、不变脏。
    # 只在 WebGPU 下判（门槛按 WebGPU 截图定）
    def ripple():
        lab.console.clear()
        cases = ("noon-normal", "dark-normal", "noon-perfect", "dark-perfect")
        # 带闪光的原量法只记不判（ART-D4-FIX6：闪光在顿帧里定格，见 D4_RIPPLE_DARK 上面的注释）；门槛用藏掉格挡闪光面片、热浪的读数
        out["d4_ripple_with_flash"] = {c: _d4_ripple_case(page, lab.base, c, fq(primary), False) for c in cases}
        got = {c: _d4_ripple_case(page, lab.base, c, fq(primary), True) for c in cases}
        out["d4_ripple"] = got
        if got["noon-normal"]["backend"] != "WebGPU":
            results.append(check("13-d4-noon-ripple", None, method, reason="主后端不是 WebGPU，跳过（门槛按 WebGPU 截图定）", got=got))
            return
        n, dk = got["noon-normal"], got["dark-normal"]
        np_, dp = got["noon-perfect"], got["dark-perfect"]
        tail = n["tail"]
        k = D4_RIPPLE_PERFECT_RATIO
        # 带闪光的正午精防不回退（ART-D4-P2，见 D4_RIPPLE_NOON_PERFECT_FLASH）
        wf = out["d4_ripple_with_flash"]["noon-perfect"]
        keep = {m: round(D4_RIPPLE_NOON_PERFECT_FLASH[m] * D4_RIPPLE_NOON_PERFECT_FLASH_KEEP, 2) for m in ("changed", "inc")}
        flash_keep_ok = wf["changed"] >= keep["changed"] and wf["inc"] >= keep["inc"]
        ok = (flash_keep_ok and n["changed"] >= dk["changed"] and n["inc"] >= dk["inc"]
              and np_["changed"] >= k * dp["changed"] and np_["inc"] >= k * dp["inc"]
              and tail["changed"] <= D4_RIPPLE_TAIL["changed"] * n["changed"] and tail["inc"] <= D4_RIPPLE_TAIL["inc"] * n["inc"]
              and dk["changed"] >= D4_RIPPLE_DARK["changed"] and dk["inc"] >= D4_RIPPLE_DARK["inc"] and dk["darker"] <= D4_RIPPLE_DARK["darker"]
              and all(g["flashHidden"] for g in got.values()) and not lab.console)
        results.append(check("13-d4-noon-ripple", ok, method, got=got, withFlash=out["d4_ripple_with_flash"],
                             rule="格挡闪光面片、热浪藏起来量（ART-D4-FIX6）：noon >= dark（changed、inc）；noon tail <= hit × tail_ratio；"
                                  "noon-perfect >= dark-perfect × perfect_ratio（changed、inc）；withFlash 只记不判，"
                                  "只有 withFlash 的 noon-perfect 另有不回退的下限 noon_perfect_flash_floor（ART-D4-P2）",
                             noon_perfect_flash_floor=keep, noon_perfect_flash=dict(changed=wf["changed"], inc=wf["inc"]),
                             tail_ratio=D4_RIPPLE_TAIL, perfect_ratio=D4_RIPPLE_PERFECT_RATIO, dark_floor=D4_RIPPLE_DARK, console=list(lab.console)))
    guarded("13-d4-noon-ripple", ripple)

    # 藏闪光面片的开关只在量波纹那几页里生效（ART-D4-FIX6）：1. 每一页量完都卸掉了（removed 且 clean）；2. 最后量的那一页卸完后原型上没有开关；
    # 3. 换一页（金标和其余各项同样走 lab.open 换页）seek 到普通档首击后 0.05 s：原型上没有开关，场上格挡的闪光面片可见
    def ripple_scope():
        got = out.get("d4_ripple") or {}
        restored = {c: g.get("flashRestored") for c, g in got.items()}
        same_page = page.evaluate(JS_D4_PARRY_FLASH_STATE)
        lab.open(D4_QS + "&t=0.6" + fq(primary))
        fresh = page.evaluate(JS_D4_PARRY_FLASH_STATE)
        ok = (len(restored) == 4 and all(r and r["removed"] and r["clean"] for r in restored.values())
              and not same_page["flag"] and not fresh["flag"] and fresh["parries"] >= 1 and fresh["visible"] >= 1 and not lab.console)
        results.append(check("13-d4-ripple-hide-scope", ok, method, restored=restored, samePage=same_page, freshPage=fresh, console=list(lab.console)))
    guarded("13-d4-ripple-hide-scope", ripple_scope)

    # N / P 键：切换格挡档（从下一击起生效），和 ?grade= 同一个开关
    def keys():
        lab.open(f"fx=D4&tier=high&seed=1&paused=1&once=1&evidence=1&hud=0&meter=off{fq(primary)}")
        g0 = page.evaluate("() => __vfx.demo().grade")
        page.locator("#view canvas").click()
        page.keyboard.press("p")
        g1 = page.evaluate("() => __vfx.demo().grade")
        page.evaluate("async () => { __lab.seek(0); await __vfx.step(40); }")  # 0.67 s：只过了第一击（0.55 s）
        h1 = page.evaluate("() => __vfx.demo().hits.map((h) => h.grade)")
        page.keyboard.press("n")
        g2 = page.evaluate("() => __vfx.demo().grade")
        ok = g0 == "normal" and g1 == "perfect" and h1 == ["perfect"] and g2 == "normal" and not lab.console
        results.append(check("13-d4-keys", ok, method, before=g0, afterP=g1, hitsAfterP=h1, afterN=g2, console=list(lab.console)))
    guarded("13-d4-keys", keys)

    # 确定性 + 全段金标（普通档 5 个时刻 + 精防档 2 个时刻）：同一页 seek 两遍、换一页再来一遍，哈希都相同；WebGPU 下对照金标
    def det():
        lab.open(D4_QS + fq(primary))
        a = page.evaluate(JS_D4_SEEK_CAPTURE, {"ts": list(D4_GOLDEN_TIMES), "prefix": "d4-"})
        b = page.evaluate(JS_D4_SEEK_CAPTURE, {"ts": list(D4_GOLDEN_TIMES), "prefix": "d4-"})
        lab.open(D4_QS + fq(primary) + "&r=2")
        c = page.evaluate(JS_D4_SEEK_CAPTURE, {"ts": list(D4_GOLDEN_TIMES), "prefix": "d4-"})
        lab.open(D4_QS + f"&t={D4_GOLDEN_TIMES[2]}" + fq(primary))
        d = lab.capture("d4-load")
        lab.open(D4_QS_PERFECT + fq(primary))
        p = page.evaluate(JS_D4_SEEK_CAPTURE, {"ts": list(D4_GOLDEN_PERFECT_TIMES), "prefix": "d4-p-"})
        ha, hb, hc = [x["hash"] for x in a], [x["hash"] for x in b], [x["hash"] for x in c]
        ok = ha == hb == hc and d["hash"] == ha[2] and len(set(ha)) == len(ha) and not lab.console
        # 同一时刻普通 / 精防两档的读回不同（精防的星芒、火花、波纹都不一样）
        same_t = {x["t"]: x["hash"] for x in a}
        ok = ok and all(same_t.get(x["t"]) != x["hash"] for x in p if x["t"] in same_t)
        results.append(check("13-d4-determinism", ok, method, backend=a[0]["backend"], seekA=ha, seekB=hb, reload=hc, loadAtT=d["hash"],
                             perfect=[x["hash"] for x in p], console=list(lab.console)))
        out["d4_frames"] = {str(x["t"]): [x["hash"], x["brightPct"]] for x in a}
        out["d4_frames_perfect"] = {str(x["t"]): [x["hash"], x["brightPct"]] for x in p}
        if a[0]["backend"] == "WebGPU":
            got = {str(x["t"]): (x["hash"], float(x["brightPct"])) for x in a}
            gotp = {str(x["t"]): (x["hash"], float(x["brightPct"])) for x in p}
            good = (bool(D4_GOLDEN) and all(k in got and got[k][0] == v[0] and abs(got[k][1] - v[1]) < 5e-5 for k, v in D4_GOLDEN.items())
                    and len(D4_GOLDEN) == len(D4_GOLDEN_TIMES)
                    and bool(D4_GOLDEN_PERFECT) and all(k in gotp and gotp[k][0] == v[0] and abs(gotp[k][1] - v[1]) < 5e-5 for k, v in D4_GOLDEN_PERFECT.items())
                    and len(D4_GOLDEN_PERFECT) == len(D4_GOLDEN_PERFECT_TIMES))
            results.append(check("13-d4-golden", good, method, backend="WebGPU", got={k: list(v) for k, v in got.items()}, golden={k: list(v) for k, v in D4_GOLDEN.items()},
                                 gotPerfect={k: list(v) for k, v in gotp.items()}, goldenPerfect={k: list(v) for k, v in D4_GOLDEN_PERFECT.items()}))
        else:
            results.append(check("13-d4-golden", None, method, backend=a[0]["backend"], reason="主后端不是 WebGPU，跳过 D4 全段金标对照"))
    guarded("13-d4-determinism", det)

    # 确定性那几张截取只用了哈希，先删掉腾出配额（见 JS_DROP_CAPS）
    guarded("13-d4-drop-caps", lambda: page.evaluate(JS_DROP_CAPS, "d4-"))
    if "webgpu" in have and "webgl" in have:
        for t in D4_PARITY_TIMES:
            def parity(t=t):
                lab.open(D4_QS + f"&t={t}")
                ga = lab.capture(f"d4-par-gpu-{t}")
                lab.open(D4_QS + f"&t={t}&forceWebGL=1")
                gb = lab.capture(f"d4-par-gl-{t}")
                c = lab.compare(f"d4-par-gpu-{t}", f"d4-par-gl-{t}")
                page.evaluate(JS_DROP_CAPS, "d4-par-")
                store = [x.get("storeError") for x in (ga, gb) if x.get("storeError")]
                ok = "error" not in c and c["meanAbsDiff"] <= RED["parity_mad"] and c["brightPctDiff"] <= RED["parity_bright_pp"]
                results.append(check(f"13-d4-parity-t{t}", ok, method, compare=c, **({"storeError": store} if store else {})))
            guarded(f"13-d4-parity-t{t}", parity)
    else:
        results.append(check("13-d4-parity", None, method, reason="需要两种后端都可用"))

    if args.d4_budget_out and len(budgets) == 3:
        by = (f"python tests/browser/lab_check.py --d4-budget-out，{time.strftime('%Y-%m-%d')}，{method}，"
              f"?fx=D4&tier=high|med|low&grade=perfect&meter=full&seed=1{fq(primary)}，每档一轮完整（模拟 {D4_CYCLE_SIM_S} s）；"
              f"overdraw：?grade=perfect&meter=overdraw&paused=1&once=1&evidence=1 按固定步逐步量")
        by += "；中景（默认机位）与近景（&cam=close）各量一遍，overdraw_layers、高亮屏占比、闪光都取两者里大的"
        doc = d1_budget(budgets, overdraw, by, "high", D4_MOBILE_NOTE)
        peaks_mid = {t: overdraw_peaks(o["frames"]) for t, o in overdraw.items() if o and o.get("available") and o.get("frames")}
        peaks_close = {t: overdraw_peaks(o["frames"]) for t, o in overdraw_close.items() if o and o.get("available") and o.get("frames")}
        peaks = _d4_merge_peaks(peaks_mid, peaks_close)
        _d4_apply_peaks(doc, peaks, "high")
        bright_by_cam = _d4_apply_bright(doc, budgets, budgets_close, "high")
        doc["_meta"]["d4"] = {
            "grade": "perfect",
            "grade_note": "预算按精防档导出（两档里层数最多、最亮：多拖尾丝、暗火花、碎屑、热浪，火花 105）；普通档的三档红线读数在 readings",
            "readings": readings,
            "readings_close": readings_close,
            "readings_volley_close": readings_extra.get("volley-close"),
            "readings_noon_close": readings_extra.get("noon-close"),
            "readings_noon_volley_close": readings_extra.get("noon-volley-close"),
            "readings_rhythm_close": readings_rhythm,
            "rhythm_note": ("ART-D4-FIX5 起、ART-D4-FIX6 扩成扫描：各种格挡节奏 × 背景的近景闪光（high 档精防，?vgap= 按间隔排 6 下：间隔 0.15–0.4 s "
                            "每 0.05 s 一档另加 0.27 s，0.4 s 即常规节奏；暗场、正午各一遍，种子 1 / 2 / 3；另加正午连挡种子 1 / 2 / 3），闪光 <= 3 次/秒、"
                            "全屏警报 0，正午连挡另要高亮 <= 8%；正午连挡近景另在三档 × 两档里量（readings_noon_volley_close）"),
            "extra_note": ("ART-D4-FIX4：连挡近景（?volley=1&cam=close，6 下挤在 0.6 s 里，第 4 击起不放行闪光，护盾上的白热、结晶跟着放行系数走）"
                           "与正午近景（&bg=noon&cam=close）同一套红线（高亮 <= 8%、闪光 <= 3 次/秒、全屏警报 0），三档 × 两档各量一遍；不进组读数"),
            "bright_flash_by_cam": bright_by_cam,
            "bright_flash_note": ("高亮屏占比、闪光（每秒峰值）中景（页面默认机位）与近景（&cam=close）各量一遍（ART-D4-FIX3），各组与整体取两者里大的；"
                                  "low 档闪光读数 0 的原因：没有 bloom，且 low 档不画贴地冲击环（ringOn），格挡的星芒、闪光圈和碎裂那一下照常走 "
                                  "requestFlash，但亮度跳变的面积到不了闪光计的门槛（18 × 14 块里同时跳变的块数）"),
            "bright_limit_pct": D4_BRIGHT_LIMIT_PCT,
            "bright_note": "设计书 §3.2 D4 行的期望读数：高亮峰值 <= 8%；bright_coverage_pct 是整段（bright: 'all'）峰值",
            "n11_window_s": list(D4_N11_WINDOW_S),
            "timing": {k: {"parry_spans_s": [round((p["end"] - p["first"]) / 60, 4) for p in v["parries"] if p["end"] > 0], "end_step": v["end"],
                           "slots": [h["slot"] for h in v["demo"]["hits"]], "peak_concurrent": v["conc"]} for k, v in runs.items()},
            "timing_note": "每次格挡一个实例（C07），接触帧出场、1.05 s 回收（N11 模板 1.0–1.1 s）；6 次格挡依次放进护盾受击环形缓冲的 6 个槽；护盾 3.15 s 收场、过载 0.22 s 后碎成 70 片",
            "scene_overdraw_layers": {t: (p.get("scene") or {}).get("layers") for t, p in peaks.items()},
            "scene_overdraw_note": ("两个特效组（D4-block 格挡、D4-shield 护盾）一起画时整体的层数读数（同一口径，中景与近景取大的）；预算按组判，"
                                    "整体要比本档上限至少低 1 层（ART-D4-FIX：原来 5 / 4 / 3 正好压在上限上）"),
            "overdraw_by_cam": {t: {name: {"mid": (peaks_mid.get(t) or {}).get(name, {}).get("layers"), "close": (peaks_close.get(t) or {}).get(name, {}).get("layers")}
                                    for name in sorted(set((peaks_mid.get(t) or {}).keys()) | set((peaks_close.get(t) or {}).keys()))}
                                for t in ("high", "med", "low")},
            "overdraw_close": {t: {name: _od_row(v, t) for name, v in p.items()} for t, p in peaks_close.items()},
            "overdraw_close_breakdown": {t: (o or {}).get("breakdown") for t, o in overdraw_close.items()},
            "flash_note": "闪光 = 每次格挡接触帧 1 次（0.4 s 一下）+ 护盾碎裂 1 次（收场后 0.22 s），都过 Director 限流（1 秒内第 4 次起不放行）；flash_times_ms 是第一轮实际放行的时刻",
            "post_passes": {t: [fx.get("post_passes") for fx in b.get("effects", [])] for t, b in budgets.items()},
            "budget_note": ("post_passes 按「项」算：管线里打开的全屏 pass（pipe.passCount：扰动采样、选择性 bloom 各 1 项），记在护盾组上；low 档两样都没有。"
                            "draw_calls 只数特效；被护住的木桩是场景物体，不算特效的 draw call"),
        }
        shape = {}
        for t, b in budgets.items():
            fx = {e["id"]: e for e in b.get("effects", [])}
            shape[t] = {
                "draw_calls": {k: (v.get("draw_calls"), v.get("draw_calls_max")) for k, v in fx.items()},
                "bright": max([(v.get("bright_coverage_pct") or 0) for v in fx.values()]
                              + [(v.get("bright_coverage_pct") or 0) for v in (budgets_close.get(t) or {}).get("effects", [])]) if fx else None,
                "overdraw": {k: (peaks.get(t) or {}).get(k, {}).get("layers") for k in fx},
                "scene_overdraw": (peaks.get(t) or {}).get("scene", {}).get("layers"),
                "block_duration_ms": (fx.get("D4-block") or {}).get("duration_ms"),
                "concurrent": b["scene"].get("peak_concurrent_effects"),
                "post_passes": [v.get("post_passes") for v in fx.values()],
            }
        lim = PC_OVERDRAW_LIMITS
        shape_ok = (all(all(dc is not None and mx is not None and dc <= mx for dc, mx in v["draw_calls"].values()) for v in shape.values())
                    and all(v["bright"] is not None and v["bright"] <= D4_BRIGHT_LIMIT_PCT for v in shape.values())
                    and all(all(x is not None and x <= lim[t] for x in v["overdraw"].values()) for t, v in shape.items())
                    and all(v["scene_overdraw"] is not None and v["scene_overdraw"] <= lim[t] - 1 for t, v in shape.items())
                    and len(peaks_close) == 3 and len(peaks_mid) == 3 and len(budgets_close) == 3
                    and all(v["block_duration_ms"] is not None and D4_N11_WINDOW_S[0] * 1000 <= v["block_duration_ms"] <= D4_N11_WINDOW_S[1] * 1000 for v in shape.values())
                    and all(v["concurrent"] is not None and v["concurrent"] <= 4 for v in shape.values())
                    and shape["high"]["post_passes"] == [0, 2] and shape["med"]["post_passes"] == [0, 2] and shape["low"]["post_passes"] == [0, 0])
        results.append(check("13-d4-budget-shape", shape_ok, method, limits=lim, **shape))
        Path(args.d4_budget_out).write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
        out["d4_budget_out"] = args.d4_budget_out


# ---------------------------------------------------------------------------
# D5「落地冲击波」（ART-D5）：M13 贴地冲击环 + C09 地裂 + M15 凹坑 / 落尘 + K01 扬尘 / 砂砾 + 碎石 + P04 屏幕冲击波（并进输出 shader）
# ---------------------------------------------------------------------------
D5_QS = "fx=D5&seed=7&paused=1&hud=0"
D5_CYCLE_SIM_S = 4.3  # 一轮（4.1 s）多一点：0.3 s 出场、0.54 s 落地、3.9 s 回收
D5_WAVE_LIMIT = 0.06  # 设计书 §3.2 D5 行：扭曲幅度 <= 0.06（屏高单位）
D5_WINDOWS = {"N1": (0.15, 0.9), "N3": (2.0, 3.4), "N13": (3.0, 6.0)}  # vfx-matrix N1 / N3 / N13 的时长模板（秒）
D5_EMITTERS = {"high": 3, "med": 3, "low": 1}
D5_MOBILE_NOTE = ("手机用 low 档（没有 bloom；P04 屏幕冲击波照开（并进输出 shader）；不出扬尘（两个发射器 low 档不建）、不画竖直尘冠；"
                  "砂砾约三成、碎石 6 块、地裂数据贴图 128；只剩砂砾 1 个发射器）。")
# 全段金标（WebGPU，?fx=D5&seed=7&paused=1&hud=0，__lab.seek 到各时刻读回）：落地前阴影 / 落地后环与冲击波 / 环扩到大半、扬尘 / 碎石落地 / 地裂淡出中。
# 画面有意改动时重录并在这里写明原因。
# ART-D5-FIX 重录（0.5 不变）：P04 波心跟着环前沿、逐像素防折叠 + 精确地面单应；环 width1 0.09 → 0.26 m 且边收细边淡；
# 尘团加侵蚀 / 四档明暗 / 往上翻滚；尘冠按视角衰减；落尘斑阈值放软。改前：0.62 734936f8 / 0.0570、0.75 31ca123f / 0.1058、1.2 d901c9d0、2.6 70201f26
# ART-D5-FIX2 重录（0.5、2.6 不变）：尘冠只画后半圈内壁（前壁不再挡木桩脚）、筒高 0.8；外推尘团放大 0.62–0.92 m、速度 2.8–6.6 m/s。
# 改前：0.62 fae3e2d8 / 0.1275、0.75 492ca727 / 0.2116、1.2 dae05435
D5_GOLDEN_TIMES = (0.5, 0.62, 0.75, 1.2, 2.6)
D5_GOLDEN: dict[str, tuple[str, float]] = {
    "0.5": ("1c94e603", 0.0), "0.62": ("4e999533", 0.3309), "0.75": ("8698d5b8", 0.3445), "1.2": ("88ea0a30", 0.0), "2.6": ("017454e8", 0.0),
}
D5_PARITY_TIMES = (0.62, 1.2)
# P04 实测（ART-D5-FIX P1，量法见 tests/browser/d5_wave_probe.py 与 p2-notes §14）：坐标码面片读出输出 shader 实际推开的像素。
# 门槛：不折叠（映射 p → s(p) 的雅可比行列式处处 > 0：det <= 0 的像素 0 个、最小值 > 0.15）；量法自检（标定帧反解）99.9 分位 <= 2.0 px；
# 推开量中景 >= 5 px、近景 >= 10 px（确实有波、读得出）且 <= 0.06 屏高；波峰离环前沿 <= 0.15 m（各时刻 16 个方向的中位数取最大）。
# high 档中景 / 近景量全部时刻；med / low 只量三个时刻（输出 shader 三档相同，量它们是为了预算 JSON 的逐档读数是实测）
# ART-D5-FIX2：推开量下限按机位分开（中景 >= 5 px、近景 >= 10 px，原来两档都只要 1.5 px，太松）；自检门槛 2.0 px。
D5_PROBE = {"det_min": 0.15, "self_px": 2.0, "min_px": {"mid": 5.0, "close": 10.0}, "max_h": 0.06, "front_m": 0.15}
D5_PROBE_SHORT = (0.5733, 0.6233, 0.74)

# 结构与节奏：从 0 逐步走完一轮（once），记出场 / 落地 / 回收步号、hit 事件、各系统峰值、碎石块数、尘冠画了几步、冲击波读数、层清单
JS_D5_RUN = """async (o) => {
  const d = __lab.director;
  __lab.seek(0);
  const hits = [];
  d.on('hit', (e) => hits.push({ t: +e.t.toFixed(4), role: e.role, hitStop: e.hitStop, shake: +e.shake.toFixed(4), power: e.power, source: e.source }));
  let first = -1, land = -1, end = -1, conc = 0, crownSteps = 0, wavePeak = 0, rocks = 0, emitters = -1, info = null, ringEnd = -1;
  const peak = { grit: 0, dustRing: 0, dustPlume: 0 };
  for (let s = 1; s <= o.steps; s++) {
    await __vfx.step(1);
    d.beforeRender();
    conc = Math.max(conc, d.kernel.activeCount);
    for (const inst of d._all) {
      if (inst.def.id !== 'slam' || !inst.slot || !inst.slot.active) continue;
      if (first < 0) first = s;
      if (land < 0 && inst.landed) land = s;
      emitters = inst.systems.length;
      if (inst.crown.visible) crownSteps++;
      if (inst.landed && ringEnd < 0 && inst.U.ringA.value === 0) ringEnd = s;
      rocks = Math.max(rocks, inst.rocks.count);
      for (const k of Object.keys(peak)) peak[k] = Math.max(peak[k], inst[k] ? inst[k].ps.particleNum : 0);
      wavePeak = Math.max(wavePeak, inst.wavePeak);
      if (!info && inst.landed) info = inst.inspect();
    }
    if (first > 0 && end < 0 && d.kernel.activeCount === 0) { end = s; break; }
  }
  const lint = (id) => { const m = d.layerManifest(id); return m ? { lint: m.lint.map((x) => x.code), roles: [...new Set(m.layers.map((l) => l.role))] } : null; };
  const demo = __vfx.demo();
  const hitsRun = hits.slice(), activeRun = d.kernel.activeCount, castsRun = __vfx.casts();
  // 管线里真的写进了冲击波：seek 到落地后 0.08 s（重放会再发一次 hit，不计），等两帧渲染，读输出 shader 的槽幅度
  __lab.seek(o.waveAt);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const amps = __lab.screenWaveAmps();
  return { first, land, end, conc, crownSteps, wavePeak, rocks, emitters, peak, hits: hitsRun, info, ringEnd, amps,
    landings: demo.landings, waveMax: demo.waveMax, lintSlam: lint('slam'), tier: d.tier, backend: __lab.backend,
    bloom: !!__lab.pipeOptions().bloom, screenWave: !!__lab.pipeOptions().screenWave, active: activeRun, casts: castsRun };
}"""


def _d5_run_ok(r: dict, tier: str) -> tuple[bool, dict]:
    """JS_D5_RUN 的结果按档位判：一次 hit（role slam、顿帧 0.07）、落地前 0.24 s 出场、落地后 3.36 s 回收（N3 2–3.4 s；地裂 N13 3–6 s）、
    环 0.42 s（N1 0.15–0.9 s）、发射器数（high / med 3、low 1）、low 不出扬尘也不画尘冠、碎石块数、冲击波峰值 <= 0.06 且三档都写进了输出 shader、
    地裂 4–7 条、落点偏移 <= 0.35 m、层清单无问题。"""
    T = {"high": 14, "med": 10, "low": 6}
    ev = [h for h in r["hits"] if h["source"] == "slam"]
    lead = (r["land"] - r["first"]) / 60 if r["land"] > 0 and r["first"] > 0 else None
    after = (r["end"] - r["land"]) / 60 if r["end"] > 0 and r["land"] > 0 else None
    ring = (r["ringEnd"] - r["land"]) / 60 if r["ringEnd"] > 0 and r["land"] > 0 else None
    off = [math.hypot(*x["offset"]) for x in (r.get("landings") or [])]
    facts = {"lead_s": lead, "after_land_s": after, "ring_s": ring, "emitters": r["emitters"], "want_emitters": D5_EMITTERS[tier],
             "rocks": r["rocks"], "want_rocks": T[tier], "peak": r["peak"], "crownSteps": r["crownSteps"], "wavePeak": r["wavePeak"],
             "amps": r["amps"], "cracks": (r.get("info") or {}).get("cracks"), "offsets": off}
    dust_on = tier != "low"
    ok = (len(ev) == 1 and ev[0]["role"] == "slam" and abs(ev[0]["hitStop"] - 0.07) < 1e-9
          and lead is not None and abs(lead - 0.24) <= 1 / 60 + 1e-9
          and after is not None and D5_WINDOWS["N3"][0] <= after <= D5_WINDOWS["N3"][1] + 0.05 and D5_WINDOWS["N13"][0] <= after <= D5_WINDOWS["N13"][1]
          and ring is not None and D5_WINDOWS["N1"][0] <= ring <= D5_WINDOWS["N1"][1]
          and r["emitters"] == D5_EMITTERS[tier] and r["rocks"] == T[tier]
          and (r["peak"]["dustRing"] > 0 and r["peak"]["dustPlume"] > 0) == dust_on and (r["peak"]["dustRing"] + r["peak"]["dustPlume"] == 0) == (not dust_on)
          and r["peak"]["grit"] > 0 and (r["crownSteps"] > 0) == dust_on
          and 0.03 < r["wavePeak"] <= D5_WAVE_LIMIT and r["waveMax"] <= D5_WAVE_LIMIT
          and r["screenWave"] and any(a > 0 for a in r["amps"]) and all(a <= D5_WAVE_LIMIT for a in r["amps"])
          and facts["cracks"] is not None and 4 <= facts["cracks"] <= 7 and off and all(x <= 0.35 + 1e-9 for x in off)
          and r["conc"] <= 1 and r["end"] > 0 and r["active"] == 0 and r["casts"] == 1
          and r["lintSlam"]["lint"] == [] and len(r["lintSlam"]["roles"]) >= 5 and r["bloom"] == (tier != "low"))
    return ok, facts


def run_d5(lab: "Lab", page, have: list[str], primary: str | None, fq, method: str, results: list[dict], guarded, args, out: dict) -> None:
    """D5 的浏览器检查：加载、三档红线（闪光 0、全屏警报 0、高亮 <= 10%）、结构与节奏、确定性与全段金标、两种后端对照；
    --d5-budget-out 时另导出预算 JSON（overdraw 中景、近景各量一遍取大的）。"""
    if not primary:
        results.append(check("14-d5", None, method, reason="没有可用后端"))
        return
    for be in have:
        def load(be=be):
            info_ = lab.open(f"fx=D5&tier=high&meter=full&seed=1{fq(be)}")
            page.wait_for_timeout(1200)
            actual = page.evaluate("() => __vfx.actual()")
            ok = actual["demo"] == "D5" and actual["cam"] is None and info_["backend"] == ("WebGPU" if be == "webgpu" else "WebGL2") and not lab.console
            results.append(check(f"14-d5-load-{be}", ok, method, backend=info_["backend"], demo=actual["demo"], cam=actual["cam"], console=list(lab.console)))
        guarded(f"14-d5-load-{be}", load)

    budgets, overdraw, overdraw_close, readings = {}, {}, {}, {}
    for tier in ("high", "med", "low"):
        def tiers(tier=tier):
            lab.open(f"fx=D5&tier={tier}&meter=full&seed=1{fq(primary)}")
            r = page.evaluate(JS_WAIT_SIM, D5_CYCLE_SIM_S)
            ok = (r["peakBrightPct"] <= RED["bright_pct"] and r["peakFlashesPerS"] == 0
                  and r["alarms"] == 0 and r["meterSamples"] > 0 and r["peakParticles"] > 0 and not lab.console)
            readings[tier] = {"peakBrightPct": r["peakBrightPct"], "peakFlashesPerS": r["peakFlashesPerS"], "alarms": r["alarms"], "peakParticles": r["peakParticles"]}
            results.append(check(f"14-d5-tier-{tier}", ok, method, console=list(lab.console), **r))
            if args.d5_budget_out:
                budgets[tier] = page.evaluate("() => __lab.budgetJson()")
                for cam, store in (("", overdraw), ("&cam=close", overdraw_close)):
                    lab.open(f"fx=D5&tier={tier}&seed=1&meter=overdraw&paused=1&once=1&evidence=1&hud=0{cam}{fq(primary)}")
                    g = page.evaluate(JS_OVERDRAW_GPU, {"every": 1, "maxStep": 600})
                    if g.get("available"):
                        pk = overdraw_peaks(g["frames"])
                        g["breakdown"] = page.evaluate(JS_OVERDRAW_BREAKDOWN, {k: v["step"] for k, v in pk.items() if k != "scene"})
                    store[tier] = g
        guarded(f"14-d5-tier-{tier}", tiers)

    runs: dict = {}
    for tier in ("high", "med", "low"):
        def structure(tier=tier):
            lab.open(f"fx=D5&tier={tier}&seed=1&paused=1&once=1&evidence=1&hud=0&meter=off{fq(primary)}")
            r = page.evaluate(JS_D5_RUN, {"steps": 300, "waveAt": 0.62})
            runs[tier] = r
            ok, facts = _d5_run_ok(r, tier)
            results.append(check(f"14-d5-run-{tier}", ok, method, console=list(lab.console), facts=facts,
                                 **{k: v for k, v in r.items() if k not in ("hits", "info")}, hit_events=r["hits"], info=r["info"]))
        guarded(f"14-d5-run-{tier}", structure)

    # 减动：冲击波幅度 × 0.35（DISTORTION_REDUCED_GAIN），仍写进输出 shader
    def reduced():
        lab.open(f"fx=D5&tier=high&seed=1&paused=1&once=1&evidence=1&hud=0&meter=off&reduced=motion{fq(primary)}")
        r = page.evaluate(JS_D5_RUN, {"steps": 300, "waveAt": 0.62})
        hi = runs.get("high") or {}
        ok = r["wavePeak"] > 0 and hi.get("wavePeak") and abs(r["wavePeak"] / hi["wavePeak"] - 0.35) < 0.02 and not lab.console
        results.append(check("14-d5-reduced-motion", ok, method, wavePeak=r["wavePeak"], wavePeakNormal=hi.get("wavePeak"), amps=r["amps"], console=list(lab.console)))
    guarded("14-d5-reduced-motion", reduced)

    # P04 屏幕冲击波实测：实际推开多少像素、有没有折叠、波峰是不是落在环前沿（ART-D5-FIX P1）
    wave_meas: dict = {}
    def wave_probe():
        from d5_wave_probe import measure_case, PROBE_TIMES
        lab.console.clear()
        got = {}
        for tier in ("high", "med", "low"):
            for cam in ("mid", "close"):
                got[f"{tier}-{cam}"] = measure_case(page, lab.base, tier, cam, PROBE_TIMES if tier == "high" else D5_PROBE_SHORT, fq(primary))
        for tier in ("high", "med", "low"):
            wave_meas[tier] = max(got[f"{tier}-{c}"]["peak_screen_h"] for c in ("mid", "close"))
        brief = {k: {x: v[x] for x in ("backend", "peak_px", "peak_screen_h", "fold_px", "det_min", "self_check_p999_px", "front_abs_max_m")} for k, v in got.items()}
        out["d5_wave_probe"] = brief
        ok = all(v["fold_px"] == 0 and v["det_min"] is not None and v["det_min"] > D5_PROBE["det_min"]
                 and v["self_check_p999_px"] is not None and v["self_check_p999_px"] <= D5_PROBE["self_px"]
                 and v["peak_px"] >= D5_PROBE["min_px"][k.split("-")[1]] and v["peak_screen_h"] <= D5_PROBE["max_h"]
                 and v["front_abs_max_m"] is not None and v["front_abs_max_m"] <= D5_PROBE["front_m"] for k, v in got.items()) and not lab.console
        results.append(check("14-d5-wave-probe", ok, method, got=brief, limits=D5_PROBE, console=list(lab.console)))
    guarded("14-d5-wave-probe", wave_probe)

    def det():
        lab.open(D5_QS + fq(primary))
        a = page.evaluate(JS_D4_SEEK_CAPTURE, {"ts": list(D5_GOLDEN_TIMES), "prefix": "d5-"})
        b = page.evaluate(JS_D4_SEEK_CAPTURE, {"ts": list(D5_GOLDEN_TIMES), "prefix": "d5-"})
        lab.open(D5_QS + fq(primary) + "&r=2")
        c = page.evaluate(JS_D4_SEEK_CAPTURE, {"ts": list(D5_GOLDEN_TIMES), "prefix": "d5-"})
        lab.open(D5_QS + f"&t={D5_GOLDEN_TIMES[2]}" + fq(primary))
        d = lab.capture("d5-load")
        ha, hb, hc = [x["hash"] for x in a], [x["hash"] for x in b], [x["hash"] for x in c]
        ok = ha == hb == hc and d["hash"] == ha[2] and len(set(ha)) == len(ha) and not lab.console
        results.append(check("14-d5-determinism", ok, method, backend=a[0]["backend"], seekA=ha, seekB=hb, reload=hc, loadAtT=d["hash"], console=list(lab.console)))
        out["d5_frames"] = {str(x["t"]): [x["hash"], x["brightPct"]] for x in a}
        if a[0]["backend"] == "WebGPU":
            got = {str(x["t"]): (x["hash"], float(x["brightPct"])) for x in a}
            good = (bool(D5_GOLDEN) and all(k in got and got[k][0] == v[0] and abs(got[k][1] - v[1]) < 5e-5 for k, v in D5_GOLDEN.items())
                    and len(D5_GOLDEN) == len(D5_GOLDEN_TIMES))
            results.append(check("14-d5-golden", good, method, backend="WebGPU", got={k: list(v) for k, v in got.items()}, golden={k: list(v) for k, v in D5_GOLDEN.items()}))
        else:
            results.append(check("14-d5-golden", None, method, backend=a[0]["backend"], reason="主后端不是 WebGPU，跳过 D5 全段金标对照"))
    guarded("14-d5-determinism", det)

    guarded("14-d5-drop-caps", lambda: page.evaluate(JS_DROP_CAPS, "d5-"))
    if "webgpu" in have and "webgl" in have:
        for t in D5_PARITY_TIMES:
            def parity(t=t):
                lab.open(D5_QS + f"&t={t}")
                ga = lab.capture(f"d5-par-gpu-{t}")
                lab.open(D5_QS + f"&t={t}&forceWebGL=1")
                gb = lab.capture(f"d5-par-gl-{t}")
                c = lab.compare(f"d5-par-gpu-{t}", f"d5-par-gl-{t}")
                page.evaluate(JS_DROP_CAPS, "d5-par-")
                store = [x.get("storeError") for x in (ga, gb) if x.get("storeError")]
                ok = "error" not in c and c["meanAbsDiff"] <= RED["parity_mad"] and c["brightPctDiff"] <= RED["parity_bright_pp"]
                results.append(check(f"14-d5-parity-t{t}", ok, method, compare=c, **({"storeError": store} if store else {})))
            guarded(f"14-d5-parity-t{t}", parity)
    else:
        results.append(check("14-d5-parity", None, method, reason="需要两种后端都可用"))

    if args.d5_budget_out and len(budgets) == 3:
        by = (f"python tests/browser/lab_check.py --d5-budget-out，{time.strftime('%Y-%m-%d')}，{method}，"
              f"?fx=D5&tier=high|med|low&meter=full&seed=1{fq(primary)}，每档一轮完整（模拟 {D5_CYCLE_SIM_S} s）；"
              f"overdraw：?meter=overdraw&paused=1&once=1&evidence=1 按固定步逐步量；中景（默认机位）与近景（&cam=close）各量一遍，overdraw_layers 取两者里大的")
        doc = d1_budget(budgets, overdraw, by, "high", D5_MOBILE_NOTE)
        peaks_mid = {t: overdraw_peaks(o["frames"]) for t, o in overdraw.items() if o and o.get("available") and o.get("frames")}
        peaks_close = {t: overdraw_peaks(o["frames"]) for t, o in overdraw_close.items() if o and o.get("available") and o.get("frames")}
        peaks = _d4_merge_peaks(peaks_mid, peaks_close)
        _d4_apply_peaks(doc, peaks, "high")
        wave = {t: wave_meas.get(t) for t in ("high", "med", "low")}
        wave_nominal = {t: (runs.get(t) or {}).get("wavePeak") for t in ("high", "med", "low")}
        doc["_meta"]["d5"] = {
            "readings": readings,
            "flash_note": "D5 不申请闪光（设计书 §3.2 D5 行：闪光 0）：flash_times_ms 为空；三档实测每秒闪光峰值见 readings（全 0）",
            "distortion_amp": wave,
            "distortion_limit": D5_WAVE_LIMIT,
            "distortion_nominal": wave_nominal,
            "distortion_probe": out.get("d5_wave_probe"),
            "distortion_note": ("distortion_amp = P04 屏幕冲击波实测推开画面的最大偏移（屏高单位，中景 / 近景取大的；tests/browser/d5_wave_probe.py 坐标码面片读出，"
                                "明细与折叠读数见 distortion_probe）。distortion_nominal 是名义幅度（amplitude 0.05 × 波形 × 衰减 × 环的淡出，没算折叠限幅，上界）。"
                                "输出 shader 逐像素按投影后的波带宽度限幅（post.js SCREEN_WAVE_FOLD 0.45），再把总长夹到 0.06；三档同一个 shader"),
            "n_windows_s": {k: list(v) for k, v in D5_WINDOWS.items()},
            "timing": {t: {"lead_s": round((v["land"] - v["first"]) / 60, 4), "after_land_s": round((v["end"] - v["land"]) / 60, 4),
                           "ring_s": round((v["ringEnd"] - v["land"]) / 60, 4), "emitters": v["emitters"], "rocks": v["rocks"], "peak": v["peak"]}
                       for t, v in runs.items() if v.get("land", -1) > 0 and v.get("end", -1) > 0},
            "timing_note": ("实例在落地前 0.24 s 出场（落点阴影收拢），落地后 3.36 s 回收：N1 冲击段 = 环 0.42 s；N3 = 落地到回收；N13 = 地裂 0.22 揭示 + 0.34 停留 + 2.8 淡出。"
                            "duration_ms 是 Director 实测寿命（从出场算，含落地前 0.24 s）"),
            "scene_overdraw_layers": {t: (p.get("scene") or {}).get("layers") for t, p in peaks.items()},
            "overdraw_by_cam": {t: {name: {"mid": (peaks_mid.get(t) or {}).get(name, {}).get("layers"), "close": (peaks_close.get(t) or {}).get(name, {}).get("layers")}
                                    for name in sorted(set((peaks_mid.get(t) or {}).keys()) | set((peaks_close.get(t) or {}).keys()))}
                                for t in ("high", "med", "low")},
            "overdraw_close": {t: {name: _od_row(v, t) for name, v in p.items()} for t, p in peaks_close.items()},
            "overdraw_close_breakdown": {t: (o or {}).get("breakdown") for t, o in overdraw_close.items()},
            "post_passes": {t: [fx.get("post_passes") for fx in b.get("effects", [])] for t, b in budgets.items()},
            "budget_note": ("post_passes 按「项」算：选择性 bloom（high / med）+ 扰动采样（high / med 的 distortion 通道，本示范不用）+ P04 屏幕冲击波（并进输出 shader、"
                            "不另开 pass，照色差 / 暗角的口径按一项算）。draw_calls 只数特效；木桩是场景物体"),
        }
        shape = {}
        for t, b in budgets.items():
            fx = {e["id"]: e for e in b.get("effects", [])}
            shape[t] = {
                "draw_calls": {k: (v.get("draw_calls"), v.get("draw_calls_max")) for k, v in fx.items()},
                "emitters": {k: v.get("emitters") for k, v in fx.items()},
                "bright": max((v.get("bright_coverage_pct") or 0) for v in fx.values()) if fx else None,
                "overdraw": {k: (peaks.get(t) or {}).get(k, {}).get("layers") for k in fx},
                "flashes": [v.get("flash_times_ms") for v in fx.values()],
                "post_passes": [v.get("post_passes") for v in fx.values()],
                "wave": wave.get(t),
            }
        lim = PC_OVERDRAW_LIMITS
        shape_ok = (all(all(dc is not None and mx is not None and dc <= mx for dc, mx in v["draw_calls"].values()) for v in shape.values())
                    and all(v["bright"] is not None and v["bright"] <= RED["bright_pct"] for v in shape.values())
                    and all(all(x is not None and x <= lim[t] - 1 for x in v["overdraw"].values()) for t, v in shape.items())
                    and len(peaks_close) == 3 and len(peaks_mid) == 3
                    and all(all(f == [] for f in v["flashes"]) for v in shape.values())
                    and all(v["wave"] is not None and v["wave"] <= D5_WAVE_LIMIT for v in shape.values())
                    and all(list(v["emitters"].values()) == [D5_EMITTERS[t]] for t, v in shape.items())
                    and shape["high"]["post_passes"] == [3] and shape["med"]["post_passes"] == [3] and shape["low"]["post_passes"] == [1])
        results.append(check("14-d5-budget-shape", shape_ok, method, limits=lim, **shape))
        Path(args.d5_budget_out).write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
        out["d5_budget_out"] = args.d5_budget_out


# ---------------------------------------------------------------------------
# D6「预警法阵 → 陨石」（ART-D6）：M12 预警法阵 + C13 陨石 / 冲击壳 / 爆炸 / 贴地环 / 焦坑熔缝 / 碎石 + K05 compute 击飞（high + WebGPU）或 quarks 爆散
# ---------------------------------------------------------------------------
D6_QS = "fx=D6&seed=7&paused=1&hud=0"
D6_CYCLE_SIM_S = 4.2  # 一轮（4.0 s）多一点：0 施放、1.6 s 命中、3.6 s 结束
D6_BRIGHT_LIMIT_PCT = 8.0  # 设计书 §3.2 D6 行：高亮峰值 <= 8%
D6_LEAD_MIN_S = 1.4  # 设计书 §3.2 D6 行：预警到命中 >= 1.4 s
D6_WINDOWS = {"N12": (0.8, 1.8), "N3": (2.0, 3.4), "N7": (3.6, 6.5)}  # vfx-matrix N12 预警到命中 / N3 地面段 / N7 总长（秒）
D6_HIT_SHARE = (0.4, 0.6)  # N7：峰值放在总长约 50% 处（命中时刻 ÷ 总长）
# 每组预设的发射器数（按实例结构）：陨石 = 烟迹 + 余烬（low 无余烬）；冲击 = 余烬（low 无）+ quarks 爆散（high + WebGPU 时换成 compute，不是发射器；low 不出）
D6_EMITTERS = {"webgpu": {"high": {"sigil": 0, "meteor": 2, "impact": 1}, "med": {"sigil": 0, "meteor": 2, "impact": 2}, "low": {"sigil": 0, "meteor": 1, "impact": 0}},
               "webgl": {"high": {"sigil": 0, "meteor": 2, "impact": 2}, "med": {"sigil": 0, "meteor": 2, "impact": 2}, "low": {"sigil": 0, "meteor": 1, "impact": 0}}}
D6_ROCKS = {"high": 12, "med": 9, "low": 5}
D6_MOBILE_NOTE = ("手机用 low 档（没有 bloom；不画冲击壳与贴地尘团、不出余烬和火星爆散；陨石不画火舌（火团 + 烟迹读出轨迹）；碎石 5 块（实例化网格）、"
                  "地裂数据贴图 128；陨石只剩烟迹 1 个发射器、冲击没有发射器）。")
# 「预警读得出」的像素核对（读得出的那一步对照施放前的干净帧）：预警红变化像素 >= 这个数（中景 / 近景；量法见 JS_D6_READ）
D6_READ_MIN_PX = {"mid": 100, "close": 100}  # 测量器分辨率（256 × 144）上变红的像素：>= 100 ≈ 一段 1 px 宽、长过 1/3 屏宽的弧（960 × 540 上 >= 1600 px）
# 光敏矩阵（ART-D6-FIX P1-2）：种子 × 连放间隔 × 场景，三档都扫（主后端），WebGL2 至少扫 high；每组实时跑 8 s（JS_WAIT_SIM，和测量器同一套量法），
# 记实际用到的种子（__lab.director.seed，URL 里只写一次 seed）。门槛：闪光 <= 3 次 / 秒、全屏警报 0、高亮 <= 8%。
# 原来固定 seed 3、只跑 4.2 s、只扫 high：high 档正午近景 seed 7 / gap 0.4 两次都读 4，没扫到。
D6_FLASH_SIM_S = 8.0
D6_FLASH_SEEDS = (3, 4, 7)
D6_FLASH_GAPS = (0.3, 0.4, 0.5)
D6_FLASH_SCENES = (("close", "&cam=close"), ("noon-close", "&bg=noon&cam=close"), ("mid", ""))
# 共享代码的已知 console 警告（不是 D6 的）：WebGL2 后端步进时，管线输出那次 QuadMesh 渲染里 BloomNode.updateBefore 又嵌套渲染了一次，
# three 的 WebGLTimestampQueryPool 在外层计时查询还没结束时又 beginQuery（code/threejs/post.js 的 bloom × three r18x WebGLBackend 计时；
# D1 / D4 / D5 同样的步进各出 1 次，调用栈见 p2-notes §15.9）。D6 的结构检查断言 console 除它之外没有 error / warning。
D6_SHARED_CONSOLE = ("beginQuery: a query is already active for target",)
# 连放时放行的相邻两发至少隔多少秒（meteor-core MeteorFlashGate：一发自己的两段闪光已占 2，第三段不能落进同一个 1.1 s 窗 → > 2.0 s）
D6_GRANT_SPACING_MIN_S = 2.0
# 命中那一帧不能比前一帧暗（ART-D6-FIX2 P1：原来命中那一帧火团头和预警同时收掉、接上的爆炸只有一半亮、跟随光熄掉 —— 近景 seed 1 平均亮度 −12%、
# 高亮 1.23% → 0.05%，是整段最暗的一帧，之后爆炸长起来又亮一次，单发近景读 2 次闪光）。量法：逐步走到第一个冲击实例出场那一步（命中帧）与前一步，
# 测量器读回（256 × 144，色调映射 + sRGB 后）的平均相对亮度（WCAG，和闪光计数同一口径）与高亮占比；命中帧平均亮度 >= 前一帧 × 0.97、
# 高亮 >= 前一帧 × 0.8（留读回抖动的余量，回退到原来的 −12% / −96% 一定不过）。三档 × 中景 / 近景 + high 正午近景，seed 1 / 5（落点不同）。
D6_HIT_MEAN_MIN = 0.97
D6_HIT_BRIGHT_MIN = 0.8
D6_HIT_CASES = (("high", "&cam=close", 1), ("high", "&cam=close", 5), ("high", "", 1), ("high", "&bg=noon&cam=close", 1),
                ("med", "&cam=close", 1), ("med", "", 1), ("low", "&cam=close", 1), ("low", "", 1))
D6_GOLDEN_TIMES = (0.3, 1.0, 1.7, 2.2, 3.2)
# 全段金标（WebGPU，?fx=D6&seed=7&paused=1&hud=0，__lab.seek 到各时刻读回）：法阵画完、倒计时中 / 陨石在飞、倒计时过半 / 命中后 0.1 s（冲击壳、爆炸）/
# 碎石碎屑落地 / 冒烟熔缝冷却。画面有意改动时重录并在这里写明原因。
# ART-D6-FIX 重录（全部 5 帧有意改动）：法阵正午暗衬加宽 / 收尾改成向圆心收拢、陨石落点压低 + 贴地软边、震屏 0.9 → 0.6、冲击壳改贴地气浪、
# 爆炸 lead 0.12 / 中心 −0.06 m / 软边按真实离地高度、转烟后与扬尘在亮场减薄、low 烟色与烟量。原金标 fb0e5439 / 70c6d9df / d8dbe30d / faa4586f / 02012329。
# ART-D6-FIX2 重录（全部 5 帧有意改动）：法阵外圈 / 内双圈 / 六芒星 / 符文带按弧长揭示合拢没有缺口（0.3、1.0）；命中后爆炸从火团头的亮度、大小起步往外长、
# 冲击光源接住跟随光（1.7：高亮 0.5154 → 0.5832，仍远低于 8%）；冲击壳改成按列参差的尘喷、尘团压扁并在亮场早淡、转烟后烟在亮场减薄（2.2、3.2）；
# 贴地层按出场先后叠放。原金标 3d2a3511 / f0f449fa / 3df34e47 / 9742110d / 01158878。
D6_GOLDEN: dict[str, tuple[str, float]] = {"0.3": ("fe1eb64b", 0.0054), "1": ("29c739ad", 0.076), "1.7": ("2da9e861", 0.5832),
                                           "2.2": ("09a4b86c", 0.1221), "3.2": ("7b7723de", 0.0)}
D6_PARITY_TIMES = (1.0, 3.2)

# 结构与节奏：从 0 逐步走完一轮（once），逐个实例记出场 / 读得出 / 命中 / 回收步号、发射器数、compute 开没开、各系统峰值、碎石块数、冲击壳画了几步、层清单
JS_D6_RUN = """async (o) => {
  const d = __lab.director;
  __lab.seek(0);
  const hits = [];
  d.on('hit', (e) => hits.push({ t: +e.t.toFixed(4), role: e.role, hitStop: e.hitStop, shake: +e.shake.toFixed(4), power: e.power, source: e.source }));
  const st = { sigilFirst: -1, readable: -1, sight: -1, impFirst: -1, impEnd: -1, sigilEnd: -1, meteorEnd: -1, end: -1, conc: 0, shellSteps: 0, dustSteps: 0,
    rocks: 0, cdAtHit: null, ringMax: 0, knockSteps: 0 };
  const emitters = { sigil: -1, meteor: -1, impact: -1 };
  const peak = { smoke: 0, embers: 0, debris: 0, impEmbers: 0 };
  let info = null, live = { sigil: false, meteor: false, impact: false };
  for (let s = 1; s <= o.steps; s++) {
    await __vfx.step(1);
    d.beforeRender();
    st.conc = Math.max(st.conc, d.kernel.activeCount);
    const now = { sigil: false, meteor: false, impact: false };
    for (const inst of d._all) {
      if (!inst.slot || !inst.slot.active) continue;
      const id = inst.def.id;
      now[id] = true;
      emitters[id] = inst.systems.length;
      if (id === 'sigil') {
        if (st.sigilFirst < 0) st.sigilFirst = s;
        if (st.readable < 0 && inst.U.ring.value >= o.readable) st.readable = s;
      } else if (id === 'meteor') {
        if (st.sight < 0) st.sight = s;
        peak.smoke = Math.max(peak.smoke, inst.smoke.ps.particleNum);
        if (inst.embers) peak.embers = Math.max(peak.embers, inst.embers.ps.particleNum);
      } else if (id === 'impact') {
        if (st.impFirst < 0) {
          st.impFirst = s;
          for (const sg of d._all) if (sg.def.id === 'sigil' && sg.slot && sg.slot.active) st.cdAtHit = sg.U.cd.value;
        }
        if (inst.shell.visible) st.shellSteps++;
        if (inst.dust && inst.dust.visible) st.dustSteps++;
        if (inst.knock && inst.knock.mesh.visible) st.knockSteps++;
        st.rocks = Math.max(st.rocks, inst.rocks.count);
        st.ringMax = Math.max(st.ringMax, inst.U.ringR.value);
        if (inst.debris) peak.debris = Math.max(peak.debris, inst.debris.ps.particleNum);
        if (inst.embers) peak.impEmbers = Math.max(peak.impEmbers, inst.embers.ps.particleNum);
        if (!info) info = inst.inspect();
      }
    }
    if (live.sigil && !now.sigil && st.sigilEnd < 0) st.sigilEnd = s;
    if (live.meteor && !now.meteor && st.meteorEnd < 0) st.meteorEnd = s;
    if (live.impact && !now.impact && st.impEnd < 0) st.impEnd = s;
    live = now;
    if (st.impFirst > 0 && st.end < 0 && d.kernel.activeCount === 0) { st.end = s; break; }
  }
  const lint = (id) => { const m = d.layerManifest(id); return m ? { lint: m.lint.map((x) => x.code), roles: [...new Set(m.layers.map((l) => l.role))] } : null; };
  const demo = __vfx.demo();
  return Object.assign(st, { emitters, peak, hits, info, landings: demo.landings, flashes: demo.flashes, lint: { sigil: lint('sigil'), meteor: lint('meteor'), impact: lint('impact') },
    tier: d.tier, backend: __lab.backend, bloom: !!__lab.pipeOptions().bloom, active: d.kernel.activeCount, casts: __vfx.casts() });
}"""

# 「预警读得出」：施放前的干净帧（t = 0，还没出场）与外圈揭示到一半的那一步（t1）读回，数变红的像素（红减绿涨 >= 40、红减绿 >= 50；暗场 / 正午同一判据）
JS_D6_READ = """async (o) => {
  const grab = async (t, label) => {
    __lab.seek(t);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    await __lab.capture(label);
    const c = JSON.parse(localStorage.getItem('vfxlab:cap:' + label));
    const s = atob(c.b64), px = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) px[i] = s.charCodeAt(i);
    return px;
  };
  const a = await grab(0, 'd6-read-0'), b = await grab(o.t1, 'd6-read-1');
  let red = 0;
  // 变红：红减绿比干净帧多 >= 40，且本身红减绿 >= 50（暗场里红圈是比地面亮的红；正午是比地面暗的深红 —— 不按亮度变化算，按色相）
  for (let i = 0; i < a.length; i += 4) if ((b[i] - b[i + 1]) - (a[i] - a[i + 1]) >= 40 && b[i] - b[i + 1] >= 50) red++;
  localStorage.removeItem('vfxlab:cap:d6-read-0'); localStorage.removeItem('vfxlab:cap:d6-read-1');
  return { redPx: red, totalPx: a.length / 4, t1: o.t1 };
}"""

# 命中那一帧与前一帧（JS 里先逐步找到第一个冲击实例出场的步号 n，再 seek 到 n − 1、n 各读回一次）
JS_D6_HIT = """async () => {
  const d = __lab.director;
  __lab.seek(0);
  let n = -1;
  for (let s = 1; s <= 200 && n < 0; s++) {
    await __vfx.step(1);
    if (d._all.some((i) => i.def.id === 'impact' && i.slot && i.slot.active)) n = s;
  }
  const grab = async (k, label) => {
    __lab.seek(k / 60);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const c = await __lab.capture(label);
    const raw = JSON.parse(localStorage.getItem('vfxlab:cap:' + label));
    localStorage.removeItem('vfxlab:cap:' + label);
    const s = atob(raw.b64), lin = (v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
    let sum = 0;
    for (let i = 0; i < s.length; i += 4) sum += 0.2126 * lin(s.charCodeAt(i)) + 0.7152 * lin(s.charCodeAt(i + 1)) + 0.0722 * lin(s.charCodeAt(i + 2));
    return { step: c.steps, t: c.time, meanLum: +(sum / (s.length / 4)).toFixed(6), meanRGB: c.meanRGB, brightPct: c.brightPct };
  };
  return { hitStep: n, prev: await grab(n - 1, 'd6-hit-prev'), hit: await grab(n, 'd6-hit') };
}"""

# 快节奏连放的放行闪光（?gap=0.3、once 连放到 4 s）：逐步走，记每发冲击申请到的放行系数、有没有点灯、余烬 / 光池 / 冲击壳白热的峰值；
# 1 秒窗口里放行的（> 0）不超过 3 次，被限流的那几发不点灯、不放余烬、没有光池和白热
JS_D6_RAPID = """async (o) => {
  const d = __lab.director;
  __lab.seek(0);
  const rec = new Map();
  for (let s = 1; s <= o.steps; s++) {
    await __vfx.step(1);
    for (const inst of d._all) {
      if (inst.def.id !== 'impact' || !inst.slot || !inst.slot.active) continue;
      let r = rec.get(inst.spawnIndex);
      if (!r) { r = { t: +d.time.toFixed(4), flash: inst.flash, light: !!inst.light, embersPeak: 0, poolPeak: 0, hotPeak: 0 }; rec.set(inst.spawnIndex, r); }
      if (inst.embers) r.embersPeak = Math.max(r.embersPeak, inst.embers.ps.particleNum);
      r.poolPeak = Math.max(r.poolPeak, inst.U.flash.value);
      r.hotPeak = Math.max(r.hotPeak, inst.SU.hot.value, inst.U.warm.value);
    }
  }
  return { impacts: [...rec.values()].map((r) => Object.assign(r, { poolPeak: +r.poolPeak.toFixed(4), hotPeak: +r.hotPeak.toFixed(4) })), casts: __vfx.casts() };
}"""


def _d6_run_ok(r: dict, tier: str, be: str) -> tuple[bool, dict]:
    """JS_D6_RUN 的结果按档位判：一次 hit（role meteor、顿帧 0.08）、预警读得出到命中 >= 1.4 s 且在 N12 0.8–1.8 s、sight → hit 1.45 s、
    命中后 2.0–3.4 s 回收（N3）、施放到全部回收 3.6–6.5 s（N7）、命中在总长的 40–60%、命中那一刻倒计时推到外圈、贴地环停在预警圈上（范围 = 判定）、
    发射器数、compute 只在 high + WebGPU、冲击壳只 high、贴地尘团只 high、碎石块数、地裂 6–8 条、落点偏移 <= 0.4 m、层清单无问题。"""
    hit_t = r["impFirst"] / 60 if r["impFirst"] > 0 else None
    ev = [h for h in r["hits"] if h["source"] == "meteor"]
    lead = (r["impFirst"] - r["readable"]) / 60 if r["impFirst"] > 0 and r["readable"] > 0 else None
    sight_lead = (r["impFirst"] - r["sight"]) / 60 if r["impFirst"] > 0 and r["sight"] > 0 else None
    after = (r["impEnd"] - r["impFirst"]) / 60 if r["impEnd"] > 0 and r["impFirst"] > 0 else None
    total = (r["end"] - r["sigilFirst"] + 1) / 60 if r["end"] > 0 and r["sigilFirst"] > 0 else None
    share = (hit_t / total) if hit_t and total else None
    off = [math.hypot(*x["offset"]) for x in (r.get("landings") or [])]
    info = r.get("info") or {}
    want_em = D6_EMITTERS[be][tier]
    facts = {"hit_t": hit_t, "lead_s": lead, "sight_lead_s": sight_lead, "after_hit_s": after, "total_s": total, "hit_share": share,
             "cd_at_hit": r["cdAtHit"], "ring_max_m": r["ringMax"], "emitters": r["emitters"], "want_emitters": want_em, "rocks": r["rocks"],
             "want_rocks": D6_ROCKS[tier], "compute": info.get("compute"), "shellSteps": r["shellSteps"], "dustSteps": r["dustSteps"], "knockSteps": r["knockSteps"],
             "peak": r["peak"], "cracks": info.get("cracks"), "offsets": off, "flash": info.get("flash")}
    want_compute = tier == "high" and be == "webgpu"
    ok = (len(ev) == 1 and ev[0]["role"] == "meteor" and abs(ev[0]["hitStop"] - 0.08) < 1e-9
          and lead is not None and lead >= D6_LEAD_MIN_S and D6_WINDOWS["N12"][0] <= lead <= D6_WINDOWS["N12"][1]
          and sight_lead is not None and abs(sight_lead - 1.45) <= 1 / 60 + 1e-9
          and after is not None and D6_WINDOWS["N3"][0] <= after <= D6_WINDOWS["N3"][1]
          and total is not None and D6_WINDOWS["N7"][0] <= total <= D6_WINDOWS["N7"][1] and D6_HIT_SHARE[0] <= share <= D6_HIT_SHARE[1]
          and r["cdAtHit"] is not None and r["cdAtHit"] >= 0.99 and abs(r["ringMax"] - 2.0) <= 0.04
          and r["emitters"] == want_em and r["rocks"] == D6_ROCKS[tier]
          and bool(info.get("compute")) == want_compute and (r["knockSteps"] > 0) == want_compute and (r["peak"]["debris"] > 0) == (not want_compute and tier != "low")
          and (r["shellSteps"] > 0) == (tier == "high") and (r["dustSteps"] > 0) == (tier == "high")
          and r["peak"]["smoke"] > 0 and (r["peak"]["embers"] > 0) == (tier != "low") and (r["peak"]["impEmbers"] > 0) == (tier != "low")
          and facts["cracks"] is not None and 6 <= facts["cracks"] <= 8 and off and all(x <= 0.4 + 1e-9 for x in off) and info.get("flash") == 1
          and r["active"] == 0 and r["casts"] == 1
          and all(v is not None and v["lint"] == [] and len(v["roles"]) >= 5 for v in r["lint"].values()) and r["bloom"] == (tier != "low"))
    return ok, facts


def _d6_console_unexpected(console: list[dict]) -> list[dict]:
    """console 里除共享代码已知警告（D6_SHARED_CONSOLE）之外的 error / warning / pageerror / http。"""
    return [c for c in console if not any(k in c.get("text", "") for k in D6_SHARED_CONSOLE)]


def run_d6(lab: "Lab", page, have: list[str], primary: str | None, fq, method: str, results: list[dict], guarded, args, out: dict) -> None:
    """D6 的浏览器检查：加载、三档红线（高亮 <= 8%、闪光、全屏警报；中景、近景各量）、正午 / 快节奏连放的闪光与高亮、结构与节奏（预警到命中 >= 1.4 s 等）、
    预警读得出（像素）、连放的放行闪光、确定性与全段金标、两种后端对照；--d6-budget-out 时另导出预算 JSON（overdraw 中景、近景各量一遍取大的）。"""
    if not primary:
        results.append(check("15-d6", None, method, reason="没有可用后端"))
        return
    parts = set((args.d6_parts or "load,tiers,flash,run,readable,rapid,hit,det,parity").split(","))
    on = lambda name: name in parts or (name == "run" and bool(args.d6_budget_out))  # noqa: E731
    for be in (have if on("load") else []):
        def load(be=be):
            info_ = lab.open(f"fx=D6&tier=high&meter=full&seed=1{fq(be)}")
            page.wait_for_timeout(1200)
            actual = page.evaluate("() => __vfx.actual()")
            ok = actual["demo"] == "D6" and actual["cam"] is None and info_["backend"] == ("WebGPU" if be == "webgpu" else "WebGL2") and not lab.console
            results.append(check(f"15-d6-load-{be}", ok, method, backend=info_["backend"], demo=actual["demo"], cam=actual["cam"], console=list(lab.console)))
        guarded(f"15-d6-load-{be}", load)

    budgets, budgets_close, overdraw, overdraw_close, readings, readings_close = {}, {}, {}, {}, {}, {}
    for tier in (("high", "med", "low") if on("tiers") or args.d6_budget_out else ()):
        def tiers(tier=tier):
            for cam, tag, store, bstore in (("", "", readings, budgets), ("&cam=close", "-close", readings_close, budgets_close)):
                lab.open(f"fx=D6&tier={tier}&meter=full&seed=1{cam}{fq(primary)}")
                r = page.evaluate(JS_WAIT_SIM, D6_CYCLE_SIM_S)
                ok = (r["peakBrightPct"] <= D6_BRIGHT_LIMIT_PCT and r["peakFlashesPerS"] <= RED["flashes_per_s"]
                      and r["alarms"] == 0 and r["meterSamples"] > 0 and r["peakParticles"] > 0 and not lab.console)
                store[tier] = {"peakBrightPct": r["peakBrightPct"], "peakFlashesPerS": r["peakFlashesPerS"], "alarms": r["alarms"], "peakParticles": r["peakParticles"]}
                results.append(check(f"15-d6-tier-{tier}{tag}", ok, method, bright_limit_pct=D6_BRIGHT_LIMIT_PCT, console=list(lab.console), **r))
                if args.d6_budget_out:
                    bstore[tier] = page.evaluate("() => __lab.budgetJson()")
            if args.d6_budget_out:
                for cam, store in (("", overdraw), ("&cam=close", overdraw_close)):
                    lab.open(f"fx=D6&tier={tier}&seed=1&meter=overdraw&paused=1&once=1&evidence=1&hud=0{cam}{fq(primary)}")
                    g = page.evaluate(JS_OVERDRAW_GPU, {"every": 1, "maxStep": 600})
                    if g.get("available"):
                        pk = overdraw_peaks(g["frames"])
                        g["breakdown"] = page.evaluate(JS_OVERDRAW_BREAKDOWN, {k: v["step"] for k, v in pk.items() if k != "scene"})
                    store[tier] = g
        guarded(f"15-d6-tier-{tier}", tiers)

    # 闪光矩阵（ART-D6-FIX P1-2）：三档 × 主后端 + WebGL2 high；种子 × 连放间隔 × 场景，每组 8 s。闪光 <= 3 次/秒、全屏警报 0、高亮 <= 8%、种子生效
    readings_extra: dict = {}
    combos = [(t, primary) for t in ("high", "med", "low")] + ([("high", "webgl")] if "webgl" in have and primary != "webgl" else [])
    for tier, be in (combos if on("flash") else []):
        for scene, q in D6_FLASH_SCENES:
            for gap in D6_FLASH_GAPS:
                for seed in D6_FLASH_SEEDS:
                    tag = f"{tier}-{be}-{scene}-g{gap}-s{seed}"
                    def extra(tag=tag, tier=tier, be=be, scene=scene, q=q, gap=gap, seed=seed):
                        lab.open(f"fx=D6&tier={tier}&meter=full&seed={seed}&gap={gap}{q}{fq(be)}")
                        seed_used = page.evaluate("() => __lab.director.seed")
                        r = page.evaluate(JS_WAIT_SIM, D6_FLASH_SIM_S)
                        ok = (r["peakBrightPct"] <= D6_BRIGHT_LIMIT_PCT and r["peakFlashesPerS"] <= RED["flashes_per_s"] and r["alarms"] == 0
                              and r["meterSamples"] > 0 and seed_used == seed and r["simT"] >= D6_FLASH_SIM_S - 0.01 and not _d6_console_unexpected(lab.console))
                        readings_extra[tag] = {"tier": tier, "backend": r["backend"], "scene": scene, "gap": gap, "seed": seed, "seedUsed": seed_used, "simT": r["simT"],
                                               "peakBrightPct": r["peakBrightPct"], "peakFlashesPerS": r["peakFlashesPerS"], "alarms": r["alarms"]}
                        results.append(check(f"15-d6-flash-{tag}", ok, method, bright_limit_pct=D6_BRIGHT_LIMIT_PCT, seed_used=seed_used, console=list(lab.console), **r))
                    guarded(f"15-d6-flash-{tag}", extra)
    out["d6_flash_cases"] = readings_extra
    if readings_extra:
        table: dict = {}
        for v in readings_extra.values():
            k = f"{v['tier']}-{v['backend']}-{v['scene']}"
            row = table.setdefault(k, {"maxFlashesPerS": 0, "maxBrightPct": 0, "n": 0, "seeds": set(), "gaps": set()})
            row["maxFlashesPerS"] = max(row["maxFlashesPerS"], v["peakFlashesPerS"])
            row["maxBrightPct"] = max(row["maxBrightPct"], v["peakBrightPct"])
            row["n"] += 1
            row["seeds"].add(v["seedUsed"])
            row["gaps"].add(v["gap"])
        table = {k: dict(v, seeds=sorted(v["seeds"]), gaps=sorted(v["gaps"])) for k, v in table.items()}
        out["d6_flash_table"] = table
        results.append(check("15-d6-flash-matrix", all(v["maxFlashesPerS"] <= RED["flashes_per_s"] and v["maxBrightPct"] <= D6_BRIGHT_LIMIT_PCT for v in table.values())
                             and len(readings_extra) == len(combos) * len(D6_FLASH_SCENES) * len(D6_FLASH_GAPS) * len(D6_FLASH_SEEDS), method, table=table))

    runs: dict = {}
    for tier in (("high", "med", "low") if on("run") else ()):
        def structure(tier=tier):
            lab.open(f"fx=D6&tier={tier}&seed=1&paused=1&once=1&evidence=1&hud=0&meter=off{fq(primary)}")
            r = page.evaluate(JS_D6_RUN, {"steps": 320, "readable": 0.5})
            runs[tier] = r
            ok, facts = _d6_run_ok(r, tier, primary)
            ok = ok and not _d6_console_unexpected(lab.console)
            results.append(check(f"15-d6-run-{tier}", ok, method, console=list(lab.console), facts=facts,
                                 **{k: v for k, v in r.items() if k not in ("hits", "info")}, hit_events=r["hits"], info=r["info"]))
        guarded(f"15-d6-run-{tier}", structure)
    if "webgl" in have and primary != "webgl" and on("run"):
        def structure_gl():
            lab.open(f"fx=D6&tier=high&seed=1&paused=1&once=1&evidence=1&hud=0&meter=off&forceWebGL=1")
            r = page.evaluate(JS_D6_RUN, {"steps": 320, "readable": 0.5})
            ok, facts = _d6_run_ok(r, "high", "webgl")
            ok = ok and not _d6_console_unexpected(lab.console)
            results.append(check("15-d6-run-high-webgl", ok, method, console=list(lab.console), facts=facts,
                                 known_shared_console=[c for c in lab.console if c not in _d6_console_unexpected(lab.console)]))
        guarded("15-d6-run-high-webgl", structure_gl)

    # 预警读得出：外圈揭示到一半那一步（结构检查量到的 readable 步），对照施放前的干净帧数预警红像素；中景、近景、正午近景
    read_meas: dict = {}
    def readable():
        lab.console.clear()
        hi = runs.get("high") or {}
        t1 = (hi.get("readable") or 2) / 60
        got = {}
        for tag, q, cam in (("mid", "", "mid"), ("close", "&cam=close", "close"), ("noon-close", "&bg=noon&cam=close", "close"), ("noon-mid", "&bg=noon", "mid")):
            lab.open(f"fx=D6&tier=high&seed=1&paused=1&once=1&evidence=1&hud=0{q}{fq(primary)}")  # 截取要测量器（不能 meter=off）
            got[tag] = page.evaluate(JS_D6_READ, {"t1": t1})
        read_meas.update(got)
        out["d6_readable"] = got
        ok = all(v["redPx"] >= D6_READ_MIN_PX[k.split("-")[-1]] for k, v in got.items()) and not lab.console
        results.append(check("15-d6-readable", ok, method, got=got, limits=D6_READ_MIN_PX, t1=t1, console=list(lab.console)))
    if on("readable"):
        guarded("15-d6-readable", readable)

    # 快节奏连放的放行闪光（闪光闸 + Director 限流）：任意 1.1 s 窗最多两段闪光（法阵出场、命中）→ 放行的相邻两发隔 > 2.0 s（ART-D6-FIX2 从 > 3.0 放宽，
    # 原来 gap 2.5 / 3.0 隔一发哑一发），1 秒滑窗里最多 1 发放行；被限流的那几发不点灯、不放余烬
    def rapid():
        lab.open(f"fx=D6&tier=high&seed=1&paused=1&once=1&evidence=1&hud=0&meter=off&gap=0.3{fq(primary)}")
        r = page.evaluate(JS_D6_RAPID, {"steps": 420})
        imp = r["impacts"]
        granted = [x["t"] for x in imp if x["flash"] > 0]
        win = max((sum(1 for y in granted if x <= y <= x + 1.0 + 1e-9) for x in granted), default=0)
        refused = [x for x in imp if x["flash"] == 0]
        spacing = min((b - a for a, b in zip(granted, granted[1:])), default=None)
        ok = (len(imp) >= 8 and win <= 1 and len(granted) >= 2 and spacing is not None and spacing > D6_GRANT_SPACING_MIN_S and len(refused) >= 1
              and all(not x["light"] and x["embersPeak"] == 0 and x["poolPeak"] == 0 and x["hotPeak"] == 0 for x in refused)
              and all(x["light"] and x["poolPeak"] > 0 for x in imp if x["flash"] > 0) and not lab.console)
        results.append(check("15-d6-rapid-limiter", ok, method, impacts=imp, grantedPerSecondMax=win, grantedSpacing=spacing, refused=len(refused), console=list(lab.console)))
    if on("rapid"):
        guarded("15-d6-rapid-limiter", rapid)

    # 命中那一帧不暗（ART-D6-FIX2 P1）：命中帧对前一帧的平均 RGB、高亮占比
    hit_rows: dict = {}
    for tier, q, seed in (D6_HIT_CASES if on("hit") else ()):
        tag = f"{tier}{'-noon' if 'noon' in q else ''}{'-close' if 'close' in q else '-mid'}-s{seed}"
        def hitframe(tag=tag, tier=tier, q=q, seed=seed):
            lab.open(f"fx=D6&tier={tier}&seed={seed}&paused=1&once=1&evidence=1&hud=0{q}{fq(primary)}")
            r = page.evaluate(JS_D6_HIT)
            a, b = r["prev"], r["hit"]
            ratio = b["meanLum"] / a["meanLum"] if a["meanLum"] else None
            ok = (r["hitStep"] > 0 and b["step"] == r["hitStep"] and a["step"] == r["hitStep"] - 1 and ratio is not None and ratio >= D6_HIT_MEAN_MIN
                  and b["brightPct"] >= D6_HIT_BRIGHT_MIN * a["brightPct"] and not _d6_console_unexpected(lab.console))
            hit_rows[tag] = {"hitStep": r["hitStep"], "prev": a, "hit": b, "meanRatio": round(ratio, 4) if ratio else None}
            results.append(check(f"15-d6-hit-{tag}", ok, method, limits={"mean": D6_HIT_MEAN_MIN, "bright": D6_HIT_BRIGHT_MIN}, console=list(lab.console), **hit_rows[tag]))
        guarded(f"15-d6-hit-{tag}", hitframe)
    if hit_rows:
        out["d6_hit_frames"] = hit_rows

    def det():
        lab.open(D6_QS + fq(primary))
        a = page.evaluate(JS_D4_SEEK_CAPTURE, {"ts": list(D6_GOLDEN_TIMES), "prefix": "d6-"})
        b = page.evaluate(JS_D4_SEEK_CAPTURE, {"ts": list(D6_GOLDEN_TIMES), "prefix": "d6-"})
        lab.open(D6_QS + fq(primary) + "&r=2")
        c = page.evaluate(JS_D4_SEEK_CAPTURE, {"ts": list(D6_GOLDEN_TIMES), "prefix": "d6-"})
        lab.open(D6_QS + f"&t={D6_GOLDEN_TIMES[2]}" + fq(primary))
        d = lab.capture("d6-load")
        ha, hb, hc = [x["hash"] for x in a], [x["hash"] for x in b], [x["hash"] for x in c]
        ok = ha == hb == hc and d["hash"] == ha[2] and len(set(ha)) == len(ha) and not lab.console
        results.append(check("15-d6-determinism", ok, method, backend=a[0]["backend"], seekA=ha, seekB=hb, reload=hc, loadAtT=d["hash"], console=list(lab.console)))
        out["d6_frames"] = {str(x["t"]): [x["hash"], x["brightPct"]] for x in a}
        if a[0]["backend"] == "WebGPU":
            got = {str(x["t"]): (x["hash"], float(x["brightPct"])) for x in a}
            good = (bool(D6_GOLDEN) and all(k in got and got[k][0] == v[0] and abs(got[k][1] - v[1]) < 5e-5 for k, v in D6_GOLDEN.items())
                    and len(D6_GOLDEN) == len(D6_GOLDEN_TIMES))
            results.append(check("15-d6-golden", good, method, backend="WebGPU", got={k: list(v) for k, v in got.items()}, golden={k: list(v) for k, v in D6_GOLDEN.items()}))
        else:
            results.append(check("15-d6-golden", None, method, backend=a[0]["backend"], reason="主后端不是 WebGPU，跳过 D6 全段金标对照"))
    if on("det"):
        guarded("15-d6-determinism", det)
        guarded("15-d6-drop-caps", lambda: page.evaluate(JS_DROP_CAPS, "d6-"))
    if not on("parity"):
        pass
    elif "webgpu" in have and "webgl" in have:
        for t in D6_PARITY_TIMES:
            def parity(t=t):
                lab.open(D6_QS + f"&t={t}")
                ga = lab.capture(f"d6-par-gpu-{t}")
                lab.open(D6_QS + f"&t={t}&forceWebGL=1")
                gb = lab.capture(f"d6-par-gl-{t}")
                c = lab.compare(f"d6-par-gpu-{t}", f"d6-par-gl-{t}")
                page.evaluate(JS_DROP_CAPS, "d6-par-")
                store = [x.get("storeError") for x in (ga, gb) if x.get("storeError")]
                ok = "error" not in c and c["meanAbsDiff"] <= RED["parity_mad"] and c["brightPctDiff"] <= RED["parity_bright_pp"]
                results.append(check(f"15-d6-parity-t{t}", ok, method, compare=c, **({"storeError": store} if store else {})))
            guarded(f"15-d6-parity-t{t}", parity)
    else:
        results.append(check("15-d6-parity", None, method, reason="需要两种后端都可用"))

    if args.d6_budget_out and len(budgets) == 3:
        by = (f"python tests/browser/lab_check.py --d6-budget-out，{time.strftime('%Y-%m-%d')}，{method}，"
              f"?fx=D6&tier=high|med|low&meter=full&seed=1{fq(primary)}，每档一轮完整（模拟 {D6_CYCLE_SIM_S} s），中景（默认机位）与近景（&cam=close）各量一遍，"
              f"高亮、闪光取两者里大的；overdraw：?meter=overdraw&paused=1&once=1&evidence=1 按固定步逐步量，中景、近景各量一遍，overdraw_layers 取两者里大的")
        doc = d1_budget(budgets, overdraw, by, "high", D6_MOBILE_NOTE)
        peaks_mid = {t: overdraw_peaks(o["frames"]) for t, o in overdraw.items() if o and o.get("available") and o.get("frames")}
        peaks_close = {t: overdraw_peaks(o["frames"]) for t, o in overdraw_close.items() if o and o.get("available") and o.get("frames")}
        peaks = _d4_merge_peaks(peaks_mid, peaks_close)
        _d4_apply_peaks(doc, peaks, "high")
        bright_table = _d4_apply_bright(doc, budgets, budgets_close, "high")
        hi = runs.get("high") or {}
        doc["_meta"]["d6"] = {
            "readings": {"mid": readings, "close": readings_close},
            "flash_cases": readings_extra,
            "bright_by_cam": bright_table,
            "bright_limit_pct": D6_BRIGHT_LIMIT_PCT,
            "flash_note": ("每发整招先过闪光闸（meteor-core meteorFlashGate(director)：按 director 共享，法阵按 1 + 2 份申请时配方缺省自动过闸；任意 1.1 s 宽的窗里"
                           "最多两段闪光 —— 法阵出场段、命中段 —— 放行的两发隔 > 2.0 s），过了闸才在法阵出场时按 1 + 2 份"
                           "向 Director.requestFlash 申请（全给才放行）；没过闸 / 被拒的整招暗画、哑火（震屏 × 0.25）。光池、爆炸白热与辉光、冲击壳自发光、熔缝白热、碎屑烧红、"
                           "余烬、瞬时光源都乘放行系数。flash_times_ms 是冲击组从命中算的 [0]。flash_cases 是闪光矩阵（种子 3 / 4 / 7 × 连放 0.3 / 0.4 / 0.5 s × "
                           "近景 / 正午近景 / 中景 × 三档 + WebGL2 high，每组 8 s）的实测每秒闪光峰值与高亮，seedUsed 是页面实际用到的种子"),
            "flash_table": out.get("d6_flash_table"),
            "n_windows_s": {k: list(v) for k, v in D6_WINDOWS.items()},
            "readable": out.get("d6_readable"),
            "timing": {t: {"lead_s": round((v["impFirst"] - v["readable"]) / 60, 4), "sight_lead_s": round((v["impFirst"] - v["sight"]) / 60, 4),
                           "hit_s": round(v["impFirst"] / 60, 4), "after_hit_s": round((v["impEnd"] - v["impFirst"]) / 60, 4),
                           "total_s": round((v["end"] - v["sigilFirst"] + 1) / 60, 4), "emitters": v["emitters"], "rocks": v["rocks"], "peak": v["peak"],
                           "compute": (v.get("info") or {}).get("compute")}
                       for t, v in runs.items() if v.get("impFirst", -1) > 0 and v.get("end", -1) > 0 and v.get("readable", -1) > 0},
            "timing_note": ("lead_s = 预警圈读得出（外圈揭示过半）到命中；sight_lead_s = 陨石出场到命中；after_hit_s = 冲击实例命中到回收（N3）；"
                            "total_s = 施放到全部回收（N7）。duration_ms 是 Director 实测各预设实例的最长寿命（法阵 1.74 s、冲击 2.0 s），不是整段演出"),
            "compute_note": ("K05 compute 击飞只在 high 且 WebGPU 后端：512 颗碎屑在 storage 缓冲里积分（一次绘制，不是 quarks 粒子，不计入 particles）；"
                             "其余档位与 WebGL2 回退用 quarks 爆散 64 颗（× 档位乘子）代替"),
            "scene_overdraw_layers": {t: (p.get("scene") or {}).get("layers") for t, p in peaks.items()},
            "overdraw_by_cam": {t: {name: {"mid": (peaks_mid.get(t) or {}).get(name, {}).get("layers"), "close": (peaks_close.get(t) or {}).get(name, {}).get("layers")}
                                    for name in sorted(set((peaks_mid.get(t) or {}).keys()) | set((peaks_close.get(t) or {}).keys()))}
                                for t in ("high", "med", "low")},
            "overdraw_close": {t: {name: _od_row(v, t) for name, v in p.items()} for t, p in peaks_close.items()},
            "overdraw_close_breakdown": {t: (o or {}).get("breakdown") for t, o in overdraw_close.items()},
            "post_passes": {t: [fx.get("post_passes") for fx in b.get("effects", [])] for t, b in budgets.items()},
            "budget_note": "post_passes 按「项」算：选择性 bloom（high / med）+ 扰动采样（high / med 的 distortion 通道，本示范不用）；记在法阵组上。draw_calls 只数特效；木桩是场景物体",
            "lead_s": round((hi["impFirst"] - hi["readable"]) / 60, 4) if hi.get("impFirst", -1) > 0 and hi.get("readable", -1) > 0 else None,
        }
        shape = {}
        for t, b in budgets.items():
            fx = {e["id"]: e for e in doc["effects"]} if t == "high" else {e["id"]: e for e in b.get("effects", [])}
            tr = doc["_meta"]["tiers"].get(t) or {}
            shape[t] = {
                "draw_calls": {k: (v.get("draw_calls"), v.get("draw_calls_max")) for k, v in fx.items()},
                "emitters": {k: v.get("emitters") for k, v in fx.items()},
                "bright": max(((tr.get(k) or {}).get("bright_coverage_pct") or 0) for k in fx) if fx else None,
                "overdraw": {k: (peaks.get(t) or {}).get(k, {}).get("layers") for k in list(fx) + ["scene"]},
                "flashes": {k: v.get("flash_times_ms") for k, v in fx.items()},
                "flashes_per_s": tr.get("peak_flashes_per_s"),
            }
        lim = PC_OVERDRAW_LIMITS
        mob = MOBILE_LIMITS
        low = doc["_meta"]["tiers"].get("low") or {}
        shape_ok = (all(all(dc is not None and mx is not None and dc <= mx for dc, mx in v["draw_calls"].values()) for v in shape.values())
                    and all(v["bright"] is not None and v["bright"] <= D6_BRIGHT_LIMIT_PCT for v in shape.values())
                    and all(all(x is not None and x <= lim[t] - 1 for x in v["overdraw"].values()) for t, v in shape.items())
                    and len(peaks_close) == 3 and len(peaks_mid) == 3
                    and all(v["flashes"].get("D6-impact") == [0] and v["flashes"].get("D6-telegraph") == [0] and v["flashes"].get("D6-meteor") == [] for v in shape.values())
                    and all((v["flashes_per_s"] or 0) <= RED["flashes_per_s"] for v in shape.values())
                    and all(isinstance(v, dict) and (v.get("emitters") or 0) <= mob["emitters"] - 1 and (v.get("draw_calls") or 0) <= mob["draw_calls"]
                            for k, v in low.items() if k != "scene" and isinstance(v, dict) and "emitters" in v))
        # overdraw 门槛：预算检查器的 PC 档上限（high 5 / med 4 / low 3，中景、近景取大的）再留 1 层余量（ART-D6-FIX P1-3）；余量另记在 overdraw_margin
        margin = {t: {k: (lim[t] - x if x is not None else None) for k, x in v["overdraw"].items()} for t, v in shape.items()}
        doc["_meta"]["d6"]["overdraw_margin"] = margin
        results.append(check("15-d6-budget-shape", shape_ok, method, limits=lim, mobile=mob, overdraw_margin=margin, **shape))
        Path(args.d6_budget_out).write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
        out["d6_budget_out"] = args.d6_budget_out


# ---------------------------------------------------------------------------
# D7「像素冲刺斩」（ART-D7）：X01 像素管线（pixelationPass 4 + 像素格对齐）+ X08 冲刺残影 + X09 新月刀光 + N1 像素命中（X03 / X05 色阶 + Bayer 0.55、X07 30 / 12 fps）
# ---------------------------------------------------------------------------
D7_QS = "fx=D7&seed=7&paused=1&hud=0"
D7_CYCLE_SIM_S = 4.2  # 两轮（每轮 2.0 s）多一点：常规节奏下 1 秒滑窗的闪光要量到两发
D7_LONG_SIM_S = 8.2  # 光敏门槛每组 >= 8 s（任务书：多种子 × 多间隔 × 近景 / 中景 / 正午）
D7_BRIGHT_LIMIT_PCT = 8.0  # 高亮峰值门槛（与 D6 同档；设计书 §3.2 D7 行没写数，按 HUD 变黄线）
D7_FLASH_NORMAL = 1  # 设计书 §3.2 D7 行：闪光 <= 1 次 / 秒（ART-D7-FIX：常规、连放、正午、像素 on / off 一律 <= 1）
D7_HIT_MS = 467  # 命中时刻（从施放起，ms）：挥满那一步 14 / 30 s（pixel-core.js dashTimes；ART-D7-FIX2 挥刀晚落位半步）
D7_GHOST_SHOW = {"high": 5, "med": 5, "low": 3}  # 同屏残影数（冲刺 5 步 × 寿命 0.16 s：high / med 5 个；low 上限 3 截掉最旧的）
D7_WINDOWS = {"N10": (1.4, 2.3), "N1": (0.3, 0.9)}  # vfx-matrix S1：N10 位移 1.4–2.3 s（施放 → 回到原位）、N1 命中 0.3–0.9 s（火花）
D7_SLASH = {"sweep": 0.06, "hold": 0.06, "trail": 0.24}  # X09（G1 §1.1）
D7_GHOST_CAP = {"high": 7, "med": 7, "low": 3}  # X08：最多 7 个，low 3 个
D7_SPARKS = {"high": 15, "med": 12, "low": 9}  # N1：9–15 颗
D7_MOBILE_NOTE = ("手机用 low 档（像素管线本身就把场景降到 1/16 像素；残影最多 3 个、火花 9 颗；没有 bloom，没有发射器，"
                  "整招 7 次以内的绘制：残影 3 + 刀光 1 + 命中 1 + 扬尘 2）。")
# 光敏：种子 × 节奏 × 机位 / 背景，每组模拟 >= 8 s；连放 ?gap= 秒（不蹲身，按间隔一直放）。(标签, 附加参数, 种子)
D7_FLASH_CASES = tuple(
    (f"s{seed}-{rt}-{view}", f"{rq}{vq}", seed)
    for seed in (1, 5)
    for rt, rq in (("normal", ""), ("gap0.25", "&gap=0.25"), ("gap0.4", "&gap=0.4"))
    for view, vq in (("close", "&cam=close"), ("mid", ""), ("noon-close", "&bg=noon&cam=close"), ("noon-mid", "&bg=noon"))
) + tuple(
    # ART-D7-FIX2：复审读到 2 的组合（近景、暗场、常规节奏、high）多种子、多后端、同一 URL 重跑（&rep= 实验室不认，只为区分标签）
    (f"s{seed}-normal-close{tag}", f"&cam=close{q}", seed)
    for seed, tag, q in ((13, "", ""), (13, "-rep2", "&rep=2"), (13, "-gl", "&forceWebGL=1"), (30, "", ""), (30, "-rep2", "&rep=2"), (7, "", ""), (9, "", ""),
                         (2, "-gl", "&forceWebGL=1"), (13, "-noon", "&bg=noon"), (13, "-off", "&pixel=0"))
) + (("s3-off-normal-close", "&pixel=0&cam=close", 3), ("s3-off-normal-mid", "&pixel=0", 3),
     ("s3-off-normal-noon-close", "&pixel=0&bg=noon&cam=close", 3), ("s3-off-normal-noon-mid", "&pixel=0&bg=noon", 3),
     ("s3-off-gap0.25-close", "&pixel=0&gap=0.25&cam=close", 3), ("s3-off-gap0.25-mid", "&pixel=0&gap=0.25", 3),
     ("s3-off-gap0.25-noon-close", "&pixel=0&gap=0.25&bg=noon&cam=close", 3), ("s3-low-gap0.25-noon-close", "&gap=0.25&bg=noon&cam=close&tier=low", 3))
D7_GOLDEN_TIMES = (0.3, 0.37, 0.4, 0.44, 0.48, 0.66, 0.8)
# 全段金标（WebGPU，?fx=D7&seed=7&paused=1&hud=0，__lab.seek 到各时刻读回）：冲刺第 4 步（残影 4 个、本体不画）/ 落位抬刀 / 挥出 48%（抬刀姿势）/
# 挥出 97%（挥刀姿势）/ 命中顿帧（本体挥刀定格、白主帧、放射火花、木桩受击）/ 顿帧后 trail / trail 尾段断开。
# 画面有意改动时重录并在这里写明原因。ART-D7-FIX 重录：命中定格本体、取景、残影每步一个、挥出 outQuad、头放大加眼带、正午暗描边、暖色放射火花、只有 high 画扬尘。
# ART-D7-FIX2 重录：挥刀晚落位半步（刀光与姿势同步，命中 14 / 30 s）、残影改 Bayer 抖动 + 三个冲刺姿势 + 脖子缝、长放射火花、抖动扬尘、
# 刀光 trail 从尾往头降档、正午刀光换青色阶、中景前推取景、震屏建议 0.4。
# 复审 P2 收口重录（FIX2 时 d2d246ac / fe9fe9c9 / a31342f9 / e8bb0147 / c842bd71 / 31402e14 / 52cd8b84）：扬尘改实心团 + 抖动边（0.3–0.48 的扬尘）、
# 木桩受击改慢摆 0.13 m（0.48–0.8 的木桩）。残影正午不抬档只影响正午，不在金标里。
D7_GOLDEN: dict[str, tuple[str, float]] = {
    "0.3": ("57e9e5f5", 0.708),
    "0.37": ("5eabac21", 0.3147),
    "0.4": ("efd666fe", 0.51),
    "0.44": ("52f044d9", 0.6944),
    "0.48": ("590100da", 1.2343),
    "0.66": ("769f8570", 1.1041),
    "0.8": ("b707ab59", 0.6022),
}
D7_PARITY_TIMES = (0.37, 0.62)
# 像素格稳定性（相机平移，?pan=1）：焦点（木桩上 1 m）一带 ROI（宽 2·rx、高 2·ry 低分辨率像素，含木桩和它前后的地面）逐像素比 RGB，
# 相邻两帧在 ±3 像素内取最优整数平移，对齐后 |ΔR| + |ΔG| + |ΔB| > diff 的像素占 ROI 的比例 = 游动比。参照：同一段平移关掉像素格对齐（?snap=0）。
# 干净窗口：once=1、t0 = 2.0 s 起 48 步（60 Hz，0.8 s）—— 招式在 0.83 s（实例时钟）收完、角色本体时钟 1.73 s（墙钟 1.9 s）回到原位，窗口里逐帧核对
# 没有在场的特效实例、角色不动，只有静物和平移。ART-D7-FIX 改量法：原来只量木桩一带暖色的二值轮廓、窗口还包进了下一发特效。
# 门槛：对齐开的平均游动比 <= 对齐关 × 0.5（中景、近景都要）。焦平面外的地面有视差，透视相机去不掉，所以对齐开也不是 0。
D7_PAN = {"t0": 2.0, "frames": 48, "every": 1, "rx": 16, "ry": 22, "diff": 12, "ratio": 0.5}
# 闪光余量（ART-D7-FIX2）：只数「几次」量不出离门槛多远（复审：同一组合 6 次里 4 次读 2）。这里直接读闪光计数器里每个 10° 窗口
# 「最近 50 ms 同向翻转的块数」的峰值（rise / fall），和它判一次跳变的门槛 need（64×36 块网格下 63）比，按招式阶段分开记：
# 冲刺（0.18–0.39 s）、挥刀命中（0.39–0.75 s）、收招（0.75–2 s）。门槛：暗场（近景、中景、像素 off）冲刺段 <= need × 0.75 ——
# 冲刺残影不构成跳变；正午各组冲刺段 < need（正午里本体起跑 / 落位本身就占大头，见 p2-notes §16.2）。命中段允许过门槛（这一招唯一的那次闪光）。
# 复审 P2 收口：正午另加像素 off 近景、相机平移（?pan=1）近景两组（原来门槛外实测 60 / 51、63 / 62，后者顶到 need）。
D7_MARGIN_CASES = (("dark-close", "&cam=close", 13), ("dark-mid", "", 13), ("off-close", "&cam=close&pixel=0", 13),
                   ("noon-close", "&cam=close&bg=noon", 13), ("noon-mid", "&bg=noon", 13),
                   ("noon-off-close", "&cam=close&bg=noon&pixel=0", 13), ("noon-pan-close", "&cam=close&bg=noon&pan=1", 13))
D7_MARGIN_DASH_DARK = 0.75
# 闪光读数（三档 × 中景 / 近景、闪光余量各组）同一 URL 量几遍：单次读数随采样相位在 0、1 之间翻（复审 P2），记每一遍、按最大的判和导出
D7_REPEATS = 3
D7_MARGIN_PHASES = {"dash": (0.18, 0.39), "slash_hit": (0.39, 0.75), "follow": (0.75, 2.0)}

# 闪光余量：包一层闪光计数器的 feed，逐采样记 rise / fall（块数）与采样时刻对应的模拟时间；量完还原
JS_D7_MARGIN = """async (o) => {
  const fm = __lab.meter.flash, m = __lab.meter, d = __lab.director;
  const feed0 = fm.feed, upd0 = m.update, simAt = new Map(), log = [], den = fm.win.ww * fm.win.wh;
  m.update = function (nowS, opt) { simAt.set(nowS, d.time); return upd0.call(this, nowS, opt); };
  fm.feed = function (t, y) { const r = feed0.call(this, t, y); const s = simAt.get(t);
    if (s !== undefined) log.push([s, Math.round(r.rise * den), Math.round(r.fall * den)]); return r; };
  try {
    __lab.replay();
    await new Promise((res, rej) => { const t0 = performance.now(); const f = () => {
      if (d.time >= o.simT) res(); else if (performance.now() - t0 > 120000) rej(new Error('模拟时间 120 s 内没走到 ' + o.simT)); else requestAnimationFrame(f); };
      requestAnimationFrame(f); });
  } finally { fm.feed = feed0; m.update = upd0; }
  const phases = {};
  for (const [k, [a, b]] of Object.entries(o.phases)) {
    const xs = log.filter((x) => x[0] >= o.skip && (x[0] % o.cycle) >= a && (x[0] % o.cycle) < b);
    phases[k] = { rise: Math.max(0, ...xs.map((x) => x[1])), fall: Math.max(0, ...xs.map((x) => x[2])), samples: xs.length };
  }
  return { need: fm.win.need, window: [fm.win.ww, fm.win.wh], phases, samples: log.length, seed: d.seed, flash: __lab.meterPeaks().flashes1s };
}"""

# 结构与节奏：从 0 逐步走完一轮（once），记 hit 事件、残影 / 火花 / 白主帧 / 刀光各段时刻（实例时钟）、30 fps / 12 fps 步进、角色回到原位的时刻、层清单
JS_D7_RUN = """async (o) => {
  const d = __lab.director;
  __lab.seek(0);
  const hits = [];
  d.on('hit', (e) => hits.push({ t: +e.t.toFixed(4), role: e.role, hitStop: e.hitStop, shake: +e.shake.toFixed(4), power: e.power }));
  const st = { first: -1, end: -1, ghostMax: 0, aliveMax: 0, sparkMax: 0, starSteps: 0, cresFirst: null, cresLast: null, sweepEnd: null, holdEnd: null,
    sparkFirst: null, sparkLast: null, hitT: null, home: null, conc: 0, recTimes: [], vhSteps: [], poseSteps: [], drawMax: 0,
    sweepStates: [], emptySteps: 0, hiddenSteps: 0, stopSteps: 0, stopHidden: 0, stopPoses: [], kickMax: 0 };
  let prevVh = null, prevPose = null, info = null, prevVt = null, left = false;
  for (let s = 1; s <= o.steps; s++) {
    await __vfx.step(1);
    d.beforeRender();
    st.conc = Math.max(st.conc, d.kernel.activeCount);
    st.drawMax = Math.max(st.drawMax, d.footprintLive().drawCalls);
    const dm = __vfx.demo();
    for (const inst of d._all) {
      if (inst.def.id !== 'dash' || !inst.slot || !inst.slot.active) continue;
      if (st.first < 0) st.first = s;
      const t = inst.t;
      st.ghostMax = Math.max(st.ghostMax, inst.ghostsLive);
      st.aliveMax = Math.max(st.aliveMax, inst.ghostsAlive);
      // 冲刺段本体不画时，这一帧要有可读的主体（残影）；顿帧期间本体要在（挥刀定格）、木桩要有反应
      if (!dm.hero.visible) { st.hiddenSteps++; if (inst.ghostsLive === 0) st.emptySteps++; }
      if (d.hitStop) { st.stopSteps++; if (!dm.hero.visible) st.stopHidden++; if (!st.stopPoses.includes(dm.hero.pose)) st.stopPoses.push(dm.hero.pose); st.kickMax = Math.max(st.kickMax, Math.abs(dm.stakeKick)); }
      st.sparkMax = Math.max(st.sparkMax, inst.sparkLive);
      if (inst.sparkLive > 0) { if (st.sparkFirst === null) st.sparkFirst = t; st.sparkLast = t; }
      if (inst.hit.material.userData.u.star.value > 0) st.starSteps++;
      const CU = inst.crescent.material.userData.u;
      if (inst.crescent.visible) {
        if (st.cresFirst === null) st.cresFirst = t;
        st.cresLast = t;
        if (st.sweepEnd === null && CU.vh.value >= 0.999) st.sweepEnd = t;
        if (CU.vh.value > 1e-3 && CU.vh.value < 0.999 && !st.sweepStates.includes(+CU.vh.value.toFixed(4))) st.sweepStates.push(+CU.vh.value.toFixed(4));
        if (st.holdEnd === null && prevVt !== null && CU.vt.value > prevVt + 1e-9) st.holdEnd = t;
      }
      if (prevVh !== null && CU.vh.value !== prevVh) st.vhSteps.push(s);
      prevVh = CU.vh.value; prevVt = CU.vt.value;
      if (inst.hitSent && st.hitT === null) st.hitT = t;
      st.recTimes = inst.rec.map((r) => +r.t.toFixed(5));
      info = inst.inspect();
    }
    if (dm.hero.pose !== prevPose && prevPose !== null && dm.hero.t !== null) st.poseSteps.push(dm.hero.t);
    prevPose = dm.hero.pose;
    const dx = dm.hero.pos[0] - dm.path.start[0], dz = dm.hero.pos[2] - dm.path.start[2];
    if (Math.hypot(dx, dz) > 0.05) left = true;
    else if (left && st.home === null && dm.hero.t !== null) st.home = dm.hero.t;
    if (st.first > 0 && st.end < 0 && d.kernel.activeCount === 0) st.end = s;
    if (st.end > 0 && st.home !== null) break;
  }
  const m = d.layerManifest('dash');
  return Object.assign(st, { hits, info, lint: m ? { lint: m.lint.map((x) => x.code), roles: [...new Set(m.layers.map((l) => l.role))] } : null,
    tier: d.tier, backend: __lab.backend, pipe: __lab.pipeOptions(), casts: __vfx.casts(), pixel: __vfx.demo().pixel,
    systems: d._all.filter((i) => i.def.id === 'dash').map((i) => i.systems.length) });
}"""

# 连放（?gap=0.3、once 连放）的放行闪光：逐步走，记每发的放行系数、白主帧、火花数、回声弧；1 秒窗口里放行的 <= 1 发
JS_D7_RAPID = """async (o) => {
  const d = __lab.director;
  __lab.seek(0);
  const rec = new Map();
  for (let s = 1; s <= o.steps; s++) {
    await __vfx.step(1);
    for (const inst of d._all) {
      if (inst.def.id !== 'dash' || !inst.slot || !inst.slot.active) continue;
      let r = rec.get(inst.spawnIndex);
      if (!r) { r = { t: +d.time.toFixed(4), flash: inst.flash, starPeak: 0, sparkPeak: 0, echoPeak: 0, hotPeak: 0 }; rec.set(inst.spawnIndex, r); }
      const CU = inst.crescent.material.userData.u;
      r.starPeak = Math.max(r.starPeak, inst.hit.material.userData.u.star.value);
      r.sparkPeak = Math.max(r.sparkPeak, inst.sparkLive);
      r.echoPeak = Math.max(r.echoPeak, CU.ek.value);
      r.hotPeak = Math.max(r.hotPeak, CU.hot.value);
    }
  }
  return { casts: __vfx.casts(), dashes: [...rec.values()] };
}"""

# 像素 on / off：X 键切换（重建管线），画面要变、切回来要和原来逐像素相同
JS_D7_TOGGLE = """async (o) => {
  const grab = async (label) => {
    __lab.seek(o.t);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return __lab.capture(label);
  };
  const a = await grab('d7-tg-a');
  const p0 = __lab.pipeOptions();
  __vfx.key('KeyX');
  const b = await grab('d7-tg-b');
  const p1 = __lab.pipeOptions();
  __vfx.key('KeyX');
  const c = await grab('d7-tg-c');
  const p2 = __lab.pipeOptions();
  const ab = __lab.compare('d7-tg-a', 'd7-tg-b');
  for (const k of ['a', 'b', 'c']) localStorage.removeItem('vfxlab:cap:d7-tg-' + k);
  return { pixel: [!!p0.pixel, !!p1.pixel, !!p2.pixel], bloom: [!!p0.bloom, !!p1.bloom, !!p2.bloom], hash: [a.hash, b.hash, c.hash], changed: ab.changedPixels, total: ab.totalPixels };
}"""

# 像素格稳定性：从 t0 起每步读回像素管线的低分辨率目标（readLowRes 给 0..255 sRGB），取焦点（木桩上 1 m）一带 ROI，相邻两帧在 ±3 像素内找最优整数平移，
# 对齐后 RGB 差（|ΔR| + |ΔG| + |ΔB|）> diff 的像素占 ROI 的比例 = 游动比。窗口里逐帧记在场的特效实例数与角色位置（干净窗口：都要是 0 / 不动）。
JS_D7_PAN = """async (o) => {
  __lab.seek(o.t0);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const frames = [], active = [], heroPos = [];
  for (let i = 0; i <= o.frames; i++) {
    if (i > 0) await __vfx.step(o.every);
    const r = await __vfx.demo().readLowRes();
    if (!r) return { error: '像素管线没开' };
    frames.push(r);
    active.push(__lab.director.kernel.activeCount);
    heroPos.push(__vfx.demo().hero.pos.join(','));
  }
  const pairs = [];
  for (let i = 1; i < frames.length; i++) {
    const a = frames[i - 1], b = frames[i], w = b.w;
    const cx = Math.round(b.focus[0]), cy = Math.round(b.focus[1]);
    const x0 = Math.max(4, cx - o.rx), x1 = Math.min(w - 4, cx + o.rx), y0 = Math.max(4, cy - o.ry), y1 = Math.min(b.h - 4, cy + o.ry);
    let best = null;
    for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
      let bad = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const ia = ((y - dy) * a.w + (x - dx)) * 4, ib = (y * w + x) * 4;
        if (Math.abs(a.px[ia] - b.px[ib]) + Math.abs(a.px[ia + 1] - b.px[ib + 1]) + Math.abs(a.px[ia + 2] - b.px[ib + 2]) > o.diff) bad++;
      }
      if (!best || bad < best.bad || (bad === best.bad && Math.abs(dx) + Math.abs(dy) < Math.abs(best.dx) + Math.abs(best.dy))) best = { bad, dx, dy };
    }
    pairs.push({ swim: best.bad / ((x1 - x0) * (y1 - y0)), dx: best.dx, dy: best.dy, area: (x1 - x0) * (y1 - y0) });
  }
  const swims = pairs.map((p) => p.swim);
  return { pairs: pairs.length, maxSwim: +Math.max(...swims).toFixed(5), meanSwim: +(swims.reduce((s, x) => s + x, 0) / swims.length).toFixed(5),
    swimFrames: swims.filter((x) => x > 0).length, area: pairs.length ? pairs[0].area : 0,
    moved: pairs.reduce((s, p) => s + Math.abs(p.dx) + Math.abs(p.dy), 0), activeMax: Math.max(...active), heroMoves: new Set(heroPos).size - 1,
    t0: o.t0, t1: +__lab.director.time.toFixed(3), snap: __vfx.demo().pipe };
}"""


def _d7_run_ok(r: dict, tier: str, be: str) -> tuple[bool, dict]:
    """JS_D7_RUN 的结果按档位判：一次 hit（role dash、顿帧 0.17）、刀光 sweep / hold / trail 0.06 / 0.06 / 0.24（实例时钟，容差 1/30 s）、命中在挥完那一刻、
    残影记在 1/30 s 网格上、同时 <= 7（low 3）、火花颗数、白主帧 2 帧（30 fps；顿帧期间照播）、火花 0.3–0.9 s（N1）、角色施放 → 回原位 1.4–2.3 s（N10）、
    刀光每次变化隔 >= 2 步（30 fps 步进）、角色姿势每次变化隔 >= 1/12 s（12 fps）、没有 bloom、没有发射器、像素管线 pixelSize 4、层清单无问题。"""
    tol = 1 / 30 + 1e-6
    ev = r["hits"]
    sweep = (r["sweepEnd"] - r["cresFirst"]) if r["sweepEnd"] is not None and r["cresFirst"] is not None else None
    hold = (r["holdEnd"] - r["sweepEnd"]) if r["holdEnd"] is not None and r["sweepEnd"] is not None else None
    life = (r["cresLast"] - r["cresFirst"]) if r["cresLast"] is not None and r["cresFirst"] is not None else None
    sparks_s = (r["sparkLast"] - r["sparkFirst"]) if r["sparkLast"] is not None and r["sparkFirst"] is not None else None
    rec = r["recTimes"]
    on_grid = all(abs(x * 30 - round(x * 30)) < 1e-3 for x in rec) and all(b - a >= 1 / 30 - 1e-4 for a, b in zip(rec, rec[1:]))
    vh_gaps = [b - a for a, b in zip(r["vhSteps"], r["vhSteps"][1:])]
    pose_gaps = [b - a for a, b in zip(r["poseSteps"], r["poseSteps"][1:])]
    info = r.get("info") or {}
    facts = {"sweep_s": sweep, "hold_s": hold, "slash_life_s": life, "hit_t": r["hitT"], "sweep_end": r["sweepEnd"], "sparks_s": sparks_s,
             "home_s": r["home"], "ghost_max": r["ghostMax"], "ghost_cap": D7_GHOST_CAP[tier], "records": len(rec), "spark_max": r["sparkMax"],
             "want_sparks": D7_SPARKS[tier], "star_steps": r["starSteps"], "vh_min_gap_steps": min(vh_gaps) if vh_gaps else None,
             "pose_min_gap_s": min(pose_gaps) if pose_gaps else None, "draw_max": r["drawMax"], "systems": r["systems"], "conc": r["conc"],
             "ghost_alive_max": r["aliveMax"], "want_ghosts": D7_GHOST_SHOW[tier], "sweep_states": r["sweepStates"], "hidden_steps": r["hiddenSteps"],
             "empty_steps": r["emptySteps"], "hitstop_steps": r["stopSteps"], "hitstop_hidden": r["stopHidden"], "hitstop_poses": r["stopPoses"],
             "stake_kick_max": r["kickMax"]}
    conds = {
        "hit": len(ev) == 1 and ev[0]["role"] == "dash" and abs(ev[0]["hitStop"] - 0.17) < 1e-9,
        "sweep": sweep is not None and abs(sweep - D7_SLASH["sweep"]) <= tol,
        "hold": hold is not None and abs(hold - D7_SLASH["hold"]) <= tol,
        "slash_life": life is not None and abs(life - sum(D7_SLASH.values())) <= tol + 1 / 30,
        "hit_at_sweep_end": r["hitT"] is not None and r["sweepEnd"] is not None and abs(r["hitT"] - r["sweepEnd"]) <= tol,
        "ghost_grid": on_grid and len(rec) >= 3,
        "ghost_cap": 1 <= r["ghostMax"] <= D7_GHOST_CAP[tier],
        # 同屏残影：high / med 达到 5 个；low 正好 3 个且同时活着的多于 3 个（上限真的在截）
        "ghost_show": r["ghostMax"] == D7_GHOST_SHOW[tier] and (tier != "low" or r["aliveMax"] > D7_GHOST_CAP["low"]),
        # sweep 在 30 fps 下读出 >= 2 个不同的挥出姿态（头在 0 和 1 之间）
        "sweep_states": len(r["sweepStates"]) >= 2,
        # 冲刺段本体不画的每一帧都有残影；顿帧期间本体一直在、是挥刀姿势（一种），木桩有反应
        "subject": r["hiddenSteps"] >= 1 and r["emptySteps"] == 0,
        "hitstop_hero": r["stopSteps"] >= 8 and r["stopHidden"] == 0 and len(r["stopPoses"]) == 1,
        "stake_kick": r["kickMax"] > 0.02,
        "sparks": r["sparkMax"] == D7_SPARKS[tier],
        "star_2_frames": r["starSteps"] in (4, 5),
        "N1": sparks_s is not None and D7_WINDOWS["N1"][0] <= sparks_s + 1 / 60 <= D7_WINDOWS["N1"][1],
        "N10": r["home"] is not None and D7_WINDOWS["N10"][0] <= r["home"] <= D7_WINDOWS["N10"][1],
        "fx_30fps": bool(vh_gaps) and min(vh_gaps) >= 2,
        "pose_12fps": bool(pose_gaps) and min(pose_gaps) >= 1 / 12 - 1e-3,
        "pipe": not (r["pipe"] or {}).get("bloom") and (r["pipe"] or {}).get("pixelSize") == 4,
        "no_emitters": all(n == 0 for n in r["systems"]),
        "flash_granted": info.get("flash") == 1,
        "once": r["casts"] == 1 and r["conc"] == 1,
        "lint": r["lint"] is not None and r["lint"]["lint"] == [] and len(r["lint"]["roles"]) >= 5,
    }
    facts["failed"] = [k for k, v in conds.items() if not v]
    ok = all(conds.values())
    return ok, facts


def run_d7(lab: "Lab", page, have: list[str], primary: str | None, fq, method: str, results: list[dict], guarded, args, out: dict) -> None:
    """D7 的浏览器检查：加载、三档红线（高亮、闪光 <= 1 次/秒、全屏警报、没有 bloom；中景、近景各量）、种子 × 节奏 × 机位 / 正午 / 像素 off 的光敏（每组 >= 8 s）、
    结构与节奏（N5 / N10 / N1、30 / 12 fps 步进、残影上限、火花颗数）、连放的放行闪光、像素 on / off 切换、像素格稳定性（相机平移）、确定性与全段金标、两种后端对照；
    --d7-budget-out 时另导出预算 JSON（overdraw 中景、近景各量一遍取大的，每项至少留 1 层余量）。"""
    if not primary:
        results.append(check("16-d7", None, method, reason="没有可用后端"))
        return
    parts = set((args.d7_parts or "load,tiers,flash,margin,run,rapid,toggle,pan,det,parity").split(","))
    on = lambda name: name in parts or (name == "run" and bool(args.d7_budget_out))  # noqa: E731
    for be in (have if on("load") else []):
        def load(be=be):
            info_ = lab.open(f"fx=D7&tier=high&meter=full&seed=1{fq(be)}")
            page.wait_for_timeout(1200)
            actual = page.evaluate("() => __vfx.actual()")
            note = page.evaluate("() => (document.getElementById('hud') || {}).textContent || ''")
            ok = (actual["demo"] == "D7" and actual["cam"] is None and info_["backend"] == ("WebGPU" if be == "webgpu" else "WebGL2")
                  and "X 键" in note and "?pixel=0" in note and not lab.console)
            results.append(check(f"16-d7-load-{be}", ok, method, backend=info_["backend"], demo=actual["demo"], cam=actual["cam"], hud_keys="X 键" in note,
                                 console=list(lab.console)))
        guarded(f"16-d7-load-{be}", load)

    budgets, budgets_close, overdraw, overdraw_close, readings, readings_close = {}, {}, {}, {}, {}, {}
    for tier in (("high", "med", "low") if on("tiers") or args.d7_budget_out else ()):
        def tiers(tier=tier):
            for cam, tag, store, bstore in (("", "", readings, budgets), ("&cam=close", "-close", readings_close, budgets_close)):
                # 同一 URL 量 D7_REPEATS 遍取最大（复审 P2：单次读数随采样相位在 0、1 之间翻，预算文件里的数没法逐位复现）；
                # 预算 JSON 取闪光读数最大的那一遍，samples 记每一遍的读数
                reps, ok, bloom, best = [], True, False, None
                for _ in range(D7_REPEATS):
                    lab.open(f"fx=D7&tier={tier}&meter=full&seed=1{cam}{fq(primary)}")
                    r = page.evaluate(JS_WAIT_SIM, D7_CYCLE_SIM_S)
                    bloom = bloom or page.evaluate("() => !!__lab.pipeOptions().bloom")
                    ok = ok and (r["peakBrightPct"] <= D7_BRIGHT_LIMIT_PCT and r["peakFlashesPerS"] <= D7_FLASH_NORMAL
                                 and r["alarms"] == 0 and r["meterSamples"] > 0 and not lab.console)
                    reps.append(r)
                    if best is None or r["peakFlashesPerS"] > best[0]["peakFlashesPerS"]:
                        best = (r, page.evaluate("() => __lab.budgetJson()") if args.d7_budget_out else None)
                r = best[0]
                ok = ok and not bloom
                store[tier] = {"peakBrightPct": max(x["peakBrightPct"] for x in reps), "peakFlashesPerS": max(x["peakFlashesPerS"] for x in reps),
                               "alarms": max(x["alarms"] for x in reps), "flash_samples": [x["peakFlashesPerS"] for x in reps],
                               "bright_samples": [x["peakBrightPct"] for x in reps]}
                results.append(check(f"16-d7-tier-{tier}{tag}", ok, method, bright_limit_pct=D7_BRIGHT_LIMIT_PCT, flash_limit=D7_FLASH_NORMAL, bloom=bloom,
                                     console=list(lab.console), flash_samples=store[tier]["flash_samples"], **r))
                if args.d7_budget_out:
                    bstore[tier] = best[1]
            if args.d7_budget_out:
                for cam, store in (("", overdraw), ("&cam=close", overdraw_close)):
                    lab.open(f"fx=D7&tier={tier}&seed=1&meter=overdraw&paused=1&once=1&evidence=1&hud=0{cam}{fq(primary)}")
                    g = page.evaluate(JS_OVERDRAW_GPU, {"every": 1, "maxStep": 600})
                    if g.get("available"):
                        pk = overdraw_peaks(g["frames"])
                        g["breakdown"] = page.evaluate(JS_OVERDRAW_BREAKDOWN, {k: v["step"] for k, v in pk.items() if k != "scene"})
                    store[tier] = g
        guarded(f"16-d7-tier-{tier}", tiers)

    # 光敏：种子 × 节奏（常规 / 连放 0.25 s / 0.4 s）× 近景 / 中景 / 正午，像素 off、low 档另量几组；每组模拟 8.2 s。
    # 一律 <= 1 次/秒（设计书 D7 行；ART-D7-FIX 起连放也按 1）；高亮 <= 8%、全屏警报 0；核对 URL 里的种子真的生效（Director 的 seed）
    readings_extra: dict = {}
    for tag, q, seed in (D7_FLASH_CASES if on("flash") else ()):
        def extra(tag=tag, q=q, seed=seed):
            tier = "" if "tier=" in q else "&tier=high"
            lab.open(f"fx=D7{tier}&meter=full&seed={seed}{q}{fq(primary)}")
            r = page.evaluate(JS_WAIT_SIM, D7_LONG_SIM_S)
            got_seed = page.evaluate("() => __lab.director.seed")
            limit = D7_FLASH_NORMAL
            ok = (r["peakBrightPct"] <= D7_BRIGHT_LIMIT_PCT and r["peakFlashesPerS"] <= limit and r["alarms"] == 0 and r["meterSamples"] > 0
                  and got_seed == seed and r["simT"] >= 8.0 and not lab.console)
            readings_extra[tag] = {"peakBrightPct": r["peakBrightPct"], "peakFlashesPerS": r["peakFlashesPerS"], "alarms": r["alarms"], "seed": got_seed, "simT": r["simT"]}
            results.append(check(f"16-d7-flash-{tag}", ok, method, bright_limit_pct=D7_BRIGHT_LIMIT_PCT, flash_limit=limit, seed=got_seed, console=list(lab.console), **r))
        guarded(f"16-d7-flash-{tag}", extra)
    out["d7_flash_cases"] = readings_extra

    # 闪光余量（见 D7_MARGIN_CASES）：每组模拟 4.2 s（两轮），去掉开头 0.1 s（replay 前在途的读回）
    margins: dict = {}
    for tag, q, seed in (D7_MARGIN_CASES if on("margin") else ()):
        def margin(tag=tag, q=q, seed=seed):
            # 同一 URL 量 D7_REPEATS 遍，各阶段 rise / fall 取最大、flash 取最大（门槛按最坏的一遍判），samples 记每一遍
            reps = []
            for _ in range(D7_REPEATS):
                lab.open(f"fx=D7&tier=high&meter=full&seed={seed}{q}{fq(primary)}")
                reps.append(page.evaluate(JS_D7_MARGIN, {"simT": D7_CYCLE_SIM_S, "cycle": 2.0, "skip": 0.1, "phases": {k: list(v) for k, v in D7_MARGIN_PHASES.items()}}))
            r = dict(reps[0])
            r["phases"] = {k: {"rise": max(x["phases"][k]["rise"] for x in reps), "fall": max(x["phases"][k]["fall"] for x in reps),
                               "samples": min(x["phases"][k]["samples"] for x in reps),
                               "by_rep": [[x["phases"][k]["rise"], x["phases"][k]["fall"]] for x in reps]} for k in reps[0]["phases"]}
            r["flash"] = max(x["flash"] for x in reps)
            r["flash_samples"] = [x["flash"] for x in reps]
            need, dash = r["need"], r["phases"]["dash"]
            lim = need * (1.0 if tag.startswith("noon") else D7_MARGIN_DASH_DARK)
            peak = max(dash["rise"], dash["fall"])
            ok = dash["samples"] > 10 and (peak < lim if tag.startswith("noon") else peak <= lim) and r["flash"] <= D7_FLASH_NORMAL and not lab.console
            margins[tag] = {"need": need, "dash_limit": round(lim, 1), **{k: {"rise": v["rise"], "fall": v["fall"], "by_rep": v["by_rep"]} for k, v in r["phases"].items()},
                            "flash": r["flash"], "flash_samples": r["flash_samples"]}
            results.append(check(f"16-d7-margin-{tag}", ok, method, need=need, dash_limit=round(lim, 1), phases=r["phases"], flash=r["flash"],
                                 flash_samples=r["flash_samples"], seed=r["seed"],
                                 console=list(lab.console)))
        guarded(f"16-d7-margin-{tag}", margin)
    out["d7_margins"] = margins

    runs: dict = {}
    for tier in (("high", "med", "low") if on("run") else ()):
        def structure(tier=tier):
            lab.open(f"fx=D7&tier={tier}&seed=1&paused=1&once=1&evidence=1&hud=0&meter=off{fq(primary)}")
            r = page.evaluate(JS_D7_RUN, {"steps": 240})
            runs[tier] = r
            ok, facts = _d7_run_ok(r, tier, primary)
            results.append(check(f"16-d7-run-{tier}", ok, method, console=list(lab.console), facts=facts, hit_events=r["hits"], info=r["info"], lint=r["lint"]))
        guarded(f"16-d7-run-{tier}", structure)
    if "webgl" in have and primary != "webgl" and on("run"):
        def structure_gl():
            lab.open("fx=D7&tier=high&seed=1&paused=1&once=1&evidence=1&hud=0&meter=off&forceWebGL=1")
            r = page.evaluate(JS_D7_RUN, {"steps": 240})
            ok, facts = _d7_run_ok(r, "high", "webgl")
            results.append(check("16-d7-run-high-webgl", ok, method, console=list(lab.console), facts=facts))
        guarded("16-d7-run-high-webgl", structure_gl)

    # 连放的放行闪光（整招一次申请 3 份）：1 秒滑窗里放行的 <= 1 发；被拒的那几发没有白主帧、没有回声弧、火花 <= 3、刀光到第 1 档为止（once=1：只放头 2 s，0.3 s 一发共 7 发）
    def rapid():
        lab.open(f"fx=D7&tier=high&seed=1&paused=1&once=1&evidence=1&hud=0&meter=off&gap=0.3{fq(primary)}")
        r = page.evaluate(JS_D7_RAPID, {"steps": 300})
        ds = r["dashes"]
        granted = [x["t"] for x in ds if x["flash"] > 0]
        win = max((sum(1 for y in granted if x <= y <= x + 1.0 + 1e-9) for x in granted), default=0)
        refused = [x for x in ds if x["flash"] == 0]
        ok = (len(ds) >= 6 and win <= 1 and len(refused) >= 4
              and all(x["starPeak"] == 0 and x["echoPeak"] == 0 and x["sparkPeak"] <= 3 and x["hotPeak"] <= 0.5 for x in refused)
              and all(x["starPeak"] > 0 and x["sparkPeak"] > 3 for x in ds if x["flash"] > 0) and not lab.console)
        results.append(check("16-d7-rapid-limiter", ok, method, dashes=ds, grantedPerSecondMax=win, refused=len(refused), console=list(lab.console)))
    if on("rapid"):
        guarded("16-d7-rapid-limiter", rapid)

    # 像素 on / off（X 键）：on → off 画面变（变化像素 >= 10%），切回 on 与原来逐像素相同；两种都不开 bloom
    def toggle():
        lab.open(f"fx=D7&tier=high&seed=1&paused=1&hud=0{fq(primary)}")
        r = page.evaluate(JS_D7_TOGGLE, {"t": 0.62})
        ok = (r["pixel"] == [True, False, True] and r["bloom"] == [False, False, False] and r["hash"][0] == r["hash"][2] and r["hash"][0] != r["hash"][1]
              and r["changed"] >= 0.1 * r["total"] and not lab.console)
        out["d7_toggle"] = r
        results.append(check("16-d7-pixel-toggle", ok, method, console=list(lab.console), **r))
    if on("toggle"):
        guarded("16-d7-pixel-toggle", toggle)

    # 像素格稳定性：相机平移（?pan=1）时焦点一带的 RGB 游动比，干净窗口（没有特效、角色不动）；对齐开（默认）的平均游动比 <= 对齐关（?snap=0）× ratio，
    # 中景、近景都要；相机这一段确实走了几个像素
    def pan():
        got = {}
        for tag, q in (("snap", ""), ("nosnap", "&snap=0")):
            for cam in ("mid", "close"):
                lab.open(f"fx=D7&tier=high&seed=1&paused=1&once=1&evidence=1&hud=0&pan=1{q}{'&cam=close' if cam == 'close' else ''}{fq(primary)}")
                got[f"{tag}-{cam}"] = page.evaluate(JS_D7_PAN, {k: D7_PAN[k] for k in ("t0", "frames", "every", "rx", "ry", "diff")})
        keys = ("maxSwim", "meanSwim", "swimFrames", "area", "moved", "pairs", "activeMax", "heroMoves", "t0", "t1", "error")
        out["d7_pan"] = {k: {x: v.get(x) for x in keys} for k, v in got.items()}
        ok = all("error" not in v and v.get("activeMax") == 0 and v.get("heroMoves") == 0 for v in got.values())
        ratios = {}
        for cam in ("mid", "close"):
            a, b = got.get(f"snap-{cam}") or {}, got.get(f"nosnap-{cam}") or {}
            ratios[cam] = round(a.get("meanSwim", 1) / b["meanSwim"], 3) if b.get("meanSwim") else None
            ok = ok and a.get("moved", 0) >= 3 and b.get("meanSwim", 0) > 0 and a.get("meanSwim", 1) <= D7_PAN["ratio"] * b.get("meanSwim", 0)
        out["d7_pan_ratio"] = ratios
        results.append(check("16-d7-pixel-stability", ok, method, limits={k: D7_PAN[k] for k in ("diff", "ratio")}, ratio=ratios, got=out["d7_pan"],
                             console=list(lab.console)))
    if on("pan"):
        guarded("16-d7-pixel-stability", pan)

    def det():
        lab.open(D7_QS + fq(primary))
        a = page.evaluate(JS_D4_SEEK_CAPTURE, {"ts": list(D7_GOLDEN_TIMES), "prefix": "d7-"})
        b = page.evaluate(JS_D4_SEEK_CAPTURE, {"ts": list(D7_GOLDEN_TIMES), "prefix": "d7-"})
        lab.open(D7_QS + fq(primary) + "&r=2")
        c = page.evaluate(JS_D4_SEEK_CAPTURE, {"ts": list(D7_GOLDEN_TIMES), "prefix": "d7-"})
        lab.open(D7_QS + f"&t={D7_GOLDEN_TIMES[2]}" + fq(primary))
        d = lab.capture("d7-load")
        ha, hb, hc = [x["hash"] for x in a], [x["hash"] for x in b], [x["hash"] for x in c]
        ok = ha == hb == hc and d["hash"] == ha[2] and len(set(ha)) == len(ha) and not lab.console
        results.append(check("16-d7-determinism", ok, method, backend=a[0]["backend"], seekA=ha, seekB=hb, reload=hc, loadAtT=d["hash"], console=list(lab.console)))
        out["d7_frames"] = {str(x["t"]): [x["hash"], x["brightPct"]] for x in a}
        if a[0]["backend"] == "WebGPU":
            got = {str(x["t"]): (x["hash"], float(x["brightPct"])) for x in a}
            good = (bool(D7_GOLDEN) and all(k in got and got[k][0] == v[0] and abs(got[k][1] - v[1]) < 5e-5 for k, v in D7_GOLDEN.items())
                    and len(D7_GOLDEN) == len(D7_GOLDEN_TIMES))
            results.append(check("16-d7-golden", good, method, backend="WebGPU", got={k: list(v) for k, v in got.items()}, golden={k: list(v) for k, v in D7_GOLDEN.items()}))
        else:
            results.append(check("16-d7-golden", None, method, backend=a[0]["backend"], reason="主后端不是 WebGPU，跳过 D7 全段金标对照"))
    if on("det"):
        guarded("16-d7-determinism", det)
        guarded("16-d7-drop-caps", lambda: page.evaluate(JS_DROP_CAPS, "d7-"))
    if not on("parity"):
        pass
    elif "webgpu" in have and "webgl" in have:
        for t in D7_PARITY_TIMES:
            def parity(t=t):
                lab.open(D7_QS + f"&t={t}")
                ga = lab.capture(f"d7-par-gpu-{t}")
                lab.open(D7_QS + f"&t={t}&forceWebGL=1")
                gb = lab.capture(f"d7-par-gl-{t}")
                c = lab.compare(f"d7-par-gpu-{t}", f"d7-par-gl-{t}")
                page.evaluate(JS_DROP_CAPS, "d7-par-")
                store = [x.get("storeError") for x in (ga, gb) if x.get("storeError")]
                ok = "error" not in c and c["meanAbsDiff"] <= RED["parity_mad"] and c["brightPctDiff"] <= RED["parity_bright_pp"]
                results.append(check(f"16-d7-parity-t{t}", ok, method, compare=c, **({"storeError": store} if store else {})))
            guarded(f"16-d7-parity-t{t}", parity)
    else:
        results.append(check("16-d7-parity", None, method, reason="需要两种后端都可用"))

    if args.d7_budget_out and len(budgets) == 3:
        by = (f"python tests/browser/lab_check.py --d7-budget-out，{time.strftime('%Y-%m-%d')}，{method}，"
              f"?fx=D7&tier=high|med|low&meter=full&seed=1{fq(primary)}，每档两轮（模拟 {D7_CYCLE_SIM_S} s），中景（默认机位）与近景（&cam=close）各量一遍，"
              f"高亮、闪光取两者里大的；overdraw：?meter=overdraw&paused=1&once=1&evidence=1 按固定步逐步量，中景、近景各量一遍，overdraw_layers 取两者里大的")
        doc = d1_budget(budgets, overdraw, by, "high", D7_MOBILE_NOTE)
        peaks_mid = {t: overdraw_peaks(o["frames"]) for t, o in overdraw.items() if o and o.get("available") and o.get("frames")}
        peaks_close = {t: overdraw_peaks(o["frames"]) for t, o in overdraw_close.items() if o and o.get("available") and o.get("frames")}
        peaks = _d4_merge_peaks(peaks_mid, peaks_close)
        _d4_apply_peaks(doc, peaks, "high")
        bright_table = _d4_apply_bright(doc, budgets, budgets_close, "high")
        lim = PC_OVERDRAW_LIMITS
        doc["_meta"]["d7"] = {
            "readings": {"mid": readings, "close": readings_close},
            "flash_cases": readings_extra,
            "bright_by_cam": bright_table,
            "bright_limit_pct": D7_BRIGHT_LIMIT_PCT,
            "flash_limit_normal_per_s": D7_FLASH_NORMAL,
            "flash_note": ("整招在出场时一次申请 3 份闪光额度（Director 1 秒窗口一共 3 个名额，全给才放行）→ 1 秒里最多放行 1 发；"
                           "被拒的一发没有白主帧、回声弧、刀尖高光，刀光只到中间那档、火花 3 颗、残影 0.5 倍强度。flash_times_ms 是从本轮开始算的命中时刻 [467]。"
                           "flash_cases：种子 1 / 5 × 常规 / 连放 0.25 / 0.4 s × 近景 / 中景 / 正午，近景暗场常规节奏另加种子 13 / 30 / 7 / 9 / 2、WebGL2、"
                           "同一 URL 重跑，另加像素 off 与 low 档，每组模拟 8.2 s。flash_margin：闪光计数器里 10° 窗口同时翻转的块数峰值（按阶段），门槛 need。"
                           f"闪光读数随采样相位在 0、1 之间翻（单次读数不能逐位复现）：readings（三档 × 中景 / 近景）与 flash_margin 每组同一 URL 量 {D7_REPEATS} 遍，"
                           "记最大值（预算里的 peak_flashes_per_s 也取最大的那一遍），flash_samples / by_rep 是每一遍的读数；flash_cases 每组单次"),
            "flash_margin": out.get("d7_margins"),
            "n_windows_s": {k: list(v) for k, v in D7_WINDOWS.items()},
            "slash_s": D7_SLASH,
            "timing": {t: _d7_run_ok(v, t, primary)[1] for t, v in runs.items()},
            "timing_note": ("实例时钟（sparks 层，顿帧 0.17 s 期间停）：sweep = 刀光出现到头挥到底、hold = 到尾开始追、slash_life = 刀光出现到收完；"
                            "home_s = 角色施放 → 回到原位（N10）；sparks_s = 火花在场时长（N1）；star_steps = 白主帧画了几步（60 Hz 步，2 帧 × 30 fps）"),
            "pixel_stability": out.get("d7_pan"),
            "pixel_stability_ratio": out.get("d7_pan_ratio"),
            "pixel_note": ("X01 pixelationPass pixelSize 4：960 × 540 → 240 × 135（场景像素 1/16）；pixelationPass 计 0 个后处理 pass（替代场景 pass，设计书 §5.1）；"
                           "不开 bloom。像素格对齐：相机沿右 / 上轴吸到焦平面一个低分辨率像素的整数倍；pixel_stability 是 ?pan=1 平移时焦点一带 ROI 的 RGB 游动比"
                           "（干净窗口 2.0–2.8 s，RGB 差 > 12 算一个，最优整数平移对齐后；对齐开 / 关），pixel_stability_ratio = 开 / 关，门槛 <= 0.5"),
            "scene_overdraw_layers": {t: (p.get("scene") or {}).get("layers") for t, p in peaks.items()},
            "overdraw_by_cam": {t: {name: {"mid": (peaks_mid.get(t) or {}).get(name, {}).get("layers"), "close": (peaks_close.get(t) or {}).get(name, {}).get("layers")}
                                    for name in sorted(set((peaks_mid.get(t) or {}).keys()) | set((peaks_close.get(t) or {}).keys()))}
                                for t in ("high", "med", "low")},
            "overdraw_close": {t: {name: _od_row(v, t) for name, v in p.items()} for t, p in peaks_close.items()},
            "budget_note": "post_passes = 0：像素管线替代场景 pass、不开 bloom；draw_calls 只数特效（角色、木桩是场景物体）；没有 quarks 批与贴图",
        }
        shape = {}
        for t, b in budgets.items():
            fx = {e["id"]: e for e in doc["effects"]} if t == "high" else {e["id"]: e for e in b.get("effects", [])}
            tr = doc["_meta"]["tiers"].get(t) or {}
            shape[t] = {
                "draw_calls": {k: (v.get("draw_calls"), v.get("draw_calls_max")) for k, v in fx.items()},
                "emitters": {k: v.get("emitters") for k, v in fx.items()},
                "post_passes": {k: v.get("post_passes") for k, v in fx.items()},
                "bright": max(((tr.get(k) or {}).get("bright_coverage_pct") or 0) for k in fx) if fx else None,
                "overdraw": {k: (peaks.get(t) or {}).get(k, {}).get("layers") for k in list(fx) + ["scene"]},
                "flashes": {k: v.get("flash_times_ms") for k, v in fx.items()},
                "flashes_per_s": tr.get("peak_flashes_per_s"),
            }
        # overdraw 门槛：预算检查器的 PC 档上限（high 5 / med 4 / low 3）每项至少留 1 层余量（中景、近景取大的）
        margin = {t: {k: (lim[t] - x if x is not None else None) for k, x in v["overdraw"].items()} for t, v in shape.items()}
        doc["_meta"]["d7"]["overdraw_margin"] = margin
        mob = MOBILE_LIMITS
        low = doc["_meta"]["tiers"].get("low") or {}
        shape_ok = (all(all(dc is not None and mx is not None and dc <= mx for dc, mx in v["draw_calls"].values()) for v in shape.values())
                    and all(v["bright"] is not None and v["bright"] <= D7_BRIGHT_LIMIT_PCT for v in shape.values())
                    and all(all(x is not None and lim[t] - x >= 1 for x in v["overdraw"].values()) for t, v in shape.items())
                    and len(peaks_close) == 3 and len(peaks_mid) == 3
                    and all(v["flashes"].get("D7-dash") == [D7_HIT_MS] and (v["flashes_per_s"] or 0) <= D7_FLASH_NORMAL for v in shape.values())
                    and all(all(e == 0 for e in v["emitters"].values()) and all(p == 0 for p in v["post_passes"].values()) for v in shape.values())
                    and all(isinstance(v, dict) and (v.get("emitters") or 0) <= mob["emitters"] - 1 and (v.get("draw_calls") or 0) <= mob["draw_calls"]
                            and (v.get("overdraw_layers") or 0) <= mob["overdraw_layers"] - 1
                            for k, v in low.items() if k != "scene" and isinstance(v, dict) and "emitters" in v))
        results.append(check("16-d7-budget-shape", shape_ok, method, limits=lim, mobile=mob, overdraw_margin=margin, **shape))
        Path(args.d7_budget_out).write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
        out["d7_budget_out"] = args.d7_budget_out



# ---------------------------------------------------------------------------
# D8「冰冻 + 火把 + 拾取 + 可交互高亮」（ART-D8）：M10 冰冻 + M08 / M14 / C11 火把（固定 4 盏光池）+ M14 / M11 / T2 拾取 + M06 / M17 / P05 高亮
# ---------------------------------------------------------------------------
D8_QS = "fx=D8&seed=7&paused=1&hud=0"
D8_CYCLE_S = 5.0
D8_SIM_S = 8.2  # 光敏读数每组 >= 8 s（任务书：多种子 × 多间隔 × 近景 / 中景 / 正午）
D8_BRIGHT_LIMIT_PCT = 8.0
D8_OD_LIMIT = {"high": 4, "med": 3, "low": 2}  # 按脚本 PC 分档上限（high 5 / med 4 / low 3）各留 1 层余量（ART-D8-FIX：med 原来写成 4，等于上限、没有余量）
D8_MAX_CONCURRENT = 4  # 同屏特效上限（vfx_budget_check.py pc / high max_concurrent_effects）：火把排、冰冻、拾取、悬停各 1 个实例
D8_FREEZE_S = (0.85, 0.95)  # 冻到头顶的时长（设计书 0.9 s）
D8_BREATH_HZ_MAX = 1.0
D8_OUTLINE_PX = 2.0
D8_OUTLINE_TOL = 0.6  # 描边宽度（中位数）离 2 px 的容差；三个距离之间的差也 <= 这个数
D8_EMITTERS = {"high": {"freeze": 1, "torch": 0, "pickup": 0, "hover": 0},
               "med": {"freeze": 1, "torch": 0, "pickup": 0, "hover": 0},
               "low": {"freeze": 1, "torch": 0, "pickup": 0, "hover": 0}}
# 共享代码的已知 console 警告（不是 D8 的，归 code/threejs/post.js 的 bloom × three r18x WebGLTimestampQueryPool）：WebGL2 后端步进时，管线输出那次
# QuadMesh 渲染里 BloomNode.updateBefore 又嵌套渲染了一次，外层计时查询还没结束又 beginQuery（D6-FIX 查实，p2-notes §15.9；本节 §17 复核了 D8 的调用栈
# 与 P05 对照模式下的出现次数）。D8 的检查断言 console 除这一条之外没有 error / warning —— 不当「偶发」白名单用：出现几次照实记在 shared_console 里。
D8_SHARED_CONSOLE = ("beginQuery: a query is already active for target",)
D8_TONGUES = {"high": 3, "med": 3, "low": 1}
D8_MOBILE_NOTE = ("手机用 low 档（没有 bloom；火苗 × 0.3 → 每支 1 条、关星点光晕（火星、宝石星点、爆星星点都不画）；"
                  "可交互高亮只留反向外壳描边（轮廓光关、P05 对照退回外壳）；碎冰 5 块）。")
# 光敏：种子 × 节奏 × 机位 × 背景（?rapid= 冰冻与拾取按间隔连放）。(标签, 附加参数, 种子)；种子是否真的生效由读回的 director.seed 核对
D8_FLASH_CASES = (("noon-mid", "&bg=noon", 3), ("noon-close", "&bg=noon&cam=close", 3), ("rapid0.3-close", "&rapid=0.3&cam=close", 3),
                  ("rapid0.3-mid", "&rapid=0.3", 11), ("rapid0.3-noon-close", "&rapid=0.3&bg=noon&cam=close", 11),
                  ("rapid0.5-close", "&rapid=0.5&cam=close", 11), ("rapid0.5-noon-mid", "&rapid=0.5&bg=noon", 5), ("dark-close-s5", "&cam=close", 5))
D8_GOLDEN_TIMES = (0.45, 1.2, 2.08, 3.3, 4.0)
# 全段金标（WebGPU，?fx=D8&seed=7&paused=1&hud=0，__lab.seek 到各时刻读回）：冻到一半、悬停描边 / 冻住、拾取爆星、解冻碎冰、宝石冒出。画面有意改动时重录并在这里写明原因。
D8_GOLDEN: dict[str, tuple[str, float]] = {
    "0.45": ("d82871a9", 0.925), "1.2": ("3a377354", 1.3102), "2.08": ("3748112c", 1.4106), "3.3": ("11babf3b", 1.275), "4": ("2ca94148", 1.0145),
}  # 2026-12-12 ART-D8 初录；同日 ART-D8-FIX 重录（有意改画面：火苗抗锯齿与色阶、淡烟、宝箱描边冷青与外形代理、爆星星芒、引导线一条画两层、冰冻与爆星每轮同一份随机量）；
#    同日复审 P2 收口再重录（有意改画面：火苗水滴形收尖、本体不透、正午勾边换暖深红且不透明、勾边铺底不留缝；爆星星片大小差三倍、各取一种色调。五帧都有火把，所以全变）
D8_PARITY_TIMES = (1.2, 3.3)
D8_LOOP_PAIRS = ((0.3, 5.3), (0.6, 5.6), (1.9, 6.9), (4.5, 9.5), (4.8, 9.8), (1.05, 3.55))  # ?d8=loops 循环首尾帧：t 与 t + 5 s（一轮）、t + 2.5 s（火把周期，也是两次呼吸）；0.6 / 4.5 落在悬停 0.15 s 淡入 / 淡出里（复审 P2：原来避开了这一段，autoHover 加步内容差后补测）
# 默认模式整轮循环（冰冻、拾取、引导线、悬停、火把全在）：t 与 t + 5 s。冻住过程（0.3）、悬停淡入中（0.6）、拾取爆星（2.1）、解冻碎冰（3.3）、悬停关前（4.3）、
# 悬停淡出中（4.5）、轮末（4.95）；淡入再比第三轮（0.6 / 10.6）
D8_LOOP_PAIRS_DEFAULT = ((0.3, 5.3), (0.6, 5.6), (0.6, 10.6), (2.1, 7.1), (3.3, 8.3), (4.3, 9.3), (4.5, 9.5), (4.95, 9.95))

# 闪光读数峰值出现的时刻（FlashMeter.peakT：读数时钟，秒；没有闪光时 null）—— 有闪光时用来对是哪一拍
JS_D8_FLASH_AT = "() => { const f = __lab.meter && __lab.meter.flash; return f && f.peakFlashes > 0 ? { peakT: f.peakT, sampleT: __lab.readings().sampleT, simT: __lab.director.time } : null; }"

# 结构与节奏：从 0 逐步走完一轮（once），记冰冻进度与前沿、火把（只绕 y 轴、底边锚点、火苗数、光池）、悬停开度 / 呼吸、拾取、闪光放行、层清单
JS_D8_RUN = """async (o) => {
  const d = __lab.director;
  __lab.seek(0);
  const lights0 = []; __lab.director.scene.traverse((x) => { if (x.isLight) lights0.push(x.type); });
  const st = { full: -1, frontOk: true, frontMono: true, lastFront: -1, thaw: -1, freezeEnd: -1, pickup: -1, pickupEnd: -1, rim: [], hullOn: 0,
    torchYawOnly: true, torchAnchor: null, torches: 0, tongues: null, sparks: null, lightsUsed: 0, lightMin: 1e9, lightMax: 0, maxEmit: {}, conc: 0, guideMax: 0, shards: 0, br: [],
    perId: {} };
  for (let s = 1; s <= o.steps; s++) {
    await __vfx.step(1);
    st.conc = Math.max(st.conc, d.kernel.activeCount);
    const insp = __vfx.demo();
    const live = {};
    for (const inst of d._all) {
      if (!inst.slot || !inst.slot.active) continue;
      const id = inst.def.id;
      live[id] = (live[id] || 0) + 1;
      st.maxEmit[id] = Math.max(st.maxEmit[id] || 0, inst.systems.length);
      if (id === 'freeze') {
        const a = inst.U.amount.value, f = a * 1.25 - 0.12;
        if (Math.abs(inst.inspect().front - f) > 2e-4) st.frontOk = false;
        if (inst.phase === 'freeze') { if (f < st.lastFront - 1e-9) st.frontMono = false; st.lastFront = f; }
        if (st.full < 0 && a >= 0.999) st.full = s;
        if (st.thaw < 0 && inst.phase === 'thaw') st.thaw = s;
        st.shards = Math.max(st.shards, inst.shardN || 0);
      } else if (id === 'torch') {
        st.torches = Math.max(st.torches, inst.n);
        for (let i = 0; i < inst.n; i++) {
          const T = inst.torches[i];
          if (Math.abs(T.flame.rotation.x) > 1e-9 || Math.abs(T.flame.rotation.z) > 1e-9) st.torchYawOnly = false;
          if (st.torchAnchor === null) { T.flame.geometry.computeBoundingBox(); st.torchAnchor = +T.flame.geometry.boundingBox.min.y.toFixed(6); }
          st.tongues = T.U.tongues.value; st.sparks = T.sparks.visible;
          if (T.light) { st.lightMin = Math.min(st.lightMin, T.light.intensity); st.lightMax = Math.max(st.lightMax, T.light.intensity); }
        }
      } else if (id === 'pickup') {
        if (st.pickup < 0 && inst.picks > 0) st.pickup = s;
        if (st.pickup > 0 && st.pickupEnd < 0 && !inst.burstOn) st.pickupEnd = s;
        st.guideMax = Math.max(st.guideMax, inst.GU.alpha.value);
      }
    }
    for (const [id, n] of Object.entries(live)) st.perId[id] = Math.max(st.perId[id] || 0, n);
    if (st.thaw > 0 && st.freezeEnd < 0 && !d._all.some((i) => i.def.id === 'freeze' && i.slot && i.slot.active)) st.freezeEnd = s;
    st.rim.push(insp.chestRim);
    const hv = insp.hoverFx[0]; if (hv && hv.hull) st.hullOn++;
    st.br.push(hv && hv.level >= 0.999 ? hv.breath : null);
    st.lightsUsed = Math.max(st.lightsUsed, insp.lightsUsed);
  }
  const lights1 = []; __lab.director.scene.traverse((x) => { if (x.isLight) lights1.push(x.type); });
  // 呼吸频率：悬停全开那一段的呼吸值（inspect().breath，0..1，三档都有：low 档调外壳亮度）逐步序列，相邻两个局部极大值的间隔（步）取中位数 → Hz = 60 / 间隔
  const b = st.br, pk = [];
  for (let i = 1; i < b.length - 1; i++) if (b[i] !== null && b[i - 1] !== null && b[i + 1] !== null && b[i] > b[i - 1] && b[i] >= b[i + 1]) pk.push(i);
  const gaps = pk.slice(1).map((x, i) => x - pk[i]).sort((p, q) => p - q);
  st.breathPeaks = pk.length; st.breathGaps = gaps;
  st.breathHz = gaps.length ? +(60 / gaps[Math.floor(gaps.length / 2)]).toFixed(4) : null;
  st.rimMax = Math.max(...st.rim); st.rim = undefined; st.br = undefined;
  const lint = (id) => { const m = d.layerManifest(id); return m ? { lint: m.lint.map((x) => x.code), roles: [...new Set(m.layers.map((l) => l.role))] } : null; };
  const insp = __vfx.demo();
  return Object.assign(st, { lights0: lights0.length, lights1: lights1.length, lightsInPool: insp.lights, flashes: insp.flashes, freezes: insp.freezes, pickups: insp.pickups,
    lint: { freeze: lint('freeze'), torch: lint('torch'), pickup: lint('pickup'), hover: lint('hover') },
    tier: d.tier, backend: __lab.backend, bloom: !!__lab.pipeOptions().bloom, casts: __vfx.casts() });
}"""

# 描边读回：场景 pass 的 MRT 附件按名字取（output / emissive / vfxMask；low 档没有 emissive）。
# 宽度：火把等其余特效整组藏起来，同一帧画两次 —— 外壳外扩 2 px（正常）与 0 px（外壳缩回宝箱表面、被宝箱正面挡住）—— 两次 output 附件不同的像素 = 描边环；
# 逐行量左右两端、逐列量上下两端的连续段长，取中位数 = 描边像素宽。
# 不进 bloom：描边环像素上 emissive 附件 rgb 全是 0；同一帧火把亮着时 emissive 附件有非零像素（读回有效的对照）。
JS_D8_OUTLINE = """async (o) => {
  const d = __lab.director, R = d.renderer;
  __lab.seek(o.t);
  // 读回：照 meters.js 的做法，自己用一个全屏四边形把场景 pass 的附件画进自己的半浮点目标（画完立刻读），不直接读 pass 的多目标
  //（实测直接读 pass 的 MRT 附件会拿到上一帧的内容，读几次都一样）
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl');
  const sp = d._pipe.scenePass, srt = sp.renderTarget;
  const has = (n) => srt.textures.some((t) => t.name === n);
  const mk = () => new THREE.RenderTarget(srt.width, srt.height, { type: THREE.HalfFloatType, depthBuffer: false });
  const rts = { output: mk(), emissive: mk() }, mats = {}, quads = {};
  for (const n of Object.keys(rts)) if (has(n)) { mats[n] = new THREE.NodeMaterial(); mats[n].fragmentNode = TSL.vec4(sp.getTextureNode(n).rgb, 1); quads[n] = new THREE.QuadMesh(mats[n]); }
  // 画一帧并在同一个同步段里把附件拷进自己的目标（中间不让出：实验室的动画循环会在 await 时插进来再画一帧）。
  // 先等一个动画帧：three 的节点帧号在动画循环里才前进，同一动画帧里连画两次，改过的 uniform 不会重新上传（实测读到的是上一次的值）
  const raf = () => new Promise((r) => requestAnimationFrame(() => r()));
  const frame = async (pre) => {
    await raf();
    if (pre) pre(); // beforeRender 按可见性重排合批：之前、之后各藏一次
    d.beforeRender();
    if (pre) pre();
    d._pipe.render();
    const prev = R.getRenderTarget();
    for (const n of Object.keys(quads)) { R.setRenderTarget(rts[n]); quads[n].render(R); }
    R.setRenderTarget(prev);
  };
  const read = async (n) => {
    if (!quads[n]) return null;
    const rt = rts[n], px = await R.readRenderTargetPixelsAsync(rt, 0, 0, rt.width, rt.height);
    return { w: rt.width, h: rt.height, px, ch: px.length / (rt.width * rt.height) };
  };
  const snap = async (pre) => { await frame(pre); return { out: await read('output'), em: await read('emissive') }; };
  const nz = (a, i) => a.px[i] !== 0 || a.px[i + 1] !== 0 || a.px[i + 2] !== 0;
  await __vfx.step(0);
  const e0 = (await snap()).em;
  let emAll = 0;
  if (e0) for (let i = 0; i < e0.px.length; i += e0.ch) if (nz(e0, i)) emAll++;
  const hov = d._all.find((i) => i.def.id === 'hover' && i.slot && i.slot.active);
  const hidden = [];
  const hide = () => { for (const inst of d._all) if (inst.slot && inst.slot.active && inst !== hov) for (const m of inst.meshes) { hidden.push([m, m.visible]); m.visible = false; } };
  const px0 = hov.U.px.value;
  try {
    await snap(hide); // 合批在藏起来之后的下一帧才重排：先空画一帧
    const s1 = await snap(hide), on = s1.out, em = s1.em;
    hov.U.px.value = 0;
    const off = (await snap(hide)).out;
    hov.U.px.value = px0;
    const W = on.w, H = on.h, ring = new Uint8Array(W * H);
    let x0 = W, y0 = H, x1 = -1, y1 = -1, count = 0, emRing = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = (y * W + x) * on.ch;
      if (on.px[i] !== off.px[i] || on.px[i + 1] !== off.px[i + 1] || on.px[i + 2] !== off.px[i + 2]) {
        ring[y * W + x] = 1; count++; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
        if (em && nz(em, (y * W + x) * em.ch)) emRing++;
      }
    }
    // 每个描边像素的横向、纵向连续段长取小的那个（横边量竖段、竖边量横段、斜边两者都略大于真宽），中位数 = 描边像素宽
    const hr = new Uint16Array(W * H), vr = new Uint16Array(W * H), runs = [];
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1 + 1; ) {
      if (x <= x1 && ring[y * W + x]) { let n = 0; while (x + n <= x1 && ring[y * W + x + n]) n++; for (let k = 0; k < n; k++) hr[y * W + x + k] = n; x += n; } else x++;
    }
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1 + 1; ) {
      if (y <= y1 && ring[y * W + x]) { let n = 0; while (y + n <= y1 && ring[(y + n) * W + x]) n++; for (let k = 0; k < n; k++) vr[(y + k) * W + x] = n; y += n; } else y++;
    }
    for (let i = 0; i < W * H; i++) if (ring[i]) runs.push(Math.min(hr[i], vr[i]));
    runs.sort((p, q) => p - q);
    const med = runs.length ? runs[Math.floor(runs.length / 2)] : null;
    return { size: [W, H], ringPx: count, box: [x0, y0, x1, y1], runs: runs.length, median: med, p25: runs[Math.floor(runs.length * 0.25)] ?? null,
      p75: runs[Math.floor(runs.length * 0.75)] ?? null, emissiveAll: emAll, emissiveInRing: emRing, hasEmissive: !!e0, hover: hov.inspect(), t: d.time };
  } finally {
    hov.U.px.value = px0;
    for (const [m, v] of hidden.reverse()) m.visible = v;
    for (const n of Object.keys(rts)) rts[n].dispose();
    for (const n of Object.keys(mats)) mats[n].dispose();
    await __vfx.step(0);
  }
}"""

# O 键切到 P05 后处理 outline()：叠加层在画、外壳收起；离屏目标里有描边像素；再按一次回到外壳
JS_D8_POST = """async (o) => {
  const d = __lab.director;
  __lab.seek(o.t);
  await __vfx.step(0);
  const before = __vfx.demo().hoverFx[0];
  __vfx.key('KeyO');
  await __vfx.step(1);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const h = d._all.find((i) => i.def.id === 'hover' && i.slot && i.slot.active);
  let edgePx = 0;
  if (h && h.post) {
    const rt = h.post.rt; const px = await d.renderer.readRenderTargetPixelsAsync(rt, 0, 0, rt.width, rt.height);
    const ch = px.length / (rt.width * rt.height);
    for (let i = 3; i < px.length; i += ch) if (px[i] !== 0) edgePx++;
  }
  const mid = __vfx.demo().hoverFx[0];
  __vfx.key('KeyO');
  await __vfx.step(1);
  const after = __vfx.demo().hoverFx[0];
  return { before, mid, after, edgePx };
}"""


def _d8_shared_console(console: list) -> tuple[list, list]:
    """把 console 分成（共享代码的已知警告 D8_SHARED_CONSOLE，其余）。其余的必须为空。"""
    shared = [c for c in console if any(k in c.get("text", "") for k in D8_SHARED_CONSOLE)]
    return shared, [c for c in console if c not in shared]


def _d8_run_ok(r: dict, tier: str) -> tuple[bool, dict]:
    """JS_D8_RUN 的结果按档位判：0.9 s 冻到头顶（front = amount × 1.25 − 0.12、只往上爬）、解冻与碎冰、火把只绕 y 轴且锚点在底边、火苗数（low × 0.3）、
    星点光晕 low 关、一排 4 支火把是 1 个实例、固定 4 盏光池（场景灯数整段不变）、光池闪动幅度、呼吸 <= 1 Hz、拾取一次、引导线、发射器数、
    同屏特效 <= D8_MAX_CONCURRENT 且每个预设只有 1 个实例、层清单无问题。"""
    full_s = r["full"] / 60 if r["full"] > 0 else None
    lim = {"freeze": {"dark": False}}
    em = {k: r["maxEmit"].get(k, 0) for k in D8_EMITTERS[tier]}
    facts = {"freeze_full_s": full_s, "front_formula": r["frontOk"], "front_monotonic": r["frontMono"], "thaw_s": r["thaw"] / 60 if r["thaw"] > 0 else None,
             "freeze_end_s": r["freezeEnd"] / 60 if r["freezeEnd"] > 0 else None, "shards": r["shards"], "torch_yaw_only": r["torchYawOnly"], "torch_anchor_y": r["torchAnchor"],
             "tongues": r["tongues"], "torch_sparks": r["sparks"], "lights_used": r["lightsUsed"], "lights_scene": [r["lights0"], r["lights1"]], "light_range": [r["lightMin"], r["lightMax"]],
             "breath_hz": r["breathHz"], "breath_peaks": r["breathPeaks"], "breath_gaps_steps": r["breathGaps"], "rim_max": r["rimMax"], "hull_on_steps": r["hullOn"], "pickup_s": r["pickup"] / 60 if r["pickup"] > 0 else None,
             "guide_max": r["guideMax"], "emitters": em, "want_emitters": D8_EMITTERS[tier], "lint": r["lint"], "casts": r["casts"],
             "concurrent_effects": r["conc"], "instances_per_preset": r["perId"], "torches_in_row": r["torches"]}
    shards_want = {"high": 14, "med": 10, "low": 5}[tier]
    flick = (r["lightMax"] / r["lightMin"]) if r["lightMin"] > 0 else None
    facts["light_flicker_ratio"] = flick
    ok = (full_s is not None and D8_FREEZE_S[0] <= full_s <= D8_FREEZE_S[1] and r["frontOk"] and r["frontMono"]
          and r["thaw"] > 0 and abs(r["thaw"] / 60 - 3.05) <= 2 / 60 and r["freezeEnd"] > 0 and r["shards"] == shards_want
          and r["torchYawOnly"] and r["torchAnchor"] is not None and abs(r["torchAnchor"]) < 1e-6 and r["tongues"] == D8_TONGUES[tier] and r["sparks"] == (tier != "low")
          and r["lightsUsed"] == 4 and r["lightsInPool"] == 4 and r["lights0"] == r["lights1"] and flick is not None and flick <= 1.3
          and r["breathHz"] is not None and 0 < r["breathHz"] <= D8_BREATH_HZ_MAX and (r["rimMax"] > 0) == (tier != "low") and r["hullOn"] > 0
          and r["pickup"] > 0 and abs(r["pickup"] / 60 - 2.0) <= 2 / 60 and r["pickupEnd"] > r["pickup"] and r["guideMax"] > 0.99 and em == D8_EMITTERS[tier]
          and r["conc"] <= D8_MAX_CONCURRENT and r["torches"] == 4 and all(v == 1 for v in r["perId"].values())
          and all(v is not None and v["lint"] == [] for v in r["lint"].values())
          and len(r["lint"]["freeze"]["roles"]) >= 5 and len(r["lint"]["torch"]["roles"]) >= 5 and len(r["lint"]["pickup"]["roles"]) >= 5
          and r["bloom"] == (tier != "low") and r["casts"] == 1)
    del lim
    return ok, facts


def run_d8(lab: "Lab", page, have: list[str], primary: str | None, fq, method: str, results: list[dict], guarded, args, out: dict) -> None:
    """D8 的浏览器检查：加载、三档红线（高亮 <= 8%、闪光 0、全屏警报 0；中景、近景各量，每组 8.2 s）、正午 / 连放 × 种子的闪光、结构与节奏、
    描边（恒定 2 px：近中远三个距离；不进 bloom：emissive 附件读回为 0）、O 键 P05 对照、循环首尾帧逐像素相同、确定性与全段金标、两种后端对照；
    --d8-budget-out 时另导出预算 JSON（overdraw 中景、近景各量一遍取大的，每项至少留 1 层余量）。"""
    if not primary:
        results.append(check("17-d8", None, method, reason="没有可用后端"))
        return
    parts = set((args.d8_parts or "load,tiers,flash,run,outline,post,loop,det,parity").split(","))
    on = lambda name: name in parts or (name == "run" and bool(args.d8_budget_out))  # noqa: E731
    for be in (have if on("load") else []):
        def load(be=be):
            info_ = lab.open(f"fx=D8&tier=high&meter=full&seed=1{fq(be)}")
            page.wait_for_timeout(1200)
            actual = page.evaluate("() => __vfx.actual()")
            shared, other = _d8_shared_console(lab.console)
            ok = actual["demo"] == "D8" and actual["cam"] is None and info_["backend"] == ("WebGPU" if be == "webgpu" else "WebGL2") and not other
            results.append(check(f"17-d8-load-{be}", ok, method, backend=info_["backend"], demo=actual["demo"], cam=actual["cam"], console=other, shared_console=shared))
        guarded(f"17-d8-load-{be}", load)

    budgets, budgets_close, overdraw, overdraw_close, readings, readings_close = {}, {}, {}, {}, {}, {}
    for tier in (("high", "med", "low") if on("tiers") or args.d8_budget_out else ()):
        def tiers(tier=tier):
            for cam, tag, store, bstore in (("", "", readings, budgets), ("&cam=close", "-close", readings_close, budgets_close)):
                lab.open(f"fx=D8&tier={tier}&meter=full&seed=1{cam}{fq(primary)}")
                r = page.evaluate(JS_WAIT_SIM, D8_SIM_S)
                r["flashPeakAt"] = page.evaluate(JS_D8_FLASH_AT)
                ok = (r["peakBrightPct"] <= D8_BRIGHT_LIMIT_PCT and r["peakFlashesPerS"] == 0
                      and r["alarms"] == 0 and r["meterSamples"] > 0 and not lab.console)
                store[tier] = {"peakBrightPct": r["peakBrightPct"], "peakFlashesPerS": r["peakFlashesPerS"], "alarms": r["alarms"], "peakParticles": r["peakParticles"]}
                results.append(check(f"17-d8-tier-{tier}{tag}", ok, method, bright_limit_pct=D8_BRIGHT_LIMIT_PCT, console=list(lab.console), **r))
                if args.d8_budget_out:
                    bstore[tier] = page.evaluate("() => __lab.budgetJson()")
            if args.d8_budget_out:
                for cam, store in (("", overdraw), ("&cam=close", overdraw_close)):
                    lab.open(f"fx=D8&tier={tier}&seed=1&meter=overdraw&paused=1&once=1&evidence=1&hud=0{cam}{fq(primary)}")
                    g = page.evaluate(JS_OVERDRAW_GPU, {"every": 2, "maxStep": int(D8_CYCLE_S * 60)})
                    if g.get("available"):
                        pk = overdraw_peaks(g["frames"])
                        g["breakdown"] = page.evaluate(JS_OVERDRAW_BREAKDOWN, {k: v["step"] for k, v in pk.items() if k != "scene"})
                    store[tier] = g
        guarded(f"17-d8-tier-{tier}", tiers)

    # 光敏：种子 × 节奏 × 机位 × 背景，每组 8.2 s，闪光 0、全屏警报 0、高亮 <= 8%；读回 director.seed 核对种子真的生效；low 档正午近景连放另量一次
    readings_extra: dict = {}
    for tag, q, seed in ((D8_FLASH_CASES + (("low-rapid0.3-noon-close", "&rapid=0.3&bg=noon&cam=close", 3),)) if on("flash") else ()):
        def extra(tag=tag, q=q, seed=seed):
            tier = "low" if tag.startswith("low-") else "high"
            lab.open(f"fx=D8&tier={tier}&meter=full&seed={seed}{q}{fq(primary)}")
            got_seed = page.evaluate("() => __lab.director.seed")
            r = page.evaluate(JS_WAIT_SIM, D8_SIM_S)
            r["flashPeakAt"] = page.evaluate(JS_D8_FLASH_AT)
            ok = (r["peakBrightPct"] <= D8_BRIGHT_LIMIT_PCT and r["peakFlashesPerS"] == 0 and got_seed == seed
                  and r["alarms"] == 0 and r["meterSamples"] > 0 and not lab.console)
            readings_extra[tag] = {"seed": got_seed, "peakBrightPct": r["peakBrightPct"], "peakFlashesPerS": r["peakFlashesPerS"], "alarms": r["alarms"]}
            results.append(check(f"17-d8-flash-{tag}", ok, method, bright_limit_pct=D8_BRIGHT_LIMIT_PCT, seed=got_seed, console=list(lab.console), **r))
        guarded(f"17-d8-flash-{tag}", extra)
    out["d8_flash_cases"] = readings_extra

    runs: dict = {}
    for tier in (("high", "med", "low") if on("run") else ()):
        def structure(tier=tier):
            lab.open(f"fx=D8&tier={tier}&seed=1&paused=1&once=1&evidence=1&hud=0&meter=off{fq(primary)}")
            r = page.evaluate(JS_D8_RUN, {"steps": 300})
            runs[tier] = r
            ok, facts = _d8_run_ok(r, tier)
            results.append(check(f"17-d8-run-{tier}", ok and not lab.console, method, console=list(lab.console), facts=facts, flashes=r["flashes"]))
        guarded(f"17-d8-run-{tier}", structure)
    if "webgl" in have and primary != "webgl" and on("run"):
        def structure_gl():
            lab.open("fx=D8&tier=high&seed=1&paused=1&once=1&evidence=1&hud=0&meter=off&forceWebGL=1")
            r = page.evaluate(JS_D8_RUN, {"steps": 300})
            ok, facts = _d8_run_ok(r, "high")
            # 断言：除共享代码的那一条已知警告（D8_SHARED_CONSOLE，归 post.js bloom × three WebGLTimestampQueryPool，§17）之外 console 干净
            shared, other = _d8_shared_console(lab.console)
            results.append(check("17-d8-run-high-webgl", ok and not other, method, console=other, shared_console=shared, shared_count=len(shared), facts=facts))
        guarded("17-d8-run-high-webgl", structure_gl)

    # 描边：近 / 中 / 远三个距离，悬停常开，只留外壳画一帧读 MRT（high 档，有 emissive 附件）；low 档中景另量一次（没有 bloom，只量宽度）
    outline_meas: dict = {}
    def outline_check():
        for tag, cam, tier in (("close", "&cam=close", "high"), ("mid", "", "high"), ("far", "&cam=far", "high"), ("low-mid", "", "low")):
            lab.open(f"fx=D8&tier={tier}&seed=1&paused=1&hud=0&d8=loops&hover=on{cam}{fq(primary)}")
            outline_meas[tag] = page.evaluate(JS_D8_OUTLINE, {"t": 1.5})
        out["d8_outline"] = outline_meas
        meds = [v["median"] for v in outline_meas.values()]
        ok = (all(m is not None and abs(m - D8_OUTLINE_PX) <= D8_OUTLINE_TOL for m in meds) and max(meds) - min(meds) <= D8_OUTLINE_TOL
              and all(v["ringPx"] > 40 for v in outline_meas.values())
              and all(v["emissiveInRing"] == 0 and v["emissiveAll"] > 0 for k, v in outline_meas.items() if v["hasEmissive"])
              and all((v["hover"] or {}).get("hullEmissive") == 0 for v in outline_meas.values()) and not lab.console)
        results.append(check("17-d8-outline", ok, method, px=D8_OUTLINE_PX, tol=D8_OUTLINE_TOL, got=outline_meas, console=list(lab.console)))
    if on("outline"):
        guarded("17-d8-outline", outline_check)

    def post_check():
        lab.open(f"fx=D8&tier=high&seed=1&paused=1&hud=0&d8=loops&hover=on&cam=close{fq(primary)}")
        r = page.evaluate(JS_D8_POST, {"t": 1.5})
        ok = (r["before"]["mode"] == "hull" and r["before"]["hull"] and r["mid"]["mode"] == "post" and r["mid"]["overlay"] and not r["mid"]["hull"]
              and r["mid"]["overlayEmissive"] == 0 and r["edgePx"] > 50 and r["after"]["mode"] == "hull" and r["after"]["hull"] and not lab.console)
        results.append(check("17-d8-post-outline", ok, method, console=list(lab.console), **r))
    if on("post"):
        guarded("17-d8-post-outline", post_check)

    # 循环无接缝（全分辨率逐像素）：默认模式整轮（冰冻、拾取、引导线、悬停、火把全在）t 与 t + 5 s；?d8=loops（只留火把与宝箱悬停）t 与 t + 5 s、t + 2.5 s。
    # 比的是画布截图的 PNG 原样字节（同一个编码器：字节相同 ⇔ 像素相同；不是 256 × 144 的缩图哈希）；不同时另用 Pillow 数出变了多少像素、在哪
    def loop_check():
        import hashlib
        canvas = page.locator("#view canvas")
        def grab(t):
            page.evaluate("async (t) => { __lab.seek(t); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); }", t)
            return canvas.screenshot()
        def px_diff(pa, pb):
            try:
                from PIL import Image, ImageChops
            except ImportError:
                return {"pillow": False}
            A, B = Image.open(io.BytesIO(pa)).convert("RGB"), Image.open(io.BytesIO(pb)).convert("RGB")
            L = ImageChops.difference(A, B).convert("L")
            return {"changed_px": sum(1 for v in L.getdata() if v), "bbox": L.getbbox(), "max": max(L.getdata())}
        pairs = []
        for mode, q, plist in (("default", "", D8_LOOP_PAIRS_DEFAULT), ("loops", "&d8=loops", D8_LOOP_PAIRS)):
            lab.open(f"fx=D8&seed=7&paused=1&hud=0{q}{fq(primary)}")
            for a, b in plist:
                pa, pb = grab(a), grab(b)
                ha, hb = hashlib.sha256(pa).hexdigest()[:16], hashlib.sha256(pb).hexdigest()[:16]
                size = page.evaluate("() => { const c = document.querySelector('#view canvas'); return [c.width, c.height]; }")
                rec = {"mode": mode, "a": a, "b": b, "hashA": ha, "hashB": hb, "same": ha == hb, "fullRes": True, "canvas": size}
                if ha != hb:
                    rec["diff"] = px_diff(pa, pb)
                pairs.append(rec)
        ok = all(p["same"] for p in pairs) and any(p["mode"] == "default" for p in pairs) and not lab.console
        out["d8_loop"] = pairs
        results.append(check("17-d8-loop-seamless", ok, method, pairs=pairs, console=list(lab.console)))
    if on("loop"):
        guarded("17-d8-loop-seamless", loop_check)

    def det():
        lab.open(D8_QS + fq(primary))
        a = page.evaluate(JS_D4_SEEK_CAPTURE, {"ts": list(D8_GOLDEN_TIMES), "prefix": "d8-"})
        b = page.evaluate(JS_D4_SEEK_CAPTURE, {"ts": list(D8_GOLDEN_TIMES), "prefix": "d8-"})
        lab.open(D8_QS + fq(primary) + "&r=2")
        c = page.evaluate(JS_D4_SEEK_CAPTURE, {"ts": list(D8_GOLDEN_TIMES), "prefix": "d8-"})
        lab.open(D8_QS + f"&t={D8_GOLDEN_TIMES[2]}" + fq(primary))
        d = lab.capture("d8-load")
        ha, hb, hc = [x["hash"] for x in a], [x["hash"] for x in b], [x["hash"] for x in c]
        ok = ha == hb == hc and d["hash"] == ha[2] and len(set(ha)) == len(ha) and not lab.console
        results.append(check("17-d8-determinism", ok, method, backend=a[0]["backend"], seekA=ha, seekB=hb, reload=hc, loadAtT=d["hash"], console=list(lab.console)))
        out["d8_frames"] = {str(x["t"]): [x["hash"], x["brightPct"]] for x in a}
        if a[0]["backend"] == "WebGPU":
            got = {str(x["t"]): (x["hash"], float(x["brightPct"])) for x in a}
            good = (bool(D8_GOLDEN) and all(k in got and got[k][0] == v[0] and abs(got[k][1] - v[1]) < 5e-5 for k, v in D8_GOLDEN.items())
                    and len(D8_GOLDEN) == len(D8_GOLDEN_TIMES))
            results.append(check("17-d8-golden", good, method, backend="WebGPU", got={k: list(v) for k, v in got.items()}, golden={k: list(v) for k, v in D8_GOLDEN.items()}))
        else:
            results.append(check("17-d8-golden", None, method, backend=a[0]["backend"], reason="主后端不是 WebGPU，跳过 D8 全段金标对照"))
    if on("det"):
        guarded("17-d8-determinism", det)
        guarded("17-d8-drop-caps", lambda: page.evaluate(JS_DROP_CAPS, "d8-"))
    if not on("parity"):
        pass
    elif "webgpu" in have and "webgl" in have:
        for t in D8_PARITY_TIMES:
            def parity(t=t):
                lab.open(D8_QS + f"&t={t}")
                ga = lab.capture(f"d8-par-gpu-{t}")
                lab.open(D8_QS + f"&t={t}&forceWebGL=1")
                gb = lab.capture(f"d8-par-gl-{t}")
                c = lab.compare(f"d8-par-gpu-{t}", f"d8-par-gl-{t}")
                page.evaluate(JS_DROP_CAPS, "d8-par-")
                shared, other = _d8_shared_console(lab.console)
                ok = "error" not in c and c["meanAbsDiff"] <= RED["parity_mad"] and c["brightPctDiff"] <= RED["parity_bright_pp"] and not other
                results.append(check(f"17-d8-parity-t{t}", ok, method, compare=c, console=other, shared_console=shared))
            guarded(f"17-d8-parity-t{t}", parity)
    else:
        results.append(check("17-d8-parity", None, method, reason="需要两种后端都可用"))

    if args.d8_budget_out and len(budgets) == 3:
        by = (f"python tests/browser/lab_check.py --d8-budget-out，{time.strftime('%Y-%m-%d')}，{method}，"
              f"?fx=D8&tier=high|med|low&meter=full&seed=1{fq(primary)}，每档 {D8_SIM_S} s（一轮 5 s 多），中景（默认机位）与近景（&cam=close）各量一遍，"
              f"高亮、闪光取两者里大的；overdraw：?meter=overdraw&paused=1&once=1&evidence=1 每 2 步量一次到 5 s，中景、近景各量一遍，overdraw_layers 取两者里大的")
        doc = d1_budget(budgets, overdraw, by, "high", D8_MOBILE_NOTE)
        peaks_mid = {t: overdraw_peaks(o["frames"]) for t, o in overdraw.items() if o and o.get("available") and o.get("frames")}
        peaks_close = {t: overdraw_peaks(o["frames"]) for t, o in overdraw_close.items() if o and o.get("available") and o.get("frames")}
        peaks = _d4_merge_peaks(peaks_mid, peaks_close)
        _d4_apply_peaks(doc, peaks, "high")
        bright_table = _d4_apply_bright(doc, budgets, budgets_close, "high")
        doc["_meta"]["d8"] = {
            "readings": {"mid": readings, "close": readings_close},
            "flash_cases": readings_extra,
            "bright_by_cam": bright_table,
            "bright_limit_pct": D8_BRIGHT_LIMIT_PCT,
            "flash_note": ("冰冻、拾取各在出场时申请一次闪光（Director.requestFlash，1 秒滑窗第 4 次起放行 0）：霜线、霜粒、星闪、碎冰白边、爆星白环、四角星、星点都乘放行系数；"
                           "flash_times_ms 是申请的时刻（冰冻 0、拾取 2000），不是实测闪光；实测每秒闪光（meter，WCAG 一般闪光判据）三档 × 中景 / 近景 × 正午 / 连放都是 0"),
            "outline": out.get("d8_outline"),
            "loop": out.get("d8_loop"),
            "timing": {t: {"freeze_full_s": round(v["full"] / 60, 4) if v.get("full", -1) > 0 else None, "thaw_s": round(v["thaw"] / 60, 4) if v.get("thaw", -1) > 0 else None,
                           "pickup_s": round(v["pickup"] / 60, 4) if v.get("pickup", -1) > 0 else None, "breath_hz": v.get("breathHz"), "tongues": v.get("tongues"),
                           "lights_used": v.get("lightsUsed"), "emitters": v.get("maxEmit")} for t, v in runs.items()},
            "scene_overdraw_layers": {t: (p.get("scene") or {}).get("layers") for t, p in peaks.items()},
            "overdraw_by_cam": {t: {name: {"mid": (peaks_mid.get(t) or {}).get(name, {}).get("layers"), "close": (peaks_close.get(t) or {}).get(name, {}).get("layers")}
                                    for name in sorted(set((peaks_mid.get(t) or {}).keys()) | set((peaks_close.get(t) or {}).keys()))}
                                for t in ("high", "med", "low")},
            "overdraw_close": {t: {name: _od_row(v, t) for name, v in p.items()} for t, p in peaks_close.items()},
            "overdraw_limit_with_margin": D8_OD_LIMIT,
            # 同一阈值下的热区（层数超过 3 / 4 / 5 层的像素占屏比，整段最大）：overdraw_hot_area 按本档上限取阈值（high 5、med 4），两档直接比会差好几倍
            "overdraw_hot_pct_by_threshold": {t: {name: {"mid": ((peaks_mid.get(t) or {}).get(name) or {}).get("hotPct"),
                                                         "close": ((peaks_close.get(t) or {}).get(name) or {}).get("hotPct")}
                                                  for name in ("D8-freeze", "scene")} for t in ("high", "med", "low")},
            "budget_note": ("post_passes 按「项」算：选择性 bloom（high / med）+ 扰动采样（high / med 的 distortion 通道，本示范不用）；记在火把组上。"
                            "draw_calls 只数特效；冻住的角色、宝箱、宝石、火把架是场景物体。火把组的 4 盏光池（C11）是场景里固定的 4 盏点光，不算 draw call。"
                            "同屏特效：火把排（一个实例画 4 支）、冰冻、拾取（宝石光晕 + 引导线 + 爆星一个实例）、悬停，各 1 个，峰值 4（上限 4）"),
        }
        shape = {}
        for t, b in budgets.items():
            fx = {e["id"]: e for e in doc["effects"]} if t == "high" else {e["id"]: e for e in b.get("effects", [])}
            tr = doc["_meta"]["tiers"].get(t) or {}
            shape[t] = {
                "draw_calls": {k: (v.get("draw_calls"), v.get("draw_calls_max")) for k, v in fx.items()},
                "emitters": {k: v.get("emitters") for k, v in fx.items()},
                "bright": max(((tr.get(k) or {}).get("bright_coverage_pct") or 0) for k in fx) if fx else None,
                "overdraw": {k: (peaks.get(t) or {}).get(k, {}).get("layers") for k in list(fx) + ["scene"]},
                "flashes": {k: v.get("flash_times_ms") for k, v in fx.items()},
                "flashes_per_s": tr.get("peak_flashes_per_s"),
            }
        mob = MOBILE_LIMITS
        low = doc["_meta"]["tiers"].get("low") or {}
        shape_ok = (all(all(dc is not None and mx is not None and dc <= mx for dc, mx in v["draw_calls"].values()) for v in shape.values())
                    and all(v["bright"] is not None and v["bright"] <= D8_BRIGHT_LIMIT_PCT for v in shape.values())
                    and all(all(x is not None and x <= D8_OD_LIMIT[t] for x in v["overdraw"].values()) for t, v in shape.items())
                    and len(peaks_close) == 3 and len(peaks_mid) == 3
                    and (doc.get("scene") or {}).get("peak_concurrent_effects", 99) <= D8_MAX_CONCURRENT
                    and all(v["flashes"].get("D8-freeze") == [0] and v["flashes"].get("D8-pickup") == [2000] and v["flashes"].get("D8-torch") == []
                            and v["flashes"].get("D8-hover") == [] for v in shape.values())
                    and all((v["flashes_per_s"] or 0) == 0 for v in shape.values())
                    and all(isinstance(v, dict) and (v.get("emitters") or 0) <= mob["emitters"] - 1 and (v.get("draw_calls") or 0) <= mob["draw_calls"]
                            for k, v in low.items() if k != "scene" and isinstance(v, dict) and "emitters" in v))
        margin = {t: {k: (PC_OVERDRAW_LIMITS[t] - x if x is not None else None) for k, x in v["overdraw"].items()} for t, v in shape.items()}
        doc["_meta"]["d8"]["overdraw_margin"] = margin
        results.append(check("17-d8-budget-shape", shape_ok, method, limits=D8_OD_LIMIT, pc_limits=PC_OVERDRAW_LIMITS, mobile=mob, overdraw_margin=margin, **shape))
        Path(args.d8_budget_out).write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
        out["d8_budget_out"] = args.d8_budget_out


def run_caps(browser, base: str, want: list[str], method: str, results: list[dict], guarded) -> None:
    for be in want:
        def caps(be=be):
            ctx = browser.new_context(viewport={"width": 1400, "height": 900}, device_scale_factor=1)
            try:
                page = ctx.new_page()
                console = ConsoleLog(page)
                results.extend(_caps.run_all(page, base, be, check, method, console))
            finally:
                ctx.close()
        guarded(f"9-caps-{be}", caps)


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

        def warm_fresh(qs: str) -> dict:
            """1b：每次用全新用户目录的独立浏览器测（同一进程里前面编译过的着色器会让结果偏乐观，P2C-ENG-1 E0）。"""
            with fresh_profile(browser, {"width": 1400, "height": 900}) as fctx:
                fctx.add_init_script(RAF_INIT)
                fpage = fctx.pages[0] if fctx.pages else fctx.new_page()
                flab = Lab(fpage, base, shots)
                flab.open(qs)
                fpage.wait_for_timeout(1500)
                return {"profile": "fresh-user-data-dir", **flab.max_frame_after_ready(2000)}

        # 1 load + 1b 预热后首播最长帧
        for be in want:
            def load(be=be):
                qs = "fx=D1&tier=high&meter=full&seed=1" + fq(be)
                info_ = lab.open(qs)
                expected = "WebGPU" if be == "webgpu" else "WebGL2"
                page.wait_for_timeout(1500)
                warm = warm_fresh(qs)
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

        if args.only_caps:
            ctx.close()
            run_caps(browser, base, want, method, results, guarded)
            return out

        if args.only_d2:
            run_d2(lab, page, have, primary, fq, method, results, guarded, args, out)
            ctx.close()
            return out

        if args.only_d3:
            run_d3(lab, page, have, primary, fq, method, results, guarded, args, out)
            ctx.close()
            return out

        if args.only_d4:
            run_d4(lab, page, have, primary, fq, method, results, guarded, args, out)
            ctx.close()
            return out

        if args.only_d5:
            run_d5(lab, page, have, primary, fq, method, results, guarded, args, out)
            ctx.close()
            return out

        if args.only_d6:
            run_d6(lab, page, have, primary, fq, method, results, guarded, args, out)
            ctx.close()
            return out

        if args.only_d7:
            run_d7(lab, page, have, primary, fq, method, results, guarded, args, out)
            ctx.close()
            return out

        if args.only_d8:
            run_d8(lab, page, have, primary, fq, method, results, guarded, args, out)
            ctx.close()
            return out

        for _sec in lab_sections.sections(sys.modules[__name__]):
            if _sec.only(args):
                guarded(f"{_sec.NUM}-{_sec.KEY.lower()}-section", lambda _s=_sec: _s.run(sys.modules[__name__], lab, page, have, primary, fq, method, results, guarded, args, out))
                ctx.close()
                return out

        if args.only_sheet:
            out["contact_sheet"] = contact_sheet(lab, fq(primary), shots, bg=args.sheet_bg) if primary else {"skipped": "没有可用后端"}
            return out

        # 2 tiers
        if primary:
            budgets, overdraw = {}, {}
            for tier in ("high", "med", "low"):
                def tiers(tier=tier):
                    lab.open(f"fx=D1&tier={tier}&meter=full&seed=1{fq(primary)}")
                    r = page.evaluate(JS_WAIT_SIM, CYCLE_SIM_S)
                    ok = (r["peakBrightPct"] <= RED["bright_pct"] and r["peakFlashesPerS"] <= RED["flashes_per_s"]
                          and r["alarms"] == 0 and r["meterSamples"] > 0 and not lab.console)
                    results.append(check(f"2-tier-{tier}", ok, method, warn=r["peakBrightPct"] > RED["bright_warn_pct"], console=list(lab.console), **r))
                    if args.budget_out:
                        budgets[tier] = page.evaluate("() => __lab.budgetJson()")
                        # overdraw：另开诊断模式页面，按固定步逐步量（暂停、不震屏、只放一发），再在每组的峰值帧逐单元拆开
                        lab.open(f"fx=D1&tier={tier}&seed=1&meter=overdraw&paused=1&once=1&evidence=1&hud=0{fq(primary)}")
                        g = page.evaluate(JS_OVERDRAW_GPU, {"every": 1, "maxStep": 900})
                        if g.get("available"):
                            pk = overdraw_peaks(g["frames"])
                            g["breakdown"] = page.evaluate(JS_OVERDRAW_BREAKDOWN, {k: v["step"] for k, v in pk.items() if k != "scene"})
                        overdraw[tier] = g
                guarded(f"2-tier-{tier}", tiers)

            # ENG-2b 第 10 条的直接断言（ENG-2b-FIX 第 5 条）：D1 管线 high / med 开扰动通道、命中后扭曲波网格真在画的单元里；low 都没有
            for tier in ("high", "med", "low"):
                def distortion_on(tier=tier):
                    lab.open(f"fx=D1&tier={tier}&seed=1&t=1.2&paused=1&hud=0{fq(primary)}")
                    r = page.evaluate(JS_DISTORTION_ON)
                    want = tier != "low"
                    ok = r["distortion"] is want and r["wave"] is want and r["waveUnits"] == (1 if want else 0) and not lab.console
                    results.append(check(f"2-distortion-{tier}", ok, method, console=list(lab.console), **r))
                guarded(f"2-distortion-{tier}", distortion_on)
            if args.budget_out and len(budgets) == 3:
                by = (f"python tests/browser/lab_check.py --budget-out，{time.strftime('%Y-%m-%d')}，{method}，"
                      f"?fx=D1&tier=high|med|low&meter=full&seed=1{fq(primary)}，每档两个完整循环（模拟 {CYCLE_SIM_S} s）；"
                      f"overdraw：?meter=overdraw&paused=1&once=1&evidence=1 按固定步逐步量")
                Path(args.budget_out).write_text(json.dumps(d1_budget(budgets, overdraw, by), ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
                out["budget_out"] = args.budget_out
                if args.budget_tier_dir:
                    tdir = Path(args.budget_tier_dir)
                    tdir.mkdir(parents=True, exist_ok=True)
                    out["budget_tiers"] = {}
                    for t in ("high", "med", "low"):
                        tp = tdir / f"d1.budget.{t}.json"
                        tp.write_text(json.dumps(d1_budget(budgets, overdraw, by, t), ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
                        out["budget_tiers"][t] = str(tp)

            # E8：预算 JSON 每个特效带层清单的 lint 结果（Director.layerManifest；vfx_budget_check.py 不读这两个字段）
            def budget_layers():
                b = page.evaluate("() => __lab.budgetJson()")
                got = {fx["id"]: {"layer_count": fx.get("layer_count"), "layer_lint": fx.get("layer_lint")} for fx in b["effects"]}
                ok = all(isinstance(v["layer_lint"], list) and (v["layer_count"] or 0) >= 5 for v in got.values()) and len(got) == 2
                results.append(check("2-budget-layers", ok, method, effects=got))
            guarded("2-budget-layers", budget_layers)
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
                golden_ok = a["hash"] == GOLDEN_HASH and abs(float(a["brightPct"]) - GOLDEN_BRIGHT) < 5e-5
                results.append(check("3-determinism-golden", golden_ok, method, backend=a["backend"],
                                     hashA=a["hash"], brightPct=a.get("brightPct"),
                                     goldenHash=GOLDEN_HASH, goldenBrightPct=GOLDEN_BRIGHT))
                lab.open(GOLDEN_FLIGHT_QS + fq(primary))
                f = lab.capture("detFlight")
                flight_ok = f["hash"] == GOLDEN_FLIGHT_HASH and abs(float(f["brightPct"]) - GOLDEN_FLIGHT_BRIGHT) < 5e-5
                results.append(check("3-determinism-golden-flight", flight_ok, method, backend=f["backend"], hash=f["hash"],
                                     brightPct=f.get("brightPct"), goldenHash=GOLDEN_FLIGHT_HASH, goldenBrightPct=GOLDEN_FLIGHT_BRIGHT))
            else:
                results.append(check("3-determinism-golden", None, method, backend=a.get("backend"),
                                     reason=f"主后端不是 WebGPU，跳过基准哈希 {GOLDEN_HASH} 与 t=1.2 高亮 {GOLDEN_BRIGHT}% 的对照"))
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
                from _metrics import bg_shift, frame_metrics
                base_qs = "fx=D1&seed=1&paused=1&hud=0&meter=off&tier=high&bg=scene&cam=shoulder" + fq(primary)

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
                    raw, box = shake_boxes(m, frame.size[0], frame.size[1])
                    errs = [c for c in lab.console if c["type"] in ("error", "pageerror", "http")]
                    return raw, box, info, errs, bg_shift(baseline, frame)

                free = crop("", False)
                locked = crop("", True)
                still = crop("&evidence=1", False)
                # 框一律是接触表实际用的本体框（shake_boxes）。
                delta = max(edges(locked[0], still[0]), edges(locked[1], still[1]))
                free_delta = max(edges(free[0], still[0]), edges(free[1], still[1]))
                errs = free[3] + locked[3] + still[3]
                # 背景位移只在有纹理的块上测（无纹理块各位移同分，测不出），一个能测的块都没有记 None，判失败。
                # 静止画面（evidence=1 不震屏）和钉住相机后，背景位移都必须为 0。
                shifts_ok = still[4] == 0 and locked[4] == 0
                # 不钉相机时，本体裁框要明显变大，或背景块的位移要大于钉住之后。
                seen = free_delta > 4 or (free[4] is not None and locked[4] is not None and free[4] > locked[4])
                ok = delta <= 4 and seen and shifts_ok and found["best"] > 0.004 and not errs
                results.append(check("8-shake-crop", ok, method, delta=delta, freeDelta=free_delta, seen=seen,
                                      camOff=round(found["best"], 5), step=found["bestStep"],
                                      rawLock=list(locked[0]), rawStill=list(still[0]), rawFree=list(free[0]),
                                      boxLock=list(locked[1]), boxStill=list(still[1]), boxFree=list(free[1]),
                                      shiftFree=free[4], shiftLock=locked[4], shiftStill=still[4], console=errs))
            guarded("8-shake-crop", shake_crop)

        # 11 D2「三连刀光」
        if not args.skip_d2:
            run_d2(lab, page, have, primary, fq, method, results, guarded, args, out)

        # 12 D3「溶解消失」
        if not args.skip_d3:
            run_d3(lab, page, have, primary, fq, method, results, guarded, args, out)

        # 13 D4「护盾受击」
        if not args.skip_d4:
            run_d4(lab, page, have, primary, fq, method, results, guarded, args, out)

        # 14 D5 落地冲击波（ART-D5）
        if not args.skip_d5:
            run_d5(lab, page, have, primary, fq, method, results, guarded, args, out)

        # 15 D6 预警法阵 → 陨石（ART-D6）
        if not args.skip_d6:
            run_d6(lab, page, have, primary, fq, method, results, guarded, args, out)

        # 16 D7 像素冲刺斩（ART-D7）
        if not args.skip_d7:
            run_d7(lab, page, have, primary, fq, method, results, guarded, args, out)

        # 17 D8 冰冻 + 火把 + 拾取 + 可交互高亮（ART-D8）
        if not args.skip_d8:
            run_d8(lab, page, have, primary, fq, method, results, guarded, args, out)

        for _sec in lab_sections.sections(sys.modules[__name__]):
            if not _sec.skip(args):
                guarded(f"{_sec.NUM}-{_sec.KEY.lower()}-section", lambda _s=_sec: _s.run(sys.modules[__name__], lab, page, have, primary, fq, method, results, guarded, args, out))

        # 10 overdraw 诊断模式（两种后端）
        od_by_be: dict = {}
        for be in have:
            def overdraw_check(be=be):
                lab.open(OVERDRAW_QS + fq(be))
                r = page.evaluate(JS_OVERDRAW_CHECK)
                errs = [c for c in lab.console if c["type"] in ("error", "pageerror", "http")]
                tot = r.get("total") or {}
                grp = r.get("groups") or {}
                readings_ok = all((tot.get(m) or {}).get("p95", 0) > 0 for m in ("rasterized", "surviving")) and \
                    all((g.get("rasterized") or {}).get("p95", 0) > 0 for g in grp.values()) and len(grp) == 2
                hud_live_ok = all("p95" in h["text"] for h in r["hudLive"]) and len(r["hudLive"]) == 2
                hud_na_ok = all(h["text"].startswith("N/A（模拟") and "na" in h["cls"] for h in r["hudNA"]) and len(r["hudNA"]) == 2
                hud_idle_ok = all(h["text"].startswith("—") for h in r["hudIdle"])
                restore_ok = r["snapEqual"] and r["compare"].get("maxAbsDiff") == 0 and r["compare"].get("changedPixels") == 0
                ok = (bool(r["live"]) and (r["selfTest"] or {}).get("ok") is True and r["samples"] > 0 and readings_ok and restore_ok
                      and all(v == 0 for v in (r.get("sumCheck") or {"x": 1}).values()) and not r.get("unsupported")
                      and hud_live_ok and hud_na_ok and hud_idle_ok and not errs)
                od_by_be[be] = r
                results.append(check(f"10-overdraw-{be}", ok, method, step=r.get("step"), selfTest=r.get("selfTest"), samples=r["samples"],
                                     restore={"blendSnapshotEqual": r["snapEqual"], "compare": r["compare"]}, total=tot, groups=grp,
                                     sumCheck=r.get("sumCheck"), hudLive=r["hudLive"], hudNA=r["hudNA"], hudIdle=r["hudIdle"], console=errs))
            guarded(f"10-overdraw-{be}", overdraw_check)
        if "webgpu" in od_by_be and "webgl" in od_by_be:
            def overdraw_parity():
                a, b = od_by_be["webgpu"], od_by_be["webgl"]
                rows = {}
                ok = a.get("step") == b.get("step")
                for name in ["total"] + sorted((a.get("groups") or {}).keys()):
                    ra = (a["total"] if name == "total" else a["groups"][name])["rasterized"]
                    rb = (b["total"] if name == "total" else b["groups"][name])["rasterized"]
                    rel = abs(ra["fragments"] - rb["fragments"]) / max(1, ra["fragments"])
                    rows[name] = {"webgpu": ra, "webgl": rb, "fragmentsRelDiff": round(rel, 5)}
                    ok = ok and ra["p95"] == rb["p95"] and ra["max"] == rb["max"] and rel <= 0.01
                results.append(check("10-overdraw-parity", ok, method, rows=rows))
            guarded("10-overdraw-parity", overdraw_parity)
        else:
            results.append(check("10-overdraw-parity", None, method, reason="需要两种后端都可用"))

        # D1 接触表（不是检查项，只导出图给人看）
        if primary and not args.no_sheet:
            def sheet():
                out["contact_sheet"] = contact_sheet(lab, fq(primary), shots, bg=args.sheet_bg)
            guarded("contact-sheet", sheet)
        ctx.close()

        # 9 能力验证示范（?demo=caps，P2C-ENG-1）：每项能力一格
        run_caps(browser, base, want, method, results, guarded)
        if args.only_caps:
            return out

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
    ap.add_argument("--budget-out", help="把 high 档两轮实测的 __lab.budgetJson() 写到这个路径（vfx_budget_check.py 的输入格式；_meta 里附三档读数与手机档对照；overdraw 用 GPU 诊断模式实测）")
    ap.add_argument("--budget-tier-dir", help="和 --budget-out 一起用：另把三档各一份预算 JSON 写进这个目录（d1.budget.high|med|low.json）")
    ap.add_argument("--only-sheet", action="store_true", help="只导出接触表，跳过六项检查（美术迭代用）")
    ap.add_argument("--d2-budget-out", help="把 D2 high 档实测预算 JSON 写到这个路径（demo/engine/demos/d2.budget.json；附三档读数、overdraw 实测、单刀屏占比）")
    ap.add_argument("--skip-d2", action="store_true", help="跳过第 11 项 D2 检查")
    ap.add_argument("--only-d2", action="store_true", help="只跑第 1 项加载和第 11 项 D2 检查（美术迭代、录金标、导出 D2 预算用）")
    ap.add_argument("--d3-budget-out", help="把 D3 high 档实测预算 JSON 写到这个路径（demo/engine/demos/d3.budget.json；附三档读数、overdraw 实测、溶解节奏）")
    ap.add_argument("--skip-d3", action="store_true", help="跳过第 12 项 D3 检查")
    ap.add_argument("--only-d3", action="store_true", help="只跑第 1 项加载和第 12 项 D3 检查（美术迭代、录金标、导出 D3 预算用）")
    ap.add_argument("--d4-budget-out", help="把 D4 high 档（精防）实测预算 JSON 写到这个路径（demo/engine/demos/d4.budget.json；附三档读数、overdraw 实测、格挡节奏与槽号）")
    ap.add_argument("--skip-d4", action="store_true", help="跳过第 13 项 D4 检查")
    ap.add_argument("--only-d4", action="store_true", help="只跑第 13 项 D4 检查（美术迭代、录金标、导出 D4 预算用）")
    ap.add_argument("--d5-budget-out", help="把 D5 high 档实测预算 JSON 写到这个路径（demo/engine/demos/d5.budget.json；附三档读数、overdraw 中景 / 近景实测、冲击波幅度、节奏）")
    ap.add_argument("--skip-d5", action="store_true", help="跳过第 14 项 D5 检查")
    ap.add_argument("--only-d5", action="store_true", help="只跑第 14 项 D5 检查（美术迭代、录金标、导出 D5 预算用）")
    ap.add_argument("--d6-budget-out", help="把 D6 high 档实测预算 JSON 写到这个路径（demo/engine/demos/d6.budget.json；附三档读数、中景 / 近景高亮与 overdraw、正午与连放闪光、节奏）")
    ap.add_argument("--skip-d6", action="store_true", help="跳过第 15 项 D6 检查")
    ap.add_argument("--d6-parts", help="只跑 D6 的这几部分（逗号分隔：load,tiers,flash,run,readable,rapid,hit,det,parity；美术迭代用；缺省全跑）")
    ap.add_argument("--only-d6", action="store_true", help="只跑第 15 项 D6 检查（美术迭代、录金标、导出 D6 预算用）")
    ap.add_argument("--d7-budget-out", help="把 D7 high 档实测预算 JSON 写到这个路径（demo/engine/demos/d7.budget.json；附三档读数、中景 / 近景高亮与 overdraw、光敏各组、节奏、像素格稳定性）")
    ap.add_argument("--skip-d7", action="store_true", help="跳过第 16 项 D7 检查")
    ap.add_argument("--d7-parts", help="只跑 D7 的这几部分（逗号分隔：load,tiers,flash,margin,run,rapid,toggle,pan,det,parity；美术迭代用；缺省全跑）")
    ap.add_argument("--only-d7", action="store_true", help="只跑第 16 项 D7 检查（美术迭代、录金标、导出 D7 预算用）")
    ap.add_argument("--d8-budget-out", help="把 D8 high 档实测预算 JSON 写到这个路径（demo/engine/demos/d8.budget.json；附三档读数、中景 / 近景高亮与 overdraw、正午与连放闪光、描边、循环）")
    ap.add_argument("--skip-d8", action="store_true", help="跳过第 17 项 D8 检查")
    ap.add_argument("--d8-parts", help="只跑 D8 的这几部分（逗号分隔：load,tiers,flash,run,outline,post,loop,det,parity；美术迭代用；缺省全跑）")
    ap.add_argument("--only-d8", action="store_true", help="只跑第 17 项 D8 检查（美术迭代、录金标、导出 D8 预算用）")
    ap.add_argument("--skip-engine", action="store_true", help="跳过第 7 项引擎接入检查（engine_check.py）")
    ap.add_argument("--only-caps", action="store_true", help="只跑第 9 项能力验证示范（?demo=caps）")
    for _sec in lab_sections.sections(sys.modules[__name__]): _sec.add_args(ap)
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
