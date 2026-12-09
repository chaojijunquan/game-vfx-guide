#!/usr/bin/env python3
"""
engine_check.py —— 引擎接入真实游戏的浏览器检查（Playwright 无头，两种后端），驱动 tests/browser/game.html。

game.html 是一个最小「游戏」：自己的渲染器、场景、相机、主循环，只引用 code/threejs/。检查项：
  integration-{none,own,vfx}  三种接法（直接 renderer.render / 游戏自己的后处理 / 本引擎 post.js 管线）：
                              console 0 条 error / warning、无 pageerror；飞行帧火球核心可见（高温像素）、命中帧特效可见（暖色像素）；
                              软粒子共用深度贴图读回 = 当前画面的不透明深度（目标箱子正面与投影算出的深度差 < 2e-4，天空 = 1）
  leak-tier / leak-pipeline / leak-director
                              切档 20 次、重建管线 10 次、Director 销毁再建 10 次后，贴图数与贴图字节回到基线
  determinism-overflow        三发重叠火球（池不够、quarks 扩容都发生在固定步里）：首轮与第 2、3 轮逐步摘要一致
  stream-independence         同一颗火球的粒子不因 6 米外多放一个余烬而改变（每个实例在自己派生的随机流里更新）
  handle-generation           池复用实例时发新句柄：旧句柄 kill() 不影响新特效
  warmup-maxframe             冷启动预热后立刻放一发：前 2.5 s 最长帧 <= 50 ms
  tier-emission               三档火球粒子数之比 ≈ 1 : 0.6 : 0.3（Director 的档位发射乘子）
  hitstop-freeze              顿帧时火花层冻结、核心层照走，恢复后火花继续
  reduced-motion-shake        减动模式 hit 事件 shake = 建议值 × 0.25
  scale / world-scale / follow  单次 spawn 等比缩放（网格、发射器、火花散布与尺寸、光源距离、焦痕都 ×2）、
                              Director 世界尺度（worldScale=2 + scale=1 与 worldScale=1 + scale=2 相同）、跟随 Object3D 与位置回调
  depth-copies                每帧全屏深度拷贝数（数 10 帧取平均）：high 1 次（所有软粒子批共用），med / low 0 次
  k01-tiles                   K01 转发序列帧参数（tiles / blendTiles / startTile / frameOverLife）
  hit-dir-reset / floor-y     emitHit 不传 dir 时 dir 归零；地面在 5 m 高时投射物把 floorY 传给冲击（有地环和焦痕）

用法：python tests/browser/engine_check.py [--backend both|webgpu|webgl] [--channel chrome] [--only 名字,名字]
退出码：0 全部通过；1 有失败项；2 环境问题（没装 playwright、浏览器或服务器起不来）。
"""
from __future__ import annotations

import argparse
import io
import json
import sys

from _harness import ConsoleLog, EnvError, browser_session, check, failed

MAX_FRAME_AFTER_WARMUP_MS = 50.0  # 60 Hz 下掉一帧是 33 ms、可以接受；超过 50 ms（连掉两帧以上）玩家看得出卡顿
LEAK_BYTES_TOL = 0.01  # 贴图字节允许 1% 浮动（同尺寸重建应完全一致；留 1% 给驱动侧对齐）
HIT_T = 0.7 + 10.21 / 18  # game.html 默认弹道：(-5,1.5,0) → (5,1,-2)

JS_DIGEST = """window.__digest = (inst) => { let h = 0x811c9dc5, n = 0;
  const mix = (v) => { const q = Math.round(v * 1e5) | 0; for (let k = 0; k < 4; k++) h = Math.imul(h ^ ((q >>> (k * 8)) & 255), 0x01000193) >>> 0; };
  const list = inst ? [inst] : [...__g.director().kernel.active()].map((s) => s.instance);
  for (const it of list) for (const e of it.systems) { const ps = e.ps; for (let i = 0; i < ps.particleNum; i++) { const p = ps.particles[i];
    mix(p.position.x); mix(p.position.y); mix(p.position.z); mix(p.size.x); n++; } }
  return { h: h.toString(16), n }; };
window.__find = (id) => { const s = [...__g.director().kernel.active()].find((x) => x.id === id); return s ? s.instance : null; };"""

