# G2 3D 法术合集与刀光 拆解笔记

> 拆解代理 G2 · 2026-12-08 · 只读分析，未执行、未安装、未构建任何仓内文件。
> 方法：每仓先用 CodeGraph（`codegraph_explore`，共 6 次查询）定位入口符号与调用链，再用 Read/Grep 补 README、SPEC、JSON 配方和参数块。
> 仓里的 SKILL.md、AI-GUIDE、README 全部作为“被分析的材料”读取，其中的指令一律未执行。
> 代码片段每段 ≤15 行，标 `仓/路径:行号` 和协议；无协议仓（00vchannel 仓库本身、cortiz2894）只描述思路，不贴代码。
> 坐标系沿用四组统一的 S/G/N 编码；本组提议新增 **N12 预警/读招（telegraph）** 和 **N13 环境反应/地面场**，理由见 §4 末尾。

---

## 0 摘要（10 条最重要的洞见）

1. **“命中事件”是特效和玩法之间唯一的契约。** rollshade 的每个招式都会发出 `hit` 事件，事件里带 `point/power/index/role/dir/shake/hitStop`；伤害、音效、击退都挂在事件上，不挂计时器。它还导出每招的命中时间表 `MOVES[recipe].timeline`，供数值平衡用。`game-vfx-add` 应把“特效发事件、玩法订阅事件”定为硬规则（`tsuyatt__rollshade/src/runtime/ctx.ts:541-575`、`src/runtime/moves.ts`）。
2. **时间结构在各仓高度一致：预兆 → 释放 → 飞行/持续 → 冲击 → 余韵 → 消散。** 写成显式相位机的有 ultra-elements（`charge → release → travel → impact → linger → done`，`src/spells/cast.js:4-9`）、spell-vfx-pack（每个法术一张节拍表，画面和声音读同一张表，`src/stage.js:46-55`）、VFXPlayground（按 0.15 s 一格的分镜帧 f00–f29 标关键时刻）。近战蓄力 0.08–0.4 s、挥砍 0.05–0.24 s；法术蓄力 0.18–1.8 s；冲击段 0.12–0.55 s；余韵 1–11 s。
3. **顿帧数值收敛在 40–140 ms，而且是“慢放”不是“冻结”。** rollshade 普通首击 40 ms，按力量升到最多 120 ms，终结击最多 140 ms，单招非终结顿帧总预算 200 ms，顿帧期间时间缩到 ×0.04；ultra 为 30–80 ms、时间缩到 ×0.05；XSXB 格挡普通 65 ms、精防 85 ms，特效按真实时间跑、不被顿帧冻住。这是给 `game-hit-feel-guide` 的直接对照。
4. **震屏全部用 trauma² 模型，区别在“按频率分源”。** rollshade 与 VFXPlayground 都是单源 trauma（衰减 1.6/s）。ultra-elements 按频率分 4 个源：大地 6–9 Hz、冰 12–24 Hz、雷 22–30 Hz，雷声按“距离 ÷ 343 m/s”延迟到达（上限 0.2 s）。FOV 冲击 0.6–5°，20% 时间起、80% 时间回落。
5. **分层的共识：白热核心 → 本色 → 暗边色 → 烟。** 闪电三层（粗 0.34 / 中 0.13 / 细 0.038，透明度 0.18 / 0.55 / 1.0）、刀光三层（body 0.8 m 0.4 s alpha 混合 → inner 0.5 m 0.26 s 叠加 → gold 0.22 m 0.18 s 叠加 HDR 2.6），规律都是“越靠内越细、越亮、越短命”。rollshade 的 `impact()` 给出通用冲击叠层清单：光源、星芒、光晕、球、相机向圆环、扭曲波、地面环、贴花、尘、70×力量 颗粒。
6. **元素色彩语义各仓高度一致，可以直接合成一张权威色表**（§2.7）。rollshade 每个元素给 4 色（core/main/accent/smoke），还给每个元素配了法阵几何：火三角、冰六角、雷八芒、暗五芒、毒七芒。另有 `plain` 物理元素（无光晕、无球、只有金属火花和尘），专给“无魔法”的游戏用。
7. **XSXB-Slash 是刀光和格挡最好的规格来源。** 刀光条带的 U 取“年龄”而不是长度，只在攻击窗口内发射，收尾分三段（延尾淡出 0.08 s、头部切口 0.22 m、溶解）。格挡分普通和精防两档，由 10 层叠成：精防火花约为普通的 1.45 倍，另外多开拖尾、暗烟、碎片、热浪 4 层，顿帧从 65 ms 升到 85 ms。音频波峰对齐接触帧（`peakOffsetS`）。配方 `recipe.json` 与引擎无关，Unity、Godot、UE5 三端都有参考实现。
8. **WebGPU + TSL 主线下真正能直接借的：** rollshade（TSL，three r186，npm 包，MIT）、spell-vfx-pack（TSL，r187）、VFXPlayground（TSL，r185）、force-field（TSL compute，r187）。ultra-elements、vfx3d-arsenal、Lightning-VFX 是 GLSL/WebGL2，只能借思路和数值，着色器要用 TSL 重写。XSXB 的网页端是 r160 WebGL，但它的 SPEC 公式与引擎无关，可以直接搬到 TSL。
9. **预算数据最硬的是 ultra-elements：** RTX 3060、3.3 MP 下单法术峰值预算 3 ms（39 个中有 34 个达标）；手机 Nord 4 Low 档最坏 5.6–8.7 ms；空闲 1.37 ms、34 个 draw call；冷启动 24 s，全耗在着色器编译上。rollshade 的颗粒总上限 24k，默认密度 `particles 0.25`，`quality:'auto'` 以 1/58 s 为帧预算按 0.175 一档升降。所有仓都强调预热编译（`prewarm`），否则首次施法会卡顿。
10. **光敏安全只有两仓做到位，另有两仓踩线。** ultra-elements 有“减少闪光和震屏”模式：每秒最多 3 次闪光，震屏 ×0.25，关闭顿帧和 FOV 冲击。rollshade 全屏 flash 上限 alpha 0.35，`photosensitive` 时降到 0.25。踩线的是：Lightning-VFX 默认全屏蓝色叠层 alpha 0.6；rollshade 的 `impactFrames`（全屏反相 40 ms + 黑白 60 ms，默认关）。按我们“禁止全屏闪白”的红线，这两样都只能作为可选项并默认关闭。

---

## 1 逐仓卡片

### 1.1 tsuyatt__rollshade（本组核心仓）

**来源与协议**：MIT © 2026 tsuyatt，可引用代码（附带的 psrdnoise 移植同为 MIT）；站点导出的特效定义是 CC0。版本 v0.6.0。npm 包的 peer 依赖钉死在 three 0.186.x。

**技术栈**：three r186 + `WebGPURenderer` + TSL（自动回退 WebGL2），TypeScript，提供 React Three Fiber 绑定（`rollshade/react`）。无网络请求、无安装脚本（README 自述）。

**架构（CodeGraph）**：
- 入口 `FXSystem.play(effect, opts)`（`src/runtime/system.ts:445-466`）：先 `palette(element, hue, color)` 生成调色板，再 `new Ctx(...)`，接着 `clampParams(recipe, {...defaults, ...def.params})` 夹住参数，最后调用 `RECIPES[recipe](ctx, params)` 并 `ctx.finish()`。
- 招式配方是纯函数 `recipe(ctx, p)`，分布在 `src/runtime/recipes/{magic,melee,blunt,strike,storm,seal,summon,support,cast}.ts`，每个配方带 `.defaults`。
- 冲击链：`Ctx.impact()`（`ctx.ts:515`）→ `Ctx.hit()`（`ctx.ts:541`）→ `FXSystem.shake()` / `hitStop()`（`system.ts:637-643`）。
- 每帧：`FXSystem.update(dt)`（`system.ts:645-669`）按顿帧缩放模拟时间并衰减 trauma；`render()`（`system.ts:671-677`）只在渲染这一刻 `applyShake → post.render → restoreShake`，所以不干扰相机控制器。
- 状态：`FXSystem.status()` → `StatusManager.start()`（`status.ts:554`）→ `StatusRun.step()`（`status.ts:515`）。配方表 `STATUSES`（`statuses.ts:493`）共 11 种，配方接口是 `apply/tick/start/end/stopped/impact/shell`。
- 变体：`variant(recipe, element, seed)`（`src/core/fx/variation.ts`），在 `RANGES` 表里按种子取值；色相随机偏移 ±0.018。

**特效清单与分类**：46 个招式 = 21 个魔法 + 13 个刀 + 8 个拳脚 + 4 个支援/事件，乘以 11 种元素（plain、fire、ice、thunder、wind、earth、water、light、dark、poison、arcane），每个都能出无穷多种种子变体。另有 11 种状态（burn、freeze、shock、poison、petrify、dissolve、appear、bless、curse、shield、stun）和 9 种放置循环（torch、campfire、candles、portal、sigil、savepoint、barrier、aura、beacon）。分类法是“三类东西 × 元素”：招式（一次性）、状态（贴在角色身上）、循环（放在世界里）。

**时间结构与分层**：
- 事件序列：`cast`（开始蓄力）→ `release`（出手或挥出）→ `hit`×N（`role` 为 first / link / final / tick）→ `end`。
- 蓄力 `Ctx.charge(p, dur)`（`ctx.ts:577-596`）：脚下法阵持续 dur+0.45 s，手部法阵持续 dur+0.12 s，相机向圆环；向内收拢的颗粒速率 `90×(0.4+k)`，光晕亮度 0.8→2.2；结束时补一个星芒（0.14 s）加扭曲波（0.3 s）。
- 冲击 `Ctx.impact()`（`ctx.ts:515-535`）是**通用冲击叠层清单**：光源（3×力量，0.4 s）→ 星芒（0.16 s）→ 光晕（非物理元素才有）→ glow（0.3 s）→ 球（0.45 s）→ 相机向圆环（1.3 m，0.35 s）→ 屏幕扭曲波（1.8 m，0.45 s）→ 离地 <1.7 m 时加地面环（0.5 s）和贴花 → 离地 <0.6 m 时加尘 → 爆散颗粒 `70×力量` → 元素额外层 → hit。
- 刀光 `swing()`（`melee.ts:50-143`）：起手 W 秒（剑尖在 W×0.6 时闪一个星芒）→ 挥砍 dur 秒（沿弧形拖尾，火花速率 `260×dt`，扫过的角度每跨过 2π 就判一次命中）→ 0.12 s 后熄灭刀身 → 身体在 0.1–0.35 s 内回正。

**关键参数与数值**：

| 项 | 数值 | 出处 |
|---|---|---|
| slash 默认 | windup 0.12 s · dur 0.18 s · sweep 190° · roll 55° · lag 0.6 | `melee.ts:187` |
| slash 变体范围 | windup 0.08–0.18 · dur 0.14–0.24 · sweep 150–220° · power 0.9–1.6 | `variation.ts:37` |
| iaido（居合） | charge 0.45–0.8 · dur 0.05–0.09（极快一刀）· delay 0.3–0.55（刀痕延迟裂开）· power 1.7–2.1 | `variation.ts:56` |
| cleave / heel / pound（重击） | windup 0.22–0.4 / 0.25–0.4 / 0.3–0.46 | `variation.ts` |
| projectile | charge 0.25–0.5 · speed 9–16 m/s · count 1–3 | `variation.ts:11` |
| meteor | count 5–12 · fall 0.4–0.65 s · radius 1.6–2.8 m | `variation.ts:16` |
| 命中时刻（默认定义） | slash 0.15 s / 结束 0.75 s；lance 0.47 / 0.98；meteor 1.35→2.17 / 3.17；finale 0.25→1.52 / 3.03 | README “Hits per move” |
| 状态 duration（达到进度所需时间） | freeze 0.9 · petrify 1.4 · dissolve 1.6 · appear 1.4 · 其余 ≤0.6；淡出 fade 默认 0.4 s | README、`statuses.ts` |
| 参数夹取 | 覆盖值被夹在 [最小值 × 0.25, 最大值 × 4] 内，防止笔误把游戏冻住或淹没 | README “Variations” |
| look 默认 | core 0.1 · hot 0.2 · limit 1.5 · smoke 0.2 · particles 0.25（v0.4 以前全是 1，现在约少 4 倍颗粒） | README “Options” |
| bloom 默认 | strength 0.3 · radius 0.25 · threshold 0.45，只对特效生效 | `post.ts:24` |

**震屏、顿帧建议值（核心对照数据）**：

```ts
// tsuyatt__rollshade/src/runtime/ctx.ts:553-564 (MIT)
const full = Math.min(pw >= 1.2 ? 0.07 + 0.03 * pw : 0.04, 0.12);
let stop = 0;
if (r === 'final') stop = Math.min(full * 1.2, 0.14);
else if (r === 'first') stop = full;
else if (r === 'link' && now - this.stopEnd > 0.25) stop = full * 0.3;
if (r !== 'final') stop = Math.min(stop, Math.max(0.2 - this.stopUsed, 0));
if (stop > 0) {
  this.stopUsed += stop;
  this.stopEnd = now + stop;
}
const big = r === 'first' || r === 'final';
const shake = (big ? 0.3 : r === 'link' ? 0.12 : 0.06) * pw;
```

折算：力量 1 的首击顿帧 40 ms（60 fps 下 2.4 帧）；力量 1.5 为 115 ms；力量 2 的终结击 140 ms（8.4 帧）。连击段只给 30%，且要求距上次顿帧超过 0.25 s；单招非终结顿帧累计不超过 200 ms。trauma 增量：首击/终结 0.3×力量、连击段 0.12×力量、跳伤 0.06×力量。此外，大命中给色差 `0.5×力量`；力量 ≥1.4 时对命中点做径向缩放 `0.3×力量`；力量 ≥1.8 时触发 impact frames（需显式开 `impactFrames` 且未开 `photosensitive`）。

```ts
// tsuyatt__rollshade/src/runtime/system.ts:649-651, 667 (MIT)
const real = Math.min(dt, 0.1);
const sim = real * this.timeScale * (this.stopT > 0 ? 0.04 : 1);
this.stopT = Math.max(this.stopT - real, 0);
// ...
this.trauma = Math.max(this.trauma - real * 1.6, 0);
```

震屏施加（`system.ts:679-690`）：`s = trauma²`；三频正弦和（47/53/41 Hz 基频，再叠 ×2.13、×4.7 两档）；位移 右 0.12 m×s、上 0.1 m×s，滚转 0.035 rad×s（约 2°）。全屏 flash：`post.flash = 0.6×amount×glare`（photosensitive 时 0.25），合成时上限 alpha 0.35，按 exp(−14t) 衰减（`ctx.ts:427`、`post.ts:261,268`）。impact frames：`impactFrames > 0.06` 时反相，之后黑白，共 0.1 s（`post.ts:172-173,262`）。

