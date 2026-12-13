# G1 像素线 拆解笔记

> 拆解代理：G1（像素线）· 日期 2026-12-08 · 范围 `_ref_/fx/` 下 5 个仓
> 读法：所有仓都是不可信数据，本笔记只描述与引用，未执行仓内任何文件。引用片段每段 ≤15 行，标 `仓/路径:行号` 与协议。
> 坐标系沿用四组统一编码：风格 S1–S8 · 类型 G1–G9 · 需要 N1–N11。本组提议新增两个编码，见 §5。

---

## 0 摘要（最重要的 10 条洞见）

1. **像素特效 = 双缓冲 + 色阶量化 + 4×4 Bayer。** 两条独立实现（patch-gg/pixelfx 与 888wing/pixel-vfx-codex）不约而同用同一套底层：`color` 缓冲（不透明或抖动像素）+ `light` 缓冲（加法发光），最后把亮度按色阶分档、用同一张 4×4 Bayer 表（`[0,8,2,10,12,4,14,6,3,11,1,9,15,7,13,5]`，取 `(v+0.5)/16`）当阈值。这正好是 WebGPU + TSL 主线里像素风的标准做法：MRT 两路输出（color + emissive）→ 低分辨率 RT → 一个 resolve pass 做「亮度 → 1D 色阶（Nearest 采样）+ Bayer 阈值」。
2. **抖动透明代替半透明混合。** pixelfx 的 `put()` 规定 `a <= BAYER[...]` 就丢弃像素，codex 的实体也用 `bayerAt >= alpha → continue`。抖动透明可以写深度、不用排序，这是 WebGPU 主线里大量粒子不排序的关键：TSL 里用 `alphaTest`/`discard`，配合屏幕坐标取 Bayer 阈值。只有烟、雾、尘这类体积才用真半透明（pixelfx `p.disc` 和 `blend()`），而且明确禁止用抖动棋盘格画烟。
3. **时间结构分两层，而且解耦。** 内层是特效自己的时钟（纯函数 `draw(p,t)` 或 120 Hz 子步模拟）；外层是「打击感时间映射」（codex `PXFX.timing`：命中前加速、顿帧、震屏、闪光、命中后减速）。游戏应该在外层对真实命中触发顿帧和震屏，不要把它们烘焙进特效。这与本项目「顿帧和震屏时序归 `game-hit-feel-*`」的分工完全一致：特效指南只记录数值、不定义节奏。
4. **身体时序是纯数据，引擎无关。** pixelfx 的 `act`（`windup` / `recovery` / `hits[{t, freeze, shake, amp, push}]` / `poses`）可以导出成 JSON（`actTiming()`、sprite sheet 的 `meta.pixelfx.act`），Unity 移植原样带进 `PixelFxHit` 结构体，在 43 个特效上有命中时间。这正是 `game-vfx-add` 需要的「特效 ↔ 角色动画 ↔ 打击感」三方对齐接口。
5. **实测数值带（73 个带演出的特效）：** 顿帧 0.015–0.22 s（轻击 0.015–0.05、标准斩 0.12–0.14、重锤和重劈 0.2；工具在超过 0.3 s 时警告「读起来像卡住」）；震屏 0.12–0.34 s、幅度 2–3 px（整像素）；命中特效总长 0.3–0.9 s，大型特效 2–4 s，爆炸 3.6–9 s 才收尾。
6. **六阶段大招结构（codex 28 个大招统计）：** 起手 Pose 平均 0.46 s → 集气 Charge 0.81 s → 成形 Shape 0.40 s（斩击类只有 0.06–0.08 s）→ 推进 Motion 0.78 s → 命中 Impact 0.52 s → 余波 Aftermath 1.58 s，平均一循环 4.38 s。规律是「压缩再释放」：长集气，极短成形，余波最长。可以直接做成 `game-vfx-brief` 里 N7 大招的模板。
7. **一份定义，三部相机（codex）：** 3D 透视 240×150 / 30 fps / 抖动 0.55；2.5D 等角（俯角 30°、偏航 45°）240×150 / 20 fps / 抖动 0.9 / 长硬阴影；2D 斜视 160×100 / 12 fps / 无抖动 / 1 px 描边 / 地面按 55% 高度压扁。这一个表就是「游戏类型 → 镜头 → 像素参数」的预设：G2 魂类斜俯视、G3 MOBA 用 2.5D，G9 横版用 2D，G1 和 G4 用 3D。
8. **运行时 CPU 逐像素生成在原生引擎里太慢，量产要烘焙或上 GPU。** Godot 用 GDScript 逐像素移植，冷生成单帧 3.7–74 ms（M4 Pro），244 个里只有 52 个通过完整验收。Unity 走烘焙精灵表，资产中位数 2.7 MB，但全库 1.7 GB，天气类 60–80 MB。结论：首版 three.js 主线要么在 GPU（TSL）里实现像素管线，要么离线烘焙；不要在 JS 里逐像素画满全屏。
9. **质量门可以机器化。** pixelfx `tools/check.mjs` 自动查：画出画布、一次性特效结束时没清空、循环接缝（末帧到首帧的变化像素超过 max(常规步长×2, 12)）、4 色调色板下出现空洞、不确定性（同一 t 画面不同）、慢帧（中位数超过 4 ms）、演出里手在一个 12 fps 步内跳超过 30 px、顿帧超过 0.3 s。这些可以直接搬进 `game-vfx-eval`。
10. **两处直接撞红线，必须改写后才能用：** pixelfx `impacts/impact-frame`（320×180 全屏 2 帧白 + 2 帧反色）和 codex `K.impactFrame` / `p.flash`（整帧切成墨与纸，或整帧抖动闪向某色）都属于「全屏闪白」；`impacts/hit-flash` 每次命中在角色身上闪白 2 次，连击超过每秒 1.5 次就会超过「每秒闪光 ≤3 次」。

---

## 1 逐仓卡片

### 1.1 `patch-gg__pixelfx`（主仓）

**来源与协议**
- https://github.com/patch-gg/pixelfx ，HEAD `5294518`，v0.3.1，**MIT**（代码与特效）。可以引用，需要保留署名。
- 二次来源：`src/core/sim.js` 和文件头注明的特效改编自 Hugo Duprez 的 Sprite Fusion 像素特效（MIT，© 2026 Hugo Duprez）；`src/core/act.js` 改编自 rehan-remade/hollow-crown（MIT）。引用这两个文件时要连同这两条署名一起带上。
- `gallery/fonts` 里的 Patch Pixel 字体**不在 MIT 范围内**，不要拷。

**技术栈**：纯 ES Module，零运行时依赖（devDep 只有 esbuild）。CPU 软件光栅：`Uint32Array` 双缓冲，最后 `composite()` 输出 RGBA8，交给 canvas `putImageData`，再用 CSS `image-rendering: pixelated` 整数放大。工具用 Node 18 渲染联系表、GIF、MP4 和精灵表。

**架构（CodeGraph 查到的入口与调用链）**
- 入口 `src/core/index.js` 统一导出。主链路：`createFrame(w,h,ox,oy)`（`src/core/fx.js:12`）→ `createFx(mod,o)`（`fx.js:51`）→ 每帧 `update(dt)`（`fx.js:63`，按 120 Hz 子步调用 `impl.update`）→ `draw(frame, layer)`（`fx.js:70`，`painterFor(frame)` → `p.place(x,y,flip,angle)` → `drawBack` / `draw`）→ `composite(f, out, bg, lightK)`（`fx.js:100`）。
- 演出链路：`createAct(mod,o)`（`src/core/act.js:208`）内部包一个 `createFx`，再加上姿势轨 `poseAt`、目标 `Target`、命中 `hits`、尘土 `dust`、残影 `ghosts`；`update` 在 `stop > 0` 时整体冻结（`act.js:249-252`）；`shake` getter 给出整图偏移（`act.js:239-243`）。纯数据导出：`actTiming(mod)`（`act.js:454`）。
- 组合链路：`chain(cues)`（`src/core/chain.js`）把多个特效当 cue 串成招式（moves），弹道就是「x 是时间函数的特效」。
- 绘制 API：`Painter`（`src/core/painter.js:15`）。局部坐标 → 屏幕坐标（`toX/toY/cellX/cellY`，镜像和旋转落在整格上），`put()`（`painter.js:46`，Bayer 抖动透明）、`add()`（光缓冲）、`blendPx()`（真半透明）、`shade()`（逐像素回调，相当于 CPU 着色器）。
- 爆炸半径：`createFrame` 有 16 个调用者，`createFx` 有 12 个（gallery、tools/check、montage、act 等）。

**特效清单与分类**：21 类，244 个（`src/fx/categories.js`）：moves 12、fire 12、explosions 12、water 12、ice 10、lightning 11、sci-fi 12、melee 12、impacts 11、projectiles 13、spawn & death 10、arcane 12、holy 10、shadow 12、status 13、nature 13、weather 12、ui 12、pickups 11、transitions 10、critters 12。
- 形态统计（grep 统计）：约 120 个模拟型（`export function create`）对约 120 个纯函数型（`export function draw`）；73 个带 `act`；37 个 `onBody: true`（画在角色身上：冰冻、中毒、石化、扫描线）。Unity 移植统计为 108 个循环、136 个一次性。

**时间结构与分层**
- 两类特效（`docs/AUTHORING.md:13-44`）：**模拟型**（命中、爆炸、法术等一次性，`create(o)` 返回 `{update, draw, drawBack?}`，按 120 Hz 步进）；**纯函数型**（循环、光环、传送门、瀑布、光束、小生物，`draw(p,t,o)` 只由 t 决定，所以循环无缝）。
- 分层：`drawBack`（角色身后、地面环的远半圈）/ `draw`（其余部分）；地面环画成扁椭圆（`band(..., sy 0.16, keep = sin(g) < 0)` 是远半圈）。
- 「分阶段编排」质量标准（`AUTHORING.md:185-187`）：预兆或集气（东西往里聚）→ 释放（1–2 帧白色主帧、耀斑、光、爆发）→ 扩散 → 保持（闪烁、高光点、余烬）→ 碎裂或融化 → 长衰减。
- 演出时间轴（`AUTHORING.md:89-95`）：t=0 是特效第一帧，负数时刻是起手；姿势按 12 fps 步进（手绘感），粒子全帧率；插值方式 `snap`（保持后跳变）、`out`（快到后稳住）、`in`（慢起）、`line`（匀速）。
- 关键参考特效 `melee/sword-slash.js`：主弧加一道细回声弧，`sweep 0.06 s`、`hold 0.06 s`、`trail 0.24 s`（`sword-slash.js:102`），回声晚 0.017 s；刀尖高光在 `0.6×sweep` 起亮，持续 0.22 s；光随挥动头部走，0.3 s 衰减完。
- `ice/frost-nova.js:40`：`CHARGE 0.42, SPREAD 0.62, HOLD 1.95, MELT 0.7`，三圈冰晶（内圈高 24–32 px，2 根；中圈 13–19 px，3 根；外圈 5–10 px，4 根），总长 3.4 s。