JS_DET = """async () => { const G = __g, d = G.director(), V = G.THREE.Vector3; G.setPaused(true);
  const plan = [[0, new V(5, 1, -2)], [0.15, new V(4, 1.2, 0)], [0.3, new V(3, 0.8, 2)]];
  const runs = [];
  for (let run = 0; run < 3; run++) {
    d.reset(9); let k = 0; const cold0 = d.stats().coldCreates;
    const off = d.onStep(() => { while (k < plan.length && d.time + 1e-9 >= plan[k][0]) { d.spawn('fireball', { from: new V(-5, 1.5, 0), to: plan[k][1], power: 1 }); k++; } });
    const frames = [];
    for (const t of [0.4, 0.9, 1.3, 1.5, 1.8, 2.4]) { d.advance(Math.round(t * 60) - d.steps); frames.push(__digest()); }
    off(); runs.push({ cold: d.stats().coldCreates - cold0, frames });
  }
  return runs; }"""

JS_STREAM = """async () => { const G = __g, d = G.director(), V = G.THREE.Vector3; G.setPaused(true);
  const one = (withOther) => { d.reset(3); if (withOther) d.spawn('embers', { position: new V(0, 0.5, 6) });
    const h = G.fire(); d.advance(60); return { digest: __digest(__find('fireball')), spawnIndex: __find('fireball').spawnIndex }; };
  return { alone: one(false), withOther: one(true) }; }"""

JS_HANDLE = """async () => { const G = __g, d = G.director(), V = G.THREE.Vector3; G.setPaused(true); d.reset(1);
  const P = { position: new V(0, 1, 0), power: 1, scorch: null, embers: null };
  const h1 = d.spawn('impact', P); d.advance(60 * 4); const h1AfterEnd = h1.active;
  const h2 = d.spawn('impact', P); const same = h1 === h2; const h2Before = h2.active;
  h1.kill(); return { h1AfterEnd, same, h2Before, h2AfterOldKill: h2.active }; }"""

JS_TIER = """async () => { const G = __g, d = G.director(); G.setPaused(true); const out = {};
  for (const t of ['high', 'med', 'low']) { d.setTier(t); d.reset(2); G.fire(); d.advance(62); out[t] = __find('fireball').liveParticles(); }
  d.setTier('high'); d.reset(1); return out; }"""

JS_HITSTOP = """async () => { const G = __g, d = G.director(), V = G.THREE.Vector3; G.setPaused(true); d.reset(4);
  d.spawn('impact', { position: new V(0, 1, 0), dir: new V(1, 0, 0), power: 1, scorch: null, embers: null }); d.advance(4);
  const inst = __find('impact'); const snap = () => { const ps = inst.sparks.ps, a = []; for (let i = 0; i < ps.particleNum; i++) a.push(ps.particles[i].position.toArray()); return a; };
  const diff = (a, b) => { let m = 0; for (let i = 0; i < Math.min(a.length, b.length); i++) for (let k = 0; k < 3; k++) m = Math.max(m, Math.abs(a[i][k] - b[i][k])); return { m, na: a.length, nb: b.length }; };
  const s0 = snap(), blast0 = inst.blast.scale.x; d.setHitStop(true); d.advance(6); const s1 = snap(), blast1 = inst.blast.scale.x;
  d.setHitStop(false); d.advance(3); const s2 = snap(); d.reset(1);
  return { sparks: s0.length, frozen: diff(s0, s1), coreMoved: Math.abs(blast1 - blast0), resumed: diff(s1, s2) }; }"""

JS_SHAKE = """async () => { const G = __g, d = G.director(); G.setPaused(true); const out = {};
  for (const rm of [false, true]) { d.setSafety({ reducedMotion: rm }); d.reset(1); G.hits.length = 0; G.fire(); d.advance(90); out[rm ? 'reduced' : 'normal'] = G.hits.length ? G.hits[0].shake : null; }
  d.setSafety({ reducedMotion: false }); d.reset(1); return out; }"""

JS_SCALE = """async (scale) => { const G = __g, d = G.director(), V = G.THREE.Vector3; G.setPaused(true); d.reset(1);
  const at = new V(0, 1, 0);
  d.spawn('impact', { position: at, dir: new V(1, 0, 0), power: 1, floorY: 0, scale, embers: null }); d.advance(6);
  d.root.updateMatrixWorld(true);
  const inst = __find('impact'), sc = __find('scorch'); const light = d._lights.find((l) => l.busy);
  const ws = (o) => new V().setFromMatrixScale(o.matrixWorld).x;
  const sp = inst.sparks.ps; let spread = 0, size = 0;
  for (let i = 0; i < sp.particleNum; i++) { const q = sp.particles[i]; spread = Math.max(spread, q.position.distanceTo(at)); size += q.size.x; }
  const r = { blast: ws(inst.blast), ring: ws(inst.ring), smokeEmitter: ws(inst.smoke.ps.emitter), sparksEmitter: ws(inst.sparks.ps.emitter),
    lightDistance: light ? light.light.distance : null, decal: sc ? ws(sc.decal) : null, sparkSpread: spread, sparkSize: sp.particleNum ? size / sp.particleNum : null,
    sparks: sp.particleNum, ringVisible: inst.ring.visible };
  d.reset(1); return r; }"""