**性能数据**：
- 颗粒按种类分池，上限（`system.ts:75`）：glow 3000、mote 3000、spark 6000、star 400、flare 200、flame 3000、smoke 2600、shard 2000、bubble 1000、glyph 600、mist 1500、haze 700，**合计 24 000**。
- `quality:'auto'`（`system.ts:331-358`）：帧预算 1/58 s，EMA 系数 0.12；持续超过 1.2 倍预算 1 s 就降 0.175 档，低于 1.05 倍持续一段时间就升 0.175 档；渲染比例跟着 0.5–1 联动。`'low'` 为 55% 分辨率，`'medium'` 为 75%。
- MSAA 每像素约 48 B 显存（2880×1800 画布约 250 MB），README 建议在 DPR ≥1.5 时关掉 MSAA。
- 放置循环共享固定的 4 盏点光（`loopLights`）：改变光源数量会让所有材质重编译，所以光池永不扩容。
- `prewarm()` 预分配原语（arc 8、ribbon 20、bolt 48、beam 12……，`system.ts:587`），并编译全部循环；`prewarmStatus(model)` 每种模型编译一次。
- `maxScreenSize` 默认 0.5，即单颗粒最多占半屏（我们的 10% 红线要另行约束）。

**值得借鉴的写法**：
1. 元素调色板四色制，外加“core 往白色靠多少”的全局旋钮（`look.core`）：

```ts
// tsuyatt__rollshade/src/runtime/palette.ts:13-25 (MIT)
export const ELEMENTS: Record<string, { core: Hex; main: Hex; accent: Hex; smoke: Hex | null }> = {
  plain: { core: 0xf2f6ff, main: 0xa9b8cc, accent: 0x4a5566, smoke: 0x2c2c30 },
  fire: { core: 0xfff4d6, main: 0xff7a1a, accent: 0xb3200a, smoke: 0x241a16 },
  ice: { core: 0xf2fbff, main: 0x5cc8ff, accent: 0x1a4fd1, smoke: null },
  thunder: { core: 0xf6f4ff, main: 0x8f7bff, accent: 0x3a2bd8, smoke: null },
  wind: { core: 0xf4fff8, main: 0x7dffc4, accent: 0x14a07a, smoke: null },
  earth: { core: 0xfff0d0, main: 0xd99a4e, accent: 0x6b3d17, smoke: 0x3a2d22 },
  water: { core: 0xeafcff, main: 0x3fb8ff, accent: 0x0b4fa0, smoke: null },
  light: { core: 0xffffff, main: 0xffe17a, accent: 0xd18a1f, smoke: null },
  dark: { core: 0xf0d8ff, main: 0x9b3dff, accent: 0x2a0850, smoke: 0x0d0612 },
  poison: { core: 0xd6f25a, main: 0x6fae12, accent: 0x3a0b4a, smoke: 0x11160a },
  arcane: { core: 0xfff0ff, main: 0xff5ce1, accent: 0x5b1fd6, smoke: null },
};
```

2. **元素 = 行为表**（`elements.ts:62-458`，`ELEMENT_FX`）：每个元素实现 `burst/trail/swirl/extra/decal`，再加 `sparks`（火花倍率）、`glare`、`physical`。招式配方完全不知道自己是哪个元素，元素表决定颗粒种类、重力、卷曲和地面贴花。各元素的火花倍率：plain 1.3、fire 1、ice 0.6、thunder 1.5、wind 0.5、earth 0.5、water 0.3、light 0.8、dark 0.7、poison 0.2、arcane 0.7。各元素的 extra 层：fire 是地面 0.35 s 火柱；ice 是 7–10 根冰晶刺环加中心大刺；plain 是尘加地面火花环。
3. **法阵几何即元素语义**（`elements.ts:51-61`，`CIRCLES`）：fire 3+3 边（六芒）加 6 瓣；ice 6 边、6 辐条带分叉；thunder 8 边跳 3（八芒星）、24 道波纹；wind 3 道螺旋；earth 4+4（八角）；water 12 道波纹、12 点；light 12 边跳 5、24 辐条、12 瓣；dark 5 边跳 2（五芒星）+5；poison 7 边跳 3（七芒星）；arcane 6+6。
4. 状态 = 给角色换一套共享材质，外壳由 TSL 节点生成：freeze 和 petrify 由 `progress` 驱动冰面或石面从脚往上爬，冰面前沿 `front = amount×1.25 − 0.12`（`statuses.ts:96`）；dissolve 从头往下烧，边缘发光，边界带速率 `260×速度×dt` 地发射微粒（`statuses.ts:277-292`）；shield 用 6 槽环形缓冲记录命中方向，0.3 s 内 outBack 弹出，`stop()` 时碎成 70 片碎片（`statuses.ts:406-467`）。
5. 刀身和身体姿态作为句柄输出：`handle.blade.base/tip` 每帧写入，游戏可以把自己的剑挂上去；`handle.body.offset/lean/turn` 是给攻击者动画的提示。这样“特效先行，动画跟随”成为可能。

**坑与限制**：peer 依赖钉死 three 0.186.x，而我们首版是 r187，要么锁 0.186，要么等作者验证；只支持 `WebGPURenderer`，混用 `three` 和 `three/webgpu` 两个入口会让节点材质失效；`feel:true` 时打空也会顿帧，要真命中才顿帧需设 `hitStopScale:0` 再手动调；`maxScreenSize 0.5` 和全屏 flash 0.35 都超出我们的 10% 高亮屏占比红线，需要包一层约束；`impactFrames` 是全屏反相，属于红线，只能可选。

**矩阵坐标**：S2、S3（anime 参数、impact frames）、S8（dark/curse）、S4（物理元素 plain）· G1、G2、G3（官方 demo 是俯视竞技场）、G5（`MOVES` 时间表可驱动回合演出）· N1 N2 N3 N4 N5 N6 N7 N9 N10（warp、dash、tackle）N11（barrier、shield、pyramid）· 提议的 N12（pillar 的警告圈）。

---

### 1.2 humpalumps__ultra-elements

**来源与协议**：MIT。改编自 three.js、lil-gui、Ultra Water、Evan Wallace 的 WebGL Water、Dave Hoskins、Inigo Quilez，均为 MIT（`THIRD_PARTY_NOTICES.md`）；论文和演讲只作技术参考，代码自写。可引用。

**技术栈**：three r186 + **WebGL2**（GLSL `RawShaderMaterial`，不是 TSL；`PLAN.md` §2.1 明确选了 WebGL2），Vite，lil-gui。

**架构（CodeGraph）**：
- 施法池 `Casts`（`src/spells/cast.js:22-103`，`MAX_CASTS = 16`，池满时回收最老的那条）。相位机为 `charge → release(瞬时) → travel → impact → linger → done`，`shape` 决定是否有 travel：projectile 要积分飞行，beam 在按住期间持续，strike/area/self 跳过 travel。
- 法术模块的约定（`src/spells/_template.js`）：`params/ranges`（GUI）、`kinds`（颗粒行为）、`timing`（各相位时长）、`create(fx)` 返回 `{phase(c,name), update(c,dt)}`；每次施法的状态放在 `c.data` 里，`update` 中禁止分配内存。
- GPU 颗粒池 `Particles`（`src/vfx/Particles.js:532-863`）：三张 RGBA32F 状态纹理，由一次 MRT 绘制写入；行为写在 **kind 表纹理**里（Niagara 式参数，不是代码），所以 `setKind()` 只改纹素、不重编译（`Particles.js:576-580`）；`emitter().rate()` 用小数累加器，低发射率也能出颗粒（`:749-753`）。
- 公共模块：`Shockwaves`（冲击壳加地面环，池 16，一次 instanced 绘制）、`Spikes`（4 种岩刺加 4 种冰刺共用一个顶点缓冲，每种材质一次绘制）、`Sigils`（SDF 法阵，按弧长揭示）、`Ribbons`（历史拖尾或解析拖尾）、`Bolts`、`GroundField`（40×40 m 反应场）、`FluidVolume`、`ParticleFluid`（FLIP）、`Metaballs`、`Lens`。
- 相机手感放在相机上，不放在后处理里：`CameraRig`（`src/engine/camera.js`）。

**特效清单与分类**：39 个法术，覆盖 10 种元素（雷、火、水、冰、土、风、虚空、光、酸、奥术）外加 3 个混合（冰雷、火风、虚空火）。每元素 2 个基础形态加 1 个英雄法术，再配 1 个混合；`SPELLBOOK.md` 还为每元素准备了 8 个待做设想，按形状分类（projectile、area、beam、self、strike、summon、volley）。

**时间结构与分层**：
- 每个法术的评判三原则（`SPELLBOOK.md`）：**剪影**（一帧可认，缩略图也能认）、**时间线**（预兆 → 释放 → 冲击 → 余波，绝不“出现后淡出”）、**世界响应**（地面场、光、力、假人、水池都要有反应）。
- 时长表（`timing`，单位秒）：

| 法术 | charge | impact | linger | sustain |
|---|---|---|---|---|
| 模板 | 0.4 | 0.15 | 1.5 | — |
| Fireball | 0.7 | 0.25 | 5 | 2.6 |
| Thunderstrike | 0.6 | 0.8 | 1.6 | 1.8 |
| Arcane（基础） | 0.55 | 0.12 | 1.1 | — |
| Glacial Spike | 0.8 | 0.3 | 6.5 | — |
| Supernova | 1.8 | 1.4 | 3.4 | — |
| Thunderstorm | 1.6 | 0.3 | 11 | — |
| Absolute Zero | 1.3 | 0.25 | 6 | — |
| Portal | 1.2 | 2.4 | 2.0 | — |

- Fireball 的完整分层（`PLAN.md` §3 Fire）：
  - 蓄力 0.7 s：光线步进的种子从 0 长到 0.35 m，1.5k 火花螺旋收拢，热浪扭曲，光源闪烁渐亮。
  - 释放：0.08 s 枪口扇面，加一个小后坐震屏。
  - 飞行 18 m/s：火焰颗粒 600/s，寿命 0.5 s，尺寸 0.2→0.7 m，温度 2200→900 K；**寿命到 60% 时自发光淡出、吸收淡入，变成黑烟**；余烬 200/s，寿命 2.5 s；16 点核心拖尾。
  - 冲击 0.2 s：火球状爆炸体 0.25 s 内长到 r=3 m，2k 火花，400 颗地面尘环，800 颗火焰爆散，600 张大烟片；光源 40，τ=0.3 s；trauma 0.5、FOV 冲击、50 ms 顿帧；地面 splat heat 1.0、char 0.8、r 2.5 m。
  - 余波 5 s：heat>0.4 的地方长出地面火焰（≤1.5k），风推烟柱，地缝余烬冷却 3–5 s。

**关键参数与数值（震屏、FOV、顿帧全表）**：

```js
// humpalumps__ultra-elements/src/engine/camera.js:46-62 (MIT)
shake(trauma, freqHz = 15, delay = 0) {
  if (!(trauma > 0)) return;
  if (delay > 0) {
    let slot = this._queue[0];
    for (const q of this._queue) if (q.t <= 0) { slot = q; break; } else if (q.t > slot.t) slot = q;
    slot.t = delay; slot.trauma = trauma; slot.freq = freqHz;
    return;
  }
  // same-ish frequency: same source, trauma adds; else a free slot, else the weakest one
  let slot = null, weakest = this._src[0];
  for (const s of this._src) {
    if (s.trauma > 0 && Math.abs(s.freq - freqHz) < 0.2 * freqHz) { slot = s; break; }
    if (s.trauma < weakest.trauma) weakest = s;
  }
  if (!slot) { slot = weakest; slot.trauma = 0; slot.freq = freqHz; }
```

trauma=1 时的幅度：偏航 2°、俯仰 2°、滚转 3°、位移 0.06 m（`camera.js:12`）；衰减 1.5/s；顿帧期间时间缩到 ×0.05；震屏在顿帧期间照常进行。FOV 冲击的包络（`camera.js:110-111`）：`u<0.2` 时线性升到峰值，之后按 `((1−u)/0.8)²` 回落。

各法术冲击参数汇总（`grep fx.rig.*` 全量，`src/spells/**`）：

| 法术（冲击时刻） | trauma @ Hz | FOV 冲击（度 / 秒） | 顿帧 |
|---|---|---|---|
| Fireball 爆炸 | 0.5 @12 | 3 / 0.08 | 50 ms |
| Phoenix 俯冲 | 0.55 @12 | 3.5 / 0.09 | 60 ms |
| Meteor（土）落地 | 1.0 @7 + 0.4 @18 | 3.5 / 0.14 | 60 ms |
| Upheaval | 0.35 @6 | 2.5 / 0.12 | 40 ms |
| Lava Geyser | 0.6 @7 + 0.25 @16 | 2.6 / 0.12 | 50 ms |
| Fissure | 0.55 @7 + 0.25 @16 | 2.2 / 0.12 | 50 ms |
| Thunderstrike | 回击 2° / 0.06 s，顿帧 30 ms；雷声 0.55 @30（按距离延迟） | 2 / 0.06 | 30 ms |
| Thunderstorm 每击 | (0.08+0.08p) @22 + (0.12+0.1p) @28，后者延迟 dist/343（≤0.2 s） | 首击 1.6 / 0.06 | 首击 40 ms |
| Ball Lightning 爆 | 0.6 @22 | 2.5 / 0.07 | 60 ms |
| Frozen Lightning | 0.45 @24 | 2 / 0.06 | 50 ms |
| Glacial Spike | 0.35 @16 | 1.5 / 0.06 | 40 ms |
| Absolute Zero 碎裂 | 0.55 @12 | 2.5 / 0.08 | 60 ms |
| Solar Flare | 0.5 @12 | 2.5 / 0.08 | 60 ms |
| Judgment | 0.6 @13 | 2.6 / 0.08 | 50 ms |
| **Supernova（最重）** | **1.0 @12** | **5 / 0.25** | **80 ms** |
| Singularity 坍缩 | 0.65×cp @13 | 3.5 / 0.09 | 70 ms |
| Tsunami 拍击 | 0.7 @9 | 2.2 / 0.12 | 50 ms |
| Dust Devils 合并 | 0.32 @8 | 1.6 / 0.1 | 35 ms |
| Wind Slash | 0.2 @14 | — | 30 ms |
| Starfall 主星 | 0.5 @13 | 2.5 / 0.08 | 60 ms |
| 持续隆隆（地震类） | `dt×1.9–2.4×(0.3+k)` @8 | — | — |

