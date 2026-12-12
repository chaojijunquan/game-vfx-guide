// D4 —— 护盾受击（N11 · S6 霓虹 · arcane 元素）
// 配方：M03 护盾（code/threejs/recipes/M03-shield.js：受击环形缓冲 6 槽 · 菲涅尔边 · 六角网格能量流 · 出场 outBack · 收场碎成 70 片）·
//       C07 格挡命中（C07-parry.js：普通 / 精防两档；星芒 + 闪光圈 + 瞬时光 + 火花，精防另有拖尾丝、暗火花、碎屑、热浪）·
//       贴图清单 demo/assets/vfx-tex/（tiles 能量流；ash_flakes 碎屑形状）
// 关键参数（设计书 §3.2 D4 行；出处 G2 §1.1 rollshade shield、§1.7 XSXB parry）：受击环形缓冲 6 槽、0.3 s outBack、碎 70 片；
//   顿帧 65 / 85 ms（只发事件）、火花 70 / 105；精防加拖尾丝、暗火花、碎屑、热浪（设计书的「暗烟」由暗火花承担，墨烟不做）；
//   热浪只 high，拖尾丝和碎屑 med 及以上。
//   N11 模板：格挡 1.0–1.1 s（一次格挡的实例 1.05 s 回收）、两档、护盾用受击环形缓冲。期望读数：高亮峰值 <= 8%。
// 被护住的对象：场景里现有的木桩（dark / noon；scene 背景是靶子胶囊），护盾按它的包围盒定椭球（rollshade 口径），命中点落在椭球面上。
// 节奏（每轮 4.4 s）：0 护盾出场（0.3 s outBack、0.35 s 从下往上显形）→ 0.55 s 起每 0.4 s 挡一下、共 6 下（命中点由 rng_vfx 抽：
//   攻击者那一侧、偏向相机、和前两下至少隔 35°）→ 3.15 s 收场（过载闪 0.22 s 后碎成 70 片，碎裂光点飘散到约 4.3 s）→ 下一轮。
//   1 秒滑窗里闪光最多 3 次（0.4 s 一下；碎裂那一下和最后一击隔 0.82 s）；同时在场最多 4 个实例（护盾 + 3 次格挡）。
// 档位：?grade=normal|perfect（缺省 normal），键盘 N / P 切换（从下一击起生效）；?volley=1 连挡（6 下挤在 0.6 s 里，6 个槽同时在播，
//   只用来看环形缓冲；1 秒里第 4 下起闪光被 Director 限流掉、热浪也不出，护盾上的白热、结晶跟着放行系数也不出（ART-D4-FIX4），
//   前 3 下的热浪同时在场时按个数分摊幅度；同时在场实例会超过 4 个，不进预算）。被限流的那几击火花、电弧碎光、拖尾丝、正午的宽带网格线
//   与衬底也不出，震屏、顿帧建议值给 0（ART-D4-FIX5）。?vgap=秒 按这个间隔从 0.55 s 起排 6 下（量各种连挡节奏的闪光用，见 d4Gap）。
// 机位：页面默认 mid（中景）；?cam=close 近景。
import { Vector3 } from 'three/webgpu';
import { loadAtlasSet } from '../../../code/threejs/atlas.js';
import { VfxRng, hashSeed } from '../../../code/threejs/rng.js';
import { shieldDef, shieldOf, pickHitDir, SHIELD } from '../../../code/threejs/recipes/M03-shield.js';
import { parryDef, parryGrade, PARRY } from '../../../code/threejs/recipes/C07-parry.js';

/** 贴图目录（不随技能包分发；来源登记见 source-notes/asset-sources.md）。 */
export const D4_ATLAS_BASE = new URL( '../../assets/vfx-tex/', import.meta.url ).href;
/** 一轮里的时刻（秒）：护盾出场、6 次格挡、收场（stop）；volley = ?volley=1 的连挡时刻。 */
export const D4_TIMES = Object.freeze( {
	shield: 0,
	hits: Object.freeze( [ 0.55, 0.95, 1.35, 1.75, 2.15, 2.55 ] ),
	volley: Object.freeze( [ 0.55, 0.65, 0.75, 0.85, 0.95, 1.05 ] ),
	stop: 3.15
} );
/** 命中点抽样：方位在「攻击者方向往相机偏 bias」左右 spread 弧度内，仰角 elev，和前两下至少隔 minSep。 */
export const D4_AIM = Object.freeze( { bias: 0.45, spread: 0.85, elev: Object.freeze( [ - 0.12, 0.62 ] ), minSep: 0.6 } );

