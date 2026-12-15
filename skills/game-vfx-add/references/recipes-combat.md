# 战斗配方：N1 命中 · N2 投射物 · N3 AOE · N7 大招 · N12 预警

配方在 [../examples/threejs/recipes/](../examples/threejs/recipes/K01-quarks.js)，文件名就是配方 ID（ID 定义见仓库 `source-notes/vfx-matrix.md` §6）。
数字出自仓库 `source-notes/p2-notes.md` §3、§11、§14、§15 与 `demo/engine/demos/d*.budget.json`（Chrome 无头 WebGPU，960 × 540，暗场，high 档）。

## 0 配方怎么写

- 一个配方 = 定义工厂 `xxxDef(opts)` + 实例类（继承 `VFXInstance`）+ 可在 Node 里测的纯函数（`*-core.js`）。
- 时间：配方内用实例时钟 `this.t`；分层曲线用 `envelope.js`（`envelope / keyframes / colorKeys`），不自己写 `setTimeout`。
- 缩放：按 1 m 世界、`scale = 1` 写；粒子系统由基类缩放，网格自己乘 `this.scale`；光源距离 × scale、强度 × scale²；子特效传 `scale: this.spawnScale`。
- 跟随：子物体按世界坐标摆在组里，默认整组平移；投射物这类覆写 `onFollow(p)`。
- 混合：火、光加法（`additiveMaterial`）；烟、尘预乘（`premultMaterial`），烟尘不用加法。只有核心细线进 bloom（`addMesh(mesh, emissiveWeight)` 的权重）。
- 贴图：带 `atlasTexture(…)` 的配方要先 `await loadAtlasSet(目录, { tier })`；贴图不随本技能分发（真源在仓库 `demo/assets/vfx-tex/`，来源登记在 `source-notes/asset-sources.md`）。没有贴图时用程序版：C01 / C02 / M15 / M11。

## 1 配方一览

| ID | 文件 | 定义工厂 | 用在 | 贴图 |
|---|---|---|---|---|
| C01 | `C01-impact.js` | `impactDef`、`embersDef` | N1 通用冲击叠层（星芒 → 爆心 → 光晕 → 火团 16 + 火花 30 + 烟 10 → 碎裂地面环） | 无（程序） |
| C01b | `C01b-impact-atlas.js` | `impactAtlasDef`、`scorchDecalDef` | D1 现行命中（翻页爆炸、火转烟、焦痕贴花） | 要 |
| C02 | `C02-projectile.js` | `projectileDef` | N2 投射物三段：蓄力 0.7 s → 飞行 18 m/s → `children.impact` | 无 |
| C02b | `C02b-projectile-atlas.js` | `projectileAtlasDef` | D1 现行火球 | 要 |
| C12 | `C12-fire-smoke.js` | `fireSmokeSystem`、`smokeWispSystem`、`fireBillowBurst` | 火转烟拖尾、爆炸火团 | 无 |
| K01 | `K01-quarks.js` | `rateSystem`、`burstSystem`、`trailSystem` | 一切 quarks 粒子 | 可选 |
| M11 | `M11-smash.js` | `smashDef` | N1 终结击爆点：四角星 + 白环 + 6 片碎片，一张面片 0.5 s | 无 |
| M13 | `M13-ground-slam.js` | `groundSlamDef` | N3 / N13 落地冲击：地面环、尘冠、地裂、碎石、扬尘 | 要（`toon_dust`） |
| P04 | `P04-screen-wave.js` | `screenWaveBus`、`bindScreenWave` | 屏幕冲击波（见 post-pipeline.md） | 无 |
| M12 | `M12-telegraph.js` | `telegraphDef` | N12 预警法阵 | 要 |
| C13 | `C13-meteor.js` | `meteorDef`、`meteorImpactDef` | N7 陨石与冲击壳 `r = r0 + (r1 − r0)·x^0.4` | 要 |
| K05 | `K05-compute-knockback.js` | `ComputeKnockback` | 击飞 512 颗，只在 high + WebGPU + 能 compute | 无 |

摘自 `examples/threejs/recipes/C01-impact.js` 的 `impactDef`（删去空行）：

