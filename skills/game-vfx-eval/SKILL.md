---
name: game-vfx-eval
description: >-
  评测 three.js 3D 特效：先取证（浏览器内探针导出 renderer.info、帧耗时、在场粒子数，录屏分析高亮屏占比、每秒闪光次数、亮度 p95），
  再按 V1–V8 五分制打分（AI 封顶 4.5，单样本封顶 3.5），输出 P0 / P1 / P2 改进清单。
  取证打分用本技能；改代码归 game-vfx-add，调预算归 game-vfx-budget，定方案归 game-vfx-brief；
  试玩总评里的特效与光敏安全项归 game-playtest-eval，打击感 E1–E8 评测归 game-hit-feel-eval。
---

# 3D 游戏特效评测（施工中占位）

> 本文件是 P0 骨架占位，正文在 P3 阶段写入；取证脚本在 P1 阶段放进 `scripts/`。

## 职责

先取证、再打分，产出能直接派给 `game-vfx-add` 或 `game-vfx-budget` 的改进清单。

## 计划中的内容（P1 / P3）

- 浏览器内探针：`renderer.info`、帧耗时、在场粒子数，导出 JSON
- 录屏分析：高亮屏占比、每秒闪光次数、亮度 p95
- V1–V8 五分制评分卡：AI 代评封顶 4.5，单样本封顶 3.5
- P0 / P1 / P2 清单，转回 add 或 budget 修
- 取证脚本：带 `--self-test`（P1 实现）

## 边界

- 改代码 → `game-vfx-add`
- 调预算 → `game-vfx-budget`
- 定方案 → `game-vfx-brief`
- 试玩总评里的「特效与光敏安全」项 → `game-playtest-eval`
- 打击感 E1–E8 评测 → `game-hit-feel-eval`
