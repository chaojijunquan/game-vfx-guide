// D1 —— 火球投射 + 命中（N2 N1 · S4 写实 · fire）
// 配方：C02 投射物三段 · C12 火转烟 · C01 冲击叠层 · K01 quarks 批 · M15 地面焦痕 · 瞬时光源（光池）
// 关键参数（设计书 §3.2 D1 行，出处 G2 §1.2 ultra Fireball / G2 §1.1 rollshade impact）：蓄力 0.7 s、平均 18 m/s；冲击叠层按 power 开关。
// 画面按 G6 美术标尺 §8.1 D1 行（ART-D1 返工，2026-12-09；各层取值的出处写在配方的具名常量上）：
//   蓄力    旋入的收拢轨迹 + 两道往掌心收的预兆火环（宽窄、半径被噪声推得不匀，断成几段），弹体先胀后收
//   飞行    先一冲再越飞越快；火焰本体（流动的火焰纹理、被撕开的迎风缘、偏前的泪滴形白热小芯、暗红破边）+ 火舌（3 条后弯）+
//           12 个递减光团尾 + 掉落火星 + 拖尾烟丝（拉伸面片：被尾流拉开、相互搭接，不是一串圆团）
//   命中    暖色星芒 → 小热核 + 8 道放射火花线 → 12 颗七色标火球团（朝来向一侧喷，不盖住目标）+ 5 次次级小爆 → 火星针 14 →
//           碎块 16 + 尘环 18（晚 30 ms，贴地推开；按场景环境光上色，头四成寿命被火照亮）→
//           3 道地面环（逐道晚 70 ms；一出来就是断开的几段弧，外沿不齐、宽窄起伏）→ 扭曲波（接法 c 且管线开 distortion 才画；实验室的 D1 管线没开）
//   焦痕    冲击那一刻裂纹白热 → 橙 → 红 → 冷成暗痕（焦黑底 + 三层裂纹贴花），留 3.2 s，末段被噪声啃掉
// 三档：high 软粒子 + 选择性 bloom；med 发射 × 0.6、bloom 半分辨率；low 发射 × 0.3、无软粒子、无 bloom（光晕加强改物体级发光）、
//       余烬预设不创建（tierMask）。火球团和尘环在 med / low 档补颗数（C01 的 tierGain），免得只剩三四团不成形。
//       low 档另外少画：放射火花线 8 → 5 道、地面环 3 → 1 道、光团尾 12 → 6 个。手机用 low 档（读数与对照见 d1.budget.json 的 _meta.tiers / mobile_tier）。
// 绘制：火球 5 个网格 + 3 批粒子 = 8 次；冲击 5 个网格 + 4 批 + 焦痕 4 个网格（+ 余烬 1 批，med / high）= 13 / 14 次。
// 期望读数（§3.2）：高亮峰值 <= 6%；闪光 <= 1 次 / 秒。
import { projectileDef } from '../../../code/threejs/recipes/C02-projectile.js';
import { impactDef, embersDef } from '../../../code/threejs/recipes/C01-impact.js';
import { scorchDef } from '../../../code/threejs/recipes/M15-ground-scorch.js';

export const D1 = {
	id: 'D1',
	name: '火球投射 + 命中',
	covers: 'N2 N1',
	style: 'S4 写实（fire）',
	recipes: 'C02 C01 C12 K01 M15 + 瞬时光源',
	cycle: 3.6, // 每 3.6 s 放一发（确定性：按模拟时间排程）
	effectIds: { fireball: [ 'fireball' ], impact: [ 'impact', 'scorch', 'embers' ] },

	setup( { director, stage, slots = null, once = false } ) {

		director.register( projectileDef( { id: 'fireball', impact: 'impact' } ) );
		director.register( impactDef() );
		director.register( scorchDef() );
		director.register( embersDef() );
		let casts = 0;
		const cast = ( d, from, to ) => {

			casts += 1;
			d.spawn( 'fireball', { from, to, power: 1, speed: 18, chargeTime: 0.7, shake: 0.5, hitStop: 0.05 } );

		};
		let nextAt = 0;
		let next = slots ? slots.map( ( s ) => s.delay ) : null;
		// 不传 slots 时与原来逐字同一条路径（确定性哈希不能变）
		const hook = slots ? ( h, d ) => {

			for ( let i = 0; i < slots.length; i ++ ) {

				if ( d.time + 1e-9 >= next[ i ] ) {

					cast( d, slots[ i ].origin, slots[ i ].target );
					next[ i ] = once ? Infinity : next[ i ] + D1.cycle;

				}

			}

		} : ( once ? ( h, d ) => {

			if ( d.time + 1e-9 >= nextAt ) {

				casts += 1;
				d.spawn( 'fireball', { from: stage.casterHand, to: stage.targetPoint, power: 1, speed: 18, chargeTime: 0.7, shake: 0.5, hitStop: 0.05 } );
				nextAt = Infinity;

			}

		} : ( h, d ) => {

			if ( d.time + 1e-9 >= nextAt ) {

				casts += 1;
				d.spawn( 'fireball', { from: stage.casterHand, to: stage.targetPoint, power: 1, speed: 18, chargeTime: 0.7, shake: 0.5, hitStop: 0.05 } );
				nextAt += D1.cycle;

			}

		} );

		const hitTime = 0.7 + stage.casterHand.distanceTo( stage.targetPoint ) / 18;
		return {
			hook,
			reset() {

				nextAt = 0;
				casts = 0;
				if ( slots ) next = slots.map( ( s ) => s.delay );

			},
			// 本次飞行的命中时刻（秒，相对本轮开始），预算 JSON 的 start_ms 用
			hitTime,
			// 不用 hitTime+2.6：顿帧把 ambient 时钟放到 0.05，理论时长会早于焦痕真正消失。
			// 取证终点由 lab.js 的 __vfx.measureEnd()（dissipation.js，所有示范共用）按活跃数归零量出。
			endTime: null,
			casts() {

				return casts;

			},
			spawnAt( { origin, target } ) {

				director.spawn( 'fireball', { from: origin, to: target, power: 1, speed: 18, chargeTime: 0.7, shake: 0.5, hitStop: 0.05 } );

			}
		};

	}
};
