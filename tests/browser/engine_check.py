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
  ENG-2b                      scene-dim-framekey（宿主帧号优先于时间线去重）· main-canvas 的 nested（钩子回调里先画同相机离屏副视图不拷深度）·
                              trail-carry（按距离发射累积小数路程、补发粒子出生那一帧按倒推年龄补跑行为）· instanced-mesh（addInstanced 一次绘制）·
                              instanced-warmup（预热时实例化网格临时 count = 1）· main-canvas 的 inner（画布那次 render 里真嵌套离屏渲染）·
                              floor-bounce（onFloor 反弹、扑尘速度跟发射器缩放）· k01-streak（拉伸面片 streak 换算、旧名报错）·
                              ambient-light（Director.ambientLight：灯增删改与 reset 立刻失效）· scene-dim-bind（自己 new 的 DimRamp 不能签发）
  ENG-3                       strip-trail（K01 trailSystem 的 quarks 尾迹带：WebGPUTrailBatch 两后端都用、带长 = 段数、沿带长的宽度 / 透明度、
                              重放摘要与画面哈希一致、一次 draw call、overdraw 第 N 高读数、层清单认领、没点时批不画）·
                              strip-ribbon（ribbon.js 刀光带三连：每刀挥砍收住时的采样数 / 列数、细分后相邻段夹角 <= 8°（low 档 <= 18°）、
                              环形缓冲绕回、重放摘要与画面哈希一致、draw call / 渲染单元 / overdraw / 高亮屏占比、层清单 STRIP_UNLISTED、播完清空）·
                              strip-release（Director 释放后刀光带计数回零、几何体与材质都 dispose、尾迹批几何体 dispose）·
                              strip-backends（两个后端的几何摘要、列数、draw call 逐值相同，overdraw 层数差 <= 1、亮像素数差 <= 10%）·
                              strip-console（条带检查跑在原页面、原顺序里：前面一串检查之后第一次建 OverdrawMeter，console 仍 0 条 error / warning）
  ENG-3-FIX                   strip-hitstop（顿帧期间刀光带与尾迹带冻结：采样数、写入次数、带长、记录点、摘要都不变；恢复后下一步接着采、不补插）·
                              strip-warmup（预热那几帧尾迹批有点、真画了，管线编译到；预热完批又不画）·
                              strip-trail-tier（尾迹带降档：颗数按档位乘子、带长不变、点数 = 颗数 × 段数、画面亮像素随颗数降；中途切档不断带）·
                              strip-uv（刀光带贴图 + UV 滚动：同一几何体有贴图 / 没贴图、滚 / 不滚画面不同，滚整一圈与不滚相同）·
                              readback-depth-blit（行序探测读回跨 await 时渲染器目标已还原：读回期间游戏主循环照常渲染，gl.getError 为 0）

用法：python tests/browser/engine_check.py [--backend both|webgpu|webgl] [--channel chrome] [--only 名字,名字]
退出码：0 全部通过；1 有失败项；2 环境问题（没装 playwright、浏览器或服务器起不来）。
"""
from __future__ import annotations

import argparse
import io
import json
import sys

from _harness import ConsoleLog, EnvError, browser_session, check, failed, fresh_profile

MAX_FRAME_AFTER_WARMUP_MS = 50.0  # 60 Hz 下掉一帧是 33 ms、可以接受；超过 50 ms（连掉两帧以上）玩家看得出卡顿
LEAK_BYTES_TOL = 0.01  # 贴图字节允许 1% 浮动（同尺寸重建应完全一致；留 1% 给驱动侧对齐）
HIT_T = 0.7 + 10.21 / 18  # game.html 默认弹道：(-5,1.5,0) → (5,1,-2)
# ENG-3 刀光带：每刀挥砍收住那一步（起手最后一步到收尾第一步共 12 个采样：起手 0.12 s、挥砍 0.18 s、60 Hz）与几何验证时刻
BLADE_END_STEPS = [18, 18 + 24, 18 + 48]  # game.html BLADE_GAP = 0.4 s = 24 步
BLADE_T_STEPS = 63  # 1.05 s：第一刀已淡没，第二刀在淡出、第三刀挥到一大半，wrap 带子在
TRAIL_T_STEPS = 30
HS_STEP, HS_N = 12, 6  # ENG-3-FIX 顿帧：第一刀挥到一半（起手 7.2 步、第 7 步起采样）时顿 6 步；尾迹这时还没满 15 段
TURN_LIMIT_DEG = {"high": 8.0, "low": 18.0}  # 细分后相邻段夹角上限（tests/engine/eng3.test.mjs 同值）
STRIP_READINGS: dict[str, dict] = {}  # 各后端的条带读数，strip-backends 对照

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

JS_FOLLOW_EDGE = """async () => { const G = __g, d = G.director(), V = G.THREE.Vector3; G.setPaused(true); d.reset(1);
  const wp = (o) => o.getWorldPosition(new V()), arr = (v) => [v.x, v.y, v.z];
  const holder = new G.THREE.Group(); holder.position.set(3, 0, 0); G.scene.add(holder);
  const obj = new G.THREE.Object3D(); obj.position.set(-3, 1, 0); holder.add(obj); G.scene.updateMatrixWorld(true);
  d.spawn('impact', { follow: obj, power: 1, scorch: null, embers: null }); d.advance(2);
  const inst = __find('impact'); const a = wp(inst.blast);
  obj.removeFromParent(); d.advance(2); const b = wp(inst.blast);
  d.reset(1);
  const hand = new G.THREE.Object3D(); hand.position.set(-2, 1.5, 1); G.scene.add(hand); hand.updateMatrixWorld(true);
  let followOnly = null, err = null;
  try { d.spawn('fireball', { follow: hand, to: new V(2, 0.5, 0), chargeTime: 0.3 }); d.advance(2); const f = __find('fireball'); followOnly = arr(f.from); }
  catch (e) { err = String(e && e.message || e); }
  d.reset(1); let noFrom = null;
  try { d.spawn('fireball', { to: new V(2, 0.5, 0) }); noFrom = 'no error'; } catch (e) { noFrom = String(e && e.message || e); }
  d.reset(1); holder.removeFromParent(); hand.removeFromParent();
  return { detachStart: arr(a), detachDelta: [b.x - a.x, b.y - a.y, b.z - a.z], followOnlyFrom: followOnly, followOnlyError: err, noFromError: noFrom }; }"""

JS_DISTORT_AB = """async () => { const G = __g, d = G.director(); G.setPaused(true); d.reset(1);
  const h = d.spawn('test.distort', {}); d.advance(3); d.beforeRender(); await G.nextFrames(3);
  const inst = __find('test.distort'); const r = { visible: inst.mesh.visible, want: inst.mesh.userData.vfxWant, gain: G.distortionGain(), pipe: !!(G.pipe() && G.pipe().distortion) };
  d.reset(1); return r; }"""

JS_CHILDREN = """async () => { const G = __g, d = G.director(), V = G.THREE.Vector3; G.setPaused(true); d.reset(1);
  const out = {};
  const nd = new d.constructor(G.renderer, new G.THREE.Scene(), G.camera, { tier: 'high' });
  nd.register({ id: 'bad', children: { boom: 'nope' }, factory: (dd, def) => null });
  try { await nd.warmup(async () => {}); out.warmup = 'no error'; } catch (e) { out.warmup = String(e.message); }
  nd.dispose();
  const before = d.kernel.activeCount;
  try { d.spawn('impact', { position: new V(0, 0.2, 0), scorch: 'nope' }); out.override = 'no error'; } catch (e) { out.override = String(e.message); }
  out.leak = d.kernel.activeCount - before;
  const count = (id) => [...d.kernel.active()].filter((s) => s.id === id).length;
  d.spawn('impact', { position: new V(0, 0.2, 0), power: 1 }); d.advance(2); out.defaultScorch = count('scorch'); out.defaultEmbers = count('embers');
  d.reset(1); d.spawn('impact', { position: new V(0, 0.2, 0), power: 1, scorch: null, children: { embers: null } }); d.advance(2); out.nullScorch = count('scorch'); out.nullEmbers = count('embers');
  d.reset(1); G.fire({ impact: null }); d.advance(150); out.noImpact = count('impact'); out.hits = G.hits.length;
  d.reset(1); return out; }"""

JS_LAYERS = """() => { const d = __g.director(); const out = {};
  for (const id of ['fireball', 'impact', 'scorch', 'embers']) {
    const m = d.layerManifest(id);
    out[id] = m && { n: m.layers.length, roles: [...new Set(m.layers.map((l) => l.role))].sort(), lint: m.lint.map((x) => x.code), frozen: Object.isFrozen(m.layers) };
  }
  out.unknown = d.layerManifest('nope');
  return out; }"""

JS_DIM_CURVE = """async () => { const G = __g, d = G.director();
  const nd = new d.constructor(G.renderer, new G.THREE.Scene(), G.camera, { tier: 'high' });
  let wall = 0; nd.o.clock = () => wall; nd.reset(1); nd.beforeRender();
  const out = { granted: nd.requestDim(0.6, { attack: 0.1, hold: 0.6, release: 0.1 }) };
  const step = () => { wall += 1000 / 60; nd.tick(1 / 60); nd.beforeRender(); return nd.dimValue(); };
  const vals = [nd.dimValue()]; for (let i = 0; i < 96; i++) vals.push(step());
  let maxStep100 = 0; for (let i = 6; i < vals.length; i++) maxStep100 = Math.max(maxStep100, Math.abs(vals[i] - vals[i - 6]));
  out.at02 = vals[12]; out.peak = Math.max(...vals); out.end = vals[96]; out.maxStep100 = maxStep100;
  nd.requestDim(0.35, { hold: 10 }); for (let i = 0; i < 40; i++) step(); out.beforeReset = nd.dimValue();
  nd.reset(1); out.afterReset = nd.dimValue(); step(); out.afterResetFrame = nd.dimValue(); nd.dispose(); return out; }"""

JS_DIM_SHOT = """async (dim) => { const G = __g, d = G.director(); G.setPaused(true); d.reset(1); G.fire({});
  if (dim) d.requestDim(0.35, { hold: 10 }); d.advance(54); await G.nextFrames(45); return d.dimValue(); }"""

JS_E12 = """() => { const G = __g, d = G.director(), V = G.THREE.Vector3; G.setPaused(true); d.reset(1); const out = {};
  // 1 抢灯：两盏都被常亮灯占着，第三个请求抢最老的；原主再 release 不能关掉新主的灯
  const h1 = d.light({ position: new V(0, 1, 0), intensity: 10, rise: 0.001, decay: Infinity }); d.advance(2);
  const h2 = d.light({ position: new V(1, 1, 0), intensity: 10, rise: 0.001, decay: Infinity }); d.advance(2);
  const h3 = d.light({ position: new V(2, 1, 0), intensity: 10, rise: 0.001, decay: Infinity }); d.advance(2);
  d.releaseLight(h1); d.advance(2);
  out.lightsBusyAfterStaleRelease = d.stats().lightsBusy;
  out.newOwnerLit = d.root.children.filter((o) => o.isPointLight && o.intensity > 1).length;
  d.releaseLight(h3); d.releaseLight(h2); d.advance(1); out.lightsBusyEnd = d.stats().lightsBusy;
  d.reset(1);
  // 2 调速器吃墙钟：游戏 2 倍速（每帧 dt 1/30）但真实帧耗时 16.7 ms，不应降档
  const nd = new d.constructor(G.renderer, new G.THREE.Scene(), G.camera, { tier: 'auto' });
  let wall = 0; nd.o.clock = () => wall;
  for (let i = 0; i < 600; i++) { wall += 1000 / 60; nd.tick(1 / 30); }
  out.tier2x = nd.tier;
  nd.dispose();
  // 3 maxDt 可配：10 fps 的游戏传 maxDt 0.1，每帧走满 6 步
  const n3 = new d.constructor(G.renderer, new G.THREE.Scene(), G.camera, { tier: 'high', maxDt: 0.1 });
  out.stepsAt10fps = n3.tick(0.1); n3.dispose();
  return out; }"""

JS_DIM_WALL = """async () => { const G = __g, d = G.director(); const out = {};
  // 游戏 2 倍速（每帧 dt 1/30）、真实帧 16.7 ms：压暗按墙钟限速，实际 100 ms 内变化 <= 0.0875
  const nd = new d.constructor(G.renderer, new G.THREE.Scene(), G.camera, { tier: 'high' });
  let wall = 0; nd.o.clock = () => wall; nd.reset(1); nd.beforeRender();
  out.granted = nd.requestDim(0.35, { attack: 0.4, hold: 0.3, release: 0.4 });
  const vals = []; for (let i = 0; i < 90; i++) { wall += 1000 / 60; nd.tick(1 / 30); nd.beforeRender(); vals.push(nd.dimValue()); }
  let m = 0; for (let i = 6; i < vals.length; i++) m = Math.max(m, Math.abs(vals[i] - vals[i - 6]));
  out.maxStep100 = m; out.peak = Math.max(...vals); out.min = Math.min(...vals); out.end = vals[vals.length - 1];
  nd.dispose();
  // 负值不能提亮、没有绕过限速的写口：模块不导出可写的共享 sceneDim；管线没有写暗度的方法，sceneDim 只读；没绑 Director 的管线不压暗
  const post = await import('/code/threejs/post.js'); out.moduleExportsSceneDim = 'sceneDim' in post;
  const pp = post.buildPipeline(G.renderer, G.scene, G.camera, { vfxMask: true });
  out.pipeType = typeof pp.sceneDim;
  try { pp.sceneDim = -1; } catch (e) { out.assignThrew = true; }
  out.afterAssign = pp.sceneDim;
  out.writeApis = ['setSceneDim', 'useDimClock', 'adoptSceneDim', 'sceneDimTarget'].filter((k) => k in pp);
  pp.render(); out.unboundDim = pp.sceneDim;
  pp.dispose();
  out.negGranted = d.requestDim(-0.5);
  return out; }"""

JS_DISTORT_SHOT = """async (o) => { const G = __g, d = G.director(); G.setPaused(true); G.setBackdrop(true);
  d.setSafety({ reducedMotion: o.reduced }); d.reset(1);
  if (o.amp > 0) d.spawn('test.distort', { amp: o.amp, stack: o.stack, size: o.size });
  d.advance(2); await G.nextFrames(4); return { gain: G.distortionGain() }; }"""

JS_DISTORT_END = """() => { const G = __g, d = G.director(); G.setBackdrop(false); d.setSafety({ reducedMotion: false }); d.reset(1); return true; }"""

JS_LOCAL_FLOOR = """() => { const G = __g, d = G.director(), V = G.THREE.Vector3; G.setPaused(true);
  const run = () => { d.reset(1); d.spawn('test.floor', { position: new V(5, 1.5, 0), floorY: 0 }); const inst = __find('test.floor'); let landStep = -1;
    for (let i = 1; i <= 60; i++) { d.advance(1); if (landStep < 0 && inst.dust.ps.particleNum > 0) landStep = i; }
    const ps = inst.dust.ps, pts = []; for (let i = 0; i < ps.particleNum; i++) pts.push(ps.particles[i].position.toArray().map((v) => +v.toFixed(3)));
    return { landStep, dust: ps.particleNum, pts, fallLive: inst.fall.ps.particleNum }; };
  const a = run(), b = run(); d.reset(1); return { a, b }; }"""

JS_STOP_EMIT = """() => { const G = __g, d = G.director(); G.setPaused(true); d.reset(1); const h = d.spawn('test.emit', {}); const inst = __find('test.emit');
  d.advance(6); const atStop = inst.counts(); h.stop(); d.advance(90); const after = inst.counts(); d.reset(1); return { atStop, after }; }"""

JS_DISPOSE_DIST = """async () => { const G = __g, d = G.director(); d.preload('test.distort', 1);
  let total = 0, geo = 0, mat = 0;
  for (const i of d._all.filter((x) => x.def.id === 'test.distort')) for (const m of i.distortions) {
    total++; m.geometry.addEventListener('dispose', () => geo++); m.material.addEventListener('dispose', () => mat++); }
  G.dispose(); await G.init(1); return { total, geo, mat }; }"""

JS_DIM_PATHS = """async () => { const G = __g, d = G.director(); const out = {}; const post = await import('/code/threejs/post.js');
  let wall = 0; const clock = () => wall;
  const maxStep = (vals) => { let m = 0; for (let i = 6; i < vals.length; i++) m = Math.max(m, Math.abs(vals[i] - vals[i - 6])); return m; };
  // ① reset 不能单帧回亮：先压到 0.35，再 reset，看实际 100 ms 内的变化
  const nd = new d.constructor(G.renderer, new G.THREE.Scene(), G.camera, { tier: 'high', clock });
  const pp = post.buildPipeline(G.renderer, G.scene, G.camera, { vfxMask: true }); nd.usePipeline(pp);
  const frame = () => { wall += 1000 / 60; nd.tick(1 / 60); nd.beforeRender(); pp.render(); };
  nd.reset(1); frame(); nd.requestDim(0.35, { hold: 10 }); for (let i = 0; i < 40; i++) frame();
  out.before = nd.dimValue(); out.pipeBefore = pp.sceneDim;
  nd.reset(1); const vr = [nd.dimValue()], vp = [pp.sceneDim];
  for (let i = 0; i < 40; i++) { frame(); vr.push(nd.dimValue()); vp.push(pp.sceneDim); }
  out.resetFirst = vr[1]; out.resetMaxStep100 = maxStep(vr); out.pipeResetMaxStep100 = maxStep(vp); out.resetEnd = vr[40];
  // ② 换管线：新管线接着显示当前压暗量，不从 0 起跳
  nd.requestDim(0.35, { hold: 10 }); for (let i = 0; i < 40; i++) frame();
  const pp2 = post.buildPipeline(G.renderer, G.scene, G.camera, { vfxMask: true }); nd.usePipeline(pp2);
  wall += 1000 / 60; nd.tick(1 / 60); nd.beforeRender(); pp2.render(); out.switchNew = pp2.sceneDim;
  // ③ dispose 之后管线读值时按时钟推进、按限速回到 0（不卡在暗、不一帧跳亮）
  nd.dispose(); const vd = [pp2.sceneDim];
  for (let i = 0; i < 40; i++) { wall += 1000 / 60; pp2.render(); vd.push(pp2.sceneDim); }
  out.disposeMaxStep100 = maxStep(vd); out.disposeEnd = vd[40];
  pp.dispose(); pp2.dispose();
  // ④ 管线没有写暗度的入口；没绑 Director 的管线渲染时压暗量是 0
  const p3 = post.buildPipeline(G.renderer, G.scene, G.camera, { vfxMask: true });
  out.writeApis = ['setSceneDim', 'useDimClock', 'adoptSceneDim'].filter((k) => k in p3); p3.render(); out.unbound = p3.sceneDim; p3.dispose();
  return out; }"""

# 实时模式（不传 clock，真墙钟）的断言口径（第五轮；ENG-2b 第 2 条收紧）：每个阶段按墙钟采满 >= PHASE_MIN_MS（不管调用处写多少）；
# 逐个相邻呈现帧检查 |Δ压暗| <= 0.0875 × min(Δt, DIM_FRAME_DT_MAX_S) / 0.1 s。
# Δt 用 Director 自己这一帧读到的墙钟（nd._dimSrcLast，并核对它落在 beforeRender 前后两次 performance.now() 之间，确认是真墙钟）；
# Δt = 0 的相邻帧（同一墙钟读数）不算样本（pairs 只数 Δt > 0 的），但这两帧之间压暗变了照样算违规；
# 有效相邻帧少于 10 个判失败（不许零样本通过）。bad = 违规帧数，worst = 最大超出量，minPhaseMs = 最短的那个阶段实际采了多久。
PHASE_MIN_MS = 600
JS_DIM_RT_HELPERS = """
  const raf = () => new Promise((r) => requestAnimationFrame(r));
  const DT_MAX = 100, PER100 = 0.0875, PHASE_MIN_MS = """ + str(PHASE_MIN_MS) + """, PH = [];
  const audit = (rec) => { let pairs = 0, bad = 0, worst = 0, clockOk = true;
    for (let i = 0; i < rec.length; i++) { const r = rec[i]; if (!(r.t >= r.b - 1e-6 && r.t <= r.a + 1e-6) && !(i > 0 && r.t === rec[i - 1].t)) clockOk = false; }
    for (let i = 1; i < rec.length; i++) { const dt = rec[i].t - rec[i - 1].t; if (!(dt >= 0)) { clockOk = false; continue; }
      if (dt > 0) pairs++;
      const lim = PER100 * Math.min(dt, DT_MAX) / 100 + 1e-9, d = Math.abs(rec[i].v - rec[i - 1].v);
      if (d > lim) { bad++; worst = Math.max(worst, d - lim); } }
    return { pairs, bad, worst, clockOk, minPhaseMs: PH.length ? Math.round(Math.min(...PH)) : 0, phases: PH.length }; };
  const phase = async (ms, frame) => { const need = Math.max(ms, PHASE_MIN_MS), t0 = performance.now(); let n = 0;
    while (performance.now() - t0 < need || n < 10) { await frame(); n++; } PH.push(performance.now() - t0); return n; };