规律：**土 6–9 Hz，水 4–9 Hz，火 9–12 Hz，冰 12–24 Hz，雷 22–30 Hz**；持续震动用 `dt×速率` 累加，冲击用一次性加量；大招 trauma 0.5–1.0、FOV 2.5–5°、顿帧 50–80 ms；小命中 trauma 0.05–0.2，不加 FOV 冲击也不顿帧。

**性能数据（全组最硬）**：
- RTX 3060、Chrome、ANGLE/D3D11、High 档、4×MSAA、3.3 MP；用 fence 计时到 GPU 完成；“worst”取最慢的 0.25 s 窗口。39 个法术最坏 2.21–3.34 ms、平均 2.00–2.91 ms；预算为“单法术峰值 3 ms，视觉收益大时可放到 4.5 ms”，34/39 达标；Thunderstorm 3.34、Meteor 3.32、Geyser 3.18、Fireball 3.07、Dust Devils 3.07 超标。
- 空闲 1.37 ms，34 个 draw call（opaque 0.21、post 0.11、refract 0.09）。
- 手机 OnePlus Nord 4（Adreno 732）Low 档、分辨率 0.6、2×MSAA：最坏 5.6–8.7 ms、平均 5.2–7.1 ms，全部在 16.7 ms 以内；实际循环 57.2 fps，5% 帧掉 vsync，首轮编译最坏帧 216 ms。
- 冷启动约 24 s，几乎全是逐个编译着色器（复访 9 s）；包体 1.8 MB JS（gzip 后 567 kB）。
- 各 pass 预算（`PLAN.md` §4）：sim 0.12、reflect 0.25、opaque 0.7、refract 0.2、lines 0.2、fx 0.9、fxComp 0.12、lens 0.15、post 0.3，合计 ≤3.0 ms。各元素 FX 预算 0.5–1.2 ms；**占屏约 15% 的爆炸约 1.2 ms**。
- 分档（`src/engine/quality.js`）：

| 档 | 分辨率 | MSAA | FX 缓冲 | 颗粒池 | 碎块 | 体积步数 | 发射倍率 | bloom 级数 |
|---|---|---|---|---|---|---|---|---|
| low | 0.6 | 2 | ½ | 256×128（32k） | 512 | 12 | 0.35 | 3 |
| medium | 0.85 | 4 | ½ | 512×256（128k） | 2048 | 16 | 0.7 | 6 |
| high | 1 | 4 | ½ | 512×512（262k） | 4096 | 24 | 1.0 | 6 |
| ultra | 1 | 4 | 1 | 1024²（1M） | 8192 | 32 | 1.6 | 6+变形光 |

- 自动降档：2 s 内超过 4% 的帧掉 vsync，就依次降发射、体积步数、FX 缓冲，再以每次 0.05 降分辨率，下限 0.5；仍有超过 1/4 的帧掉 vsync 就锁 30 fps。切档要重编译，自动降档只动 uniform 和尺寸。

**值得借鉴的写法**：
1. **光敏闸门**：

```js
// humpalumps__ultra-elements/src/main.js:100-106 (MIT)
// reduced-motion aware flash (WCAG 2.3.1: at most 3 flashes per second)
flash(amount) {
  const now = performance.now();
  fx._flashes = (fx._flashes ?? []).filter((t) => now - t < 1000);
  if (fx.reduced && (fx._flashes.length >= 3 || amount > 0.3)) amount = Math.min(amount, 0.15);
  fx._flashes.push(now);
  post.params.flash = Math.min(2, Math.max(post.params.flash ?? 0, amount));
```

“减少闪光和震屏”开关默认跟随系统的 `prefers-reduced-motion`：闪光封顶、重击次数限制到每秒 ≤3 次闪光、禁用反相、震屏 ×0.25、关闭顿帧和 FOV 冲击（`PLAN.md` §5）。Thunderstrike 无论滑杆怎么设，最多 3 次闪光（`spells/lightning.js:327`）。
2. **冲击壳**：半径按爆炸波曲线 `r0 + (r1 − r0)·x^0.4`（Sedov-Taylor 定律 r ∝ t^0.4）；自发光按 `(1−x)³` 衰减；扭曲在 5% 起势后按 `(1−x)^1.5` 衰减；扭曲量用“壳所在深度处的视在位移米数”表达，所以远处弯得少（`Shockwaves.js:5-13`）。默认 `radius0 0.2, radius1 6, duration 0.6, thickness 0.6, distortion 0.12`（`:107`）。
3. **细线抗锯齿（phone-wire AA）**：法阵线条至少画 0.6 px、拖尾至少 1.5 px，不够的宽度折成亮度。远处的法阵因此变暗而不是闪烁（`Sigils.js:9-10`、`Ribbons.js:16-17`）。适合俯视、远景的 G3/G8。
4. **地面反应场**：A 通道 =（heat, char, wet, frost），B 通道 =（crack, acid, corruption, glow）；只局部更新（最多 4 个快速框，其余分 32 条轮转扫描带）；fp16 慢衰减用随机舍入（`GroundField.js:5-22`）。元素之间的组合（冰后接火出蒸汽、湿地导电）不需要逐对写代码。
5. **kind 表纹理**：颗粒行为参数化后，GUI 滑杆直接写纹素，不重编译。这是“调参实验室”能实时调的技术前提。
6. 世界级要点清单（`PLAN.md` §10，可以直接作为 eval 的加分项）：地面是被颗粒涂抹的反应模拟；所有法术共享力场、遮挡物和冲击；颜色有物理依据（黑体辐射 LUT）；雷声按声速延迟；trauma 按源频率分；实验室透明（overdraw 视图、相位条、慢放、逐帧、确定性截图 URL、每法术峰值和平均表）；正午模式验证白天可读性；零资源。

**坑与限制**：WebGL2 加 GLSL，要上 TSL 主线必须重写着色器（思路和数值可直接用）；冷启动 24 s，我们要做并行或懒编译；README 自己列了一批视觉缺陷（Tidal Lance 侧看像扁带、Rift 的脉络偏霓虹等）；Glacial Spike 会直接穿过 Aegis 护盾，说明法术之间的交互没有统一的阻挡语义。

**矩阵坐标**：S4（主）、S6（虚空、奥术）、S8（Black Flame）· G1、G3（自带 Top-down 和 Phone 镜位）、G5（单次施法演出）· N2 N3 N4 N6（Portal）N7（Supernova、Thunderstorm）N11（Aegis、Ice Wall）、N13（地面场）。

---

### 1.3 bgbg108555__vfx3d-arsenal

**来源与协议**：MIT，可引用。README 自称 398 个预设、18 类；资源有 66 张 webp 贴图（其中 27 张法阵、8 张地面贴花、17 张 4×4 序列帧、14 张 UV 图）和 24 个 BMesh 模型（另附 Blender Python 生成器；未执行）。

**技术栈**：three r187 + WebGL2（GLSL `ShaderMaterial`、`UnrealBloomPass`，即 EffectComposer 路线），零依赖的 Node CLI 导出 glb/obj/zip。界面中英（繁体）双语。

**架构**：
- 注册表 `MOVES_3D`（`src/moves3d.js`）= 旗舰手写预设（按 `CAT_ORDER` 排序）+ PixelFX 批量预设。
- 手写预设的 schema（`src/presets_melee_fire.js:20-60` 示例）：`{id, cat, cls, title, codeId, duration, releaseTime, peakTime, contactTimes[], hitbox{kind,cx,cz,radius}, specNotes[], setup(fighter,dummies,palette), keyframes[{t,ease,pose}] ...}`。**带命中时刻和判定盒**，这点比多数纯视觉库更接近玩法。
- 批量预设：`makePixelFxPreset([codeId, cat, cls, title, arch, loadout, palKey, sigil, flipbook, desc])`（`src/presets_pixelfx_1.js:123`）用 13 个原型生成。
- 运行时：`GpuSparkPool3D`（1024 槽，在顶点着色器里按出生时间解析算轨迹）+ `NiagaraMicroPool3D`（CPU 4096，带黑体冷却、首次落地子火花、SDF 碰撞）（`core3d.js:1430-1435`）；吟唱系统 `createChantAwareSession`（`chant_system3d.js`）。

**核实结果（398 是真的，但“398 个设计”不成立）**：
- 用脚本逐文件数（`grep id:` 加 spec 行）：手写 **166 个** = aaa_showcase 12 + bow 15 + buff_debuff 22 + chant_summon_zone 28（吟唱大招、召唤领域、算法演示三组）+ charge 16 + cosmic_holy_dark 13 + defense_props 13 + heal_support 16 + ice_volt 8 + leap_spells 14 + melee_fire 9。
- PixelFX 批量 **232 个**，来自 13 个原型：blast 33、loot_ui 28、scifi_holo 26、proj_shot 23、melee_cut 20、portal_soul 18、water_fountain 17、weather_sky 14、ice_form 13、critter_3d 11、cone_jet 11、volt_arc 9、flame_loop 9。分组名（impacts/、projectiles/、spawn/、arcane/、moves/、transitions/、pickups/、ui/、weather/、critters/……）沿用了 pixelfx 系列的命名，每个预设固定时长 `dur = 2.35`（`presets_pixelfx_1.js:132`）。
- 166 + 232 = **398 ✔**。但真正独立的设计约为 166 个手写加 13 个原型；后面 232 个是“同一原型换色、换贴图、换武器”。
- 品质抽样：从手写预设中按正则抽到 50 个时间字段，各类 `releaseTime` 中位数 0.18 s（defense）到 0.42 s（volt）；`peakTime` 中位数 0.58–0.96 s；`duration` 中位数 1.9–2.75 s，几乎全部落在 2–2.75 s。说明时长是按展示循环设的，不是按玩法调的。手写预设都有 `specNotes` 和逐关键帧的姿态，质量中上；批量预设质量取决于原型。
- 自带测试（`tests/check-fx3d.mjs` 等，未运行）宣称在 120 Hz 下验证 398 个预设的吟唱因果（吟唱期间不许提前命中）和“武技零法阵”。

**分类法（18 类）**：bow、aaa_env、heal_support、summon_zone、gamedev_algo、melee、defense、charge、buff_debuff、leap_spell、ui_fx、fire、ice、volt、arcane、holy、shadow、earth。**值得借的规则**：武器、武技类（170 个）严禁生成魔法阵，冲击感只靠刀光拖尾、新月刀弧、步法气流、音爆环、地面刀痕和火花；法术类则有 9 种吟唱模式加因果锁。

**参数工作台**：aoe 缩放、range 缩放、地面残留 linger 缩放（默认 1.65 倍）；T1–T4 四档（T1 SVG 矢量单色、T2 程序噪声、T3 高清序列帧、T4 全 3D 加物理）；`F` 冻结在峰值帧；`?select=` 深链；3×3 多视口；overdraw 热力图（1× 冷蓝到 8× 以上白热）。

**打击感数值**：大招终结顿帧 `fighter.hitStop = 0.06–0.10 s`（`presets_aaa_showcase.js:292,416,535,637,726,1004`、`env_fx3d.js:1689`）；每次冲击波 trauma 加 `clamp(strength×0.42, 0.14, 0.52)`（`core3d.js:1506`）。

**调色板**：16 套 7 级梯度（`core3d.js:58-75`，从暗到白，例如 `fireInferno: #1a060d → #5c0916 → #bf1911 → #f75c0e → #ffb524 → #dffaff → #fff`）。特点是每套的倒数第二级都偏冷白（如 `#dffaff`），用冷白高光去压暖色。

**坑与限制**：GLSL 加 EffectComposer，要上 TSL 主线就得重写；预设时长统一，需要逐个按玩法重调；批量部分重复度高；单文件 HTML 版 16.8 MB；README 的营销用语（“AAA”“Production-Ready”）与实际不符。

**矩阵坐标**：S2 S4 S5（八卦、奇门、符箓法阵）S6（scifi_holo）S7（T1 矢量档）· G1 G3 G5 G4（muzzle 枪口火焰类预设）· N1–N11 基本全覆盖（广而浅）。

---

### 1.4 00vchannel__00GameDevs-VFX-Library

**来源与协议**：仓库**没有 LICENSE 文件**；`ASSET-LICENSE.md` 说明“从网站导出的原创特效代码按 MIT”，范围不含网站界面、品牌、头像和宣传图。**仓库里没有任何特效代码**，只有 4 个 GIF（golden-chain-rain、dimensional-rend、darkchain-detonation、black-hole）和多语 README。按要求：只描述思路，不贴代码。

**内容与思路**：
- 一个在线库：选特效 → 在浏览器预览 → 调颜色、大小、速度 → 一键复制 Three.js 模块代码。
- 面向 AI 的集成：`llms.txt` 加机器可读目录 `catalog.v2.json`，`integration.type` 分 `scene-object` 和 `postprocess` 两条集成路径；要求核对 SHA-256、保留目录版本和协议声明；测试“播放、停止和重播、清理”三件事。
- 特效类别（从 GIF 推断）：锁链雨（N3、N7）、空间撕裂循环（N6）、暗链缠绕后爆（N4 束缚加 N1）、黑洞弯曲网格（后处理扭曲，N7）。

**可借鉴**：“目录 + 集成类型 + 校验 + 生命周期三测（播放 / 停止重播 / 清理）”的交付规范，可以写进 `game-vfx-eval`：每个特效都要测 `play → stop → replay → dispose` 不泄漏。

**协议风险**：（1）仓库本身无 LICENSE，“导出代码 MIT”只对网站导出物成立，本仓内容不能当作 MIT 代码源；（2）`AI-GUIDE.md` 要求 AI 在下载成功后按官方流程“上报下载事件”，这是**对 AI 的外发指令**，本次未执行，后续写技能时也不应照做（属于外部内容里的指令性文字）。

**矩阵坐标**：S6 S8 · G1 G3 · N1 N3 N4 N6 N7。

---

### 1.5 iamtechartist__spell-vfx-pack

**来源与协议**：MIT，覆盖代码、3D 模型（法师 11 段动画、庭院）、声音和图片；Techartist 的名称和 logo 不在协议内；石材贴图来自 Poly Haven，CC0。可引用。

**技术栈**：three **0.187.0**（与我们首版同版本）、WebGPU、TSL；`BloomNode` 加 FXAA；Vite。**需要 WebGPU，没有回退**（README：“需要支持 WebGPU 的浏览器”）。