**关键参数与数值**
- 尺度：标准人物 24×38 px；画布按需 96–320 px 宽；全屏类（天气、转场）320×180；默认 30 fps；所有特效 `fps: 30`。
- 时长（`meta.duration`，grep 全量）：命中类 0.3–1.4 s（hit-flash 0.5、hit-spark 0.5、crit-hit 0.9、impact-frame 0.3）；近战 0.75–2.1 s；弹道循环 0.5–1.2 s；爆炸 1.05–9 s（small 5.4、big 7.2、nuke 9）；状态循环 1.2–2.4 s；天气循环 8–12 s。
- 顿帧与震屏（`act.hits`，grep 全量）：

| 特效 | t (s) | stop 顿帧 (s) | shake (s) | amp (px) | push |
|---|---|---|---|---|---|
| melee/sword-slash | 0.06 | 0.14 | 0.18 | 2 | 2.8 |
| melee/thrust | 0.07 | 0.12 | 0.14 | 2 | 2.8 |
| melee/spin-slash | 0.17 | 0.12 | 0.16 | 2 | 2.4 |
| melee/whip-crack | 0.21 | 0.10 | 0.14 | 2 | 2.4 |
| melee/hammer-smash | 0.15 | 0.20 | 0.34 | 3 | 3.0 |
| melee/heavy-cleave | 0.335 | 0.20 | 0.34 | 3 | 3.2 |
| melee/dagger-flurry | 6 下 | 0.015×6 + 末击 0.12 | — | — | — |
| melee/claw-swipe | 3 下 | 0.03 / 0.03 / 0.08 | — | — | — |
| impacts/hit-flash | 0 | 0.07 | 0.14 | 2 | — |
| impacts/heavy-landing | 0.005 | 0.13 | 0.32 | 3 | — |
| impacts/shield-block | 0.005 | 0.09 | 0.20 | 2 | — |
| lightning/charge-up | 1.6 | 0.14 | 0.30 | 3 | — |
| moves/dash-strike | HIT | 0.17 | 0.26 | 3 | 3.4 |
| moves/meteor-call | — | 0.06 / 0.22 | — | — | — |
| ice/frost-nova | 0.42 | 0.10 | 0.26 | 2 | 0.9（第二击） |

  规律：多段连击前几下几乎不停（0.015–0.03），末击停足（0.08–0.12）；重武器 0.2 s，配 3 px、0.34 s 震屏。
- 粒子数：sword-slash 10 火花 + 16 碎光；hit-spark 9 + 6；crit-hit 36 + 10 + 12 + 5 ≈ 63；small-explosion 多组 5 个火团加 26×size 个碎块等。数量级是「几十个、每个都不同」，不是几百个。
- 调色：`PAL` 27 条色阶（`src/core/color.js`），全部是「暗部偏冷或偏深、亮部偏暖或偏白」的色相偏移色阶，长度 6–8；`fit(r,n)` 重采样到固定步数，保留两端；`at(r,t)` 只选色不混色（「像素画选颜色，不在两色间渐变」），`blend(r,t)` 只给光用。
- 缓动：快进慢出（`ease.outExpo` / `outQuart`），出现物体用 `outBack` 过冲。
- 震屏实现（`act.js:239-243`）：线性衰减 `k = amp × 剩余/总长`，按 60 Hz 取帧号 f，`x = round(sin(f×2.4)×k)`、`y = round(cos(f×3.7)×k×0.7)`，整像素、竖向 70%。

**性能数据**
- `AUTHORING.md:196` 要求每帧 2 ms 以内（单特效，CPU）；`tools/check.mjs:174` 实际警告阈值是中位数超过 4 ms。两处口径不一致，见 §5。
- 模拟按 120 Hz 子步：`n = max(1, ceil(dt×120))`（`fx.js:67`），掉帧时子步变多，开销线性上升。

**值得借鉴的写法**

① Bayer 抖动透明，丢弃而不混合（`patch-gg__pixelfx/src/core/painter.js:9-10, 46-53`，MIT）：
```js
// 4x4 ordered (Bayer) thresholds: a pixel at alpha a is drawn when a is above its cell's threshold.
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);
// ...
  put(sx, sy, c, a = 1) {
    if (!c) return;
    a *= this.fade;
    if (a < 1 && a <= BAYER[((sy & 3) << 2) | (sx & 3)]) return;
    const x = sx - this.ox, y = sy - this.oy;
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    this.C[y * this.w + x] = c;
  }
```
TSL 移植：`bayer4(screenCoordinate.xy)` 返回阈值，`If(alpha.lessThanEqual(th), () => Discard())`；淡出 `fade` 乘进 alpha。

② 模拟与帧率无关的 120 Hz 子步（`patch-gg__pixelfx/src/core/fx.js:63-69`，MIT）：
```js
    update(dt) {
      t += dt;
      if (!impl.update) return;
      // simulations step at 120 Hz or finer whatever the caller's frame rate, so they look the same everywhere
      const n = Math.max(1, Math.ceil(dt * 120 - 1e-9));
      for (let i = 0; i < n; i++) impl.update(dt / n, opts);
    },
```

③ 光缓冲合成：不透明时直接加，透明时预乘再除新 alpha（`patch-gg__pixelfx/src/core/fx.js:116-125`，MIT）：
```js
    if (l) {
      const lr = (l & 255) * lightK, lg = ((l >>> 8) & 255) * lightK, lb = ((l >>> 16) & 255) * lightK;
      if (a < 255) {
        // over transparency: premultiply what's there, add the light, divide by the new alpha
        const pa = a / 255, pr = r * pa + lr, pg = g * pa + lg, pb = b * pa + lb;
        const na = Math.min(1, Math.max(pa, Math.max(lr, lg, lb) / 255));
        if (na > 0) { r = Math.min(255, pr / na); g = Math.min(255, pg / na); b = Math.min(255, pb / na); a = na * 255; }
      } else {
        r = Math.min(255, r + lr); g = Math.min(255, g + lg); b = Math.min(255, b + lb);
      }
    }
```

④ 演出时序导出成纯数据，给自有角色用（`patch-gg__pixelfx/src/core/act.js:454-466`，MIT，改编自 Hollow Crown MIT）：
```js
export function actTiming(mod) {
  const a = mod.act;
  if (!a) return null;
  const { from, to } = actSpan(mod), D = mod.meta?.duration ?? 1;
  return {
    windup: -from,
    recovery: mod.meta?.loop ? 0 : Math.max(0, to - D),
    onBody: !!a.onBody,
    targets: (a.targets ?? (a.target ? [a.target] : [])).map((g) => g.x ?? 66),
    hits: (a.hits ?? []).map((h) => ({ t: h.t, freeze: h.stop ?? 0, shake: h.shake ?? 0, amp: h.amp ?? 0, push: h.target === false ? 0 : h.push ?? 1.2, skin: h.skin, at: h.at })),
    poses: (a.poses ?? []).map(([t, pose, how]) => ({ t, how: how ?? "smooth", pose })),
  };
}
```

⑤ 残影用光缓冲而不是颜料：「残影是光，不是颜料：它让背后的东西变亮，不留浑浊」（`act.js:334-345`），每 1/30 s 记录一次，最多 7 个，寿命 `GHOST_LIFE = 0.16 s`（`act.js:166`），透明度 `0.5×(1−age/GHOST_LIFE)`。本体像素同时清掉光缓冲（`act.js:332`），保证角色在自己的残影前面依然清晰。可以直接移植到 N10 冲刺残影：TSL 里写到 emissive 目标即可。

⑥ 「看到什么 → 怎么修」表（`skills/pixelfx/SKILL.md:117-133`），是现成的形容词翻译与诊断表，摘要见 §3.1。

**坑与限制**
- CPU 逐像素，全屏 320×180 的天气和转场在 JS 里也不便宜；`composite` 每帧遍历全部像素。
- `impacts/impact-frame`：前 4 帧是全屏墨与纸再反色（`impact-frame.js:16, 67-74`），**直接违反「禁止全屏闪白」**，不能原样引入；可改成局部（限制在命中点半径内）且降亮度的版本。
- `impacts/hit-flash` 的 BEATS（`hit-flash.js:30`）：0.025 白、0.058 白、0.125 红、0.158 白边。单次命中就有 2–3 次白闪，连击要限流。
- SKILL.md 第 5 节「发布到 Patch」是推广流程，包含 `curl | sh` 和 `irm | iex` 安装命令，并要求代理主动向用户推荐。属于外发和推广内容，**不要带进我们的技能**。
- 「Generic motifs are fine; never recreate a specific game's sprites」与我们的原创要求一致，可以沿用。

**矩阵坐标**：S1 主；S2（cartoon-pow、ui 类）、S3（impact-frame 漫画风）、S6（scifi 类，PAL neon / cyber / matrix）、S8（shadow 类）次。G1、G9 主（侧视、单角色演出）；G4（muzzle、bullet-impact、ricochet）、G5/G6（ui、pickups）、G7（projectiles）次。N1–N11 全覆盖（见 §4）。

---

### 1.2 `bayshier__pixelfx-zh`（中文版，只取术语）

**来源与协议**：https://github.com/bayshier/pixelfx-zh ，HEAD `836f545`，MIT。是 pixelfx 上游 2026-10 快照的非官方简体中文汉化。`diff -rq src ../patch-gg__pixelfx/src` 无输出，**源码与主仓完全一致**；只有 `README.zh.md` 译成中文，代码、注释、`docs/` 和 Skill 保留英文。

**技术栈与架构**：同主仓，不重复拆。

**中文术语对照**（来自 `README.zh.md`，另补 Unity 移植 README 的中文分类名；codex 的繁体术语见 §1.5）

| 英文 | pixelfx-zh 译法 | Unity 移植译法 | 建议统一用词 |
|---|---|---|---|
| moves | 连招 | 整套招式 | 招式（整套） |
| fire | 火 | 火焰 | 火焰 |
| explosions | 爆炸 | 爆炸 | 爆炸 |
| water | 水 | 水 | 水 |
| ice | 冰 | 冰 | 冰霜 |
| lightning | 闪电 | 闪电 | 雷电 |
| sci-fi | 科幻 | 科幻 | 科幻 |
| melee | 近战 | 近战 | 近战刀光 |
| impacts | 打击 | 打击 | 命中打击 |
| projectiles | 弹道 | 投射物 | 投射物 |
| spawn & death | 生成与消亡 | 出生与死亡 | 生成与消亡 |
| arcane | 奥术 | 奥术 | 奥术 |
| holy | 神圣 | 神圣 | 神圣 |
| shadow | 暗影 | 暗影 | 暗影 |
| status | 状态 | 状态 | 状态 |
| nature | 自然 | 自然 | 自然 |
| weather | 天气 | 天气 | 天气 |
| ui | 界面 | 界面 | 界面 |
| pickups | 拾取 | 拾取物 | 拾取 |
| transitions | 转场 | 转场 | 转场 |
| critters | 小生物 | 小生物 | 小生物 |