"""

JS_DIM_SWITCHBACK = """async () => { const G = __g, d = G.director(); const post = await import('/code/threejs/post.js');""" + JS_DIM_RT_HELPERS + """
  const nd = new d.constructor(G.renderer, new G.THREE.Scene(), G.camera, { tier: 'high' });
  const pA = post.buildPipeline(G.renderer, G.scene, G.camera, { vfxMask: true }), pB = post.buildPipeline(G.renderer, G.scene, G.camera, { vfxMask: true });
  // 两条管线每帧都渲（另一条当画中画），只记主视图那条显示的压暗量
  let cur = pA, last = performance.now(); const rec = [], marks = {};
  const frame = async () => { await raf(); const now = performance.now(); nd.tick((now - last) / 1000); last = now;
    const b = performance.now(); nd.beforeRender(); const a = performance.now(); (cur === pA ? pB : pA).render(); cur.render();
    rec.push({ b, a, t: nd._dimSrcLast, v: cur.sceneDim }); };
  nd.reset(1); nd.usePipeline(pA); await phase(200, frame);                                          // A 先渲过（压暗 0）
  cur = pB; nd.usePipeline(pB); nd.requestDim(0.35, { hold: 10 }); await phase(700, frame); marks.onB = cur.sceneDim;
  cur = pA; nd.usePipeline(pA); await frame(); marks.backToA = cur.sceneDim;                         // 切回渲过的 A：要接着 0.35
  await phase(100, frame); nd.reset(1); await phase(150, frame);
  cur = pB; nd.usePipeline(pB); await frame(); marks.backToB = cur.sceneDim; marks.dirAtB = nd.dimValue();
  await phase(700, frame); marks.end = cur.sceneDim;
  nd.dispose(); pA.dispose(); pB.dispose();
  return Object.assign({ marks, frames: rec.length, spanMs: Math.round(rec[rec.length - 1].t - rec[0].t) }, audit(rec)); }"""

JS_DIM_RESETDIM = """async () => { const G = __g, d = G.director(); const post = await import('/code/threejs/post.js');""" + JS_DIM_RT_HELPERS + """
  const out = {}; const nd = new d.constructor(G.renderer, new G.THREE.Scene(), G.camera, { tier: 'high' });
  const pp = post.buildPipeline(G.renderer, G.scene, G.camera, { vfxMask: true }); nd.usePipeline(pp);
  let last = performance.now(); const rec = [];
  const frame = async () => { await raf(); const now = performance.now(); nd.tick((now - last) / 1000); last = now;
    const b = performance.now(); nd.beforeRender(); const a = performance.now(); pp.render(); rec.push({ b, a, t: nd._dimSrcLast, v: pp.sceneDim }); };
  nd.reset(1); nd.requestDim(0.35, { hold: 10 }); await phase(700, frame);
  out.before = nd.dimValue();
  try { nd.resetDim({ immediate: true }); out.threw = false; } catch (e) { out.threw = String(e && e.message || e).slice(0, 80); }
  out.afterCall = nd.dimValue(); await phase(300, frame); out.after = nd.dimValue();
  nd.resetDim(); await phase(700, frame); out.afterSoftReset = nd.dimValue();                      // 缺省 resetDim：按限速回落到 0
  Object.assign(out, audit(rec), { frames: rec.length });
  // 步进 / 取证模式：立即归零可用（开发者工具，不算玩家可见输出）
  nd.requestDim(0.35, { hold: 10 }); nd.advance(60); out.stepBefore = nd.dimValue(); nd.resetDim({ immediate: true }); out.stepAfter = nd.dimValue();
  nd.beforeRender(); pp.render(); out.stepPipe = pp.sceneDim;
  nd.dispose(); pp.dispose(); return out; }"""

# 第五轮 4：Director 释放后，同一呈现帧里各条管线读到同一个压暗量（每帧只推进一次），并按限速回到 0
JS_DIM_DISPOSED = """async () => { const G = __g, d = G.director(); const post = await import('/code/threejs/post.js');""" + JS_DIM_RT_HELPERS + """
  const nd = new d.constructor(G.renderer, new G.THREE.Scene(), G.camera, { tier: 'high' });
  const pA = post.buildPipeline(G.renderer, G.scene, G.camera, { vfxMask: true }), pB = post.buildPipeline(G.renderer, G.scene, G.camera, { vfxMask: true });
  nd.usePipeline(pB); nd.usePipeline(pA); let last = performance.now();
  const live = async () => { await raf(); const now = performance.now(); nd.tick((now - last) / 1000); last = now; nd.beforeRender(); pA.render(); pB.render(); };
  nd.reset(1); nd.requestDim(0.35, { hold: 10 }); await phase(700, live); const before = pA.sceneDim;
  nd.dispose(); const rec = []; let mismatch = 0, frames = 0;
  const gone = async () => { await raf(); const b = performance.now(); pA.render(); pB.render(); pA.render(); const a = performance.now();
    if (pA.sceneDim !== pB.sceneDim) mismatch++; frames++; rec.push({ b, a, t: nd._dimSrcLast, v: pA.sceneDim }); };
  await phase(800, gone); const end = pA.sceneDim; pA.dispose(); pB.dispose();
  return Object.assign({ before, end, mismatch, frames }, audit(rec)); }"""

# 第五轮 1：管线只接受 Director 自己的读值函数（模块私有登记），任意回调 / null 抛错，不会被绑上
JS_DIM_BIND = """async () => { const G = __g; const post = await import('/code/threejs/post.js'); const out = {};
  const pp = post.buildPipeline(G.renderer, G.scene, G.camera, { vfxMask: true });
  try { pp._bindDim(() => 0.35); out.fnThrew = false; } catch (e) { out.fnThrew = true; }
  try { pp._bindDim(null); out.nullThrew = false; } catch (e) { out.nullThrew = true; }
  // ENG-2b 第 1 条：自己 new 的 DimRamp 不能签发读值函数（snap 到 0.35 也到不了管线）；签发钥匙已被 director.js 领走
  const core = await import('/code/threejs/director-core.js'); const mine = new core.DimRamp(); mine.snap(0.35);
  try { pp._bindDim(mine.issueReader(() => 0)); out.selfIssued = true; } catch (e) { out.selfIssued = false; }
  try { core.claimDimIssuer(); out.claimed = true; } catch (e) { out.claimed = false; }
  pp.render(); out.dimAfter = pp.sceneDim; pp.dispose(); return out; }"""

# 第五轮 2：传了 opts.clock、步进模式下压暗按固定步推进，和渲染次数、外部时钟怎么走无关
JS_DIM_CLOCK_STEP = """() => { const G = __g, d = G.director(); let wall = 0;
  const nd = new d.constructor(G.renderer, new G.THREE.Scene(), G.camera, { tier: 'high', clock: () => wall });
  const run = (renders) => { nd.setStepMode(true); nd.reset(1); nd.resetDim({ immediate: true }); nd.beforeRender();
    nd.requestDim(0.35, { attack: 0.4, hold: 0.2, release: 0.4 }); const vals = [];
    for (let i = 0; i < 40; i++) { for (let k = 0; k < 3; k++) { nd.advance(1); for (let r = 0; r < renders; r++) { wall += 37 * (r + 1); nd.beforeRender(); } }
      vals.push(+nd.dimValue().toFixed(9)); }
    return vals; };
  const a = run(0), b = run(3); nd.dispose(); return { a, b }; }"""

# ENG-2b 第 3 条：宿主帧号优先 —— 同一个 rAF 里换帧号就推进，跨 rAF 帧号不变就不推进；null 回到时间线
JS_DIM_FRAMEKEY = """async () => { const G = __g, d = G.director(); const post = await import('/code/threejs/post.js'); const out = {};
  const raf = () => new Promise((r) => requestAnimationFrame(r)); const busy = (ms) => { const t = performance.now(); while (performance.now() - t < ms) {} };
  const nd = new d.constructor(G.renderer, new G.THREE.Scene(), G.camera, { tier: 'high' });
  const pp = post.buildPipeline(G.renderer, G.scene, G.camera, { vfxMask: true }); nd.usePipeline(pp);
  // 模拟时间先走到包络顶（目标 0.35）：之后压暗只差在呈现帧推进（每帧限速），看得出哪一次推进了、哪一次没有
  nd.reset(1); nd.requestDim(0.35, { attack: 0.1, hold: 10 }); for (let i = 0; i < 30; i++) nd.tick(1 / 60);
  await raf(); nd.beforeRender({ frameKey: 1 }); busy(30); nd.beforeRender(); out.v1 = nd.dimValue();
  busy(30); nd.beforeRender(); out.v1b = nd.dimValue();                                   // 同一帧号、同一 rAF：不推进
  busy(30); nd.beforeRender({ frameKey: 2 }); out.v2 = nd.dimValue();                     // 同一 rAF 换帧号：推进
  await raf(); await raf(); busy(30); nd.beforeRender({ frameKey: 2 }); out.v3 = nd.dimValue(); // 跨 rAF、帧号不变：不推进
  nd.setFrameKey(null); await raf(); busy(30); nd.beforeRender(); out.v4 = nd.dimValue();  // 回到时间线：新 rAF 推进
  // 释放后：宿主照样传帧号，同一帧号里两条管线读到同一个值，换号才推进
  const pB = post.buildPipeline(G.renderer, G.scene, G.camera, { vfxMask: true }); nd.usePipeline(pB); nd.usePipeline(pp);
  nd.dispose(); nd.setFrameKey(10); await raf(); pp.render(); busy(30); pB.render(); out.goneA = pp.sceneDim; out.goneB = pB.sceneDim;
  nd.setFrameKey(11); busy(30); pp.render(); out.goneNext = pp.sceneDim;
  pp.dispose(); pB.dispose(); return out; }"""

# ENG-2b 第 5 条（ENG-2b-FIX 改出生那一帧的口径）：按距离发射 —— 慢速（0.47 m/s、间距 0.1）累积口径 2 s 发 9 颗、首颗离起点和相邻都正好 0.1 m；旧口径每步至少 1 颗；
# low 档（发射乘子 0.3，间距 1/3 m）累积口径 2 颗；补发的粒子出生那一帧按倒推的实际年龄补跑行为（颜色、尺寸曲线、shade 寿命），
# 没有颜色曲线的系统出生就看得见
JS_TRAIL = """() => { const G = __g, d = G.director(); G.setPaused(true); const out = {};
  // 期望颗数按 Director 实际记下的起止位置算（第一步只记位置）：floor(路程 / 间距)；首颗离起点正好一个间距、相邻正好一个间距
  // 起点 = spawn 那一刻发射器的世界位置（Director 从这里开始量路程）；0.47 m/s × 2 s = 0.94 m，避开正好整间距的边界
  const run = (tier) => { d.setTier(tier); d.reset(1); d.spawn('test.trail', { speed: 0.47 }); const inst = __find('test.trail');
    const sp = 0.1 / (tier === 'low' ? 0.3 : 1);
    inst.group.updateMatrixWorld(true); const w0 = new G.THREE.Vector3(); inst.carry.ps.emitter.getWorldPosition(w0); const x0 = w0.x;
    d.advance(120); const x1 = inst.carry.lastPos.x;
    const xs = []; const ps = inst.carry.ps; for (let i = 0; i < ps.particleNum; i++) xs.push(ps.particles[i].position.x);
    xs.sort((a, b) => a - b); let gapErr = xs.length ? Math.abs(xs[0] - x0 - sp) : 1; for (let i = 1; i < xs.length; i++) gapErr = Math.max(gapErr, Math.abs(xs[i] - xs[i - 1] - sp));
    return { carry: ps.particleNum, want: Math.floor((x1 - x0) / sp + 1e-9), travel: +(x1 - x0).toFixed(5), perStep: inst.step.ps.particleNum, gapErr: +gapErr.toExponential(2) }; };
  out.high = run('high'); out.low = run('low'); d.setTier('high');
  // 出生那一帧（ENG-2b-FIX）：找一步刚补发的那颗。年龄按出生位置倒推：f = (x − 上一步位置) / 这一步位移，age = (1 − f) × dt；
  // 颜色、尺寸曲线、shade 的寿命都按这个年龄（t = age / life）；没有颜色曲线的系统出生就是 startColor（看得见）
  d.reset(1); d.spawn('test.trail', { speed: 0.47 }); const inst = __find('test.trail'); const ps = inst.carry.ps; let n0 = ps.particleNum, k = 0, xa = null;
  while (ps.particleNum === n0 && k < 60) { xa = inst.carry.lastPos ? inst.carry.lastPos.x : null; d.advance(1); k++; }
  const xb = inst.carry.lastPos.x, dt = 1 / 60, life = 9;
  const born = ps.particles[n0], f = (born.position.x - xa) / (xb - xa), ageWant = (1 - f) * dt, t = ageWant / life;
  out.born = { age: born.age, ageWant, size: born.size.x, sizeWant: 0.05 * (0.5 + 0.5 * t), alpha: born.color.w, alphaWant: 0.5 + 0.5 * t };
  const pl = inst.plain.ps.particles[inst.plain.ps.particleNum - 1]; out.plain = [pl.color.x, pl.color.y, pl.color.z, pl.color.w];
  const sh = inst.shaded.ps.particles[inst.shaded.ps.particleNum - 1];
  const fs = (sh.position.x - xa) / (xb - xa); out.shaded = { frac: sh.uvTile - Math.floor(sh.uvTile), fracWant: (1 - fs) * dt / life, age: sh.age };
  // 下一步接得上（quarks 的次序：先跑行为、再 age += dt，所以颜色曲线按这一步开头的年龄、shade 按 age + delta = 新年龄）
  d.advance(1); out.next = { age: born.age, alpha: born.color.w, alphaWant: 0.5 + 0.5 * (born.age - dt) / life,
    shadeFrac: sh.uvTile - Math.floor(sh.uvTile), shadeWant: sh.age / life };
  d.reset(1); return out; }"""

# ENG-2b 第 6 条：addInstanced —— 12 份一次绘制（draw call +1、三角形 +24），count = 0 时不画、不算；释放时实例缓冲一起释放
JS_INSTANCED = """async () => { const G = __g, d = G.director(), r = G.renderer; G.setPaused(true); const out = {};
  const info = async () => { await G.nextFrames(2); return { dc: r.info.render.drawCalls, tri: r.info.render.triangles }; };
  d.reset(1); const base = await info();
  d.spawn('test.instanced', {}); d.advance(1); const on = await info(); const inst = __find('test.instanced');
  out.dDraw = on.dc - base.dc; out.dTri = on.tri - base.tri; out.fpLive = d.footprintLive().drawCalls; out.isInstanced = !!inst.orbs.isInstancedMesh;
  out.units = d.renderUnits().filter((u) => u.defs.includes('test.instanced')).length;
  inst.orbs.count = 0; d.advance(1); const off = await info(); out.offDraw = off.dc - base.dc; out.offFp = d.footprintLive().drawCalls;
  out.offUnits = d.renderUnits().filter((u) => u.defs.includes('test.instanced')).length;
  let disposed = 0; inst.orbs.addEventListener('dispose', () => disposed++); d.reset(1);
  G.dispose(); await G.init(1); out.disposed = disposed; return out; }"""

# ENG-2b 第 7 条：反弹 —— 一直不低于地面、第一次落地后弹起来的高度约 0.5² × 2 m、事件只在第一次落地触发；扑尘速度 A 缩半、B 不缩
JS_BOUNCE = """() => { const G = __g, d = G.director(); G.setPaused(true); const out = {};
  d.reset(1); d.spawn('test.bounce', { position: new G.THREE.Vector3(0, 0, 0), floorY: 0 }); const inst = __find('test.bounce');
  let minY = 9, landed = -1, peakAfter = 0, steps = 0;
  for (let i = 0; i < 240; i++) { d.advance(1); steps++; const ps = inst.ball.ps;
    for (let k = 0; k < ps.particleNum; k++) { const y = ps.particles[k].position.y; minY = Math.min(minY, y); }
    if (landed < 0 && inst.dust.ps.particleNum > 0) landed = i;
    if (landed >= 0 && i > landed + 2 && i < landed + 60) peakAfter = Math.max(peakAfter, ps.particles[0].position.y); }
  out.minY = +minY.toFixed(6); out.landedStep = landed; out.peakAfter = +peakAfter.toFixed(3); out.puffs = inst.dust.ps.particleNum; out.balls = inst.ball.ps.particleNum;
  const speed = (ps) => ps.particleNum ? +ps.particles[0].velocity.length().toFixed(4) : null;
  out.puffA = speed(inst.puffA.ps); out.puffB = speed(inst.puffB.ps);
  const K = G.K01, VI = G.VFXInstance;
  const rejects = (sys, onFloor) => { const x = new VI(d, { id: 'x' });
    try { x.addSystem(K.rateSystem(Object.assign({ life: 1, material: K.additiveMaterial(null) }, sys)), { onFloor }); return false; } catch (e) { return true; } finally { x.group.removeFromParent(); } };
  out.rejects = [rejects({}, { bounce: 0.5, kill: true }), rejects({}, { bounce: 1.5 }), rejects({ worldSpace: false }, { bounce: 0.5 })];
  d.reset(1); return out; }"""

# ENG-3：尾迹带（K01 trailSystem → quarks RenderMode.Trail）
JS_STRIP_TRAIL = """async () => { const G = __g, d = G.director(); G.setPaused(true); const out = {};
  d.reset(1); d.spawn('test.qtrail', {}); d.advance(%d); await G.nextFrames(3);
  const inst = __find('test.qtrail'), ps = inst.trail.ps, b = d.batch.batches[d.batch.systemToBatchIndex.get(ps)];
  let pts = 0, maxLen = 0; for (let i = 0; i < ps.particleNum; i++) { const n = ps.particles[i].previous.length; pts += n; maxLen = Math.max(maxLen, n); }
  const recs = [...ps.particles[0].previous.values()];
  Object.assign(out, { batch: b.constructor.name, batchVisible: b.visible, particles: ps.particleNum, points: pts, maxLen, segments: ps.vfxTrail.segments, drawRange: b.geometry.drawRange.count,
    tailW: +recs[0].size.toFixed(6), headW: +recs[recs.length - 1].size.toFixed(6), tailA: +recs[0].color.w.toFixed(6), headA: +recs[recs.length - 1].color.w.toFixed(6),
    fp: d.footprint('test.qtrail'), fpLive: d.footprintLive().drawCalls, units: d.renderUnits().filter((u) => u.defs.includes('test.qtrail')).map((u) => u.name),
    strips: d.strips('test.qtrail'), parts: d.parts('test.qtrail').systems, lint: d.layerManifest('test.qtrail').lint.map((x) => x.code), digest: __digest(inst).h });
  out.od = await G.overdraw({ trail: ['test.qtrail'] }); return out; }""" % TRAIL_T_STEPS

JS_STRIP_TRAIL_REPLAY = """async () => { const G = __g, d = G.director(); G.setPaused(true);
  d.reset(1); d.spawn('test.qtrail', {}); d.advance(%d); await G.nextFrames(3); const inst = __find('test.qtrail');
  const dg = __digest(inst).h; const b = d.batch.batches[d.batch.systemToBatchIndex.get(inst.trail.ps)];
  d.advance(70); await G.nextFrames(2);
  const after = { particles: inst.trail.ps.particleNum, batchVisible: b.visible, drawRange: b.geometry.drawRange.count, active: !!__find('test.qtrail') };
  return { digest: dg, after }; }""" % TRAIL_T_STEPS

JS_STRIP_TRAIL_AT = """async () => { const d = __g.director(); __g.setPaused(true); d.reset(1); d.spawn('test.qtrail', {}); d.advance(%d); await __g.nextFrames(3); }""" % TRAIL_T_STEPS

# ENG-3：刀光带三连（ribbon.js BladeRibbon + swingSampler）
JS_STRIP_BLADE = """async () => { const G = __g, d = G.director(); G.setPaused(true); const out = { ends: [] };
  const names = ['hit1', 'hit2', 'hit3', 'wrap'], ENDS = %s, T = %d;
  d.reset(1); d.spawn('test.blade', {}); const inst = __find('test.blade'); let step = 0;
  for (let k = 0; k < 3; k++) { d.advance(ENDS[k] - step); step = ENDS[k]; const r = inst[names[k]];
    out.ends.push(Object.assign(r.stats(), { turnTip: +r.turn(1).max.toFixed(3), turnRoot: +r.turn(0).max.toFixed(3), digest: r.digest() })); }
  d.reset(1); d.spawn('test.blade', {}); d.advance(T); await G.nextFrames(3); const inst2 = __find('test.blade');
  out.same = inst2 === inst; out.at = {}; for (const n of names) out.at[n] = Object.assign(inst[n].stats(), { visible: inst[n].mesh.visible, digest: inst[n].digest(), turnTip: +inst[n].turn(1).max.toFixed(3) });
  out.fp = d.footprint('test.blade'); out.fpLive = d.footprintLive().drawCalls;
  out.units = d.renderUnits().filter((u) => u.defs.includes('test.blade')).map((u) => u.name);
  const m = d.layerManifest('test.blade'); out.strips = m.strips.map((x) => x.name + ':' + x.kind); out.lint = m.lint.map((x) => x.code + ':' + (x.part || ''));
  out.ribbonParts = d.parts('test.blade').ribbons; out.od = await G.overdraw({ blade: ['test.blade'] }); return out; }""" % (BLADE_END_STEPS, BLADE_T_STEPS)

JS_STRIP_BLADE_REPLAY = """async () => { const G = __g, d = G.director(); G.setPaused(true); const out = {};
  const names = ['hit1', 'hit2', 'hit3', 'wrap'];
  d.reset(1); d.spawn('test.blade', {}); d.advance(%d); await G.nextFrames(3); const inst = __find('test.blade');
  out.digests = Object.fromEntries(names.map((n) => [n, inst[n].digest()]));
  return out; }""" % BLADE_T_STEPS

JS_STRIP_BLADE_TIER = """async () => { const G = __g, d = G.director(); G.setPaused(true); const out = {}; const inst = __find('test.blade');
  G.setTier('low'); const lo = inst.hit3.stats(); out.low = { sub: lo.subdivisions, columns: lo.columns, samples: lo.samples, turnTip: +inst.hit3.turn(1).max.toFixed(3), wrapSub: inst.wrap.stats().subdivisions };
  G.setTier('high'); out.high = { sub: inst.hit3.stats().subdivisions, columns: inst.hit3.stats().columns, digest: inst.hit3.digest() };
  d.advance(140); await G.nextFrames(2); const names = ['hit1', 'hit2', 'hit3', 'wrap'];
  out.done = { active: !!__find('test.blade'), cols: names.map((n) => inst[n].stats().columns), visible: names.map((n) => inst[n].mesh.visible) };
  d.reset(1); await G.nextFrames(2); return out; }"""

JS_STRIP_RELEASE = """async () => { const G = __g; G.setPaused(true); const out = {}; const d = G.director();
  const blade = d._all.filter((i) => i.def.id === 'test.blade'); out.before = G.ribbonCount(); out.registered = blade.reduce((s, i) => s + i.ribbons.length, 0);
  let geo = 0, mat = 0, tgeo = 0, tmat = 0, tpbo = 0, pboHad = 0;
  for (const i of blade) for (const r of i.ribbons) { r.geometry.addEventListener('dispose', () => geo++); r.material.addEventListener('dispose', () => mat++); }
  for (const i of d._all.filter((x) => x.def.id === 'test.qtrail')) { const b = d.batch.batches[d.batch.systemToBatchIndex.get(i.trail.ps)];
    b.geometry.addEventListener('dispose', () => tgeo++); b.material.addEventListener('dispose', () => tmat++);
    if (b.points && b.points.pbo) { pboHad++; b.points.pbo.addEventListener('dispose', () => tpbo++); } }
  const m0 = G.mem(); G.dispose(); const m1 = G.mem();
  Object.assign(out, { after: G.ribbonCount(), geo, mat, trailGeo: tgeo, trailMat: tmat, trailPboHad: pboHad, trailPbo: tpbo, backend: G.renderer.backend.isWebGLBackend ? 'webgl' : 'webgpu',
    geometriesBefore: m0.geometries, geometriesAfter: m1.geometries });
  await G.init(1); out.reinit = G.ribbonCount(); return out; }"""

# ENG-3-FIX 第 1、2 条：顿帧（setHitStop）期间刀光带（配方传 dt.sparks）与 sparks 层的尾迹带都冻结；恢复后下一步接着采样
JS_STRIP_HITSTOP = """async () => { const G = __g, d = G.director(); G.setPaused(true); const out = {};
  d.reset(1); d.spawn('test.blade', {}); d.spawn('test.qtrail', {}); d.advance(%d);
  const blade = __find('test.blade'), tr = __find('test.qtrail'), ps = tr.trail.ps, b = d.batch.batches[d.batch.systemToBatchIndex.get(ps)];
  const recs = () => { let h = 0x811c9dc5; const mix = (v) => { const q = Math.round(v * 1e5) | 0; for (let k = 0; k < 4; k++) h = Math.imul(h ^ ((q >>> (k * 8)) & 255), 0x01000193) >>> 0; };
    const lens = []; for (let i = 0; i < ps.particleNum; i++) { const l = [...ps.particles[i].previous.values()]; lens.push(l.length);
      for (const r of l) { mix(r.position.x); mix(r.position.y); mix(r.position.z); mix(r.size); } }
    return { lens, recDigest: (h >>> 0).toString(16) }; };
  const snap = () => { const r = blade.hit1, s = r.stats();
    return { ribbon: { samples: s.samples, pushes: s.pushes, columns: s.columns, now: +r.now.toFixed(6), digest: r.digest() },
      trail: Object.assign(recs(), { particles: ps.particleNum, drawRange: b.geometry.drawRange.count, digest: __digest(tr).h }) }; };
  out.before = snap(); d.setHitStop(true); d.advance(%d); await G.nextFrames(2); out.during = snap();
  d.setHitStop(false); d.advance(1); out.after = snap(); d.reset(1); await G.nextFrames(2); return out; }""" % (HS_STEP, HS_N)

# ENG-3-FIX 第 2 条：预热时尾迹批要真画一次（管线编译到）；预热完批又不画、粒子清空
JS_STRIP_WARMUP = """async () => { const G = __g, d = G.director();
  const nd = new d.constructor(G.renderer, new G.THREE.Scene(), G.camera, { tier: 'high' });
  nd.register({ id: 'test.qtrail', maxPool: 1, preload: 1, budget: { maxParticles: 40 }, factory: (dd, def) => new G.TestQTrail(dd, def) });
  nd.register({ id: 'test.blade', maxPool: 1, preload: 1, budget: { maxParticles: 0 }, factory: (dd, def) => new G.TestBlade(dd, def) });
  const seen = []; let drawn = 0;
  const parts = () => { const inst = nd._all.find((i) => i.def.id === 'test.qtrail'), ps = inst.trail.ps;
    return { ps, b: nd.batch.batches[nd.batch.systemToBatchIndex.get(ps)], blade: nd._all.find((i) => i.def.id === 'test.blade') }; };
  await nd.warmup(() => { const { ps, b, blade } = parts();
    if (!b.__vfxCount) { b.__vfxCount = true; const o = b.onBeforeRender; b.onBeforeRender = function (...a) { drawn++; return o.apply(this, a); }; }
    seen.push({ visible: b.visible, drawRange: b.geometry.drawRange.count, recs: ps.particleNum ? ps.particles[0].previous.length : 0, ribbons: blade.ribbons.map((r) => r.mesh.visible) });
    nd.beforeRender(); G.renderer.render(nd.scene, G.camera); });
  const { ps, b, blade } = parts();
  const out = { seen, drawn, after: { visible: b.visible, drawRange: b.geometry.drawRange.count, ribbons: blade.ribbons.map((r) => r.mesh.visible) } };
  nd.reset(1); nd.spawn('test.qtrail', {}); nd.advance(2);
  out.fresh = { particles: ps.particleNum, lens: Array.from({ length: ps.particleNum }, (_, i) => ps.particles[i].previous.length), drawRange: b.geometry.drawRange.count };
  nd.dispose(); await G.nextFrames(2); return out; }"""

# ENG-3-FIX 第 5 条：尾迹带降档（颗数按档位乘子，带长不变）
JS_STRIP_TRAIL_TIER = """async (tier) => { const G = __g, d = G.director(); G.setPaused(true); G.setTier(tier);
  d.reset(1); d.spawn('test.qtrail', {}); d.advance(%d); await G.nextFrames(3);
  const inst = __find('test.qtrail'), ps = inst.trail.ps, b = d.batch.batches[d.batch.systemToBatchIndex.get(ps)];
  let pts = 0, maxLen = 0; for (let i = 0; i < ps.particleNum; i++) { const n = ps.particles[i].previous.length; pts += n; maxLen = Math.max(maxLen, n); }
  return { tier: d.tier, particles: ps.particleNum, points: pts, maxLen, drawRange: b.geometry.drawRange.count, visible: b.visible,
    drawCalls: d.footprintLive().drawCalls, segments: d.strips('test.qtrail')[0].segments }; }""" % TRAIL_T_STEPS

JS_STRIP_TRAIL_TIER_MID = """async () => { const G = __g, d = G.director(); G.setPaused(true); G.setTier('high');
  d.reset(1); d.spawn('test.qtrail', {}); d.advance(10); const inst = __find('test.qtrail'), ps = inst.trail.ps;
  const lens = () => { const l = []; for (let i = 0; i < ps.particleNum; i++) l.push(ps.particles[i].previous.length); return l; };
  const out = { before: lens() }; G.setTier('low'); d.advance(3); out.afterLow = lens(); out.particlesLow = ps.particleNum;
  G.setTier('high'); d.reset(1); await G.nextFrames(2); return out; }"""

# ENG-3-FIX 第 5 条：刀光带贴图 + UV 滚动（仓里的平铺图 tiles_256.png，wrap = repeat）。四条带子几何完全一样、时刻一样：
# plain 没贴图、still 有贴图不滚、scroll 滚 0.37 / s、wrap 滚 1 / now（到这一刻正好滚过一整圈，应和 still 一样）
JS_STRIP_UV = """async () => { const G = __g, T = G.THREE, d = G.director(); G.setPaused(true); d.reset(1);
  const tex = await new T.TextureLoader().loadAsync('/demo/assets/vfx-tex/tiles_256.png');
  tex.wrapS = tex.wrapT = T.RepeatWrapping; tex.colorSpace = T.NoColorSpace;
  const h = 1 / 60, N = 10, HOLD = 0.1, now = N * h + HOLD, n0 = G.ribbonCount();
  const mk = (o) => { const r = new G.BladeRibbon(Object.assign({ capacity: 16, life: 4, subdivisions: 2, color: [1, 1, 1], intensity: 1, alpha: 1 }, o));
    for (let i = 0; i < N; i++) { const x = -2 + 4 * i / (N - 1); r.update(h, { x, y: 0.5, z: 1 }, { x, y: 1.9, z: 1 }); }
    r.update(HOLD); return r; };
  const R = { plain: mk({ name: 'uv.plain' }), still: mk({ map: tex, uvRepeat: 8, name: 'uv.still' }),
    scroll: mk({ map: tex, uvRepeat: 8, uvScroll: 0.37, name: 'uv.scroll' }), wrap: mk({ map: tex, uvRepeat: 8, uvScroll: 1 / now, name: 'uv.wrap' }) };
  window.__uv = { R, tex, n0, show: (k) => { for (const [n, r] of Object.entries(R)) { if (n === k) G.scene.add(r.mesh); else r.mesh.removeFromParent(); } } };
  return Object.fromEntries(Object.entries(R).map(([n, r]) => [n, Object.assign(r.stats(), { digest: r.digest(), now: +r.now.toFixed(6), visible: r.mesh.visible })])); }"""
JS_STRIP_UV_SHOW = "async (k) => { __uv.show(k); await __g.nextFrames(3); }"
JS_STRIP_UV_END = """async () => { const u = window.__uv; u.show(null); for (const r of Object.values(u.R)) r.dispose(); u.tex.dispose(); window.__uv = null;
  await __g.nextFrames(2); return { n0: u.n0, after: __g.ribbonCount() }; }"""

# ENG-3-FIX 第 4 条：读回跨 await 时渲染器目标要先还原。meters.js detectRowOrder（OverdrawMeter / FlashMeter 初始化时调）原来
# 「设目标 → 画 → await 读回 → 还原」，读回挂着的那段时间游戏主循环照常渲染：那一帧画进 64×64 检测目标，WebGL2 上 three 的状态缓存认为它已绑定、
# 不重绑，READ_FRAMEBUFFER 还留在读回用的临时帧缓冲上，软粒子深度拷贝报 glBlitFramebuffer 缺深度附件。同步段返回时目标必须已经还原（确定性），
# 主循环在读回期间照常跑几帧后 gl.getError() 为 0、检测结果不变。
JS_READBACK_RACE = """async () => { const G = __g, r = G.renderer, d = G.director(), T = G.THREE, be = r.backend;
  const { detectRowOrder } = await import('/code/threejs/meters.js');
  G.setPaused(true); d.reset(1); d.spawn('test.qtrail', {}); d.advance(10); await G.nextFrames(3);
  const gl = be.isWebGLBackend ? be.gl : null; if (gl) while (gl.getError() !== gl.NO_ERROR) {}
  const out = { targetKept: [], framesWhilePending: 0, rows: [], soft: d._softOn };
  for (let k = 0; k < 6; k++) {
    const prev = r.getRenderTarget(), f0 = r.info.frame;
    const p = detectRowOrder(r, T);
    out.targetKept.push(r.getRenderTarget() === prev);
    out.rows.push(await p); out.framesWhilePending += r.info.frame - f0;
    await G.nextFrames(1);
  }
  await G.nextFrames(2); out.glError = gl ? gl.getError() : 0; d.reset(1); await G.nextFrames(2); return out; }"""

JS_BRIGHT = """async (b64) => { const { analyzeFrame } = await import('/code/threejs/meters.js'); const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
  const c = new OffscreenCanvas(img.width, img.height), x = c.getContext('2d'); x.drawImage(img, 0, 0); const px = x.getImageData(0, 0, img.width, img.height).data;
  const r = analyzeFrame(px, img.width, img.height, 16, 9, null); return +r.brightPct.toFixed(4); }"""

# ENG-2b 第 8 条：拉伸面片 streak —— 旧名 speedFactor / lengthFactor 报错；缺省是看得出的拉伸；C01 火花与原来手算的换算逐位相同
JS_STREAK = """() => { const G = __g, d = G.director(), K = G.K01; const out = {};
  try { K.rateSystem({ life: 1, startSize: 0.02, renderMode: K.RenderMode.StretchedBillBoard, speedFactor: 0.02, material: K.additiveMaterial(null) }); out.oldNameThrew = false; } catch (e) { out.oldNameThrew = true; }
  const def = K.rateSystem({ life: 1, startSize: [0.012, 0.03], renderMode: K.RenderMode.StretchedBillBoard, material: K.additiveMaterial(null) });
  out.defaultLen10ms = +(0.021 * 10 * def.rendererEmitterSettings.speedFactor).toFixed(4);
  d.preload('impact', 1); const imp = d._all.find((i) => i.def.id === 'impact');
  out.sparkSF = imp.sparks.ps.rendererEmitterSettings.speedFactor; out.sparkWant = 0.025 / ((0.012 + 0.03) / 2);
  return out; }"""

# ENG-2b 第 9 条：Director.ambientLight —— 场景根加灯、改强度、藏灯、删灯都立刻反映；reset 后同一步也重算
JS_AMBIENT = """() => { const G = __g, d = G.director(), T = G.THREE; G.setPaused(true); const out = {};
  d.reset(1); const lum = () => { const a = d.ambientLight(0.5); return a.lum === null ? null : +a.lum.toFixed(5); };
  out.base = lum(); const L = new T.AmbientLight(0xffffff, 2); G.scene.add(L); out.added = lum();
  L.intensity = 4; out.changed = lum(); L.visible = false; out.hidden = lum(); L.visible = true; out.shown = lum();
  G.scene.remove(L); out.removed = lum();
  const H = new T.Group(); const L2 = new T.AmbientLight(0xffffff, 3); H.add(L2); G.scene.add(H); out.addedNested = lum(); G.scene.remove(H);
  out.afterRemoveNested = lum(); d.advance(30); const cached = d.ambientLight(0.5);
  const L3 = new T.AmbientLight(0xffffff, 1); const deep = new T.Group(); G.scene.add(deep); out.beforeDeep = lum(); deep.add(L3);
  out.deepSameStep = lum(); d.reset(1); out.deepAfterReset = lum(); deep.removeFromParent(); d.reset(1); out.end = lum();
  return out; }"""

# ENG-2b-FIX 第 3 条：预热时实例化网格临时 count = 1（count = 0 不画，管线不会编译），预热完还原成 0
JS_INSTANCED_WARM = """async () => { const G = __g, d = G.director();
  const nd = new d.constructor(G.renderer, new G.THREE.Scene(), G.camera, { tier: 'high' });
  nd.register({ id: 'test.instanced', maxPool: 1, preload: 1, budget: { maxParticles: 0 }, factory: (dd, def) => new G.TestInstanced(dd, def) });
  const seen = [];
  await nd.warmup(() => { const inst = nd._all[0]; seen.push(inst.orbs.count); nd.beforeRender(); G.renderer.render(nd.scene, G.camera); });
  const inst = nd._all[0]; const out = { seen, after: inst.orbs.count, visibleAfter: inst.orbs.visible };
  nd.dispose(); return out; }"""

JS_MAIN_CANVAS = """async () => { const G = __g, r = G.renderer, d = G.director(); const dir = await import('/code/threejs/director.js');
  await G.goto(1.32); await G.nextFrames(3);
  const proto = Object.getPrototypeOf(r), orig = proto.copyFramebufferToTexture; const out = { hasConst: 'MAIN_CANVAS' in dir };
  const tally = { side: 0, canvas: 0 };
  proto.copyFramebufferToTexture = function (...a) { tally[r.getRenderTarget() === G.sideRT ? 'side' : 'canvas']++; return orig.apply(this, a); };
  const run = async (target) => { d.setMainTarget(target); await G.nextFrames(4); tally.side = tally.canvas = 0; await G.nextFrames(20);
    return { side: tally.side, canvas: tally.canvas, depthSize: [d._depthTex.image.width, d._depthTex.image.height] }; };
  try { G.setExtraView('samesize');   // 先用主相机画同尺寸副视图，再直接画到画布
    out.auto = await run(null); out.canvas = await run(dir.MAIN_CANVAS); out.autoAgain = await run(null);
    G.setCanvasHook(true); out.hooked = await run(dir.MAIN_CANVAS);                 // 宿主钩子标明画布（首选判断）
    G.setExtraView('nested'); out.nested = await run(dir.MAIN_CANVAS);              // ENG-2b：钩子回调里先画同相机副视图 —— 只有画布那次算
    const i0 = G.innerRenders; G.setExtraView('inner'); out.inner = await run(dir.MAIN_CANVAS); out.inner.renders = G.innerRenders - i0; } // 真嵌套
  finally { proto.copyFramebufferToTexture = orig; G.setExtraView(false); G.setCanvasHook(false); d.setMainTarget(null); await G.nextFrames(2); }
  return out; }"""

JS_DIM_STEPMODE = """async () => { const G = __g, d = G.director(); G.setPaused(true);
  // reset 只清目标、显示值按限速回落：先步进 0.5 s 让显示值落到 0，再 reset 从同一起点开跑（取证的「同一起点」）
  const run = async () => { d.reset(1); d.advance(30); d.reset(1); d.beforeRender(); const start = d.dimValue();
    d.requestDim(0.35, { attack: 0.4, hold: 0.2, release: 0.4 }); const vals = [start];
    for (let i = 0; i < 40; i++) { d.advance(3); if (i % 5 === 0) await G.nextFrames(2); d.beforeRender(); vals.push(+d.dimValue().toFixed(9)); }
    return vals; };
  const a = await run(); await G.nextFrames(5); const b = await run(); d.reset(1); return { a, b }; }"""

JS_LOCAL_DUST = """() => { const G = __g, d = G.director(), V = G.THREE.Vector3; G.setPaused(true); d.reset(1);
  d.spawn('test.floor.local', { position: new V(5, 1.5, 0), floorY: 0 }); const inst = __find('test.floor.local'); let out = null;
  for (let i = 1; i <= 60 && !out; i++) { d.advance(1); const ps = inst.dustL.ps; if (ps.particleNum > 0) {
    ps.emitter.updateMatrixWorld(true); const pts = [];
    for (let k = 0; k < ps.particleNum; k++) pts.push(ps.particles[k].position.clone().applyMatrix4(ps.emitter.matrixWorld).toArray().map((v) => +v.toFixed(3)));
    out = { step: i, pts, emitterAt: ps.emitter.position.toArray().map((v) => +v.toFixed(3)) }; } }
  d.reset(1); return out; }"""

JS_MAIN_TARGET = """async (mode) => { const G = __g, r = G.renderer, d = G.director(); await G.goto(1.32); await G.nextFrames(3);
  const pipeRT = G.pipe().scenePass ? G.pipe().scenePass.renderTarget : null;
  const tally = { pipe: 0, side: 0, half: 0, extra: 0, other: 0 };
  const proto = Object.getPrototypeOf(r), orig = proto.copyFramebufferToTexture;
  proto.copyFramebufferToTexture = function (...a) { const t = r.getRenderTarget();
    tally[t === pipeRT ? 'pipe' : t === G.sideRT ? 'side' : t === G.halfRT ? 'half' : t === G.extraRT ? 'extra' : 'other']++; return orig.apply(this, a); };
  try { G.setExtraView(mode); if (mode === 'half') d.setMainTarget(G.halfRT); await G.nextFrames(4);
    for (const k in tally) tally[k] = 0; const t0 = G.mem().textures; await G.nextFrames(20);
    return { tally, texturesBefore: t0, texturesAfter: G.mem().textures, depthSize: [d._depthTex.image.width, d._depthTex.image.height] }; }
  finally { proto.copyFramebufferToTexture = orig; G.setExtraView(false); if (d.setMainTarget) d.setMainTarget(null); await G.nextFrames(2); } }"""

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


JS_EXTRA_VIEW = """async (mode) => { const G = __g, r = G.renderer, d = G.director(); await G.goto(1.32); await G.nextFrames(3);
  let n = 0; const proto = Object.getPrototypeOf(r), orig = proto.copyFramebufferToTexture;
  proto.copyFramebufferToTexture = function (...a) { n++; return orig.apply(this, a); };
  try { G.setExtraView(mode); await G.nextFrames(4); const t0 = G.mem().textures, v0 = d._depthTex.version; n = 0;
    await G.nextFrames(20); const out = { texturesBefore: t0, texturesAfter: G.mem().textures, depthVersionDelta: d._depthTex.version - v0,
      copiesPerFrame: +(n / 20).toFixed(2), depthSize: [d._depthTex.image.width, d._depthTex.image.height] };
    return out; }
  finally { proto.copyFramebufferToTexture = orig; G.setExtraView(false); } }"""

JS_SWITCH_POST = """async (t) => { const G = __g; await G.goto(t); G.setPost('own'); await G.nextFrames(4); await G.goto(t); return true; }"""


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


def strip_pixels(g, base=None) -> dict:
    """条带几何验证：canvas 截图 → 和没有特效的底图（base，同一页面 reset 后截的）逐像素比，三通道差的和 >= 60 的像素数（lit）、
    画面哈希（重放一致用）、高亮屏占比（meters.js analyzeFrame，整张截图都算：场景里没有高亮像素）。base = None 时 lit 记 None。"""
    import base64
    import hashlib
    from PIL import Image
    raw = g.page.locator("canvas").screenshot()
    img = Image.open(io.BytesIO(raw)).convert("RGB")
    lit = None
    if base is not None:
        lit = sum(1 for p, q in zip(img.getdata(), base.getdata()) if abs(p[0] - q[0]) + abs(p[1] - q[1]) + abs(p[2] - q[2]) >= 60)
    bright = g.ev(JS_BRIGHT, base64.b64encode(raw).decode("ascii"))
    return {"lit": lit, "hash": hashlib.sha1(img.tobytes()).hexdigest()[:16], "brightPct": bright}


def strip_base(g):
    """没有特效的底图（reset 后等 3 帧）。"""
    g.ev("async () => { __g.setPaused(true); __g.director().reset(1); await __g.nextFrames(3); }")
    return canvas_image(g.page)


def canvas_image(page):
    from PIL import Image
    return Image.open(io.BytesIO(page.locator("canvas").screenshot())).convert("RGB")


def img_diff(a, b, thr: int = 60) -> int:
    """两张同尺寸截图里三通道差的和 >= thr 的像素数。"""
    return sum(1 for p, q in zip(a.getdata(), b.getdata()) if abs(p[0] - q[0]) + abs(p[1] - q[1]) + abs(p[2] - q[2]) >= thr)


def hshift(base, img) -> dict:
    """背板的 r 按屏幕 x 每 64 px 一个锯齿：扰动后相邻两像素的 r 在同一行基准里 ±30 px 内一起找最接近的位置，差就是水平位移（像素）。
    两像素一起匹配是为了排除锯齿跳变处线性采样混出来的中间值（单像素会误配到很远处）。"""
    bw, bh = base.size
    bp, mp = base.load(), img.load()
    ds = []
    for y in range(0, bh, 2):
        row = [bp[x, y][0] for x in range(bw)]
        for x in range(31, bw - 32):
            v0, v1 = mp[x, y][0], mp[x + 1, y][0]
            if abs(v0 - row[x]) <= 1 or mp[x, y][1] != bp[x, y][1] or mp[x + 1, y][1] != bp[x + 1, y][1]:
                continue
            best, err = 0, 999
            for dx in range(-30, 31):
                e0, e1 = abs(row[x + dx] - v0), abs(row[x + 1 + dx] - v1)
                if e0 <= 2 and e1 <= 2 and e0 + e1 < err:
                    best, err = dx, e0 + e1
            if err < 999:
                ds.append(abs(best))
    ds.sort()
    n = len(ds)
    return {"n": n, "p995": ds[min(n - 1, int(n * 0.995))] if n else 0, "max": ds[-1] if n else 0}


class Game:
    def __init__(self, browser, base: str, backend: str, fresh: bool = False):
        """fresh = True：全新用户目录的独立浏览器（预热门禁用，见 _harness.fresh_profile）。"""
        self.browser, self.base, self.backend = browser, base, backend
        viewport = {"width": 900, "height": 520}
        self._fresh = fresh_profile(browser, viewport) if fresh else None
        self.ctx = self._fresh.__enter__() if fresh else browser.new_context(viewport=viewport)
        self.page = self.ctx.pages[0] if fresh and self.ctx.pages else self.ctx.new_page()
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
        if self._fresh is not None:
            self._fresh.__exit__(None, None, None)
        else:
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

    # E0：同帧多渲一个 RT 视图（小地图 / 反射）：共用深度贴图不重建、贴图数不涨、console 0
    # 第四轮 B：先用主相机画同尺寸副视图、再直接画到画布 —— MAIN_CANVAS 显式指定画布；null 恢复自动识别
    def main_canvas():
        w = Game(browser, base, be)
        try:
            w.open("post=none")
            r = w.page.evaluate(JS_MAIN_CANVAS)
            console = w.log.snapshot()
            ok = (r.get("hasConst") and r["canvas"]["side"] == 0 and r["canvas"]["canvas"] == 20 and r["canvas"]["depthSize"] == [800, 450]
                  and r["auto"]["side"] == 20 and r["autoAgain"]["side"] == 20 and r["autoAgain"]["canvas"] == 0
                  and r["hooked"]["side"] == 0 and r["hooked"]["canvas"] == 20
                  and r["nested"]["side"] == 0 and r["nested"]["canvas"] == 20
                  and r["inner"]["renders"] >= 20 and r["inner"]["side"] == 0 and r["inner"]["canvas"] == 20 and not console)
            return check(f"main-canvas-{be}", ok, method, console=console[:5], **r)
        finally:
            w.close()
    guarded("main-canvas", main_canvas)

    def extra_view():
        w = Game(browser, base, be)
        try:
            w.open("post=vfx")
            # 额外视图两种：另一台相机（小地图）、主相机渲到另一个尺寸的目标（反射 / 拾取）；都只给主渲染目标拷深度
            rs = {"mini": w.page.evaluate(JS_EXTRA_VIEW, True), "same": w.page.evaluate(JS_EXTRA_VIEW, "same")}
            # 复核 3：主渲染目标显式识别 —— 同尺寸副视图不拷；setMainTarget 指定的半分辨率主视图能拷到
            mt = {"samesize": w.page.evaluate(JS_MAIN_TARGET, "samesize"), "half": w.page.evaluate(JS_MAIN_TARGET, "half")}
            console = w.log.snapshot()
            ok = all(r["texturesAfter"] == r["texturesBefore"] and r["depthVersionDelta"] == 0 and r["copiesPerFrame"] == 1
                     and r["depthSize"] == [800, 450] for r in rs.values()) and not console
            ss, hf = mt["samesize"], mt["half"]
            ok_mt = (ss["tally"]["side"] == 0 and ss["tally"]["pipe"] == 20 and ss["depthSize"] == [800, 450]
                     and hf["tally"]["half"] == 20 and hf["tally"]["pipe"] == 0 and hf["depthSize"] == [400, 225])
            results.append(check(f"main-target-{be}", ok_mt and not console, method, console=console[:5], **mt))
            return check(f"extra-view-{be}", ok, method, console=console[:5], consoleCount=len(console), **rs)
        finally:
            w.close()
    guarded("extra-view", extra_view)

    # 返修 2：扰动位移上限 = DISTORTION_MAX × distortionGain。背板颜色按屏幕 x 编码，量水平位移（像素）：
    # 减动态下叠 3 块大振幅冲击波，位移 <= 450 × 30 / 720 × 0.35 = 6.56 px；不减动时到上限 18.75 px
    def distortion_clamp():
        w = Game(browser, base, be)
        try:
            w.open("post=vfx&distortion=1")
            out = {}
            for reduced in (False, True):
                w.page.evaluate(JS_DISTORT_SHOT, {"reduced": reduced, "amp": 0, "stack": 0, "size": 3})
                b = canvas_image(w.page)
                gain = w.page.evaluate(JS_DISTORT_SHOT, {"reduced": reduced, "amp": 0.5, "stack": 3, "size": 3})["gain"]
                m = canvas_image(w.page)
                out["reduced" if reduced else "full"] = dict(gain=round(gain, 4), **hshift(b, m))
            w.page.evaluate(JS_DISTORT_END)
            console = w.log.snapshot()
            lim = 450 * 30 / 720
            f, r = out["full"], out["reduced"]
            ok = (f["n"] > 50 and lim - 3 <= f["p995"] <= lim + 2 and abs(r["gain"] - 0.35) < 1e-6 and r["n"] > 20
                  and r["p995"] <= lim * 0.35 + 1.5 and r["max"] <= lim * 0.35 + 2.5 and not console)
            return check(f"distortion-clamp-{be}", ok, method, limitPx=lim, reducedLimitPx=round(lim * 0.35, 3), console=console[:5], **out)
        finally:
            w.close()
    guarded("distortion-clamp", distortion_clamp)

    # E3：接法 a / b 和不带 distortion 的接法 c 都不画扰动网格（倍率 0、网格不可见、console 0）
    def distort_ab():
        w = Game(browser, base, be)
        try:
            rows = {}
            for mode in ("none", "own", "vfx"):
                w.open(f"post={mode}")
                r = w.ev(JS_DISTORT_AB)
                r["console"] = len(w.log.snapshot())
                rows[mode] = r
            ok = all(not r["visible"] and r["want"] and r["gain"] == 0 and not r["pipe"] and r["console"] == 0 for r in rows.values())
            return check(f"distortion-off-ab-{be}", ok, method, **rows)
        finally:
            w.close()
    guarded("distortion-off-ab", distort_ab)

    # E0：运行中先用接法 a 再切到 b，bloom 与直接用 b 一致（暖色像素差 <= 10%）
    def switch_post():
        w = Game(browser, base, be)
        try:
            w.open("post=none")
            w.ev(JS_SWITCH_POST, HIT_T + 0.05)
            switched = pixels(w.page)
            console = w.log.snapshot()
            w.open("post=own")
            w.ev("async (t) => await __g.goto(t)", HIT_T + 0.05)
            fresh = pixels(w.page)
            ratio = round(switched["warm"] / max(1, fresh["warm"]), 3)
            ok = abs(ratio - 1) <= 0.10 and fresh["warm"] >= 400 and not console
            return check(f"switch-a-to-b-{be}", ok, method, switched=switched, fresh=fresh, warmRatio=ratio, console=console[:5])
        finally:
            w.close()
    guarded("switch-a-to-b", switch_post)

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
            # ART-D1：拖尾的发光改由火舌网格和光团尾网格承担（原来是 600 颗/s 的火转烟），飞行中在场粒子从两百多降到三四十，
            # 下限 50 → 20；档位比例的口径不变
            ok = r["high"] > 20 and abs(ratios["med"] - 0.6) <= 0.12 and abs(ratios["low"] - 0.3) <= 0.12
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

        # E0：跟随目标 removeFromParent() 后特效停在最后位置；C02 只给 follow 不给 from 时起点取跟随目标，两样都没给时报清楚的错
        def follow_edge():
            r = g.ev(JS_FOLLOW_EDGE)
            near = lambda v, w: v is not None and all(abs(x - y) < 1e-6 for x, y in zip(v, w))  # noqa: E731
            ok = (near(r["detachStart"], [0, 1, 0]) and near(r["detachDelta"], [0, 0, 0]) and near(r["followOnlyFrom"], [-2, 1.5, 1])
                  and r["followOnlyError"] is None and "from" in (r["noFromError"] or "") and r["noFromError"] != "no error")
            return check(f"follow-edge-{be}", ok, method, **r)
        guarded("follow-edge", follow_edge)

        # E6：子特效声明 —— 预热时缺子特效报错（写明名字）、spawn 覆盖成没注册的 id 报错且不占槽、null 不生成、C02 impact: null 不生成冲击
        def children():
            r = g.ev(JS_CHILDREN)
            ok = ("boom" in r["warmup"] and "nope" in r["warmup"] and "nope" in r["override"] and r["leak"] == 0
                  and r["defaultScorch"] == 1 and r["defaultEmbers"] == 1 and r["nullScorch"] == 0 and r["nullEmbers"] == 0 and r["noImpact"] == 0)
            return check(f"children-{be}", ok, method, **r)
        guarded("children", children)

        # E8：层清单 —— D1 四个预设都报告 def.layerList，Director.layerManifest(id) 返回冻结清单 + lintLayers 结果
        def layers():
            r = g.ev(JS_LAYERS)
            im = r.get("impact") or {}
            bad = {"NO_LAYERS", "BAD_LAYER", "ADDITIVE_SMOKE"}
            ok = (all(r.get(k) and r[k]["n"] > 0 and r[k]["frozen"] and not (set(r[k]["lint"]) & bad) for k in ("fireball", "impact", "scorch", "embers"))
                  and {"flash", "core", "body", "sparks", "smoke", "light"} <= set(im.get("roles", [])) and "NO_DARK_LAYER" not in im.get("lint", [])
                  and r["unknown"] is None)
            return check(f"layer-manifest-{be}", ok, method, **r)
        guarded("layer-manifest", layers)

        # E9：场景压暗（截图是色调映射 + sRGB 之后的值，暗部 0.65 倍线性实测约 0.51 倍）—— 上限 0.35、渐入渐出至少 0.4 s（每 100 ms 变化 <= 0.0875，不算闪光）；接法 c 只压暗非特效像素，接法 b 只暴露数值
        def scene_dim():
            from PIL import Image
            curve = g.ev(JS_DIM_CURVE)

            def shot(dim):
                v = g.page.evaluate(JS_DIM_SHOT, dim)
                img = Image.open(io.BytesIO(g.page.locator("canvas").screenshot())).convert("RGB")
                w, h = img.size
                corner = img.crop((0, 0, w // 6, h // 6))
                lum = sum(0.2126 * r + 0.7152 * gg + 0.0722 * b for r, gg, b in corner.getdata()) / (corner.size[0] * corner.size[1])
                hot = sum(1 for r, gg, b in img.getdata() if r >= 200 and gg >= 200)
                return {"dim": round(v, 4), "bgLum": round(lum, 2), "hot": hot}

            out = {}
            for mode in ("vfx", "own"):
                g.page.evaluate("(m) => __g.setPost(m)", mode)
                out[mode] = {"off": shot(False), "on": shot(True)}
            g.page.evaluate("(m) => __g.setPost(m)", "none")
            c, b = out["vfx"], out["own"]
            ratio_c = c["on"]["bgLum"] / max(1e-6, c["off"]["bgLum"])
            ratio_b = b["on"]["bgLum"] / max(1e-6, b["off"]["bgLum"])
            ok = (abs(curve["granted"] - 0.35) < 1e-9 and abs(curve["peak"] - 0.35) < 1e-9 and abs(curve["at02"] - 0.175) < 1e-6
                  and curve["end"] == 0 and curve["maxStep100"] <= 0.0875 + 1e-9 and curve["afterReset"] == curve["beforeReset"]
                  and abs(curve["beforeReset"] - curve["afterResetFrame"] - 0.35 / 24) < 1e-6
                  and 0.4 < ratio_c < 0.92 and c["on"]["hot"] >= 0.85 * c["off"]["hot"] and c["off"]["hot"] > 0
                  and abs(ratio_b - 1) < 0.02 and abs(b["on"]["dim"] - 0.35) < 1e-9)
            return check(f"scene-dim-{be}", ok, method, curve=curve, shots=out, ratioC=round(ratio_c, 3), ratioB=round(ratio_b, 3))
        guarded("scene-dim", scene_dim)

        # E12：审查遗留 —— 光池灯位代号、调速器吃墙钟帧耗时、maxDt 可配
        def e12():
            r = g.ev(JS_E12)
            ok = (r["lightsBusyAfterStaleRelease"] == 2 and r["newOwnerLit"] == 2 and r["lightsBusyEnd"] == 0
                  and r["tier2x"] == "high" and r["stepsAt10fps"] == 6)
            return check(f"review-fixes-{be}", ok, method, **r)
        guarded("review-fixes", e12)

        # 返修 1：压暗按墙钟限速（2 倍速下实际 100 ms 变化 <= 0.0875），管线压暗量私有只读、负值无效
        def dim_wall():
            r = g.ev(JS_DIM_WALL)
            ok = (abs(r["granted"] - 0.35) < 1e-9 and r["maxStep100"] <= 0.0875 + 1e-9 and r["peak"] > 0.2 and r["min"] >= 0 and r["end"] == 0
                  and not r["moduleExportsSceneDim"] and r["pipeType"] == "number" and r["afterAssign"] == 0 and r["writeApis"] == []
                  and r["unboundDim"] == 0 and r["negGranted"] == 0)
            return check(f"scene-dim-wall-{be}", ok, method, **r)
        guarded("scene-dim-wall", dim_wall)

        # 返修 3、4：局部空间系统落地判定与起尘用世界坐标；同一个 Director reset 后重播结果一样（粒子复用后落地标记清掉）
        def local_floor():
            r = g.ev(JS_LOCAL_FLOOR)
            a = r["a"]
            ok = (25 <= a["landStep"] <= 40 and a["dust"] == 4 and all(abs(q[0] - 5) < 0.05 and abs(q[1]) < 0.02 for q in a["pts"])
                  and a["fallLive"] == 0 and r["b"] == a)
            return check(f"floor-world-replay-{be}", ok, method, **r)
        guarded("floor-world-replay", local_floor)

        # 返修 6：stop() 之后爆点表、沿路径出生、按距离发射都不再补发
        def stop_emit():
            r = g.ev(JS_STOP_EMIT)
            ok = r["after"] == r["atStop"] and r["atStop"]["table"] == 5 and r["atStop"]["sweep"] > 0 and r["atStop"]["trail"] > 0
            return check(f"stop-emission-{be}", ok, method, **r)
        guarded("stop-emission", stop_emit)

        # 返修 7：dispose 释放扰动网格的几何体与材质
        def dispose_dist():
            r = g.ev(JS_DISPOSE_DIST)
            ok = r["total"] > 0 and r["geo"] == r["total"] and r["mat"] == r["total"]
            return check(f"dispose-distortion-{be}", ok, method, **r)
        guarded("dispose-distortion", dispose_dist)

        # 复核 1：压暗的所有入口（reset、换管线、dispose、直接写管线）都按同一套限速走
        def dim_paths():
            r = g.ev(JS_DIM_PATHS)
            lim = 0.0875 + 1e-9
            ok = (abs(r["before"] - 0.35) < 1e-9 and r["resetFirst"] >= 0.35 - 0.0146 - 1e-9 and r["resetMaxStep100"] <= lim and r["pipeResetMaxStep100"] <= lim
                  and r["resetEnd"] == 0 and r["switchNew"] >= 0.33 and r["disposeMaxStep100"] <= lim and r["disposeEnd"] == 0
                  and r["writeApis"] == [] and r["unbound"] == 0)
            return check(f"scene-dim-paths-{be}", ok, method, **r)
        guarded("scene-dim-paths", dim_paths)

        # 复核 2：步进模式（advance 驱动、没传 clock）压暗限速按模拟时间走，同 seed 两次曲线一样，和墙钟快慢无关
        def dim_step():
            r = g.ev(JS_DIM_STEPMODE)
            ok = r["a"] == r["b"] and max(r["a"]) > 0.2 and r["a"][0] == 0
            return check(f"scene-dim-stepmode-{be}", ok, method, peak=max(r["a"]), same=r["a"] == r["b"], a=r["a"][:12], b=r["b"][:12])
        guarded("scene-dim-stepmode", dim_step)

        # 第四轮 A：实时模式（真墙钟）切回已渲染过的管线，压暗接着当前值，任意 100 ms 内变化 <= 0.0875
        def dim_switchback():
            r = g.ev(JS_DIM_SWITCHBACK)
            m = r["marks"]
            ok = (r["pairs"] >= 10 and r["minPhaseMs"] >= PHASE_MIN_MS and r["bad"] == 0 and r["clockOk"] and abs(m["onB"] - 0.35) < 1e-9 and m["backToA"] >= 0.35 - 0.0875
                  and abs(m["backToB"] - m["dirAtB"]) < 1e-9 and m["end"] == 0)
            return check(f"scene-dim-switchback-{be}", ok, method, **r)
        guarded("scene-dim-switchback", dim_switchback)

        # 第四轮 A：resetDim({ immediate: true }) 实时模式下报错且不跳变；步进模式下立即归零
        def dim_resetdim():
            r = g.ev(JS_DIM_RESETDIM)
            ok = (bool(r["threw"]) and abs(r["afterCall"] - r["before"]) < 1e-12 and r["before"] >= 0.34 and abs(r["after"] - r["before"]) < 1e-12
                  and r["afterSoftReset"] == 0 and r["pairs"] >= 10 and r["minPhaseMs"] >= PHASE_MIN_MS and r["bad"] == 0 and r["clockOk"]
                  and r["stepBefore"] >= 0.34 and r["stepAfter"] == 0 and r["stepPipe"] == 0)
            return check(f"scene-dim-resetdim-{be}", ok, method, **r)
        guarded("scene-dim-resetdim", dim_resetdim)

        # 第五轮 4：Director 释放后，同一呈现帧各管线读到同一个值，并按限速回到 0
        def dim_disposed():
            r = g.ev(JS_DIM_DISPOSED)
            ok = (r["before"] >= 0.34 and r["mismatch"] == 0 and r["end"] == 0 and r["pairs"] >= 10 and r["minPhaseMs"] >= PHASE_MIN_MS and r["bad"] == 0 and r["clockOk"])
            return check(f"scene-dim-disposed-{be}", ok, method, **r)
        guarded("scene-dim-disposed", dim_disposed)

        # 第五轮 1：_bindDim 只认 Director 的读值函数
        def dim_bind():
            r = g.ev(JS_DIM_BIND)
            ok = r["fnThrew"] and r["nullThrew"] and r["dimAfter"] == 0 and r["selfIssued"] is False and r["claimed"] is False
            return check(f"scene-dim-bind-{be}", ok, method, **r)
        guarded("scene-dim-bind", dim_bind)

        # 第五轮 2：传了 opts.clock 的步进取证：同 seed 结果与渲染次数、外部时钟无关
        def dim_clock_step():
            r = g.ev(JS_DIM_CLOCK_STEP)
            ok = r["a"] == r["b"] and max(r["a"]) >= 0.34 and r["a"][0] > 0
            return check(f"scene-dim-clock-step-{be}", ok, method, same=r["a"] == r["b"], a=r["a"][:10], b=r["b"][:10])
        guarded("scene-dim-clock-step", dim_clock_step)

        # ENG-2b 第 3 条：宿主帧号
        def dim_framekey():
            r = g.ev(JS_DIM_FRAMEKEY)
            ok = (r["v1b"] == r["v1"] and r["v2"] > r["v1"] and r["v3"] == r["v2"] and r["v4"] > r["v3"]
                  and r["goneA"] == r["goneB"] and r["goneNext"] != r["goneA"])
            return check(f"scene-dim-framekey-{be}", ok, method, **r)
        guarded("scene-dim-framekey", dim_framekey)

        # ENG-2b 第 5 条：按距离发射累积小数路程、补发粒子出生那一帧
        def trail():
            r = g.ev(JS_TRAIL)
            hi, lo, b = r["high"], r["low"], r["born"]
            sh, nx = r["shaded"], r["next"]
            ok = (hi["carry"] == hi["want"] >= 9 and hi["gapErr"] < 1e-6 and hi["perStep"] >= 110 and lo["carry"] == lo["want"] >= 2 and lo["gapErr"] < 1e-6
                  and lo["perStep"] >= 110
                  # ENG-2b-FIX：出生那一帧按倒推的实际年龄补跑行为（不再按 0 岁、不再把颜色写 0）
                  and b["ageWant"] > 1e-4 and abs(b["age"] - b["ageWant"]) < 1e-9 and abs(b["size"] - b["sizeWant"]) < 1e-9
                  and abs(b["alpha"] - b["alphaWant"]) < 1e-9 and r["plain"] == [1, 1, 1, 1]
                  and sh["fracWant"] > 1e-6 and abs(sh["frac"] - sh["fracWant"]) < 1e-6 and abs(nx["alpha"] - nx["alphaWant"]) < 1e-9 and abs(nx["shadeFrac"] - nx["shadeWant"]) < 1e-6)
            return check(f"trail-carry-{be}", ok, method, **r)
        guarded("trail-carry", trail)

        # ENG-2b-FIX 第 3 条：预热实例化网格
        def instanced_warm():
            r = g.ev(JS_INSTANCED_WARM)
            ok = len(r["seen"]) >= 3 and all(c >= 1 for c in r["seen"]) and r["after"] == 0 and r["visibleAfter"] is False
            return check(f"instanced-warmup-{be}", ok, method, **r)
        guarded("instanced-warmup", instanced_warm)

        # ENG-2b 第 6 条：实例化网格
        def instanced():
            r = g.ev(JS_INSTANCED)
            ok = (r["isInstanced"] and r["dDraw"] == 1 and r["dTri"] == 24 and r["fpLive"] == 1 and r["units"] == 1
                  and r["offDraw"] == 0 and r["offFp"] == 0 and r["offUnits"] == 0 and r["disposed"] >= 1)
            return check(f"instanced-mesh-{be}", ok, method, **r)
        guarded("instanced-mesh", instanced)

        # ENG-2b 第 7 条：反弹、扑尘速度
        def bounce():
            r = g.ev(JS_BOUNCE)
            ok = (r["minY"] >= -1e-6 and r["landedStep"] > 0 and 0.3 <= r["peakAfter"] <= 0.7 and r["puffs"] == 3 and r["balls"] == 3
                  and r["puffA"] is not None and abs(r["puffA"] - 1.0) < 1e-3 and abs(r["puffB"] - 2.0) < 1e-3 and r["rejects"] == [True, True, True])
            return check(f"floor-bounce-{be}", ok, method, **r)
        guarded("floor-bounce", bounce)

        # ENG-2b 第 8 条：拉伸面片 streak
        def streak():
            r = g.ev(JS_STREAK)
            ok = r["oldNameThrew"] and abs(r["defaultLen10ms"] - 0.3) < 1e-6 and r["sparkSF"] == r["sparkWant"]
            return check(f"k01-streak-{be}", ok, method, **r)
        guarded("k01-streak", streak)

        # ENG-2b 第 9 条：环境光估计
        def ambient():
            r = g.ev(JS_AMBIENT)
            b = r["base"] or 0
            ok = (r["added"] is not None and r["added"] > b and r["changed"] > r["added"] and r["hidden"] == r["base"] and r["shown"] == r["changed"]
                  and r["removed"] == r["base"] and r["addedNested"] is not None and r["addedNested"] > b and r["afterRemoveNested"] == r["base"]
                  and r["deepAfterReset"] is not None and r["deepAfterReset"] > (r["beforeDeep"] or 0) and r["end"] == r["base"])
            return check(f"ambient-light-{be}", ok, method, **r)
        guarded("ambient-light", ambient)

        # 复核 5：局部空间的尘粒系统（发射器在别处、在动）——尘粒出现在落地点
        def local_dust():
            r = g.ev(JS_LOCAL_DUST)
            ok = bool(r) and len(r["pts"]) >= 1 and all(abs(q[0] - 5) < 0.05 and abs(q[1]) < 0.02 and abs(q[2]) < 0.05 for q in r["pts"])
            return check(f"floor-local-child-{be}", ok, method, **(r or {}))
        guarded("floor-local-child", local_dust)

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

        # ENG-3：尾迹带（K01 trailSystem）
        def strip_trail():
            base_img = strip_base(g)
            r = g.ev(JS_STRIP_TRAIL)
            px = strip_pixels(g, base_img)
            rp = g.ev(JS_STRIP_TRAIL_REPLAY)
            g.ev(JS_STRIP_TRAIL_AT)
            px2 = strip_pixels(g, base_img)
            g.ev("async () => { __g.director().reset(1); await __g.nextFrames(2); }")
            od = r["od"]
            grp = od.get("groups", {}).get("trail", {}).get("rasterized") if od.get("available") else None
            seg = r["segments"]
            ok = (r["batch"] == "WebGPUTrailBatch" and r["batchVisible"] is True and r["particles"] == 6 and seg == 15 and r["maxLen"] == seg
                  and r["points"] == r["particles"] * seg and r["drawRange"] == r["points"] * 6
                  # 沿带长：尾巴宽 0、透明度 0.3；头部（这一步新记的点）宽 = startSize、透明度 1
                  and r["tailW"] < 1e-6 and abs(r["headW"] - 0.14) < 1e-6 and abs(r["tailA"] - 0.3) < 1e-6 and abs(r["headA"] - 1) < 1e-6
                  and r["fp"]["drawCalls"] == 1 and r["fp"]["batches"] == 1 and r["fpLive"] == 1 and len(r["units"]) == 1
                  and r["strips"] == [{"name": "trail", "kind": "trail", "segments": 15}] and r["parts"][0].get("trail") == 15 and r["lint"] == []
                  and rp["digest"] == r["digest"] and px2["hash"] == px["hash"] and px["lit"] >= 100
                  and grp is not None and grp["layers"] >= 1 and grp["coveredPct"] > 0 and od["unsupported"] == []
                  # 粒子死光、带子收完、实例回池：批不画（没点时 drawRange 0，不发 0 个顶点的绘制）
                  and rp["after"] == {"particles": 0, "batchVisible": False, "drawRange": 0, "active": False})
            STRIP_READINGS.setdefault(be, {})["trail"] = {"digest": r["digest"], "points": r["points"], "fp": r["fp"]["drawCalls"], "lit": px["lit"],
                                                       "od": grp and grp["layers"], "bright": px["brightPct"]}
            return check(f"strip-trail-{be}", ok, method, **r, pixels=px, pixelsReplay=px2, replay=rp)
        guarded("strip-trail", strip_trail)

        # ENG-3：刀光带三连（ribbon.js）
        def strip_ribbon():
            base_img = strip_base(g)
            r = g.ev(JS_STRIP_BLADE)
            px = strip_pixels(g, base_img)
            rp = g.ev(JS_STRIP_BLADE_REPLAY)
            px2 = strip_pixels(g, base_img)
            tr = g.ev(JS_STRIP_BLADE_TIER)
            at, ends, od = r["at"], r["ends"], r["od"]
            grp = od.get("groups", {}).get("blade", {}).get("rasterized") if od.get("available") else None
            # 每刀挥砍收住那一步：12 个采样、(12 − 1) × 8 + 1 列，刀尖与刀根两条边细分后相邻段夹角都 <= 8°
            ends_ok = all(e["samples"] == 12 and e["columns"] == 11 * 8 + 1 and e["subdivisions"] == 8 and e["turnTip"] <= TURN_LIMIT_DEG["high"]
                          and e["turnRoot"] <= TURN_LIMIT_DEG["high"] and e["wraps"] == 0 for e in ends)
            wrap = at["wrap"]
            ok = (ends_ok and r["same"] is True
                  # 1.05 s：第一刀过了寿命已清空不画，第二、三刀与 wrap 在画
                  and at["hit1"]["columns"] == 0 and at["hit1"]["visible"] is False and at["hit2"]["visible"] and at["hit3"]["visible"] and wrap["visible"]
                  # 环形缓冲绕回：容量 6，写了 12 个、覆盖掉 6 个，只剩最新 6 个
                  and wrap["capacity"] == 6 and wrap["samples"] == 6 and wrap["pushes"] == 12 and wrap["dropped"] == 6 and wrap["wraps"] >= 1
                  and wrap["columns"] == 5 * 4 + 1
                  and r["fp"]["meshes"] == 4 and r["fp"]["drawCallsMax"] == 4 and r["fp"]["drawCallsLive"] == 3 and r["fpLive"] == 3
                  and sorted(r["units"]) == ["test.blade.hit2", "test.blade.hit3", "test.blade.wrap"]
                  and r["strips"] == ["hit1:ribbon", "hit2:ribbon", "hit3:ribbon", "wrap:ribbon"] and r["lint"] == ["STRIP_UNLISTED:wrap"]
                  and r["ribbonParts"] == ["hit1", "hit2", "hit3", "wrap"]
                  and grp is not None and grp["layers"] >= 1 and grp["coveredPct"] > 0 and od["unsupported"] == [] and od["units"] >= 3
                  and px["lit"] >= 300 and px["brightPct"] > 0
                  # 重放：同 seed、同步数，几何摘要与画面哈希都一样
                  and all(rp["digests"][n] == at[n]["digest"] for n in ("hit1", "hit2", "hit3", "wrap")) and px2["hash"] == px["hash"]
                  # 降档：细分段数 8 → 3（wrap 4 → 1），几何体立即按新段数重写；回 high 摘要不变
                  and tr["low"]["sub"] == 3 and tr["low"]["wrapSub"] == 1 and tr["low"]["columns"] == (tr["low"]["samples"] - 1) * 3 + 1
                  and tr["low"]["turnTip"] <= TURN_LIMIT_DEG["low"] and tr["high"]["sub"] == 8 and tr["high"]["digest"] == at["hit3"]["digest"]
                  # 播完回池：全部清空、不画
                  and tr["done"]["active"] is False and tr["done"]["cols"] == [0, 0, 0, 0] and tr["done"]["visible"] == [False] * 4)
            STRIP_READINGS.setdefault(be, {})["blade"] = {"ends": [e["digest"] for e in ends], "at": {n: at[n]["digest"] for n in at},
                                                       "columns": {n: at[n]["columns"] for n in at}, "fp": r["fp"]["drawCallsLive"], "lit": px["lit"],
                                                       "od": grp and grp["layers"], "bright": px["brightPct"]}
            return check(f"strip-ribbon-{be}", ok, method, **r, pixels=px, pixelsReplay=px2, replay=rp, tier=tr)
        guarded("strip-ribbon", strip_ribbon)

        # ENG-3：释放后刀光带计数回零、GPU 资源都 dispose
        def strip_release():
            r = g.ev(JS_STRIP_RELEASE)
            # WebGL2 尾迹批的 PBO 贴图（three 编译着色器时建）也要释放（ENG-3-FIX）；WebGPU 没有这张贴图
            ok = (r["before"] == r["registered"] == 4 and r["after"] == 0 and r["geo"] == 4 and r["mat"] == 4 and r["trailGeo"] == 1 and r["trailMat"] == 1
                  and r["trailPboHad"] == (1 if r["backend"] == "webgl" else 0) and r["trailPbo"] == r["trailPboHad"]
                  and r["geometriesAfter"] <= r["geometriesBefore"] - 5 and r["reinit"] == 4)
            return check(f"strip-release-{be}", ok, method, **r)
        guarded("strip-release", strip_release)

        # ENG-3-FIX 第 1、2 条：顿帧冻结
        def strip_hitstop():
            r = g.ev(JS_STRIP_HITSTOP)
            b, du, af = r["before"], r["during"], r["after"]
            ok = (b["ribbon"]["samples"] >= 3 and b["trail"]["particles"] == 6 and 3 <= max(b["trail"]["lens"]) < 15
                  # 顿帧 6 步：刀光带不写点、不重建、时钟不走；尾迹带不记点、不缩尾（带长、记录点、摘要都不变）
                  and du == b
                  # 恢复后下一步：刀光带只多一个采样（不补插顿帧那几步），尾迹每颗多一个点
                  and af["ribbon"]["pushes"] == b["ribbon"]["pushes"] + 1 and af["ribbon"]["samples"] == b["ribbon"]["samples"] + 1
                  and abs(af["ribbon"]["now"] - b["ribbon"]["now"] - 1 / 60) < 1e-6
                  and af["trail"]["lens"] == [n + 1 for n in b["trail"]["lens"]])
            return check(f"strip-hitstop-{be}", ok, method, **r)
        guarded("strip-hitstop", strip_hitstop)

        # ENG-3-FIX 第 2 条：预热时尾迹批真画
        def strip_warmup():
            r = g.ev(JS_STRIP_WARMUP)
            seen, af = r["seen"], r["after"]
            ok = (len(seen) >= 3 and all(x["visible"] is True and x["drawRange"] > 0 and x["recs"] >= 2 and all(x["ribbons"]) for x in seen)
                  and r["drawn"] >= len(seen)
                  # 预热完：批不画、刀光带清空；之后正常出场不带预热记的点（6 颗、每颗 2 步 2 个点）
                  and af["visible"] is False and af["drawRange"] == 0 and af["ribbons"] == [False] * 4
                  and r["fresh"]["particles"] == 6 and r["fresh"]["lens"] == [2] * 6 and r["fresh"]["drawRange"] == 6 * 2 * 6)
            return check(f"strip-warmup-{be}", ok, method, **r)
        guarded("strip-warmup", strip_warmup)

        # ENG-3-FIX 第 5 条：尾迹带降档
        def strip_trail_tier():
            base_img = strip_base(g)
            tiers, px = {}, {}
            for t in ("high", "med", "low"):
                tiers[t] = g.ev(JS_STRIP_TRAIL_TIER, t)
                px[t] = strip_pixels(g, base_img)
            mid = g.ev(JS_STRIP_TRAIL_TIER_MID)
            g.ev("async () => { __g.setTier('high'); __g.director().reset(1); await __g.nextFrames(2); }")
            want_n = {"high": 6, "med": round(6 * 0.6), "low": round(6 * 0.3)}
            ok = (all(tiers[t]["tier"] == t and tiers[t]["particles"] == want_n[t] and tiers[t]["segments"] == 15 and tiers[t]["maxLen"] == 15
                      and tiers[t]["points"] == want_n[t] * 15 and tiers[t]["drawRange"] == tiers[t]["points"] * 6 and tiers[t]["visible"] is True
                      and tiers[t]["drawCalls"] == 1 for t in tiers)
                  and px["high"]["lit"] > px["med"]["lit"] > px["low"]["lit"] >= 20
                  # 中途切到 low：已经在飞的带子照常长（每颗 +3 个点），不清空、不断
                  and mid["particlesLow"] == 6 and mid["afterLow"] == [n + 3 for n in mid["before"]])
            return check(f"strip-trail-tier-{be}", ok, method, tiers=tiers, pixels=px, midSwitch=mid)
        guarded("strip-trail-tier", strip_trail_tier)

        # ENG-3-FIX 第 5 条：刀光带贴图 + UV 滚动
        def strip_uv():
            base_img = strip_base(g)
            st = g.ev(JS_STRIP_UV)
            shots = {}
            try:
                for k in ("plain", "still", "scroll", "wrap"):
                    g.ev(JS_STRIP_UV_SHOW, k)
                    shots[k] = canvas_image(g.page)
            finally:
                end = g.ev(JS_STRIP_UV_END)
            lit = {k: img_diff(im, base_img) for k, im in shots.items()}
            diff = {"plain-still": img_diff(shots["plain"], shots["still"], 24), "still-scroll": img_diff(shots["still"], shots["scroll"], 24),
                    "still-wrap": img_diff(shots["still"], shots["wrap"], 24)}
            ok = (len({x["digest"] for x in st.values()}) == 1 and all(x["visible"] and x["samples"] == 10 for x in st.values())
                  and lit["plain"] >= 3000 and min(lit.values()) >= 1000
                  # 贴图真采样（同一几何体有贴图和没贴图大片不同）、滚动真生效（同一时刻滚和不滚大片不同）、
                  # 滚过整一圈与不滚一样（repeat 包裹 + u = age × uvRepeat + uvScroll × now 的式子对）
                  and diff["plain-still"] >= 0.3 * lit["plain"] and diff["still-scroll"] >= 0.2 * lit["still"] and diff["still-wrap"] <= 0.002 * lit["still"]
                  and end["after"] == end["n0"])
            return check(f"strip-uv-{be}", ok, method, ribbons=st, lit=lit, diff=diff, release=end)
        guarded("strip-uv", strip_uv)

        # ENG-3-FIX 第 4 条：异步读回挂着时的深度拷贝
        def readback_blit():
            r = g.ev(JS_READBACK_RACE)
            ok = (r["soft"] is True and r["targetKept"] == [True] * 6 and r["glError"] == 0
                  and len(set(r["rows"])) == 1 and r["rows"][0] in ("top-first", "bottom-first"))
            return check(f"readback-depth-blit-{be}", ok, method, **r)
        guarded("readback-depth-blit", readback_blit)

        # 条带检查跑在原页面、原顺序里（前面一串检查之后第一次建 OverdrawMeter）：console 仍要 0 条
        if want("strip-console"):
            results.append(check(f"strip-console-{be}", not g.log.snapshot(), method, console=g.log.snapshot()[:5]))


        for kind in ("tier", "pipeline", "director"):
            def soak(kind=kind):
                r = g.ev(JS_SOAK, kind)
                b, a = r["base"], r["after"]
                dbytes = (a["texturesSize"] - b["texturesSize"]) / max(1, b["texturesSize"])
                ok = (a["textures"] == b["textures"] and abs(dbytes) <= LEAK_BYTES_TOL and a["renderTargets"] == b["renderTargets"]
                      and a["geometries"] <= b["geometries"])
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
        w = Game(browser, base, be, fresh=True)  # 每次全新用户目录：前面检查编译过的着色器不能帮它预热
        try:
            w.open("post=vfx&autofire=1")
            w.page.wait_for_timeout(2500)
            log = w.ev("() => __g.frameLog.slice()")
            mx = max(log) if log else None
            ok = mx is not None and mx <= MAX_FRAME_AFTER_WARMUP_MS and len(log) > 60
            return check(f"warmup-maxframe-{be}", ok, method, profile="fresh-user-data-dir", maxFrameMs=mx, frames=len(log), first10=log[:10],
                         warmupMs=round(w.ev("() => __g.warmupMs"), 1), limitMs=MAX_FRAME_AFTER_WARMUP_MS)
        finally:
            w.close()
    guarded("warmup-maxframe", warm)


def strip_backends() -> dict:
    """ENG-3：两个后端的条带读数对照。几何摘要、列数、draw call 逐值相同（CPU 侧同一份模拟）；
    overdraw 第 N 高层数差 <= 1、亮像素数差 <= 10%、高亮屏占比差 <= 0.1 个百分点（光栅化细节两后端不完全一样）。只跑了一个后端时记 skip。"""
    a, b = STRIP_READINGS.get("webgpu"), STRIP_READINGS.get("webgl")
    method = "Playwright 无头（webgpu 对 webgl）"
    if not a or not b or not all(k in a and k in b for k in ("blade", "trail")):
        return check("strip-backends", None, method, note="两个后端的 strip-trail / strip-ribbon 读数不全，跳过对照")
    rel = lambda x, y: abs(x - y) / max(1, max(x, y))  # noqa: E731
    ba, bb, ta, tb = a["blade"], b["blade"], a["trail"], b["trail"]
    ok = (ba["ends"] == bb["ends"] and ba["at"] == bb["at"] and ba["columns"] == bb["columns"] and ba["fp"] == bb["fp"]
          and ta["digest"] == tb["digest"] and ta["points"] == tb["points"] and ta["fp"] == tb["fp"]
          and ba["od"] is not None and bb["od"] is not None and abs(ba["od"] - bb["od"]) <= 1
          and ta["od"] is not None and tb["od"] is not None and abs(ta["od"] - tb["od"]) <= 1
          and rel(ba["lit"], bb["lit"]) <= 0.10 and rel(ta["lit"], tb["lit"]) <= 0.10
          and abs(ba["bright"] - bb["bright"]) <= 0.1 and abs(ta["bright"] - tb["bright"]) <= 0.1)
    return check("strip-backends", ok, method, webgpu=a, webgl=b)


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
    if not only or only & {"strip-backends", "strip-ribbon", "strip-trail"}:
        results.append(strip_backends())
    statuses = [r["status"] for r in results]
    out["summary"] = {s: statuses.count(s) for s in ("pass", "fail", "skip")}
    print(json.dumps(out, ensure_ascii=False, indent=1))
    return 1 if "fail" in statuses or not results else 0


if __name__ == "__main__":
    sys.exit(main())
