# VFXDirector 设计与接口

实现：[../examples/threejs/director.js](../examples/threejs/director.js)（`VFXDirector`、`VFXInstance`、`VFXHandle`、`LightHandle`），纯逻辑在 [../examples/threejs/director-core.js](../examples/threejs/director-core.js)，随机流在 [../examples/threejs/rng.js](../examples/threejs/rng.js)，自动调速在 [../examples/threejs/governor.js](../examples/threejs/governor.js)。
以实现为准；设计书草案里没实现的项列在第 9 节。出处（纯文本）：仓库 `source-notes/p2-notes.md` §2、§4、§6、§7。

## 1 Director 公开接口

| 方法 | 作用 |
|---|---|
| `new VFXDirector(renderer, scene, camera, opts)` | 见第 2 节默认值 |
| `register(def)` / `preload(id, n)` | 注册工厂（不注册实例）；预建实例进池 |
| `usePipeline(pipe)` | 接法 c：给特效材质挂 MRT；在 `warmup` 之前调，重建管线后再调 |
| `await warmup(renderOnce, onProgress)` | 每预设建 `preload` 个实例、全挂上、各发 1 颗 → 调用方渲一帧 → 等 GPU 做完 → 再渲 2 帧 → 回池 |
| `reset(seed)` | 全部回池、时间归零、重设种子 |
| `spawn(id, params)` → `VFXHandle` | 满额淘汰最旧的低优先级实例；档位不允许或满额返回被拒句柄（`on / stop / kill` 都是空操作） |
| `tick(dt)` / `advance(n)` / `step()` | 实时按固定步累加；取证按固定步走 n 步 |
| `beforeRender({ frameKey })` | 每帧渲染前必调：同步批材质、贴深度载体、推进压暗显示值 |
| `emitHit(inst, { point, power, index, role, dir, shake, hitStop })` | 发命中事件（第 4 节） |
| `requestFlash(k)` / `requestPulse(Δ)` / `requestChroma(s, sec)` / `requestDim(a, { attack, hold, release })` | 安全闸，返回放行量（第 7 节） |
| `light({ position, color, intensity, rise, decay, distance, follow, env })` → `LightHandle`；`releaseLight(h)` | 瞬时光池，缺省 2 盏，灯被抢后旧句柄 `active = false` |
| `setTier(t)` / `setSafety({ reducedFlash, reducedMotion })` / `setHitStop(on)` | 档位、安全、顿帧分层 |
| `on(type, cb)` | 事件：`hit`、`spawn`、`tier`、`reset` |
| `stats()` / `footprint(id)` / `layerManifest(id)` / `strips(id)` / `textures(id)` | 读数与预算导出 |
| `setMainTarget(rt \| MAIN_CANVAS \| null)` | 主视图不是第一次主相机渲染时显式指定 |
| `dispose()` | 第 8 节 |

`stats()` 返回 `{ activeInstances, particles, peakParticles, batches, overflow, rejected, rejectedByTier, evicted, coldCreates, flashes1s, flashesDenied, lightsBusy, tier, auto, backend, time, steps }`。

## 2 构造参数默认值（`DIRECTOR_DEFAULTS`）

| 参数 | 默认 | 说明 |
|---|---|---|
| `tier` | `'high'` | `'auto'` 要显式传；调速器按墙钟采样（`opts.clock`，缺省 `performance.now()`） |
| `seed` | 1 | 系统种子 |
| `maxActive` | 128 | PC 128 / 移动建议 32 |
| `fixedStep` / `maxDt` / `maxDebt` | 1/60 / 0.05 / 0.25 s | 10 fps 的游戏传 `maxDt: 0.1` |
| `lights` | 2 | 瞬时光池大小 |
| `globalParticles` | high 10000 / med 7500 / low 5000 | 触顶时按总量压发射率 |
| `ambientHitStopScale` / `reducedMotionShake` | 0.05 / 0.25 | 顿帧时环境时钟倍率；减动时 `hit.shake` 倍率 |
| `worldScale` | 1 | 1 = 米；厘米制游戏给 100 |
| `quarksTarget` | `'desktop'` | quarks 性能档在构造时定，`setTier` 不再换 |

## 3 预设定义与实例

定义字段：`id`、`factory`、`priority`（`PRIORITY`：ambient 0 / status 1 / projectile 2 / hit 3）、`tierMask`、`maxPool`（缺省 8）、`preload`（缺省 1）、`budget.maxParticles`、`timeline { first, last, end }`、`flashes`（秒）、`hitstop`、`children`、`layerList`、`layerLint`。

