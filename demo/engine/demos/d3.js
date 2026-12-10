// D3 —— 溶解消失（N9 · S8 暗黑 · dark 元素）
// 配方：M01 溶解（code/threejs/recipes/M01-dissolve.js：dissolveMaterial 角色材质 + dissolveDef 特效：边缘发光壳 · 余烬 · 灰烬 · 魂烟 · 前沿光源）·
//       K07 事件链（粒子从「此刻正在边缘带里」的表面点出生：BandEmitter）· P12 常驻暗角 0.4（post.js vignette）· P01S 选择性 bloom ·
//       贴图清单 demo/assets/vfx-tex/（dissolve_noise / ash_flakes，dissolve.py 代码生成）
// 关键参数（设计书 §3.2 D3 行；出处 G2 §1.1 rollshade dissolve）：1.6 s 从头往下溶解；边缘自发光宽 0.06；常驻暗角 0.4；
//   low 档边缘不进 bloom（low 没有 bloom）、灰烬 × 0.3（Director 档位乘子）；期望读数 高亮峰值 <= 3%。N9 模板 1.6–3.6 s、节拍 burst：
//   主体溶解 1.6 s + 粒子散完 1.35 s ≈ 2.95 s。
// 被溶解的对象：一个简单的网格角色（「亡骑」：兜帽、肩甲、披风、垂剑；几十个基本体合成一个网格、顶点色、一种材质），站在靶子的位置，
//   用 dissolveMaterial（溶解作用在它自己的材质上，maskNode 丢片元）。靶子（dummy / target）在 D3 里藏起来。
// 节奏：每轮 4.2 s —— 角色站 0.35 s → 溶解 1.6 s → 灰和余烬散 1.35 s → 空场 0.9 s → 下一轮开头角色复活（resetDissolve，演示用的硬切）。
// 机位：页面默认用 mid（中景，角色约占画面高 40%）；?cam=close 近景。两个预设见 stage.js applyCamera。
import { BufferGeometry, Float32BufferAttribute, Mesh, Group, Matrix4, Euler, Quaternion, Vector3, Color,
	CylinderGeometry, SphereGeometry, BoxGeometry, ConeGeometry, PlaneGeometry } from 'three/webgpu';
import { loadAtlasSet } from '../../../code/threejs/atlas.js';
import { dissolveDef, dissolveMaterial, resetDissolve, DISSOLVE } from '../../../code/threejs/recipes/M01-dissolve.js';

/** 贴图目录（不随技能包分发；来源登记见 source-notes/asset-sources.md）。 */
export const D3_ATLAS_BASE = new URL( '../../assets/vfx-tex/', import.meta.url ).href;
/** 每轮里溶解开始的时刻（秒）。 */
export const D3_START = 0.35;

// 角色配色（sRGB）：暗钢甲、暗紫布、旧皮革、灰白皮肤、剑
const C = { steel: 0x77808f, steelDark: 0x4a505c, cloth: 0x5e3a58, clothDark: 0x42283e, leather: 0x5a4234, skin: 0xb8b0a0, blade: 0xa8b0bc, gold: 0x9a7c44 };

/**
 * 「亡骑」角色网格：基本体合成一份非索引几何（position / normal / color），脚底 y = 0、面朝 +z，身高约 1.86 m。
 * 返回 BufferGeometry。顶点色是线性值（Color 按 sRGB 十六进制换算）。
 * 躯干、腰带、四肢的圆柱都不封口（空心甲）：封口是水平的圆盘，高度项在上面处处相同，前沿扫到时整块圆盘同时落进边缘带，
 * 亮成一大片（第 6 版帧条，腰带那一圈）；不封口时剖开看到的是甲胄的内壁（本体材质画成焦黑内壁）。
 */