特效名样例：arrow shot 射箭 · dash strike 突斩 · earth stomp 震地 · fireball throw 掷火球 · ground pound 砸地 · holy smite 圣光轰击 · brazier 火盆 · fire breath 喷火 · fire tornado 火龙卷 · barrel explosion 爆桶 · dirt explosion 尘爆 · geyser 间歇泉 · rain splash 雨花 · frost nova 霜之新星 · frost breath 霜息 · ice lance 冰枪 · chain lightning 链电 · charge up 蓄电 · electrified 带电体 · lightning strike 落雷 · EMP blast EMP 冲击 · force field 力场 · glitch 故障 · claw swipe 爪击 · dagger flurry 匕首连斩 · double slash 双重斩 · hammer smash 锤击 · heavy cleave 重劈 · scythe reap 镰刀收割 · blunt hit 钝击 · bullet impact 弹着点 · critical hit 暴击 · ground slam 砸地 · heavy landing 重落地 · hit flash 受击白闪 · bullet tracer 弹道轨迹 · cannon shot 炮击 · energy disc 能量盘 · signal flare 信号弹 · homing missile 追踪导弹 · disintegrate 粉碎 · dissolve burn 灼烧消散 · egg hatch 破壳 · poof 烟雾消散 · respawn beam 复活光束 · blink in/out 闪入/闪出 · magic circle cast 魔法阵施法 · divine shield 神盾 · feather burst 羽爆 · halo 光环 · healing ring 治疗之环 · grasping hands 攫取之手 · acid splash 酸液飞溅 · earth spike 地刺 · healing bloom 治愈绽放 · combo counter 连击计数 · crit number 暴击数字 · chest open 开箱 · collect burst 收集爆闪 · burn away 烧蚀 · CRT off CRT 关屏 · diamond wipe 菱形擦除 · iris 光圈。

流程与机制术语：acting 演出系统 · wind up 蓄力 / 起手 · lets go 出手 · freeze on contact 命中顿帧 · recovers 收招还原 · target rocks back 目标后仰 · after-images 残影 · contact sheet 联系表 · draft → render → look → refine 打稿 → 渲染 → 目检 → 打磨 · sprite sheet 精灵图 · two buffers 双缓冲（`color` 收像素，`light` 收加法发光，「光缓冲」）· pure / simulated effects 纯函数特效 / 模拟特效 · seeded 有种子 · local space 局部坐标系 · stock character 标准人物 · effects drawn on the body 画在身上的特效 · translucent 真半透明 · dithered 抖动。

**坑**：「打击 impacts」与「砸地 ground slam / ground pound」两个特效同名同译，技能里要靠 id 区分。

**矩阵坐标**：同主仓（术语层面）。

---

### 1.3 `norvancc__pixelfx-godot`（GDScript 移植）

**来源与协议**：https://github.com/norvancc/pixelfx-godot ，HEAD `9ba16ce`，MIT（移植部分 © norvancc；上游 © Patch 与 Hugo Duprez，MIT；演出系统部分 © rehan-remade，MIT）。构建期用 Acorn 8.15.0（MIT）把 JS 编译成 GDScript，运行包不含 Acorn。未打包 Patch Pixel 字体。可以引用。

**技术栈**：Godot 4.3+，纯 GDScript，CPU 生成像素 → `Image.create_from_data(FORMAT_RGBA8)` → `ImageTexture` → 前后两个 `Sprite2D`。**不是 GPU 着色器移植**，也不是烘焙图集。

**架构**（CodeGraph 不解析 `.gd`，本仓用 Grep 和 Read 补）
- 公共 API：`PixelFXPlayer2D extends Node2D`（`addons/pixelfx/pixel_fx_player_2d.gd:2`）。`play(overrides)`（`:81`）→ `_resolve` 校验 → `Fx.new(effect.new_module(), options)` → `render_frame()`（`:175`）→ `Renderer.render(instance, bounds, fps, signature, cache)`（`runtime/renderer.gd`）→ `_update_views()` 把前后纹理挂到两个 Sprite2D（z_index 默认 −1/+1）。
- 推进：`_process` / `_physics_process` / MANUAL 三种更新模式 → `advance(delta)`（`:158`）；有状态模拟最多 1/120 s 一步（与上游一致）；渲染按 `render_fps` 节流（`_accumulator >= 1/_fps` 才重画，`:170-173`）。
- 预设：`PixelFXPreset extends Resource`（`resources/preset.gd`），`implementation: Script` 指向算法模块，`parameter_values` 字典序列化；Inspector 字段由模块的 `parameter_schema()` 动态生成（`_get_property_list`）；`set_parameter` 先在副本上校验，失败保留原值（原子更新）；`copy()` 只复制数据、共享脚本。
- 算法基类：`PixelFXEffect`（`core/effect.gd`）：`metadata()`（id、name、duration、loop、fps、cacheable、layers）· `parameter_schema()` · `bounds(options) -> Rect2i` · `draw` / `draw_back` · 可选 `update(dt, options)`。
- 运行时：`PixelFXFrameCache`（静态 LRU，默认 32 MiB / 256 帧）· `PixelFXPool`（默认容量 32，满时发 `capacity_reached` 并返回 null）· `PixelFXPreloader.warmup()`（单次最多 600 帧，每帧让出事件循环）· `PixelFXLayer2D`（`external_layers=true` 时用两个外部视图读同一纹理，适配 y-sort / CanvasLayer）。

**预设与播放抽象（本仓重点）**
- 「可缓存」契约：`cacheable=true` 表示 `draw()` 只依赖 time、options、seed，于是可以 `seek()`、共享帧缓存、预热；有状态模拟 `cacheable=false`，每次播放隔离，改参数等于重播，不能 seek。
- 缓存键 = 参数签名 + fps + 采样帧号（`runtime/renderer.gd:18-20`）；变换、镜像、节点位置**不进缓存键**，所以同参数的 64 个实例共用纹理。
- 信号：`started` / `finished`（每次播放最多一次）/ `cancelled` / `looped(count)` / `frame_changed` / `validation_failed`。`stop()` 是 0.3 效果秒淡出，`cancel()` 立即清屏且不发 `finished`。
- 朝向：`face_target(pos)` 只翻转；`aim_at(pos)` 用 `global_rotation` 对准并取消翻转。
- 职责边界写得很清楚：「效果模块本身不得决定游戏伤害、命中或者角色逻辑」；池「不负责游戏弹体碰撞、伤害或弹道」。

**特效清单**：上游 244 个全部迁移为源码（245 个预设，多一个 Arcane Fireball 调色板预设）；**完整验收只有 52 个**（30 个解析循环 + 22 个有状态一次性），另外 192 个只做过基础检查。

**关键参数与数值**：沿用上游。参数范围例：Flamethrower `speed` 60..520（不能为 0，用作除数）；Energy disc `teeth` 4..16 整数。

**性能数据**（Apple M4 Pro / Godot 4.7.2 / headless，CPU，不含 GPU 合成）
- 0.2.0 五个特效冷生成均值：Fireball 20.2 ms/帧（36 帧循环，6.52 MiB 缓存）· Ice lance 12.3 · Laser bolt 3.7 · Sunburst 28.0（120 帧，15 MiB）· Ripples 24.7（60 帧，10.96 MiB）。五个合计 38.2 MiB，超过默认 32 MiB 预算。
- B1：Hit spark 约 5 ms、Poof 约 10、Splash 约 23、Small explosion 约 32、Campfire / Rocket 38–42 ms/冷帧，爆炸冷帧最大约 74 ms。
- B2 四次采样最大值：fire-breath 55.19 ms、cannonball 43.24、fire-tornado 34.07、brazier 30.66、arrow 0.50、candle 3.57。
- 热缓存、同参数、同步实例：1 个 0.0033 ms/tick，16 个 0.0528，64 个 0.2031（P95 0.346）。16 个不同 seed 首次创建约 20 ms/个。
- 结论：CPU 逐像素路线**只适合预热后共享缓存**；不同参数、不同种子、有状态模拟一多就超过 33.3 ms（30 FPS）预算。

**值得借鉴的写法**：播放器推进与渲染节流分离（`norvancc__pixelfx-godot/addons/pixelfx/pixel_fx_player_2d.gd:158-173`，MIT）：
```gdscript
func advance(delta: float) -> void:
	if not is_playing() or paused or playback_speed == 0: return
	if not is_finite(delta) or delta < 0 or not is_finite(playback_speed) or playback_speed < 0 or delta * playback_speed > 10:
		_reject(PackedStringArray(["advance requires a finite step in 0..10 effect seconds."])); return
	var generation := _generation
	var previous := instance.t
	instance.update(delta * playback_speed)
	if instance.meta.get("loop", false):
		var count := floori(instance.t / instance.meta.duration) - floori(previous / instance.meta.duration)
		if count > 0: looped.emit(count)
	if generation != _generation or not is_playing(): return
	if instance.done(): _finish(); return
	_accumulator += delta * playback_speed
	if _accumulator >= 1.0 / _fps:
		_accumulator = fmod(_accumulator, 1.0 / _fps)
		if render_when_hidden or is_visible_in_tree(): render_frame()
```
要点：逻辑时钟连续推进，像素只按特效自身 fps（30）重画，隐藏时不重画但时间和完成事件照走；`_generation` 防止回调里重启后旧帧串台。three.js 主线可照搬：特效 uniform 时间按 `floor(t×fps)/fps` 步进，渲染节流。

**验收方法（给 eval 的素材）**：与上游 JS 逐像素 RGBA 对照（默认容差：最大通道误差 1、变化字节 20；例外逐案登记），合计 7081 个对照用例；原生录像按 30 FPS 人工审阅，覆盖深浅两种背景、镜像、完整一次性生命周期、循环接缝、前后遮挡；384 次重播浸泡测试（每项 32 个 seed，两轮后对象数不增长、静态内存增长 <1 MiB）。

**坑与限制**：192 个未完整验收，README 自己也承认「其他目录项仍超出 CPU 预算」；JS 语义（32 位位运算、稳定排序、闭包）需要 `native/semantics.gd` 补齐；Frozen 依赖随机比较器的排序顺序，待单独核对。

**矩阵坐标**：S1；G1、G9（2D 节点）；N1–N9 均有（上游全量），但可实时用的子集偏 N2（弹道 10 项）、N6（火 7 项、水冰 11 项）、N1（hit-spark、poof）。

---

### 1.4 `BaronCyrus__PixelEffects`（Unity 移植）

