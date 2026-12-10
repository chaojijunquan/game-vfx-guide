// D2 —— 三连刀光（N5 N1 · S3 赛璐璐 · ice + light）
// 配方：T1 / T1+ 三层刀光带（code/threejs/recipes/T1-blade-slash.js：BladeRibbon × 3 + swingSampler）· M11 Smash · P02 色差脉冲 ·
//       K01 quarks 批（命中火花）· 瞬时光源（光池）· 贴图清单 demo/assets/vfx-tex/（slash_body / slash_glow / slash_edge，代码生成）
// 关键参数（设计书 §3.2 D2 行；出处 G2 §1.1 rollshade slash、G2 §1.7 XSXB-Slash、G4 §1.1 tslfx Smash）：
//   每一刀起手 0.12 s、挥砍 0.18 s、sweep 190°；三层 body 0.8 m / inner 0.5 m / gold 0.22 m（× √力量）；
//   拖尾寿命照 N5 模板的 trail 0.24 s：三刀 0.216 / 0.24 / 0.252 s（顿帧冻住的时间另算）；带头是收尖的（贴图里画的一道弧形前缘），两头都收成角；
//   终结击带 Smash（6 片不等边的冰蓝碎片，顺着刀的走向甩成扇面，0.5 s）和色差脉冲 0.4（0.12 s）；hit 事件的 role = first / link / final。
// 节奏（三刀不一样）：
//   first  轻快：斜劈（上后 → 下前），力量 0.8，刀尖半径 1.4 m；顿帧建议 40 ms
//   link   衔接：first 一收刀就起手，反手上撩（下前 → 上后），力量 1.0，半径 1.5 m；顿帧建议 12 ms（连击段 30%）
//   final  最重最大：先停一拍（0.06 s）再起手，正劈，力量 1.5（层宽 × 1.22），半径 1.74 m；顿帧建议 85 ms，Smash + 色差脉冲
//   三刀的挥砍平面各不相同（前两刀的平面分别往两边倾约 30°，第三刀立着），侧面和斜上方的机位都看得出是三个方向。
//   三次命中闪光实测在 0.17 / 0.43 / 0.85 s（含顿帧；相隔 0.27 s 和 0.42 s，任何 0.6 s 里最多 2 次；起手的剑尖星芒是很小的局部亮点，不计）。
// 三档：high / med 三层 + 选择性 bloom + 色差脉冲（med 贴图取小图、细分段数少、bloom 半分辨率、火花 × 0.6）；
//       low 只画 body 一层（不画 inner 柔光和 gold：三连时两刀交叠，多一层就过 low 档 overdraw 上限 3）、不发色差、无 bloom、火花 × 0.3。
// 舞台：近战站位（攻击者和目标脚距 2.5 m，lab.js 按示范的 melee 字段建）。刀是一把普通网格（不进特效引擎），位置每帧从配方写回的
//       pose 读（sync()，在渲染前调），只为看刀光是不是贴着刀走；真游戏里反过来 —— 把武器刀根 / 刀尖的位置经 sockets 传给配方。
// 期望读数（§3.2）：单次刀光弧屏占 <= 5%；三连 0.6 s 内闪光 <= 3 次。实测见 d2.budget.json 与 source-notes/p2-notes.md §11。
import { Group, Mesh, BoxGeometry, MeshStandardNodeMaterial, Vector3, Matrix4 } from 'three/webgpu';
import { loadAtlasSet } from '../../../code/threejs/atlas.js';
import { swingSampler } from '../../../code/threejs/ribbon.js';
import { bladeSlashDef, swingHit, SLASH } from '../../../code/threejs/recipes/T1-blade-slash.js';
import { smashDef } from '../../../code/threejs/recipes/M11-smash.js';

/** 贴图目录（不随技能包分发；来源登记见 source-notes/asset-sources.md）。 */
export const D2_ATLAS_BASE = new URL( '../../assets/vfx-tex/', import.meta.url ).href;

/**
 * 三刀的时间表与挥砍参数。at：相对本轮开始的秒数；normal / from / to：挥砍平面与起止角（0° 朝目标，角度绕 normal 按右手定则增加）；
 * radius 刀尖半径（米）；hit：命中点相对目标点的偏移（米）。
 */
