---
name: game-vfx-brief
description: >-
  把「特效太花 / 不够炫 / 糊屏 / 没质感 / 卡」这类模糊要求，翻译成 three.js 3D 特效施工任务卡：
  特效分类 × 时间结构（预兆→起手→主体→冲击→余韵→消散）× 分层 × 读图 × 预算档。
  定方案用本技能；写代码归 game-vfx-add，定预算与审计归 game-vfx-budget，录屏取证打分归 game-vfx-eval；
  顿帧震屏闪白时序归 game-hit-feel-add，2D 像素刀光归 game-action-*，UI 动效归 game-ui-add。
---

# 3D 游戏特效需求翻译（施工中占位）

> 本文件是 P0 骨架占位，正文在 P3 阶段写入。

## 职责

把模糊的特效形容词翻译成一张带术语、数值、上限和验收标准的任务卡，交给 `game-vfx-add` 施工。

## 计划中的内容（P3）

- 特效分类：命中、投射物、范围、状态、环境
- 时间结构：预兆 → 起手 → 主体 → 冲击 → 余韵 → 消散
- 分层：核心、辉光、火花、烟、扭曲、贴花
- 读图：剪影、元素色语义
- 预算档：低 / 中 / 高（数值归 `game-vfx-budget`）

## 边界

- 写代码接入 → `game-vfx-add`
- 预算数值与静态审计 → `game-vfx-budget`
- 录屏取证与打分 → `game-vfx-eval`
- 顿帧、震屏、命中闪白的时序 → `game-hit-feel-add`
- 2D 像素刀光与流派招式参数 → `game-action-*`
- 回合制血迹与画面层级 → `game-turnbased-vfx`
- UI 动效 → `game-ui-add`