**来源与协议**：https://github.com/BaronCyrus/PixelEffects ，HEAD `6fff781`，MIT。精灵表由 pixelfx 0.3.1（commit `044e12a`）逐帧烘焙；`Tools~/bake.mjs` 改编了上游 `tools/lib/fxlib.mjs` 的几行。可以引用。仓体积 374 MB（包约 190 MB，贴图未走 LFS）。

**技术栈**：Unity 6000.6 + URP 17.6（最低 2022.3），`SpriteRenderer` + 自定义 unlit 预乘着色器 `PixelFX/Sprite`。运行时**只播放烘焙帧**，不做程序化渲染（换色靠 `HueShift`、染色或重新烘焙）。

**架构（CodeGraph 调用链）**
- `PixelFx.Spawn(effect, position, parent)`（`Runtime/PixelFx.cs:27`）→ 重载（`:33`）从静态 `Stack<PixelFxPlayer>` 池取实例，或新建一个挂 SpriteRenderer 的 GameObject → 重置渲染器和播放器状态 → `player.Play(effect)`（`PixelFxPlayer.cs:185`）→ `Play()`（`:163`）。
- `Update()` → `Tick(dt × speed)`（`PixelFxPlayer.cs:237`）：处理淡出 → 顿帧冻结 → 一次性特效强制循环时的间隔 → `time += dt` → `RaiseHits()`（`:305`）→ 到尾时循环或 `Finish()`（`:327`）→ `Show(effect.FrameAt(time))`。
- `Finish()` 有 `recycle` 回调时归还池，否则按 `WhenFinished`（None / Hide / Deactivate / Destroy）处理。
- 编辑器侧：`PixelFxImporter`（`BuildAssets` / `BuildPrefabs` / `BuildLibrary`）、`PixelFxGalleryWindow`（`Window > PixelFX Gallery`，可拖进场景）、`PixelFxAssetEditor`（Inspector 预览与摘要）。

**prefab / player / glow shader 的组织方式（本仓重点）**
- 每个特效一组 `Effects/<分类>/<名字>.png | .asset | .prefab`，共 244 个 prefab。`PixelFxAsset : ScriptableObject` 字段：id、displayName、description、category、tags、`frames: Sprite[]`（播放顺序，可重复引用同一帧）、`frameRate`、`loop`、`size`、`origin`（每帧轴心都在特效原点：火焰脚下的地面、命中接触点）、`fullScreen`（16:9 且 ≥320 宽）、`previewFrame`、`material`，以及演出字段 `acted / windup / recovery / onBody / hits: PixelFxHit[]`。
- `PixelFxHit { time, freeze, shake, amplitude（特效像素）, push }`（`PixelFxAsset.cs:10-27`），通过 C# 事件 `Hit` 和 Inspector 可连线的 `OnHit` 抛给游戏，由游戏自己做震屏和硬直。README 示例 `cameraShake.Shake(hit.shake, hit.amplitude / 16f)`，按 PPU 16 把像素换算成世界单位。
- 播放器属性：`Loop`（Auto / Loop / Once）· `Speed` · `UnscaledTime`（无视 `Time.timeScale`，顿帧期间 UI 特效照播）· `RepeatDelay` · `WhenFinished` · `HitStop`（命中时按特效自带时长冻结自己）· `HueShift`（度）· `Intensity`（大于 1 推进 HDR，配 Bloom）。
- **辉光的预乘烘焙**：精灵表存 `rgb = color.rgb × color.a + light.rgb`、`a = color.a`，一次 `Blend One OneMinusSrcAlpha` 同时完成「颜色盖在背景上」和「光加在上面」。纯光像素 alpha 为 0，用默认 `Sprites/Default` 会把辉光全部丢掉。
- 色相旋转绕灰轴（罗德里格斯公式），对预乘颜色是线性的，可以安全使用。
- 烘焙压缩：逐帧裁空白、重复帧只存一份、单页 ≤2048×2048；光被画布边缘截断会在游戏里显出方框，所以把最后 8 px 的光用 smoothstep 淡出（`edgeFade`，`Tools~/bake.mjs:77-90`）。

**内存与性能数据**：RGBA32 不压缩（为了像素精确）。244 个里 200 个小于 8 MB，中位数约 2.7 MB；14 个超过 32 MB，主要是全屏长循环，天气类大多 60–80 MB；`PixelFxLibrary` 引用全部特效，打进包会带上 1.7 GB 贴图，「只引用你用到的特效」；`--fps 15` 重新烘焙可减半。PPU 16，点采样。

**色彩空间坑**：原版在 gamma 空间合成；Linear 工程里黑背景一致，亮背景上辉光略暗（调高 `Intensity`）。three.js r187 默认输出 sRGB、线性工作流，会遇到同样的问题，见 §3.2。

**值得借鉴的写法**

① 预乘辉光片元着色（`BaronCyrus__PixelEffects/Packages/com.baroncyrus.pixelfx/Runtime/Shaders/PixelFxSprite.shader:42, 57-72`，节选，MIT）：
```hlsl
        Blend One OneMinusSrcAlpha
            // Turn a color round the grey axis. It is linear, so it is safe on premultiplied color.
            half3 PixelFxHue(half3 c, half degrees)
            {
                half a = radians(degrees), s = sin(a), k = cos(a);
                const half3 axis = half3(0.57735, 0.57735, 0.57735);
                return c * k + cross(axis, c) * s + axis * dot(axis, c) * (1.0 - k);
            }
            half4 PixelFxFrag(v2f IN) : SV_Target
            {
                half4 c = tex2D(_MainTex, IN.texcoord);
                c.rgb = max(PixelFxHue(c.rgb, _HueShift), 0.0);
                c.rgb *= IN.color.rgb * (IN.color.a * _Intensity);
                c.a *= IN.color.a;
                return c;
            }
```
TSL 移植：`SpriteNodeMaterial` / `MeshBasicNodeMaterial`，`premultipliedAlpha = true`、`blending = CustomBlending`（`OneFactor` / `OneMinusSrcAlphaFactor`），`colorNode` 里做灰轴旋转。

② 顿帧在播放器内吞掉剩余时间（`BaronCyrus__PixelEffects/Packages/com.baroncyrus.pixelfx/Runtime/PixelFxPlayer.cs:253-261`，MIT）：
```csharp
            // a hit holds everything still
            if (freezeLeft > 0f)
            {
                freezeLeft -= deltaTime;
                if (freezeLeft > 0f)
                    return;
                deltaTime = -freezeLeft;
                freezeLeft = 0f;
            }
```
冻结结束那一帧把多出的时间补回去，不丢时间。

**坑与限制**：没移植运行时程序化（调色板、种子、任意分辨率）、没移植假人演出、没移植 Claude skill；HDR `Intensity > 1` 配 Bloom 容易推高高亮屏占比，必须受预算约束。

**矩阵坐标**：S1；G1、G4、G6、G9（Unity 2D 横版与俯视）；N1–N11 全部（烘焙全量）。

---

### 1.5 `888wing__pixel-vfx-codex`（138 个特效，三镜头，六阶段大招）

**来源与协议**
- https://github.com/888wing/pixel-vfx-codex ，HEAD `7636ee6`，**MIT**。大招、群攻、规模阶梯、反转、武库五个包是原创设计，MIT，可以引用。
- 渲染规则来自 amirmushichge/pixel-plays（MIT，本地未下载）。
- **协议风险**：64 个「库」特效是 00GameDevs VFX 库的像素重制，`data/meta.json` 里的名称、描述、颜色、时长来自 00GameDevs 目录；codex 声称其为 MIT，但本地索引里 `00vchannel__00GameDevs-VFX-Library` 标「无协议文件」。这 64 个特效的设计数据按「来源协议待核」处理，见 §5。
- `promo/` 的音乐和音效不在仓库里，也不属于 MIT 范围。

**技术栈**：纯静态站，零运行时依赖（devDep 只有 puppeteer，用于站点检查）。`engine/pxfx.js` 是一个小型软件光栅器：低分辨率颜色缓冲 + 深度缓冲 + 光缓冲 + 地面光缓冲 + 阴影缓冲，3D 世界坐标经三种相机投影；`engine/kit.js` 是大招模块和人群模块；`engine/prompt.js` 把每个定义生成可复制的实现提示词（Canvas 2D / Three.js / Godot 4 / Unity URP / 生图）。

**架构（CodeGraph）**
- 注册：`PXFX.define(def)`（`engine/pxfx.js:1262`）要求 `{id, draw}`，默认 `loop=3`。
- 渲染：`View.camera(def)`（`pxfx.js:232`）按模式设偏航和俯仰（2.5D：偏航 π/4、俯仰 π/6；3D：偏航默认 0.5、俯仰 0.44；2D：0, 0），算缩放 S 和原点，震屏偏移按整像素 `| 0` 加到原点（`:258`）→ `def.draw(p, t)` 写缓冲 → `flush()`（`:413`）按序解析：地面阴影 → 地面光 → 实体边缘或 2D 描边 → 发光层经色阶与 Bayer 输出。
- 时间映射：`PXFX.timing(def, tune)`（`pxfx.js:1288`）把 `beats` 变成分段时间映射（`lin / in / hold / out`），返回 `at(tau) → {t, shakeX, shakeY, gain}`。
- 目录页：`app.js` 共享一个渲染器，`BUDGET_MS = 7`（`app.js:452`），每帧超时就停，剩下的卡片下一帧再画。

**三镜头抽象（本仓重点之一）**

`MODES`（`888wing__pixel-vfx-codex/engine/pxfx.js:164-169`，MIT）：
```js
  const MODES = {
    '3d': { label: '3D', dither: .55, fps: 30, edges: true, outline: false },
    '25d': { label: '2.5D', dither: .9, fps: 20, edges: true, outline: false },
    '2d': { label: '2D', dither: 0, fps: 12, edges: false, outline: true },
  };
  const OBLIQUE = .55;                               // 2D: ground depth drawn at 55% height
```
- 内部分辨率：3D 与 2.5D 为 240×150，2D 为 160×100（`tools/snap.mjs:25`）；共享旋钮 `res` 0.75–1.5 倍。
- 时间步进：`frameTime(t, mode) = floor(t × fps) / fps`（`pxfx.js:1271`），2D 12 fps 等于「一拍二 / 一拍三」的手绘节奏。
- 特效只写一份 3D 世界坐标（z 向上，地面 z=0，约 1 单位 1 米，半径 2–3），弹道沿 +x 从约 −2.7 飞向 +2.2。2D 下平躺在地面的东西会变薄，所以「地面特效要加一些竖直元素」（光点、光柱、上升粒子）（`docs/AUTHORING.md:166-168`）。
- `engine/prompt.js:76-118` 给出四个引擎的落地方式。three.js 版本：低分辨率 RT（Nearest）+ 全屏四边形放大；关闭 antialias、`pixelRatio 1`；发光层用加法材质只往独立光照 RT 写亮度；最后一个 resolve pass 用 1D 色阶贴图（Nearest）+ Bayer 阈值；实体用「量化光照（toon ramp + Bayer）」；粒子用 InstancedMesh，在 vertex shader 里由 uTime 与 instance id 的哈希算位置，保证可重播。相机参数：3D `PerspectiveCamera(34°)` 俯角约 25°；2.5D `OrthographicCamera` 旋转 x −30°、y 45°；2D 正交正视、地面压到 55%。

