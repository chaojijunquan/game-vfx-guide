---
name: game-vfx-budget
description: >-
  给 three.js 3D 特效定 low / med / high 三档预算（单特效与全局粒子、overdraw、draw call、后处理 pass、贴图、GPU 帧耗时，分移动端和 PC），
  用零依赖脚本 vfx_budget_check.py 静态审计红线与超标，按 100% / 60% / 30% 降档阶梯和运行时调速器自动降档。
  定预算与审计用本技能；定方案归 game-vfx-brief，写代码归 game-vfx-add，录屏取证打分归 game-vfx-eval；
  顿帧震屏闪白时序归 game-hit-feel-add，2D 像素刀光与招式特效归 game-action-*，回合制战斗特效与群战顿帧预算归 game-turnbased-vfx，
  UI 动效归 game-ui-add，试玩总评里的特效与光敏项归 game-playtest-eval。
---

# 3D 游戏特效预算

目标：每个特效和整帧都有一张按平台、按档的上限表；审计脚本给出 PASS / FAIL / INCOMPLETE；超标按阶梯降档；运行时按帧耗时自动升降档。

## 按需读

- 上限表、红线、字段怎么填：[references/budget-tiers.md](references/budget-tiers.md)
- 超标后先砍什么：[references/degrade-ladder.md](references/degrade-ladder.md)
- 外部仓实测与本仓 D1–D8 及 D9–D13 流体实测：[references/perf-data.md](references/perf-data.md)
- 自动降档参数与接法：[references/runtime-governor.md](references/runtime-governor.md)
- 审计脚本：[scripts/vfx_budget_check.py](scripts/vfx_budget_check.py)，样例 [scripts/budget.example.json](scripts/budget.example.json)

## 步骤

1. **定平台和档**：`platform` 取 mobile / pc，`tier` 取设备实际跑的档（low / med / high）。拿不准设备时先按 high 写，运行时交给调速器。
   完成标准：JSON 头两个字段确定；手机跑 low 内容就填 mobile / low，不借 mobile / high 的宽上限。
2. **填预算 JSON**：数从实测来（Director 的 `stats()`、`footprint()`、`textures()`，eval 的高亮屏占比与闪光时刻），不估。三条红线字段必填，没有闪光写 `[]`。
   流体特效把 `_meta.fluid.rt_kb` 计入 `texture_kb`（≤ 85% 上限 3480 / 2600 / 1740 KB），核对每步 pass 合计 ≤ `stepPassBudget`（64 / 44 / 24）、显式 `grid` 的 CPU ms/步、`tier-off` 与名额满图集退路。
   完成标准：每个特效都有红线三字段和 `has_low_tier_fallback`；多个特效有闪光时都写 `start_ms`。
3. **跑审计**：先 `python scripts/vfx_budget_check.py --self-test`，再 `python scripts/vfx_budget_check.py --input budget.json`（要 `--input`，位置参数会退出 2）。
   完成标准：拿到结论和退出码。0 = PASS；1 = FAIL 或 INCOMPLETE；2 = 读取失败或参数错。
4. **超标按降档阶梯处理**：照 degrade-ladder 从省得多的手段往下用；降档缩尺寸或透明度，不放大补面积。
   完成标准：每条 P0 / P1 都对应一个具体手段，或写明为什么保留（只限 P1 / P2）。
5. **配运行时调速器**：照 runtime-governor 用默认参数，换档事件里同步改管线和 `pixelRatio`。
   完成标准：人为把帧压到 40 ms，约 0.5 s 降一档；撤掉负载，约 3 s 升一档；单个 300 ms 长帧不触发换档。
6. **复跑到 PASS**：改完重导 JSON 再跑。
   完成标准：退出码 0，P0 为 0，未测为 0；剩下的 P1 逐条写了处理或豁免理由（PASS 不代表没有 P1）。

## 硬护栏

- 红线三条不放宽：高亮屏占比 ≤10%、任意 1 秒闪光 ≤3 次、禁止全屏闪白。全屏弱提亮按「Δ<0.10、每秒 ≤3 次、减闪模式关闭」执行，脚本还不检查，由 game-vfx-eval 取证。
- P0 只能靠改特效消掉，不能靠改上限、删字段或改档位声明消掉；INCOMPLETE 不能当通过。
- 改上限要写出处（原文、实测或「自定」加理由）；平台默认值的起点是 technical-artist 的那张表（draw call 150 / 2000，粒子 200 / 1000，overdraw 3 / 5）。
- 脚本和样例不改；要改上限，在项目里另放一份上限表并在报告里写明差异。
- 施法零分配、零新增着色器程序、光源数量固定；切档不重编译着色器。
- 流体 overdraw 按 PC 4 / 3 / 2（移动 3 / 3 / 2）留余量，low 档优先用单张合并火烟材质替火+烟双层，并关闭独立折射/焦散层。

## 交回物

- 最终预算 JSON（含 `_meta` 写明数据来源、后端、机位、日期）。
- 审计报告：脚本 md 输出原文，加每条 P1 / P2 的处理或豁免理由。
- 降档配置：三档各开什么、关什么（发射乘子、tierMask、后处理、`pixelRatio` 上限）。
- 调速器参数：用默认值就写「默认」，改过的逐项写新值和理由。
