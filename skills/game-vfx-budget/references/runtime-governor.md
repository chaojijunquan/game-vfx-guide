# 运行时调速器：按帧耗时自动升降档

本仓实现在 `code/threejs/governor.js`（`TierGovernor`，纯 JS、不依赖 three），由 `code/threejs/director.js` 的 `setTier('auto')` 接入。下面的数字与 `GOVERNOR_DEFAULTS` 逐值一致。
设计来源：rollshade 的 `quality:'auto'`（G2 §1.1）与 ultra-elements 的自动降档（G2 §1.2）。G2 指仓库 `source-notes/research/digests/G2-spells-slash.md`。

## 1 默认参数

| 键 | 值 | 含义 | 出处 |
|---|---|---|---|
| `budgetMs` | 1000 / 58 ≈ 17.24 | 帧预算 | rollshade |
| `emaAlpha` | 0.12 | 帧耗时指数滑动平均系数 | rollshade |
| `downRatio` / `downHoldS` | 1.2 / 1 s | EMA 持续 1 s 高于 1.2 倍预算（≈20.7 ms）降一档 | rollshade |
| `vsyncMs` / `vsyncMissFactor` | 1000 / 60 / 1.5 | 帧耗时 > 25 ms 记一次掉 vsync | ultra |
| `vsyncWindowS` / `vsyncMissRatio` | 2 s / 0.04 | 最近 2 s 掉 vsync 的帧超过 4% 降一档 | ultra |
| `vsyncMinWindowS` | 0.5 s | 窗口里攒够 0.5 s 的帧才按掉帧比例判 | 自定：防止开头一两帧就降 |
| `upRatio` / `upHoldS` | 1.05 / 3 s | EMA 持续 3 s 低于 1.05 倍预算（≈18.1 ms）升一档 | rollshade |
| `ignoreMs` | 250 | 单帧超过 250 ms 视为编译或切页签，不进 EMA、不进计时 | 自定 |
| `cooldownS` | 2 s | 每次换档后 2 s 内不再换 | 自定：防来回抖 |

- 1.05 到 1.2 倍之间是滞回带：两个计时都清零，不升不降。
- 档位只有 low / med / high 三个离散档。rollshade 的「每次 0.175 档」连续步长、ultra 的「渲染比例每次 −0.05」本仓没有实现。
- 已在最低档还要降、已在最高档还要升时，清掉计时，不重复报。

## 2 实测时序（2026-12-12，用默认参数喂恒定帧耗时，node 直接跑 `TierGovernor.sample`）

| 输入 | 结果 |
|---|---|
| 恒定 40 ms，从 high 起 | 0.52 s 降到 med（掉 vsync 判据，100%）；2.56 s 降到 low |
| 恒定 22 ms（1.28 倍预算，不算掉 vsync） | 1.01 s 降到 med（EMA 判据）；4.03 s 降到 low |
| 恒定 19 ms（1.1 倍，在滞回带内） | 不换档 |
| 恒定 16.7 ms，从 low 起 | 3.01 s 升到 med；8.02 s 升到 high |
| 平时 16.7 ms，每秒夹一个 300 ms 长帧 | 不换档（长帧被忽略） |

这就是 SKILL 第 5 步完成标准的来源：压到 40 ms 约 0.5 s 降一档，负载撤掉约 3 s 升一档。相邻两次换档之间至少隔冷却 2 s 加判断窗口。

## 3 接法

```js
const director = new VFXDirector( renderer, scene, camera, { tier: 'high' } );
director.setTier( 'auto' );            // 交给调速器；之后 tick(dt) 里按墙钟差采样
director.on( 'tier', ( { tier, auto, change } ) => {
	// change：{ from, to, reason }，手动切档时为 null
	rebuildPipeline( tier );           // low 关 bloom 与扰动；med bloom 半分辨率；high 全开
	renderer.setPixelRatio( Math.min( devicePixelRatio, { high: 2, med: 1.5, low: 1 }[ tier ] ) );
	hud.show( tier, change && change.reason );
} );
```

- 采样用墙钟（缺省 `performance.now()`，可用 `opts.clock` 换假时钟测试），不用 `tick(dt)` 的模拟 dt：游戏 2 倍速或慢动作时 dt 不等于真实帧耗时。
- Director 收到换档后做的事：改发射乘子（1 / 0.6 / 0.3）、只在 high 开软粒子、刀光带换细分段数、各实例 `onTier`、low 档掐掉色差脉冲。不重建批、不重编译。
- 宿主要在 `tier` 事件里自己做的事：换后处理管线、改 `pixelRatio`、重置读数峰值。本仓实验室的写法见 `demo/engine/lab.js` 第 245–262 行。
- 手动调 `setTier('low' | 'med' | 'high')` 会退出 auto。
- 需要可复现的录屏（固定 `?t=` 时刻）时不要开 auto：调速器看墙钟，结果不可复现。实验室遇到这种情况把 auto 锁成 high。

## 4 伪代码（换别的引擎时照抄逻辑）

```text
每帧 sample(ms):
  若 ms <= 0 或 ms > ignoreMs：返回
  ema = ema 为空 ? ms : ema + emaAlpha * (ms - ema)
  把 (ms, ms > vsyncMs * vsyncMissFactor) 压进 2 s 环形窗口
  若在冷却中：冷却 -= 本帧秒数，两个计时清零，返回
  over  = ema > budget * downRatio ? over + 本帧秒数 : 0
  under = ema < budget * upRatio   ? under + 本帧秒数 : 0
  若 over >= downHoldS：降一档
  否则若 窗口时长 >= vsyncMinWindowS 且 掉帧比例 > vsyncMissRatio：降一档
  否则若 under >= upHoldS：升一档
  换档后：冷却 = cooldownS，计时清零，窗口清空，发事件 { from, to, reason }
```

实现要点：窗口用定长 `Float64Array` 环形缓冲，每帧不分配。

## 5 与红线的关系

- 调速器只管性能，不管红线。闪光限流（任意 1 秒 ≤3 次、减闪模式强度封顶 0.15）和全屏提亮守卫（Δ 夹到 0.08，每秒 ≤3 次，减闪模式关闭）在 Director 里另有实现（`code/threejs/director-core.js` 的 `FlashLimiter`、`PulseGuard`），每一档都生效。
- 设计书提过「VFX 高亮屏占比超过 8% 时先压低优先级实例的强度」（plume `globalIntensity` 思路）。本仓调速器没有实现这一条；需要时在宿主里读实时高亮屏占比，自己压强度，不要借降档来压红线。

## 6 验收怎么做

1. 单测：给假时钟喂恒定帧耗时，断言第 2 节的时序（本仓见 `tests/engine/governor.test.mjs`）。
2. 实机：开 auto，用后台负载（或在帧循环里人为忙等）把帧压到 40 ms，看 HUD 在约 0.5 s 内降一档、原因写「掉 vsync」；撤掉负载约 3 s 回升。
3. 抽查：切页签回来（产生一个长帧）不换档。
