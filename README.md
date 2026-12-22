<div align="center">

# 游戏特效指南

**Game VFX Guide v1.1** · three.js 3D 游戏特效 · 图文指南 + 交互实验室（D1–D13 十三示范）+ 4 个 Agent Skill

[![License: MIT](https://img.shields.io/badge/License-MIT-7ef29d?style=flat-square)](LICENSE)
[![three.js r187](https://img.shields.io/badge/three.js-r187%20WebGPU%20%2B%20TSL-049ef4?style=flat-square)](source-notes/adr-001-threejs-baseline.md)
[![Agent Skills](https://img.shields.io/badge/Agent%20Skills-4-f3c969?style=flat-square)](skills)

[**▶ 在线试玩**](https://chaojijunquan.github.io/game-vfx-guide/) · [源码](demo/vfx-lab.html) · [完整图文指南](游戏特效指南.md) · [四个 Agent Skill](#四个-agent-skill) · [安装](#安装) · [技术基线 ADR](source-notes/adr-001-threejs-baseline.md)

<img src="images/gif00-hero-showcase.gif" alt="五个示范特效高光：D1 火球命中、D2 三连刀光、D4 护盾精防、D6 预警法阵与陨石、D7 像素冲刺斩" width="100%">

<sub>火球命中 → 三连刀光 → 护盾精防 → 预警法阵与陨石 → 像素冲刺斩。全部画面由本仓库实验室逐帧确定性渲染（WebGL2 后端、seed 1），不含任何商业游戏录屏；每个 GIF 入库前都过了光敏取证（每秒闪光 ≤3 次、高亮屏占比 ≤8%）。</sub>

</div>

---

一份给独立游戏开发者与 AI 编程助手的 **three.js 3D 游戏特效工程手册**。主线用 `WebGPURenderer` + TSL（three.js r187），浏览器不支持 WebGPU 时自动退回 WebGL2；2D 像素精灵特效放第二版。

- **四个技能按工作阶段分**：brief 把「太花 / 不够炫 / 糊屏 / 看不懂出招」翻成任务卡 → add 用 `VFXDirector.spawn(id, params)` 分 6 步接入 → budget 定三档预算、静态审计、运行时降档 → eval 先取证再按 V1–V8 打分。
- **v1.1 十三个示范特效（D1–D13）都能在实验室里切三档、开减闪减动、看实时读数**：高亮屏占比、每秒闪光、全屏闪警报、draw call、在场粒子、overdraw 层数，并导出审计脚本能直接读的预算 JSON。新增**面片二维欧拉流体引擎**（`code/threejs/fluid/`）与 D9–D13 五个流体示范（火盆环穿火、俯视溪流、流体火球 vs 图集对照、分形天雷余辉、风刃与赛璐璐尘卷），全部通过非作者异构 G6 §2.2 复审（均分 ≥ 4.0、K1–K5 零触发）。
- **三条光敏红线不放宽**：高亮屏占比 ≤10%（推荐 <8%）、每秒闪光 ≤3 次、禁止全屏闪白（整屏弱提亮只在 Δ<0.10、≤3 次 / 秒、减闪关闭时允许）。
- **两个零依赖脚本**：[`vfx_budget_check.py`](skills/game-vfx-budget/scripts/vfx_budget_check.py) 审计预算 JSON，[`vfx_probe.py`](skills/game-vfx-eval/scripts/vfx_probe.py) 从录屏查高亮、WCAG 闪光、全屏闪白和过曝；两者都带 `--self-test`。

---

## 交互实验室

👉 [**▶ 在线打开交互实验室（GitHub Pages）**](https://chaojijunquan.github.io/game-vfx-guide/) — 无需本地安装，直接切换 D1–D13 示范与三档画质；离线或改代码时再按下方命令启动本地服务器。

<a href="https://chaojijunquan.github.io/game-vfx-guide/"><img src="images/lab-screenshot.png" alt="实验室整页：示范列表、三档按钮、减闪减动开关、HUD 读数" width="100%"></a>

在仓库根目录起一个静态服务器再打开（直接双击 HTML 会被浏览器挡掉 ES 模块）：

```bash
python -m http.server 8000
# 浏览器打开 http://127.0.0.1:8000/demo/vfx-lab.html
```

键盘 `1 / 2 / 3 / 0` 切 low / med / high / auto，`R` 重播，空格暂停。URL 开关：`forceWebGL=1` · `fx=D1`…`D13` · `t=<秒>` · `seed=` · `tier=` · `reduced=flash,motion` · `hitfeel=off` · `bg=dark|noon|scene` · `meter=off|on|full|overdraw` · `hud=0` · `paused=1`；流体示范（D9–D13）另支持 `view=sim` 调试视图、`layers=` 纯显示层开关、`handoff=0` 隐藏接力烟、`gap=<秒>` 独立连放（名额/预算满自动走图集退路）、`fluidperf=1` 与 D11 专用 `d11=compare` 双车道对照、`cam=fps` 迎面机位。第三方库已离线放在 [`demo/vendor/`](demo/vendor/README.md)，不访问任何外部网络资源。

## 十三个示范特效（v1.1）

<table>
  <tr>
    <td width="50%" valign="top"><b>D1 火球投射 + 命中</b><br><sub>N2 + N1 · S4 写实 · 粒子池、贴图集、瞬时光源</sub><br><img src="images/gif01-fireball-impact.gif" alt="D1 火球蓄力、飞行、命中、转烟" width="100%"></td>
    <td width="50%" valign="top"><b>D2 三连刀光</b><br><sub>N5 + N1 · S3 赛璐璐 · 刀光带三层、hit 事件 first / link / final</sub><br><img src="images/gif02-slash-combo.gif" alt="D2 三连刀光" width="100%"></td>
  </tr>
  <tr>
    <td valign="top"><b>D3 溶解消失</b><br><sub>N9 · S8 暗黑 · 从头往下溶解、边缘进选择性 bloom、阴影同步镂空</sub><br><img src="images/gif03-dissolve.gif" alt="D3 溶解消失" width="100%"></td>
    <td valign="top"><b>D4 护盾受击：普通格挡 / 精防</b><br><sub>N11 · S6 霓虹 · 命中环形缓冲、精防多开拖尾丝与碎片</sub><br><img src="images/gif04-shield-normal-vs-perfect.gif" alt="D4 护盾受击普通与精防对照" width="100%"></td>
  </tr>
  <tr>
    <td valign="top"><b>D5 落地冲击波</b><br><sub>N3 + N13 + N1 · S2 卡通 · 地面环、TSL 自写屏幕冲击波、地裂</sub><br><img src="images/gif05-shockwave.gif" alt="D5 落地冲击波" width="100%"></td>
    <td valign="top"><b>D6 预警法阵 → 陨石</b><br><sub>N12 + N3 + N7 · S4 写实 · 法阵逐笔揭示、预警红、焦坑熔缝</sub><br><img src="images/gif06-telegraph-meteor.gif" alt="D6 预警法阵到陨石命中" width="100%"></td>
  </tr>
  <tr>
    <td valign="top"><b>D7 像素冲刺斩（像素 on / off）</b><br><sub>N10 + N5 + N1 · S1-c 3D 低分辨率 · 1/16 场景像素、30 fps 步进、残影</sub><br><img src="images/gif07-pixel-dash.gif" alt="D7 像素冲刺斩，前半像素 on，后半像素 off 对照" width="100%"></td>
    <td valign="top"><b>D8 冰冻 + 火把 + 拾取 + 可交互高亮</b><br><sub>N4 + N6 + N8 + N15 · S2 卡通 · 固定光池、反向外壳描边</sub><br><img src="images/gif08-status-ambient.gif" alt="D8 冰冻、火把、拾取与宝箱高亮" width="100%"></td>
  </tr>
  <tr>
    <td valign="top"><b>D9 流体火盆 + 火把（环穿火）</b><br><sub>N6 + N13 · S4 写实 · F01 面片流体、杯形障碍、出口世界系接力烟</sub><br><img src="images/gif15-fluid-fire-ring.gif" alt="D9 流体火盆与火把环穿火及 view=sim" width="100%"></td>
    <td valign="top"><b>D10 溪流冲刷石块</b><br><sub>N6 + N13 · S4 写实 · F02 环境来流、烘焙静态岸石、泡沫反应钩子与解析环波</sub><br><img src="images/gif16-fluid-stream.gif" alt="D10 俯视溪流冲刷石块" width="100%"></td>
  </tr>
  <tr>
    <td valign="top"><b>D11 流体火球 + 爆燃（vs D1）</b><br><sub>N2 + N1 + N13 · S4 写实 · F03 沿速度曳尾 + F04 世界系交接、贴地翻卷与蘑菇柱</sub><br><img src="images/gif17-fluid-fireball-vs-particles.gif" alt="D11 流体火球与 D1 图集火球双车道对照" width="100%"></td>
    <td valign="top"><b>D12 分形天雷 + 余辉 + 电离烟</b><br><sub>N12 + N1 + N13 · S8 暗黑 · C08 分叉闪电 + F05 电离烟、以暗衬亮</sub><br><img src="images/gif18-lightning-afterglow.gif" alt="D12 分形天雷、余辉与电离烟" width="100%"></td>
  </tr>
  <tr>
    <td colspan="2" valign="top"><b>D13 风刃 + 尘卷（狂风）</b><br><sub>N5 + N2 + N3 + N13 · S3 赛璐璐 · F06 CPU 尾流驱动叶片 + F07 圆柱螺旋硬色阶尘卷</sub><br><img src="images/gif19-wind-blade-dust-devil.gif" alt="D13 风刃尾流与赛璐璐尘卷" width="50%"></td>
  </tr>
</table>

### 对照

| **三档并排（D1：high / med / low）**：同一 seed、同一时刻；med 粒子按 0.6 发射、bloom 半分辨率，和 high 很接近；low 关 bloom 和冲击扭曲、不画贴地尘团，爆炸换成单帧火团 + 烟团 | **减闪 + 减动（D4 精防）**：减闪下闪光强度封顶 0.15、整屏提亮关闭；减动把震屏建议值乘 0.25 |
|---|---|
| <img src="images/gif09-tiers-high-med-low.gif" alt="D1 三档并排：左 high、中 med、右 low" width="100%"> | <img src="images/gif11-reduced-flash-off-vs-on.gif" alt="D4 普通模式与减闪减动对照" width="100%"> |
| **打击感 OFF / ON（D2）**：hit 事件照发，顿帧和震屏置 0，特效本体照样成立 | **暗场 / 正午（D6）**：正午可读性检查 |
| <img src="images/gif10-hitfeel-off-vs-on.gif" alt="D2 打击感关闭与开启对照" width="100%"> | <img src="images/gif13-noon-readability.gif" alt="D6 暗场与正午对照" width="100%"> |

### 实验室读数

<img src="images/gif12-hud-meters.gif" alt="实验室 HUD 读数特写：D4 精防时的 VFX 覆盖率、高亮屏占比、闪光 / 秒、全屏闪警报" width="480">

<sub>HUD 只数特效像素，高亮和闪光判据和 `vfx_probe.py` 逐值一致；全屏闪白两边量法不同（实验室 `FullscreenGuard`：100 ms 内 ≥80% 的块同时变亮且 Δ≥0.10；`vfx_probe.py`：整屏高亮占比 ≥80% 且 100 ms 内平均相对亮度陡升 ≥0.30）。高亮屏占比超 8% 变黄、超 10% 变红。这一段是实时录的（读数按墙钟采样），其余 GIF 都是逐帧 seek 录的。S9 PS1 复古切换（gif14）依赖实验室还没实现的 `retro=1`，留到第二版（2D 像素线）再做。</sub>

八个示范的实测预算表（D9–D13 流体实测见 §3.6）、每个 GIF 的光敏取证结果、已知局限都在 [图文指南](游戏特效指南.md) 第 3.6、4–6 章和第 9 章。

## 示意图

<table>
  <tr>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="images/diagrams/dark/fig09-vfx-matrix.png"><img src="images/diagrams/light/fig09-vfx-matrix.png" alt="风格 S × 游戏类型 G × 需要 N 三维总览" width="100%"></picture></td>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="images/diagrams/dark/fig10-post-chain.png"><img src="images/diagrams/light/fig10-post-chain.png" alt="后处理链路" width="100%"></picture></td>
  </tr>
  <tr>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="images/diagrams/dark/fig02-timeline-six-beats.png"><img src="images/diagrams/light/fig02-timeline-six-beats.png" alt="六段时间结构" width="100%"></picture></td>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="images/diagrams/dark/fig05-vfx-director.png"><img src="images/diagrams/light/fig05-vfx-director.png" alt="VFXDirector 架构" width="100%"></picture></td>
  </tr>
  <tr>
    <td><picture><source media="(prefers-color-scheme: dark)" srcset="images/diagrams/dark/fig06-degrade-ladder.png"><img src="images/diagrams/light/fig06-degrade-ladder.png" alt="降档阶梯与三档发射乘子" width="100%"></picture></td>
    <td><picture><source media="(prefers-color-scheme: dark)" srcset="images/diagrams/dark/fig07-redline-measure.png"><img src="images/diagrams/light/fig07-redline-measure.png" alt="三条光敏红线怎么量" width="100%"></picture></td>
  </tr>
</table>

全部 17 张（浅 / 深两套，含 v1.1 新增 `fig15` 流体 pass 链、`fig16` 面片朝向、`fig17` 环境来流与出口接力）见 [`images/diagrams/`](images/diagrams/light/)，另有刀光带结构、像素管线、`rng_vfx` 种子派生、反例静态帧条等，都在 [图文指南](游戏特效指南.md) 对应章节里。

## 四个 Agent Skill

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/diagrams/dark/fig01-skill-flow.png">
  <img src="images/diagrams/light/fig01-skill-flow.png" alt="四个技能的流水与边界" width="100%">
</picture>

每个 `SKILL.md` ≤60 行、完全自包含（不引用技能目录以外的文件），细节放在各自的 `references/`：

| 顺序 | 技能 | 职责 | 自带 |
|---:|---|---|---|
| 1 | [`game-vfx-brief`](skills/game-vfx-brief/SKILL.md) | 按风格 S1–S9 × 类型 G1–G9 × 需要 N1–N15 定坐标，把形容词翻成时长、分层、元素色、红线自检和预算档 | 6 份参考 + [任务卡模板](skills/game-vfx-brief/templates/vfx-task-card.md) |
| 2 | [`game-vfx-add`](skills/game-vfx-add/SKILL.md) | 先找现成库，再接 `VFXDirector`（对象池、`hit` 事件、`rng_vfx`、三档、闪光限流），按收益分 6 步接入 | 8 份参考 + [`examples/threejs/`](skills/game-vfx-add/examples/threejs/)（与 [`code/threejs/`](code/threejs/) 逐字节一致） |
| 3 | [`game-vfx-budget`](skills/game-vfx-budget/SKILL.md) | low / med / high × 移动 / PC 预算、静态审计、10 级降档阶梯、运行时调速器 | 4 份参考 + `vfx_budget_check.py` |
| 4 | [`game-vfx-eval`](skills/game-vfx-eval/SKILL.md) | 录屏与运行时取证，V1–V8 五分制（AI 代评封顶 4.5、单样本封顶 3.5），P0 / P1 / P2 清单 | 4 份参考 + `vfx_probe.py` |

### 姊妹仓分工

<!-- BEGIN:sibling-repos -->
| 仓库 | 技能 | 只管这一段 |
|---|---|---|
| [`game-design-guide`](https://github.com/chaojijunquan/game-design-guide) | `game-design-brief` / `-loop` / `-balance` / `-review` | 好不好玩：立项、核心循环、数值与难度曲线、玩法评审 |
| [`game-dev-guide`](https://github.com/chaojijunquan/game-dev-guide) | `game-dev-principles`、`game-dev-process`、`game-action-*`、`game-turnbased-vfx` 等 17 个 | 各玩法系统怎么落地、2D 像素动作流派、发版与回归 |
| [`game-hit-feel-guide`](https://github.com/chaojijunquan/game-hit-feel-guide) | `game-hit-feel-brief` / `-add` / `-eval` | 一次命中的反馈：顿帧、震屏、闪白、音效、输入缓冲 |
| [`game-vfx-guide`](https://github.com/chaojijunquan/game-vfx-guide) | `game-vfx-brief` / `-add` / `-budget` / `-eval` | three.js 3D 特效 |
| [`game-ui-guide`](https://github.com/chaojijunquan/game-ui-guide) | `game-ui-brief` / `-layout` / `-add` / `-eval` | 界面与 HUD |
| `game-aesthetics-guide`（暂未公开） | `game-aesthetics-brief` / `-eval` / `-compare` / `-fix` / `-verdict` | 好不好看：截图诊断、比高下、改法 |
| [`game-painterly-chibi-3d-guide`](https://github.com/chaojijunquan/game-painterly-chibi-3d-guide) | `painterly-chibi-3d-brief` / `-add` / `-eval` | 只管 3D 绘本 Q 版一种画风 |
| [`game-playtest-guide`](https://github.com/chaojijunquan/game-playtest-guide) | `game-playtest-brief` / `-run` / `-eval` / `-gate` | 整局试玩、打分、平台放行 |
<!-- END:sibling-repos -->

最常见的转交：顿帧震屏闪白时序 → `game-hit-feel-add`（还在定方案时先用 `game-hit-feel-brief` 出打击感任务卡）；2D 像素刀光与流派招式 → `game-action-*`；回合制战斗特效（血迹、画面层级、群战顿帧预算）→ `game-turnbased-vfx`；UI 焦点框与动效 → `game-ui-add`；试玩总评里的特效与光敏项 → `game-playtest-eval`。

```bash
python skills/game-vfx-budget/scripts/vfx_budget_check.py --self-test
python skills/game-vfx-budget/scripts/vfx_budget_check.py --input demo/engine/demos/d1.budget.json
python skills/game-vfx-eval/scripts/vfx_probe.py --self-test
python skills/game-vfx-eval/scripts/vfx_probe.py images/gif02-slash-combo.gif
```

## 安装

### 方式 A：`npx skills`（已装 Node.js）

```bash
# 查看仓库提供的 4 个技能
npx skills add chaojijunquan/game-vfx-guide --list

# 全局复制安装全部 4 个技能（免交互，不建软链接）
npx skills add chaojijunquan/game-vfx-guide --skill '*' -a claude-code codex antigravity -g --copy -y
```

### 方式 B：一行脚本（不需要 Node，也不需要 git clone）

```powershell
# Windows PowerShell
irm https://raw.githubusercontent.com/chaojijunquan/game-vfx-guide/main/scripts/install_skills.ps1 | iex
```

```bash
# macOS / Linux
curl -fsSL https://raw.githubusercontent.com/chaojijunquan/game-vfx-guide/main/scripts/install_skills.sh | bash
```

脚本把 4 个技能复制到 `~/.claude/skills`、`~/.codex/skills`、`~/.agents/skills`、`~/.gemini/config/skills`、`~/.gemini/skills`、`~/.kimi-code/skills`、`~/.kimi/skills`、`~/.cursor/skills`、`~/.grok/skills`；在克隆下来的仓库里运行时直接用本地的 `skills/`（本地模式）。环境变量 `SKILL_REPO`、`SKILL_REF` 可以换仓库和分支。

## 目录

| 路径 | 内容 |
|---|---|
| [`游戏特效指南.md`](游戏特效指南.md) | 图文指南：解剖、任务卡、Director 架构、五步接入、预算、光敏、评分、选型、已知局限 |
| [`demo/vfx-lab.html`](demo/vfx-lab.html) | 交互实验室外壳；`demo/engine/` 是实验室逻辑与 D1–D13 示范，`demo/vendor/` 是离线第三方库 |
| [`code/threejs/`](code/threejs/) | `VFXDirector` 与面片流体引擎（`fluid/`）参考实现及 F01–F07 配方（单一真源，镜像到 `skills/game-vfx-add/examples/threejs/`） |
| [`skills/`](skills) | 4 个自包含 Agent Skill |
| `images/` | GIF、实验室截图、浅 / 深两套示意图 |
| `scripts/` | 一键安装脚本（PowerShell / Bash） |
| `tests/` | 引擎单测（Node 内置 test runner）与浏览器验收（Playwright 无头） |
| [`source-notes/`](source-notes/README.md) | 门禁、ADR、设计书、实测记录、贴图来源登记、出图脚本 |

## 本地验证与重新出图

```bash
pip install playwright pillow numpy opencv-python imageio-ffmpeg
python source-notes/verify_repo.py             # 编码 / 技能规格 / 代码同步 / 死链 / 视觉资产 / 协议 / 脚本自测 / 引擎单测
python source-notes/verify_repo.py --browser   # 另跑实验室浏览器验收（Playwright 无头，八个示范全量本机约 47 分钟，超时 90 分钟）
node --test tests/engine/*.test.mjs            # 只跑引擎单测
python source-notes/record_gifs.py             # 重录全部 GIF 与实验室截图（逐帧 seek，可复现；gif12 HUD 特写实时录）
python source-notes/render_diagrams.py         # 重渲浅 / 深两套示意图
```

## 协议

本仓库代码与文字采用 [MIT](LICENSE)。第三方库各自的协议原文在 `demo/vendor/<库名>/LICENSE`，选型与协议账见 [第三方选型与协议账](source-notes/research/third-party-ledger.md)；实验室贴图的来源登记在 [`asset-sources.md`](source-notes/asset-sources.md)。