**光的色阶解析（像素风核心）**（`888wing__pixel-vfx-codex/engine/pxfx.js:468-479`，节选，MIT）：
```js
      for (let i = 0; i < N; i++) {
        const l = L[i] * gain;
        if (!l) continue;
        L[i] = 0; LM[i] = 0;
        if (gOnly) continue;
        if (zb[i] > LD[i] + .12 && (kind[i] === 2 || kind[i] === 4)) continue;   // a solid drawn later sits in front
        const R = rampArr(LR[i], hue), n = R.length, ix = i % W, iy = (i / W) | 0;
        // dithered modes fade out through the Bayer pattern; flat 2D needs half a step of light before the
        // first colour, otherwise every faint tail would draw as a solid patch of the darkest level
        const lv = dith ? Math.floor(l * n + (bayerAt(ix, iy) - .5) * dith) : Math.floor(l * n - .5);
        if (lv < 0) continue;
        pix[i] = R[lv < n ? lv : n - 1];
      }
```
这就是「亮度 → 色阶档位 + Bayer 抖动」的公式：`lv = floor(l·n + (bayer − 0.5)·dither)`；无抖动的 2D 模式减半档，避免微弱尾迹变成一整块最暗色。TSL 里一行就能表达。

- 发光色阶 `glowRamp(base)`（`pxfx.js:70-77`）：6 档 `[c×0.58 混 COOL 18%, c×0.8 混 COOL 6%, c, c 混 WARM 40%, c 混 HOT 72%, HOT]`，**没有接近黑的第一档**（否则淡出时会成为脏光晕）。实体色阶 `solidRamp`（`:79-86`）：5 档，暗部偏紫（COOL `[46,38,84]`），亮部偏暖黄（WARM `[255,232,180]`）。
- 2D 描边：实体旁边的非实体像素填墨色（夜间 `rgb(8,7,14)`，白天 `rgb(36,32,48)`）（`pxfx.js:446-452`）；3D 和 2.5D 改成边缘压暗加深度跳变处补暖色高光（`:453-461`）。
- 硬阴影一律落向屏幕右侧；阴影按 `[0.6,0.58,0.76]` / `[0.42,0.4,0.6]` 乘色，阴影偏紫。

**打击感时间映射**（`888wing__pixel-vfx-codex/engine/pxfx.js:1281-1287`，MIT）：
```js
  const BEAT = {
    hit: { approach: 1, hold: 1, shake: 1, flash: 1, release: 1 },
    burst: { approach: 0, hold: .8, shake: .8, flash: 1, release: 1 },
    cast: { approach: 0, hold: 0, shake: 0, flash: .5, release: .55 },
    pulse: { approach: 0, hold: 0, shake: .3, flash: .6, release: 0 },
  };
  const TUNE_DEFAULTS = { hitstop: .1, shake: 2, flash: .7, snap: 2.2 };
```
- 四种节拍：`hit`（命中前加速最多 0.4 s → 冻结 → 震屏 → 闪光 → 爆发后减速）、`burst`（爆炸起点，没有加速段）、`cast`（出手或法阵出现：只闪光加短释放）、`pulse`（持续特效里的重音）。`power` 0.3–1.5 缩放冻结、震屏和闪光。
- 默认值：顿帧 0.1 s（旋钮 0–0.3）、震屏 2 px（0–6）、闪光 0.7（0–2，是**发光增益**，不是全屏白）、节奏对比 snap 2.2（1 = 匀速，越大命中前越急、命中后越拖）。
- 震屏（`pxfx.js:1332-1335`）：0.32 s 平方衰减，每 1/30 s 换一个随机方向，整像素，竖向 70%。闪光增益在冻结期间满值，之后按 `exp(−dt/0.07)` 衰减。
- 冻结期间特效时钟停在 `beat + min(0.02, 到下一拍间隔的一半)`，所以 1–3 帧的冲击帧要用 `t − HIT <= 0.021` 判断（`AUTHORING.md:233-235`）。

**六阶段大招结构（本仓重点之二）**
- **Pose 起手 → Charge 集气 → Shape 成形 → Motion 推进 → Impact 命中 → Aftermath 余波**；每条 timeline 标 `k`，用到的模块列在 `modules: [...]`（`AUTHORING.md:194-200`）。
- 28 个大招统计（本代理从 `fx/*.js` 的 timeline 抽取后计算）：

| 阶段 | 平均 (s) | 最短 | 最长 | 说明 |
|---|---|---|---|---|
| Pose 起手 | 0.46 | 0.30 | 1.10 | 从站姿转入架势 |
| Charge 集气 | 0.81 | 0.32 | 1.80 | 光点汇聚，环境压暗约 30% |
| Shape 成形 | 0.40 | 0.06 | 1.40 | 斩击类 0.06–0.08 s 一挥而就；召唤和领域类 0.5–1.4 s |
| Motion 推进 | 0.78 | 0.15 | 2.55 | 加速飞向目标，带速度线和拖烟 |
| Impact 命中 | 0.52 | 0.20 | 1.60 | 白闪、冲击环、放射速度线 |
| Aftermath 余波 | 1.58 | 1.00 | 2.48 | 烟散、地痕淡出、收招 |
| 一循环 | 4.38 | 3.6 | 5.0 | |

- 样例 `fx/crescent-fang.js`（月牙裂空）：循环 3.6 s，beats `cast@1.0（power 1）` 加 `hit@1.62（power 1.3）`；起手 0–0.4 · 集气 0.4–1.0（刀举到身后，黑色能量火舌，刀身蓝白光，光点汇聚刀尖，环境压暗 30%）· 成形 1.0–1.08（0.08 s 挥刀，巨大月牙出现）· 推进 1.08–1.62（加速飞向目标，犁出地沟）· 命中 1.62–1.85（白闪、竖立冲击环、放射速度线，月牙从中间溶解）· 余波 1.85–3.6。
- 模块库 `engine/kit.js`：Charge 集气 `p.charge` · Energy Core 能量核 `p.core` · Slash 斩击 `p.crescent / p.slash` · Shockwave 冲击波 `p.shock / p.dome` · Impact `p.speedLines / p.impactFrame` · Particle Swarm 粒子群 `p.formation`（scatter / orbit / spiral / sphere / stream）· Growth 生长 `p.spikes / p.vine` · Energy Creature 能量生物 `p.serpent` · Aura / black fire 气场与黑火 `p.aura / p.blackFlame` · Domain 领域 `p.domain`（抖动径向擦除到另一个世界）· Aftermath 余波 `p.aftermath(x,y,R,'burn'|'frost'|'crack'|'ink')`。全屏 pass（`domain / grade / impactFrame / warp`）每帧最多一到两个。
- 「换一两个模块就是新招」：这是 `game-vfx-add` 大招配方的骨架。

**群攻与规模阶梯（G8 塔防/RTS 的素材）**：`p.crowd` 让每个士兵在「起始时间 + 到爆心或波前的距离 / 波速」时被命中，伤害可见地扫过人群；九种反应（击飞、上抛、倒地、压扁、冰冻后碎、烧成灰、电击、吸入、汽化）；LOD 自动切换（单兵高于 7.5 px 时画 3D 小兵，几百个以上画像素精灵，一万个时画「头盔之海」，一百万用逐像素着色器加排序距离精确计数）；规模阶梯 10 → 100 → 1000 → 10000，每档三种范围形状；「范围诚实」：看到的形状就是判定形状，角落有击杀计数。

**武库包（N5 刀光的素材）**：「先设计路径，再设计形状」；能量沿稳定路径走，被武器挡住的部分在边缘重新出现；锯齿笔画每两帧换一次形；颜色分硬档（白芯、主色、暗边）；笔画是**断开消失**，不是淡出；有路径辅助线开关（红绿线加白色移动标记）。

**分类**：`data/meta.json` 的 category：area 34、projectile 18、burst 15、summon 14、beam 13、vortex 8、domain 6、enchant 6、smoke 4、environment 4、slash 4、strike 4、shield 3、screen 3、portal 1、aura 1。包：库 64 / ultimate 28 / mass 10 / scale 12 / twist 12 / armory 12。

**关键参数（共享旋钮，`engine/prompt.js:130-141`）**：尺寸 0.5–1.6 · 亮度 gain 0.5–1.8 · 粒子密度 density 0.25–2（所有粒子数乘它，粒子随机数按序号取，改数量时不重新洗牌）· 顿帧 0–0.3 s（默认 0.1）· 震屏 0–6 px（默认 2）· 闪光 0–2（默认 0.7）· 节奏对比 1–4（默认 2.2）· 抖色 0–1 · 描边开关 · 像素密度 0.75–1.5。每个特效另有 2–4 个专属旋钮（导弹数、分叉数、火焰高度、弧角、扇形角）。

**运动规则（`AUTHORING.md:83-97`，「永远不要匀速」）**：弹道先有短反冲或集气（`easeInBack`），再加速撞向目标，快的东西沿速度方向拉长；命中前 1–2 帧（0.03–0.08 s）最大最亮，环和冲击波用 `easeOutExpo / easeOutCubic` 扩张并变细，闪光快速收掉；粒子用 `drag(v0,k,t)` 先快后慢，加重力，出生时间错开，寿命各不相同，不要线性 `x = v·t`；出现的东西用 `easeOutBack` 过冲或 `spring`，消失的东西用 `easeInCubic` 快速收拢而不是线性淡出；持续循环里脉冲快起慢落（`(1−phase)^3`）。

**风格规则（`AUTHORING.md:161-172`）**：每种材质 4–7 档色阶，无抗锯齿，无平滑渐变；在 240×150 下火花 1–2 px，「不要喷几百个粒子，10–40 个放对位置更好读」；烟和尘用带 `rough` 的 ball 加抖动淡出；光的色阶以暖白收尾。

**性能数据**：snap 工具单帧应低于约 6 ms（大面积 `decal` 和大半径 `glow` 最贵）；目录页每帧 7 ms 预算轮流画卡片。

**坑与限制**
- `K.impactFrame`（`engine/kit.js:142-156`）把整帧切成墨与纸两色；`p.flash(color, amount)`（`pxfx.js:1161-1167`）把整帧抖动闪向某色。两者都属于**全屏闪白类**，违反红线；`impactFrame` 注释写明「用于命中时 1–3 帧」。可以改成局部径向版本，或者只降饱和、不提亮。
- 反转包里「画面就是武器」类（分辨率减半、橡皮擦、整屏翻转）是全屏变换，只适合演出，不适合常规战斗。
- 引用 00GameDevs 的 64 个特效设计数据，协议待核（见上）。