**架构**：
- `src/stage.js`：不依赖 three 的“固定事实”，包括站位、灯位和**每个法术的节拍表**；画面（`main.js`、`spells/`）和声音（`sound.js`，在 worker 里离线合成）读同一张表，所以“不会漂移”。
- `src/spells/*.js`：每个法术是**自己时钟的纯函数**。`enter()` 把带绝对时间的请求预排进各个池（bursts、rings、dust、chunks），`sim(t)` 驱动流体发射器，`update(t)` 每帧画出当前时刻；时间条可以跳到任意时刻。
- 共享池（`src/fx/`）：bursts 1500（火花和余烬的整条轨迹都是年龄的公式）、dust 56（体积尘）、glows 40、rings 10、chunks 44、地面标记写在地面着色器里（陨坑、裂纹、焦痕、霜）。3 盏共享移动光，其中 1 盏投影。
- 火与烟：GPU 流体解算加光线步进（`sim.js`、`volume.js`），火球、火柱、陨石爆炸都跑在上面。

**特效清单**：8 个攻击法术：Fireball、Flame Pillar、Chain Lightning、Rock Spike Wave、Ice Lances、Meteor、Arcane Missiles、Spirit Blades（9 把光剑）。

**时间结构（节拍表，秒）**：

```js
// iamtechartist__spell-vfx-pack/src/stage.js:47-54 (MIT)
fireball: { charge: 0.9, release: 1.76, hit: 2.1, end: 6.4 },
pillar: { seal: 0.8, heat: 1.9, erupt: 3.18, spent: 4.9, end: 8.2 },
lightning: { charge: 0.6, strike: 1.55, again: [1.55, 1.93, 2.32], last: 2.75, end: 5.6 },
spikes: { raise: 0.5, slam: 1.69, reach: 2.3, crumble: 4.9, end: 7.0 },
ice: { frost: 0.9, lances: 1.5, cage: 1.9, shatter: 3.3, end: 7.2 },
meteor: { rise: 0.5, call: 1.5, sight: 1.9, hit: 3.3, land: 4.6, end: 8.4 },
missiles: { gather: 0.75, launch: 2.3, gap: 0.12, flight: 0.55, count: 6, end: 5.8 },
blades: { summon: 0.85, aim: 1.95, launch: 2.3, gap: 0.085, flight: 0.3, count: 9, burst: 4.75, end: 7.4 },
```

可读出的规律：预兆段（charge/seal/raise/gather/summon）0.5–0.9 s 开始，**从开始预兆到命中 1.2–2.4 s**；命中后的余韵占总长的 50–70%（例如 fireball 命中在 2.1 s，结束在 6.4 s）。连发间隔：飞弹 0.12 s、光剑 0.085 s；单发飞行 0.3–0.55 s。陨石有一个“看见”节拍 `sight`（1.9 s，比命中早 1.4 s），是典型的预警节拍（N12）。

**Fireball 分层清单**（`spells/fireball.js:44-60`）：聚气火花 110 颗向手部收拢 → 出手扇面 50 颗（3–7 m/s 方向锥）→ 沿途 8 段拖尾，每段 14 颗 → 命中爆散 340 颗（3–14 m/s，重力 8）→ 延迟 0.05 s 的余烬 130 颗（寿命 1.5–3 s，闪烁 0.7）→ 地面环（3.4 m，0.55 s）加正面环（1.9 m，0.34 s）→ 7 团扇形贴地尘 → 10 块飞石。光源的“钟形”包络 `bell(a, rise, decay)`：命中光 440×bell(a, 0.03, 0.3)，glow 用 rays 6 和 bell(a, 0.02, 0.08)。目标石头会升温、留焦痕，地面留烧痕。

**震屏与提亮（无顿帧）**：

```js
// iamtechartist__spell-vfx-pack/src/main.js:198-205 (MIT)
// a short kick of the camera: `a` seconds since the blow, how hard
kick(a, amount = 1, rate = 6.5) {
  if (a <= 0) return;
  const k = Math.exp(-a * rate) * Math.min(1, a / 0.04) * amount;
  S.shake.x += Math.sin(a * 71 + 0.3) * 0.11 * k; S.shake.y += Math.sin(a * 93 + 1) * 0.09 * k; S.shake.z += Math.sin(a * 57 + 2) * 0.05 * k;
},
// the picture brightens for a moment
pop(a, amount = 0.35, rate = 7) { if (a > 0) S.flash += amount * Math.exp(-a * rate) * Math.min(1, a / 0.05); },
```

各法术取值：meteor kick 1.9（rate 5.5）、pop 0.28；fireball kick 1.1、pop 0.22；pillar 1.0 / 0.2；spikes 两次 0.7 → 1.25、pop 0.14；ice 0.55 → 0.9、pop 0.18；lightning 每次重击 kick 0.4、pop 0.2（rate 13）；飞弹每颗 0.22 / 0.06；光剑每把 0.2，爆发时 0.9 / 0.04。规律：**震屏起势 40 ms，提亮起势 50 ms，都是指数衰减；提亮强度 ≤0.28，属于“提亮”，不是闪白**。震屏是“距冲击多少秒”的纯函数，因此可以拖动时间轴，而且结果确定。

**声音**：无音频文件；每个法术的音轨在 JS 里按同一张节拍表合成，在 worker 里一次渲染完，再锁到法术时钟上（`sound.js`、`tools/sound.mjs`）。

**性能数据**：README 没有给帧时间；火焰合成在 3/4 尺寸上进行（`main.js:174`，注释 “the fire at three-quarter size”）。池容量见上。

**坑与限制**：没有 WebGL2 回退；所有法术打同一个固定目标（stage 里写死），要游戏化就得把 `HIT` 参数化；没有命中事件，节拍表就是事件，需要包一层 `on('hit')`。

**矩阵坐标**：S4（夜景写实）· G5（单次施法演出、回合制大招）、G1 · N1 N2 N3 N5（Spirit Blades 的光剑拖尾）N7 N12（陨石 sight）。

---

### 1.6 achrefelouafi__VFXPlaygroundGen2ThreeJS（“VFX Shots”）

**来源与协议**：MIT（作者 Chiro），可引用。仓里提交了 Blender 生成脚本和 `__pycache__/*.pyc`（未执行）。

**技术栈**：three r185 + WebGPU + TSL，Vite 8；Puppeteer 检查脚本（`tools/livecheck.mjs`、`colourcheck.mjs`，未运行）。

**架构（CodeGraph）**：
- `AbilityManager.cast()`（`src/abilities/AbilityManager.js:95-112`）：对象池加 `MAX_CONCURRENT` 并发上限，超出时销毁最老的。
- `ShotAbility`（`src/abilities/shots/ShotAbility.js:20-93`）：锚定在施法点，只由本地时钟 `t` 驱动，子类实现 `onSpawn/onUpdate(t,dt)`。
- `App.seekTo(id, t)`（`src/core/App.js:392-420`）：重新设种子、重新施法，再以固定 1/60 s 步进到目标时刻，所以任意时刻都得到同一帧，支持 `?shot=<id>&t=<s>&hud=0`。
- `config/settings.js`：**设置就是 API**。着色器、颗粒和光源每帧都读它，编辑器直接绑定，不重建任何东西；`global` 里有 timeScale、glow、particleCount、cameraShake、explosionIntensity、adaptiveResolution、targetFps 55 等 20 多个全局倍率。
- `retint.js`：按“色相偏移、饱和度、亮度比相对默认值”的方式给手写的字面颜色重新着色，换一个主色就能给整个法术换色，默认外观保持原样。

**特效清单**：10 个电影感法术：Prism Cathedral、Mercury Hydra、Solar Lotus、Chrono Fracture、Aurora Leviathan、Sand Djinn、Cryo Dendrite Nova、Abyssal Spore Bloom、Orbital Lance、Banshee Requiem。每个都有 200 多个可调项，还有 MOBA 施法模式（带瞄准指示和区域指示）。

**时间结构（最细的分镜式写法）**：时间常量按**参考分镜帧**标注，帧间隔 0.15 s（f01=0.15、f02=0.30……f29=4.35），总长 6.5 s：

| 法术 | 关键时刻（秒） |
|---|---|
| Orbital Lance（`OrbitalAbility.js:57-69`） | 红色激光瞄准 0.03 → 天空星闪 1.08 → 光束砸下 1.56，触地 1.62 → 焦散圆盘 1.82–3.68 → 陨坑 2.22 → 蘑菇云 2.40 → 光束收窄 2.48，熄灭 3.06 → 冷却 4.45 → 结束 6.5 |
| Cryo Dendrite Nova（`CryoAbility.js:52-70`） | 冲击 0.37 → 星芒结束 0.96 → 冰刺长出 0.66–1.32 → 冰穹 1.00–1.78 → 蕨状霜 1.30–1.82 → 核心点亮 1.84 → 裂纹 1.88 → **碎裂峰值 3.04** → 淡出 4.55 → 结束 6.55 |
| Chrono Fracture（`ChronoAbility.js:61-73`） | 表盘入场 0.18 → 地面脉冲 0.66 → 冻结爆发 1.44 → 假人浮起 1.56 → 六角地砖抬起 1.72 → 倒带开始 3.28 → 回弹 3.34 → **峰值 3.45** → 沙漏 3.66 → 淡出 4.65 |

共同规律：**预警或瞄准 0–1.5 s → 主冲击约 1.5 s → 峰值约 3.0–3.45 s（总长的 47–53%）→ 4.45–4.65 s 开始约 2 s 的淡出**。这是“大招演出（N7）”的模板时长。

**打击感数值**：

```js
// achrefelouafi__VFXPlaygroundGen2ThreeJS/src/effects/CameraShake.js:47-60 (MIT，省略空行与注释行)
    // Quadratic falloff: perceptually linear shake for a linear trauma decay.
    const shake = this.trauma * this.trauma;
    const t = this._time * this.frequency;
    const nx = Math.sin(t * 1.0) * 0.6 + Math.sin(t * 2.31 + 1.7) * 0.4;
    const ny = Math.sin(t * 1.37 + 4.2) * 0.6 + Math.sin(t * 2.79 + 0.3) * 0.4;
    const nz = Math.sin(t * 0.83 + 2.9) * 0.6 + Math.sin(t * 3.11 + 5.1) * 0.4;
    this._offset.set(nx, ny * 0.7, nz).multiplyScalar(shake * 0.55);
    this.rig.shakeOffset.copy(this._offset);
    this.rig.shakeRoll = nz * shake * 0.035;
    this.trauma = Math.max(0, this.trauma - this.decay * dt);
```

各法术冲击：`shake.add(amount, decay, freq)`，Cryo 0.16 → 0.24（decay 4–5/s，24 Hz）、Djinn 0.24（4.4，24 Hz）、Orbital 0.22（4.4，26 Hz）、Solar 0.18（2.4，22 Hz）、Chrono 0.08 → 0.16、Mercury 0.038–0.075、Spore 0.07、Banshee 0.15。trauma 普遍偏小（≤0.24），衰减快（2.4–5.5/s），频率 18–26 Hz，属于“电影镜头的轻震”。全屏 flash 强度 0.010–0.014（极弱）。**没有顿帧**（展示型，不是动作游戏）。

**性能**：自适应分辨率，目标 55 fps，帧时间超过目标的 1.08 倍时降分辨率（`App.js:799-801`）；README 没有给帧时间数据。

**坑与限制**：Banshee（`BansheeAbility.js:896`）和 Spore（`SporeAbility.js:1426`）调用 `flash.trigger(数字, 数字, '#颜色')`，与 `ScreenFlash.trigger(color, strength, decay)` 的签名不一致，**疑似 bug**（见 §5）；单个法术文件 1100–2150 行，硬编码很多，按 6.5 s 展示片设计，进游戏需要裁短；只支持 WebGPU（Chrome/Edge 113+）。

**矩阵坐标**：S4 S6（Prism、Orbital）S8（Banshee）S5 近似（Chrono 的黄铜表盘不算仙侠，不计）· G3（MOBA 模式）、G5 · N3 N4（Chrono 冻结、Cryo 霜冻假人）N7（全部）N12（Orbital 红色激光）。

---

### 1.7 sparklecatta-lang__XSXB-Slash（刀光加格挡，本组第二核心）

**来源与协议**：MIT。内置贴图是 AI 生成或工具生成的（文件名如 `banana_flash_*.jpg`），声明“不取自任何游戏、可随意使用”；音效由作者用 AI 生成。可引用（注意 AI 生成资产的权属声明只来自作者自述）。

**技术栈**：网页端是单文件 `index.html` 加 `assets/parry/*.js`，**three r160 WebGL**，import map 从 jsdelivr CDN 加载（`index.html:742-743`，需联网）；引擎端有 Unity（Built-in/URP C# 加 shader）、Godot 4（gd 加 gdshader）、UE5（C++ 组件加 hlsl/ush 加 Python 安装器）。

**架构**：
- 配方即契约：刀光 `format "XSXB-Slash-recipe" v1`（`docs/SPEC.md`），格挡 `format "xsxb-parry" v1`（`docs/SPEC_PARRY.md`）。单位是米和秒，颜色是线性 RGB 加单独的 HDR 倍率，贴图全是线性灰度遮罩（sRGB 关）；换效果只换导出包，不改代码。
- 格挡编排 `angles(t,P)`（`assets/parry/parry_core.js:259-273`）：在一个 `CYCLE = 1.9 s` 的循环里，`T0 = 0.42 s` 为接触（`parry_core.js:63`）。

**刀光规格要点（SPEC.md）**：
1. 条带采样：每帧（网页端 240 Hz）记一个样本 `{tip, dir, t, dist}`；`w = widthM·(1 − taper·age)`；**UV0 = (age, v)，UV1 = (dist, u)**，U 取年龄而不是长度；帧与帧之间对剑柄位置和刀身向量做 Catmull-Rom 插值，避免快速挥砍时弧线被拉直。
2. **只在攻击窗口内发射**（`emitting` 开关由动画事件驱动），`minTipSpeed` 只是后备；不同挥砍不连成一条。
3. 采样时机必须在动画应用之后（Unity `LateUpdate`、UE PostUpdateWork、Godot `frame_pre_draw`），否则拖尾会落后一帧。
4. 帧率：连招剑尖可达 40–60 m/s，30 fps 下一帧转半圈，任何插值都救不回来；**至少 60 fps 采样**。
5. 像素着色器（每层，规格原文是与引擎无关的伪代码，`SPEC.md:52-70`）：