摘自 `examples/threejs/recipes/T1-blade-slash.js` 的 `bladeSlashDef`（略去一行注释）：

```js
return {
	id, priority: PRIORITY.hit, maxPool, preload,
	children: { smash }, // 终结击的子特效（M11 Smash）：预热时检查注册了没有；spawn 参数 smash: null = 不出
	layerList: SLASH_LAYER_LIST,
	layerLint: { dark: false },
	budget: { maxParticles: 40 },
	timeline: { first: SLASH.windup * SLASH.glint.at, last: SLASH.windup + SLASH.sweep, end: SLASH.windup + SLASH.sweep + SLASH.layers.body.life * SLASH.roles.final.life },
	flashes: [ SLASH.windup + 0.05 ],
	hitstop: { core: 'realtime', sparks: 'freeze', ambient: 0.05 },
	factory: ( director, def ) => new BladeSlashInstance( director, def )
};
```

实例继承 `VFXInstance`，实现 `start(params)`、`update(dt) → 还活着吗`、`onTier(t)`、`onHide()`，跟随特殊的覆写 `onFollow(p)`。
挂载：`addSystem(ps, { layer, baseRate | baseBurst, sortEvery, spacing, bursts, onDeath, onFloor, rateCurve })`、`addMesh(mesh, emissiveWeight)`、`addInstanced(geo, mat, n)`、`addDistortion(mesh)`；动作：`fire(entry)`、`emitSweep(entry, { points, count, duration })`、`breakTrail(entry)`、`child(name, params)`。
句柄 `VFXHandle`：`on('release'|'hit'|'end', cb)`、`stop({ fade })`、`kill()`、`setTransform(position, quaternion)`、`active`、`done`。每次 `spawn` 发新句柄，实例复用后旧句柄的 `kill()` 不碰新特效。

spawn 里 Director 自己处理的参数：`position`、`scale`（× `worldScale`）、`follow`（Object3D、`(out) => void` 或 `{ getPosition(out) }`）、`children` 覆盖（`null` = 不生成）；其余参数（`floorY`、`power`、C02 的 `from / to` 等）原样交给配方的 `start(params)`。

## 4 命中事件契约

`hit { point, power, index, role, dir, shake, hitStop, t, source }`。`role` 常用 first / link / final / tick，配方也可自定（D4 用 block / perfect，D5 用 slam，D7 用 dash）。
不传 `dir` 时事件里是零向量；减动模式下 `shake` 已乘 0.25。伤害、音效、击退、顿帧、震屏挂在 `director.on('hit')` 或句柄的 `on('hit')` 上，`shake / hitStop` 只是建议值，执行归 game-hit-feel-add。

## 5 池与优先级

每预设一个实例池（`maxPool`），全局 `maxActive`。满额时淘汰最旧的低优先级实例，命中类不被拒；`tierMask` 不含当前档的直接拒（`rejectedByTier` 计数）。
休眠实例留在场景里隐藏，不移出（见第 6 节）。`stats().overflow` 记的是「到达粒子上限的步数」，纯爆发预设打满上限也会计数。

## 6 three.quarks 的坑与对策

| 坑 | 证据 | 对策（实现状态） |
|---|---|---|
| `maxParticle` 是静默失效的参数 | 冒烟 S8：传 10，1 s 后 501 颗 | 定义里 `budget.maxParticles` + 全局上限，Director 压发射率（已实现） |
| 祖先不是 Scene 时自动 `dispose()` | 冒烟 S8：移出一帧即自毁，移回不再更新 | 实例回池只隐藏，不移出场景（已实现） |
| `visible = false` 不省模拟 | quarks `BaseBatchedRenderer` | 不需要连贯的实例停发射或回池 |
| 没有视锥剔除和距离 LOD | quarks `VFXBatch` | 未实现：`def.lod` 留给下一步；网格还关了视锥裁剪 |
| 批内不排序 | G3 §1.1 | 实例内 `sortEvery` 按距离排；跨实例按 `renderOrder` 固定分层（`shade-core.js` 的 `RENDER_ORDER`） |
| 约 80 处 `Math.random`，不能注入种子 | G3 §1.1 | 每个实例的 `start / update` 与它的粒子更新包在自己的派生流里（已实现） |
| 自定义 TSL 不会带进粒子材质 | quarks `ParticleNodeMaterials` | K01 `shade`：按规格派生材质子类，Director 每帧按规格键重挂 `colorNode`；年龄与种子编码进 `uvTile`（已实现） |
| burst 的 `cycle / interval` 不执行 | G3 §5 | `addSystem` 的 `bursts: [[t, count], …]`（已实现） |
| 子发射每次 `new Matrix4()` | quarks `EmitSubParticleSystem` | `onDeath / onFloor` 由 Director 排事件，`cap` 封顶（已实现） |
| 拖尾不支持软粒子 | quarks `WebGPUBatches` | 拖尾贴地时用淡入；low 档接受硬边 |