const STEP = 1 / 60;

/**
 * ?vgap=秒：6 下格挡按这个间隔从 0.55 s 起排开（ART-D4-FIX5，用来量各种连挡节奏的闪光；0.1 = ?volley=1，0.4 = 常规节奏）。
 * 夹到 [0.05, 0.5]（第 6 下落在 3.15 s 收场之前）；没给、给的不是正数 → 0（不改原行为，用 ?volley= 或常规节奏）。
 */
export function d4Gap( v ) {

	const x = v === null || v === undefined || v === '' ? NaN : Number( v );
	return Number.isFinite( x ) && x > 0 ? Math.min( 0.5, Math.max( 0.05, x ) ) : 0;

}

export const D4 = {
	id: 'D4',
	name: '护盾受击',
	covers: 'N11',
	style: 'S6 霓虹（arcane）',
	recipes: 'M03 C07 + 贴图清单 + 受击环形缓冲',
	cycle: 4.4,
	camera: 'mid', // 页面默认机位（没给 ?cam= 时；lab.js 套用后仍报告为默认机位）
	effectIds: { block: [ 'parry' ], shield: [ 'shield' ] },
	// 预算 JSON：两组都从本轮开始算、高亮取整段峰值；整帧管线记在护盾组上；格挡同时在场最多 3 个（0.4 s 一下、每个 1.05 s）
	groupMeta: { block: { start: 0, post: false, bright: 'all', instances: { parry: 3 } }, shield: { start: 0, post: true, bright: 'all' } },

	async preload( { tier } ) {

		await loadAtlasSet( D4_ATLAS_BASE, { tier } );

	},

	setup( { director, stage, once = false, query = null } ) {

		director.register( shieldDef( { id: 'shield' } ) );
		director.register( parryDef( { id: 'parry' } ) );
		const subject = stage.scene.getObjectByName( 'dummy' ) || stage.scene.getObjectByName( 'target' );
		const volley = !! ( query && query.get( 'volley' ) === '1' );
		const vgap = d4Gap( query && query.get( 'vgap' ) );
		const times = vgap ? D4_TIMES.hits.map( ( _, k ) => +( D4_TIMES.hits[ 0 ] + k * vgap ).toFixed( 4 ) ) : volley ? D4_TIMES.volley : D4_TIMES.hits;
		let grade = parryGrade( query && query.get( 'grade' ) );
		// 攻击者在哪边：方位朝攻击者、往相机偏一点（命中点落在看得见的那半边）
		const toward = () => {

			const c = subject ? subject.getWorldPosition( new Vector3() ) : stage.targetPos.clone();
			const a = new Vector3().subVectors( stage.attackerPos, c ).setY( 0 ).normalize();
			const k = new Vector3().subVectors( stage.camera.position, c ).setY( 0 ).normalize();
			const d = a.multiplyScalar( 1 - D4_AIM.bias ).addScaledVector( k, D4_AIM.bias ).normalize();
			return [ d.x, d.z ];

		};

		let casts = 0, cycleAt = 0, cycleNo = 0, shieldH = null, next = 0, stopped = false, rng = null, recent = [];
		const log = { hits: [], break: null };
		const firstCycle = { block: [], shield: [] }; // 第一轮放行的闪光时刻（毫秒，相对本轮开始；预算 JSON 的 flash_times_ms）
		const beginCycle = ( d ) => {

			cycleNo += 1;
			shieldH = null;
			next = 0;
			stopped = false;
			recent = [];
			rng = new VfxRng( hashSeed( d.seed, 'D4-hits', cycleNo ) );

		};

		const hook = ( h, d ) => {

			if ( rng === null ) beginCycle( d );
			if ( ! once && d.time + 1e-9 >= cycleAt + D4.cycle ) {

				cycleAt += D4.cycle;
				beginCycle( d );

			}

			const local = d.time - cycleAt;
			if ( shieldH === null && local + 1e-9 >= D4_TIMES.shield ) {

				casts += 1;
				shieldH = d.spawn( 'shield', { target: subject, floorY: stage.floorY ?? 0 } );

			}

			const sh = shieldOf( shieldH );
			while ( sh && next < times.length && local + 1e-9 >= times[ next ] ) {

				const dir = pickHitDir( rng, { toward: toward(), spread: D4_AIM.spread, elev: D4_AIM.elev, avoid: recent, minSep: D4_AIM.minSep } );
				recent = [ dir, ...recent ].slice( 0, 2 );
				const point = sh.pointAt( dir );
				// 来袭方向：从攻击者那一侧（盾外 5 m、略高）打到命中点
				const tw = toward();
				const src = sh.center.clone().add( new Vector3( tw[ 0 ] * 5, 0.4, tw[ 1 ] * 5 ) );
				const inc = new Vector3().subVectors( point, src ).normalize();
				d.spawn( 'parry', { shield: shieldH, point, dir: inc, grade, index: next } );
				const imp = sh.impacts[ sh.impacts.length - 1 ];
				const rec = { cycle: cycleNo, index: next, t: +( local ).toFixed( 4 ), grade, slot: imp ? imp.slot : - 1, flash: imp ? imp.flash : 0, dir, point: point.toArray() };
				log.hits.push( rec );
				if ( log.hits.length > 24 ) log.hits.shift();
				if ( cycleNo === 1 && rec.flash > 0 ) firstCycle.block.push( Math.round( local * 1000 ) );
				next += 1;

			}

			if ( sh && ! stopped && local + 1e-9 >= D4_TIMES.stop ) {

				stopped = true;
				shieldH.stop();

			}

			// 碎裂那一下的闪光（护盾 stop 后过载 0.22 s 才碎）
			if ( sh && sh.broke && ( ! log.break || log.break.cycle !== cycleNo ) ) {

				log.break = { cycle: cycleNo, t: +( sh.breakTime - cycleAt ).toFixed( 4 ), flash: sh.flash, shards: sh.layout.length };
				if ( cycleNo === 1 && sh.flash > 0 ) firstCycle.shield.push( Math.round( ( sh.breakTime - cycleAt ) * 1000 ) );

			}

		};

		return {
			hook,
			reset() {

				casts = 0;
				cycleAt = 0;
				cycleNo = 0;
				rng = null;
				shieldH = null;
				next = 0;
				stopped = false;
				recent = [];
				log.hits.length = 0;
				log.break = null;
				firstCycle.block.length = 0;
				firstCycle.shield.length = 0;

			},
			hitTime: times[ 0 ],
			endTime: null,
			/** 预算 JSON 的闪光时刻（毫秒，相对本轮开始）：第一轮实际放行的（格挡每下、护盾碎裂那一下）。 */
			flashTimes( key ) {

				return ( firstCycle[ key ] || [] ).slice();

			},
			casts() {

				return casts;

			},
			/** N / P 切换格挡档（从下一击起生效）。返回 true = 吃掉了这个键。 */
			onKey( code ) {

				if ( code === 'KeyN' || code === 'KeyP' ) {

					grade = code === 'KeyP' ? 'perfect' : 'normal';
					return true;

				}

				return false;

			},
			note() {

				return `格挡 ${grade === 'perfect' ? '精防' : '普通'}（N / P 切换）${vgap ? ` · 间隔 ${vgap} s` : volley ? ' · 连挡' : ''}`;

			},
			/** 检查用：档位、最近的命中记录（槽号、放行的闪光）、碎裂、护盾当前状态。 */
			inspect() {

				const sh = shieldOf( shieldH );
				return {
					grade, volley, vgap, cycle: cycleNo, cycleAt, hits: log.hits.map( ( x ) => Object.assign( {}, x ) ), break: log.break && Object.assign( {}, log.break ),
					flashTimes: { block: firstCycle.block.slice(), shield: firstCycle.shield.slice() },
					shield: sh ? sh.inspect() : null, times: Array.from( times ), stop: D4_TIMES.stop, step: STEP,
					parry: { duration: PARRY.duration, grades: PARRY.grades }, slots: SHIELD.slots
				};

			}
		};

	}
};