```
// sparklecatta-lang__XSXB-Slash/docs/SPEC.md:56-66 (MIT)
sv    = 1 - (1 - v) * (1 + windowNarrow * x)          // shape window narrows to the outer edge with age
shp   = sv < 0 ? 0 : SHAPE(u, sv)
m     = MASK(d * maskTilePerM + time * maskPanPerS,  v * maskTileV + x * maskAgeDrift)
det   = lerp(1, m * detailGain, maskAmount)
thr   = erodeBase + pow(x, erodeAgePow) * erodeSpeed + (1 - v) * erodeInner
mg    = m - thr
keep  = saturate(mg * erodeSharp)                      // dissolve
edge  = saturate(1 - mg / max(edgeWidth, 1e-3)) * keep // band at the dissolve edge
hl    = sv < 0 ? 0 : HIGHLIGHT(u, sv)
a     = saturate(shp * det * keep * alpha * smoothstep(0, headSoft, u))
rgb   = color * hdr + edgeColor * edge * edgeGlow + highlightColor * hl * highlight
```

常量：erodeBase −0.12、erodeAgePow 1.5、erodeInner 0.1、maskTileV 0.8、maskAgeDrift 0.15、detailGain 1.6、headSoft 0.005。
6. 示例三层（`examples/fable/recipe.json`，从后往前画）：

| 层 | 混合 | alpha | hdr | widthM | lifeS | taper | erodeSpeed | maskAmount |
|---|---|---|---|---|---|---|---|---|
| body | alpha | 0.96 | 1 | 0.8 | 0.40 | 0.55 | 0.85 | 0.55 |
| inner | additive | 1 | 0.32 | 0.5 | 0.26 | 0.55 | 0.85 | 0.55 |
| gold | additive | 1 | 2.6 | 0.22 | 0.18 | 0.5 | 1.2 | 0.8 |

7. **收尾 finish（4c）**：延尾淡出 `tailOut` 默认 0.08 s，`f = 0.5 + 0.5·cos(π·clamp((t − tEnd)/dur))`，只乘 alpha，宽度和命中判定不变；头部切口 `headCut` 0.22 m、ramp 0.04 s、ragged 0.85、blur 2.5、fade 0.5，靠武器那一端变成不规则、局部模糊的边；溶解 `dissolve` 在年龄 0.4 开始，softness 0.12。
8. **移植自检**（SPEC §5）：debug 1 用红绿显示 UV 方向（刀端黑或绿、尾端红；外缘绿）；debug 2 显示 `frac(dist)`，条纹必须固定在世界里不滑动；debug 0 与 `preview.png` 对比；贴图必须关 sRGB（开了会显得又细又暗）。这几条可以直接写进 `game-vfx-eval`。
9. 网页端预览专属的样式：主体和高光有 11 种（细密丝、粗团块、月牙、碎羽、火舌、刷痕、双层……）；溶解遮罩 14 种（云雾、裂纹、风丝、**墨迹**、烧蚀、**干笔**、孔洞、碎块、水纹、电纹、纸纹、**像素**、波浪、鳞片）；火星 3 种（burst、ember、twinkle）；烟 3 种（rise、ground、wisp）；液体 3 种（spray、drip 悬停 0.12–0.47 s、mist）。墨迹和干笔直接对应 S5 水墨，像素遮罩对应 S1。

**格挡：时序数值（全组最精确的“咬合”节奏）**：

```js
// sparklecatta-lang__XSXB-Slash/assets/parry/parry_core.js:262-265, 272 (MIT)
if(t<T0-.19){b=72;windB=1;}
else if(t<T0){const ki=(t-(T0-.19))/.19;b=72*(1-Math.pow(ki,2.3));windB=1-Math.pow(ki,1.9);}
else if(u<0){b=0;recB=.026*sstep(0,.016,tt);}
else{const r=sstep(.56,CYCLE-T0-hs-.05,u);rebB=(1-Math.exp(-u/.026))*Math.exp(-u/.45);b=26*rebB+72*r;recB=.026*cEnd*Math.exp(-u/.025);windB=r;}
// ...
const tr=tt>=0?P.clash.tremor*Math.exp(-tt/(hs+.07))*Math.sin(2*Math.PI*44*tt):0;
```

四段（以接触时刻 T0 为 0）：
- **蓄力**：攻方刀身在 −0.19 s 前保持后拉 72°，最后 0.19 s 内按 `1 − k^2.3` 加速砍入；守方在 −0.38 s 到 −0.06 s 之间用 easeOut 抬起格挡，**比接触早 60 ms 架好**。
- **咬合顿帧**：从 T0 起持续 `hitstopS`（普通 0.065 s，精防 0.085 s）；武器冻住，守方被压退 0.028 m、弯 5°，压退在 16 ms 内完成。
- **刀身震颤**：44 Hz 正弦，幅度 tremor（普通 0.95，精防 1.25）×1.6°，按 exp(−t/(hs+0.07)) 衰减。
- **弹开**：顿帧结束后攻方回弹，曲线为 `(1 − e^(−u/0.026))·e^(−u/0.45)`（26 ms 起、450 ms 落），峰值 26°；守方外推 4.2°。
- 相机震动：`0.006 m × shake × exp(−t/0.06)`（普通 0.8，精防 1.2）。**特效按真实时间跑，不被顿帧冻住**（SPEC_PARRY §2）。

**格挡：10 层分层清单与两档对比**（`examples/parry_fable/recipe.json`）：

| 层 | 存活 | 普通 normal | 精防 perfect |
|---|---|---|---|
| 星芒 star（白热星芒，加法混合，无深度测试） | 0–0.16 s | hdr 22 · 0.85 m · life 0.11 | hdr 26 · 1.12 m · life 0.135 |
| 打光 light（瞬时点光加高斯光晕） | 0–0.45 s | 强度 14 · 半径 6 m · decay 0.075 | 22 · 7.5 m · 0.095 |
| 闪光圈 flash（球、水波、光环等 6 种） | 0–0.35 s | 0.92 m · opacity 0.55 · hdr 8.5 · life 0.12 | 1.28 m · 0.74 · 11.5 · 0.155 |
| 火花 sparks（240 Hz，三段：burst、arc、ember） | 0–1.7 s | burst 70 颗，3–19 m/s | 105 颗，3.4–21.3 m/s（约 1.45 倍） |
| 拖尾丝 ribbon（6 种飞法） | 0–1.3 s | 关 | 开 · 12 条 · trail 0.26 s |
| 暗烟 smoke（墨色，给亮光做反衬） | 0–1.7 s | 关 | 开 · 10 团 · 暗火花 32 |
| 碎片 debris | 0–1.7 s | 关 | 开 · 26 片 |
| 热浪 refraction（屏幕 UV 偏移，不上色） | 0–0.4 s | 关 | 开 · 30 px@720p · 1.45 m · 0.33 s |
| 音效 sfx | 0–1.8 s | grade 3 · weight 0.32 · resonance 0.24 · 波峰 0.106 s | grade 4 · 0.86 · 0.82 · 0.1396 s |
| 编排 clash | — | 顿帧 0.065 s · 震颤 0.95 · 震屏 0.8 | 0.085 · 1.25 · 1.2 |

（README 把打灯和闪光圈各算一层、铁水点单列一层，合计 10 层；配方把它们归成 8 个键。）

星芒包络：`gain = hdr·smoothstep(0, 0.012, t)·exp(−t/(life·0.38))`，12 ms 起势；闪光圈 `fade = smoothstep(0, 0.008, t)·(1 − t/(1.75·life))^1.35`，alpha 上限 0.92（`SPEC_PARRY.md:38-48`）。
**音画同步**：WAV 的 `peakOffsetS = argmax|sample| / 采样率`；零前导触发时直接从 `peakOffsetS` 处开始播放，让波峰落在第 0 帧；有前导时在 `T_clash − peakOffsetS` 开始播放（`SPEC_PARRY.md:64-71`）。

**导出抽象（值得照搬到 `game-vfx-add`）**：
- 一个配方，三个引擎各一套固定参考实现，换效果不改代码；
- 颜色线性加 HDR 倍率分离，bloom 阈值约 1（Godot/Unity 格挡 0.9）；
- 每层有固定的渲染顺序和混合模式（星芒 ZTest Always 加法；闪光圈预乘 `One, OneMinusSrcAlpha`；烟用 alpha 混合，“永远不是不透明圆片”）；
- 录制 API `?rec=1&mode=parry` 加 `BTG_parryRec.seek(t)`：同样参数加同样 t 得到同样像素。

**坑与限制**：网页端是 r160 WebGL，加 CDN 依赖；刀光的折射、火星、液体、烟在引擎端只记参数，不实现（SPEC 4b）；拖尾必须由 `emitting` 驱动，否则起手和收招也会留痕；3 个引擎的参考代码本次未验证。

**矩阵坐标**：S2 S3 S4 S5（墨迹、干笔遮罩加墨色暗烟）S1（像素遮罩）· G1 G2（精防、弹反）G9（刀光同样适用于横版 3D 渲染）· N1 N5 N11。

---

### 1.8 SahilK-027__Lightning-VFX

**来源与协议**：MIT，可引用。

**技术栈**：three r183 + WebGL（GLSL `ShaderMaterial`）、lil-gui、Vite。单文件 `src/main.js`（约 1870 行），加 7 对 GLSL 着色器（bolt、crack、groundFlash、shockwave、sparks）。

**架构（CodeGraph）**：`LightningEffect` 生成闪电：`fractalPath(start, end, depth, roughness)` 递归中点位移（主干深度 6，支干深度 4，粗糙度 0.42–0.58）；`createBoltMesh()` 把所有支干和所有层**合并成一个网格，一次 draw call**（`main.js:193-232`）；地裂用 `generateCrackBranches()` 递归分叉（`main.js:313-354`）；另有 `spawnSparks`、`spawnShockwave`、地面闪光、碎石。`shakeCamera()` 在 `elapsed ≥ strikeDur` 时触发（`main.js:737-740`）。

**时间结构**：

| 段 | 时长 |
|---|---|
| 劈下 strike（闪电从上往下长出） | 0.15 s |
| 闪电淡出 fade（+tail 0.15） | 1.0 s |
| 地面闪光 groundFlash | 0.45 s（强度 0.35） |
| 冲击环 shockwave | 0.55 s（颜色 #ffb060 → #66b3ff） |
| 地裂揭示 crackReveal → 淡出 crackFade | 0.22 s → 2.8 s |
| 火花寿命 | 0.3–1.3 s（30–40 颗，重力 9.5） |
| 碎石寿命 | 1–2.2 s（3–8 块，重力 18） |

**分层（闪电三层，最干净的核心加辉光范例）**：`layers: [{#4764e1, thick 0.34, alpha 0.18}, {#1072bd, 0.13, 0.55}, {#aceeff, 0.038, 1.0}]`（`main.js:1767-1771`）：外层粗、暗、透明，内层细、亮、不透明；主干的粗细和透明度倍率为 1.5 / 1.0，支干为 0.55 / 0.75；支干 1–3 条，从主干 12–67% 处分出，长度为主干的 22–54%。地裂分细、粗两遍：细的半宽 0.025、alpha 0.55，粗的半宽 0.08、alpha 1.0、淡出更快（×0.6）；裂纹 4–7 条，每条分叉概率 0.72，深度 2。

**打击感数值与问题**：

```js
// SahilK-027__Lightning-VFX/src/main.js:1080-1085 (MIT)
shakeCamera(intensity) {
  const p = this.params;
  this.camShake.x = (Math.random() - 0.5) * intensity * p.shakeXMult;
  this.camShake.y = (Math.random() - 0.5) * intensity * p.shakeYMult;
  this.camShake.decay = p.shakeDecay;
}
```

默认 `shakeOnStrike 1.2, shakeXMult 1.7, shakeYMult 1.5, shakeDecay 0.88`。衰减写成**每帧乘 0.88**（`main.js:1247-1251`），这是反面教材：不同帧率下时长不同（60 fps 约 0.4 s 衰到 5%，144 fps 只要约 0.17 s），而且一次随机偏移后单调回落，不是 trauma 噪声。**全屏叠层 flash**：颜色 #6496ff，alpha 0.6，衰减 exp(−8t)（`main.js:1856-1859`），是 DOM 叠层全屏闪，**违反“禁止全屏闪白”红线**（蓝色也算全屏闪）。自动风暴首次延迟 3000 ms 以上，频率上不会超过每秒 3 次。

**值得借鉴**：三层闪电的数值；“所有支干 × 所有层合并一次绘制”；地裂递归分叉的参数；劈下 0.15 s 后才触发震屏和地面效果（冲击与劈下完成对齐）。

**矩阵坐标**：S2（README 自称 stylized）S6（蓝色电光）· G3 G8（落雷 AOE）G1 · N1 N3 N12（劈下前没有预警，可补）。

---

### 1.9 lejrimostfa__force-field-vfx-threejs

**来源与协议**：MIT，可引用。外观参考 RedefineFX 的 Niagara 力场（独立重做，未用原作资源）。

**技术栈**：three **0.187.0** + WebGPU + **TSL compute**，Vite 8；只支持 WebGPU；首次加载编译约 20 s。

**架构**：3D 气体解算链 `gas/{advect,forces,project,sources,light,solver}.js`，全部是预编译的 compute pass。参数全是 uniform（`gas/params.js`），调参不重建管线。

**关键做法（全部可移植到我们的主线）**：
- 两套网格：气体全分辨率，速度和压力半分辨率，压力求解便宜 8 倍。
- 气体用 MacCormack 平流（保持细丝锐利），速度用半拉格朗日（MacCormack 会出现网格对齐的台阶）。
- 散度为零的湍流：启动时烘一张 48³ 的 3D 纹理，叠 64 个随机波，振幅按 Kolmogorov 斜率 `len^(−5/6)`（`gas/flow.js:6-30`）。
- **烟从火来**：减速的气体失热更快，失去的热量变成烟灰，所以高速射流自己保持干净。
- 不用 three 的光源：火每帧通过扩散喂给低分辨率光照体积，烟、地面和崖壁都读它。
- 渲染：compute 光线步进，加时间滤波和 bloom；**浓火沿自身颜色压缩，保持橙色，不发白**（对应我们“避免过白”的要求）。

**参数（节选）**：

```js
// lejrimostfa__force-field-vfx-threejs/src/gas/params.js:13-30 (MIT)
beamSpeed: uniform(34),
beamR0: uniform(0.3),
beamR1: uniform(0.8),
// Shield: a sphere the gas cannot enter.
shieldC: uniform(new THREE.Vector3(-2.2, 2.0, 0)),
shieldR: uniform(2.1),
wrap: uniform(42),
// Combustion.
burnRate: uniform(2.2),
heat: uniform(0.85),
sootYield: uniform(1.3),
expansion: uniform(1.5),
cool: uniform(1.1),
sootFade: uniform(0.45),
dustFade: uniform(0.35),
```

