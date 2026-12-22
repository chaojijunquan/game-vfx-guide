# 身体与世界配方：N4 N6 N8 N9 N11 N13 N14 N15

配方在 [../examples/threejs/recipes/](../examples/threejs/recipes/M01-dissolve.js)。写法约定同 recipes-combat.md 第 0 节（定义工厂 + 实例类 + 纯函数 core、按 1 m 写、带 `atlasTexture` 的先 `loadAtlasSet`）。
数字出自仓库 `source-notes/p2-notes.md` §12、§13、§17 与 `demo/engine/demos/d3 / d4 / d8.budget.json`（Chrome 无头 WebGPU，960 × 540，high 档）。

## 1 配方一览

| ID | 文件 | 定义工厂 | N | 贴图 |
|---|---|---|---|---|
| M01 | `M01-dissolve.js`（纯函数 `dissolve-core.js`） | `dissolveDef` | N9 | 要（`dissolve_noise`、`ash_flakes`） |
| M03 | `M03-shield.js`（`shield-core.js`） | `shieldDef` | N11 护盾 | 要（`tiles`） |
| C07 | `C07-parry.js` | `parryDef` | N11 格挡两档 | 要（`ash_flakes`） |
| M10 | `M10-freeze.js`（`world-core.js`） | `freezeDef({ geometry })` | N4 | 要（`dissolve_noise`） |
| M08 / C11 | `M08-torch.js` | `torchDef({ pool, count })`、`LoopLightPool` | N6 | 要（`dissolve_noise`） |
| M14 / M11 / T2 | `M14-pickup.js` | `pickupDef` | N8 | 无 |
| M06 / M17 / P05 | `M06-outline.js` | `hoverDef({ geometry })`、`PostOutline` | N15 | 无 |
| M15 | `M15-ground-scorch.js` | `scorchDef`、`crackDecalDef` | N13 | 无（程序） |

## 2 N9 死亡溶解（D3，M01 + K07 + P12 + P01S）

- 溶解写在角色自己的材质上，丢片元用 `maskNode`：冒烟实测只有 `maskNode`（或 alpha 放进 `colorNode`）能让阴影同步镂空，`opacityNode` 不进阴影。
- key = 0.78 × (1 − 归一化高度) + 0.22 × 三向投影噪声 + 细颗粒 ± 0.012；用 `positionGeometry / normalGeometry`，本体和外扩 4 mm 的发光壳算出同一个 key。
- 边缘带 0.06（key 单位），按屏幕导数封顶 `min(0.06, |∇key| × 0.14 m)`，防止噪声与高度互相抵消的平台上整片发紫。
- 粒子从前沿出生：表面撒 1600 / 1200 / 800 点按 key 排序，二分取当前边缘带；发射率 = 带里点数占比 × 前沿速度。
- 前沿光源（K07）跟着边缘带往下走，最低 0.7 m；暗角 P12 强度 0.4，三档都开。
- 读数：粒子峰值 233（余烬 142 / 灰烬 82 / 魂烟 10），low 70；draw call 4；3 个后处理 pass；贴图 684 KB；时长 3017 ms；闪光 0；高亮 0.323%（期望 ≤ 3%）；overdraw 3。

摘自 `examples/threejs/recipes/M01-dissolve.js` 的 `dissolveDef`（删去空行）：

```js
export function dissolveDef( { id = 'dissolve', maxPool = 2, preload = 1 } = {} ) {
	return {
		id, priority: PRIORITY.hit, maxPool, preload,
		layerList: DISSOLVE_LAYER_LIST,
		budget: { maxParticles: 300 },
		timeline: { first: 0, last: DISSOLVE.duration, end: DISSOLVE.duration + DISSOLVE.tail },
		flashes: [],
		factory: ( director, def ) => new DissolveInstance( director, def )
	};
}
```

## 3 N11 护盾与格挡（D4，M03 + C07）

- 护盾：每个实例自己的 `SphereGeometry(64 × 40)` 与材质（不共享会被 dispose 的资源）；六边形网格 + Fresnel 边缘光，`maskNode` 丢掉密度 < 0.012 的片元。
- 受击环形缓冲 6 槽（`HitRing`，`uniformArray`）：每击进最老的槽，6 道波纹可同时在场。出场 0.3 s outBack；收场碎成 70 片（一次 InstancedMesh 绘制）。
- 格挡两档：hit 事件 hitStop 0.065 / 0.085、shake 0.16 / 0.24（只是建议值）；火花 70 / 105。火花层等 sparks 时钟走起来才发，冻着的帧里没有悬停的火花。
- 闪光：连发时第 4–6 击被 Director 限流拦下（放行 0）。
- 读数（`d4.budget.json`，按精防档导出）：格挡 粒子 266、发射器 5、draw call 7、时长 1050 ms；护盾 draw call 4、时长 4367 ms；整帧 draw call 30；高亮 6.315%（期望 ≤ 8%）。overdraw 整体 high 5 / med 4 / low 3，正好压在上限上。

## 4 N4 状态、N6 循环、N8 拾取、N15 高亮（D8 小品）

