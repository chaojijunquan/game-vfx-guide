// D6 —— 预警法阵 → 陨石（N12 N3 N7 · S4 写实 · fire + earth）
// 配方：M12 预警法阵（code/threejs/recipes/M12-telegraph.js：SDF 法阵按弧长揭示、细线 >= 0.6 px 不足折成亮度、预警红外圈、倒计时前沿、光照预告）·
//       C13 陨石与冲击（C13-meteor.js：火团 + 火舌 + 烟迹 + 余烬 + 跟随光 → 冲击壳 r ∝ x^0.4、爆炸、贴地环（M13 画法）、焦坑熔缝（C09 布局）、碎石、扬尘、余烬）·
//       C01 冲击叠层 · C06 节拍表（recipes/meteor-core.js METEOR_BEATS）· K05 compute 击飞（K05-compute-knockback.js；只 high + WebGPU，否则 quarks 爆散）·
//       贴图复用 D1 的火团 / 火舌 / 爆炸 / 尘团 / 余烬（demo/assets/vfx-tex/，本示范没有新贴图）
// 节拍（设计书 §3.2 D6 行：spell-pack meteor { rise 0.5, call 1.5, sight 1.9, hit 3.3, land 4.6, end 8.4 } 压到 3.6 s；不是等比缩，sight → hit 保持 1.45 s）：
//   0 施放（rise）：法阵出场，预警红外圈两支笔往两边画，0.025 s 画过一半（读得出）→ 0.12 s 合拢（call），倒计时前沿从圆心往外推，法阵笔画画到 0.6 s →
//   0.15 s 陨石在天上出现（sight），越飞越快、越近越亮，火光把法阵和木桩照亮 → 1.6 s 砸下来（hit：hit 事件 role 'meteor'，顿帧 80 ms / 震屏 0.9 只发事件；
//   申请一次闪光）→ 冲击壳 0.6 s 按 x^0.4 扩到预警圈（2.0 m，范围 = 判定）、贴地环、爆炸转烟、熔缝冷却、碎石 / 碎屑落地（land 2.15 s）→ 3.6 s 结束（end）。
//   预警到命中 1.575 s（>= 1.4 s；N12 0.8–1.8 s）；命中后 2.0 s（N3 2–3.4 s）；总长 3.6 s、命中在 44%（N7 3.6–6.5 s、峰值约在一半）。每轮 4.0 s（3.6 s 演出 + 0.4 s 空档）。
// 落点：木桩身后 0.55 m（木桩站在预警圈里），每发用 hashSeed(seed, 'D6-land', 发数) 的独立流（rng_vfx）取 <= 0.4 m 的小偏移。
// 重复释放：?gap=秒（0.25–4）按这个间隔连放（量快节奏闪光用）；落点偏移放大到 0.6 m。
// 闪光（ART-D6-FIX P0-1，ART-D6-FIX2 改成配方里缺省接上）：法阵按 1 + 2 份申请时自动过闪光闸（meteor-core meteorFlashGate(director)，同一个 director
//   里所有施法者共用：任意 1.1 s 宽的窗里最多两段闪光 —— 法阵出场、命中 —— 放行的两发隔 > 2.0 s），过了闸才向 Director 申请（全给才放行）；
//   没过闸的直接暗画 / 哑火、不占 Director 的额度。只靠 Director 的 1 秒窗挡不住：它按「申请那一刻」记，冲击在 1.6 s 后才亮（返修前 high 正午近景实测 4 次 / 秒）。
// 机位：页面默认 mid（中景）；?cam=close 近景。
import { Vector3 } from 'three/webgpu';
import { loadAtlasSet } from '../../../code/threejs/atlas.js';
import { VfxRng, hashSeed } from '../../../code/threejs/rng.js';
import { telegraphDef } from '../../../code/threejs/recipes/M12-telegraph.js';
import { meteorDef, meteorImpactDef } from '../../../code/threejs/recipes/C13-meteor.js';
import { METEOR_BEATS, METEOR_FLIGHT, METEOR_FLASH_UNITS, meteorFlashGate, landingOffset, meteorGap, warnReadableAt } from '../../../code/threejs/recipes/meteor-core.js';

