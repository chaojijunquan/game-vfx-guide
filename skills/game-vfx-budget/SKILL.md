---
name: game-vfx-budget
description: >-
  给 three.js 3D 特效定低 / 中 / 高三档预算（粒子数、overdraw 层数、draw call、GPU 帧耗时、贴图内存、后处理 pass 数，分移动端与 PC），
  做零依赖静态审计，并在运行时按帧耗时自动降档。
  定预算与审计用本技能；定方案归 game-vfx-brief，写代码归 game-vfx-add，录屏取证打分归 game-vfx-eval；
  回合制群战顿帧预算归 game-turnbased-vfx。
---

# 3D 游戏特效预算（施工中占位）

> 本文件是 P0 骨架占位，正文在 P3 阶段写入；审计脚本在 P1 阶段放进 `scripts/`。

## 职责

给每个特效和全局场景定预算上限，审计超标项，并给出运行时降档规则。

## 计划中的内容（P1 / P3）

- 三档预算表：单特效与全局粒子数、overdraw 层数、draw call、GPU 帧耗时、贴图内存、后处理 pass 数
- 分平台：移动端 / PC
- 运行时降档：按帧耗时自动从高档降到中档、低档
- 静态审计脚本：零依赖，带 `--self-test`（P1 实现）

## 边界

- 方案与任务卡 → `game-vfx-brief`
- 写代码接入 → `game-vfx-add`
- 录屏取证与打分 → `game-vfx-eval`
- 回合制群战顿帧预算 → `game-turnbased-vfx`
- 通用性能剖析 → 交给项目自己的性能工具链
