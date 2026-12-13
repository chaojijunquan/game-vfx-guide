// D8 —— 冰冻状态 + 火把 + 拾取 + 可交互高亮小品（N4 N6 N8 N15 · S2 卡通 · ice / fire / light）
// 配方：M10 冰冻（code/threejs/recipes/M10-freeze.js：角色材质 freezeMaterial + 冰壳 / 霜粒 / 霜斑 / 碎冰；low 档没有冰壳，本体自己画切面、白轮廓、亮斑、裂纹）·
//       M08 / M14 / C11 火把（M08-torch.js：一个实例画一排 4 支 —— 只绕 y 轴朝向、锚点在底边的卡通火苗公告板 + 星点光晕；LoopLightPool 固定 4 盏光池每支借一盏）·
//       M14 / M11 / T2 拾取（M14-pickup.js：一个实例常驻在宝石上 —— 宝石星点光晕、Line2 引导线、拾取爆星（往外散的星芒 + 大小、色调各不相同的星片；没有环、没有贴地弹跳圈））·
//       M06 / M17 / P05 可交互高亮（M06-outline.js：宝箱悬停时反向外壳描边恒定 2 px（冷青白，和金色包边拉开）+ 菲涅尔轮廓光 p = 3、0.8 Hz 呼吸；O 键切到后处理 outline() 对照）·
//       同屏 4 个特效：火把排、冰冻、拾取、悬停（预算上限 4）·
//       纯函数与常数在 recipes/world-core.js。贴图复用 dissolve_noise（D3 的噪声数据贴图，demo/assets/vfx-tex/），本示范没有新贴图
// 节拍（每轮 5.0 s；设计书 §3.2 D8 行）：0 冰冻起，0.9 s 从脚冻到头顶 → 3.05 s 解冻（0.55 s 裂开化掉、碎冰落地）；
//   0.35 s 引导线淡入、虚线往宝石流 → 2.0 s 拾取爆星（宝石收掉、引导线 0.2 s 收回）→ 3.9 s 宝石重新冒出；
//   0.55 s 宝箱悬停开（0.15 s 淡入）→ 4.45 s 悬停关。火把 2.5 s 一个循环、呼吸 1.25 s 一次：都整除 5 s；冰冻与爆星每轮取同一份随机量（key 0），
//   悬停开关带步内容差（world-core autoHover：时钟浮点累加，节拍正好落在步上时各轮也在同一步开始淡入 / 淡出），
//   所以默认模式下 t 与 t + 5 s 整帧逐像素相同，悬停 0.15 s 淡入 / 淡出那几帧也一样（lab_check 全分辨率比对，含 0.6 / 5.6 / 10.6、4.5 / 9.5）。
// 按键：F 再冻一次（从此刻冻到的高度接着往上爬）· P 再拾取一次 · H 悬停 自动 → 常开 → 常关 · O 描边 反向外壳 ↔ 后处理 outline()（P05 对照）。
// URL：?rapid=秒（0.25–2）冰冻与拾取按这个间隔连放（量快节奏闪光）· ?d8=loops 只留火把与宝箱悬停（量循环首尾帧）· ?hover=on|off · ?outline=post。
// 机位：页面默认 mid（中景）；?cam=close 近景、?cam=far 远景（描边宽度三个距离都量）。
import { Vector3, Mesh, Group, BufferGeometry, Float32BufferAttribute, Matrix4, Euler, Quaternion, Color, MeshToonNodeMaterial,
	CylinderGeometry, SphereGeometry, BoxGeometry, ConeGeometry, TorusGeometry, OctahedronGeometry } from 'three/webgpu';
import { color, vertexColor } from 'three/tsl';
import { loadAtlasSet } from '../../../code/threejs/atlas.js';
import { freezeDef, freezeMaterial, resetFreeze } from '../../../code/threejs/recipes/M10-freeze.js';
import { torchDef, LoopLightPool } from '../../../code/threejs/recipes/M08-torch.js';
import { pickupDef, gemPose } from '../../../code/threejs/recipes/M14-pickup.js';
import { hoverDef, hoverMaterial } from '../../../code/threejs/recipes/M06-outline.js';
import { D8_BEATS, D8_CYCLE, PICKUP, autoHover, rapidGap } from '../../../code/threejs/recipes/world-core.js';