- **M10 冰冻**：角色材质按 `front = amount × 1.25 − 0.12` 从脚往上爬，0.883 s 冻满（门槛 0.85–0.95 s）；冰壳沿法线外扩 2.4 cm、预乘；解冻 0.55 s 一块块化掉。low 不出冰壳，材质 `solo` = 1 自己画受光与裂纹。重复冰冻按 `freezeAmount` 反解起始时刻接着爬。
- **M08 火把**：4 支火把合成一个实例；公告板只绕 y 轴转、锚点在底边；周期 2.5 s，t 与 t + 5 s 逐字节相同。光池 `LoopLightPool` 固定 4 盏，借还只改亮度，灯数从不变（改灯数会全量重编译）。白芯约占火苗像素 18–20%。
- **M14 拾取**：宝石光晕 + 引导线（`Line2NodeMaterial`，7 px 宽）+ 爆星合成一个实例；爆星 0.6 s 收干净，星片大小差三倍、色调 ≥ 4 种，不排成一圈；全程闪光 0。
- **M06 / M17 高亮**：反向外壳在裁剪空间沿法线投影挪 `px × 2 / 屏幕尺寸 × w`，近、中、远都是 2 px；菲涅尔轮廓光 `pow(1 − |n·v|, 3)` 写 `emissiveNode`（场景材质，不进 bloom）；呼吸 0.8 Hz（≤ 1 Hz）。P05 对照用 `PostOutline`（three 的 `outline()`，edgeGlow 0），在配方里自建离屏目标，`post.js` 的 `outline` 开关仍未实现。
- 同屏实例：首版 9 个被审查判 P1，合成后 4 个（火把排、悬停、冰冻、拾取组）。
- 读数（`d8.budget.json`）：冰冻 粒子 79 / draw call 3；火把 draw call 8；拾取 draw call 3；悬停 draw call 1；整帧 draw call 42；高亮 4.744%（近景）；冰冻与拾取各登记 1 次闪光时刻。火把、拾取、悬停是常驻特效，没有 `duration_ms`，预算检查留 3 条 P2。

## 5 N13 地面反应场

- `scorchDef`：焦痕按温度色标退去，最后由噪声侵蚀褪去、前沿带余火，不线性淡出。
- `crackDecalDef({ life, size, pattern })`：三层（碎屑 / 暗裂纹 / 发光裂纹）同 seed 对齐，遮罩爬满再回缩。`spawn('crack', { position, floorY, power })`。只支持平地；不平地面（屏幕空间贴花或 `DecalGeometry`）还没做。
- 冷却时长落在 N13 的 3–6 s；D5 地裂合计 3.36 s。

## 6 N14 转场

没有示范，属于红线高风险区：转场过程中不全白，不做整帧反色。要压暗用 `requestDim`（上限 0.35、渐变 ≥ 0.4 s），要提亮用 `requestPulse`（Δ ≤ 0.08）。

## 7 坑

- 多个火把各拿一盏动态光：灯数一变全量重编译。用固定光池。
- 星点、描边的看不见片元也算 overdraw：用 `maskNode` 丢掉。
- 循环不闭合：每轮的随机量按「第几轮」传 `key` 重设派生流；相位截到 2^-20；节拍比较加 1e-6 s 容差。
- 外壳描边被地面挡：外壳不做深度测试，用 `renderOrder` 排在场景物体之后、被选中物体之前。

## 8 流体环境与世界配方（F01 火盆、F02 溪流、F05 电离烟、F06 尾流、F07 尘卷；D9 / D10 / D12 / D13）

- **F01 流体火盆 + 火把（D9，`F01-fluid-fire.js` + `fire-fluid-core.js`）**：`yaw` 面片 + 三维解析杯形静态障碍；多源炭床（主源 + 中心热芯 + 辅炭）配可见火龄标定；`plume` 出口世界系接力烟团；`low` 档经 `slab.swapMaterial` 切单张合并火烟网格，火把在 `low` 退程序化软火苗（`tier-off` 探针 RT 缩至 1×1）；俯视盖片用无缝奇次角向调制消镜像对称。
- **F02 溪流冲刷石块（D10，`F02-water-stream.js` + `water-core.js`）**：`ground` 水平面片 8 × 3.2 m（`anchor: [0.5,0.5]`），`setAmbient([1.2,0,0])` 来流 + 圆柱偶极子势流/稳态泡沫 `init`；`statics: [{ bake: staticSdf }]` 烘焙蜿蜒岸线与 3 石，木棍（capsule）与落石（sphere）为动态障碍；`foamReaction` 在迎流面与高旋涡尾注入泡沫；水面只设 `colorNode / opacityNode`（深度色 + 双相位流图法线 + Schlick 菲涅尔 + sRGB ≤ 190 泡沫），折射走独立 `markDistortionMaterial` 网格（按 `scale` 限幅），焦散为河床加法亮丝带，落石触发显示层 Cauchy–Poisson 平移环波与 4.5 s 噪声变干岸边湿痕。
- **F05 电离烟（D12，`F05-ion-smoke.js`）**：`1.6 × 2.4 m` `yaw` 面片，`ionReaction = { tsl, cpu }` 把 A 通道电离度转入 B 通道灰烟，`low` 档关闭流体。
- **F06 + F07 风刃与尘卷（D13，`F06-wind-wake.js` / `F07-dust-devil.js` / `wind-core.js`）**：F06 用 CPU 显式网格 `grid: [96,24] / [64,16] / [48,12]` 跑 10 × 2.6 m 尾流，`dustLiftReaction` 按 `max(0, |v| − 1.5)` 扬尘，实例化叶片直接查 `CpuFluidSim.sampleVelocity`；F07 在 2.4 × 3.8 m `yaw` 面片用 `fluidDustMaterial({ bands, edge: 'hard', outline: true, lowpass: 1.5 })` 加圆柱映射螺旋尘带，底部负 `expand` 汇聚、上部正 `expand` 外张成底窄上宽漏斗。