**性能（分档，`config.js`）**：low 128×64×64、jacobi 16、步进 48、march 0.5；med 192×96×96、24、64、0.5；high 256×128×128、32、96、0.75；ultra 320×160×160、40、128、1。固定 DT 1/60；手机默认 low，未知设备默认 med。README 没有给帧时间。

**矩阵坐标**：S4 · G4（护盾挡射流）G1 · N2（持续射流）N11（护盾）N6（持续火焰）。

---

### 1.10 cortiz2894__flow-shield-effect

**来源与协议**：**无协议文件**。只描述思路，不贴代码、不抄参数文件。

**技术栈**：Next.js 16、React Three Fiber 9、three 0.182、`@react-three/postprocessing`，手写 GLSL（WebGL）。

**护盾思路（来自 README 和常量名的描述）**：
- 外观：三平面投影的**六角网格**（按立方体面选择，接缝处淡化）；**菲涅耳边缘光**；分层 simplex 噪声的**表面流动**；每个六角格随机闪烁；**底部渐隐**（护盾接近地面时溶掉）；**生命值颜色**（随护盾受损从本色过渡到红色）。
- 命中系统：**环形缓冲最多同时 6 个命中**；每个命中从命中点沿表面扩散一圈带噪声的测地线波前；命中点附近的六角格高亮；每次命中按百分比扣护盾生命；可一键重置。默认预设的命中持续约 1.8 s（GUI 默认值）。
- 揭示动画：噪声遮罩溶解出现和消失，溶解前沿发光；可以手动拖动进度。
- 后处理：带阈值的 mipmap bloom，加胶片颗粒。
- 两套场景预设（Default、Droideka），说明同一个护盾着色器靠参数可以从“蓝色科技盾”变成“低透明流动盾”。

**可借鉴（只借概念）**：“命中环形缓冲 N=6”与 rollshade 的 shield 状态（`hitData` 环形缓冲）不谋而合，可以写成 N11 护盾配方的标准结构；“生命值映射到颜色”是 UI 相邻的状态可读性做法（N8、N4）。

**协议风险**：无协议，默认保留所有权利。技能里只能写成“思路参考”，不能出现它的代码和参数文件原文。

**矩阵坐标**：S6 · G4 G8 · N4（护盾状态）N11。

---

## 2 组内横向对比

### 2.1 分类法

| 仓 | 一级分类 | 二级 | 评价 |
|---|---|---|---|
| rollshade | 招式 / 状态 / 场景循环 | 招式按 kind 分 magic、blade、fist、kick、body、support、event；全部 × 11 元素 | **最适合做技能主轴**：“效果种类 × 元素”正交，元素即调色板加行为表 |
| ultra-elements | 元素（10 种加混合） | 形状：projectile、area、beam、self、strike、summon、volley | 元素优先，形状决定相位机 |
| vfx3d-arsenal | 18 个玩法类（武器、治疗、召唤领域、算法……加 7 种元素） | 13 个原型（blast、proj_shot、melee_cut……） | 玩法用途优先；“武技零法阵”规则有价值 |
| spell-vfx-pack | 8 个法术（元素标签） | 节拍名 | 展示型 |
| VFXPlayground | 10 个镜头 | 施法形状 ZONE / LINE | 展示型 |
| XSXB | 刀光 / 格挡 | 格挡 2 档 × 10 层；刀光按层 | 单一需要（N5、N11）做到极致 |
| 00vchannel | 场景物体 / 后处理 | — | 集成类型二分法值得借 |

**建议给 `game-vfx-brief` 的分类主轴**：需要 N（用途）× 元素（色彩加行为）× 形状（是否飞行、持续、范围）。再按武技和法术分开：武技不出法阵，法术必须有吟唱或蓄力，并带因果锁。

### 2.2 时间结构（预兆 → 起手 → 主体 → 冲击 → 余韵 → 消散）

| 仓 | 预兆/蓄力 | 起手/释放 | 主体/飞行 | 冲击 | 余韵 | 消散 |
|---|---|---|---|---|---|---|
| rollshade 近战 | windup 0.07–0.46 s（剑尖星芒在 60%） | release 事件 | 挥砍 0.05–0.24 s | hit 事件，冲击叠层 0.16–0.5 s | 刀身停 0.12 s，身体回正 0.1–0.35 s | 颗粒淡出，`end` |
| rollshade 魔法 | charge 0.18–0.8 s（法阵、收拢颗粒、圆环） | release | 9–40 m/s 飞行，或持续 0.6–3.6 s | hit 或 tick | 烟柱、贴花 | end 在 0.72–4.95 s |
| ultra-elements | charge 0.4–1.8 s | release（瞬时；枪口扇面 0.08 s） | travel 或 sustain | impact 0.12–3 s | linger 1.1–11 s（地面场冷却） | done |
| spell-vfx-pack | 0.5–0.9 s 开始 | 1.5–2.3 s | 飞行 0.3–0.55 s | hit 2.1–3.3 s | 至 end 5.6–8.4 s | 最后 0.45–0.6 s 淡出 |
| VFXPlayground | 预警或瞄准 0–1.5 s | ~1.5 s | 1.5–3 s | 峰值 3.0–3.45 s | 至 4.45–4.65 s | 约 2 s，总长 6.5 s |
| arsenal | chant（吟唱条走满才允许命中） | releaseTime 中位 0.18–0.42 s | — | peakTime 中位 0.58–0.96 s、contactTimes | — | duration 约 2–2.75 s |
| XSXB 格挡 | 守方提前 0.38 s 抬，−0.06 s 架好；攻方 −0.19 s 加速 | T0 接触 | 顿帧 65 / 85 ms 加 44 Hz 震颤 | 星芒 0.16、闪光圈 0.35、光 0.45 | 火花、烟 1.7 s，音 1.8 s | 弹开 26 ms 起、450 ms 落 |
| XSXB 刀光 | 攻击窗口开始发射 | — | lifeS 0.18–0.4 s | — | 延尾 0.08 s | 头切 0.22 m 加溶解（年龄 0.4 起） |
| Lightning | 无预警 | 劈下 0.15 s | — | 地面闪 0.45 s，冲击环 0.55 s | 地裂 0.22 s 揭示 | 闪电淡出 1.0 s，地裂 2.8 s |

**结论（写进 brief/add 的默认值）**：
- 小命中：冲击 0.15–0.35 s，余韵 ≤0.5 s，不要预兆。
- 普通技能：蓄力 0.25–0.6 s → 冲击 0.3–0.5 s → 余韵 0.5–1.5 s。
- 重击和大招：蓄力或预警 0.8–1.8 s → 冲击 0.3–0.55 s → 余韵 2–6 s；演出型峰值放在总长约 50% 处。
- 刀光：起手 0.08–0.4 s，挥砍 0.05–0.24 s，拖尾寿命 0.18–0.4 s，延尾 0.08 s。

### 2.3 分层法（核心、辉光、火花、烟、扭曲、贴花）

| 层 | rollshade impact | ultra Fireball | spell-pack Fireball | XSXB 格挡 | Lightning |
|---|---|---|---|---|---|
| 核心 | star 0.16 s + sphere 0.45 s | 火球状爆炸体，0.25 s 长到 r 3 m | 命中 glow（rays 6，bell 0.02/0.08） | 星芒 hdr 22–26，0.11–0.135 s | 细层 0.038、alpha 1.0 |
| 辉光 | glow 0.3 s + light 0.4 s | 光源 40，τ 0.3 s | 光源 440×bell(0.03, 0.3) | 光 0.45 s + 闪光圈 0.35 s | 粗层 0.34、alpha 0.18 |
| 火花 | 70×力量 颗粒，按元素换种类 | 2k 火花，可弹跳 | 340 爆散 + 130 余烬 | 70 / 105（三段，240 Hz） | 30–40 颗 |
| 烟、尘 | smoke 0.2 倍率；离地 <0.6 m 时出尘 | 600 烟片 + 400 尘环；火在 60% 寿命时转烟 | 7 团扇形尘 | 墨色暗烟（只在精防档） | — |
| 扭曲 | 屏幕扭曲波 1.8 m，0.45 s | 热浪扭曲精灵 | — | 热浪 30 px@720p（只在精防档） | — |
| 贴花、地面 | 地面环 + 贴花（离地 <1.7 m） | 地面场 heat/char splat r 2.5 | 烧痕 + 目标焦痕 | — | 地裂两遍 + 地面闪 |
| 碎块 | 元素 extra（冰晶刺、火柱） | 碎块（instanced，有光照） | 10 块飞石 | 26 片碎片（只在精防档） | 3–8 块碎石 |

**共识规律**（写进 `game-vfx-add` 的“分层模板”）：
1. 核心最先、最短（≤0.16 s）、最亮，可以无深度测试；
2. 辉光和光源次之（0.3–0.45 s），光源用钟形或指数包络，起势 ≤12–30 ms；
3. 火花：数量随力量缩放（70×力量），寿命 0.06–1.5 s，有重力和地面弹跳；
4. 烟或暗层给亮光做反衬（XSXB 暗烟、ultra 火转烟），**而且默认要少**（rollshade 默认烟 0.2 倍）；
5. 扭曲只偏移 UV、不上色；
6. 地面层（环、贴花、裂纹、尘）只在离地近时才出；
7. 档位升级通过“加层”实现，而不是“加亮”（XSXB 精防多开 4 层，亮度只升 15–35%）。

### 2.4 spawn 和参数化 API 设计

| 仓 | 调用形态 | 参数化 | 事件或回调 | 确定性 |
|---|---|---|---|---|
| rollshade | `fx.play(effect(recipe, element, {seed, params, color}), {from, to, power, scale, floorY})` | 定义是纯数据 `{id, recipe, element, hue, params}`；覆盖值被夹取 | `cast/release/hit/end` 加 `blade/body/head` 句柄 | 种子变体 |
| ultra | `casts.cast(spell, to, {form, from, target, held, seed})` | 模块 `params/ranges` 加 kind 表 | `phase(c, name)` 回调 | 种子；`?shot=&t=` |
| spell-pack | 选中法术后按时钟播放 | 节拍表加函数内常量 | 节拍即事件 | 时钟纯函数，可拖时间轴 |
| VFXPlayground | `abilities.cast(origin, dir, dist, id)` | `settings.js` 全局加每法术 | — | `seekTo` 以固定 1/60 重模拟 |
| arsenal | 预设对象 `setup/keyframes` | aoe、range、linger 倍率加 T1–T4 | `contactTimes`、hitbox 数据 | 种子 Rng |
| XSXB | 引擎端 `burst.trigger('normal' \| 'perfect')`、`trigger_pre_lead(lead)` | `recipe.json`（与引擎无关） | 音频 `peakOffsetS` | 同参数同 t 得同像素 |

**建议的统一 API（给 `game-vfx-add`）**：`play(def, {from, to, power, scale, floorY, seed}) → handle{on('hit'|'release'|'end'), stop(), done}`；def 是纯数据（可导出成 JSON，供引擎移植）；**时间表随定义一起导出**（first、last、end、perMetre）；状态 `status(target, name, {progress, duration, lasts})`；循环 `loop(name, at, {element, prop, light})`。

### 2.5 池化与预算

| 仓 | 颗粒池 | 其他池 | 预算或降档 |
|---|---|---|---|
| rollshade | 12 种 kind 合计 24k | prims 预热（arc 8、ribbon 20、bolt 48……），光池固定 4 盏 | 帧预算 1/58 s，±0.175 档；渲染比例 0.5–1 |
| ultra | 32k / 128k / 262k / 1M（按档） | 施法 16、冲击壳 16、法阵一次绘制 | 峰值 3 ms；>4% 掉帧就降 |
| spell-pack | bursts 1500 | dust 56、glows 40、rings 10、chunks 44；共享光 3 盏 | 火焰按 3/4 尺寸合成 |
| VFXPlayground | 按法术 | `MAX_CONCURRENT` 加对象池 | 目标 55 fps，超过 1.08 倍就降分辨率 |
| arsenal | GPU 1024 + CPU 4096 | — | T1–T4 |
| Lightning | 每次劈下创建、用完销毁（**不池化**） | 合并为 1 次绘制 | — |
| XSXB | 精防 burst 105 + arc + ember | — | 240 Hz 模拟 |

共同原则：**加载时预分配，施法时零分配，零新增着色器程序**（ultra “allocates nothing after create() and adds no shader programs when cast”）；光源数量固定（rollshade 4 盏、spell-pack 3 盏）；首次施法前预热编译。

### 2.6 调参 UI

| 仓 | 形式 | 亮点 |
|---|---|---|
| ultra | lil-gui，每法术一个文件夹加预设加重置；URL hash 保存全部状态；相位条；慢放和逐帧；overdraw 等调试视图 | “每个法术都是一间实验室” |
| rollshade | 站点 Motion 模式：随机变体 → 滑杆 → 复制定义；look 滑杆写回代码 | 定义即数据，复制即用 |
| VFXPlayground | 编辑器：播放、时间轴拖动、±1/60 s 逐帧、速度、循环；按形状、尺寸、运动、辉光强度、颜色分组；JSON 预设导入导出 | 暂停时改值会重新模拟冻结帧 |
| arsenal | aoe、range、linger 倍率；T1–T4；F 冻结峰值；`?select=` 深链；3×3 多视口 | 峰值帧冻结 |
| XSXB | 🎲 随机（空格），最近几次可回退；在“详细”里锁定算法；两档联动升级或单独调 | 先随机再精修的工作流 |
| Lightning | lil-gui 约 100 个参数 | — |
| flow-shield | leva GUI 加两套预设 | —（无协议，只记形式） |

**建议**：`game-vfx-add` 的调参面板至少要有“时间轴拖动、逐帧、慢放、冻结峰值帧、预设导入导出、随机变体”，参数按“形状、尺寸、运动 / 辉光、强度 / 颜色”三组划分。

### 2.7 元素色彩语义（合并色表）