## 7 rng_vfx、时间与顿帧

- CPU 流 mulberry32；派生 `deriveSeed(seed, id, 出生序号)`（FNV-1a），随机性只取决于「谁、第几个」。旁边多放一个特效不改变别的特效（D1 实测摘要都是 `222913bd`）；例外是全局粒子上限触顶时按总量压发射率。
- quarks 执行期间临时替换 `Math.random`；建对象（`generateUUID` 会吃随机数）包在 `withNativeRandom` 里。摘自 `examples/threejs/rng.js`（删去空行）：

```js
export function withVfxRng( rng, fn ) {
	const replacement = typeof rng === 'function' ? rng : rng.next;
	const saved = Math.random;
	Math.random = replacement;
	try {
		return fn();
	} finally {
		Math.random = saved;
	}
}
```

- 复现口径：同 seed、同后端、同定义、同时间步才保证可复现；GPU compute 不保证跨设备一致。玩法随机数一律不碰。
- 时间：固定步 1/60，`dt` 夹到 ≤ `maxDt`，欠账上限 0.25 s。`update(dt)` 收到分层对象 `{ core, sparks, ambient }`：`setHitStop(true)` 期间 core 照走、sparks = 0（火花、碎块冻结后一起飞出）、ambient × 0.05。

## 8 安全闸与档位

- `requestFlash(k)`：1 秒滑窗 ≤ 3 次，第 4 次起返回 0；减闪封顶 0.15。
- `requestPulse(Δ)`：全屏弱提亮，Δ 夹到 0.08、每秒 ≤ 3 次、减闪返回 0。
- `requestChroma(s, sec)`：强度 ≤ 0.6、时长 ≤ 0.15 s；low 档与减动返回 0。
- `requestDim(a, …)`：上限 0.35，渐入渐出至少 0.4 s；`dimValue()` 是全局唯一的显示值。
- `setTier`：发射乘子 `TIER_MULT` high 1 / med 0.6 / low 0.3；med / low 关软粒子（不拷深度）；刀光带细分 8 / 5 / 3；不重建批。`'auto'` 交给 `TierGovernor`（帧预算 1/58 s，EMA 持续 1 s 高于 1.2 倍、或 2 s 里超过 4% 的帧掉 vsync 就降档；持续 3 s 低于 1.05 倍升档；切换后冷却 2 s）。
- `dispose()`：停全部、回池 → 释放实例几何与材质 → quarks 批 → 尾迹 PBO 贴图 → 光池 → 深度载体与深度贴图。`textures.js` 的程序贴图是模块级共用缓存，不释放。

## 9 还没实现（不要写成已有）

`def.lod`、`pool: 'shared'`、spawn 的 `quaternion / seed / element / tint`（朝向先用 `handle.setTransform`）、默认 tier `'auto'`、`disposeTextureCache()`、跨实例深度排序、不平地面贴花。
「元素 × 招式」：色表在 [../examples/threejs/palette.js](../examples/threejs/palette.js)（`PALETTE`、`elementRamp`、`deriveSlots`），按元素查表在配方里做；Director 级的元素参数还没有。

## 10 面片流体核心（`fluid/`）与硬契约（v1.1）

代码位于 `examples/threejs/fluid/`（真源 `code/threejs/fluid/`）：`fluid-core.js`（纯函数、`FluidSimBase`、pass 登记表 `fluidRegistry`、`PlumeTracker`、`fluidFallback`）、`fluid-cpu.js` / `fluid-cpu-sim.js`（CPU 后端）、`fluid-passes.js` / `fluid-sim.js`（GPU 后端 `createFluidSim`、`detectHalfFloat`）、`fluid-material.js`（`fluidFireMaterials`、`smokeShade`、`fluidDustMaterial`、`fluidDebugMaterial`）、`fluid-billboard.js`（`FluidSlab`）。