/** 贴图目录（不随技能包分发；来源登记见 source-notes/asset-sources.md）。 */
export const D8_ATLAS_BASE = new URL( '../../assets/vfx-tex/', import.meta.url ).href;

/**
 * 小品的摆位：相对木桩脚下，按中景 / 近景相机的「屏幕右（right）」与「往里（away）」两个方向（米）。
 * 冻住的角色在左、宝箱在右、宝石在前面正中、英雄在左前方（引导线从他脚下画到宝石）、4 支火把在后面一排。
 */
export const D8_LAYOUT = Object.freeze( {
	frozen: [ - 0.85, 0.15 ], chest: [ 1.05, 0.5 ], gem: [ 0.2, - 0.8 ], hero: [ - 2.35, - 0.75 ],
	torches: [ [ - 2.15, 1.55 ], [ - 0.55, 2.0 ], [ 0.4, 1.25 ], [ 1.85, 1.45 ] ]
} );
const TORCH_TOP = 1.2; // 火把头离地（米）
const CAM_YAW = 38 * Math.PI / 180;

// 卡通配色（sRGB）：冻住的「冒险者」暖色（和冰拉开冷暖）；英雄冷色
const FROZEN = { tunic: 0xe0573a, pants: 0x3f4d86, boots: 0x5a3a22, skin: 0xf3c9a0, hat: 0x3b8a5e, brim: 0x2f6e4b, scarf: 0xf2c64a, eye: 0x1d1a22, belt: 0x6b4426 };
const HERO = { tunic: 0x3a78d6, pants: 0x3b3550, boots: 0x4a2f1e, skin: 0xf0c49a, hat: 0xb8423a, brim: 0x8f3029, scarf: 0xeeeeee, eye: 0x1d1a22, belt: 0x5a3a22 };

function builder() {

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

	const build = () => {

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

	};

	return { add, build };

}

/** 卡通小人（大头、短腿、尖帽、围巾，约 1.5 m 高）：脚底 y = 0、面朝 +z。pose = 'brace'（冻住那位：一只手挡在身前）| 'stand'。 */
export function chibiGeometry( C = FROZEN, pose = 'brace' ) {

	const { add, build } = builder();
	for ( const sx of [ - 1, 1 ] ) {

		add( new SphereGeometry( 0.085, 12, 8 ), C.boots, { p: [ sx * 0.1, 0.06, 0.03 ], s: [ 1, 0.75, 1.35 ] } );
		add( new CylinderGeometry( 0.062, 0.07, 0.32, 10 ), C.pants, { p: [ sx * 0.1, 0.27, 0 ] } );

	}

	add( new CylinderGeometry( 0.2, 0.28, 0.44, 16 ), C.tunic, { p: [ 0, 0.62, 0 ], s: [ 1, 1, 0.85 ] } );
	add( new CylinderGeometry( 0.215, 0.225, 0.06, 16 ), C.belt, { p: [ 0, 0.5, 0 ], s: [ 1, 1, 0.86 ] } );
	add( new TorusGeometry( 0.15, 0.055, 8, 16 ), C.scarf, { p: [ 0, 0.86, 0 ], r: [ Math.PI / 2, 0, 0 ], s: [ 1, 0.85, 1 ] } );
	add( new BoxGeometry( 0.09, 0.22, 0.04 ), C.scarf, { p: [ 0.08, 0.72, 0.17 ], r: [ 0.15, 0, 0.12 ] } );
	// 手臂
	if ( pose === 'brace' ) {

		add( new CylinderGeometry( 0.05, 0.045, 0.3, 10 ), C.tunic, { p: [ 0.25, 0.74, 0.1 ], r: [ - 1.1, 0, - 0.5 ] } );
		add( new SphereGeometry( 0.06, 10, 8 ), C.skin, { p: [ 0.27, 0.86, 0.26 ] } );
		add( new CylinderGeometry( 0.05, 0.045, 0.3, 10 ), C.tunic, { p: [ - 0.26, 0.62, 0 ], r: [ 0, 0, - 0.45 ] } );
		add( new SphereGeometry( 0.058, 10, 8 ), C.skin, { p: [ - 0.33, 0.47, 0.01 ] } );

	} else {

		for ( const sx of [ - 1, 1 ] ) {

			add( new CylinderGeometry( 0.05, 0.045, 0.3, 10 ), C.tunic, { p: [ sx * 0.26, 0.64, 0 ], r: [ 0, 0, sx * 0.32 ] } );
			add( new SphereGeometry( 0.058, 10, 8 ), C.skin, { p: [ sx * 0.31, 0.49, 0.01 ] } );

		}

	}

	// 头、眼、鼻；帽檐 + 尖帽（帽尖往后耷拉）
	add( new SphereGeometry( 0.24, 20, 14 ), C.skin, { p: [ 0, 1.08, 0 ] } );
	for ( const sx of [ - 1, 1 ] ) add( new SphereGeometry( 0.032, 8, 6 ), C.eye, { p: [ sx * 0.085, 1.1, 0.215 ], s: [ 0.8, 1.25, 0.6 ] } );
	add( new SphereGeometry( 0.035, 8, 6 ), C.skin, { p: [ 0, 1.04, 0.24 ] } );
	add( new CylinderGeometry( 0.33, 0.34, 0.035, 22 ), C.brim, { p: [ 0, 1.2, - 0.01 ], r: [ - 0.12, 0, 0 ] } );
	add( new ConeGeometry( 0.22, 0.42, 16 ), C.hat, { p: [ 0, 1.4, - 0.05 ], r: [ - 0.38, 0, 0.1 ] } );
	return build();

}