export const D2_COMBO = Object.freeze( [
	{ role: 'first', at: 0, power: 0.8, radius: 1.4, normal: [ 0.14, - 0.58, 1 ], from: 118, to: - 72, hit: [ 0, 0.22, 0 ] },
	{ role: 'link', at: 0.3, power: 1.0, radius: 1.5, normal: [ - 0.12, 0.62, 1 ], from: - 78, to: 112, hit: [ 0, - 0.1, 0 ] },
	{ role: 'final', at: 0.66, power: 1.5, radius: 1.74, normal: [ 0, - 0.06, 1 ], from: 133, to: - 57, hit: [ 0.02, 0.08, 0 ] }
] );

const sstep = ( x ) => {

	const t = Math.min( 1, Math.max( 0, x ) );
	return t * t * ( 3 - 2 * t );

};

/** 一把示意用的刀（普通网格）：刀身沿局部 +x，长度按刀根到刀尖的距离缩放。 */
function makeSword() {

	// 刀身用偏暗、偏粗糙的钢色：亮面金属在某些角度会整条反白，看起来像刀光头上多出一根白条（第 10 版帧条里看到的）
	const blade = new Mesh( new BoxGeometry( 1, 0.06, 0.014 ), new MeshStandardNodeMaterial( { color: 0x77839a, roughness: 0.62, metalness: 0.25 } ) );
	blade.geometry.translate( 0.5, 0, 0 );
	const dark = new MeshStandardNodeMaterial( { color: 0x2a2622, roughness: 0.8, metalness: 0.1 } );
	const guard = new Mesh( new BoxGeometry( 0.03, 0.16, 0.05 ), dark );
	const grip = new Mesh( new BoxGeometry( 0.26, 0.04, 0.035 ), dark );
	grip.position.x = - 0.14;
	const g = new Group();
	g.add( blade, guard, grip );
	g.name = 'sword';
	g.userData.blade = blade;
	return g;

}