JS_FOLLOW = """async () => { const G = __g, d = G.director(), V = G.THREE.Vector3; G.setPaused(true); d.reset(1);
  const wp = (o) => o.getWorldPosition(new V());
  const obj = new G.THREE.Object3D(); obj.position.set(0, 1, 0); G.scene.add(obj); obj.updateMatrixWorld(true);
  d.spawn('impact', { follow: obj, power: 1, scorch: null, embers: null }); d.advance(2);
  const inst = __find('impact'); const a = wp(inst.blast), ea = wp(inst.sparks.ps.emitter);
  obj.position.x += 1; obj.position.z -= 0.5; obj.updateMatrixWorld(true); d.advance(1);
  const b = wp(inst.blast), eb = wp(inst.sparks.ps.emitter);
  d.reset(1); const p = new V(2, 1, 0);
  d.spawn('impact', { position: p.clone(), follow: (out) => out.copy(p), power: 1, scorch: null, embers: null }); d.advance(2);
  const inst2 = __find('impact'); const c = wp(inst2.blast); p.y += 0.5; d.advance(1); const e = wp(inst2.blast);
  G.scene.remove(obj); d.reset(1);
  return { startAtObject: [a.x, a.y, a.z], objDelta: [b.x - a.x, b.y - a.y, b.z - a.z], emitterDelta: [eb.x - ea.x, eb.y - ea.y, eb.z - ea.z], fnDelta: [e.x - c.x, e.y - c.y, e.z - c.z] }; }"""

JS_COPIES = """async () => { const G = __g, r = G.renderer; let n = 0; const proto = Object.getPrototypeOf(r), orig = proto.copyFramebufferToTexture;
  proto.copyFramebufferToTexture = function (...a) { n++; return orig.apply(this, a); }; const out = {};
  try { for (const t of ['high', 'med', 'low']) { G.setTier(t); await G.goto(1.32); n = 0; await G.nextFrames(10); out[t] = +(n / 10).toFixed(2); } }
  finally { proto.copyFramebufferToTexture = orig; }
  G.setTier('high'); await G.goto(0); return out; }"""

JS_SOFT_DEPTH = """async () => { const G = __g, T = G.THREE, r = G.renderer, d = G.director(), cam = G.camera;
  const { texture, vec4, uniform } = await import('three/tsl');
  await G.goto(1.32); await G.nextFrames(2);
  const P = new T.Vector3(5, 1, -1.5); const n = P.clone().project(cam);
  const expectBox = r.backend.isWebGPUBackend ? n.z : (n.z + 1) / 2;
  const uvU = uniform(new T.Vector2((n.x + 1) / 2, (1 - n.y) / 2));
  const m = new T.NodeMaterial(); m.toneMapped = false; m.colorNode = vec4(texture(d._depthTex, uvU).x, 0, 0, 1);
  const quad = new T.QuadMesh(m); const rt = new T.RenderTarget(1, 1, { type: T.FloatType, depthBuffer: false });
  const read = async () => { const prev = r.getRenderTarget(); r.setRenderTarget(rt); quad.render(r); r.setRenderTarget(prev); return (await r.readRenderTargetPixelsAsync(rt, 0, 0, 1, 1))[0]; };
  const box = await read(); uvU.value.set(0.03, 0.03); const sky = await read();
  rt.dispose(); m.dispose();
  return { box: +box.toFixed(5), expectBox: +expectBox.toFixed(5), sky: +sky.toFixed(5) }; }"""

JS_TILES = """async () => { const K = await import('/code/threejs/recipes/K01-quarks.js'); const tex = __g.THREE;
  const ps = K.rateSystem({ material: K.additiveMaterial(null), tiles: [4, 2], blendTiles: true, startTile: [0, 7], frameOverLife: [0, 7] });
  const b = ps.behaviors.find((x) => x.type === 'FrameOverLife');
  return { u: ps.uTileCount, v: ps.vTileCount, blend: ps.blendTiles, startTile: [ps.startTileIndex.a, ps.startTileIndex.b], frameOverLife: !!b }; }"""

