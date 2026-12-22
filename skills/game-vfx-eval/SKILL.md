---
name: game-vfx-eval
description: >-
  评测 three.js 3D 特效：录屏查高亮屏占比、闪光次数、全屏闪白与过曝，读运行时 draw call 和帧耗时，按 V1–V8 打分出 P0 / P1 / P2 清单。改代码归 game-vfx-add，打击感评测归 game-hit-feel-eval。
  调预算归 game-vfx-budget，定方案归 game-vfx-brief，2D 像素特效归 game-action-*，回合制归 game-turnbased-vfx，好不好看归 game-aesthetics-eval，整局试玩打分归 game-playtest-eval。
---

# 3D 游戏特效评测

目标：先取证，再打分。结论只派给 game-vfx-add（改画法）或 game-vfx-budget（改预算、降档）。

下文的 `scripts/` `references/` `examples/` 都指本技能目录里的；命令在项目根目录跑，产物写进项目的 `out/`。

## 按需读

- [references/evidence-workflow.md](references/evidence-workflow.md)：录制规范与九种取证的做法、命令。
- [references/runtime-probe.md](references/runtime-probe.md)：运行时字段、来源、导出格式。
- [references/rubric-v1-v8.md](references/rubric-v1-v8.md)：V1–V8 锚点、封顶、P0 / P1 / P2 定级。
- [references/anti-pattern-gallery.md](references/anti-pattern-gallery.md)：AP01–AP17 反例（含 AP17 无重量霓虹爆炸）、认法、合规改写、静态扫描。
- [scripts/vfx_probe.py](scripts/vfx_probe.py)：录屏取证；先跑 `--self-test` 确认环境。

## 步骤

1. **录制**。60 fps；固定 WebGL2 后端（`?forceWebGL=1`）；暗场、正午各一段；另录 VFX 不触发的基线；要时加打击感 OFF（`?hitfeel=off`）和减闪（`?reduced=flash`）。这些网址开关只有源码仓的演示页认；自己的项目照 evidence-workflow 第 1 节的表备好同义入口。
   完成标准：至少 3 段素材，文件名带后端、档位、seed、背景。
2. **录屏取证**。`python scripts/vfx_probe.py rec.mp4 --out out/vfxprobe`；亮天空、白色 UI 用 `--roi` 排除；可疑时刻加 `--around <秒>`；加了这两个参数就另给一个 `--out` 目录。
   完成标准：拿到 summary.json、events.md、timeline.csv、拼图，并逐张看过拼图。
3. **运行时取证**。探针 JSON（存成 `out/probe.json`，再跑一次第 2 步的命令并加 `--stats out/probe.json`）、确定性双跑、生命周期四测、overdraw、首帧编译差、全屏弱提亮核对、刀光 UV 自检。
   流体特效必查 `?view=sim` 伪彩调试视图防遮丑、WebGPU/WebGL2 双后端对拍、出口切口（`exit_cut_metrics`）与接力连续性（`handoff_continuity`）、运行中换档与图集退路。
   完成标准：每项写「通过 / 不通过 / 未测」，未测不当通过。
4. **打分**。按 rubric 逐项给 1–5 分，每分附证据路径，再套封顶。
   完成标准：8 项都有分和证据，封顶已套用并写明原因。
5. **出清单**。每条写「现象 → 证据 → 改法 → 派给 add 或 budget」，命中反例写 AP 编号。
   完成标准：每个 P0 都有改法和接收技能。

## 硬护栏

- 没有证据不打分；该项写「未测」，总分按缺项另注。
- AI 代评总分封顶 4.5；只有一段录屏或一个 seed 时封顶 3.5。
- 任一红线 P0（高亮屏占比 >10%、1 秒闪光 >3 次、全屏闪白）时 V5 ≤1 分，总结论「不通过」。
- 全屏弱提亮只在 Δ<0.10、≤3 次/秒、减闪模式下关闭三条同时满足时允许；缺一条即按全屏闪白 P0。
- 脚本判定是「候选」，以拼图人工核对为准；脚本暂不支持的项照 evidence-workflow 的人工做法补。
- 反例只用静态帧条展示，不做成动图，不复播闪烁素材。
- 顿帧、震屏的时长和手感不在本技能评，转 game-hit-feel-eval。

## 交回

- summary.json、events.md、拼图路径；探针 JSON 与 `--stats` 统计。
- 运行时取证表（每项通过 / 不通过 / 未测 + 证据）。
- V1–V8 评分表（分数、证据、封顶说明）。
- P0 / P1 / P2 清单，每条带接收技能。