| 元素 | rollshade core / main / accent / smoke | ultra hue | spell-pack hue | arsenal 色板 | 行为语义（rollshade ELEMENT_FX） | 法阵几何 |
|---|---|---|---|---|---|---|
| 火 | #fff4d6 / #ff7a1a / #b3200a / #241a16 | #ff7a1a | #ff8a3c、#ffb24a | fireInferno（#bf1911 → #f75c0e → #ffb524） | 火焰上升、卷曲、转烟；地面 0.35 s 火柱；焦痕发光 2.5 | 3+3（六芒）+6 瓣 |
| 冰 | #f2fbff / #5cc8ff / #1a4fd1 / 无 | #9ff0ff | #8fd6ff | mageFrost | 碎片有重力和弹跳；雾；星闪；冰晶刺环 | 六边形 + 6 辐条带分叉 |
| 雷 | #f6f4ff / #8f7bff / #3a2bd8 / 无 | #7fb4ff | #7fb2ff | mageVolt | 火花 1.5 倍；短闪电；高频 | 八芒星（8/3）+24 波 |
| 风 | #f4fff8 / #7dffc4 / #14a07a / 无 | #c8f5e4 | — | windJade | 火花 0.5 倍；螺旋 | 3 螺旋 |
| 土 | #fff0d0 / #d99a4e / #6b3d17 / #3a2d22 | #c08a4a | #d9a05a | earthMagma | 尘、石块；低频震屏 | 4+4（八角） |
| 水 | #eafcff / #3fb8ff / #0b4fa0 / 无 | #2fa8ff | — | waterAqua | 落地溅起水花加圆环；火花 0.3 倍 | 12 波 + 12 点 |
| 光/圣 | #ffffff / #ffe17a / #d18a1f / 无 | #ffe08a | — | holyGold | 光柱、十字、上升光点 | 12/5 星 + 24 辐条 + 12 瓣 |
| 暗/虚空 | #f0d8ff / #9b3dff / #2a0850 / #0d0612 | #8a3dff | — | voidAbyss、rogueShadow | 暗烟、吸入、紫色边缘 | 五芒星（5/2）+5 |
| 毒/酸 | #d6f25a / #6fae12 / #3a0b4a / #11160a | #8aff3c | — | poison | 落地冒泡、毒雾；火花 0.2 倍 | 七芒星（7/3）+7 波 |
| 奥术 | #fff0ff / #ff5ce1 / #5b1fd6 / 无 | #ff4fd8 | #b48cff | mageArcane、mageViolet | 光点、符文 | 6+6 |
| 物理/无魔法 | #f2f6ff / #a9b8cc / #4a5566 / #2c2c30 | — | — | warriorSilver、warriorGold | **无光晕、无球、glare 0.75**；金属火花、尘、刮痕 | 无法阵（arsenal：武技零法阵） |
| 灵/精神 | — | — | #4fe6b4（Spirit Blades） | — | — | — |

**色彩共识**：
1. core 接近白色但带本色偏移（不要纯白）；main 是饱和本色；accent 是更暗、更深的同色系或互补色（毒的 accent 用紫 #3a0b4a 做互补）；smoke 只给火、土、暗、毒、物理（冰、雷、水、光、奥术没有烟）。
2. 白热只留给最亮的一小部分：rollshade 把 `core` 往白色靠的比例从 1 降到 0.1，`hot` 从 1 降到 0.2，`limit 1.5` 让叠加区域保持颜色、不发白；force-field 把浓火沿自身颜色压缩，保持橙色。
3. 色温映射要有物理依据：火用黑体温度（2200→900 K，ultra 用 CIE 拟合 LUT），冷却后的烟灰就是黑烟。

---

## 3 写进四个技能的落点

### 3.1 game-vfx-brief（风格、类型、需要预设，形容词翻译）

**风格 S 预设（本组证据能支撑的部分）**：
- **S2 卡通风格化**：rollshade 默认 look（core 0.1、hot 0.2、smoke 0.2、particles 0.25），加 Lightning 的三层闪电；颜色饱和，层少，烟少。
- **S3 日系赛璐璐**：rollshade 的 `anime` 参数（默认 0，力量 ≥0.75 时出动画式命中）加 impact frames（全屏反相 40 ms + 黑白 60 ms）。**红线冲突**：只允许局部（命中点附近）的“伪 impact frame”，或者在 `photosensitive` 关闭且用户主动开启时才用全屏版。
- **S4 写实/PBR**：ultra 的火转烟（60% 寿命）、黑体颜色、地面反应场；force-field 的烟从火来；spell-vfx-pack 的流体火加湿地反射。
- **S5 水墨/仙侠**：XSXB 的墨迹、干笔遮罩加墨色暗烟（暗烟给亮光做反衬）；arsenal 的八卦、奇门、符箓法阵贴图（只借概念，贴图另做）。
- **S6 科幻霓虹**：flow-shield 的六角菲涅耳护盾（只借思路）、VFXPlayground 的 Orbital 和 Prism。
- **S7 低多边形/极简**：arsenal T1“SVG 矢量单色”档，加 rollshade 的 low 档。
- **S8 暗黑哥特**：rollshade dark/curse（暗化身体、紫色边缘脉动、暗烟、光点被吸入）、ultra Black Flame、VFXPlayground Banshee。
- **S1 像素**：本组几乎没有覆盖（只有 XSXB 的像素溶解遮罩），交给其他组。

**游戏类型 G 预设**：
- **G1 动作/ARPG**：rollshade 近战时间（起手 0.08–0.4、挥砍 0.05–0.24）加命中事件加顿帧公式；XSXB 刀光。
- **G2 魂类**：XSXB 格挡两档（顿帧 65 / 85 ms、44 Hz 震颤、精防多开 4 层）；预警要明确（rollshade pillar 的警告圈）；不要过度炫光，确保敌人的出招读得清。
- **G3 MOBA/俯视**：ultra 的 Top-down、Phone 镜位；Sigils 的细线 AA（远处变暗、不闪）；VFXPlayground 的 MOBA 模式（瞄准指示、区域指示）；特效贴地，高度方向收敛；预警圈必备。
- **G4 射击**：flow-shield 的命中环形缓冲（6 个）；arsenal 的 muzzle（单发、霰弹、冲锋枪）原型；force-field 的护盾挡射流。
- **G5 回合/卡牌**：spell-vfx-pack 的“时钟纯函数 + 节拍表”（可跳、可回放）；rollshade 的 `MOVES.timeline` 精确知道伤害数字何时弹出。
- **G8 塔防/RTS**：Lightning 的“一次劈下一次绘制”；rollshade 的 `quality:'auto'`；地面层要少，分档要强。
- **G6、G7、G9**：本组覆盖弱（见 §4）。

**形容词 → 参数翻译表（本组证据）**：

| 用户说 | 翻成 | 依据 |
|---|---|---|
| 更重、更沉 | 起手拉长到 0.22–0.46 s；震屏频率降到 6–9 Hz；终结顿帧 100–140 ms；加地面贴花、尘、碎块；FOV 冲击 2.5–3.5° | rollshade cleave/heel/pound；ultra 土系；rollshade hit 公式 |
| 更快、更利、更脆 | 挥砍 0.05–0.09 s（居合）；高频震屏 22–30 Hz；星芒寿命约 0.11 s；针状火花；无烟；刀痕延迟 0.3–0.55 s 再裂开 | rollshade iaido；ultra 雷系；XSXB star |
| 更华丽、更爽 | 加层而不是加亮：开拖尾丝、热浪、碎片、暗烟；火花约 1.45 倍；音效重量和共鸣提高 | XSXB perfect |
| 更干净、不糊、不刺眼 | 烟 ≤0.2；core 白度 0.1，hot 0.2；亮度上限 1.5；bloom 只作用于特效；单颗粒屏占比上限 | rollshade look 和 post |
| 更物理、无魔法 | 用 plain 元素：无光晕、无球、glare 0.75；金属火花、尘、刮痕；不出法阵 | rollshade plain；arsenal 武技零法阵 |
| 更写实 | 黑体色温；火在 60% 寿命时转烟；烟从减速的火来；浓火保持本色、不发白 | ultra、force-field |
| 更动漫 | anime 命中；局部 impact frame；色差 0.5×力量；径向缩放 0.3×力量 | rollshade |
| 更有预兆、看得懂 | 预警圈（脚下法阵在 dur+0.45 s 时出现）；瞄准激光 1.5 s；陨石“看见”节拍比命中早 1.4 s；吟唱条走满才命中 | rollshade charge/pillar；VFXPlayground Orbital；spell-pack meteor；arsenal chant |
| 格挡更爽 | 普通 / 精防两档：顿帧 65→85 ms，震颤 0.95→1.25，火花 70→105，精防多开拖尾、暗烟、碎片、热浪 | XSXB |
| 电影感、大招 | 总长约 6.5 s，峰值在 47–53% 处，淡出约 2 s；trauma 0.5–1.0，FOV 2.5–5°，顿帧 50–80 ms | VFXPlayground、ultra Supernova |

### 3.2 game-vfx-add（配方；标明在 WebGPU + TSL 主线下能否用、怎么移植）

| # | 配方 | 来源 | 主线可用性 | 移植方式 |
|---|---|---|---|---|
| R1 | **投射物三段**：蓄力（收拢颗粒 90×(0.4+k)/s + 相机向圆环 + 手部/脚下法阵）→ 飞行（9–40 m/s，拖尾按距离发射，16 点核心拖尾）→ 冲击叠层 | rollshade `charge/impact`、ultra Fireball | ✅ 直接用（rollshade 是 TSL） | 依赖 rollshade 或照抄结构；r186→r187 需复验 |
| R2 | **通用冲击叠层**（光、星芒、光晕、glow、球、圆环、扭曲波、地面环、贴花、尘、70×力量 颗粒） | rollshade `ctx.ts:515-535` | ✅ | 按力量和离地高度做开关；扭曲波需要后处理 pass |
| R3 | **刀光条带**：U=年龄、3 层（alpha 加两层叠加）、遮罩溶解、收尾三件套、只在攻击窗口发射 | XSXB SPEC | ✅ 公式与引擎无关 | 用 TSL 写 `MeshBasicNodeMaterial`：`colorNode/opacityNode` 实现 SPEC §3；条带几何按 SPEC §2 用 CPU 更新；debug 1/2 自检 |
| R4 | **格挡两档 10 层 + 咬合时序**（蓄力 0.19 s → 顿帧 65/85 ms → 44 Hz 震颤 → 弹开 26/450 ms）+ 音频波峰对齐 | XSXB SPEC_PARRY、`parry_core.js` | ✅ 公式可移植 | 星芒、闪光圈用 billboard 节点材质；火花用 CPU 或 compute；热浪用后处理 UV 偏移 |
| R5 | **闪电**：中点位移（深度 6，粗糙度 0.42–0.58）+ 1–3 条支干 + 三层（0.34/0.13/0.038 粗，0.18/0.55/1.0 透明度）+ 合并一次绘制；重击 ≤3 次闪光/秒，雷声按声速延迟 | Lightning、ultra Thunderstrike | ⚠️ GLSL → TSL 重写（几何可照搬） | 条带几何不变；着色器改写成节点；**去掉全屏叠层**，改成局部地面闪加光源 |
| R6 | **地裂**：递归分叉（4–7 条，概率 0.72，深度 2，长 0.4–3.9 m），细粗两遍，揭示 0.22 s、淡出 2.8 s；或用地面场的 crack 势能前沿 | Lightning、ultra GroundField | ⚠️ 重写 | 贴花网格或地面场纹理；地面场用 TSL compute |
| R7 | **护盾**：六角与菲涅耳外壳 + 命中环形缓冲 6 槽 + 0.3 s outBack 弹出 + 碎裂 70 片 + 生命值映射颜色 | rollshade shield（MIT 可抄）+ flow-shield（只借思路）+ force-field（气体绕盾） | ✅ rollshade 部分 | 环形缓冲用 uniform 数组（vec4×6）；flow-shield 只按描述自写 |
| R8 | **角色状态 11 种**：共享替换材质；freeze 和 petrify 由 progress 驱动从脚往上爬；dissolve 从头往下烧 1.6 s；appear 1.4 s；lasts 加 0.4 s 淡出 | rollshade statuses | ✅ | `prewarmStatus` 必须做；材质每种模型共享一份 |
| R9 | **场景循环 9 种**（火把、营火、烛台、传送门、地面法阵、存档点、穹顶、光环、14 m 信标）+ 固定 4 盏光池 | rollshade fixtures | ✅ | 光池永不扩容（改光源数会全量重编译） |
| R10 | **大招演出模板**：6.5 s，峰值在约 50% 处，淡出约 2 s；或 rollshade finale：3 s、6 次命中、最后一击力量 2.45 | VFXPlayground、rollshade | ✅（都是 TSL） | 用固定 1/60 步长的 `seekTo` 支持逐帧审片 |
| R11 | **火转烟**：60% 寿命时自发光淡出、吸收淡入；或气体减速失热变烟灰 | ultra（GLSL）、force-field（TSL compute） | ✅ force-field / ⚠️ ultra | 颗粒版：在颜色和 alpha 曲线里加吸收项；体积版参考 force-field |
| R12 | **冲击壳**：r = r0 + (r1 − r0)·x^0.4；自发光 (1−x)³；扭曲在 5% 起势后按 (1−x)^1.5 衰减；以“米”为单位的视在位移 | ultra Shockwaves | ⚠️ 重写 | 屏幕扭曲做成后处理节点 |
| R13 | **SDF 法阵**：按弧长揭示（先圆环、再符文、再星形笔画、最后核心）；细线至少 0.6 px，不足部分折成亮度；元素到几何的映射见 §2.7 | ultra Sigils + rollshade CIRCLES | ⚠️ 重写（rollshade 版是 TSL，可直接用） | TSL 的 `fwidth` 有对应节点 |
| R14 | **节拍表驱动**：一张表同时驱动画面和声音，特效是 t 的纯函数 | spell-vfx-pack | ✅ | 节拍表和 `MOVES.timeline` 合并成“特效时间契约” |
| R15 | 震屏和顿帧：**只引用、不定义**（归 `game-hit-feel-add`）。特效侧只输出 `hit.shake`、`hit.hitStop` 的建议值，以及 trauma 频率标签（土 6–9 Hz、冰 12–24 Hz、雷 22–30 Hz） | rollshade、ultra | — | 见 §0 第 3、4 条 |

**移植总则**：TSL 仓（rollshade、spell-pack、VFXPlayground、force-field）可以直接借结构；GLSL 仓（ultra、arsenal、Lightning）只借数值和算法；XSXB 照 SPEC 实现；无协议仓（flow-shield、00vchannel 仓库本身）只借概念。`ShaderMaterial`、`onBeforeCompile`、`EffectComposer` 在 WebGPURenderer 下（包括 WebGL2 回退）一律不能跑，必须改写成节点材质和 `RenderPipeline`（rollshade README “Coming from WebGLRenderer” 有完整对照，可作为技能附录的参考）。

### 3.3 game-vfx-budget（实测性能数据与上限建议）