JS_DIR = """async () => { const d = __g.director(), V = __g.THREE.Vector3; d.reset(1);
  d.emitHit(null, { point: new V(0, 0, 0), dir: new V(0, 0, 1) }); const e = d.emitHit(null, { point: new V(1, 0, 0) }); return e.dir.toArray(); }"""

JS_FLOOR = """async () => { const G = __g, d = G.director(), V = G.THREE.Vector3; G.setPaused(true); d.reset(1);
  G.fire({ from: new V(-5, 6.5, 0), to: new V(5, 6.2, -2), floorY: 5 }); d.advance(Math.round((0.7 + 10.21 / 18) * 60) + 4);
  const inst = __find('impact'); const r = { impact: !!inst, impactFloorY: inst ? inst.floorY : null, ringVisible: inst ? inst.ring.visible : null, scorch: !!__find('scorch') };
  d.reset(1); return r; }"""

JS_SOAK = """async (kind) => { const G = __g; const base = G.mem(); const seq = [];
  const settle = async () => { await G.goto(1.32); await G.nextFrames(2); };
  if (kind === 'tier') { const order = ['med', 'low', 'high', 'med', 'low', 'high', 'med', 'low', 'high', 'med', 'low', 'high', 'med', 'low', 'high', 'med', 'low', 'high', 'med', 'high'];
    for (const t of order) { G.setTier(t); await settle(); seq.push(G.mem().textures); } }
  else if (kind === 'pipeline') { for (let i = 0; i < 10; i++) { G.rebuildPipeline(); await settle(); seq.push(G.mem().textures); } }
  else { for (let i = 0; i < 10; i++) { G.dispose(); await G.init(1); await settle(); seq.push(G.mem().textures); } }
  return { base, after: G.mem(), seq }; }"""


def pixels(page) -> dict:
    """canvas 截图 → 暖色像素（R > 150 且 R > B + 60）与高温像素（R、G 都 >= 200，火球核心 / 爆心）。"""
    from PIL import Image
    img = Image.open(io.BytesIO(page.locator("canvas").screenshot())).convert("RGB")
    warm = hot = 0
    for r, g, b in img.getdata():
        if r > 150 and r > b + 60:
            warm += 1
        if r >= 200 and g >= 200:
            hot += 1
    return {"warm": warm, "hot": hot}


class Game:
    def __init__(self, browser, base: str, backend: str):
        self.browser, self.base, self.backend = browser, base, backend
        self.ctx = browser.new_context(viewport={"width": 900, "height": 520})
        self.page = self.ctx.new_page()
        self.log = ConsoleLog(self.page)

    def open(self, qs: str) -> dict:
        self.log.clear()
        q = qs + ("&forceWebGL=1" if self.backend == "webgl" else "")
        self.page.goto(f"{self.base}/tests/browser/game.html?{q}", wait_until="load")
        self.page.wait_for_function("() => window.__g && (window.__g.ready || window.__g.errors.length)", timeout=90000)
        errs = self.page.evaluate("() => __g.errors")
        if errs:
            raise RuntimeError("game.html 初始化失败：" + "; ".join(errs)[:300])
        self.page.evaluate(JS_DIGEST)
        return {"backend": self.page.evaluate("() => __g.backend")}

    def ev(self, js: str, arg=None):
        return self.page.evaluate(js, arg) if arg is not None else self.page.evaluate(js)

    def close(self) -> None:
        self.ctx.close()


