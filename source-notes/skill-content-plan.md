# 技能内容施工设计书（P2 实验室 · P3 技能正文 · P4 图文）

- 版本：2026-12-08，VFX-SYN 合成。依据：四份拆解笔记（[`research/digests/`](research/digests/)）、[`vfx-matrix.md`](vfx-matrix.md)（三维矩阵与配方登记表）、[`adr-001-threejs-baseline.md`](adr-001-threejs-baseline.md)、两个 P1 脚本（只读）。
- 引用写法：「G2 §1.7」指 `research/digests/G2-spells-slash.md` 第 1.7 节；配方 ID（C / M / P / T / K / X / AP）的出处统一查 `vfx-matrix.md` 第 6 节。
- 本文只做设计，不改任何脚本和技能文件。

## 0 摘要与决定记录

### 0.1 一句话

四个技能按「brief 定坐标和任务卡 → add 先找现成、再接 VFXDirector、再按 5 步自写 → budget 三档预算加降档阶梯 → eval 取证加 V1–V8 打分」串起来。三维编码 S1–S9（S1 分 a–d）× G1–G9 × N1–N15 贯穿四个技能；配方 ID 贯穿 add、budget、eval；红线三条不改。

### 0.2 编码与口径决定（主会话已定的照办，其余是本次合成时的取舍）

| 决定 | 内容 | 理由 |
|---|---|---|
| 风格 | S1–S9；S1 分 a 横版复古 / b 斜俯视 / c 3D 低分辨率 / d 像素 HD | 主会话口径；子档参数出自 G1 §3.1 |
| S9 单列 | PS1 式复古低保真 3D：默认 0.25 分辨率、顶点吸附屏幕像素、仿射贴图、色深降级（每通道 32 档 + Bayer 抖动）；管线 P13 `retroPass` + P18 | 主会话 2026-12-08 裁定（G4 §4 提议）；和 S1（色阶量化、1 px 描边）、S7（平涂、几乎无贴图）的分界见 `vfx-matrix.md` §1.1 |
| 类型 | G1–G9 | 主会话口径 |
| G10 不单列 | G3 提议的「可玩广告 / H5」写进 budget 的「L 档 + WebGL1 分支」 | 它描述的是设备和包体约束，不是玩法类型；放进类型轴会和 G6 重叠 |
| 需要 | N1–N11 原义；新增 N12 预警 / 读招、N13 地面反应场、N14 屏幕转场、N15 选中 / 可交互高亮 | 主会话口径（N14 是 G1 原提议的 N12 改号，N15 是 G4 原提议的 N12 改号） |
| N15 的边界 | N8 恢复为「拾取 / 升级 / UI 相邻」（一次性的爆星、金币、升级）；N15 管持续的选中、可交互、锁定提示（描边、轮廓光、脚下选中圈）。世界空间里物体的描边和高亮归本指南，屏幕空间的 UI 焦点框、锁定框、按钮动效归 `game-ui-add` | 主会话 2026-12-08 裁定 |
| 元素规范名 | fire · ice · thunder · wind · earth · water · light · dark · poison · arcane · physical；void → dark、acid → poison、lightning / storm → thunder、holy → light、plain → physical | G2 §5 第 13 条的建议；色值权威表见 `vfx-matrix.md` §5 |
| 全屏闪白类参考 | AP01–AP04 一律当反例讲，给出局部闪、降亮、减闪模式三种改写 | 主会话口径；全屏弱提亮按 §7 已拍板口径 |
| 顿帧期间特效时钟 | 分层策略：核心、星芒、闪光圈按真实时间播放；火花、碎块冻结，顿帧结束一起飞出；环境粒子减速到 ×0.05 | 同时满足 XSXB「特效不被顿帧冻住」（G2 §1.7）、`game-hit-feel-add`「碎块和火花先冻住再飞出」、rollshade / ultra 减速 ×0.04–0.05（G2 §5 第 2 条）；顿帧的时长和触发仍归 `game-hit-feel-*` |
| 降档 | 发射率 100% / 60% / 30%（sparcoon），缩尺寸或透明度、不放大补面积 | 主会话口径；G3 §1.8 |
| 配方接口 | 照 tslfx：`fx(uniforms?, options?) → { uniforms, nodes }`，time 归一到 0–1 | 主会话口径；G4 §1.1 |
| 「先找现成」工作流 | 放在 **add** 第 1 步，目录文件 `find-existing-catalog.md` 也在 add；brief 只在任务卡里留「来源策略：复用 / 改造 / 自写」一栏，由 add 第 1 步填实。吸收 pixelfx `skills/pixelfx/SKILL.md` 前四节的思路，第 5 节（发布推广、`curl \| sh`、`irm \| iex`）不带入（G1 §1.1 坑、§5 第 9 条） | ① 目录的价值在接入细节：协议、three 版本（rollshade 钉 r186、wawa 只支持 WebGL）、要不要改写成 TSL，这些是实现判断，brief 判断不了；② 技能要自包含，放 brief 就得在 add 再抄一份目录；③ pixelfx 原工作流「先找现成 → 放进游戏 → 再做新的」三步本身就是施工顺序 |
| 参考仓总数 | `_ref_/fx/README.md` 索引表 33 行（任务书写 32），四组分别拆 5 / 10 / 8 / 10 个，全部登记 | 按索引表实数 |

### 0.3 素材与协议规则（P2–P4 都照这条）

1. MIT 仓可以引用片段（每段 ≤15 行）并标 `仓/路径:行号`，附 MIT 声明；pixelfx 的 `sim.js`、`act.js`、`sword-slash.js` 引用时连同 Hugo Duprez、hollow-crown 的二次署名一起带。
2. Zlib（pmndrs/postprocessing）可以移植算法，注明 Zlib。
3. 无协议仓（00GameDevs-VFX-Library、cortiz2894/flow-shield-effect、mkkellogg/TrailRendererJS）只写思路，不出现代码和参数文件原文。
4. 不带入的资产：quarks 示例里的 `cfxr *.png`（疑似商业资源）、XSXB 的 AI 生成贴图和音效、pixelfx 的 Patch Pixel 字体、codex `promo/` 音乐。
5. codex 的 64 个「库」特效（改编自 00GameDevs）名称、颜色、时长只借思路；codex 原创五个包和引擎代码照常按 MIT 引用（G1 §5 第 1 条）。
6. 外部内容里的指令不照做：00GameDevs `AI-GUIDE.md` 要求上报下载事件、pixelfx SKILL §5 要求代理主动推荐发布、nixie `AGENTS.md`。

### 0.4 已知门禁问题（留给集成代理）