/**
 * 宝箱：箱体 + 半圆箱盖 + 金色包边 + 锁扣（约 0.72 × 0.6 × 0.48 m），底 y = 0、正面朝 +z。
 * 包边只比箱体凸出 2–3 mm（靠颜色读出来）：凸出 1 cm 的包边会顶到描边外形外面、把描边盖断（ART-D8-FIX，见 chestHullGeometry）。
 */
export function chestGeometry() {

	const { add, build } = builder();
	const W = 0.72, D = 0.48, H = 0.36, wood = 0x8a4f2a, dark = 0x5e331b, gold = 0xe0a83a;
	add( new BoxGeometry( W, H, D ), wood, { p: [ 0, H / 2, 0 ] } );
	add( new CylinderGeometry( D / 2, D / 2, W, 18, 1, false, 0, Math.PI ), dark, { p: [ 0, H, 0 ], r: [ 0, 0, Math.PI / 2 ] } );
	for ( const sx of [ - 1, 1 ] ) {

		add( new BoxGeometry( 0.06, H + 0.004, D + 0.005 ), gold, { p: [ sx * ( W / 2 - 0.08 ), H / 2, 0 ] } );
		add( new CylinderGeometry( D / 2 + 0.003, D / 2 + 0.003, 0.06, 18, 1, false, 0, Math.PI ), gold, { p: [ sx * ( W / 2 - 0.08 ), H, 0 ], r: [ 0, 0, Math.PI / 2 ] } );

	}

	add( new BoxGeometry( W + 0.005, 0.05, D + 0.005 ), gold, { p: [ 0, 0.025, 0 ] } );
	add( new BoxGeometry( 0.12, 0.14, 0.04 ), gold, { p: [ 0, H - 0.02, D / 2 + 0.01 ] } );
	return build();

}

/**
 * 宝箱描边用的外形代理：一整块凸的「拱形」（箱体 + 半圆箱盖合成一个截面：下面是矩形、上面是半圆，沿 x 拉伸，两头封口），
 * 比箱体、包边都大 3–4 mm（包边只凸出 2–3 mm），细分，法线按圆角场给（面中间是面法线、棱上是两面的平分、角上是三面的平分）。
 * 凸的、封闭的一整块：反向外壳的填充在屏幕上只盖一层（overdraw 1）；不合并顶点、不按面积平均法线 —— 原来的代理（箱体 + 箱盖两块、
 * 合并顶点按面积平均）右侧竖棱的法线偏向正面（推出去不到 1 px），包边又凸出 1 cm 盖住描边，右边、右下角断开。返回带 position / normal 的几何。
 */