def run_backend(browser, base: str, be: str, only: set[str] | None, results: list[dict]) -> None:
    method = f"Playwright 无头（{be}）"
    ref: dict = {}  # scale 检查的结果，world-scale 拿来对照
    want = lambda name: not only or name in only  # noqa: E731
    expected = "WebGPU" if be == "webgpu" else "WebGL2"

    def guarded(name: str, fn) -> None:
        if not want(name):
            return
        try:
            results.append(fn())
        except Exception as e:  # 初始化失败、超时、断言异常都算失败
            results.append(failed(f"{name}-{be}", method, e))

    # 三种接法
    integ: dict[str, dict] = {}
    for mode in ("none", "own", "vfx"):
        def one(mode=mode):
            g = Game(browser, base, be)
            try:
                info = g.open(f"post={mode}")
                frames = {}
                for label, t in (("noFx", 0), ("flight", 1.0), ("impact", HIT_T + 0.05)):
                    g.ev("async (t) => await __g.goto(t)", t)
                    frames[label] = pixels(g.page)
                depth = g.ev(JS_SOFT_DEPTH)  # 软粒子共用深度贴图里是不是当前画面的不透明深度（目标箱子 / 天空）
                console = g.log.snapshot()
                integ[mode] = frames
                depth_ok = abs(depth["box"] - depth["expectBox"]) < 2e-4 and depth["sky"] > 0.9999  # 箱子与其后地面的深度差约 1e-3
                ok = (info["backend"] == expected and not console and frames["noFx"]["warm"] < 50 and depth_ok
                      and frames["flight"]["hot"] >= 20 and frames["flight"]["warm"] >= 150 and frames["impact"]["warm"] >= 400)
                return check(f"integration-{mode}-{be}", ok, method, backend=info["backend"], frames=frames, softDepth=depth,
                             console=console[:5], consoleCount=len(console))
            finally:
                g.close()
        guarded(f"integration-{mode}", one)

    # 同一页面里的引擎行为（post=vfx）
    g = None
    try:
        g = Game(browser, base, be)
        g.open("post=vfx")

        def det():
            runs = g.ev(JS_DET)
            same = all(r["frames"] == runs[0]["frames"] for r in runs[1:])
            return check(f"determinism-overflow-{be}", same and runs[0]["cold"] > 0, method,
                         coldFirstRun=runs[0]["cold"], firstRun=runs[0]["frames"], secondRun=runs[1]["frames"], thirdRun=runs[2]["frames"])
        guarded("determinism-overflow", det)

        def stream():
            r = g.ev(JS_STREAM)
            return check(f"stream-independence-{be}", r["alone"]["digest"] == r["withOther"]["digest"], method, **r)
        guarded("stream-independence", stream)

        def handle():
            r = g.ev(JS_HANDLE)
            ok = (not r["same"]) and r["h2Before"] and r["h2AfterOldKill"] and not r["h1AfterEnd"]
            return check(f"handle-generation-{be}", ok, method, **r)
        guarded("handle-generation", handle)

        def tier():
            r = g.ev(JS_TIER)
            hi = max(1, r["high"])
            ratios = {"med": round(r["med"] / hi, 3), "low": round(r["low"] / hi, 3)}
            ok = r["high"] > 50 and abs(ratios["med"] - 0.6) <= 0.12 and abs(ratios["low"] - 0.3) <= 0.12
            return check(f"tier-emission-{be}", ok, method, particles=r, ratios=ratios)
        guarded("tier-emission", tier)

        def hitstop():
            r = g.ev(JS_HITSTOP)
            ok = r["sparks"] > 0 and r["frozen"]["m"] == 0 and r["coreMoved"] > 0 and r["resumed"]["m"] > 1e-4
            return check(f"hitstop-freeze-{be}", ok, method, **r)
        guarded("hitstop-freeze", hitstop)

        def shake():
            r = g.ev(JS_SHAKE)
            ok = r["normal"] == 0.5 and r["reduced"] is not None and abs(r["reduced"] - 0.125) < 1e-9
            return check(f"reduced-motion-shake-{be}", ok, method, **r)
        guarded("reduced-motion-shake", shake)

        def scale():
            a, b = g.ev(JS_SCALE, 1), g.ev(JS_SCALE, 2)
            keys = ["blast", "ring", "smokeEmitter", "sparksEmitter", "lightDistance", "decal", "sparkSpread", "sparkSize"]
            ratios = {k: (round(b[k] / a[k], 4) if a.get(k) and b.get(k) else None) for k in keys}
            ok = all(v is not None and abs(v - 2) < 0.02 for v in ratios.values()) and a["sparks"] == b["sparks"] > 0
            ref["scale2"] = b
            return check(f"scale-{be}", ok, method, scale1=a, scale2=b, ratios=ratios)
        guarded("scale", scale)

        def follow():
            r = g.ev(JS_FOLLOW)
            near = lambda v, w: all(abs(x - y) < 1e-6 for x, y in zip(v, w))  # noqa: E731
            ok = (near(r["startAtObject"], [0, 1, 0]) and near(r["objDelta"], [1, 0, -0.5]) and near(r["emitterDelta"], [1, 0, -0.5])
                  and near(r["fnDelta"], [0, 0.5, 0]))
            return check(f"follow-{be}", ok, method, **r)
        guarded("follow", follow)

        def copies():
            r = g.ev(JS_COPIES)
            return check(f"depth-copies-{be}", r == {"high": 1, "med": 0, "low": 0}, method, copiesPerFrame=r)
        guarded("depth-copies", copies)

        def tiles():
            r = g.ev(JS_TILES)
            ok = r["u"] == 4 and r["v"] == 2 and r["blend"] is True and r["startTile"] == [0, 7] and r["frameOverLife"]
            return check(f"k01-tiles-{be}", ok, method, **r)
        guarded("k01-tiles", tiles)

        def hitdir():
            v = g.ev(JS_DIR)
            return check(f"hit-dir-reset-{be}", v == [0, 0, 0], method, dirWithoutArg=v)
        guarded("hit-dir-reset", hitdir)

        def floor():
            r = g.ev(JS_FLOOR)
            return check(f"floor-y-{be}", bool(r["impact"] and r["ringVisible"] and r["scorch"] and r["impactFloorY"] == 5), method, **r)
        guarded("floor-y", floor)

        for kind in ("tier", "pipeline", "director"):
            def soak(kind=kind):
                r = g.ev(JS_SOAK, kind)
                b, a = r["base"], r["after"]
                dbytes = (a["texturesSize"] - b["texturesSize"]) / max(1, b["texturesSize"])
                ok = a["textures"] == b["textures"] and abs(dbytes) <= LEAK_BYTES_TOL and a["renderTargets"] == b["renderTargets"]
                return check(f"leak-{kind}-{be}", ok, method, base=b, after=a, texturesPerRound=r["seq"], bytesDelta=round(dbytes, 4))
            guarded(f"leak-{kind}", soak)
        if want("console-after-behaviour"):
            results.append(check(f"console-after-behaviour-{be}", not g.log.snapshot(), method, console=g.log.snapshot()[:5]))
    except Exception as e:
        results.append(failed(f"engine-page-{be}", method, e))
    finally:
        if g:
            g.close()

    # Director 世界尺度：worldScale=2 的页面里 scale=1 应与 worldScale=1 的 scale=2 一样
    def world():
        w = Game(browser, base, be)
        try:
            w.open("post=vfx&worldScale=2")
            r = w.ev(JS_SCALE, 1)
            r2 = ref.get("scale2")
            keys = ["blast", "ring", "smokeEmitter", "lightDistance", "decal", "sparkSpread", "sparkSize"]
            same = r2 is not None and all(abs(r[k] - r2[k]) <= 1e-6 * max(1, abs(r2[k])) for k in keys)
            return check(f"world-scale-{be}", same, method, worldScale2_scale1=r, worldScale1_scale2=r2)
        finally:
            w.close()
    guarded("world-scale", world)

    # 冷启动预热后的首播
    def warm():
        w = Game(browser, base, be)
        try:
            w.open("post=vfx&autofire=1")
            w.page.wait_for_timeout(2500)
            log = w.ev("() => __g.frameLog.slice()")
            mx = max(log) if log else None
            ok = mx is not None and mx <= MAX_FRAME_AFTER_WARMUP_MS and len(log) > 60
            return check(f"warmup-maxframe-{be}", ok, method, maxFrameMs=mx, frames=len(log), first10=log[:10],
                         warmupMs=round(w.ev("() => __g.warmupMs"), 1), limitMs=MAX_FRAME_AFTER_WARMUP_MS)
        finally:
            w.close()
    guarded("warmup-maxframe", warm)


def main() -> int:
    ap = argparse.ArgumentParser(description="engine integration checks (Playwright, headless)")
    ap.add_argument("--backend", choices=["both", "webgpu", "webgl"], default="both")
    ap.add_argument("--channel", default="chrome")
    ap.add_argument("--only", help="只跑这些检查（逗号分隔，不带后端后缀），调试用")
    args = ap.parse_args()
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, ValueError):
        pass
    only = set(args.only.split(",")) if args.only else None
    results: list[dict] = []
    out: dict = {"results": results}
    try:
        with browser_session(args.channel) as (browser, base, info):
            out["server"] = info
            for be in {"both": ["webgpu", "webgl"], "webgpu": ["webgpu"], "webgl": ["webgl"]}[args.backend]:
                run_backend(browser, base, be, only, results)
    except EnvError as e:
        print(json.dumps({"env_error": str(e)}, ensure_ascii=False, indent=1))
        return 2
    statuses = [r["status"] for r in results]
    out["summary"] = {s: statuses.count(s) for s in ("pass", "fail", "skip")}
    print(json.dumps(out, ensure_ascii=False, indent=1))
    return 1 if "fail" in statuses or not results else 0


if __name__ == "__main__":
    sys.exit(main())
