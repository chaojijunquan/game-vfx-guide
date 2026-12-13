# 刀光、尾迹与残影：N5 · N10

实现：刀光带 [../examples/threejs/ribbon.js](../examples/threejs/ribbon.js)（`BladeRibbon`），纯函数 [../examples/threejs/strip-core.js](../examples/threejs/strip-core.js)（`swingSampler`、`EASES`、`TrailShape`），尾迹带在 [../examples/threejs/recipes/K01-quarks.js](../examples/threejs/recipes/K01-quarks.js)（`trailSystem`），三层刀光配方 [../examples/threejs/recipes/T1-blade-slash.js](../examples/threejs/recipes/T1-blade-slash.js)（参数在 `slash-core.js` 的 `SLASH`）。
出处（纯文本）：仓库 `source-notes/p2-notes.md` §10、§11、§16；`demo/engine/demos/d2.budget.json`、`d7.budget.json`。

## 1 怎么选

| 编号 | 方案 | 后端 | 用在 | 本仓 |
|---|---|---|---|---|
| T1 / T1+ | 双点刀光带：每个固定步采刀根、刀尖两点进环形缓冲，向心 Catmull-Rom 细分 | 两后端 | N5 刀光首选 | `BladeRibbon` |
| T2 | `Line2` + `Line2NodeMaterial`，屏幕空间恒定像素宽 | 两后端 | 弹道、激光、锁定线、N8 引导线 | D8 引导线（M14） |
| T3 | quarks trail 渲染模式，粒子各拖一条 | 两后端 | 魔法弹尾迹、火花拖尾 | `trailSystem` |
| T4 | compute 把顶点写进 `StorageBufferAttribute` | 只 WebGPU（冒烟实测 WebGL2 读回错误） | 上千条弹幕尾巴 | 未做 |
| T5 | `afterImage` 全屏余像 | 两后端 | 只对角色层 | `post.js` 的 `afterImage` 未实现 |
| T6 | 网格残影 3–5 个 | 两后端 | 冲刺、闪避 | D7 用像素版 X08 |

`ShaderMaterial` 写的 MeshLine、drei `<Trail>`、TrailRendererJS 在 WebGPURenderer 下不能用，见 webgl-ecosystem.md。

## 2 刀光带接口（`BladeRibbon`）

- 选项：`capacity`（采样数）、`life`、`subdivisions`（数或 `{ high, med, low }`，缺省 8 / 5 / 3）、`color / tailColor / intensity`、`alpha / width`（按年龄比例的折线）、`narrowTo`（收窄锚点，0 刀根 … 1 刀尖）、`edge`、`map / uvRepeat / uvScroll`、`blending`（`additive` / `premult`）、`space`（`world` / `local`）、`renderOrder`。
- 方法：`update(dt, root, tip)`、`reset()`、`warm()`、`setTier(t)`、`stats()`、`digest()`。少于两列时自己隐藏，不算 draw call。
- 登记：`this.addMesh(ribbon.mesh, 权重)`，Director 负责出场 / 回池清空、预热编译、切档换细分段数；配方不要改 `mesh.visible`。
- 层清单里用 `parts` 认领条带，没认领的 `layerManifest(id).lint` 报 `STRIP_UNLISTED`。
- `swingSampler({ center, normal, zero, from, to, windup, sweep, recover, ease, windupBack, overshoot })`：角度是度，右手定则绕 `normal`；`sample(t, inner, outer, outRoot, outTip)` 返回 `{ phase, angle, sampling }`。采样窗口前后各多一步，带子从 `from` 起、到 `to` 收住；时长为 0 的阶段跳过，不出 NaN。

摘自 `examples/threejs/recipes/T1-blade-slash.js`（三层刀光的构造）：

```js
this.body = new BladeRibbon( { name: 'body', capacity: SLASH_CAPACITY, subdivisions: SLASH_SUBDIVISIONS, life: L.body.life, color: [ 1, 1, 1 ], tailColor: L.body.tail, intensity: L.body.hdr, alpha: 1, width: 1,
	map: atlasTexture( 'slash_body' ), blending: 'premult', occlusion: L.body.occlusion, renderOrder: RENDER_ORDER.body } );
this.inner = hasAtlas( 'slash_glow' ) ? new BladeRibbon( { name: 'inner', capacity: SLASH_CAPACITY, subdivisions: SLASH_SUBDIVISIONS, life: L.inner.life, color: lin( PALETTE.ice.main ), intensity: L.inner.hdr, alpha: 1, width: 1,
	map: atlasTexture( 'slash_glow' ), blending: 'additive', renderOrder: RENDER_ORDER.body + 1 } ) : null;
this.gold = hasAtlas( 'slash_edge' ) ? new BladeRibbon( { name: 'gold', capacity: SLASH_CAPACITY, subdivisions: SLASH_SUBDIVISIONS, life: L.gold.life, color: [ 1, 1, 1 ], intensity: L.gold.hdr, alpha: 1, width: 1,
	map: atlasTexture( 'slash_edge' ), blending: 'additive', renderOrder: RENDER_ORDER.core } ) : null;
this.addMesh( this.body.mesh, L.body.bloom );
if ( this.inner ) this.addMesh( this.inner.mesh, L.inner.bloom );
if ( this.gold ) this.addMesh( this.gold.mesh, L.gold.bloom );
```