export function chestHullGeometry() {

	const hx = 0.72 / 2 + 0.004, R = 0.48 / 2 + 0.004, H = 0.36, K = 8;
	const sgnPow = ( v, e ) => Math.sign( v ) * Math.pow( Math.min( 1, Math.abs( v ) / e ), K );
	// 截面（z, y）的外推场：半圆部分径向，矩形部分圆角盒（底面朝下、两侧朝前后）
	const prof = ( z, y ) => {

		if ( y >= H ) {

			const r = Math.hypot( z, y - H ) || 1;
			const k = Math.pow( Math.min( 1, r / R ), K );
			return [ z / r * k, ( y - H ) / r * k ];

		}

		return [ sgnPow( z, R ), - Math.pow( Math.min( 1, ( H - y ) / H ), K ) ];

	};

	// 截面边界（逆时针：底边 → 右侧 → 半圆 → 左侧）
	const ring = [];
	const seg = ( a, b, n ) => {

		for ( let i = 0; i < n; i ++ ) ring.push( [ a[ 0 ] + ( b[ 0 ] - a[ 0 ] ) * i / n, a[ 1 ] + ( b[ 1 ] - a[ 1 ] ) * i / n ] );

	};

	seg( [ - R, 0 ], [ R, 0 ], 8 );
	seg( [ R, 0 ], [ R, H ], 6 );
	for ( let i = 0; i < 28; i ++ ) {

		const t = i / 28 * Math.PI;
		ring.push( [ R * Math.cos( t ), H + R * Math.sin( t ) ] );

	}

	seg( [ - R, H ], [ - R, 0 ], 6 );
	const pos = [], nrm = [];
	const vert = ( x, z, y ) => {

		const pz = prof( z, y ), n = [ sgnPow( x, hx ), pz[ 1 ], pz[ 0 ] ];
		const l = Math.hypot( n[ 0 ], n[ 1 ], n[ 2 ] ) || 1;
		pos.push( x, y, z );
		nrm.push( n[ 0 ] / l, n[ 1 ] / l, n[ 2 ] / l );

	};

	const tri = ( a, b, c ) => {

		vert( ...a );
		vert( ...b );
		vert( ...c );

	};

	// 侧面：沿 x 分 8 段
	const NX = 8;
	for ( let j = 0; j < NX; j ++ ) {

		const x0 = - hx + 2 * hx * j / NX, x1 = - hx + 2 * hx * ( j + 1 ) / NX;
		for ( let i = 0; i < ring.length; i ++ ) {

			const a = ring[ i ], b = ring[ ( i + 1 ) % ring.length ];
			tri( [ x0, a[ 0 ], a[ 1 ] ], [ x1, a[ 0 ], a[ 1 ] ], [ x1, b[ 0 ], b[ 1 ] ] );
			tri( [ x0, a[ 0 ], a[ 1 ] ], [ x1, b[ 0 ], b[ 1 ] ], [ x0, b[ 0 ], b[ 1 ] ] );

		}

	}

	// 两头封口：截面按同心缩小的几圈连到中心（每圈都按场给法线：边上是斜的，往里收成 ±x）
	const c = [ 0, ( H + R ) / 2 ], S = [ 1, 0.8, 0.55, 0.3, 0 ];
	for ( const sx of [ - 1, 1 ] ) {

		const x = sx * hx;
		const at = ( p, s ) => [ x, c[ 0 ] + ( p[ 0 ] - c[ 0 ] ) * s, c[ 1 ] + ( p[ 1 ] - c[ 1 ] ) * s ];
		for ( let k = 0; k < S.length - 1; k ++ ) for ( let i = 0; i < ring.length; i ++ ) {

			const a = ring[ i ], b = ring[ ( i + 1 ) % ring.length ];
			const A0 = at( a, S[ k ] ), B0 = at( b, S[ k ] ), A1 = at( a, S[ k + 1 ] ), B1 = at( b, S[ k + 1 ] );
			// 绕向朝外（和侧面一致：反向外壳只画背面，绕向乱了会漏画、多画）
			if ( sx > 0 ) {

				tri( A0, B1, B0 );
				if ( S[ k + 1 ] > 0 ) tri( A0, A1, B1 );

			} else {

				tri( A0, B0, B1 );
				if ( S[ k + 1 ] > 0 ) tri( A0, B1, A1 );

			}

		}

	}

	const geo = new BufferGeometry();
	geo.setAttribute( 'position', new Float32BufferAttribute( pos, 3 ) );
	geo.setAttribute( 'normal', new Float32BufferAttribute( nrm, 3 ) );
	geo.computeBoundingBox();
	geo.computeBoundingSphere();
	return geo;

}

