// D5 —— 落地冲击波（N3 N13 N1 · S2 卡通 · earth）
// 配方：M13 地面冲击环（code/threejs/recipes/M13-ground-slam.js：半径 t^0.5、0.42 s、粗细 easeOutCubic 收）·
//       P04 屏幕冲击波（TSL 自写，移植 pmndrs ShockWaveEffect：amplitude 0.05、waveSize 0.2，波心跟着环前沿走、逐像素防折叠；并进 post.js 的输出 shader，三档都开，
//           波源登记在 recipes/P04-screen-wave.js）· C09 地裂（4–7 条递归分叉、揭示 0.22 s、淡出 2.8 s）· M15 地面反应场（凹坑、落尘，N13）·
//       K01 扬尘 / 砂砾（toon_dust 图集，代码生成；low 档不出扬尘）+ 一次绘制的碎石
// 期望读数（设计书 §3.2 D5 行）：闪光 0（不申请 requestFlash）；扭曲幅度 <= 0.06（冲击波推开画面的最大偏移，屏高单位；实测见 tests/browser/d5_wave_probe.py）。
// 节奏（每轮 4.1 s）：0.30 s 实例出场（落点阴影收拢 0.24 s）→ 0.54 s 落地（hit 事件 role 'slam'，顿帧 70 ms / 震屏 0.55 只发事件）：
//   环 0.42 s 扩到 2.5 m、尘冠 0.48 s、冲击波和环同寿命 0.42 s、地裂 0.22 s 揭示 → 碎石 1–1.55 s、扬尘 0.8–1.75 s → 地裂停 0.34 s 后 2.8 s 淡出 → 3.9 s 回收。
// 落点：木桩侧面 0.95 m（施法者 → 木桩连线的左侧，默认中景 / 近景都看得到落点；近景视野下沿只到木桩脚下）的地面上，
//   每轮用 hashSeed(seed, 'D5-land', 轮次) 的独立流（rng_vfx）取 <= 0.35 m 的小偏移。
// 机位：页面默认 mid（中景）；?cam=close 近景。
import { Vector3 } from 'three/webgpu';
import { loadAtlasSet } from '../../../code/threejs/atlas.js';
import { VfxRng, hashSeed } from '../../../code/threejs/rng.js';
import { groundSlamDef, landingOffset, SLAM, waveMaxOffset } from '../../../code/threejs/recipes/M13-ground-slam.js';

/** 贴图目录（不随技能包分发；来源登记见 source-notes/asset-sources.md）。 */
export const D5_ATLAS_BASE = new URL( '../../assets/vfx-tex/', import.meta.url ).href;
/** 一轮里的时刻（秒）：实例出场、落地。 */
export const D5_TIMES = Object.freeze( { spawn: 0.3, land: 0.3 + SLAM.lead } );
/** 落点：木桩左侧 side 米、往前（远离施法者）ahead 米，rng_vfx 小偏移半径 jitter 米。 */
export const D5_AIM = Object.freeze( { side: 0.95, ahead: 0.1, jitter: 0.35 } );

const STEP = 1 / 60;

export const D5 = {
	id: 'D5',
	name: '落地冲击波',
	covers: 'N3 N13 N1',
	style: 'S2 卡通（earth）',
	recipes: 'M13 P04 C09 M15 K01 + 贴图清单',
	cycle: 4.1,
	camera: 'mid',
	post: { screenWave: true }, // P04：并进输出 shader，三档都开（lab.js pipelineOptions）
	effectIds: { slam: [ 'slam' ] },
	groupMeta: { slam: { start: 0, post: true, bright: 'all' } },

	async preload( { tier } ) {

		await loadAtlasSet( D5_ATLAS_BASE, { tier } );

	},

	setup( { director, stage, once = false } ) {

		director.register( groundSlamDef( { id: 'slam' } ) );
		const target = stage.targetPos.clone();
		const fwd = new Vector3().subVectors( target, stage.attackerPos ).setY( 0 ).normalize();
		const right = new Vector3().crossVectors( fwd, new Vector3( 0, 1, 0 ) ).normalize();
		const base = target.clone().addScaledVector( right, - D5_AIM.side ).addScaledVector( fwd, D5_AIM.ahead ).setY( stage.floorY ?? 0 );
		let casts = 0, cycleAt = 0, cycleNo = 0, handle = null, spawned = false, wavePeak = 0;
		const log = [];
		const beginCycle = () => {

			cycleNo += 1;
			spawned = false;

		};

		const hook = ( h, d ) => {

			if ( cycleNo === 0 ) beginCycle();
			if ( ! once && d.time + 1e-9 >= cycleAt + D5.cycle ) {

				cycleAt += D5.cycle;
				beginCycle();

			}

			const local = d.time - cycleAt;
			if ( ! spawned && local + 1e-9 >= D5_TIMES.spawn ) {

				spawned = true;
				casts += 1;
				const rng = new VfxRng( hashSeed( d.seed, 'D5-land', cycleNo ) );
				const offset = landingOffset( () => rng.next(), D5_AIM.jitter );
				handle = d.spawn( 'slam', { position: base, floorY: stage.floorY ?? 0, offset } );
				log.push( { cycle: cycleNo, t: +local.toFixed( 4 ), offset: offset.map( ( x ) => +x.toFixed( 4 ) ) } );
				if ( log.length > 8 ) log.shift();

			}

			// 冲击波读数（屏高单位）：在场的落地实例各自记的峰值取最大
			for ( const i of d._all ) if ( i.def.id === 'slam' && i.slot && i.wavePeak > wavePeak ) wavePeak = i.wavePeak;

		};

		return {
			hook,
			reset() {

				casts = 0;
				cycleAt = 0;
				cycleNo = 0;
				handle = null;
				spawned = false;
				wavePeak = 0;
				log.length = 0;

			},
			hitTime: D5_TIMES.land,
			endTime: null,
			/** 预算 JSON 的闪光时刻：D5 没有闪光（设计书：闪光 0）。 */
			flashTimes() {

				return [];

			},
			casts() {

				return casts;

			},
			note() {

				return `落地冲击波 · 冲击波峰值 ${wavePeak.toFixed( 3 )}（上限 0.06）`;

			},
			/** 检查用：落点记录、冲击波峰值（屏高单位）、在场实例的状态。 */
			inspect() {

				const insts = director._all.filter( ( i ) => i.def.id === 'slam' && i.slot ).map( ( i ) => i.inspect() );
				return { cycle: cycleNo, cycleAt, landings: log.map( ( x ) => Object.assign( {}, x ) ), wavePeak: +wavePeak.toFixed( 5 ),
					waveMax: +waveMaxOffset().toFixed( 5 ), times: Object.assign( {}, D5_TIMES ), base: base.toArray(), step: STEP, slam: insts };

			}
		};

	}
};