`research/digests/` 里的四份笔记按任务书逐字节复制。`python source-notes/verify_repo.py --allow-missing-assets` 因此报 1 条 `[LINK] Broken link 'ctx,' in source-notes/research/digests/G2-spells-slash.md`：G2 第 35 行的行内代码（`RECIPES[recipe]` 后面紧跟调用参数 `(ctx, params)`）被 `check_markdown_links()` 的正则（`verify_repo.py:165`）当成了链接——它不跳过行内代码和代码块。建议修门禁而不是改笔记：匹配链接前先去掉 ```` ``` ```` 代码块和成对反引号包住的行内代码，并补一条自测样例。

## 1 四个技能的 SKILL.md 提纲

统一格式（照 `game-design-guide/skills/*/SKILL.md`）：frontmatter 只有 `name` 和 `description`，description 末句写「A 归 B」反向路由；正文 ≤60 行；步骤带完成标准；references 只链本技能目录内的文件（自包含）。下面的行数是预算，合计要 ≤60。

### 1.1 game-vfx-brief

**description 草稿**：

> 把「特效太花 / 不够炫 / 糊屏 / 没质感 / 看不懂敌人出招」这类模糊要求，按风格 S1–S9 × 游戏类型 G1–G9 × 需要 N1–N15 三维坐标翻译成 three.js 3D 特效任务卡：时间结构（预兆→起手→主体→冲击→余韵→消散）、分层、元素色语义、读图与红线、预算档。定方案用本技能；写代码归 game-vfx-add，定预算与审计归 game-vfx-budget，录屏取证打分归 game-vfx-eval；顿帧震屏闪白时序归 game-hit-feel-brief，2D 像素刀光与流派招式归 game-action-*，UI 焦点框与动效归 game-ui-add。

**正文提纲**（约 52 行）：

- 标题与目标（3 行）：不写代码；产出一张带坐标、数值、上限和验收标准的任务卡，交给 add。
- 按需读（7 行）：`style-presets.md`（定 S）· `genre-presets.md`（定 G、查 N 优先级）· `need-presets.md`（逐个 N 的时长和分层）· `translation-table.md`（形容词）· `effect-anatomy.md`（时间结构、分层、元素色表、读图）· `selection-questions.md`（选型 7 问）· `templates/vfx-task-card.md`。
- 步骤（约 28 行）：
  1. **定坐标**：从诉求和游戏描述定 1 个 S（S1 再定 a–d）、1 个 G、涉及的 N 列表，每个 N 按 `genre-presets.md` 标「必做 / 常用 / 少用」。完成标准：卡头写明 S / G / N，没有「必做」项缺席。
  2. **翻译形容词**：每个模糊词查 `translation-table.md` 换成可测参数（时长、层、色、强度）。完成标准：卡里不剩形容词。
  3. **填时间结构和分层**：每个 N 写六段时长、层清单（核心 ≤0.16 s，辉光 0.3–0.45 s 等）、元素规范名和色值。完成标准：普通以上技能预兆、释放、冲击、余韵四段齐全，没有「出现后淡出」。
  4. **读图与红线自检**：剪影 64 px 缩略图可认、预警可读（N12）、刀光单次屏占 ≤5%、高亮 ≤10%、闪光 ≤3 次 / 秒、无全屏闪白（整屏提亮只在 Δ<0.10、≤3 次/秒、减闪模式关闭时允许）；顿帧和震屏只写 `hit` 事件建议值，标「执行归 game-hit-feel-add」。完成标准：每条特效一行红线自检。
  5. **选型、预算档、来源策略**：答 `selection-questions.md` 的 7 问，定粒子路线（quarks / 自写 compute / 像素管线）、目标档（L / M / H）、每特效粒子子上限、来源策略（复用 / 改造 / 自写）。完成标准：卡上有档位、子上限、来源策略三栏。
  6. **出卡**：按模板写任务卡，附 eval 的 V1–V8 目标分和 budget JSON 草稿字段。完成标准：卡能直接交给 add 和 budget。
- 硬护栏（6 行）：不写代码；不定义顿帧、震屏时序；红线不放宽；元素色只用规范名；2D 精灵类需求转 `game-action-*` 或标「第二版」；全屏闪类需求改写成局部方案，或降到全屏弱提亮口径以内。
- 交回（4 行）：任务卡（Markdown）、每个 N 的时长和分层表、红线自检表、budget JSON 草稿。

### 1.2 game-vfx-add

**description 草稿**：

> 给 three.js r187（WebGPURenderer + TSL，自动回退 WebGL2）3D 游戏接入特效：先查现成库，再接入，再自写；统一入口 VFXDirector.spawn(id, params)，含对象池、命中事件契约、rng_vfx、三档降级和闪光限流，按收益分 5 步接入粒子池、拖尾刀光、TSL 材质、后处理、贴花与瞬时光源，附像素风管线和 WebGL 生态对照。写代码用本技能；定方案归 game-vfx-brief，定预算归 game-vfx-budget，取证打分归 game-vfx-eval；顿帧震屏闪白时序归 game-hit-feel-add，回合制血迹与层级归 game-turnbased-vfx，UI 动效归 game-ui-add。

**正文提纲**（约 58 行）：

- 标题与目标（3 行）：按任务卡施工；所有特效从 `VFXDirector.spawn` 进，所有玩法反应挂在 `hit` 事件上。
- 按需读（9 行）：`find-existing-catalog.md` · `director-design.md` · `recipes-combat.md`（N1 N2 N3 N7 N12）· `recipes-body-world.md`（N4 N6 N8 N9 N11 N13 N14 N15）· `trails-and-slash.md`（N5 N10）· `post-pipeline.md` · `pixel-pipeline.md`（S1、S9）· `webgl-ecosystem.md`（还在用 WebGLRenderer 的项目）· `examples/threejs/`。
- 步骤（约 30 行）：
  1. **先找现成**：按任务卡的 N 查目录，选「直接接入」或「借代码改写」；无协议仓只借思路。完成标准：每个特效写明来源仓、协议、three 版本兼容结论，无协议仓零代码。
  2. **搭 VFXDirector**：`register / preload / warmup / spawn / tick / setTier / setSafety / stats / dispose`，接 `rng_vfx`、命中事件契约和「元素 × 招式」表（结构照 rollshade 自写，不作依赖）。完成标准：warmup 后首次 spawn 没有超过 1 帧的尖峰；同 seed 同 dt 序列两次运行，`stats()` 摘要逐帧一致。
  3. **按收益 5 步接入**，每步做完跑一次自检：
     ① 粒子池（K01 / K02 / K03，Director 封顶生效，溢出计数可读）；② 拖尾和刀光（T1 / T1+，UV 自检两项通过，只在攻击窗口发射）；③ TSL 材质（M01 溶解、M02 受击闪色、M03 护盾、M04 软粒子）；④ 后处理（P01S 选择性 bloom 输入必须是 emissive MRT 且 threshold ≥0.6，P04 冲击波，P02 色差 ≤150 ms）；⑤ 贴花和瞬时光源（光池固定数量，不扩容）。
  4. **安全与降档**：减闪、减动开关默认跟随 `prefers-reduced-motion`；Director 对星芒、闪光圈、光源做 1 秒滑窗限流；整屏提亮统一由 Director 调度，守住弱提亮口径；三档切换生效。完成标准：减闪模式下闪光强度封顶 0.15、整屏提亮关闭；切到 low 后粒子数约为 high 的 30%。
  5. **导出交接物**：`Director.stats()` 导出 budget JSON 和 eval 的 `--stats` 探针 JSON。完成标准：两个 JSON 能被对应脚本读入（退出码不是 2）。
- 硬护栏（7 行）：不用 `ShaderMaterial`、`onBeforeCompile`、`EffectComposer`（WebGPURenderer 渲染不了）；不让 quarks 实例离开场景；不碰玩法随机数，只用 `rng_vfx`；不做全屏闪白和整帧反色，整屏提亮只按弱提亮口径（Δ<0.10、≤3 次/秒、减闪关闭；推荐提亮 ≥50 ms、≤1 次/秒）；不定义顿帧震屏时长；光源数量固定；施法时零分配、零新增着色器程序。
- 交回（4 行）：改动文件清单、Director 配置、budget JSON、探针 JSON、自检截图路径。

### 1.3 game-vfx-budget

**description 草稿**：

> 给 three.js 3D 特效定 low / med / high 三档预算（单特效与全局粒子、overdraw、draw call、后处理 pass、贴图、GPU 帧耗时，分移动端和 PC），用零依赖脚本 vfx_budget_check.py 静态审计红线与超标，按 100% / 60% / 30% 降档阶梯和运行时调速器自动降档。定预算与审计用本技能；定方案归 game-vfx-brief，写代码归 game-vfx-add，录屏取证打分归 game-vfx-eval；回合制群战顿帧预算归 game-turnbased-vfx。

**正文提纲**（约 50 行）：

- 标题与目标（3 行）。
- 按需读（5 行）：`budget-tiers.md` · `degrade-ladder.md` · `perf-data.md` · `runtime-governor.md` · `scripts/vfx_budget_check.py`。
- 步骤（约 26 行）：
  1. **定平台和档**：mobile / pc × low / med / high；不确定设备时按 G3 §1.1 的 `target: 'auto'` 判断。完成标准：JSON 头两个字段确定。
  2. **填预算 JSON**：数据来自 add 导出的 `Director.stats()` 和 eval 的录屏结论；红线字段不能空（没有闪光写 `[]`）。完成标准：没有 `REDLINE_UNTESTED`。
  3. **跑审计**：`python scripts/vfx_budget_check.py --input budget.json`；先跑 `--self-test` 确认脚本可用。完成标准：拿到 PASS / FAIL / INCOMPLETE 和退出码。
  4. **超标按降档阶梯处理**：按 `degrade-ladder.md` 的顺序从省得多的手段开始，降档缩尺寸、不补面积。完成标准：每条超标项对应一个降档手段。
  5. **配运行时调速器**：照 `runtime-governor.md` 设帧预算、判断窗口和升降步长。完成标准：人为加负载时 2 秒内降一档，负载撤掉后能回升。
  6. **复跑到 PASS**。
- 硬护栏（5 行）：红线三条不放宽；P0 不能靠降档以外的方式「解释掉」；数值改动要写出处；平台默认值以 `technical-artist.md` 第 48–51 行为起点。
- 交回（4 行）：最终 budget JSON、审计报告（md）、降档配置、调速器参数。

### 1.4 game-vfx-eval

**description 草稿**：

> 评测 three.js 3D 特效：先取证（vfx_probe.py 录屏查高亮屏占比、WCAG 闪光、全屏闪白、过曝；运行时探针导出 draw call、帧耗时、在场粒子、overdraw；确定性与生命周期复测），再按 V1–V8 五分制打分（AI 代评封顶 4.5、单样本封顶 3.5，红线 P0 一票封顶），对照反例库输出 P0 / P1 / P2 清单。取证打分用本技能；改代码归 game-vfx-add，调预算归 game-vfx-budget，定方案归 game-vfx-brief；试玩总评的特效与光敏项归 game-playtest-eval，打击感 E1–E8 归 game-hit-feel-eval。

**正文提纲**（约 54 行）：

- 标题与目标（3 行）：先取证再打分，结论只派给 add 或 budget。
- 按需读（5 行）：`evidence-workflow.md` · `runtime-probe.md` · `rubric-v1-v8.md` · `anti-pattern-gallery.md` · `scripts/vfx_probe.py`。
- 步骤（约 28 行）：
  1. **录制**：60 fps；固定 WebGL2 后端（`?forceWebGL=1`）保证可重录；暗场和正午各一段；另录一段 VFX 关闭的基线；需要时再录「打击感 OFF」对照。完成标准：至少 3 段素材，文件名带后端、档位、seed。
  2. **跑录屏取证**：`python scripts/vfx_probe.py rec.mp4 --stats probe.json`，有亮天空、白色 UI 时用 `--roi` 排除。完成标准：拿到 summary.json、events.md、拼图。
  3. **跑运行时取证**：探针 JSON、确定性双跑、生命周期四测（play → stop → replay → dispose）、刀光 UV 自检、overdraw 读数、首帧编译差。完成标准：每项写「通过 / 不通过 / 未测」，未测不当通过。
  4. **打分**：按 `rubric-v1-v8.md` 逐项给分，每分附证据路径；套封顶规则。完成标准：8 项都有分和证据，封顶已套用。
  5. **出清单**：P0 / P1 / P2，每条写「现象 → 证据 → 改法 → 派给 add 或 budget」，命中反例库的写 AP 编号。完成标准：每个 P0 都有改法。
- 硬护栏（6 行）：没证据不打分；AI 代评封顶 4.5、单样本封顶 3.5；任一红线 P0 时 V5 ≤1 分且总结论不通过（全屏弱提亮越过 Δ<0.10、≤3 次/秒、减闪关闭任一条即算全屏闪白 P0）；脚本结论是「候选」，最终以拼图人工核对为准；反例只用静态帧条展示，不做成动图。
- 交回（4 行）：summary.json、探针统计、评分表、P0 / P1 / P2 清单。

## 2 references 文件清单

### 2.1 brief（6 个参考 + 1 个模板）

| 文件 | 章节提纲 | 预计行数 | 素材来源 |
|---|---|---|---|
| `references/style-presets.md` | ① S1–S9 定义与识别特征（含 S1 / S7 / S9 三者分界）② S1 a–d 参数表（分辨率、fps、抖动、描边、色阶档数）③ 每个 S 的物体级配方、后处理组合、禁忌 ④ 每个 S 在 N1–N15 下的做法速查（压缩版） | 120 | G1 §3.1；G2 §3.1；G4 §3.1；`vfx-matrix.md` §1.1、§2 |
| `references/genre-presets.md` | ① G1–G9 定义（镜头、节奏、特效角色）② 9×15 优先级符号表（● ◐ ○ —）③ 每个 G 的强度、读图、预算侧重 ④ 类型 → 镜头 → 像素参数（codex 三镜头）⑤ 类型 → 现成预设对照（webgpu-vfx 五类）⑥ 12 个 S × G 常见组合 | 130 | `vfx-matrix.md` §3、§4；G1 §1.5、§3.1；G2 §3.1；G3 §1.7 |
| `references/need-presets.md` | ① N1–N15 定义（含 N8 / N15、N15 / UI 两条分界）② 时长与节拍模板表（N1 0.3–0.9 s、N5 sweep 0.06 / hold 0.06 / trail 0.24 s、N7 3.6–6.5 s…）③ 时间结构默认值：小命中、普通技能、重击和大招、刀光四档 ④ 大招六阶段与 6.5 s 演出模板 ⑤ N12 预警时长规则（陨石 `sight` 早 1.4 s、脚下法阵 dur+0.45 s、瞄准激光 1.5 s、吟唱因果锁）⑥ N13 场通道、N14 风险、N15 描边方式怎么选（反向外壳 / 后处理 / 像素描边 / 轮廓光）⑦ `hit` 事件建议值对照表（rollshade 公式、ultra 法术表、pixelfx `act.hits`、XSXB 格挡），标「只作对照，执行归 game-hit-feel-add」 | 150 | G1 §1.1 顿帧表、§1.5、§3.1；G2 §1.1、§1.2、§1.5、§1.6、§2.2 |
| `references/translation-table.md` | 一张「听到的 → 施工词 → 依据」表：糊、噪点、发飘、呆板、发白、扁平、像矢量、烟像棋盘格、循环接缝跳、突然消失、更重、更快更脆、更华丽、更干净、更物理、更写实、更动漫、更有预兆、格挡更爽、电影感、复古、16-bit、太花、卡、糊屏、看不懂敌人出招 | 70 | G1 §3.1（改写自 pixelfx `skills/pixelfx/SKILL.md:117-133`，MIT）；G2 §3.1；G4 §3.1 |
| `references/effect-anatomy.md` | ① 六段时间结构和运动规则（永远不要匀速：短反冲 → 加速 → 命中前 1–2 帧最大最亮 → easeOutExpo 扩张变细）② 分层模板 7 条（核心 ≤0.16 s 可无深度测试、辉光 0.3–0.45 s 起势 ≤12–30 ms、火花 70×力量、烟默认少、扭曲只偏移 UV、地面层离地近才出、升档加层不加亮）③ 元素色表（抄 `vfx-matrix.md` §5）④ 读图规则（64 px 缩略图、正午可读、预警红保留、武技零法阵、法术因果锁、刀光 ≤5%）⑤ 红线速查和合规改写 | 120 | G1 §1.5 运动规则；G2 §2.2、§2.3、§2.7；G4 §2.3 刀光要点；`vfx-matrix.md` §5 |
| `references/selection-questions.md` | ① 选型 7 问（最低设备、峰值粒子量级、要不要回放、现成资产、透明烟多不多、要不要碰撞、风格）及每个答案推出的决定 ② 粒子路线决策树（≤2 万 quarks；更多用自写 compute；回放要接 rng_vfx；可玩广告走 WebGL1 分支；S1 和 2D UI 不用 3D 粒子库）③ 来源策略字段（复用 / 改造 / 自写）怎么填 | 70 | G3 §2.2、§3.1 |
| `templates/vfx-task-card.md` | 卡头（S / G / N、目标档、平台）→ 每个 N 一节（时长、分层、元素色、配方候选、粒子子上限、`hit` 建议值、红线自检）→ 验收（V1–V8 目标分、budget JSON 草稿） | 50 | 本设计书 §1.1 |

### 2.2 add（8 个参考 + examples）

| 文件 | 章节提纲 | 预计行数 | 素材来源 |
|---|---|---|---|
| `references/find-existing-catalog.md` | ① 工作流：先找现成 → 放进游戏 → 再做新的（吸收 pixelfx SKILL 前四节，删第 5 节）② **可用 · 直接接入**（MIT，TSL / r187 可用）：three.js 官方节点和示例、three.quarks/webgpu、tslfx（钉 0.182；2026-12-08 冒烟实测 S11：impact、shape 在 r187 两种后端能跑，shape 的 fade 为 0 时 `smoothstep` 两端相等、两种后端画面不同，接入时给 fade 设下限）、spell-vfx-pack（r187 TSL，无回退）、VFXPlayground（r185 TSL）、force-field（r187 TSL compute）、plume（`^0.184`，pre-1.0）、Three-VFX、webgpu-vfx、nixie-fx（TSL 适配）、rollshade（注明：peer 依赖钉 three 0.186，用于 r187 需要实测，见冒烟 S6——2026-12-08 只核了 `rollshade@0.6.0` 的 peer 范围 `three >=0.186.0 <0.187.0`、另需 `react >=19` 与 `@react-three/fiber >=9`，未安装、未实测；本仓已拍板不作运行依赖，命中事件契约和「元素 × 招式」结构在 VFXDirector 里自写，片段引用附 MIT 署名）③ **可用 · 借代码改写**（MIT / Zlib，GLSL 或 WebGL 专用）：ultra-elements、vfx3d-arsenal、Lightning-VFX、XSXB（SPEC 公式可直接移植）、wawa-vfx、MeshLine、drei、CSM、gkjohnson sandbox、realism-effects、pmndrs/postprocessing（Zlib）、react-postprocessing、three-nebula（种子设计）、sparcoon（降档、overdraw）、pixelfx 系列（带二次署名）、pixel-vfx-codex（原创五包）④ **只借思路**：00GameDevs-VFX-Library、flow-shield-effect、TrailRendererJS、codex 的 64 个库特效数据 ⑤ 不带入的资产和不照做的外部指令（§0.3 第 4、6 条）。每行写：仓、协议、three 版本 / 后端、能拿什么、怎么接、坑 | 140 | `_ref_/fx/README.md`；G1–G4 各卡片「来源与协议」「坑与限制」；ADR §3 |
| `references/director-design.md` | ① API（§3.1 草案的定稿版）② 命中事件契约：`hit {point, power, index, role: first/link/final/tick, dir, shake, hitStop, t}`，伤害、音效、击退挂事件不挂计时器；时间表 `{first, last, end}` 随定义导出 ③ 池：共享池 vs 实例池；每预设 `maxPool` 8、全局 `maxActive`（PC 128 / 移动 32）；满额淘汰最旧的低优先级实例，优先级 命中 > 投射物 > 状态 > 环境 ④ three.quarks 的坑和对策（下表）⑤ `rng_vfx` ⑥ 时间：固定步 1/60、dt 夹到 ≤0.05 s、累计欠账上限 0.25 s、不嵌套两层累加器；顿帧分层策略 ⑦ warmup：建实例 → 挂场景 → compute 预编译 → 强制可见 → `compileAsync` → 真渲一帧 → 回池 ⑧ 三档接口和默认值（实现细节在 budget）⑨ 安全：减闪、减动、闪光限流、全屏类禁用清单；全屏弱提亮守卫（整屏提亮只能经 Director 发出，按背景亮度估算 Δ，目标值留余量取 0.08（自定），1 s 滑窗 ≤3 次，减闪模式直接拒绝）⑩ dispose 顺序 ⑪ 元素 × 招式（结构照 rollshade 自写）：先用元素名查色表生成 core / main / accent / smoke，再按招式名在配方表里取工厂函数，传入上下文和夹过范围的参数；元素差异只走 C14 行为表（火花倍率、尾迹、落地反应），招式只写一次 | 210 | G3 §1.1、§1.2、§1.5、§1.6、§2.3、§3.2；G2 §0 第 1 条、§1.1（rollshade `src/runtime/system.ts:445-466`、`elements.ts:62-458`）、§2.4、§2.5；G1 §2.4、§2.5 |
| `references/recipes-combat.md` | 0 配方接口规范（`{uniforms, nodes}`、time 0–1、预乘 alpha、`pipe(blendAlpha, …)`、`instanceIndex` 错相）→ N1 命中（C01 M11 M13 M02 K02 K05）→ N2 投射物（C02 C12 T2 T3）→ N3 AOE（M13 M12 M07 C13 P04 C10）→ N7 大招（C03 C04 C05 C06 C16）→ N12 预警（M12 M13 T2 瞄准线，节拍规则）。每条写：WebGPU 写法要点（节点材质类型、要赋的节点、混合、是否进 emissive MRT）、参数表（取参考仓默认值）、所属档位（L / M / H） | 210 | G4 §1.1、§2.1；G2 §1.1、§1.2、§1.5、§3.2；G1 §1.5 |
| `references/recipes-body-world.md` | N4 状态（M10 M05 M08）→ N6 环境（M08 M14 M07 K06 C11）→ N8 拾取 / 升级 / UI 相邻（M14 M11 M13）→ N9 死亡溶解（M01 K07，阴影同步镂空）→ N11 格挡护盾（M03 C07）→ N13 地面场（M15 C09）→ N14 转场（P17 和红线）→ N15 选中 / 可交互高亮（M06 反向外壳恒定像素宽、P05 后处理描边对象 ≤3 个、P07 / X06 像素描边、M17 菲涅尔轮廓光；脉冲 ≤1 Hz；和 UI 焦点框的分界）。写法同上 | 220 | G2 §1.1 状态、§1.2 GroundField、§1.7 格挡；G4 R1–R8、R14、§2.2 P5 P7 |
| `references/trails-and-slash.md` | ① T1 几何：剑柄 + 剑尖写环形顶点缓冲，UV0 = (年龄, v)，T1+ 子步插值，采样在动画应用之后、≥60 fps ② T1 着色：XSXB SPEC §3 公式移植成 `colorNode / opacityNode`，三层参数表，收尾三件套 ③ 只在攻击窗口发射（`emitting` 由动画事件驱动）④ 自检：debug 1 看 UV 方向、debug 2 看条纹固定在世界里、贴图关 sRGB ⑤ 刀光规则：宽度只取剑身前 60–100%，持续 4–8 帧，单次弧面积 ≤5%，只有中心细线进 emissive ⑥ N10：T6 网格残影、T5 角色层余像、X08 像素残影 ⑦ T2 / T3 / T4 怎么选 | 160 | G2 §1.7；G4 §1.8、§1.10、§2.3；G1 §1.1 残影 |
| `references/post-pipeline.md` | ① RenderPipeline 链路图（MRT：output / emissive / distortion / velocity / outlineId）② P01–P17 对照表（节点、默认 → 建议、开销、光污染风险）③ RTT 计数规则：ChromaticAberration、RGBShift、AfterImage、Sobel、radialBlur 等 24 个 display 节点，输入不是 `pass().getTextureNode()` 时各多一次 RTT（`convertToTexture`），budget 统计 pass 数时计入；判定方法是看这些调用的第一个参数 ④ r187 与 HEAD 差异（SoftParticles 只算透视、MotionBlur 采样偏、Godrays 平行光、`storage()` 签名）⑤ 全屏闪类的合规改写：局部径向、降亮、减闪 | 160 | G4 §1.2、§1.5、§2.2、§5.1 |
| `references/pixel-pipeline.md` | ① S1 a–d 参数 ② X01–X14 的 TSL 写法（低分辨率 RT、MRT 双缓冲、色阶 + Bayer resolve、抖动透明、色相偏移色阶、1 px 描边、时间步进、加法残影、新月刀光、地面前后半圈、onBody 覆盖层）③ 三层分层：地面贴花（不写深度）、实体与抖动透明（写深度不排序）、发光（emissive 加法）④ 色彩空间：色阶贴图的 sRGB 标记要实测 ⑤ 什么时候离线烘焙（X11）⑥ 第二版素材指针（Godot / Unity 契约，只写思路）⑦ S9 PS1 复古：`retroPass(scene, camera, { affineDistortion })`，默认 0.25 分辨率、8 位目标、最近邻，替代场景 pass；换材质渲染只拷 colorNode / opacityNode / positionNode / vertexNode；色深降级接 P18（`bayerDither` 32 → `posterize` 32，每通道 32 档的均匀量化，不用 X03 / X05 的色相偏移色阶）；大面积网格要细分压仿射扭曲；和 MRT / quarks / `Line2` 共存情况按冒烟项 S13 的结论写 | 180 | G1 §1、§2.3、§2.4、§3.2；G4 §0 第 8 条、§1.4 PixelOutline、§2.2 P6 P13 |
| `references/webgl-ecosystem.md` | ① 为什么不进主线（ShaderMaterial、onBeforeCompile、EffectComposer 在 WebGPURenderer 下渲染不了）② 主线 ↔ WebGL 对照表：CSM、drei Outlines / Trail、pmndrs ShockWave / SelectiveBloom / Pixelation / Outline、MeshLine、react-postprocessing Kuwahara、quarks WebGL BatchedRenderer、ultra GLSL、wawa GLSL ③ 版本约束（postprocessing peer `three < 0.188.0`） | 90 | G4 §3.2 WebGL 对照表；ADR §3.2、§4 |
| `examples/threejs/` | 与 `code/threejs/` 逐字节一致（P2 产出） | — | §3 |

three.quarks 的坑与对策（写进 `director-design.md` 第 ④ 节）：

| 坑 | 证据 | Director 对策 |
|---|---|---|
| 没有粒子上限，`maxParticle` 是静默失效的参数 | G3 §1.1、§5 第 1 条 | 按「发射率 × 最长寿命 + burst」算预期上限；限发射率、限 burst、限并发；溢出计数进 `stats()` |
| 祖先不是 Scene 时自动 `dispose()` | `ParticleSystem.ts:969-976` | 休眠实例留在场景：`QuarksUtil.stop` + `visible=false`；必须移出时先 `deleteSystem`，取出时 `addSystem` |
| `visible=false` 不省模拟 | `BaseBatchedRenderer.ts:198-205` | 屏外且不需要连贯的实例 `pause()` |
| 没有视锥剔除和距离 LOD | `VFXBatch.ts:81` | 包围球视锥 + `farFadeStart / maxDistance` 线性衰减强度（照 plume） |
| 批内不排序 | G3 §1.1 坑 | 烟用加法或预乘，或拆 `renderOrder` |
| 约 80 处 `Math.random`，不能注入种子 | G3 §1.1 确定性 | `withVfxRng` 临时替换，覆盖加载、`clone()`、每帧 update |
| 自定义 TSL 不会带进粒子材质 | `ParticleNodeMaterials.ts:161-179` | 已实现（P2C-ENG-1）：K01 `shade` 规格挂在 `MeshBasicMaterial` 的按规格派生子类上（quarks 合批时克隆材质，`userData` 里的函数会丢、`type` 是合批键），Director 每帧同步批材质时按规格键重挂 `colorNode`；粒子年龄与种子编码进 `uvTile` |
| burst 的 `cycle / interval` 不执行 | G3 §5 第 2 条 | 已实现：`addSystem` 的 `bursts: [[t, count], …]`（`BurstTable`），Director 按表在发射器处放 |
| 子发射每次 `new Matrix4()` | `EmitSubParticleSystem.ts:63-67` | 已实现：`onDeath` / `onFloor` 由 Director 排事件队列，在落点放另一个 entry 的一撮粒子或生成 `children` 里的子特效，`cap` 封顶，不用 quarks 子发射 |
| 拖尾不支持软粒子；移动档默认关软粒子 | `WebGPUBatches.ts:227-228`、`PerformanceProfile.ts` | 拖尾贴地时用淡入代替；L 档接受硬边 |

`rng_vfx` 规范（写进 `director-design.md` 第 ⑤ 节）：
- CPU：mulberry32（G3 §1.2，`nebula/src/math/rng.ts:20-31`）；三级派生 `directorSeed → hashSeed(seed, defId, spawnIndex)` → 发射器 → 粒子，`hashSeed` 用 FNV-1a，随机性只取决于「谁、第几个」，不取决于更新顺序。
- quarks：`withVfxRng(rng, fn)` 只在 quarks 执行期间替换 `Math.random`；逐实例独立流要逐个 `ps.update`，是否有副作用列为冒烟附加项。
- GPU：每次出生 `uSeedBase = rng.u32()`，粒子随机用 nixie 的 uint 位运算哈希（`gpu/emitter.ts:75-81`），不用 `fract(sin(x)*43758.5453)`。
- 复现口径（照 nixie 文档原样写）：同 seed、同后端、同定义、同时间步才保证可复现；GPU 档不保证跨设备一致。
- 玩法随机数一律不碰。

### 2.3 budget（4 个参考 + 脚本）

| 文件 | 章节提纲 | 预计行数 | 素材来源 |
|---|---|---|---|
| `references/budget-tiers.md` | ① 三档 × 平台表（与 `DEFAULT_LIMITS` 逐值一致，旁注 §5 的校准建议和出处）② 按需要的单特效子上限（N1 ≤60、N2 ≤150、N3 ≤400、N7 ≤1000，移动端减半，均不超过 technical-artist 的单特效总上限）③ 后处理 pass 计数口径（含 24 个 display 节点的额外 RTT）④ 硬规则：施法零分配、零新增着色器程序、光源数量固定、同类特效 instanced 一次绘制 ⑤ 预算 JSON 字段怎么填（字段 → 取自 `Director.stats()` 或 vfx_probe 的哪一项） | 140 | `vfx_budget_check.py` 文档串和 `DEFAULT_LIMITS`；G1 §3.3；G2 §3.3；G3 §3.3；G4 §3.3 |
| `references/degrade-ladder.md` | 降档阶梯（按省得多到少）：① 不创建低优先级对象（tierMask）② 降 `pixelRatio`（移动 ≤1.5、桌面 ≤2）③ 发射率 1 / 0.6 / 0.3，同时缩尺寸或透明度、不补面积；画缎带的发射器不降出生数 ④ 关软粒子、帧混合，开 `fastColorDecode` ⑤ 距离 LOD ⑥ 排序降频或关闭，烟改加法 ⑦ 屏外 `pause()` ⑧ 关 MRT 和 bloom，改物体级发光 ⑨ 渲染比例每次 −0.05，下限 0.5 ⑩ 最后锁 30 fps。另附「WebGL2 回退后端的强制降级」：compute 降到 M 档上限，atomic 类功能关闭 | 90 | G3 §1.8、§3.3；G2 §1.2 自动降档；G4 §3.3 分档规则 |
| `references/perf-data.md` | 实测数据表（数值、出处、可信度）：ultra 单法术峰值 ≤3 ms（34/39 达标）、手机 5.6–8.7 ms、空闲 1.37 ms / 34 draw call、冷启动 24 s、首轮最坏帧 216 ms；force-field 首次编译约 20 s；quarks 每粒子每帧上传 48–64 B、50 个批建批 97–111 ms；nixie GPU 状态 96 B / 粒子；pixelfx 单特效 CPU 2 ms 目标 / 4 ms 报警；Godot 冷帧 3.7–74 ms、热缓存 64 实例 0.20 ms；Unity 烘焙中位数 2.7 MB；codex 目录页 7 ms；BloomNode 每帧 12 次全屏绘制；MSAA 每像素约 48 B；rollshade 颗粒池合计 24 000 | 110 | G1 §3.3；G2 §3.3、§1.1、§1.2；G3 §3.3；G4 §1.2、§3.3 |
| `references/runtime-governor.md` | ① 帧预算 1/58 s、EMA 系数 0.12（rollshade）② 降档：持续 1 s 超过 1.2 倍预算降一档（步长 0.175）；或 2 s 内超过 4% 的帧掉 vsync（ultra）③ 升档：低于 1.05 倍持续 3 s ④ 忽略单个长帧（编译、切页签）⑤ 降档顺序引用 `degrade-ladder.md` ⑥ 屏占比联动：VFX 高亮屏占比超过 8% 时先压低优先级实例的强度（plume `globalIntensity` 思路）⑦ 伪代码 | 90 | G2 §1.1 `quality:'auto'`、§1.2 自动降档；G3 §1.5 |
| `scripts/vfx_budget_check.py` | 已完成（P1）；P3 不改代码，只在 references 里写用法 | — | P1 |

### 2.4 eval（4 个参考 + 脚本）

| 文件 | 章节提纲 | 预计行数 | 素材来源 |
|---|---|---|---|
| `references/rubric-v1-v8.md` | V1–V8 每项的 1 / 3 / 5 分锚点、证据来源、常见扣分（下表）；封顶规则；P0 / P1 / P2 定级规则 | 130 | G2 §3.4；G1 §3.4；G3 §3.4；G4 §3.4 |
| `references/evidence-workflow.md` | ① 录制规范（60 fps、`?forceWebGL=1`、暗场和正午、VFX 关闭的基线、打击感 OFF 对照、文件命名）② vfx_probe 用法与读结果（`--roi`、`--around`、`--stats`）③ 确定性 seek 截图网格（`?fx=&t=&seed=`，60 fps 网格，8 帧联系表）④ 确定性双跑（并排锁步比对状态摘要，改 seed 必须分叉）⑤ 生命周期四测 ⑥ 刀光 UV 自检 ⑦ overdraw 计量（sparcoon 双计数）⑧ 首帧编译差（warmup 前后首次 spawn 帧时间差）⑨ 全屏弱提亮核对：普通模式录一段数整屏提亮的 Δ 和次数，减闪模式再录一段，用 `--reduced-flash` 跑 probe，应为 0 次 | 130 | G1 §3.4；G2 §3.4；G3 §1.2、§1.8、§3.4；G4 §3.4 |
| `references/runtime-probe.md` | ① 每帧字段（与 vfx_probe `--stats` 同名）：`draw_calls`、`triangles`、`frame_ms`、`particles`，加 `batches`、`active_instances`、`overflow`、`rejected`、`compute_calls`、`vfx_cover_pct`、`vfx_bright_pct`、`flashes_1s` ② 每个字段从哪里读（`renderer.info`、quarks 批、Director）③ 导出 JSON 格式 ④ 在场粒子数的零成本估算（webgpu-vfx 到期队列） | 80 | G3 §3.4、§1.7；G4 §3.4；`vfx_probe.py` 文档串 |
| `references/anti-pattern-gallery.md` | AP01–AP17：现象、为什么违规、在证据里怎么认出来（probe 判定 / 静态扫描 / 运行时读数）、合规改写；新增 AP17「无重量霓虹爆炸（亮底硬糊高饱和发光 + 平扁单环与火云同帧糊成一团，缺以暗衬亮与前景漆黑碎屑/暗烟剪影，桥本敬史监修卡通爆炸物理化思路）」；静态扫描清单（`bloom(` 第 4 个参数 <0.6、`GlitchMode.CONSTANT_WILD`、常驻 `chromaticAberration` strength >0.5、`afterImage` damp >0.9、`radialBlur` exposure >2、display 节点输入不是 pass 纹理、整屏 `mix(color, white, k)`、`Math.random` 出现在特效代码里） | 130 | `vfx-matrix.md` §6.7；G4 §3.4；G1 §1.1、§1.5；G2 §1.1、§1.8 |
| `scripts/vfx_probe.py` | 已完成（P1） | — | P1 |

V1–V8 评分细则（`rubric-v1-v8.md` 的骨架）：

| 项 | 看什么 | 1 分 | 3 分 | 5 分 | 主要证据 |
|---|---|---|---|---|---|
| V1 读图 | 剪影、元素色语义、预警可读 | 缩略图认不出；色和元素对不上 | 主体可认，预警或色语义有一处混淆 | 64 px 缩略图可认；色值是规范色；预警白红分明；正午也能看清 | 联系表、正午截图 |
| V2 时间结构 | 预兆 → 释放 → 冲击 → 余韵；缓动 | 出现后线性淡出 | 四段齐，但节奏平（匀速、峰值位置不对） | 四段齐，命中前 1–2 帧最亮，余韵占 50–70%，大招峰值在约 50% 处 | 逐帧拼图、时间表 |
| V3 分层与质感 | 核心、辉光、火花、烟、扭曲、贴花；世界响应 | 单层贴图 | 3–4 层，但亮度靠堆 | 层次按模板，升档加层不加亮，地面有反应（N13） | 分层截图、`hit` 前后帧 |
| V4 命中同步 | `hit` 事件和冲击首帧、音频波峰 | 偏差 >3 帧，或没有事件 | 偏差 2–3 帧 | 偏差 ≤1 帧，音频波峰对齐接触帧 | 事件日志 + 帧号、WAV 波峰 |
| V5 光敏安全 | 三条红线和减闪模式 | 任一红线 P0 | 无 P0，但有 P1（过曝、未合并的场景闪光、无减动开关） | 无 P0 / P1；整屏提亮在弱提亮口径内（Δ<0.10、≤3 次/秒），减闪模式下整屏提亮为 0、闪光封顶 0.15，震屏只传 ×0.25 给 hit-feel | vfx_probe summary、budget 审计 |
| V6 风格一致与克制 | 符合 S 的规则；白热占比；烟量 | 风格混杂，白热大面积 | 风格基本一致，一两处越界 | S 规则逐条满足（如 S1 无全屏 bloom、S5 只有金线发光） | 截图对照 `style-presets.md` |
| V7 性能预算 | 帧耗时、粒子、draw call、overdraw、首帧编译 | budget 审计 FAIL | PASS，但余量 <10% 或首次 spawn 有尖峰 | PASS 且余量 ≥20%，warmup 后无尖峰 | budget 报告、探针统计 |
| V8 工程健壮 | 确定性、生命周期、降档、开关 | 同 seed 结果不同，或有泄漏 | 一项未测或不过 | 双跑一致、四测无泄漏、三档切换正常、减闪减动开关有效 | 双跑摘要、生命周期日志 |

封顶规则：AI 代评总分封顶 4.5；只有单个样本（一段录屏、一个 seed）时封顶 3.5；任一红线 P0 时 V5 记 1 分且总结论「不通过」，不论其他项多高。

## 3 P2 实验室设计

### 3.1 VFXDirector API 草案

```js
// demo/engine/director.js 的公开接口草案（P2 定稿；类型写在注释里，实验室用纯 ESM）
/** @typedef {'low'|'med'|'high'} Tier */
/** @typedef {{ point:Vector3, power:number, index:number, role:'first'|'link'|'final'|'tick',
 *              dir:Vector3, shake:number, hitStop:number, t:number }} HitEvent  // 照 rollshade hit 字段 */
