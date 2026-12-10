// D1 —— 火球投射 + 命中（N2 N1 · S4 写实 · fire）
// 配方：C02b 贴图火球 · C01b 贴图冲击（含焦痕贴花）· K01 quarks 批 · 瞬时光源（光池）· 贴图清单 demo/assets/vfx-tex/（atlas.js 加载）
// 关键参数（设计书 §3.2 D1 行，出处 G2 §1.2 ultra Fireball / G2 §1.1 rollshade impact）：蓄力 0.7 s、平均 18 m/s。
// 画面（ART-TEX 阶段 2，2026-12-09：用贴图代替多层粒子与网格叠层；做法与读数见 source-notes/p2-notes.md「ART-TEX 阶段 2」）：
//   蓄力    旋入的收拢轨迹 + 掌心一团火（单帧火团，流动扭曲）先胀后收，火舌朝上舔
//   飞行    先一冲再越飞越快；火团头（单帧 + 流动扭曲 + 光晕）+ 火舌尾（流体烘焙的循环序列帧，转到尾巴方向并拉长）+ 拖尾烟丝（暗层）+ 掉落余烬 + 热浪扰动
//   命中    一张面片里：单帧火团（头半秒的细节，白热 → 降温 → 从暗处熄）交给烘焙的「爆炸转烟」序列帧（管运动），加径向辉光；
//           贴地尘团（单帧，横向推开、往上翻，按场景环境光上色）+ 余烬 + 火星针 + 冲击波扰动（环形面片）+ 瞬时光源
//   焦痕    一张贴地面片：焦痕 + 放射裂纹，冲击那一刻裂缝发烫 → 橙 → 红 → 冷成暗缝，留 3.2 s，末段被噪声啃掉
// 三档：贴图在加载时按档位取（high / med 大图 + 烘焙爆炸；low 小图、纯单帧爆炸、不画尘团）。high 软粒子 + 选择性 bloom；
//       med 发射 × 0.6、bloom 半分辨率；low 发射 × 0.3、无 bloom（光晕加强）、无扰动。运行中切档不换贴图。
//       手机用 low 档（读数与对照见 d1.budget.json 的 _meta.tiers / mobile_tier）。
// 绘制：火球 2 张面片 + 热浪 1 + 3 批粒子（收拢轨迹、烟丝、余烬）；冲击 2 张面片 + 冲击波 1 + 2 批粒子 + 焦痕 1。
// 期望读数（§3.2）：高亮峰值 <= 6%；闪光 <= 1 次 / 秒。
// 全程序化的旧画法（C02 / C01 / M15，不用贴图）还在，tests/browser/game.html 用它。
import { loadAtlasSet } from '../../../code/threejs/atlas.js';
import { projectileAtlasDef } from '../../../code/threejs/recipes/C02b-projectile-atlas.js';
import { impactAtlasDef, scorchDecalDef } from '../../../code/threejs/recipes/C01b-impact-atlas.js';

/** 贴图目录（不随技能包分发；来源登记见 source-notes/asset-sources.md）。 */
export const D1_ATLAS_BASE = new URL( '../../assets/vfx-tex/', import.meta.url ).href;

export const D1 = {
	id: 'D1',
	name: '火球投射 + 命中',
	covers: 'N2 N1',
	style: 'S4 写实（fire）',
	recipes: 'C02b C01b K01 + 贴图清单 + 瞬时光源',
	cycle: 3.6, // 每 3.6 s 放一发（确定性：按模拟时间排程）
	effectIds: { fireball: [ 'fireball' ], impact: [ 'impact', 'scorch' ] },

	/** setup 之前调：按档位加载贴图（档位在加载时定，运行中切档不换贴图）。 */
	async preload( { tier } ) {

		await loadAtlasSet( D1_ATLAS_BASE, { tier } );

	},

	setup( { director, stage, slots = null, once = false } ) {

		director.register( projectileAtlasDef( { id: 'fireball', impact: 'impact' } ) );
		director.register( impactAtlasDef() );
		director.register( scorchDecalDef() );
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