```js
export function impactDef( { id = 'impact', maxPool = 4, preload = 2, scorch = 'scorch', embers = 'embers' } = {} ) {
	return {
		id, priority: PRIORITY.hit, maxPool, preload,
		children: { scorch, embers }, // 子特效声明：预热时检查都注册了（E6）
		layerList: IMPACT_LAYER_LIST,
		budget: { maxParticles: 140 },
		timeline: { first: 0, last: 0.34, end: 2.0 },
		flashes: [ 0 ],
		layers: IMPACT_LAYERS,
		hitstop: { core: 'realtime', sparks: 'freeze', ambient: 0.05 },
		factory: ( director, def ) => new ImpactInstance( director, def )
	};
}
```

## 2 N1 命中

- 叠层顺序：星芒 → 爆心 → 光晕 → 火团 / 火花 / 碎屑 → 烟（晚 0.08 s）→ 地面环与焦痕（离地 < 1.7 m 才有）。合计粒子守住命中上限（C01 每层上限见 `IMPACT_LAYERS`）。
- 顿帧分层：星芒、爆心、光源走 core（照常播完）；火花、碎块走 sparks（冻住，顿帧结束一起飞出）；烟走 ambient（× 0.05）。
- 每次命中只 `requestFlash` 一次；连击时子部件复用上级的放行系数（D2 Smash 就是这样）。
- 震屏、顿帧只在 `emitHit` 里给建议值。D2 三刀：first 40 ms / 0.3 × 力量，link 12 ms / 0.12 × 力量，final 85 ms / 0.3 × 力量。

## 3 N2 投射物（D1）

- C02：蓄力收拢颗粒 → 出膛 → 飞行（速度只随 `worldScale`，单次 `scale` 不改命中时刻）→ 命中生成 `children.impact`。只给 `follow` 时起点取跟随位置，缺 `from / to` 当场报错并还回槽位。
- 拖尾：C12 火转烟，寿命 0.2–0.36 s；余烬 70/s 加湍流。设计书原值（寿命 0.5 s、余烬 200/s）在 18 m/s 下拖成贯穿全程的「香肠」，已改。
- D1 读数（`d1.budget.json`）：火球粒子 35、发射器 3、draw call 6、贴图 2164 KB、时长 1767 ms；冲击粒子 30、draw call 6、2 个后处理 pass、时长 3250 ms、闪光 1 次（0 ms）、高亮屏占比 2.65%。三档火球粒子 209 / 124 / 65（`engine_check` 实测，比值 0.593 / 0.311）。

## 4 N3 AOE 与 N13 地面（D5）

- M13 一张 6 × 6 m 地面网格、一个着色器叠：落点阴影 → 尘土沉积 → 凹坑 → 地裂 → 冲击环。贴地面上方 1.2 cm，不靠深度偏移；外缘按噪声淡出，`maskNode` 丢透明片元。
- 地面环半径 `2.5 · (t / 0.42)^0.5`，宽 0.62 → 0.09 m（easeOutCubic），0.42 s。地裂 4–7 条、分叉概率 0.72、深度 2，揭示 0.22 s、停 0.34 s、淡出 2.8 s，每实例在 CPU 光栅化自己的数据贴图。
- 碎石 14 / 10 / 6 块（一次实例化绘制）；low 不画尘冠和扬尘。P04 屏幕冲击波最大推开 0.0499 屏高（上限 0.06），减动 × 0.35。
- 范围形状等于判定形状：环、焦坑停在判定圈上。
- D5 读数（`d5.budget.json`）：粒子 42、发射器 3、draw call 6、3 个后处理 pass、贴图 942 KB、时长 3617 ms、闪光 0、高亮 0.377%、overdraw 4。
- 卡通 / 动漫大型范围爆（S2、S3 的 N3）不在地面网格上加亮。四段错峰与三层明暗见下一节。小命中的烟 ≤ 0.2 只约束 N1，不拿来砍掉大爆炸的前景暗剪影。

## 5 N12 预警与 N7 大招（D6）

