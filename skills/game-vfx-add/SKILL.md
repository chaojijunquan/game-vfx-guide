---
name: game-vfx-add
description: >-
  给 three.js r187（WebGPURenderer + TSL，自动回退 WebGL2）3D 游戏接入特效：先查现成库，再接入，再自写。
  统一入口 VFXDirector.spawn(id, params)，含对象池、命中事件 hit、按实例派生的 rng_vfx、三档发射乘子、闪光限流与全屏弱提亮守卫；
  按收益分 5 步接入粒子池、刀光尾迹带、TSL 材质、后处理（选择性 bloom、色差、屏幕冲击波、扭曲）、贴花与瞬时光源，附像素管线和 WebGL 生态对照。
  写代码用本技能；定方案归 game-vfx-brief，定预算归 game-vfx-budget，取证打分归 game-vfx-eval；
  顿帧震屏闪白时序归 game-hit-feel-add，2D 像素刀光与招式特效归 game-action-*，回合制战斗特效归 game-turnbased-vfx，
  UI 动效归 game-ui-add，试玩总评里的特效与光敏项归 game-playtest-eval。
---

# 3D 游戏特效接入（three.js）

目标：按任务卡施工。所有特效从 `VFXDirector.spawn` 进，所有玩法反应（伤害、音效、震屏、顿帧）挂在 `hit` 事件上，不挂计时器。

## 按需读

- 先找现成：[references/find-existing-catalog.md](references/find-existing-catalog.md)（仓、协议、three 版本、怎么接）
- Director 接口、池、随机流、quarks 坑：[references/director-design.md](references/director-design.md)
- 面片流体核心（`fluid/`）与 7 个流体配方（F01–F07 + C08，D9–D13）：[references/director-design.md](references/director-design.md) §10、[references/recipes-combat.md](references/recipes-combat.md) §7、[references/recipes-body-world.md](references/recipes-body-world.md) §7
- 配方：战斗 N1 N2 N3 N7 N12 [references/recipes-combat.md](references/recipes-combat.md)；身体与世界 N4 N6 N8 N9 N11 N13 N14 N15 [references/recipes-body-world.md](references/recipes-body-world.md)；刀光与残影 N5 N10 [references/trails-and-slash.md](references/trails-and-slash.md)
- 后处理与三种接法：[references/post-pipeline.md](references/post-pipeline.md)；像素风 S1 与 S9：[references/pixel-pipeline.md](references/pixel-pipeline.md)
- 还在用 WebGLRenderer：[references/webgl-ecosystem.md](references/webgl-ecosystem.md)
- 参考实现（可直接拷进项目）：[examples/threejs/](examples/threejs/director.js)，配方在 [examples/threejs/recipes/](examples/threejs/recipes/K01-quarks.js)

## 步骤

1. **先找现成**：按任务卡的 N 查目录，每个特效定「直接接入 / 借代码改写 / 只借思路 / 自写」。
   完成标准：每个特效写明来源仓、协议、three 版本兼容结论；无协议仓零代码。
2. **搭 VFXDirector**：拷 `examples/threejs/` 进项目，importmap 映射 7 个裸模块名；`new VFXDirector` → `register` → `usePipeline`（接法 c）→ `await warmup(render)` → `reset(seed)` → 每帧 `tick(dt)` + `beforeRender()` + 渲染 → `on('hit')`。
   完成标准：warmup 后首次 spawn 最长帧 ≤ 1 帧量级（实测 17 ms）；同 seed 同 dt 序列跑两次，`stats()` 与画面哈希一致；console 0 条 error。
3. **按收益 5 步接入**，每步做完跑一次自检：
   ① 粒子池：K01 `rateSystem / burstSystem` 经 `addSystem` 挂上，定义里给 `budget.maxParticles`；`stats().overflow` 可读。
   ② 刀光与尾迹：刀光用 `BladeRibbon` + `swingSampler`，尾迹用 `trailSystem`；只在攻击窗口采样，传 `dt.sparks`。
   ③ TSL 材质：M01 溶解（写 `maskNode`，阴影同步镂空）、M03 护盾、M10 冰冻、M06 / M17 描边与轮廓光。
   ④ 后处理：`buildPipeline(renderer, scene, camera, { bloom: {}, ca, distortion, screenWave, vignette })`，bloom 阈值 ≥ 0.6（低于会抛错）。
   ⑤ 贴花与光源：M15 焦痕 / 三层裂纹贴花；瞬时光走 `director.light()` 光池（缺省 2 盏），常驻光用固定光池，不扩容。
   ⑥ 面片流体：`createFluidSim` + `FluidSlab`（`yaw` / `velocity` / `ground`），显式 `maxPool`；`acquire() → { ok }` 失败走图集退路，跨面片交接用 `copyFrom(head, { map: 'world' })`，`reaction = { tsl, cpu }` 写泡沫/电离/扬尘，尾端烟只从 `slab.plume.exits()` 出生并用 `smokeShade`。
4. **安全与降档**：游戏读 `prefers-reduced-motion` 和设置项，调 `setSafety({ reducedFlash, reducedMotion })`（Director 不自动跟随）；局部闪光走 `requestFlash`，整屏提亮只走 `requestPulse`，压暗只走 `requestDim`；`setTier('low'|'med'|'high'|'auto')`。
   完成标准：减闪下 `requestFlash` 放行 ≤ 0.15、`requestPulse` 返回 0；1 秒内第 4 次闪光返回 0；low 档粒子约为 high 的 30%（D1 实测 209 / 124 / 65）。
5. **导出交接物**：用 `stats()`、`footprint(id)`、`layerManifest(id)`、`textures(id)` 拼预算 JSON，逐帧导出 `{ t_ms, draw_calls, frame_ms, particles }` 作探针 JSON。
   完成标准：预算 JSON 交 game-vfx-budget 的 `vfx_budget_check.py --input` 读入，探针 JSON 交 game-vfx-eval 的 `vfx_probe.py --stats` 读入，退出码都不是 2。

## 硬护栏

- 不用 `ShaderMaterial`、`onBeforeCompile`、`EffectComposer`：WebGPURenderer（含 WebGL2 回退）渲染不了。
- 不把 quarks 发射器移出场景（会自毁）；休眠实例留在场景里隐藏。
- 只用 `rng_vfx`（Director 按实例派生），不碰玩法随机数。
- 不做全屏闪白和整帧反色；整屏提亮 Δ < 0.10、每秒 ≤ 3 次、减闪模式关闭，三条同时满足（Director 再夹到 0.08）。
- 不定义顿帧、震屏时长：只在 `hit` 里给建议值，执行归 game-hit-feel-add。
- 光源数量固定；施法时不新建着色器程序，实例靠 `preload` 和 `warmup` 预建。
- 设计书里写过但没实现的不当成已有：`def.lod`、`pool: 'shared'`、spawn 的 `seed / element / tint / quaternion`、默认 tier 'auto'、`post.js` 的 `pixel / retro / outline / afterImage` 开关。
- 流体先设材质再 `addMesh`，运行中换材质只走 `slab.swapMaterial`；`onTier` 仅调 `sim.setTier` 并消费 `{ ok, reason, restarted }`；`?layers=` / `?handoff=0` 只改 `visible` 与光强，不改发射与 `rng_vfx`。

## 交回

改动文件清单；Director 构造参数与注册表（id、priority、tierMask、maxPool、children）；选用的接法 a / b / c；预算 JSON 与探针 JSON 路径；自检命令、退出码与截图路径；未做项与原因。