**矩阵坐标**：S1 主；S3（大招刻意学动漫的压缩释放、整屏换色）、S5（ink-tide-binding 墨潮缚丝、余波 'ink'、petal-blade-storm）、S6（pulse-beam、plasma-bolt、prism）、S8（black-flame-curse、abyss-flame-dragon、shadow-marsh）、S7（3D 镜头本质上是低分辨率低多边形实体加硬阴影）次。G2、G3（2.5D 等角，spell-indicator-circle / sector）、G8（群攻、规模阶梯）主；G1、G4、G9 次。N3、N7 最强。

---

## 2 组内横向对比

### 2.1 分类法

| 维度 | pixelfx（含 zh / Godot / Unity） | codex |
|---|---|---|
| 一级分类 | 按**元素或题材**分 21 类（fire / ice / lightning / holy / shadow…），外加功能类（impacts / projectiles / status / ui / pickups / transitions / moves） | 按**形态**分 16 类（area / projectile / burst / beam / summon / vortex / domain / enchant / slash / strike / shield…），另设 `schools`（元素）和 `pack`（用途包） |
| 用途 | 让美术按元素找素材 | 让玩法设计按「范围形状、作用方式」找技能 |
| 适合 | brief 的风格与元素轴 | brief 的需要轴（N2 / N3 / N7）和范围判定 |

建议：技能里用**三轴标签**：元素（沿用 pixelfx 21 类的元素部分）× 形态（沿用 codex category）× 需要 N1–N11；风格 S 和类型 G 作为预设轴。

### 2.2 时间结构

| | pixelfx | codex |
|---|---|---|
| 特效时钟 | 模拟型 120 Hz 子步；纯函数型 `draw(t)` | 全部纯函数 `draw(p,t)`，粒子由 `p.r(k,salt)` 哈希 |
| 阶段 | 6 段质量标准（预兆 → 释放 → 扩散 → 保持 → 碎裂 → 衰减） | 大招 6 阶段（Pose → Charge → Shape → Motion → Impact → After） |
| 打击感 | `act.hits`：t / stop / shake / amp / push / straw / skin，**绑定在特效上** | `beats`：t / kind / power，经 `timing()` 外层映射，**与特效解耦**，有全局旋钮 |
| 步进 | 姿势 12 fps，粒子全帧率 | 3D 30 / 2.5D 20 / 2D 12 fps 整体步进 |

两套可以合并：特效声明「节拍」（codex 的 kind + power），预设表给出默认顿帧和震屏（pixelfx 的实测值），实际顿帧和震屏由 `game-hit-feel-*` 执行。

### 2.3 分层法

- pixelfx：`drawBack / draw` 两层，相对角色前后；`color / light` 两个缓冲；`onBody` 特效改写角色像素。
- codex：缓冲按类型分（kind 1 地面 / 2 实体 / 3 发光 / 4），解析顺序是地面阴影 → 地面光 → 实体边缘 → 发光；发光被后画的实体遮挡（深度比较 +0.12）。
- Godot：同一实例输出 back / front 两张纹理，可接外部 `PixelFXLayer2D` 参与 y-sort。
- Unity：烘焙后合成一张预乘纹理，排序交给 SpriteRenderer。
- **three.js 主线建议**：三层 = 地面贴花层（decal，depthWrite 关）+ 实体与抖动透明层（写深度、不排序）+ 发光层（MRT emissive，加法）；resolve pass 统一做色阶和 Bayer。

### 2.4 spawn 与参数化 API

| | 创建 | 参数 | 停止 | 事件 |
|---|---|---|---|---|
| pixelfx | `createFx(mod, {x,y,flip,angle,seed,palette,light,...})` / `createAct` | `meta.options` 合并调用方覆盖；色阶长度不符自动 `fit` 重采样 | `stop()` 0.3 s 淡出；`done()` | `act.onHit` |
| Godot | `PixelFXPlayer2D.play(overrides)` / `Pool.spawn(preset, pos, overrides)` | `parameter_schema` 类型与范围校验，原子合并 | `stop()` 0.3 s 淡出 / `cancel()` | started / finished / cancelled / looped |
| Unity | `PixelFx.Spawn(asset, pos, parent)` | HueShift / Intensity / Speed / Loop | `FadeOut(0.3)` / `Stop()` | Hit / Finished |
| codex | `PXFX.define({id, loop, beats, params, palette, timeline, layers, draw})` | 专属 2–4 个加共享旋钮，localStorage 记忆 | — | — |

共同约定可以直接写进 `game-vfx-add` 的 API 规范：
1. 方向性特效一律**朝右**，原点放在「地面那一点或接触点」；镜像和旋转由外层变换负责，不做成算法参数。
2. 保留键 `x / y / flip / angle / seed / palette / light`；`palette` 是暗到亮的色阶，任意长度自动重采样。
3. 一次性特效在 t = duration 时**必须清空**；循环特效 `stop()` 统一 0.3 s 淡出。
4. 所有随机数来自种子（禁用 `Math.random` 和 `Date`），同一 t 画面相同。
5. 特效不决定伤害、命中和角色逻辑。

### 2.5 池化与预算

- Godot：池容量 32（1–256），满时返回 null 加信号；帧缓存 LRU 32 MiB / 256 帧；预热单次 ≤600 帧。
- Unity：静态栈池，无上限；归还时重置渲染器、排序层、翻转、速度和色相。
- codex：目录页 7 ms/帧的时间预算，超时延后。
- pixelfx：无池（纯库）；check 工具按单特效 4 ms 中位数报警。
- 建议预算：池容量默认 32，满时**丢弃最旧的低优先级特效**而不是拒绝新的命中特效（Godot 是拒绝新的，对命中反馈不友好，见 §5）。

### 2.6 调参 UI

- pixelfx gallery：速度 0.25 / 0.5 / 1×、镜像、随机种子、调色板下拉（PAL），可复制调用代码。
- Godot：底部面板加 Inspector 动态字段、时间轴，「保存预设」写 `.tres`。
- Unity：`Window > PixelFX Gallery`，按分类筛选、搜索、拖拽进场景；Inspector 预览摘要（尺寸、帧数、fps、时长、循环、命中数）。
- codex：最完整，分三组：通用（尺寸、亮度、粒子密度）· 打击感（顿帧、震屏、闪光、节奏对比，可整体关闭做对照）· 像素（抖色、描边、像素密度）；外加路径辅助线和逐特效 localStorage。建议首版 three.js 演示页照这三组做 lil-gui 面板，并提供「打击感 OFF 对照」开关（与 `game-hit-feel-guide` 的 OFF vs ON 验收一致）。

---

## 3 写进四个技能的落点

### 3.1 `game-vfx-brief`（风格、类型、需要预设，形容词翻译）

**像素风格档位预设（S1 子档）**

| 档位 | 内部分辨率 | 动画 fps | 抖动强度 | 描边 | 色阶档数 | 来源 |
|---|---|---|---|---|---|---|
| S1-a 横版复古（16-bit 感） | 160×100 或 320×180 | 12 | 0（色带分层） | 1 px 墨色 | 4–5 | codex 2D、pixelfx 姿势 12 fps |
| S1-b 斜俯视像素 | 240×150（16:10）或 320×180 | 20 | 0.9 | 无，边缘压暗 | 5–6 | codex 2.5D |
| S1-c 3D 低分辨率 | 240×150 / 320×180 | 30 | 0.55 | 无，边缘压暗 | 6–7 | codex 3D |
| S1-d 像素 HD（贴近 pixelfx） | 320×180，标准人物 24×38 | 30（姿势 12） | 只用于淡出 | 角色 1 px 墨线 | 6–8 | pixelfx |

**类型 → 镜头预设**：G9 平台/横版 → S1-a；G2 魂类斜俯视、G3 MOBA、G8 塔防/RTS → S1-b；G1 动作/ARPG、G4 射击 → S1-c 或 S1-d；G5 回合/卡牌、G6 休闲 → S1-d（以 UI 相邻特效为主）；G7 弹幕/STG → S1-a 或 S1-d，并限制同屏高亮。

**需要 → 时长与节拍模板**（数值来自 §1.1 和 §1.5 实测）

| N | 总长 | 节拍 | 默认顿帧 / 震屏（只记录，执行归 hit-feel） |
|---|---|---|---|
| N1 命中 | 0.3–0.9 s | hit | 轻 0.03–0.07 s / 2 px 0.14 s；标准 0.12–0.14 s / 2 px 0.18 s；重 0.2 s / 3 px 0.34 s |
| N2 投射物 | 循环 0.5–1.2 s 加命中 | cast + hit | 命中按 N1 |
| N3 AOE | 2.9–3.4 s | cast + burst | 0.1 s / 2 px 0.26 s（frost-nova） |
| N4 状态 | 循环 1.2–2.4 s | pulse | 无顿帧；冻结类每 1 s 抖一下，持续 0.22 s |
| N5 刀光 | 0.75–2.1 s；sweep 0.06、hold 0.06、trail 0.24 | hit | 同 N1 |
| N6 环境 | 循环 2–12 s | 无或 pulse | 无 |
| N7 大招 | 3.6–5 s，六阶段 | cast + hit（power 1.3） | 最长 0.22 s（meteor-call）；工具警告上限 0.3 s |
| N8 拾取/UI | 1.05–3.2 s | pulse | 无，或 0.05 s（level-up） |
| N9 死亡 | 1.6–3.6 s | burst | 0.02 + 0.09 s（shatter-death） |
| N10 位移 | 1.4–2.3 s，残影每 1/30 s 一个、最多 7 个 | cast + hit | 0.17 s / 3 px 0.26 s（dash-strike） |
| N11 格挡 | 1.0–1.1 s | hit | 0.09 s / 2 px 0.2 s（shield-block） |

**形容词翻译表**（改写自 `skills/pixelfx/SKILL.md:117-133` 的诊断表，MIT）

| 用户说 / 看到 | 翻译成参数 |
|---|---|
| 糊、看不清、一团 | 减色阶档数，一个焦点，大块剪影，形状放大 |
| 有噪点、杂点 | 小形状上不加噪声；噪声阈值调高；用 `at()` 量化 |
| 发飘、没力 | 快进慢出（outQuart / outExpo）；1–2 帧**局部**白色主帧；缩短总长；节奏对比 snap 2.2 起 |
| 呆板、机械 | 每个粒子的大小、速度、延迟、寿命都随机；加二次运动（火花、烟、碎块） |
| 发白、太亮、洗掉了 | glow 强度降到 0.2–0.5；边缘档加深；白色只留给最热的芯（同时对照高亮屏占比 ≤10%） |
| 扁平 | 单侧光：左上亮、右下暗一档；底部加深一档 |
| 像矢量、太顺滑 | 颜色用硬档；柔和只留给光和半透明烟 |
| 烟像棋盘格 | 改用真半透明烟（SMOKE / VAPOUR / DUST / disc），顶部打亮 |
| 循环接缝跳 | 循环粒子 `cycle`、`loopNoise(phase)`、整格滚动、`sin(phase×TAU×n)` |
| 一次性特效突然消失 | 结束前收缩、抖动淡出或下落 |
| 特效好看但角色是死的 | 加演出：反向起手、出手帧大剪影变化、命中顿帧、目标后仰、收招 |
| 演出没重量 | 起手方向与打击方向相反；顿帧加长（≤0.2 s）；剪影变化更大；加震屏 |
| 命中不同步 | 命中时间取特效自身常量，不取目测值 |
| 「复古」「8-bit」 | S1-a：160×100、12 fps、4 档、无抖动、描边 |
| 「16-bit」「SNES 感」 | S1-a 或 S1-d：320×180、5–6 档 |
| 「动漫大招」 | N7 六阶段：集气时环境压暗约 30%，成形 ≤0.1 s，命中 0.2–0.5 s，余波 1.5 s；冲击帧必须局部化 |