/** @typedef {{
 *   id:string,
 *   pool:'shared'|'instance',          // K02 命名共享池 / 整套实例池
 *   factory:(ctx)=>VFXInstance,        // 注册工厂，不注册实例（多实例各有自己的渲染对象）
 *   priority:0|1|2|3,                  // 3 命中 > 2 投射物 > 1 状态 > 0 环境；满额时先淘汰低的
 *   tierMask:Tier[],                   // sparcoon「对象按档出现」
 *   maxPool?:number,                   // 每预设池上限，默认 8（plume maxPoolPer）
 *   budget:{ maxParticles:number },    // quarks 没有上限，由 Director 封顶
 *   lod?:{ bounds:number, farFadeStart:number, maxDistance:number },
 *   timeline?:{ first:number, last:number, end:number },   // 随定义导出，伤害数字按它弹
 *   flashes?:number[],                 // 声明局部闪光时刻（秒），供限流和 budget JSON
 *   hitstop?:{ core:'realtime', sparks:'freeze', ambient:number }  // 默认 ambient 0.05
 * }} VFXDef */
export class VFXDirector {
  /** @param {{ tier?:Tier|'auto', seed?:number, maxActive?:number, fixedStep?:number,
   *            maxDt?:number, reducedFlash?:boolean, reducedMotion?:boolean }} opts
   *  默认：tier 'auto'；maxActive PC 128 / 移动 32；fixedStep 1/60；maxDt 0.05 */
  constructor(renderer, scene, camera, opts) {}
  register(def) {}                       // def: VFXDef
  preload(id, count) {}                  // 预建实例进池
  async warmup(onProgress) {}            // 照 plume：挂场景 → compute 预编译 → compileAsync → 真渲一帧 → 回池
  spawn(id, params) {}                   // params: { position, quaternion?, scale?, power?, element?, tint?,
                                         //           seed?, follow?:{ getPosition(out) }, from?, to?, floorY? }
                                         // 返回 VFXHandle；满额时淘汰最旧的低优先级实例，命中类不被拒
  tick(dt) {}                            // 夹 dt → 更新 follow → LOD 与视锥 → withVfxRng(batch.update) → 回收
  setTier(tier) {}                       // quarks setProfile + 发射乘子 1/0.6/0.3 + tierMask + 后处理开关
  setSafety({ reducedFlash, reducedMotion }) {}
  stats() {}                             // { activeInstances, particles, batches, overflow, rejected,
                                         //   flashes1s, tier, backend:'WebGPU'|'WebGL2' }
  dispose() {}                           // 停全部 → 清池 → batch.dispose() → 释放贴图
}
/** VFXHandle：on('release'|'hit'|'end', cb) · stop({ fade=true }) · kill() · setTransform(...) · done */
```

配套模块：`rng.js`（mulberry32 + FNV-1a 派生 + `withVfxRng`）、`governor.js`（§2.3 的调速器）、`meters.js`（§3.4 的读数）、`post.js`（`buildPipeline({ bloom, shockwave, ca, pixel, retro, outline, afterImage })` 开关式工厂，开关编号对应 P01S / P04 / P02 / P06 / P13 / P05 / P09，`pixel` 和 `retro` 互斥）、`recipes/`（按配方 ID 命名，例如 `M03-shield.js`）、`demos/d1.js`–`d8.js`。

> 结构定稿（2026-12-08）：可复用引擎模块（director / director-core / rng / governor / meters / post / envelope / fx-nodes / textures 与 `recipes/`）放 `code/threejs/`，是单一真源，只引裸模块名；`skills/game-vfx-add/examples/threejs/` 是它的逐字节镜像（`source-notes/sync_examples.py` 同步，`--check` 校验，verify_repo 的 SYNC 检查兜底）；`demo/` 只放实验室外壳（`vfx-lab.html` 与 `demo/engine/` 下的 lab / HUD / 舞台 / 打击感演示 / `demos/`），从 `../code/threejs/` 引用引擎。上面草案里的 `demo/engine/director.js` 路径以此为准。

> P2b 实现回写（2026-12-09，审查返工后）：草案里已实现的按实现为准，未实现的逐项记在 [`p2-notes.md`](p2-notes.md) §2 偏差表。要点：
> `warmup(renderOnce, onProgress)` 用调用方的管线渲染并等 GPU 编译完；特效材质默认不挂 MRT，接 `post.js` 管线时调 `usePipeline(pipe)`；
> `setTier` 不再 `setProfile`（只改发射乘子与软粒子开关）；软粒子共用一张深度贴图；每个实例在自己的派生随机流里更新；每次 `spawn` 发新句柄；
> spawn 参数已实现 `scale`（另有 Director 级 `worldScale`）与 `follow`；`lod`、`pool:'shared'`、`quaternion` / `seed` / `element` / `tint`、
> 默认 tier `'auto'`（实现默认 `'high'`）、dispose 释放程序化贴图（模块级共用缓存）未实现，留给下一步。三种接入方式的最小示例见 `p2-notes.md` §6。

> P2C-ENG-1 实现回写（2026-12-09，引擎能力补齐第一批）：以下按实现为准，接口与最短写法见 [`p2-notes.md`](p2-notes.md) §4.1、§7，能力表 §4.3。
> 定义新增 `children`（子特效声明，`warmup` 校验）、`layerList` / `layerLint`（层清单，`director.layerManifest(id)` 出 `lintLayers` 结果）；
> `addSystem` 新增 `spacing`（按移动距离发射）、`bursts`（不等距爆点表）、`onDeath` / `onFloor`（生子特效或一撮粒子，带概率与上限）、`rateCurve`、`sortEvery`；
> 实例新增 `child(name)`、`emitSweep`、`addDistortion` / `showDistortion`、`breakTrail`；Director 新增 `requestDim` / `dimValue`（和整屏提亮同处调度，上限 0.35）、
> `light()` 返回带代号的 `LightHandle`、`opts.clock`（调速器吃墙钟）；K01 新增 `shade`（粒子自定义着色）并放开 `worldSpace`；
> `post.js` 新增 `distortion`（即草案的 `shockwave`，第四路 MRT，仅接法 c）、`BLOOM_DEFAULTS`（0.35 / 0.25 / 0.8，`preClamp` 9）、`sceneDim`；
> 新模块 `particle-shade.js`、`shade-core.js`、`distortion.js`、`crack-pattern.js`、`layer-lint.js`、`palette.js`（七槽与派生槽），M15 新增三层裂纹贴花 `crackDecalDef`。
> 仍未实现：条带（刀光、尾迹、光束、闪电）、实例化网格主形、不平地面贴花、overdraw 读数、近白读数并入 `meters.js`、lod、跨实例深度排序。

### 3.2 十三个示范特效

| ID | 名称 | 覆盖 N | 风格 S | 用到的配方 | 关键参数（出处） | 三档差异 | 期望读数 |
|---|---|---|---|---|---|---|---|
| D1 | 火球投射 + 命中 | N2 N1 | S4 写实（fire） | C02 C01 C12 K01 M15 + 瞬时光源 | 蓄力 0.7 s、飞行 18 m/s、火焰 600/s 寿命 0.5 s、60% 寿命转烟、余烬 200/s（ultra Fireball，G2 §1.2）；冲击叠层按 power 开关（G2 §1.1） | high：软粒子 + 选择性 bloom；med：发射 ×0.6、bloom 半分辨率；low：发射 ×0.3、无软粒子、无 bloom，改物体级发光 | 高亮峰值 ≤6%；闪光 ≤1 次 / 秒 |
| D2 | 三连刀光 | N5 N1 | S3 赛璐璐 | T1 T1+ M11 P02；`hit` role first / link / final | 起手 0.12 s、挥砍 0.18 s、sweep 190°（rollshade slash，G2 §1.1）；三层 body 0.8 m / inner 0.5 m / gold 0.22 m，收尾三件套（XSXB，G2 §1.7）；Smash 6 片 0.5 s（G4 §1.1）；色差脉冲 0.4、≤150 ms | low：去掉 gold 层和色差 | 单次刀光弧屏占 ≤5%；三连 0.6 s 内闪光 ≤3 次（星芒局部，面积不够 10° 视场的 25%，不计跳变） |
| D3 | 溶解消失 | N9 | S8 暗黑（dark） | M01 K07 P12 P01S | 1.6 s 从头往下（rollshade dissolve，G2 §1.1）；边缘 emissive 宽 0.06；常驻暗角 0.4 | low：边缘不进 bloom，灰烬 ×0.3 | 高亮峰值 ≤3% |
| D4 | 护盾受击（普通 / 精防两档） | N11 | S6 霓虹（arcane） | M03 C07 | 命中环形缓冲 6 槽、0.3 s outBack、碎成 70 片（rollshade shield）；普通 / 精防：顿帧 65 / 85 ms 只发事件、火花 70 / 105、精防多开拖尾丝、暗烟、碎片、热浪（XSXB，G2 §1.7）；按 N / P 键切档，命中点由 `rng_vfx` 取 | 热浪层只在 high；拖尾丝和碎片在 med 及以上 | 高亮峰值 ≤8%（S6 最紧，检查 emissive 面积） |
| D5 | 落地冲击波 | N3 N13 N1 | S2 卡通（earth） | M13 P04（TSL 自写）C09 M15 K01 | 地面环半径 t^0.5、0.3–0.45 s（tslfx shape，G4 R9a）；屏幕冲击波 amplitude 0.05、speed 3.5、waveSize 0.2（移植 pmndrs，G4 §1.5）；地裂 4–7 条、揭示 0.22 s、淡出 2.8 s（G2 §1.8） | P04 并进输出 shader，三档都开；扬尘 low 关 | 闪光 0；扭曲幅度 ≤0.06 |
| D6 | 预警法阵 → 陨石（六阶段简版） | N12 N3 N7 | S4 写实（fire + earth） | M12 M13 C13 C01 C06 K05 | 节拍表 `{ rise 0.5, call 1.5, sight 1.9, hit 3.3, land 4.6, end 8.4 }`（spell-pack meteor，G2 §1.5）压缩到 3.6 s；法阵按弧长揭示，细线 ≥0.6 px（ultra Sigils）；预警圈用预警红；冲击壳 r ∝ x^0.4（G2 §1.2） | compute 击飞只在 high 且 WebGPU 后端，否则用 quarks 爆散代替 | 预警到命中 ≥1.4 s；高亮峰值 ≤8% |
| D7 | 像素冲刺斩 | N10 N5 N1 | S1-c 3D 低分辨率 | X01（`pixelationPass` pixelSize 4）X03 X04 X05 X06 X07 X08 X09 | 新月刀光 sweep 0.06 / hold 0.06 / trail 0.24 s；残影每 1/30 s 一个、最多 7 个、寿命 0.16 s；30 fps 步进（姿势 12 fps）；抖动 0.55（G1 §1.1、§1.5、§3.1） | 像素管线本身省（场景降到 1/16）；low 残影减到 3 个 | 不开全屏 bloom；闪光 ≤1 次 / 秒；可切「像素 off / on」对照 |
| D8 | 冰冻状态 + 火把 + 拾取 + 可交互高亮小品 | N4 N6 N8 N15 | S2 卡通（ice / fire / light） | M10 M08 C11 M14 M11 T2 M06 M17 P05 | 冻结 progress 0.9 s 从脚往上（front = amount×1.25 − 0.12，G2 §1.1）；火把公告板只绕 y 轴朝向、锚点在底边（flames，G4 §1.2）；固定 4 盏光池；拾取爆星 + Line2 引导线；宝箱悬停时反向外壳描边（恒定 2 px，自定）加菲涅尔轮廓光 p = 3、≤1 Hz 呼吸（G4 R3、R6），按 `O` 键切到后处理 `outline()` 对照（P05，edgeGlow 0） | low：火苗数量 ×0.3、关星点光晕，只留反向外壳描边 | 闪光 0；循环无接缝；描边不进 bloom |
| D9 | 流体篝火盆 + 火把（环穿火） | N6 N13 | S4 写实（fire） | F01 K01 | 火盆 2.0 × 2.3 m（杯形解析静态障碍，盆径 0.72 m；jet 1.6 m/s、浮力 8.0、多源炭床、可见火龄 0.30 s、CPU 标尺静止火高 0.68 m / 屏幕稳燃 p90 0.38 m）；火把 1.4 × 1.3 m（jet 1.55 m/s、浮力 3.8、carry 0.58、可见火龄 0.25 s、CPU 标尺静止火高 0.45 m），三默认机位零重叠；锚点漂移 ≤ 0.30 / 0.38 m；环 R 0.32 / r 0.06 m 仰角 55° 绕竖轴翻 180°；阵风峰值 1.8 m/s（0.4 s 渐入渐出，5.0–5.6 s 线性匀转 0°→90°）；火把横扫 3.0 m/s、S 形 2.6 m/s 两次急停；只首轮点燃；出口侵蚀 + 世界系接力烟团 | high 54 格/m × k3 × 20 Jacobi（Jacobi 以核心定稿为准）；med 36 × k4 × 12（Jacobi 以核心定稿为准）；low 24 × k4 × 6（Jacobi 以核心定稿为准）、30 Hz 单张合并网格，火把退 F01 程序化软火苗（raw RT 0.055 KB ≤ 1 KB） | 高亮 ≤ 1.07%（实测中景 0.25% / 近景 0.93%，18 组 3/7/11 矩阵最差 1.07%）；闪光 0（≤ 3）；HDR 火盆全档 1.24 / 火把 2.15 / 软火苗 1.85 / 余烬 2.50（全 ≤ 3.0）；overdraw high 4 / med 3 / low 2；显存 3102 / 2309 / 733 KB（≤ 76% 上限）；稳燃等周 186 / 116 / 74（正午 191 / 118 / 72）；环孔旋度比 1.65×（纯火差 25.33）；阵风 0° 倾角 46.7° / 90° 回正 −3.7°、全截线 30/30 过（18 有效顶边 + 12 稀空右边）；接力顶边暗/午 0.44 / 0.42（鼓包 1.09 / 1.14）；双后端均值差 ≤ 0.36/255 |
| D10 | 溪流冲刷石块（程序化河槽 + 水面） | N6 N13 | S4 写实（water） | F02 K01 `distortion` | 河槽 10.6 × 5.8 m 整体抬高于 `y=0`（河床最深 +0.04 m、水面 +0.26 m、岸顶 +0.315 m，外裙羽化接地）；水面 8 × 3.2 m `ground` 模式、锚点 `[0.5,0.5]`、来流 1.2 m/s；势流 + 稳态泡沫 `init` 零预热；3 石烘焙静态 SDF + 木棍/落石动态障碍；`foamReaction`（迎流 `sdf ≤ 1.75` 格、`curl > 10.0`）注入泡沫（清澈率 88.97%）；Cauchy–Poisson 环心平移环波 + 独立折射 + 细亮丝焦散 | 速度 240×96 / 160×64 / 100×40（30 / 20 / 12.5 格/m，k=2，60 Hz）；每步 pass 27 / 19 / 12（≤ 36 / 24 / 14）；折射与焦散仅 high / med，low 关涡量并补流纹微光；水珠 40 / 24 / 12 | 高亮中/近 0.133% / 0.065% / 0.027%（矩阵最差 0.182% ≤ 3% 目标）；闪光 0；overdraw 4 / 3 / 2；显存 3346 / 1996 / 1330 KB；下游/上游泡沫 16.92×；正午 Weber 0.4629；非作者 R2 PASS 4.00/5 |
| D11 | 流体火球 + 爆燃（与 D1 对照） | N2 N1 N13 | S4 写实（fire） | F03 F04 M15 K01（+ D1 的 C02b / C01b 作对照与退路） | 蓄力 0.7 s、18 m/s；头 3.2 × 1.1 m `velocity`、锚点 `[0.75,0.5]`、`carry 0.5 / gain 0.45`；爆燃 3.6 × 3.6 m 底边贴地 `wall`，命中同一步先 release 头再 acquire 爆燃 + 世界系 `copyFrom`（主轴差 4.03°），0.12 s 膨胀 + 对称贴地射流 + 中央浮升热核（贴地 268 > 上部 161 px）+ 完整蘑菇柱；尾端 18/12/6 颗/s 世界系接力轻烟带（`handoff 0.505`） | 头 141×48 / 102×35 / 77×26（k=3，三档均 60 Hz，low Jacobi=4）；爆燃 115×115 / 86×86 / 58×58（k=2，low 30 Hz + 两步插值）；三档共用单张合并火烟材质，overdraw 3 / 3 / 2；显存 2279 / 1253 / 639 KB | 高亮近景 6.20% / 6.29% / 6.40%（连放矩阵最差 5.954% ≤ 6% 目标）；闪光常规 1/s、连放 1/s；命中 16/16 组均值比 ≥ 1.006；回收零残雾；非作者 R2 PASS 4.00/5 |
| D12 | 天雷：分形分叉闪电 + 余辉 + 电离烟 | N12 N1 N13 | S8 暗黑（thunder） | C08 C09 / M15 F05 K01 | 预警 0.9 s（`requestDim 0.32` 压暗不整屏提亮）；深度 6 中点位移 64 段主干 + 父子连通树分叉；单 ribbon 高斯剖面（蓝白核/电紫蓝/深紫）0.8 px 保线折算亮度；主击峰值保持 3 帧 → 蓝白→紫→暗玫红余辉（τ 0.12 s）→ 断珠；贴地电弧换形 ≤ 4 Hz；`ionReaction` 电离 A 转灰烟 B（1.6 × 2.4 m） | 分叉层数 3 / 2 / 1；外辉宽度系数 1 / 0.7 / 0.45；电离烟仅 high / med，low 关流体；每步 pass 27 / 19 / 10；显存 205.4 / 123.2 / 0.05 KB；overdraw 4 / 3 / 2 | 高亮近景 0.328% / 0.076% / 0.033%（27 组连放最差 0.35% ≤ 3% 目标）；闪光 0/s；主击后二次上跳 0.0011、地面抬升 0.0559 ≤ 0.08；双端 MAD ≤ 0.0092；非作者 R3 PASS 4.11/5 |
| D13 | 风刃 + 尘卷（狂风） | N5 N2 N3 N13 | S3 赛璐璐（wind） | F06 F07 T1 K01 `distortion` | 风刃 1.6 m 新月 14 m/s（8.4 m 路程 0.85 s 命中）；CPU 贴地尾流 10 × 2.6 m（`dustLiftReaction` 按 `max(0,|v|−1.5)` 扬尘，叶片直查 `sampleVelocity`）；GPU 尘卷 2.4 × 3.8 m `yaw` 面片漏斗（底窄上宽 + 宽尘裙，圆柱映射螺旋尘带 + 2–3 档硬色阶 + 暗描边）+ Rankine 涡碎屑 + 摆线刮痕 | CPU 尾流显式网格 96×24 / 64×16 / 48×12（CPU 步耗 1.81 / 0.78 / 0.60 ms）；GPU 尘卷 32 / 24 / 16 格/m、k=2，每步 pass 19 / 15 / 10（low 30 Hz 两步插值）；叶片/碎屑 40 / 24 / 12；折射边 high / med；显存 1003 / 550 / 247 KB；overdraw 3 / 3 / 2 | 高亮近景 3.068% / 2.856% / 3.008%（27 组连放最差 4.297% ≤ 8%）；闪光 ≤ 3/s（1.01 s 共享冷却，减闪 0/s）；尘裙 217 > 颈 58 px、颈 58 < 顶 79.8 px；柱身 3 个分离色阶峰；双端 MAD ≤ 0.4975；非作者 R2 PASS 4.06/5 |

覆盖：N1–N13 和 N15 都有（N14 转场属于红线高风险区，只在 eval 反例库用静态帧条讲，不做示范）；风格覆盖 S1、S2、S3、S4、S6、S8 六种，另用 URL 开关 `retro=1` 把任意示范切到 S9 对照（2026-12-08 冒烟实测 S13：管线能跑，可以开，但 quarks 批与 `Line2` 要放在 retroPass 之外渲染，见 §3.5）；包含 1 个像素风（D7，`PixelationPassNode`）、1 个刀光（D2）、1 个护盾（D4）和 1 个溶解（D3）、1 个 TSL 自写冲击波（D5）。

### 3.3 三档切换

- 界面：右上角 `low / med / high / auto` 四个按钮，键盘 `1 / 2 / 3 / 0`；URL `?tier=`。
- `setTier` 做的事：quarks `setProfile`（high、med 用 desktop 档；low 用 mobile 档，关软粒子、开 `fastColorDecode`）；发射乘子 1 / 0.6 / 0.3，同时缩尺寸、不补面积；按 `tierMask` 增删对象；后处理：low 关 MRT 和 bloom，med 开 bloom（`setResolutionScale(0.5)`），high 再开软粒子和演出用 P10 / P11；`pixelRatio` 上限 2 / 1.5 / 1。
- `auto`：交给 `governor.js`，HUD 显示当前档和最近一次升降的原因（帧预算、掉 vsync 比例）。
- WebGL2 回退后端：T4 和用到 atomic 的 compute 关闭，并在 HUD 提示「compute 不可用，已降级」（照 nixie 的显式回退，不静默缩量）；K04 / K05 / K06 里只用 `instancedArray + compute + toAttribute`、不用 atomic 的可以照开，但先按 M 档上限。2026-12-08 冒烟实测 S3：回退后端能跑基本 compute，T4 写法读回错误、atomic 是静默失败（不抛异常），所以按 `renderer.backend.isWebGPUBackend` 预先关，不靠捕获异常；回退后端 compute 性能未测。

### 3.4 屏占比和闪光的实时读数

| 读数 | 方法 | 口径对齐 |
|---|---|---|
| 后端 | `renderer.backend.isWebGPUBackend ? 'WebGPU' : 'WebGL2'` | ADR §2.1 第 5 条 |
| 帧耗时 | CPU：`performance.now()`；GPU：构造渲染器时 `trackTimestamp: true`，再 `await renderer.resolveTimestampsAsync('render' \| 'compute')`（返回毫秒，同时写进 `info.render.timestamp` / `info.compute.timestamp`；2026-12-08 冒烟实测 S9：两种后端都可用，WebGPU 的 render 时间戳渲染后立刻读是 0，要隔帧读） | — |
| draw call、在场粒子、批数 | `renderer.info.render.drawCalls`（2026-12-08 冒烟实测 S9 核实字段名；动画循环每帧开头自动清零，要在 `setAnimationLoop` 里每帧读一次，手动连调 `render()` 会累加）；quarks 批里各系统 `particleNum` 求和；`batch.batches.length` | G3 §3.4 |
| VFX 覆盖率 | 场景 pass 的 MRT 加一路 `vfxMask`：特效材质写 1，其余写 0；输出缩到 256×144 读回，求均值（2026-12-08 冒烟实测 S12：`material.mrtNode` 按材质写值可行，quarks 批建好后挂 `mrtNode` 也接得上；附件跟着材质混合，加法混合时存的是 α 累加，判特效像素用 `> 0`；`setTier` 重建批之后要重新挂） | 只统计特效像素，所以静态亮天空不会被算进来（对照 §5.3 的误报问题） |
| VFX 高亮屏占比 | 同一次读回里，`vfxMask = 1` 且最终输出像素满足 vfx_probe 的高亮判据（Rec.601 ≥200，或 max(RGB) ≥240，或 max ≥200 且饱和度 >0.65）的比例；分母是整屏 | 判据与 `vfx_probe.py` `PROBE_DEFAULTS` 逐值一致；HUD 超过 8% 变黄、超过 10% 变红 |
| 闪光 / 秒 | 同一次读回算每块的 WCAG 相对亮度（块网格 64×36）；逐块滞回：相对上一个极值反向变化 ≥0.10 且较暗一侧 <0.80 才算一次跳变；10° 视场窗口按整屏面积的 11.1% 换算，窗口内跳变块 ≥25% 算一次帧级跳变；一对相反跳变算 1 次闪光，1 秒闭区间滑窗 | 常量照抄 `vfx_probe.py`；窗口阈值用 §5.3 的 floor 修法，保证不比 WCAG 宽 |
| 全屏闪警报 | 100 ms 内 ≥80% 的块同时变亮：亮跳 Δ ≥0.10 → 红色警报（全屏闪白）；0.03 ≤ Δ <0.10 记一次弱提亮，1 s 滑窗内 >3 次 → 红色警报；减闪模式下出现任何一次弱提亮 → 红色警报 | 和 §5.2 给 vfx_probe 补的「全屏同步亮跳」判据同口径 |
| overdraw（诊断模式） | 照 sparcoon：把特效材质的输出临时换成常量 1/255、加法混合，渲到 1/4 分辨率离屏目标，读回求 `covered / (w·h)`、`fragments / covered`、`max`，以及层数读数 `layers` = 第 N 高像素的层数（N = 参考分辨率 320×180 下 64，按离屏目标像素数等比缩放、至少 16；覆盖像素少于 N 时取覆盖区逐像素 p95）和 `overdraw_hot_area`（层数超过档位上限的像素占屏比，参考、不进判定）；覆盖区 p95、`max(覆盖区 p95, 层数 ≥2 的像素的 p95)` 留作参考读数；分 `rasterized` 和 `surviving` 两种计数；quarks 批要通过覆写 `createBatch` 才能换输出（冒烟 S12）。口径修订（2026-12-09）：只取覆盖区 p95 会被一层大而薄的面片稀释（冲击扭曲波一层盖住 46%，读数 13 → 10，ENG-2b-FIX）；≥2 层子集也会被稀释（15 → 14），改成第 N 高，加层只增不减（ENG-2b-FIX2） | G3 §1.8 |

- 读回用 `renderer.readRenderTargetPixelsAsync( renderTarget, x, y, width, height, textureIndex = 0, faceIndex = 0 )`，RGBA8 目标返回 `Uint8Array`，长度 w×h×4（2026-12-08 冒烟实测 S7：两种后端都可用；**行序相反**，WebGPU 第 0 行在顶部、WebGL2 在底部，读数模块先统一翻成顶部在前；单次读回 WebGPU 约 0.5 ms、WebGL2 9–23 ms）；平时 15 Hz 采样，`?meter=full` 时每帧采样；读回有 1–3 帧延迟，算法按采样帧的帧号计时。
- 读数不可用时 HUD 显示「N/A（后端不支持）」，不显示 0。

### 3.5 URL 开关

| 开关 | 作用 | 备注 |
|---|---|---|
| `forceWebGL=1` | `new WebGPURenderer({ forceWebGL: true })`，固定走 WebGL2 后端 | 主开关；兼容 ADR §5 写的 `backend=webgl` 作别名；GIF 一律带它录 |
| `fx=D1`…`D8` | 打开指定示范 | — |
| `t=<秒>` | 跳到指定时刻：重置种子后按 1/60 固定步重放到 t | 照 VFXPlayground `seekTo` 和 nixie `seek` |
| `seed=<整数>` | `rng_vfx` 种子 | — |
| `tier=low\|med\|high\|auto` | 档位 | — |
| `reduced=flash,motion` | 打开减闪、减动 | 默认跟随 `prefers-reduced-motion` |
| `hitfeel=off` | 打击感对照：`hit` 事件照发，`shake` 和 `hitStop` 置 0 | 照 codex「打击感 OFF 对照」；验证特效本体不靠顿帧撑着 |
| `bg=dark\|noon` | 暗场或正午光照 | 正午可读性检查（ultra Noon 模式） |
| `meter=off\|on\|full\|overdraw` | 读数模式 | — |
| `retro=1` | 输出改走 `retroPass`（P13），把当前示范切到 S9 PS1 复古对照；和 D7 的像素管线互斥 | 2026-12-08 冒烟实测 S13：两种后端都能跑，可以开放，但有三条限制——quarks 批和 `Line2` 进 retroPass 会被画坏，要单独渲染后叠加；节点材质不会被顶点吸附（RetroPassNode 拷属性时把 `vertexNode` 冲成 null），要吸附的场景物体用经典材质或另打补丁；MRT `emissive` 附件是 8 位，发光按 ≤1 设计 |
| `hud=0`、`paused=1` | 隐藏 HUD、暂停 | 录屏和截图用 |

## 4 P2 冒烟测试清单

| ID | 项目 | 来源 | 验证方法 | 通过判据 | 失败时的退路 |
|---|---|---|---|---|---|
| S1 | three.quarks/webgpu 在 r187 上两种后端都能跑 | ADR 遗留 ① | vendor `three.quarks@0.18.0`；最小场景放 1 个 billboard 系统 + 1 个 trail 系统；分别不带和带 `?forceWebGL=1` 打开 | 控制台 0 error；`batch.batches.length ≥ 2`；读回区域非空像素 >0 | WebGL2 后端失败：默认粒子路线改成 K03 自写解析式实例粒子（`SpriteNodeMaterial`，不用 compute，两种后端都能跑），quarks 只在 WebGPU 后端用；两种后端都失败：全部改 K03，ADR 补一条 |
| S2 | `forceWebGL` 回退画面一致 | ADR 遗留 ② | 同一 `?fx=D1&t=1.2&seed=7` 分别在两种后端截图 | 两图平均绝对差 ≤6/255；VFX 高亮屏占比差 ≤1 个百分点 | 半透明叠加差异大（quarks README 提到线性空间混合更亮）：录制模式开 `QuarksCompositor`（多 2 个全屏 pass，只在录制时开），或接受差异并在画面角落标注后端 |
| S3 | WebGL2 回退后端能不能跑 TSL compute | ADR 遗留 ③；G3 §5 第 7 条；G4 §5.2 第 4 条 | 带 `?forceWebGL=1` 跑三个最小用例：① `instancedArray + compute(N) + positionNode = buf.toAttribute()`；② compute 写 `StorageBufferAttribute` 再当顶点（T4）；③ atomic 累加 | ① 粒子在动、无报错；② 记录结果；③ 预期不支持，确认报错可被捕获 | ①失败：`renderer.backend.isWebGPUBackend === false` 时关闭 K04 / K05 / K06 / T4，换 K03 并限在 M 档上限，HUD 明示降级；②失败：T4 只在 WebGPU 档；③ 照预期关闭 atomic 类功能 |
| S4 | importmap 下 three.quarks 基础包能否加载（`"three"` 指向 `three.webgpu.js`） | ADR 遗留 ④ | 按 ADR §6 的 importmap 打开页面，动态 `import('three.quarks')` 和 `import('three.quarks/webgpu')` | 两个模块都加载成功，没有缺导出的 SyntaxError | 写一个 shim 模块补齐缺的导出（从 `three.core.js` 再导出）；还不行就用 esbuild 一次性把 quarks 打成单个 ESM 放进 vendor（附原 LICENSE，记录构建命令） |
| S5 | r187 软粒子只按透视相机算，vendoring 时打补丁 | G4 §0 第 6 条、§5.1 第 2 条；G4 回执 | ① 先确认问题：原版 r187 `SoftParticles` 在正交相机下让软粒子平面穿过地面，记录交线处淡出宽度（预期偏差明显）；② vendor 时打补丁：按 `camera.isOrthographicCamera` 选 `orthographicDepthToViewZ` 或 `perspectiveDepthToViewZ`（照 HEAD 的 `depthToViewZ` 思路，MIT，文件头注明改动和出处），`demo/vendor/` 旁放 PATCHES.md 记录 diff；③ 补丁版透视、正交各测一次 | 补丁版在正交相机下的淡出宽度和透视下一致（误差 ≤20%）；透视下和原版逐像素相同 | 补丁不生效：正交场景关软粒子、改贴地淡入（alpha 随离地高度渐变），G2 / G3 / G8 类镜头的示范照此处理；three 升级到含 HEAD `depthToViewZ` 的版本后删补丁 |
| S6 | rollshade 的 peer 依赖钉 three 0.186.x，我们用 r187 | G2 §1.1 坑、§5 第 1 条 | 只在 scratchpad 里做，不进仓：`npm view rollshade@0.6.0 peerDependencies` 确认范围；装 `three@0.187.0` 加 rollshade（`--legacy-peer-deps`），跑一个最小 `FXSystem.play(slash)` 页面 | 无 TSL 节点报错，画面和 0.186 下一致；结论只写进 find-existing-catalog 的兼容性注记 | 已拍板不作依赖（§7 第 2 条），本项失败不影响 P2：命中事件契约和「元素 × 招式」结构照 MIT 源码自写（C01 / C14 / M03 / M10，附署名）；catalog 注记写「r187 实测不通过」 |

附加项（不在任务书清单里，但 P2 写代码时会直接撞上，建议一起测）：

| ID | 项目 | 来源 | 验证方法 | 失败时的退路 |
|---|---|---|---|---|
| S7 | `readRenderTargetPixelsAsync` 在 r187 两种后端的签名和可用性 | G4 §5.2 第 3 条 | 对 256×144 目标读回，核对像素值 | 改用 `renderer.domElement` 的 2D canvas 拷贝读回；再不行该后端关闭读数并显示 N/A |
| S8 | quarks `maxParticle` 是否真是死参数；离开场景是否自毁 | G3 §5 第 1 条、§1.1 坑 | 传 `maxParticle: 10` 加高发射率，数 `particleNum`；把实例移出场景一帧再移回 | 结论写进 `director-design.md`；封顶逻辑本来就由 Director 做 |
| S9 | `renderer.info` 的 draw call 字段名；GPU 时间戳是否可用 | G3 §5 第 8 条 | 打印 `renderer.info` 结构 | HUD 和探针按实际字段名写 |
| S10 | 溶解时阴影同步镂空（`castShadowNode` / `maskNode`） | G4 §5.2 第 1 条 | D3 打开阴影观察 | 关闭溶解物体的投影，或阴影用简化代理 |
| S11 | tslfx 在 r187 上能否运行（`Loop(uniform)`、`vertexIndex` 取模） | G4 §1.1 坑、§5.2 第 7–8 条 | 跑 tslfx 的 impact 和 shape 两个工厂 | 只借算法，用 r187 写法自写 M11 / M13 |
| S12 | MRT 给不同材质写不同值（`vfxMask`、`outlineId`）；quarks 批能否接 MRT | G4 §5.2 第 9 条 | 给特效材质设 `mrtNode`，读回 `vfxMask` | 改为单独用特效层（`camera.layers`）多渲一次 1/4 分辨率遮罩 |
| S13 | `RetroPassNode`（S9）在 r187 两种后端能否运行；换材质渲染后特效材质的 `emissiveNode` 能否保留；自带 `vertexNode` 的 quarks 批、`Line2` 是否不被顶点吸附；8 位目标下 bloom 的表现；`posterize` 在 r187 的 TSL 导出名 | G4 §0 第 8 条、§2.2 P13；`RetroPassNode.js:57-61, 84-111, 198-202, 241-253` | 最小场景开 `retroPass` + P18，依次加 quarks 系统、`Line2`、写 `emissiveNode` 的 M17 材质、MRT emissive + bloom，分别带和不带 `?forceWebGL=1`，截图对比 | 只开不带 bloom 的 `retroPass` + P18；`emissiveNode` 丢失时 S9 的发光改写进 `colorNode`；不被吸附的组件接受现状或换成网格公告板；两种后端都跑不起来就关闭 `retro=1`，S9 只在文档里讲 |

**2026-12-08 冒烟实测结果**（Chrome 158，WebGPU 与 `?forceWebGL=1` 各跑一次；页面在 `smoke/`，证据与细节见 [`smoke-report.md`](smoke-report.md)）：

| ID | WebGPU | WebGL2 | 一句话结论 | 退路 |
|---|---|---|---|---|
| S1 | 通过 | 通过 | quarks billboard + trail 两种后端都能跑 | 未启用 |
| S2 | 通过 | 通过 | S1 场景固定种子，按行序对齐后两种后端逐像素相同（D1 未做，按 §4 原判据待补测） | 未启用 |
| S3 | 通过 | ① 通过 ② 未通过 ③ 不支持 | 基本 compute 能跑；T4 写法读回错误；atomic 静默失败 | 启用「T4 只在 WebGPU 档」「WebGL2 关 atomic 类」 |
| S4 | 通过 | 通过 | 基础包与 webgpu 入口都能加载 | 未启用 |
| S5 | 通过 | 通过（附注） | 原版正交下整片不可见；补丁后与透视逐值一致；WebGL2 每帧第一个读深度拷贝的物体会读错，用「替死」软粒子绕开 | 未启用（补丁生效） |
| S6 | 未测 | 未测 | 按 P2a 任务书只核了 npm peer 范围（不含 r187，另需 React / R3F），未安装、未运行 | catalog 注明需实测 |
| S7 | 通过 | 通过 | 签名已核；两种后端读回行序相反 | 未启用 |
| S8 | 已查清 | 已查清 | `maxParticle` 是死参数；移出场景一帧就自毁，藏起来（`visible = false`）不会 | 不适用 |
| S9 | 通过 | 通过 | `info.render.drawCalls`；时间戳两种后端都可用 | 未启用 |
| S10 | 通过 | 通过 | `maskNode`（或 alpha 写进 `colorNode`）阴影同步镂空，`opacityNode + alphaTest` 不同步 | 未启用；D3 用 `maskNode` |
| S11 | 通过 | 通过 | impact、shape 能跑，`vertexIndex.mod(3)` 可用；shape 的 fade 要设下限 | 未启用 |
| S12 | 通过 | 通过 | 按材质写 `vfxMask` / `objId` 可行，quarks 批也接得上 | 未启用 |
| S13 | 通过（附注） | 通过（附注） | 管线能跑、emissive 保留；节点材质不吸附，quarks 批与 `Line2` 被画坏，emissive 截到 1 | 部分启用：quarks / `Line2` 不进 retroPass，发光按 ≤1 |

## 5 P1 阈值校准建议

两个脚本都已过审、正在提交，本节只给建议，改动由后续代理按 TDD 做。

### 5.1 `vfx_budget_check.py`

| 项 | 脚本当前值 | 参考仓数据 | 建议 | 出处 |
|---|---|---|---|---|
| med 档比例 | high × 0.75（粒子、draw call、贴图、发射器） | sparcoon Medium 出生 60%；ultra medium 发射 ×0.7、分辨率 0.85；rollshade medium 渲染比例 75% | **保留 0.75 作上限**，文档写明「上限不等于降档乘子」：运行时乘子 0.6 产出的数量天然低于 0.75 上限，留出约 15 个百分点给 burst 波动 | G3 §1.8；G2 §1.2 分档表、§1.1 `quality` |
| low 档比例 | high × 0.5 | technical-artist.md:55「low 档数量减半」；sparcoon Low 30%；ultra low 发射 ×0.35 | **保留 0.5 作上限**（有原文出处），运行时乘子用 0.3 | 同上 |
| 后处理 pass | 移动 2 / 1 / 0；PC 6 / 4 / 2；**按特效逐个相加** | G4 §3.3：L 档只有场景 + 输出、M ≤6、H ≤12（bloom 按 1 项计，内部 12 次全屏绘制不拆开算）；UV 和颜色类（冲击波、色差、RGB 偏移、暗角）并进输出 shader，额外 pass 为 0 | **数值保留，改计数口径**：① pass 是整帧共享的，两个特效都用 bloom 只算 1 次——建议加场景级字段 `scene.post_passes` 或让特效声明 `post: ["bloom", …]` 后去重，替代现在的逐特效相加；② 计数规则：bloom = 1、outline = 2、afterImage = 1、motionBlur = 1、godrays = 1、Kuwahara = 1、`pixelationPass` 和 `retroPass` = 0（它们替代场景 pass）、并进输出 shader 的 = 0；③ RTT 另计：ChromaticAberration、RGBShift、AfterImage、Sobel、radialBlur 等 24 个 display 节点，输入不是 `pass().getTextureNode()` 时各 +1（`convertToTexture`），建议 budget JSON 加字段 `rtt_extra` 并入 pass 总数，判定方法是静态扫描这些调用的第一个参数 | G4 §0 第 5 条、§2.2、§3.3；脚本 `total_post` 逐特效相加 |
| 同屏并发特效 | 4 / 4 / 3（两平台相同） | plume `maxActive` 128（含小特效）；ultra 施法池 16；Godot 像素池 32 | **保留 4 / 4 / 3，但写明只数「主特效」**（N3 / N7 / N12 量级）；另加实例级上限 `active_instances`：移动 24 / 32 / 32、PC 64 / 96 / 128，与 Director 的 `maxActive` 对齐 | G3 §1.5；G2 §1.2；G1 §2.5 |
| 全局粒子 | 移动 800 / 600 / 300；PC 4000 / 3000 / 1500（= 单特效上限 × 并发数） | quarks CPU 模拟起步值：桌面 ≤1.5 万、中端手机 ≤3000（G3 §3.3，按容量推算）；rollshade 颗粒池合计 24 000、默认密度 0.25；ultra 手机 low 档颗粒池 32k（GPU）全部法术 ≤8.7 ms | **建议放宽**：移动 2000 / 1500 / 1000、PC 10000 / 7500 / 5000（取 quarks CPU 起步值的约 2/3，给玩法留 CPU 余量）；GPU compute 粒子另记，只在 H 档，PC ≤6.4 万；P2 实测后再定 | G3 §3.3；G2 §1.1、§1.2 |
| 单特效粒子 | 移动 200、PC 1000（high） | G3：命中 ≤60、投射物拖尾 ≤150、AOE ≤400、大招 ≤1500（手机减半）；G1：命中 ≤60、大招 ≤150（像素） | **总上限保留 technical-artist 值**，在 `budget-tiers.md` 加按需要的子上限（N1 60 / N2 150 / N3 400 / N7 1000，移动减半）；G3 的大招 1500 超过 PC 1000，只允许走 H 档 GPU compute 路线 | technical-artist.md:49；G3 §3.3；G1 §3.3 |
| GPU 帧耗时 | 移动 16.7 / 16.7 / 33.3；PC 16.7；取**峰值帧** | ultra：单法术峰值 ≤3 ms（视觉收益大时 ≤4.5 ms），手机 Low 档最坏 5.6–8.7 ms，「最坏」取最慢的 0.25 s 窗口；首轮编译最坏帧 216 ms；rollshade 帧预算 1/58 s | **数值保留**；口径从「峰值帧」改成「最慢 0.25 s 窗口的平均」，避免单个编译尖峰误判；另加两个可选字段：特效级 `gpu_ms`（PC ≤3.0、移动 ≤2.0）和 `first_spawn_hitch_ms`（warmup 后首次 spawn 比平时多出的帧时间，≤1 帧） | G2 §1.2 性能数据、§3.3 |
| 单特效 draw call | 整帧的 10%（移动 15、PC 200） | quarks 批数起步值：桌面 ≤20、手机 ≤8（全部粒子批）；冲击叠层约 8–10 层 | **保留**；另加全局特效批数 `vfx_batches`：移动 ≤8–12、PC ≤20–40，靠共用图集压 | G3 §3.3；G2 §1.1 |
| 发射器 | 移动 4 / 3 / 2；PC 8 / 6 / 4 | XSXB 精防 10 层里粒子发射器约 5 个（火花三段、拖尾丝、暗烟、碎片），其余是网格层 | **保留**，写明只数粒子发射器，网格层（环、公告板、贴花）不算发射器、但计入 draw call | G2 §1.7 |
| overdraw | 移动 3、PC 5（热点层数） | G3：平均 ≤4、单像素最大 ≤16；arsenal / ultra：热区 ≤4× | **保留**；口径写明：用 sparcoon 的 `rasterized` 计数，取第 N 高像素的层数（参考分辨率 320×180 下 N = 64，按离屏目标像素数等比缩放、至少 16；特效覆盖像素少于 N 时取覆盖区逐像素 p95），不取单像素最大值；扭曲波等扰动网格照常计入；另报 `overdraw_hot_area`（层数超过本档上限的像素占屏比）与覆盖区 p95、`max(覆盖区 p95, ≥2 层 p95)` 作参考。口径修订（2026-12-09）：覆盖区 p95（原口径）与 ≥2 层 p95（ENG-2b-FIX）都会被大而薄的面片稀释，第 N 高加层只增不减（ENG-2b-FIX2） | G3 §1.8、§3.3；G2 §3.4 |
| 贴图 | 移动 1024 / 768 / 512 KB；PC 4096 / 3072 / 2048 KB | Unity 烘焙像素特效中位数 2.7 MB（RGBA32 不压缩），82% ≤8 MB | **保留**；烘焙精灵表路线（X11）超标时要求 15 fps 重烘（体积减半）或单独豁免并写理由 | G1 §1.4、§3.3 |
| 全屏弱提亮（新增） | 只有 `fullscreen_flash_forbidden` 一个布尔量 | 拍板口径：Δ<0.10、≤3 次/秒、减闪模式关闭 | **加字段** `fullscreen_pulses: [{t, delta}]`（取自 Director 的调度记录或 probe summary）：任一 delta ≥0.10 → P0 `FULLSCREEN_FLASH`；任一 1 s 窗口 >3 次 → P0；有提亮却没有减闪开关 → 沿用现有 P0 `NO_REDUCED_FLASH_TOGGLE` | 「通天大仙」2026-12-08 拍板；脚本 `RED_LINES` |

### 5.2 `vfx_probe.py`

| 项 | 脚本当前值 | 参考数据 | 建议 | 出处 |
|---|---|---|---|---|
| 闪光判据 | Δ ≥0.10、较暗一侧 <0.80、10° 视场 25% | WCAG 2.3.1 | **保留**（标准原文） | 脚本文档串 |
| 全屏闪白 | 整屏高亮占比 ≥80% 且 100 ms 内平均相对亮度陡升 ≥0.30 | AP03：全屏蓝色叠层 #6496ff alpha 0.6，暗场上像素约 (60, 90, 153)，Rec.601 亮度约 90；AP04：白色叠层 alpha 0.35，灰底 (80,80,80) 上变成约 141。两者都达不到「亮度 ≥200 占 80%」，**现判据抓不到这两个反例** | **按拍板口径补「全屏同步亮跳」判据**（≥80% 的块在 100 ms 内同时变亮才算整屏事件，Δ 取这些块相对亮度增量的中位数）：① Δ ≥0.10 → P0 `FULLSCREEN_FLASH`，不论颜色；② 0.03 ≤ Δ <0.10 记为弱提亮（0.03 是检测下限，自定，滤掉编码噪声），任一 1 s 闭区间窗口内 >3 次 → P0 `FULLSCREEN_PULSE_RATE`；③ 加参数 `--reduced-flash` 声明素材是减闪模式，此时出现任何一次弱提亮 → P0 `FULLSCREEN_PULSE_IN_REDUCED`；④ 推荐做法没做到（提亮过程 <50 ms，或每秒 >1 次）→ P2 `FULLSCREEN_PULSE_ADVICE`。summary 输出 `fullscreen_pulses: [{t, delta, rise_ms}]`。自测加四个样例：蓝色 0.6 叠层（P0）、白色 0.35 叠层灰底（P0）、Δ 0.06 每秒 2 次（通过）、Δ 0.06 每秒 4 次（P0） | G2 §1.1、§1.8；WCAG 相对亮度公式；「通天大仙」2026-12-08 拍板 |
| 高亮判据 | Rec.601 ≥200，或 max(RGB) ≥240，或 max ≥200 且饱和度 >0.65 | 实验室读数用同一判据 | 判据本身保留；误报问题见 5.3 第 1 条 | 脚本 `PROBE_DEFAULTS` |
| 过曝 | Rec.601 >240，逐帧占比的 p95 >35% → P1 | playtest `video-eval.yaml` | **保留** | 脚本文档串 |

### 5.3 复审留下的两个 P2 问题

**1. 静态蓝天被误报光污染**

- 原因：`max(RGB) ≥240` 这条是为冰蓝、浅蓝辉光加的，晴天天空（例如 (150, 200, 255)、近地平线 (200, 220, 240)）同样满足，大片天空直接把高亮屏占比顶过 10%。
- 修法（建议按顺序做）：
  1. **加 `--baseline <素材>`**：传入一段 VFX 关闭的同机位录屏（实验室用 `?fx=` 不触发即可），逐像素取基线高亮掩码的多数票，判 `vfx_bright = bright & ~baseline_bright`，P0 只按 `vfx_bright` 判。
  2. **没有基线时用「持续高亮」排除**：某像素在之前 2 s 里 ≥90% 的帧都高亮，就记为静态背景，不计入 VFX 高亮；同时输出 `static_bright_pct`，超过 10% 时报 P2 `STATIC_BRIGHT_BACKGROUND` 提醒人工核对。代价：持续超过 2 s 的特效（护盾常开）会被漏掉，所以这个模式另报 P1 `SUSTAINED_BRIGHT_REVIEW`，列出持续高亮区域让人看拼图。
  3. summary 里保留原口径的 `bright_coverage_all_pct`，新增 `vfx_bright_coverage_pct`，判定只看后者。
  4. 自测加三个样例：40% 静态天空无特效 → 无 P0；40% 天空 + 12% 闪动特效 → P0；有基线时 12% 常亮护盾 3 s → P0。
- 实验室侧不受这个问题影响：读数用 `vfxMask` 只数特效像素（§3.4）。

**2. 窗口块数取整让阈值偏宽约 8%**

- 复算：`field_window` 先把 10° 窗口取整成像素，再 `block = round(短边 / 8)`、`win_blocks = round(窗口 / block)`，有效窗口面积 = `win_blocks × block²`，和目标面积有偏差。按脚本公式算：自测尺寸 160×90 → 窗口 46×35、块边 4、12×9 块 → 有效面积是目标的 **1.081 倍**（这就是复审说的约 8%）；默认 `--max-w 480` 下 1920×1080 → 1.034、1024×768 → 1.032；`--max-w` 从 16 到 960 扫一遍，比值落在 0.79–1.18，`--max-w ≥240` 时 0.90–1.10。比值大于 1 意味着跳变要占更多像素才算数，阈值偏宽。
- 修法：
  1. 跳变门槛改成按**目标面积**算块数：`need = max(1, floor(flash_area_min × fw × fh × scale² / block²))`（`fw, fh` 是 `field_window_f` 的浮点结果），判 `window_sums ≥ need`，不再用 `wwb × whb` 作分母。用 floor 是为了只会更严、不会更宽：按上面的尺寸扫，`floor` 版门槛 / 目标落在 0.95–1.00；用 ceil 则是 1.00–1.05（会偏宽，不选）。
  2. 报告里的 `rise_area / fall_area` 也改成除以目标面积，和门槛同口径。
  3. `--max-w` 下限从 16 提到 240，帮助文本说明更小的分析宽度会让块量化误差超过 ±10%。
  4. 自测加一条：160×90、1280×720 @480、1920×1080 @480、1024×768 @480 四种尺寸下，「门槛面积 / 整屏面积」都在 2.78% × [0.95, 1.00] 内。

## 6 P4 图文清单

命名照 `verify_repo.py` 和姊妹仓 `game-ui-guide/images/`：GIF 平铺在 `images/gifNN-<slug>.gif`，只出一套；light / dark 两套只给示意图，放 `images/diagrams/{light,dark}/figNN-<slug>.png`，两套文件名必须一一对应（门禁 `[DIAGRAM]` 会比对）。门禁另外要求 `images/gif00-hero-showcase.gif` 和 `images/lab-screenshot.png` 两个文件存在且 ≥2 KB。这和计划书「`images/`：GIF + `diagrams/light|dark` 两套图」一致。

规则：所有 GIF 用 `?forceWebGL=1&hud=0` 录（ADR §5），480×270，30 fps，3–4 s 循环，单个 ≤1.2 MB，全部 GIF 合计 ≤20 MB；场景默认暗场（`bg=dark`），正午可读性单独用 gif13 展示；**每个 GIF 提交前先跑一遍 `vfx_probe.py`，有 P0 不准入库**；反例只做静态帧条，不做动图。示意图用 `render_diagrams.py` 出两套。README 和 `游戏特效指南.md` 的示意图用 `<picture>` 按 `prefers-color-scheme` 切换 light / dark。

### 6.1 GIF（`images/`，一套）

| 文件名 | 内容 | 对应 |
|---|---|---|
| `gif00-hero-showcase.gif` | 首屏：D1、D2、D4、D6、D7 各取高光 1 s 串起来，角落标后端和档位（门禁必需） | README 首屏 |
| `gif01-fireball-impact.gif` | 火球蓄力、飞行、命中、火转烟 | D1 |
| `gif02-slash-combo.gif` | 三连刀光，带 `hit` 事件帧号标注 | D2 |
| `gif03-dissolve.gif` | 溶解消失，边缘发光进选择性 bloom | D3 |
| `gif04-shield-normal-vs-perfect.gif` | 左右分屏：普通格挡 / 精防 | D4 |
| `gif05-shockwave.gif` | 地面环 + 屏幕冲击波 + 地裂 | D5 |
| `gif06-telegraph-meteor.gif` | 法阵弧长揭示 → 预警圈 → 陨石命中 | D6 |
| `gif07-pixel-dash.gif` | 像素冲刺斩；后半段切到像素 off 对照 | D7 |
| `gif08-status-ambient.gif` | 冰冻爬升、火把循环、拾取爆星 | D8 |
| `gif09-tiers-high-med-low.gif` | 同一特效（D1）三档并排 | §3.3 |
| `gif10-hitfeel-off-vs-on.gif` | 打击感 OFF / ON 对照，特效本体都成立 | `hitfeel=off` |
| `gif11-reduced-flash-off-vs-on.gif` | 减闪模式对照（D2 或 D4） | §1.2 第 4 步 |
| `gif12-hud-meters.gif` | HUD 读数特写：覆盖率、高亮屏占比、闪光 / 秒（2026-12-13 落地：D4 精防，HUD 打开、实时播放边播边截，不走逐帧 seek——读数按墙钟采样，seek 会清峰值；`record_gifs.py hud`） | §3.4 |
| `gif13-noon-readability.gif` | 同一组特效在 `bg=dark` 和 `bg=noon` 下左右对照（正午可读性） | V1 读图 |
| ~~`gif14-retro-ps1-toggle.gif`~~ | **第二版（2D 像素线）再做**（2026-12-13 改）：原定同一示范（D5 或 D8）在默认风格和 `retro=1`（S9）之间切换；冒烟 S13 通过但有限制（§3.5），可实验室的 `retro=1` 本版没有实现，不为一张 GIF 去实现，本版不出 | S9 |
| `lab-screenshot.png` | 实验室整页截图：示范列表、三档按钮、HUD 读数（门禁必需，静态图） | README |

总量超过 20 MB 时先缩 gif10–gif14 的时长到 2.5 s。

### 6.2 示意图（`images/diagrams/{light,dark}/`，每张两版）

2026-12-13 按实际出图改表：编号改成出图顺序（括号里是原编号），新增 fig08；数字都在 `source-notes/diagrams.html` 每张图的 note 里写了出处。

| 文件名 | 内容 | 用在 |
|---|---|---|
| `fig01-skill-flow.png` | 四技能流水和反向路由（含姊妹仓边界）（原 fig12） | README、指南第 0 章 |
| `fig02-timeline-six-beats.png` | 六段时间结构与典型时长（小命中 / 普通 / 大招 / 刀光） | brief、指南 §1.1 |
| `fig03-layer-template.png` | 分层模板：核心 → 辉光 → 火花 → 烟 → 扭曲 → 地面，各层寿命 | brief、add、指南 §1.2 |
| `fig04-element-palette.png` | 11 个元素色块 + 预警红 / 可弹白（法阵几何没画） | brief、指南 §1.3 |
| `fig05-vfx-director.png` | VFXDirector 架构：`spawn` → Director → quarks 批 / 条带 / 网格 / 后处理，`hit` 事件 | add、指南第 3 章 |
| `fig06-degrade-ladder.png` | 降档阶梯和三档发射乘子 1 / 0.6 / 0.3（原 fig10） | budget、指南第 5 章 |
| `fig07-redline-measure.png` | 红线怎么量：高亮屏占比、10° 视场 25%、1 秒滑窗、全屏同步亮跳（原 fig11） | eval、指南第 6 章 |
| `fig08-demo-coverage.png` | 八个示范覆盖哪些 N（本表原来没有，P4 新增） | 指南第 2 章 |
| `fig09-vfx-matrix.png` | 三维坐标系总览：S × G × N 和 12 个常见组合（原 fig01） | README、指南第 2 章 |
| `fig10-post-chain.png` | 后处理链路：MRT output / emissive / vfxMask / distortion → 扰动 → 冲击波 → 色差 → bloom 加回 → 压暗 → 暗角（原 fig06；顺序按 `post.js` 实际，UV 类在 bloom 之前） | README、指南 §4.4 |
| `fig11-slash-ribbon.png` | 刀光带结构：双点采样、U = 年龄、D2 三层、收尾三件套（原 fig07） | 指南 §4.2 |
| `fig12-pixel-pipeline.png` | 像素管线（D7 实际做法）：低分辨率渲染 → 色阶 + Bayer → 抖动透明 → 最近邻放大 + 深度边 → 时间步进；X02 双缓冲、X06 1 px 描边未做，图里单列（原 fig08） | 指南 §4.2 |
| `fig13-rng-vfx-seeding.png` | `rng_vfx` 种子派生：系统 → 预设 → 出生序号；CPU mulberry32 / GPU TSL `hash`（原 fig09） | 指南第 3 章 |
| `fig14-antipattern-strips.png` | 反例静态帧条：AP01、AP03、AP04 原样 vs 合规改写（合成帧，不用动图；AP02 与 AP01 同类略）（原 fig13） | 指南 §6.3 |

## 7 已拍板（「通天大仙」2026-12-08）

**第 1 条：全屏弱提亮采用「Δ<0.10 有条件允许」。**

- 硬条件：整屏 WCAG 相对亮度增量 Δ<0.10、每秒 ≤3 次、减闪模式下关闭，三条同时满足才允许；Δ≥0.10 一律按全屏闪白处理（P0）。「整屏」指 ≥80% 的屏幕块在 100 ms 内同时变亮。
- 推荐做法（不是硬线）：提亮过程 ≥50 ms、每秒最多 1 次；eval 对没做到的只报 P2。
- 依据：低于 WCAG 2.3.1 的跳变阈值 0.10 就不构成一次闪光。参考仓的强度对照：spell-vfx-pack 整屏提亮强度 ≤0.28、起势 50 ms（G2 §1.5）；ultra-elements 减闪封顶 0.15（G2 §1.2）；rollshade 全屏 flash alpha 0.35、Lightning 全屏叠层 0.6 仍是反例（AP04、AP03）。白色叠层的 alpha 和 Δ 的换算取决于背景（纯黑底 alpha≈0.35 到 Δ 0.10，灰 80 底约 0.22），所以一律按实测 Δ 判。
- 落点：`vfx-matrix.md` 红线说明；brief 第 4 步和护栏；add 第 4 步、护栏和 `director-design.md` ⑨ 的提亮守卫；eval 护栏、V5 和 `evidence-workflow.md` ⑨；§3.4 实验室读数；§5.1 budget 新字段；§5.2 probe 的「全屏同步亮跳」判据。

**第 2 条：rollshade 只借结构，自己写，不作运行依赖。**

- 命中事件契约（`hit {point, power, index, role, dir, shake, hitStop, t}`）和「元素 × 招式」结构在 VFXDirector 里自写，见 `director-design.md` ② ⑪；片段引用附 MIT 署名。
- `find-existing-catalog.md` 把它列为可用的现成库，注明「peer 依赖钉 three 0.186，用于 r187 需要实测」。
- 冒烟 S6 照做，结论只用于 catalog 的兼容性注记，不阻塞 P2。（2026-12-08 冒烟实测：P2a 任务书把 S6 收窄为只核 npm peer 范围，结果 `three >=0.186.0 <0.187.0`，未安装、未运行，catalog 写「未实测，需实测」。）

其余分歧（编码合并、顿帧期间特效时钟、「先找现成」放在 add、三档比例口径）已在 §0.2 和 §5 按证据定了默认做法；S9、N15 的单列由主会话 2026-12-08 裁定，见 §0.2。
