// D1 —— 火球投射 + 命中（N2 N1 · S4 写实 · fire）
// 配方：C02 投射物三段 · C12 火转烟 · C01 冲击叠层 · K01 quarks 批 · M15 地面焦痕 · 瞬时光源（光池）
// 关键参数（设计书 §3.2 D1 行，出处 G2 §1.2 ultra Fireball / G2 §1.1 rollshade impact）：
//   蓄力 0.7 s、飞行 18 m/s、火焰 600/s 寿命约 0.5 s、60% 寿命转烟、余烬 200/s；冲击叠层按 power 开关。
// 三档：high 软粒子 + 选择性 bloom；med 发射 × 0.6、bloom 半分辨率；low 发射 × 0.3、无软粒子、无 bloom（光晕加强改物体级发光）、
//       余烬预设不创建（tierMask）。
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
			endTime: null,
			measureDissipation() {

				const limit = director.steps + 60 * 30;
				let saw = false;
				while ( director.steps < limit ) {

					director.step();
					const n = director.kernel.activeCount;
					if ( n > 0 ) saw = true;
					if ( saw && n === 0 ) return { time: director.time, steps: director.steps, casts, active: 0, timeout: false };

				}
				return { time: director.time, steps: director.steps, casts, active: director.kernel.activeCount, timeout: true };

			},
			casts() {

				return casts;

			},
			spawnAt( { origin, target } ) {

				director.spawn( 'fireball', { from: origin, to: target, power: 1, speed: 18, chargeTime: 0.7, shake: 0.5, hitStop: 0.05 } );

			}
		};

	}
};