## 3 刀光规则

1. **只在攻击窗口采样**：发不发由动作事件驱动；起手、收招不留痕（反例 AP16）。采样 ≥ 60 Hz，固定步写点。
2. **顿帧冻结**：刀光带和驱动它的挥砍时间都传 `dt.sparks`，不传 `dt.core`。`dt = 0` 时 `update` 什么都不做：不写点、不裁尾、淡出也停住。传 `dt.core` 的旧写法，一次 6 步顿帧会让第一刀的采样从 6 个涨到 12 个。
3. **年龄按扫过的弧长记**：outCubic 挥砍头一步就扫过四分之一条弧，按真实时间记会整条同龄；D2 在挥砍段里按弧长分配时钟，挥完和真实时间对齐。
4. **形状两处定**：沿弧粗细靠几何（`slashProfile`：rise 0.24、fall 0.56、两头 `(1 − s²)^1.25`）；随时间消散靠贴图（每行熄灭年龄不同）。点取在圆弧上，两头加密（1° / 4° / 2°），避免带宽变化处出锯齿。
5. **面积与亮度**：宽度只取剑身前 60–100%；单次刀光弧屏占 ≤ 5%；只有中心细线（`gold`）和星芒明显进 bloom。
6. **亮场**：加一圈深色描边，正午的浅天上才分得开。

## 4 D2 三连刀光（T1 T1+ M11 P02）

- 三层：body 预乘 0.8 m、寿命 0.24 s、HDR 1.0；inner 加法 0.5 m、0.18 s、HDR 0.32；gold 加法 0.22 m、0.13 s、HDR 2.6。节奏：起手 0.12 s、挥砍 0.18 s、190°、延尾 0.08 s。
- 每刀倍率（`SLASH.roles`）：寿命 0.9 / 1.0 / 1.05，火花 0.6 / 0.8 / 1.6；final 另出 M11 Smash 与色差脉冲 0.4、0.12 s（low 与减动不发）。
- 读数（返修后）：单刀屏占 first / link / final = 1.98 / 2.46 / 4.07%（high）；高亮峰值 2.21%；闪光在 167 / 433 / 850 ms，1 s 窗口 3 次；overdraw 4 / 4 / 3；draw call 8 / 8 / 4；粒子 29 / 17 / 9；贴图 1561 / 409 / 344 KB；刀身带 679 列、相邻段夹角最大 1.76°。
- low 档只画 body 一层：加回 inner 后两刀交叠处 overdraw 到 4，超过上限 3。

## 5 尾迹带（`trailSystem`）

- 参数同 `rateSystem / burstSystem`，另收 `length`（`{ seconds }` 按 60 Hz 换段数，或 `{ segments }`，缺省 0.25 s）、`width / alpha`（沿带长倍率，头 0 → 尾 1）、`burst`。不收 `streak / tiles / shade / frameOverLife`。一个尾迹系统一个批。
- 顿帧时 sparks 层的尾迹系统不调 `ps.update`（否则同一位置记满 15 个点）；空批由 Director 关掉，避免「Draw with a vertex count of 0」警告。
- 降档：颗数随 `TIER_MULT` 减（实测 6 / 4 / 2），带长段数不变。
- 已知不足：粒子死后收尾段宽度停在死的那一刻；带子总是朝向相机，不按刀面定向。

## 6 N10 冲刺残影（D7，X08 + X09）

- 冲刺 5 步（30 fps）、每步记一个残影，最多 7 个（low 3），寿命 0.16 s，强度 `0.5 × (1 − age / 0.16)`。
- 残影用 X04 抖动不透明（Bayer 点亮占比，嵌套阈值，叠起来亮度不累加），不用加法发光：加法残影每个亮起、淡出都是整片同向翻转，近景暗场冲刺段读到 2 次闪光；改后翻转块数 145 / 141 → 36 / 28（门槛 63）。
- 新月刀光 sweep 0.06 / hold 0.06 / trail 0.24 s，宽 `W·sin(π v^2.2)^0.6`；trail 段降档从尾往头推，不让整条弧同一帧一起暗。
- 读数（`d7.budget.json`）：粒子 0、draw call 6、贴图 0、时长 1050 ms、闪光 1 次（467 ms）、高亮 1.706%、overdraw 3；42 组光敏全部 ≤ 1 次/秒。