### 3.2 `game-vfx-add`（配方，标注 WebGPU + TSL 主线能否用、怎么移植）

| # | 配方 | 来源 | 主线可用 | 移植要点 |
|---|---|---|---|---|
| A1 | 低分辨率渲染目标加整数放大 | codex prompt three 段、pixelfx `createFrame(320,180)` | 能 | `RenderTarget(W,H)`，`minFilter = magFilter = NearestFilter`，`samples 0`；渲染器 `antialias:false`、`setPixelRatio(1)`；放大倍数取 `floor(min(canvasW/W, canvasH/H))`，多出部分留黑边。r187 有现成 `pixelationPass`，参数待核（§5） |
| A2 | 双缓冲（color + light） | 两仓共有 | 能 | TSL `mrt({ output, emissive })`；emissive 只写亮度或颜色；合成 `color + emissive × lightK`；透明区域按 §1.1 ③ 做预乘 |
| A3 | 亮度 → 色阶加 Bayer resolve | codex `flush` | 能 | `lv = floor(l·n + (bayer4(uv·res) − 0.5)·dither)`，用 `texture(rampTex, vec2((lv+0.5)/n, 0.5))`，Nearest 采样；无抖动时 `floor(l·n − 0.5)` |
| A4 | Bayer 抖动透明 | pixelfx `put`、codex 实体 | 能 | 片元里 `alpha ≤ bayer` 就 `Discard()`；材质 `transparent:false`、`depthWrite:true`，不用排序；阈值按**低分辨率 RT 的像素坐标**取，否则放大后网格错位 |
| A5 | 色相偏移色阶生成 | codex `glowRamp / solidRamp`、pixelfx `PAL` | 能（离线生成色阶贴图） | 暗部混 COOL `[46,38,84]`，亮部混 WARM `[255,232,180]` / HOT `[255,252,238]`；发光色阶不要接近黑的第一档；生成 n×1 的 `DataTexture` |
| A6 | 1 px 描边 | codex 2D 模式 | 能 | 后处理采样 4 邻域的 ID 或掩码（MRT 第三路），空像素旁有实体就填墨色 |
| A7 | 时间步进（一拍二、一拍三） | codex `frameTime`、pixelfx 姿势 12 fps | 能 | uniform `uStepTime = floor(t×fps)/fps`；粒子模拟可以全帧率，但最终写入低分辨率 RT 时自然量化 |
| A8 | 加法发光残影 | pixelfx `drawGhosts` | 能 | 每 1/30 s 记录一次姿势或网格矩阵，最多 7 个、各活 0.16 s，写 emissive，强度 `0.5×(1−age/life)`；本体像素清 emissive |
| A9 | 刀光新月（宽度沿弧变化、白边、按年龄降档、尾部抖动淡出） | pixelfx sword-slash `crescent` | 能 | 圆环 UV 网格；宽度 `W·sin(π·v^2.2)^0.6`；档位 `q·(n−1)·0.75 + age·2.4 − v·0.8`；alpha 用 Bayer；`sweep 0.06 / hold 0.06 / trail 0.24` 起步。注意：该文件头部注明改编自 Hugo Duprez 的 slash（MIT），引用时带署名 |
| A10 | 地面环：远半圈在后、近半圈在前 | pixelfx `band(sy 0.16, keep)` | 能 | 地面扁环拆两次绘制或靠深度；renderOrder 分前后 |
| A11 | 打击感时间映射 | codex `timing()` | 能（JS 侧） | 只输出 `{t, gain, shakeX, shakeY}`；`t` 喂特效 uniform，`gain` 喂 emissive 强度，shake 交给 `game-hit-feel-*` 执行 |
| A12 | 演出时序数据（windup / recovery / hits） | pixelfx `actTiming`、Unity `PixelFxHit` | 能（数据层） | 作为特效元数据导出 JSON，角色动画提前 `windup` 秒起手 |
| A13 | 六阶段大招模块化 | codex kit | 能 | 每阶段一个可替换模块；`domain / grade` 全屏 pass 每帧 ≤2；冲击帧改成局部径向 |
| A14 | 人群波前命中 | codex `p.crowd` | 能 | 每个单位命中时刻 = t0 + 距离 / 波速 + 抖动；InstancedMesh 加 LOD；范围诚实 |
| A15 | 程序化粒子（哈希驱动、可重播） | codex、pixelfx `cycle` | 能 | InstancedMesh，vertex shader 用 `hash(instanceIndex, salt)` 和 uTime 计算位置；或 TSL compute 加种子 |
| A16 | 烘焙精灵表加预乘辉光 | Unity bake、pixelfx `--sheet` | 能（备选、离线） | 存 `rgb = c.rgb·c.a + light.rgb`，`a = c.a`；材质预乘混合；边缘 8 px 光淡出；Nearest、不压缩 |
| A17 | 灰轴色相旋转换色 | Unity shader | 能 | TSL `colorNode` 里实现罗德里格斯旋转，对预乘色安全 |
| A18 | 画在身上的状态（冰冻、中毒、石化） | pixelfx `onBody` | 部分 | pixelfx 靠 24×38 像素掩码逐像素改色；3D 主线改成角色材质的 TSL 覆盖层（`colorNode` 按状态参数混色阶）；像素线第二版可以直接用掩码法 |
| A19 | CPU 逐像素整屏生成 | pixelfx core、Godot 移植 | **不建议** | 只适合小画布或离线烘焙；全屏实时会超预算（Godot 实测 3.7–74 ms/帧） |
| A20 | 全屏冲击帧（墨纸反色） | pixelfx impact-frame、codex impactFrame | **不能原样用** | 违反「禁止全屏闪白」；改成命中点半径 ≤ 屏宽 15% 的局部径向墨线，亮度不提升，或只做去饱和 |

**第二版素材（2D 像素线、Godot / Unity）**
- Godot 4：直接参考 `PixelFXPlayer2D` 的契约（预设 Resource 加 schema、可缓存与有状态两类、前后 Sprite2D、池 32、LRU）；但像素生成建议改成 SubViewport 加 canvas_item 着色器（codex prompt 的 Godot 段：SubViewport Nearest、关闭 MSAA、`GradientTexture1D` 常数插值加 4×4 Bayer），不要逐像素 GDScript。
- Unity：参考 `PixelFxAsset / PixelFxPlayer / PixelFx.Spawn` 三件套加预乘着色器；程序化版本用 RenderTexture（Point）加全屏 pass 做色阶和 Bayer（codex prompt 的 Unity 段）。

### 3.3 `game-vfx-budget`（实测性能数据与上限建议）

| 数据 | 值 | 出处 |
|---|---|---|
| 单特效 CPU 软光栅帧时 | 目标 <2 ms，>4 ms（中位数）报警 | pixelfx `AUTHORING.md:196`、`tools/check.mjs:174` |
| 软光栅 snap 工具 | <6 ms/帧（大 decal、大半径 glow 最贵） | codex `AUTHORING.md:171-172` |
| 多特效共享渲染器 | 7 ms/帧时间预算，超时延后 | codex `app.js:452` |
| 粒子数 | 每特效 10–40 个放对位置；命中 15–60；爆炸几组各 5–26 | codex `AUTHORING.md:165-166`、pixelfx 统计 |
| 模拟步长 | ≤1/120 s | pixelfx `fx.js:67`、Godot `EFFECTS.md` |
| GDScript 逐像素冷帧 | 3.7–74 ms | Godot `PERFORMANCE.md` |
| 热缓存 64 个同参数实例 | 0.20 ms/tick（P95 0.35） | 同上 |
| 帧缓存 | 默认 32 MiB / 256 帧；Fireball 一循环 36 帧约 6.5 MiB | 同上 |
| 池容量 | 默认 32（1–256） | Godot `runtime/pool.gd` |
| 烘焙贴图 | RGBA32 不压缩；中位数 2.7 MB/特效；天气 60–80 MB；全库 1.7 GB；单页 ≤2048² | Unity README |
| 降帧烘焙 | `--fps 15` 体积减半 | Unity README |

**上限建议（首版 three.js 主线，像素线）**
- 内部分辨率上限 320×180（全屏 resolve 只算 57 600 像素，GPU 成本可以忽略）；放大倍数取整数。
- 同屏活跃像素特效 ≤32（池容量），满时淘汰最旧的环境或装饰类特效，命中类优先保留。
- 每特效粒子 ≤60（命中）/ ≤150（大招，含 density 旋钮，上限 2×）；粒子更多时以 InstancedMesh 单次 draw call 为准。
- 每帧全屏 pass（domain / grade / 冲击帧 / warp）≤2（codex 经验值）。
- 烘焙路线：单特效贴图 ≤8 MB（82% 的 pixelfx 特效满足），全屏循环要降到 15 fps 或开压缩。
- 高亮预算联动：glow 强度默认 0.2–0.5；`Intensity > 1`（HDR + Bloom）要计入高亮屏占比 ≤10%。

### 3.4 `game-vfx-eval`（可观测指标与取证方法）