- 节拍表（C06）压成 3.6 s：`{ 0, 0.12, 0.15, 1.6, 2.15, 3.6 }`。预警读得出到命中 1.583 s（门槛 ≥ 1.4 s），命中在总长 44%，命中后 2.03 s 回收。
- M12：外圈预警红 `#ff3346` 两笔画合拢，两侧暗衬（正午靠暗衬读出）；金线按弧长逐笔揭示；细线 < 0.6 px 时画成 0.6 px、亮度按比例折（`lineFold`）。预警红与火主色明度差 ≥ 30%。
- 整招一次申请 1 + 2 份闪光额度（全给才放行）；被拒的一发「哑火」：法阵暗画、陨石不点灯、冲击小一号。分开申请会出现「法阵亮了、陨石被拒」。
- K05 只在 high + WebGPU 后端；WebGL2 回退上 atomic 静默失败，要按 `renderer.backend.isWebGPUBackend` 预先关，否则用 quarks 爆散代替（low 不出）。
- D6 读数（`d6.budget.json`）：法阵 draw call 1、陨石 粒子 40 / draw call 4、冲击 粒子 14 / draw call 6；整帧 draw call 28、高亮 4.492%（近景）、闪光：法阵 0 ms 与冲击 0 ms 各 1 次。
- 卡通 / 动漫大型爆炸编排（以暗衬亮 + 物理时序错峰）。S2、S3 的 N7 与上一节的 N3 范围爆按四段错开，禁止全层同帧。① 环境与天空降曝光，向低明度暖暗色偏移，整屏亮度不升，不做全屏闪白。② 垂直白炽起爆柱，贴地留白雾裙边，核心最亮、最短。③ 双层速度差冲击波先扩，高对比利落环带；选择性 bloom（threshold ≥ 0.6），只有最热的芯进辉光。④ 热对流蘑菇云后升：云颈收窄、顶冠翻涌，内热亮黄 / 外缘深橙 / 底部暗烟，硬色阶分开；前景叠高密度漆黑碎屑与翻滚暗烟剪影，按重力抛落。
- 三层明暗只留这三档：白炽 / 金黄核、压暗的环境与天空、前景漆黑剪影。烟尘预乘，不用加法。小命中 N1 仍烟 ≤ 0.2；暗烟剪影只给这种大型爆。

## 6 坑

- 子特效没注册：`warmup` 报错写明名字；spawn 覆盖成没注册的 id 当场报错、不占槽位。
- 爆炸面片被地面深度切出水平直边：贴地 0.22 m 内按世界高度淡到 0。
- 连放时落点重叠：每发用 `hashSeed(seed, '名字', 轮次)` 的独立流取偏移。
- 冲击后的光源：火球的跟随光在命中那一帧交给冲击的瞬时光，不让两盏同时最亮。

## 7 流体战斗配方（C08 天雷、F03 火球头、F04 爆燃；D11 / D12）

- **C08 分形闪电（D12，`C08-lightning.js` + `bolt-core.js`）**：深度 6 中点位移生成 64 段主干，按父子连通树选 L1/L2/L3 分叉；单份 ribbon 连续高斯片元剖面出蓝白核/电紫蓝/深紫外晕，相邻段共享端点，最细线按 0.8 px 保线并折算亮度；预警 `requestDim(0.32)` 以暗衬亮，主击保持 3 帧后走 `BoltFlashGate` 限流的余辉与贴地电弧（换形 ≤ 4 Hz）。震屏重放时用未震屏基准相机同步 `simCamera`。
- **F03 流体火球头（D11，`F03-fluid-fireball.js` + `fireball-core.js`）**：`3.2 × 1.1 m` `velocity` 面片（`anchor: [0.75, 0.5]`），实心奶白热核（`FIRE_RAMP_S4`）+ 双相位流图卷尾；蓄力用 1 主源 + 4 环绕切向旋吸源，飞行加尾部剪切涡核激发源；尾端世界系接力烟按档位限流（18 / 12 / 6 颗/s，尺寸 1.30–1.72 m，正午压轻密度）。
- **F04 流体爆燃（D11，`F04-fluid-blast.js`）**：`3.6 × 3.6 m`、`anchor: [0.5, 0]`、底边 `wall`；命中同一步先 `head.release()` 再 `blast.acquire()` + `copyFrom(head, { map: 'world' })`；0–0.12 s 主膨胀冲量 + 左右对称贴地射流（`blastGroundJetsAt`），0.10–0.66 s 中央浮升热核源（`blastCoreSourceAt`）维系金橙沸腾核并推升蘑菇柱；三档共用 `combinedBlastMaterial` 单张合并火烟网格，公告板按距相机比例前移 0.44–0.58 m 避免被靶柱劈裂；`maxPool: 1`，满额或预算不足退 D1 图集冲击。
- **性能与光敏**：火球头各档 60 Hz（low Jacobi 减半至下限 4），爆燃 low 30 Hz + 两步插值；全部瞬时高亮层过 `director.requestFlash` + 连放节流闸，被拒一发按 `D11_DIM` 暗画保留主体。