export function revenantGeometry() {

	const parts = [];
	const m = new Matrix4(), q = new Quaternion(), e = new Euler();
	const add = ( geo, hex, { p = [ 0, 0, 0 ], r = [ 0, 0, 0 ], s = [ 1, 1, 1 ] } = {} ) => {

		const g = geo.index ? geo.toNonIndexed() : geo;
		q.setFromEuler( e.set( r[ 0 ], r[ 1 ], r[ 2 ] ) );
		m.compose( new Vector3( ...p ), q, new Vector3( ...s ) );
		g.applyMatrix4( m );
		const c = new Color( hex ), n = g.attributes.position.count, col = new Float32Array( n * 3 );
		for ( let i = 0; i < n; i ++ ) col.set( [ c.r, c.g, c.b ], i * 3 );
		parts.push( { pos: g.attributes.position.array, nrm: g.attributes.normal.array, col } );

	};

	// 腿与靴
	for ( const sx of [ - 1, 1 ] ) {

		add( new CylinderGeometry( 0.07, 0.06, 0.48, 10, 1, true ), C.steelDark, { p: [ sx * 0.11, 0.33, 0 ] } );
		add( new CylinderGeometry( 0.085, 0.07, 0.4, 10, 1, true ), C.cloth, { p: [ sx * 0.11, 0.72, 0 ] } );
		add( new SphereGeometry( 0.07, 10, 8 ), C.steel, { p: [ sx * 0.11, 0.54, 0.035 ], s: [ 1, 0.8, 0.9 ] } );
		add( new BoxGeometry( 0.12, 0.09, 0.24 ), C.leather, { p: [ sx * 0.11, 0.045, 0.03 ] } );

	}

	// 腰：皮带 + 破布下摆（开口圆台，下沿锯齿由噪声溶解自然带出）
	add( new CylinderGeometry( 0.2, 0.2, 0.07, 14, 1, true ), C.leather, { p: [ 0, 0.94, 0 ], s: [ 1, 1, 0.78 ] } );
	add( new CylinderGeometry( 0.205, 0.29, 0.38, 14, 1, true ), C.clothDark, { p: [ 0, 0.74, 0 ], s: [ 1, 1, 0.8 ] } );
	// 躯干：胸甲（上宽下窄、前后压扁）+ 护喉
	add( new CylinderGeometry( 0.23, 0.18, 0.5, 14, 1, true ), C.steel, { p: [ 0, 1.2, 0 ], s: [ 1, 1, 0.72 ] } );
	add( new BoxGeometry( 0.05, 0.36, 0.03 ), C.gold, { p: [ 0, 1.2, 0.16 ] } );
	add( new CylinderGeometry( 0.09, 0.12, 0.08, 12, 1, true ), C.steelDark, { p: [ 0, 1.48, 0 ] } );
	// 肩甲与手臂
	for ( const sx of [ - 1, 1 ] ) {

		add( new SphereGeometry( 0.135, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.62 ), C.steel, { p: [ sx * 0.27, 1.38, 0 ], s: [ 1.1, 0.85, 1 ], r: [ 0, 0, - sx * 0.35 ] } );
		add( new CylinderGeometry( 0.058, 0.05, 0.3, 10, 1, true ), C.cloth, { p: [ sx * 0.31, 1.2, 0 ], r: [ 0, 0, sx * 0.12 ] } );
		add( new CylinderGeometry( 0.052, 0.045, 0.28, 10, 1, true ), C.steelDark, { p: [ sx * 0.34, 0.93, 0.02 ], r: [ - 0.1, 0, sx * 0.05 ] } );
		add( new SphereGeometry( 0.048, 10, 8 ), C.skin, { p: [ sx * 0.35, 0.77, 0.03 ] } );

	}

	// 头：脸 + 兜帽（开口圆锥，帽尖往后耷拉）+ 帽檐一圈
	add( new SphereGeometry( 0.1, 14, 10 ), C.skin, { p: [ 0, 1.62, 0.02 ], s: [ 0.9, 1.08, 0.95 ] } );
	add( new ConeGeometry( 0.17, 0.42, 14, 1, true ), C.cloth, { p: [ 0, 1.72, - 0.03 ], r: [ - 0.32, 0, 0 ] } );
	add( new CylinderGeometry( 0.165, 0.19, 0.12, 14, 1, true ), C.clothDark, { p: [ 0, 1.58, - 0.01 ], r: [ - 0.12, 0, 0 ] } );
	// 披风：肩后垂下的一片弯曲的布（细分后按高度往后弯）
	const cape = new PlaneGeometry( 0.62, 1.18, 6, 10 );
	const cp = cape.attributes.position;
	for ( let i = 0; i < cp.count; i ++ ) {

		const x = cp.getX( i ), y = cp.getY( i );
		const k = ( 0.59 - y ) / 1.18; // 0 肩 → 1 下摆
		cp.setZ( i, - 0.16 - 0.1 * k * k - 0.05 * Math.cos( x * 7 ) * k );
		cp.setX( i, x * ( 1 + 0.25 * k ) );

	}

	cape.computeVertexNormals();
	add( cape, C.clothDark, { p: [ 0, 0.86, 0 ] } );
	// 剑：右手握着、剑尖朝下斜插（剑身 + 护手 + 握柄）
	add( new BoxGeometry( 0.05, 0.86, 0.012 ), C.blade, { p: [ 0.4, 0.36, 0.1 ], r: [ 0.12, 0, 0.06 ] } );
	add( new BoxGeometry( 0.18, 0.03, 0.04 ), C.gold, { p: [ 0.37, 0.79, 0.05 ], r: [ 0.12, 0, 0.06 ] } );
	add( new CylinderGeometry( 0.018, 0.018, 0.16, 8 ), C.leather, { p: [ 0.36, 0.88, 0.04 ], r: [ 0.12, 0, 0.06 ] } );

	const total = parts.reduce( ( s, x ) => s + x.pos.length, 0 );
	const pos = new Float32Array( total ), nrm = new Float32Array( total ), col = new Float32Array( total );
	let o = 0;
	for ( const x of parts ) {

		pos.set( x.pos, o );
		nrm.set( x.nrm, o );
		col.set( x.col, o );
		o += x.pos.length;

	}

	const geo = new BufferGeometry();
	geo.setAttribute( 'position', new Float32BufferAttribute( pos, 3 ) );
	geo.setAttribute( 'normal', new Float32BufferAttribute( nrm, 3 ) );
	geo.setAttribute( 'color', new Float32BufferAttribute( col, 3 ) );
	geo.computeBoundingBox();
	geo.computeBoundingSphere();
	return geo;

}