/** 贴图目录（不随技能包分发；来源登记见 source-notes/asset-sources.md）。 */
export const D6_ATLAS_BASE = new URL( '../../assets/vfx-tex/', import.meta.url ).href;
/** 一轮里的时刻（秒，从施放起）。 */
export const D6_TIMES = Object.freeze( { cast: 0, sight: METEOR_BEATS.sight, hit: METEOR_BEATS.hit, end: METEOR_BEATS.end, warn: warnReadableAt() } );
/** 落点：木桩身后 behind 米（施法者 → 木桩连线的左侧，离相机远一点），rng_vfx 小偏移半径 jitter（连放时 jitterGap）米。 */
export const D6_AIM = Object.freeze( { behind: 0.55, jitter: 0.4, jitterGap: 0.6 } );
/** 陨石起点相对落点：沿「中景 / 近景相机看过去的方向」退远 away、往屏幕左 side、往上 up（米；两种机位的偏航都是 38°）。 */
export const D6_SKY = METEOR_FLIGHT.start;
const CAM_YAW = 38 * Math.PI / 180;

export const D6 = {
	id: 'D6',
	name: '预警法阵 → 陨石',
	covers: 'N12 N3 N7',
	style: 'S4 写实（fire + earth）',
	recipes: 'M12 M13 C13 C01 C06 K05 + 贴图清单',
	cycle: 4.0,
	camera: 'mid',
	effectIds: { telegraph: [ 'sigil' ], meteor: [ 'meteor' ], impact: [ 'impact' ] },
	// 预算 JSON：法阵、陨石从本轮开始算，冲击从命中算；高亮都取整段峰值；整帧管线记在法阵组上（它从头在场）
	groupMeta: { telegraph: { start: 0, post: true, bright: 'all' }, meteor: { start: 0, post: false, bright: 'all' }, impact: { start: 'hit', post: false, bright: 'all' } },

	async preload( { tier } ) {

		await loadAtlasSet( D6_ATLAS_BASE, { tier } );

	},

	setup( { director, stage, once = false, query = null } ) {

		director.register( telegraphDef( { id: 'sigil' } ) );
		director.register( meteorImpactDef( { id: 'impact' } ) );
		director.register( meteorDef( { id: 'meteor', impact: 'impact' } ) );
		const gap = meteorGap( query && query.get( 'gap' ) );
		const period = gap || D6.cycle;
		const floorY = stage.floorY ?? 0;
		const target = stage.targetPos.clone();
		const fwd = new Vector3().subVectors( target, stage.attackerPos ).setY( 0 ).normalize();
		const right = new Vector3().crossVectors( fwd, new Vector3( 0, 1, 0 ) ).normalize();
		const base = target.clone().addScaledVector( right, - D6_AIM.behind ).setY( floorY );
		// 相机看过去的方向（水平）与屏幕右方向：mid / close 都是绕木桩偏航 38°
		const away = fwd.clone().multiplyScalar( Math.cos( CAM_YAW ) ).addScaledVector( right, - Math.sin( CAM_YAW ) ).normalize();
		const screenRight = new Vector3().crossVectors( away, new Vector3( 0, 1, 0 ) ).normalize();
		let casts = 0, nextAt = 0;
		const gate = meteorFlashGate( director ); // 按 director 共享（法阵出场时配方自动过闸；这里只在 reset 时清空）
		const pending = [];
		const log = [];
		const flashLog = []; // 第一轮（4.0 s 内）施放的各发放行的闪光（毫秒，相对该发的命中）
		const beginCast = ( d, at ) => {

			casts += 1;
			const rng = new VfxRng( hashSeed( d.seed, 'D6-land', casts ) );
			const off = landingOffset( () => rng.next(), gap ? D6_AIM.jitterGap : D6_AIM.jitter );
			const pos = base.clone().add( new Vector3( off[ 0 ], 0, off[ 1 ] ) );
			const from = pos.clone().addScaledVector( away, D6_SKY.away ).addScaledVector( screenRight, D6_SKY.side ).setY( floorY + D6_SKY.up );
			// 法阵按整招 1 + METEOR_FLASH_UNITS 份申请：配方先过闪光闸（缺省接 meteorFlashGate(director)），没过闸的整招暗画（法阵、陨石、冲击沿用 flash 0）
			const sigil = d.spawn( 'sigil', { position: pos, floorY, hitAt: METEOR_BEATS.hit, flashUnits: 1 + METEOR_FLASH_UNITS } );
			const si = sigil && sigil._inst;
			const c = { no: casts, at, pos, from, sigil, meteor: null };
			pending.push( c );
			log.push( { cast: casts, t: +at.toFixed( 4 ), offset: off.map( ( x ) => +x.toFixed( 4 ) ), gate: si ? ! si.gated : null, flash: si ? si.flash : null } );
			if ( log.length > 16 ) log.shift();

		};

		const hook = ( h, d ) => {

			while ( d.time + 1e-9 >= nextAt && ( ! once || nextAt < D6.cycle - 1e-9 ) ) {

				beginCast( d, nextAt );
				nextAt += period;
				if ( once && ! gap ) nextAt = Infinity;

			}

			for ( let i = pending.length - 1; i >= 0; i -- ) {

				const c = pending[ i ];
				if ( ! c.meteor && d.time + 1e-9 >= c.at + METEOR_BEATS.sight ) {

					c.meteor = d.spawn( 'meteor', { position: c.pos, from: c.from, flight: METEOR_FLIGHT.flight, floorY, telegraph: c.sigil } );
					pending.splice( i, 1 );

				}

			}

			// 放行的闪光（冲击实例沿用这一发的放行系数）：记第一轮的
			for ( const inst of d._all ) {

				if ( inst.def.id !== 'impact' || ! inst.slot || inst._d6Logged === inst.spawnIndex ) continue;
				inst._d6Logged = inst.spawnIndex;
				if ( d.time < D6.cycle && inst.flash > 0 ) flashLog.push( { t: +d.time.toFixed( 4 ), flash: inst.flash } );

			}

		};

		return {
			hook,
			reset() {

				casts = 0;
				nextAt = 0;
				gate.reset();
				pending.length = 0;
				log.length = 0;
				flashLog.length = 0;
				for ( const inst of director._all ) delete inst._d6Logged;

			},
			hitTime: METEOR_BEATS.hit,
			endTime: null,
			/** 预算 JSON 的闪光时刻：法阵组出场那一刻（0）；冲击组从命中算 → 每发命中那一刻（0），常规节奏一轮一发，连放时按第一轮放行的那几发（相对第一发命中）。
			 * 整招的额度在法阵出场时一次申请（1 + METEOR_FLASH_UNITS 份，全给才放行），陨石、冲击沿用；陨石那 2 份记在冲击组（亮在命中前后）。 */
			flashTimes( key ) {

				if ( key === 'telegraph' ) return [ 0 ]; // 法阵出场那一下（笔画画出来）
				if ( key !== 'impact' ) return [];
				if ( ! gap ) return [ 0 ];
				return flashLog.map( ( f ) => Math.round( ( f.t - METEOR_BEATS.hit ) * 1000 ) );

			},
			casts() {

				return casts;

			},
			note() {

				return gap ? `连放 · 每 ${gap.toFixed( 2 )} s 一发 · 已放 ${casts} 发` : `预警法阵 → 陨石 · 预警到命中 ${( METEOR_BEATS.hit - D6_TIMES.warn ).toFixed( 2 )} s`;

			},
			/** 检查用：施放记录、节拍、在场实例的状态。 */
			inspect() {

				const pick = ( id ) => director._all.filter( ( i ) => i.def.id === id && i.slot ).map( ( i ) => i.inspect() );
				return { gap, period, casts, landings: log.map( ( x ) => Object.assign( {}, x ) ), flashes: flashLog.map( ( x ) => Object.assign( {}, x ) ),
					times: Object.assign( {}, D6_TIMES ), base: base.toArray(), sigil: pick( 'sigil' ), meteor: pick( 'meteor' ), impact: pick( 'impact' ) };

			}
		};

	}
};