export const D2 = {
	id: 'D2',
	name: '三连刀光',
	covers: 'N5 N1',
	style: 'S3 赛璐璐（ice + light）',
	recipes: 'T1 T1+ M11 P02 K01 + 贴图清单 + 瞬时光源',
	cycle: 3.0, // 每 3 s 一套三连（确定性：按模拟时间排程）
	melee: true, // 舞台用近战站位（lab.js createStage 的 melee）
	post: { ca: true }, // 管线要开 P02 色差（low 档不开，lab.js pipelineOptions）
	effectIds: { combo: [ 'slash', 'smash' ] },
	// 预算 JSON 里这一组怎么记（lab.js budgetJson）：从本轮开始算、整帧管线记在它上面、高亮取整段峰值、闪光时刻用实测的 hit 时刻
	// instances：同一时刻最多两刀在场（一刀从起手到尾巴散完约 0.55 s，三刀相隔 0.3 / 0.36 s）—— 预算 JSON 的 draw_calls_max 按两个 slash 实例算
	groupMeta: { combo: { start: 0, post: true, bright: 'all', instances: { slash: 2 } } },

	/** setup 之前调：按档位加载贴图（档位在加载时定，运行中切档不换贴图）。 */
	async preload( { tier } ) {

		await loadAtlasSet( D2_ATLAS_BASE, { tier } );

	},

	setup( { director, stage, once = false } ) {

		director.register( bladeSlashDef( { id: 'slash', smash: 'smash' } ) );
		director.register( smashDef( { id: 'smash' } ) );
		// 挥砍圆心：持刀手往目标方向探一点、靠相机一侧（刀光从目标身前扫过，不埋进目标里）
		const center = new Vector3( stage.casterHand.x + 0.2, 1.5, stage.targetPoint.z + 0.42 );
		const swings = D2_COMBO.map( ( c ) => {

			const hitPoint = new Vector3( stage.targetPoint.x + c.hit[ 0 ], stage.targetPoint.y + c.hit[ 1 ], center.z + c.hit[ 2 ] );
			const sw = swingSampler( { center, normal: c.normal, zero: [ 1, 0, 0 ], from: c.from, to: c.to, windup: SLASH.windup, sweep: SLASH.sweep, recover: SLASH.recover,
				ease: SLASH.ease, windupBack: SLASH.windupBack } );
			const hit = swingHit( sw, hitPoint, SLASH );
			return { c, sw, hitPoint, hitAt: hit ? c.at + hit.t : null, pose: { root: new Vector3(), tip: new Vector3(), phase: '' } };

		} );
		// 刀：待机姿势 = 第一刀起手开始时的位置
		const sword = makeSword();
		stage.scene.add( sword );
		const rest = { root: new Vector3(), tip: new Vector3() };
		swings[ 0 ].sw.sample( 0, D2_COMBO[ 0 ].radius * 0.3, D2_COMBO[ 0 ].radius, rest.root, rest.tip );
		const cur = { root: rest.root.clone(), tip: rest.tip.clone() }; // 刀现在的位置
		const held = { root: rest.root.clone(), tip: rest.tip.clone() }; // 这一刀起手那一刻刀在哪（往这一刀的姿势过渡用）
		const _x = new Vector3(), _y = new Vector3(), _z = new Vector3(), _m = new Matrix4();
		let casts = 0, cycleAt = 0, next = 0, active = - 1, spawnedAt = 0, hits = [];
		const lastHits = []; // 最近一套完整三连的命中时刻（相对本轮开始，秒）

		const placeSword = ( k ) => {

			_x.subVectors( cur.tip, cur.root );
			const len = _x.length() || 1;
			_x.divideScalar( len );
			const n = k >= 0 ? D2_COMBO[ k ].normal : D2_COMBO[ 0 ].normal;
			_z.set( n[ 0 ], n[ 1 ], n[ 2 ] ).normalize();
			_y.crossVectors( _z, _x ).normalize();
			_z.crossVectors( _x, _y );
			sword.quaternion.setFromRotationMatrix( _m.makeBasis( _x, _y, _z ) );
			sword.position.copy( cur.root );
			sword.userData.blade.scale.x = len;

		};

		const spawn = ( d, k ) => {

			const s = swings[ k ], c = s.c;
			active = k;
			spawnedAt = d.time;
			held.root.copy( cur.root );
			held.tip.copy( cur.tip );
			const handle = d.spawn( 'slash', { center, normal: c.normal, zero: [ 1, 0, 0 ], from: c.from, to: c.to, radius: c.radius, role: c.role, power: c.power, index: k,
				hitPoint: s.hitPoint, pose: s.pose } );
			handle.on( 'hit', ( e ) => {

				hits.push( +( e.t - cycleAt ).toFixed( 4 ) );
				if ( k === swings.length - 1 ) {

					lastHits.length = 0;
					lastHits.push( ...hits );

				}

			} );

		};

		const hook = ( h, d ) => {

			if ( next >= swings.length && ! once && d.time + 1e-9 >= cycleAt + D2.cycle ) {

				cycleAt += D2.cycle;
				next = 0;

			}

			if ( next < swings.length && d.time + 1e-9 >= cycleAt + swings[ next ].c.at ) {

				if ( next === 0 ) {

					casts += 1;
					hits = [];

				}

				spawn( d, next );
				next += 1;

			}

		};

		placeSword( - 1 );
		return {
			hook,
			/** 渲染前调（lab.js）：按配方这一步写回的 pose 摆刀。起手段从上一刀收住的位置滑到这一刀的姿势；全部打完后回待机姿势。 */
			sync() {

				const t = director.time;
				if ( active >= 0 ) {

					const s = swings[ active ], k = sstep( ( t - spawnedAt ) / SLASH.windup );
					const endAt = spawnedAt + SLASH.windup + SLASH.sweep + SLASH.recover + 0.25;
					const back = active === swings.length - 1 ? sstep( ( t - endAt ) / 0.4 ) : 0; // 最后一刀之后回待机
					cur.root.lerpVectors( held.root, s.pose.root, k ).lerp( rest.root, back );
					cur.tip.lerpVectors( held.tip, s.pose.tip, k ).lerp( rest.tip, back );

				} else {

					cur.root.copy( rest.root );
					cur.tip.copy( rest.tip );

				}

				placeSword( active );

			},
			reset() {

				casts = 0;
				cycleAt = 0;
				next = 0;
				active = - 1;
				hits = [];
				cur.root.copy( rest.root );
				cur.tip.copy( rest.tip );
				placeSword( - 1 );

			},
			// 终结击的命中时刻（秒，相对本轮开始；不含前两刀顿帧挪后的量）
			hitTime: swings[ swings.length - 1 ].hitAt,
			/** 三刀按参数算出的命中时刻（没有顿帧时）。 */
			hitTimes: swings.map( ( s ) => s.hitAt ),
			/** 预算 JSON 的闪光时刻：最近一套完整三连里实测的 hit 事件时刻（毫秒，相对本轮开始）；还没打完一套时用按参数算的。 */
			flashTimes() {

				const src = lastHits.length === swings.length ? lastHits : swings.map( ( s ) => s.hitAt ).filter( ( v ) => v !== null );
				return src.map( ( v ) => Math.round( v * 1000 ) );

			},
			endTime: null,
			casts() {

				return casts;

			}
		};

	}
};