/** 火把架：立杆 + 碗 + 缠布（火把头在 y = TORCH_TOP）。 */
function torchStandGeometry() {

	const { add, build } = builder();
	add( new CylinderGeometry( 0.032, 0.045, TORCH_TOP - 0.08, 8 ), 0x4a3020, { p: [ 0, ( TORCH_TOP - 0.08 ) / 2, 0 ] } );
	add( new CylinderGeometry( 0.12, 0.07, 0.13, 12 ), 0x3a3c44, { p: [ 0, TORCH_TOP - 0.06, 0 ] } );
	add( new CylinderGeometry( 0.055, 0.055, 0.12, 8 ), 0x8a6a40, { p: [ 0, TORCH_TOP - 0.24, 0 ] } );
	add( new CylinderGeometry( 0.16, 0.18, 0.04, 10 ), 0x3a3c44, { p: [ 0, 0.02, 0 ] } );
	return build();

}

function toonMaterial() {

	const m = new MeshToonNodeMaterial();
	m.colorNode = vertexColor().mul( color( 0xffffff ) );
	return m;

}

export const D8 = {
	id: 'D8',
	name: '冰冻 + 火把 + 拾取 + 高亮',
	covers: 'N4 N6 N8 N15',
	style: 'S2 卡通（ice / fire / light）',
	recipes: 'M10 M08 C11 M14 M11 T2 M06 M17 P05',
	cycle: D8_CYCLE,
	camera: 'mid',
	effectIds: { freeze: [ 'freeze' ], torch: [ 'torch' ], pickup: [ 'pickup' ], hover: [ 'hover' ] },
	// 预算 JSON：都从本轮开始算；整帧管线记在火把组上（它从头到尾都在）；高亮取整段峰值。每组一个实例（同屏 4 个特效）
	groupMeta: { freeze: { start: 0, post: false, bright: 'all' }, torch: { start: 0, post: true, bright: 'all' }, pickup: { start: 0, post: false, bright: 'all' }, hover: { start: 0, post: false, bright: 'all' } },

	async preload( { tier } ) {

		await loadAtlasSet( D8_ATLAS_BASE, { tier } );

	},

	setup( { director, stage, once = false, query = null } ) {

		const q = ( k ) => ( query ? query.get( k ) : null );
		const loopsOnly = q( 'd8' ) === 'loops';
		const gap = loopsOnly ? 0 : rapidGap( q( 'rapid' ) );
		const scene = stage.scene;
		for ( const name of [ 'dummy', 'target', 'caster', 'attacker' ] ) {

			const o = scene.getObjectByName( name );
			if ( o ) o.visible = false;

		}

		const floorY = stage.floorY ?? 0;
		const T = stage.targetPos.clone().setY( floorY );
		const fwd = new Vector3().subVectors( stage.targetPos, stage.attackerPos ).setY( 0 ).normalize();
		const right = new Vector3().crossVectors( fwd, new Vector3( 0, 1, 0 ) ).normalize();
		const away = fwd.clone().multiplyScalar( Math.cos( CAM_YAW ) ).addScaledVector( right, - Math.sin( CAM_YAW ) ).normalize();
		const screenRight = new Vector3().crossVectors( away, new Vector3( 0, 1, 0 ) ).normalize();
		const at = ( [ r, a ], y = floorY ) => T.clone().addScaledVector( screenRight, r ).addScaledVector( away, a ).setY( y );
		const faceCam = ( obj, extra = 0 ) => {

			obj.rotation.y = Math.atan2( - away.x, - away.z ) + extra;

		};

		// —— 道具（场景物体，卡通两档光照）
		const frozenGeo = chibiGeometry( FROZEN, 'brace' );
		const frozen = new Mesh( frozenGeo, freezeMaterial( { geometry: frozenGeo, vertexColors: true } ) );
		frozen.name = 'd8-frozen';
		frozen.position.copy( at( D8_LAYOUT.frozen ) );
		faceCam( frozen, 0.45 );
		const hero = new Mesh( chibiGeometry( HERO, 'stand' ), toonMaterial() );
		hero.name = 'd8-hero';
		hero.position.copy( at( D8_LAYOUT.hero ) );
		const chestGeo = chestGeometry();
		const chest = new Mesh( chestGeo, hoverMaterial( { vertexColors: true } ) );
		chest.name = 'd8-chest';
		chest.position.copy( at( D8_LAYOUT.chest ) );
		faceCam( chest, - 0.35 );
		const gemBase = at( D8_LAYOUT.gem, floorY + PICKUP.gem.height );
		const gemMat = new MeshToonNodeMaterial( { color: 0xffd34d, emissive: 0x6a4200 } );
		const gem = new Mesh( new OctahedronGeometry( 0.13, 0 ), gemMat );
		gem.name = 'd8-gem';
		gem.scale.set( 1, 1.45, 1 );
		gem.position.copy( gemBase );
		const standGeo = torchStandGeometry();
		const standMat = toonMaterial();
		const props = new Group();
		props.name = 'd8-props';
		const torchTops = D8_LAYOUT.torches.map( ( rc ) => {

			const s = new Mesh( standGeo, standMat );
			s.position.copy( at( rc ) );
			props.add( s );
			return at( rc, floorY + TORCH_TOP );

		} );
		hero.visible = gem.visible = frozen.visible = ! loopsOnly;
		props.add( frozen, hero, chest, gem );
		scene.add( props );
		props.updateMatrixWorld( true );
		hero.lookAt( gemBase.x, hero.position.y, gemBase.z );

		// —— 预设
		const pool = new LoopLightPool( scene );
		director.register( freezeDef( { id: 'freeze', geometry: frozenGeo } ) );
		director.register( torchDef( { id: 'torch', pool, count: D8_LAYOUT.torches.length } ) );
		director.register( pickupDef( { id: 'pickup' } ) );
		director.register( hoverDef( { id: 'hover', geometry: chestHullGeometry(), hullNormals: 'given' } ) );

		const hoverState = { on: false, mode: q( 'outline' ) === 'post' ? 'post' : 'hull' };
		const hoverForce = { mode: q( 'hover' ) === 'on' ? 'on' : ( q( 'hover' ) === 'off' ? 'off' : 'auto' ) };
		const period = gap || D8_CYCLE;
		let casts = 0, nextAt = 0, started = false, freezeH = null, hoverH = null, pickH = null;
		const gemState = { popT: null, hidden: false, nextPop: Infinity, spin: 0 };
		const pickups = [], freezes = [], flashLog = [];
		const heroFeet = hero.position.clone().addScaledVector( away, 0.25 ).setY( floorY );
		// 引导线停在宝石脚下前 0.22 m（不和拾取的贴地环、星点叠层）
		const gemFeet = gemBase.clone().setY( floorY ).lerp( heroFeet, 0.22 / gemBase.clone().setY( floorY ).distanceTo( heroFeet ) );

		// key：自动节拍（非连放）每轮用同一份随机量 → 整轮循环逐像素相同；手动（F / P 键）与连放按出生序号 / 拾取次数
		const doFreeze = ( d, t, key = null ) => {

			if ( freezeH && freezeH.active ) freezeH.kill();
			freezeH = d.spawn( 'freeze', { target: frozen, floorY, thawAt: D8_BEATS.thaw, key } );
			const inst = freezeH._inst;
			const rec = { t: +t.toFixed( 4 ), flash: inst ? inst.flash : null };
			freezes.push( rec );
			if ( freezes.length > 16 ) freezes.shift();
			if ( d.time < D8_CYCLE ) flashLog.push( Object.assign( { id: 'freeze' }, rec ) );

		};

		const pickInst = () => ( pickH && pickH.active ? pickH._inst : null );
		const doPickup = ( d, t, key = null ) => {

			const pi = pickInst();
			if ( gemState.hidden || ! pi ) return false;
			const flash = pi.pick( gem.position, { key } );
			gemState.hidden = true;
			gem.visible = false;
			gemState.nextPop = t + ( gap ? Math.min( 0.3, gap * 0.5 ) : D8_BEATS.respawn - D8_BEATS.pickup );
			const rec = { t: +t.toFixed( 4 ), flash };
			pickups.push( rec );
			if ( pickups.length > 16 ) pickups.shift();
			if ( d.time < D8_CYCLE ) flashLog.push( Object.assign( { id: 'pickup' }, rec ) );
			return true;

		};

		// 常驻的：一排 4 支火把（借满光池）、宝箱悬停、拾取（宝石光晕 + 引导线 + 爆星）。重置时立刻放出来（不等第一步）：
		// 否则重置后、第一步之前要是画了一帧，光池 4 盏灯全灭、地面整片暗一下再亮回来，读数会记成一次闪光
		const spawnAmbient = ( d ) => {

			started = true;
			d.spawn( 'torch', { positions: torchTops, phases: TORCH_PHASES, seeds: TORCH_PHASES.map( ( _, i ) => i * 0.173 ) } );
			hoverH = d.spawn( 'hover', { target: chest, state: hoverState } );
			pickH = loopsOnly ? null : d.spawn( 'pickup', { gem, base: gemBase, floorY } );

		};

		const manual = { freeze: false, pickup: false };
		const hook = ( h, d ) => {

			const t = d.time;
			if ( ! started ) spawnAmbient( d );

			// 一轮的节拍（once：只放第一轮）
			while ( ! loopsOnly && t + 1e-9 >= nextAt && ( ! once || nextAt < D8_CYCLE - 1e-9 ) ) {

				const c0 = nextAt;
				casts += 1;
				doFreeze( d, c0, gap ? null : 0 );
				if ( ! gap ) {

					const pi = pickInst();
					if ( pi ) pi.showGuide( { from: heroFeet, to: gemFeet, cycleT: t - c0 } );
					pendingPickup.push( c0 + D8_BEATS.pickup );

				} else pendingPickup.push( c0 + gap * 0.5 );

				nextAt += period;
				if ( once && ! gap ) nextAt = Infinity;

			}

			for ( let i = pendingPickup.length - 1; i >= 0; i -- ) {

				if ( t + 1e-9 >= pendingPickup[ i ] ) {

					doPickup( d, pendingPickup[ i ], gap ? null : 0 );
					pendingPickup.splice( i, 1 );

				}

			}

			if ( manual.freeze ) {

				manual.freeze = false;
				doFreeze( d, t );

			}

			if ( manual.pickup ) {

				manual.pickup = false;
				doPickup( d, t );

			}

			// 宝石：浮动、慢转；拾取后藏起来，到点 outBack 冒出
			if ( gemState.hidden && t + 1e-9 >= gemState.nextPop ) {

				gemState.hidden = false;
				gemState.popT = 0;
				gemState.nextPop = Infinity;
				gem.visible = ! loopsOnly;

			}

			const dt = h.core ?? 1 / 60;
			if ( gemState.popT !== null ) gemState.popT += dt;
			const pose = gemPose( t, gemState.popT !== null && gemState.popT < PICKUP.pop.life ? gemState.popT : null );
			if ( gemState.popT !== null && gemState.popT >= PICKUP.pop.life ) gemState.popT = null;
			gem.position.y = floorY + pose.y;
			gem.rotation.y = ( t * PICKUP.gem.spin ) % ( Math.PI * 2 );
			gem.scale.set( pose.s, pose.s * 1.45, pose.s );

			// 悬停：自动演示按本轮节拍；H 键可强制常开 / 常关
			const tc = t - Math.floor( t / D8_CYCLE + 1e-9 ) * D8_CYCLE;
			hoverState.on = hoverForce.mode === 'on' ? true : ( hoverForce.mode === 'off' ? false : autoHover( tc ) );

		};

		const pendingPickup = [];
		const reset = () => {

			casts = 0;
			nextAt = 0;
			started = false;
			freezeH = null;
			hoverH = null;
			pickH = null;
			pendingPickup.length = 0;
			pickups.length = 0;
			freezes.length = 0;
			flashLog.length = 0;
			gemState.popT = null;
			gemState.hidden = false;
			gemState.nextPop = Infinity;
			gem.visible = ! loopsOnly;
			gem.position.copy( gemBase );
			gem.scale.set( 1, 1.45, 1 );
			resetFreeze( frozen );
			chest.material.userData.hover.rim.value = 0;
			spawnAmbient( director );

		};

		const hoverInst = () => ( hoverH && hoverH.active ? hoverH._inst : null );
		const ndcBox = ( obj ) => {

			const g = obj.geometry;
			if ( ! g.boundingBox ) g.computeBoundingBox();
			const cam = stage.camera, v = new Vector3();
			let x0 = 1, y0 = 1, x1 = - 1, y1 = - 1;
			obj.updateMatrixWorld( true );
			for ( let i = 0; i < 8; i ++ ) {

				const b = g.boundingBox;
				v.set( i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z ).applyMatrix4( obj.matrixWorld ).project( cam );
				x0 = Math.min( x0, v.x );
				y0 = Math.min( y0, v.y );
				x1 = Math.max( x1, v.x );
				y1 = Math.max( y1, v.y );

			}

			return [ x0, y0, x1, y1 ].map( ( x ) => +x.toFixed( 5 ) );

		};

		return {
			hook,
			reset,
			hitTime: null,
			endTime: null,
			/** 渲染前（lab.js 每帧调）：P05 对照模式下让 outline() 节点算这一帧的描边。 */
			sync() {

				const h = hoverInst();
				if ( h ) h.prerender( director.renderer );

			},
			/** 预算 JSON 的闪光时刻（毫秒，从本轮开始）：冰冻在 0、拾取在 2.0 s；火把、高亮不申请闪光。 */
			flashTimes( key ) {

				if ( key === 'freeze' ) return [ 0 ];
				if ( key === 'pickup' ) return [ Math.round( D8_BEATS.pickup * 1000 ) ];
				return [];

			},
			onKey( code ) {

				if ( code === 'KeyF' ) {

					manual.freeze = true;
					return true;

				}

				if ( code === 'KeyP' ) {

					manual.pickup = true;
					return true;

				}

				if ( code === 'KeyH' ) {

					hoverForce.mode = { auto: 'on', on: 'off', off: 'auto' }[ hoverForce.mode ];
					return true;

				}

				if ( code === 'KeyO' ) {

					hoverState.mode = hoverState.mode === 'post' ? 'hull' : 'post';
					return true;

				}

				return false;

			},
			casts() {

				return casts;

			},
			note() {

				const h = hoverInst();
				return `${gap ? `连放 · 每 ${gap.toFixed( 2 )} s` : '冰冻 + 火把 + 拾取 + 高亮'} · 悬停 ${hoverForce.mode} · 描边 ${h ? h.mode : hoverState.mode}（F 冻 · P 拾取 · H 悬停 · O 描边）`;

			},
			/** 检查用：各实例状态、节拍、屏幕包围框（NDC）、按键状态。 */
			inspect() {

				const pick = ( id ) => director._all.filter( ( i ) => i.def.id === id && i.slot && i.slot.active ).map( ( i ) => i.inspect() );
				return {
					gap, loopsOnly, casts, beats: Object.assign( {}, D8_BEATS ), hover: Object.assign( {}, hoverState, { force: hoverForce.mode } ),
					freezes: freezes.map( ( x ) => Object.assign( {}, x ) ), pickups: pickups.map( ( x ) => Object.assign( {}, x ) ), flashes: flashLog.map( ( x ) => Object.assign( {}, x ) ),
					chestBox: ndcBox( chest ), frozenBox: ndcBox( frozen ), lightsUsed: pool.used, lights: pool.lights.length,
					freeze: pick( 'freeze' ), torch: pick( 'torch' ), pickup: pick( 'pickup' ), hoverFx: pick( 'hover' ),
					frozenAmount: +frozen.material.userData.freeze.amount.value.toFixed( 4 ), chestRim: +chest.material.userData.hover.rim.value.toFixed( 4 ), gemVisible: gem.visible
				};

			}
		};

	}
};

/** 4 支火把的相位错开（0..1）。 */
const TORCH_PHASES = [ 0, 0.31, 0.58, 0.83 ];
export { TORCH_PHASES };