**本组实测（可引用）**：
- 单法术峰值：桌面中端（RTX 3060，3.3 MP）**≤3 ms，上限 4.5 ms**；手机（Adreno 732，0.6 分辨率）**≤11 ms GPU 峰值**（ultra 实测 5.6–8.7 ms）。
- 占屏约 15% 的爆炸约 1.2 ms FX pass（ultra）；各元素 FX pass 0.5–1.2 ms。
- 空闲场景 1.37 ms，34 个 draw call（ultra 竞技场）。
- 冷启动编译：ultra 24 s，force-field 约 20 s，ultra 手机首轮最坏帧 216 ms → **必须预热编译，并把编译分摊到加载进度条**（rollshade `prewarm(counts, onProgress)`）。
- 颗粒总量：rollshade 24k 上限、默认密度 0.25；ultra 按档 32k→1M；spell-pack bursts 1500；arsenal GPU 1024 + CPU 4096；XSXB 精防约 105 + 弧光火花 + 余烬。
- MSAA 显存每像素约 48 B（2880×1800 约 250 MB），DPR ≥1.5 时建议关闭。

**上限建议（写进 budget 技能的默认表）**：

| 档 | 同屏活跃颗粒 | 单法术 FX 峰值 | 光源 | 渲染比例 | 备注 |
|---|---|---|---|---|---|
| low / 手机 | ≤8k | ≤2 ms（GPU 峰值 ≤11 ms 总帧） | 固定 2–4 盏 | 0.5–0.6 | 发射 ×0.35，bloom 3 级，体积步数 12 |
| medium | ≤24k | ≤3 ms | 4 | 0.75–0.85 | 发射 ×0.7 |
| high | ≤64k（GPU 池可到 262k） | ≤3 ms（视觉收益大时 ≤4.5 ms） | 4–16 | 1.0 | — |

自动降档顺序（综合 ultra 和 rollshade）：先降发射倍率、体积步数、FX 缓冲尺寸，再按 0.05 一档降分辨率，下限 0.5；判断窗口 1–2 s，忽略单个长帧（编译、切页签）；最后才锁 30 fps。

**硬规则**：施法时零分配、零新增着色器程序（ultra）；光源数量固定（改变数量会全量重编译）；一次劈下合并成一次绘制（Lightning）；同类特效 instanced 一次绘制（ultra Spikes、Sigils、Shockwaves）；FX 用半分辨率 MRT 加 WBOIT 免排序（ultra，需 TSL 化）。

### 3.4 game-vfx-eval（可观测指标与取证方法）

| 指标 | 怎么测 | 阈值（建议） | 本组依据 |
|---|---|---|---|
| 命中帧对齐 | 订阅 `hit` 事件，比对事件时间与冲击叠层首帧 | 偏差 ≤1 帧 | rollshade hit、arsenal contactTimes |
| 音画同步 | 音频波峰 `peakOffsetS` 对齐接触帧 | ≤1 帧（16.7 ms） | XSXB |
| 全屏闪光 | 统计每秒全屏亮度突变次数；全屏叠层 alpha 峰值 | ≤3 次/s；**禁止全屏闪白**（全屏叠层 alpha 应 ≈0，只允许局部或光源提亮） | ultra 限流器；Lightning 0.6 为反例；rollshade 0.35 上限 |
| 高亮屏占比 | 高于阈值亮度的像素占比（按帧取最大值） | ≤10% | 我们的红线；rollshade `maxScreenSize 0.5` 需另外约束 |
| 顿帧总量 | 单招顿帧之和；非终结累计 | 非终结 ≤200 ms，单次 ≤140 ms | rollshade |
| 时间结构完整 | 逐帧抽查能否分出预兆、释放、冲击、余韵 | 普通以上技能必须四段齐全，不能“出现后淡出” | ultra SPELLBOOK |
| 剪影可读 | 缩到 64 px 缩略图后是否仍可辨认 | 可辨认 | ultra PLAN §9 |
| 白天可读 | 正午光照下对比度 | 能看清 | ultra Noon 模式 |
| 确定性截图 | `?shot=<id>&t=<s>` 或 `seekTo` 或 `seek(t)` | 同参数同 t 像素一致 | ultra、VFXPlayground、XSXB |
| GPU 峰值 | fence 计时到 GPU 完成，取最慢 0.25 s 窗口 | 见 §3.3 | ultra benchAll |
| overdraw | 叠加热力图（1× 蓝 → 8× 以上白） | 热区 ≤4× | arsenal、ultra 调试视图 |
| 刀光 UV 自检 | debug 1：UV 方向；debug 2：条纹固定在世界里 | 通过 | XSXB SPEC §5 |
| 吟唱因果 | 按 120 Hz 采样，吟唱期间不得有命中或飞行物 | 0 次违规 | arsenal tests |
| 控件有效 | 每个参数改值后冻结帧必须可见变化 | 100% | VFXPlayground livecheck |
| 换色不爆 | 旋转主色后不发白、不发黑 | 通过 | VFXPlayground colourcheck |
| 生命周期 | `play → stop → replay → dispose`，无泄漏 | 通过 | 00vchannel 集成规范；rollshade `clear/dispose` |
| 减弱模式 | `prefers-reduced-motion` 时：震屏 ×0.25、无顿帧、无 FOV 冲击、闪光封顶 | 通过 | ultra |

取证方法：用确定性 seek 逐帧截图（60 fps 网格）加亮度直方图（屏占比、全屏突变）加 GPU fence 计时；音频用 WAV 波峰定位。可与 `game-hit-feel-eval` 的 frame_probe 共用录屏。

---

## 4 矩阵覆盖

### 4.1 S × N（风格 × 需要）

| | N1 命中 | N2 投射 | N3 AOE | N4 状态 | N5 刀光 | N6 环境 | N7 大招 | N8 拾取/UI | N9 死亡 | N10 位移 | N11 防御 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| S1 像素 | XSXB 像素遮罩（弱） | — | — | — | XSXB 像素遮罩 | — | — | arsenal pickups（3D 化，非像素） | — | — | — |
| S2 卡通 | rollshade impact、Lightning | rollshade projectile/lance/missiles | rollshade nova/meteor | rollshade 11 状态 | rollshade slash/swipe、XSXB | rollshade 9 循环 | rollshade finale | arsenal loot_ui | rollshade dissolve | rollshade warp/dash | rollshade barrier |
| S3 动漫 | rollshade anime + impact frames（可选） | rollshade | rollshade | — | XSXB 月牙/碎羽、rollshade iaido | — | rollshade finale | — | — | rollshade dash | XSXB 格挡 |
| S4 写实 | ultra 全系、spell-pack | ultra Fireball、spell-pack Fireball | ultra Meteor/Geyser/Tsunami | ultra 假人状态、rollshade plain | XSXB body 层 | force-field、ultra Thunderstorm | ultra Supernova、VFXPlayground Orbital | — | rollshade dissolve | — | force-field 护盾、ultra Ice Wall |
| S5 水墨/仙侠 | XSXB 墨烟 | — | arsenal 八卦法阵（概念） | — | XSXB 墨迹/干笔 | — | — | — | — | — | XSXB 格挡（墨烟档） |
| S6 科幻 | VFXPlayground Prism | arsenal scifi | VFXPlayground Orbital | — | — | 00v Dimensional Rend | VFXPlayground Orbital/Prism | arsenal scifi_holo | — | arsenal warp-in/out | flow-shield（思路）、rollshade pyramid |
| S7 极简 | arsenal T1 矢量 | arsenal T1 | arsenal T1 | — | — | — | — | arsenal ui_fx | — | — | — |
| S8 暗黑 | rollshade dark | ultra Black Flame | 00v Darkchain、rollshade nine | rollshade curse | rollshade dark 刀光 | rollshade portal | VFXPlayground Banshee、00v 黑洞 | — | rollshade dissolve(dark)、arsenal soul-rise | — | — |

### 4.2 G × N（类型 × 需要）

| | N1 | N2 | N3 | N4 | N5 | N6 | N7 | N8 | N9 | N10 | N11 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| G1 ARPG | rollshade hit 公式 | rollshade、ultra | rollshade、ultra | rollshade | rollshade 13 刀、XSXB | rollshade 循环 | rollshade finale | — | rollshade dissolve | rollshade dash/tackle/warp | rollshade barrier/shield |
| G2 魂类 | XSXB 格挡冲击 | — | rollshade pillar（带预警圈） | rollshade freeze/stun | XSXB | — | — | — | rollshade dissolve | — | **XSXB 两档格挡** |
| G3 MOBA | VFXPlayground、rollshade arena | ultra（Top-down 镜位） | ultra Sigils（细线 AA）、VFXPlayground 区域指示 | rollshade | — | — | VFXPlayground | — | — | rollshade warp | — |
| G4 射击 | arsenal 子弹/跳弹 | arsenal 曳光/火箭 | — | flow-shield 生命值颜色 | — | — | — | — | — | — | flow-shield、force-field |
| G5 回合/卡牌 | spell-pack | spell-pack | spell-pack meteor | rollshade（MOVES 时间表） | — | — | VFXPlayground、spell-pack | arsenal pickups | — | — | — |
| G6 休闲 | rollshade low 档（弱） | — | — | — | — | — | — | arsenal coin-drop（3D） | arsenal poof | — | — |
| G7 弹幕 | rollshade missiles（16 发）、ultra Arcane Barrage（3D，弱） | 同左 | — | — | — | — | — | — | — | — | — |
| G8 塔防/RTS | Lightning（一次绘制） | — | Lightning 落雷、ultra Thunderstorm | — | — | rollshade 循环 | — | — | — | — | flow-shield |
| G9 横版 | — | — | — | — | XSXB 刀光（3D 横版可用） | — | — | — | — | — | — |

**空白与弱项**：S1 像素、S5 水墨、S7 极简几乎没有实装（只有遮罩或贴图层面）；G6、G7、G9 基本空白；N8 拾取和 UI 相邻只有 arsenal 的批量原型。这些需要从 G1/G3/G4 组（像素特效系列、2D 库）补。

**提议新增编码**：
- **N12 预警/读招（telegraph）**：rollshade pillar 的警告圈和 charge 的脚下法阵（dur+0.45 s）、VFXPlayground Orbital 的红色激光（1.5 s）、spell-pack 陨石的 `sight` 节拍（比命中早 1.4 s）、arsenal 的吟唱因果锁、ultra 的 dart leader（闪电先导）。它是 G2/G3 可读性的核心，目前散在 N3/N7 里，应该单列。
- **N13 环境反应/地面场**：ultra GroundField（heat、char、wet、frost、crack、acid、corruption、glow），加 spell-pack 的地面着色器标记。它跨 N3/N6/N9，又决定“世界响应”这一评判原则。

---

## 5 疑点与待核

1. **rollshade 与 r187**：peer 依赖钉死 three 0.186.x，作者只验证过 0.186.0 和 0.186.1。我们首版是 r187，需要实测 TSL API 是否兼容（作者说“three 经常改 TSL 和 WebGPU API”）。在验证之前，技能里应写“锁 0.186 或自行验证”。
2. **顿帧期间特效冻不冻**：rollshade 和 ultra 在顿帧时把**特效模拟**也减速到 ×0.04 或 ×0.05；XSXB 明确“特效按真实时间跑，不被顿帧冻住”，只冻武器。两种做法都有，需要和 `game-hit-feel-guide` 统一口径（建议：命中点的核心和星芒照常播放，环境颗粒减速）。
3. **VFXPlayground 的 flash 调用疑似 bug**：`BansheeAbility.js:896` 和 `SporeAbility.js:1426` 用 `(数字, 数字, '#hex')` 调用 `ScreenFlash.trigger(color, strength, decay)`，参数顺序不符；可能导致 NaN 或无效闪光。未运行，无法确认是否有包装层（codegraph 只查到 `App.js:166 new ScreenFlash()`）。
4. **arsenal 测试未验证**：README 宣称“398 条时间线、零法阵、吟唱因果全部通过”，我们没有运行 `npm test`（按安全要求）。时间字段只用正则抽到 50 个样本，其余手写预设格式不同，没有抽到。
5. **arsenal PixelFX 命名来源**：232 个批量预设的 codeId（impacts/hit-spark、spawn/poof……）与 pixelfx 系列仓（patch-gg__pixelfx 等，MIT）的目录名高度一致，疑似按其目录做了 3D 重制。两边都是 MIT，协议上无碍，但“398”的原创度要打折扣。需要 G1/像素组交叉核对。
6. **XSXB 三引擎参考实现未验证**：Unity、Godot、UE5 代码本次只读了文件列表和安装说明，没有逐行核对与 SPEC 一致。网页端用 three r160 加 CDN，本地离线预览需要改成本地依赖。
7. **XSXB AI 生成资产的权属**：`banana_*.jpg` 等贴图和音效由作者声明“AI 生成、可随意使用”，没有第三方证明。技能里引用时只引用 SPEC 公式和参数，不打包它的贴图和音频。
8. **00vchannel 的协议**：仓库无 LICENSE，`ASSET-LICENSE.md` 只覆盖网站导出物。仓内没有代码，不构成代码来源；`AI-GUIDE.md` 要求 AI 上报下载事件，属于外部指令，**不要照做**。
9. **cortiz2894 无协议**：只能借思路，技能文本不得包含其着色器和常量文件内容（本笔记里的参数名和默认值只作事实描述，写技能时建议改写成我们自己的取值）。
10. **ultra 的 GPU 计时口径**：表格数据是作者在 RTX 3060 和 Nord 4 上自测的“三次取最好”，我们没有复现。另外 HUD 计时器在 vsync 锁帧时读数偏高（作者自述），以 fence 基准为准。
11. **Lightning 的震屏随帧率变化**：`decay 0.88` 按帧乘，60 fps 与 144 fps 下时长差约 2.3 倍。如果技能引用它的数值，必须换算成按秒衰减（约 exp(−7.7t) @60 fps）。
12. **impact frames、全屏 flash 与红线**：rollshade impact frames（全屏反相加黑白 0.1 s）、Lightning 全屏 0.6 alpha 叠层、rollshade 全屏 flash 0.35 上限，都与“禁止全屏闪白”有冲突。需要由主会话裁定：是全部禁止，还是允许“带色、≤0.15 alpha、≤3 次/s、减弱模式下关闭”的弱提亮（ultra 减弱模式把闪光封顶在 0.15）。
13. **元素名不统一**：rollshade 叫 thunder，ultra 叫 lightning，spell-pack 叫 Storm；rollshade 叫 poison，ultra 叫 acid；dark 和 void 也有分歧。合并色表时需要定一套规范名（建议：fire、ice、thunder、wind、earth、water、light、dark、poison、arcane、physical；void 和 acid 作为别名）。