export const D3 = {
	id: 'D3',
	name: '溶解消失',
	covers: 'N9',
	style: 'S8 暗黑（dark）',
	recipes: 'M01 K07 P12 P01S + 贴图清单 + 前沿光源',
	cycle: 4.2,
	camera: 'mid', // 页面默认机位（没给 ?cam= 时；lab.js 套用后仍报告为默认机位）
	post: { vignette: 0.4 }, // P12 常驻暗角 0.4（三档都开，lab.js pipelineOptions）
	consumes: true, // 特效会把角色吃掉：接触表的残留检查改用「角色藏起来的基准帧」（contact_sheet.py）
	effectIds: { dissolve: [ 'dissolve' ] },
	// 预算 JSON：从本轮开始算、整帧管线记在它上面、高亮取整段峰值、没有闪光
	groupMeta: { dissolve: { start: 0, post: true, bright: 'all' } },

	async preload( { tier } ) {

		await loadAtlasSet( D3_ATLAS_BASE, { tier } );

	},

	setup( { director, stage, once = false } ) {

		director.register( dissolveDef( { id: 'dissolve' } ) );
		for ( const name of [ 'dummy', 'target' ] ) {

			const o = stage.scene.getObjectByName( name );
			if ( o ) o.visible = false;

		}

		const geo = revenantGeometry();
		const mesh = new Mesh( geo, dissolveMaterial( { geometry: geo, vertexColors: true } ) );
		mesh.name = 'revenant';
		const root = new Group();
		root.name = 'd3-subject';
		root.add( mesh );
		root.position.copy( stage.targetPos );
		// 面朝 mid / close 机位（攻击者 → 靶子方向偏 38° 的那一侧），再往相机左边转 20°：四分之三侧身
		const fwd = new Vector3().subVectors( stage.targetPos, stage.attackerPos ).setY( 0 ).normalize();
		const right = new Vector3().crossVectors( fwd, new Vector3( 0, 1, 0 ) ).normalize();
		const yaw = 38 * Math.PI / 180;
		const toCam = fwd.clone().multiplyScalar( - Math.cos( yaw ) ).addScaledVector( right, Math.sin( yaw ) );
		root.rotation.y = Math.atan2( toCam.x, toCam.z ) + 0.35;
		stage.scene.add( root );
		root.updateMatrixWorld( true );

		let casts = 0, cycleAt = 0, fired = false;
		const hook = ( h, d ) => {

			if ( ! once && d.time + 1e-9 >= cycleAt + D3.cycle ) {

				cycleAt += D3.cycle;
				fired = false;
				resetDissolve( mesh );

			}

			if ( ! fired && d.time + 1e-9 >= cycleAt + D3_START ) {

				fired = true;
				casts += 1;
				d.spawn( 'dissolve', { target: mesh } );

			}

		};

		return {
			hook,
			reset() {

				casts = 0;
				cycleAt = 0;
				fired = false;
				resetDissolve( mesh );

			},
			hitTime: null,
			endTime: null,
			/** 溶解开始与主体溶解完的时刻（秒，相对本轮开始）。 */
			dissolveSpan: [ D3_START, D3_START + DISSOLVE.duration ],
			/** 接触表的残留基准：on = true 时把角色藏起来（拍「特效结束后应该是什么样」），false 还原。 */
			hideSubject( on ) {

				mesh.visible = ! on;

			},
			casts() {

				return casts;

			}
		};

	}
};