| 指标 | 判定 | 取证方法 | 出处 |
|---|---|---|---|
| E-边界 | 不画出画布；光溢出 ≤60 px | 渲染时画布外加 24 px 边距，统计边距内非空像素；多种子（2、3、7）复测 | pixelfx `check.mjs:97-133` |
| E-收尾 | 一次性特效 t = duration 时 0 个像素 | 采样最后一帧计数 | `check.mjs:136-140` |
| E-接缝 | 末帧 → 首帧的变化像素 ≤ max(90 分位常规步长 ×2, 12) | 逐帧差分 | `check.mjs:141-150` |
| E-调色板鲁棒 | 4 档色阶下无未定义颜色 | 换短色阶渲染 | `check.mjs:152-163` |
| E-确定性 | 同 t 或同种子两次运行逐像素相同 | 双跑对比 | `check.mjs:164-169` |
| E-帧时 | 中位数 ≤4 ms（CPU）；GPU 主线以 three.js `renderer.info` 加时间戳查询为准 | performance.now / timestamp query | `check.mjs:172-174` |
| E-演出 | 顿帧 ≤0.3 s；手在一个 12 fps 步内移动 ≤30 px；手臂够不着 >3.5 px 报警；命中时间在演出区间内 | 解析 act 数据 | `check.mjs:26-70` |
| E-移植一致性 | 与参考实现逐像素 RGBA：最大通道误差 ≤1、变化字节 ≤20，例外逐案登记 | 同 t、同参数、同种子对照 | Godot `b1.json` 口径 |
| E-视觉审阅 | 30 FPS 录像覆盖深浅背景、镜像、完整生命周期、循环接缝、前后遮挡 | 录屏人工或模型审阅 | Godot 验收脚本 |
| E-打击感对照 | 关闭打击感层（snap=1、hitstop=0、shake=0、flash=0）后特效本体动作仍成立 | codex `snap.mjs --tune ...` 的做法 | codex `AUTHORING.md:177-185` |
| E-旋钮极值 | 专属旋钮和 density 在上下限都不报错、不变形 | 极值渲染 | codex `tools/gallery.mjs` |
| E-红线：全屏闪白 | 任意帧亮度 >0.9 的像素 ≤10% 屏幕；禁止整帧反色 | 逐帧亮度直方图 | 本项目红线；反例 impact-frame |
| E-红线：闪光频率 | 每秒闪光（全局亮度跳变超过阈值）≤3 次 | 滑动 1 s 窗口计数 | 本项目红线；风险例 hit-flash 连击 |

联系表取证：pixelfx 的「联系表 PNG（`records/<id>/contact.png`）加 `--all` 逐帧加 `act.mjs` 连续 12 fps 步」和 codex「8 帧 × 3 镜头」的做法，可以作为 eval 的标准截图格式：动作问题看连续帧，不看抽样帧。

---

## 4 矩阵覆盖

### 4.1 S × N（格内：本组仓或特效。PX = patch-gg/pixelfx 及其三个移植；CX = codex）

| S \ N | N1 命中 | N2 投射物 | N3 AOE | N4 状态 | N5 刀光 | N6 环境 | N7 大招 | N8 拾取/UI | N9 死亡 | N10 位移 | N11 格挡 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| S1 像素 | PX impacts 11；CX burst 15 | PX projectiles 13；CX projectile 18、beam 13 | PX frost-nova、ground-slam、heal-aoe、quake；CX area 34 | PX status 13；CX petrify-eye、binding-curse | PX melee 12；CX slash 4、weapon-smear | PX fire 循环、weather 12、water、critters；CX environment 4 | PX moves 12、nuke、time-stop；CX ultimate 28、mass 10 | PX ui 12、pickups 11、transitions 10 | PX spawn 10；CX crowd 反应 9 种 | PX blink、warp、dash-strike（残影）、haste；CX crimson-dragon-dash、spatial-smear | PX parry、shield-block；CX prism-parry、magic-barrier |
| S2 卡通 | PX cartoon-pow | CX 2D 模式（色带加描边）全类 | CX 2D 模式 | PX charmed、confused、sleep | CX 2D 模式 | — | — | PX confetti、combo-counter | PX poof | — | — |
| S3 动漫赛璐璐 | PX impact-frame（需局部化）；CX impactFrame（需局部化） | CX finger-bolt、spiral-palm-wave | CX caldera-domain | — | CX crescent-fang、eclipse-slash | — | CX ultimate 28 | — | — | CX crimson-dragon-dash | — |
| S4 写实 | — | — | — | — | — | — | — | — | — | — | — |
| S5 水墨仙侠 | — | — | CX ink-tide-binding | CX ink-tide-binding（缚丝） | CX petal-blade-storm | PX cherry-blossoms、fog | CX petal-blade-storm、aftermath 'ink' | — | — | — | — |
| S6 科幻霓虹 | PX zap-hit、emp | PX laser-bolt、plasma-shot；CX pulse-beam、plasma-bolt | PX emp-blast | PX glitch（状态感） | — | PX hologram、laser-grid、scanner | PX moves/rocket-launcher | PX transitions/crt-off、glitch-wipe | PX disintegrate | PX warp-in/out | PX force-field；CX prism-guard |
| S7 低多边形极简 | CX 3D 模式（实体加硬阴影） | CX 3D 模式 | CX 3D 模式 | — | — | CX 浮岛 diorama | — | — | — | — | — |
| S8 暗黑哥特 | PX dark-explosion | PX shadow 类 | PX hex-sigil、grasping-hands；CX shadow-marsh | PX cursed、curse；CX black-flame-curse | PX scythe-reap | PX shadow-flames、eclipse | CX abyss-flame-dragon | — | PX soul-rise、necro-skulls | — | — |

S4 写实本组无覆盖（像素线天然不涉及）。S5 只有零散素材，需要 G5 组之外的仓补。

### 4.2 G × N

| G \ N | N1 | N2 | N3 | N4 | N5 | N6 | N7 | N8 | N9 | N10 | N11 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| G1 动作/ARPG | PX impacts、act.hits 实测 | PX fireball-throw、ice-lance-throw | PX frost-nova、ground-pound | PX status | PX melee 12、sword-combo | PX torch | PX moves 12 | PX damage-number | PX shatter-death | PX dash-strike | PX parry、shield-block |
| G2 魂类/斜俯视 | CX 2.5D 全类 | CX 2.5D | CX spell-indicator-circle | CX golden-aura-armor | CX echo-blade | CX ground-fog | CX ultimate（2.5D） | — | CX crowd 反应 | CX spatial-sweep | CX aegis-weave |
| G3 MOBA/俯视多人 | CX burst | CX projectile、seeker-volley | CX spell-indicator-circle / sector、area 34 | CX petrify-eye、plague-fog | — | — | CX ultimate | — | — | CX crimson-dragon-dash | CX magic-barrier |
| G4 射击 | PX bullet-impact、ricochet | PX muzzle-pistol / shotgun / smg、bullet-tracer、rocket | PX grenade | — | — | — | PX rocket-launcher | — | — | PX jetpack | — |
| G5 回合/卡牌 | PX crit-number | — | PX heal-aoe | PX status 13（循环） | — | — | PX holy-smite | PX level-up、quest-complete、achievement | PX soul-rise | — | PX divine-shield |
| G6 休闲/超休闲 | PX cartoon-pow | — | — | — | — | PX critters | — | PX pickups 11、coin-collect、confetti、combo-counter | PX poof | — | — |
| G7 弹幕/STG | PX hit-spark | PX energy-disc、laser-bolt、plasma-shot；CX seeker-volley | PX explosions | — | — | — | CX starfall-storm | PX xp-orb、power-star | PX small-explosion | — | PX force-field |
| G8 塔防/RTS | CX crowd 波前 | CX thunder-bounce、chain-storm | CX scale 12（10 → 10000）、mass 10 | CX blood-contagion、plague-fog | — | — | CX mass 10、twist 12 | CX 击杀计数 tally | CX crowd 九种反应 | CX phantom-cavalry | — |
| G9 平台/横版 | PX heavy-landing、dust | PX arrow-shot | PX quake、earth-stomp | PX status | PX melee | PX weather 12、waterfall、torch | PX moves | PX pickups、coin-spin | PX spawn | PX blink、dash-strike | PX parry |

---

## 5 疑点与待核

1. **00GameDevs 协议冲突**：codex 说 64 个库特效改编自 00GameDevs（MIT），但本地 `_ref_/fx/00vchannel__00GameDevs-VFX-Library` 被标为「无协议文件」。在核实前，codex 那 64 个特效的名称、描述、颜色和时长（`data/meta.json` 前 64 条）按**只描述思路、不引用数据**处理；codex 原创五个包（大招、群攻、规模、反转、武库）和引擎代码照常按 MIT 引用。建议负责 00GameDevs 仓的那组核实其官网或仓库协议。
2. **pixelfx 帧时口径不一**：`AUTHORING.md:196` 写「每帧 2 ms 以内」，`check.mjs:174` 在中位数超过 4 ms 才提示。budget 技能取 2 ms 为目标、4 ms 为报警线。
3. **three.js r187 的 `pixelationPass` 与 MRT API**：本组没有查 `mrdoob__three.js` 仓。A1、A2 的具体 TSL 函数名（`pixelationPass`、`mrt`、`screenCoordinate`、`Discard`）需要负责 three.js 的组或写技能的代理用 context7 / 本地源码核对后再写进配方。
4. **Godot 池满时拒绝新特效**（`pool.gd`：满时 `capacity_reached` 加返回 null）。对命中反馈不友好；我们的 budget 建议改为淘汰最旧的低优先级特效，需要在 `game-vfx-budget` 里定义特效优先级（命中 > 投射物 > 状态 > 环境）。
5. **线性色彩空间下辉光变暗**：Unity 移植报告 Linear 工程里亮背景上辉光偏暗。three.js r187 默认线性工作流加 sRGB 输出，色阶贴图应标 `SRGBColorSpace` 还是在 resolve 后直接写输出，要实测确认。
6. **hit-flash 连击闪光频率**：单次命中 2–3 次白闪（`hit-flash.js:30`），按每秒 3 次红线，连击时需要「同一目标 0.33 s 内只闪一次」的限流规则。这条规则归 `game-hit-feel-*` 还是 `game-vfx-eval`，需要和姊妹技能对齐。
7. **天气、闪电类是否有大面积提亮**：`lightning/lightning-strike`、`weather/storm`、`weather/god-rays`、`explosions/nuke` 可能存在整屏提亮，本组未逐帧量化。建议 eval 落地后用 E-红线指标跑一遍。
8. **提议新增编码**：
   - **S1 子档** S1-a 横版复古 / S1-b 斜俯视像素 / S1-c 3D 低分辨率 / S1-d 像素 HD（§3.1），像素线内部差异足够大，值得细分。
   - **N12 屏幕转场 / 全屏覆盖**（pixelfx transitions 10、codex screen 3、twist 包）。目前 N1–N11 没有它的位置，而它恰恰是红线高风险区，单独编码便于 eval 专门检查。
9. **pixelfx SKILL.md 的外发推广段**（发布到 Patch，包含 `curl | sh` 与 `irm | iex`）：写技能的代理在借鉴这份 SKILL.md 的「先找现成 → 放进游戏 → 再做新的」三段工作流时，要删除第 5 节，避免把第三方推广和远程安装脚本带进我们的技能。
10. **pixelfx-zh 与主仓的版本差**：zh 同步的是「上游 2026-10 快照」，但 `src` 与主仓 HEAD `5294518` 逐文件相同；Godot 移植固定在 0.3.0 `a841596`，Unity 移植固定在 0.3.1 `044e12a`。三个移植的特效数值可能与主仓 HEAD 略有差异，本笔记的数值一律以主仓 HEAD 为准。