1. **创建与名额**：`createFluidSim(renderer, { size, anchor, mode, channels, tier, director, priority, maxPool, regrant, statics, boundary, exit, frame, reaction, uploads, high, med, low })`。显式写 `maxPool`；运行前 `acquire() → { ok, reason, jacobi }`，返回 `ok: false` 时走配方退路（如图集冲击）；回收调 `release()`。
2. **朝向与显示**：`FluidSlab(sim, { mode: 'yaw' | 'velocity' | 'fixed' | 'ground', anchor, plume, cap })`。火/烟双网格用核心 `fluidFireMaterials(sim, { hdrMax, gain, groundY })`；先 `slab.setMaterials(...)` 再 `addMesh`（挂 MRT）。运行中切 `?view=sim` 只走 `slab.swapMaterial(mesh, next)`，严禁直赋 `.material =`。
3. **每帧驱动**：`setAmbient(A)` → `setFrameMotion(v)`（配 `frame: { gain, carry, relMax }`）→ `slab.orient(camera, dt)`（`velocity` 模式由 `velocityBasis` 处理迎面 `|v⊥|/|v|` 缩短）→ `sim.setSources(...)` → `sim.step(dt)`。`low` 档 GPU 30 Hz 由核心两步插值（`mixWeight 0.25 / 0.75`）。
4. **换档**：`onTier(tier)` 只调 `const res = sim.setTier(tier)` 并消费 `{ ok, reason, restarted }` 切 `visible`；`regrant: 'never'` 用于短命火球/爆燃，`'restart'` 用于常驻火焰，`tier-off` 时软形状退路接手。
5. **交接与反应钩子**：跨面片交接在命中同一步先 `head.release()` 再 `blast.acquire()`，随后 `blast.copyFrom(head, { map: 'world' })`（含面内旋转与速度换基）。`reaction = { tsl, cpu }` 在状态平流后注入泡沫（`foamReaction`）、电离转烟（`ionReaction`）或扬尘（`dustLiftReaction`）；`cpu` 半边放无 three 依赖的 `*-core.js`。
6. **出口与世界系接力**：开边界配 `exit: { band, rate, noise }` 防硬切；`plume` 开启后只从 `slab.plume.exits()` 生成世界系烟团，颜色用 `smokeShade`（普通混合）。
7. **纯显示开关**：`?layers=` / `?handoff=0` 只改网格与发射器 `visible`、光强和扭曲开关，严禁停止发射（会改变 `inst.rng` 随机流）。

## 11 接进自己项目前先配好：模块名映射与贴图

**模块名映射**。示例只用裸模块名导入，页面里要有 importmap（版本锁 `three@0.187.0`、`three.quarks@0.18.0`、`quarks.core@0.18.0`，尖括号换成各包在项目里的地址）：

```html
<script type="importmap">
{ "imports": {
  "three": "<three>/build/three.webgpu.js",
  "three/webgpu": "<three>/build/three.webgpu.js",
  "three/tsl": "<three>/build/three.tsl.js",
  "three/addons/": "<three>/examples/jsm/",
  "three.quarks": "<three.quarks>/dist/three.quarks.esm.js",
  "three.quarks/webgpu": "<three.quarks>/dist/three.quarks.webgpu.esm.js",
  "quarks.core": "<quarks.core>/dist/quarks.core.esm.js"
} }
</script>
```

`three` 与 `three/webgpu` 必须指向同一个文件，否则页面里会有两份 three，类型判断全部失效。

**贴图**。11 个配方要贴图：C01b、C02b、C07、C13、M01、M03、M08、M10、M12、M13、T1（其余不用）。贴图不随技能分发（约 1.6 MB），从公开仓只取那一个目录：

```bash
git clone --depth 1 --filter=blob:none --sparse https://github.com/chaojijunquan/game-vfx-guide out/vfx-src
git -C out/vfx-src sparse-checkout set demo/assets/vfx-tex
```

把 `out/vfx-src/demo/assets/vfx-tex/` 拷进项目的静态资源目录，在 `register` 与 `warmup` 之前 `await loadAtlasSet('<那个目录的网址>/', { tier })`。没加载就用这些配方，会报「atlas：贴图还没加载」。取不到贴图时改用程序版：C01、C02、M11、M15。
