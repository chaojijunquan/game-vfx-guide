// M10 —— 冰冻状态（N4 · S2 卡通 · ice）：冰面从脚往上爬 0.9 s（front = amount × 1.25 − 0.12），冻住后是一层有体积的冰壳，解冻时裂开、碎冰掉地
//
// 思路出自 rollshade src/runtime/statuses.ts freeze（MIT，G2 §1.1 / R8）：progress 驱动、前沿加噪声起伏、前沿一带出霜粒、冻住后偶尔星闪。
// 这里按同一个结构自己写成 TSL（参数与纯函数在 world-core.js，Node 单测 tests/engine/d8.test.mjs）。两半：
//   freezeMaterial(opts)  游戏给「会被冻住的角色」用的材质（普通场景材质，卡通两档光照 MeshToonNodeMaterial）：平时 amount = 0、和普通材质一样；
//                         冻的时候前沿以下的身体色往冰蓝里压（保留一点本色，读得出冰里冻着的是谁）、透出白色冰裂纹，前沿一道亮边。
//   freezeDef(opts)       特效预设：spawn( id, { target } )，target 是用 freezeMaterial 的网格。实例驱动 target 材质的进度，自己再画 ——
//     shell   冰壳：和 target 同一份几何（实例自己克隆一份）沿法线外扩 2.4 cm 的预乘网格，只画正面。卡通的冰：按小格子打乱法线 → 一块块的切面，
//             受光分三档（亮 / 本色 / 深）、轮廓一圈白（菲涅尔），身体里面两层视差裂纹（离表面 4 / 9 cm 的裂纹随视角错开 → 读成有厚度、在折光），
//             前沿一道白亮边（霜线）。冻住后一格一格的星闪（每 0.55 s 一颗，0.22 s）
//     grains  霜粒：冻的过程中从前沿那一圈出的细小白色星点，往外、往上崩一点再落下
//     patch   霜斑：脚下地面结一圈霜（贴地、边缘按噪声淡出，不被地面切出直边），解冻时一起化掉
//     shards  碎冰：解冻那一下从身上崩下来的冰块（实例化网格，一次绘制），落地弹一下、缩没
// 光敏：出场申请一次闪光（Director.requestFlash；连放时 1 秒第 4 次起放行 0）：亮边、霜粒、星闪、碎冰的白都乘放行系数，被拒的那一次只是冰面照常爬（不发亮）。
// 解冻：前沿不倒着退（冰不会「往下缩」），而是按噪声一块块化掉（大块先裂开、亮一下，0.55 s 化完）。再次冰冻（重复释放）从此刻冻到的高度接着往上爬，不闪回 0。
// GPU 资源：壳的几何（克隆）、材质、uniform、碎冰实例网格、霜斑面片都按实例建，dispose 只释放自己的；角色的几何与材质归游戏。
import { Mesh, PlaneGeometry, OctahedronGeometry, MeshBasicNodeMaterial, MeshToonNodeMaterial, FrontSide, CustomBlending, AddEquation, OneFactor, OneMinusSrcAlphaFactor,
	Matrix4, Vector3, Quaternion, Euler, Color } from 'three/webgpu';
import {
	uniform, texture, positionGeometry, normalGeometry, positionWorld, normalView, normalWorld, positionViewDirection, vec2, vec3, float, abs, pow, clamp, mix, smoothstep, step, color, vertexColor,
	normalize, max, min, floor, fract, hash, dot, uv, length, sin
} from 'three/tsl';
import { VFXInstance, PRIORITY } from '../director.js';
import { RENDER_ORDER } from '../shade-core.js';
import { atlasTexture } from '../atlas.js';
import { deriveSeed } from '../rng.js';
import { PALETTE } from '../palette.js';
import { radialTexture } from '../textures.js';
import { rateSystem, additiveMaterial, gradient, curveKeys, SphereEmitter } from './K01-quarks.js';
import { sceneLit } from './shield-core.js';
import { FREEZE, D8_BEATS, freezeAmount, freezeFront, thawAmount, frozenAt } from './world-core.js';

export { FREEZE, freezeAmount, freezeFront, thawAmount, frozenAt };

const ICE = PALETTE.ice;
const ZERO_DT = Object.freeze( { h: 0, core: 0, sparks: 0, ambient: 0 } );
const SUN = new Vector3( - 4, 9, 6 ).normalize(); // 舞台主光方向（冰壳的三档受光按它分；卡通里切面亮暗跟主光走）

const premult = ( m ) => {

	m.blending = CustomBlending;
	m.blendEquation = AddEquation;
	m.blendSrc = OneFactor;
	m.blendDst = OneMinusSrcAlphaFactor;
	return m;

};

/**
 * 画法参数（看图定，暂定）：
 *   body   角色身上：tint 冰色压多少（0..1，保留一点本色）、iceColor 冰色、crack 裂纹宽（贴图 G 通道 < crack）、crackGain 裂纹提亮、edge 前沿亮边自发光、
 *          soloJitter low 档（没有冰壳）本体切面的法线打乱量
 *   shell  冰壳：alpha 基础不透明度、fres 轮廓白的不透明度、facet 切面格子（每米几格）与法线打乱量、parallax 两层视差裂纹离表面多深（米）、
 *          bands 三档受光的分界、edgeHdr 霜线亮度
 *   grain / patch / shard 见 FREEZE 与各处注释（冷雾粒子试过：脚下叠到 6–8 层，overdraw 超预算，去掉了，脚下的冷感靠霜斑）
 */
export const FREEZE_LOOK = Object.freeze( {
	body: { tint: 0.88, iceColor: 0x5fb2e8, deepColor: 0x1d4a96, crack: 0.055, crackGain: 0.4, edge: 0.9, soloJitter: 0.7 },
	shell: { alpha: 0.42, fres: 0.45, facet: 9, jitter: 0.85, parallax: [ 0.045, 0.09 ], bands: [ 0.5, 0.8 ], edgeHdr: 1.55, glint: 2.2 }
} );

const L = FREEZE_LOOK;

/** 三平面采样（几何体原始坐标，本体和外扩的壳算出来的值完全一样）。f：每米几次平铺。 */
function triplanar( tex, p, n, f, o = 0 ) {

	const w = pow( abs( n ), vec3( 4 ) );
	const ws = w.div( max( w.x.add( w.y ).add( w.z ), 1e-5 ) );
	return texture( tex, vec2( p.z, p.y ).mul( f ).add( o ) ).mul( ws.x )
		.add( texture( tex, vec2( p.x, p.z ).mul( f ).add( o + 0.37 ) ).mul( ws.y ) )
		.add( texture( tex, vec2( p.x, p.y ).mul( f ).add( o + 0.71 ) ).mul( ws.z ) );

}

/**
 * 冰冻键（本体与壳共用）：d > 0 = 已冻上。U：amount（0..1）、yMin / yMax（几何体高度范围）、thaw（0..1 解冻）。
 * 返回 { d, ice（0..1，含解冻侵蚀）, hN, crack（0..1 裂纹线）, keep }。
 */
function freezeKey( noise, U, p = positionGeometry, n = normalize( normalGeometry ) ) {

	const nz = triplanar( noise, p, n, 0.9 );
	const hN = clamp( p.y.sub( U.yMin ).div( max( U.yMax.sub( U.yMin ), 1e-4 ) ), 0, 1 );
	const front = U.amount.mul( FREEZE.frontK ).sub( FREEZE.frontB );
	const d = front.sub( hN.add( nz.r.sub( 0.5 ).mul( FREEZE.wobble ) ) );
	// 解冻：按另一层大块噪声一块块化掉（thaw 0 → 1：阈值从 −0.15 扫到 1.15，两端确实全显 / 全消）
	const nb = triplanar( noise, p, n, 0.55, 0.19 ).r;
	const keep = smoothstep( U.thaw.mul( 1.3 ).sub( 0.15 ), U.thaw.mul( 1.3 ).sub( 0.09 ), nb );
	const ice = smoothstep( - 0.004, 0.004, d ).mul( keep );
	const crack = float( 1 ).sub( smoothstep( 0.015, L.body.crack, nz.g ) );
	return { d, ice, hN, crack, keep, nb, nz };

}

/**
 * 会被冻住的角色材质（普通场景材质，卡通两档光照）。opts：geometry（算高度范围）或 bounds { yMin, yMax }；color（十六进制，缺省白）·
 * vertexColors（几何体带 color 属性时 true）；noise（缺省 atlasTexture('dissolve_noise')）。
 * 返回材质；material.userData.freeze = { amount, thaw, flash, solo, yMin, yMax }（uniform），冰冻特效写 amount / thaw / flash / solo（没有冰壳时 1）。amount = 0：没冻（平时）。
 */
export function freezeMaterial( { geometry = null, bounds = null, color: baseHex = 0xffffff, vertexColors = false, noise = null } = {} ) {

	if ( ! bounds ) {

		if ( ! geometry ) throw new Error( 'freezeMaterial：要给 geometry 或 bounds { yMin, yMax }' );
		geometry.computeBoundingBox();
		bounds = { yMin: geometry.boundingBox.min.y, yMax: geometry.boundingBox.max.y };

	}

	const tex = noise || atlasTexture( 'dissolve_noise' );
	const U = { amount: uniform( 0 ), thaw: uniform( 0 ), flash: uniform( 1 ), solo: uniform( 0 ), yMin: uniform( bounds.yMin ), yMax: uniform( bounds.yMax ) };
	const B = L.body;
	const m = new MeshToonNodeMaterial();
	const k = freezeKey( tex, U );
	const albedo = vertexColors ? vertexColor().mul( color( baseHex ) ) : color( baseHex );
	// 冰里的身体：本色只留一点（× 0.06，暖光下不发紫）、整体压进冰蓝；越靠下越深（冰厚）
	const lum = dot( albedo, vec3( 0.3, 0.55, 0.15 ) );
	const iced = mix( color( B.deepColor ), color( B.iceColor ), clamp( lum.mul( 1.6 ).add( k.hN.mul( 0.35 ) ), 0, 1 ) ).mul( 0.8 ).add( albedo.mul( 0.06 ) );
	const body = mix( albedo, iced, k.ice.mul( B.tint ) );
	// solo = 1：没有冰壳盖在外面（low 档），本体自己画出冰 —— 按小格子打乱法线的切面（受光三档，亮面朝主光）、
	// 菲涅尔白轮廓（边上白、中间深 → 读成有厚度的透明冰）、顶光方向的小亮斑、白裂纹线；各部件按本色明暗分出深浅（帽子、围巾还读得出）。
	// 只多几次 hash 与点乘，没有多画一层（low 档的 overdraw 不变）
	const cell = floor( positionGeometry.mul( L.shell.facet ) );
	const hc = hash( cell.x.mul( 7.13 ).add( cell.y.mul( 157.1 ) ).add( cell.z.mul( 113.7 ) ) );
	const hd = vec3( hash( hc.mul( 91.3 ) ), hash( hc.mul( 37.9 ).add( 3.1 ) ), hash( hc.mul( 17.3 ).add( 7.7 ) ) ).sub( 0.5 );
	const nF = normalize( normalize( normalWorld ).add( hd.mul( B.soloJitter ) ) );
	const sunDot = dot( nF, vec3( SUN.x, SUN.y, SUN.z ) );
	const lam = sunDot.mul( 0.5 ).add( 0.5 );
	const band = mix( mix( float( 0.55 ), float( 0.9 ), step( 0.45, lam ) ), float( 1.22 ), step( 0.78, lam ) );
	const crackS = float( 1 ).sub( smoothstep( 0.03, 0.085, k.nz.g ) ); // 裂纹比冰壳那层粗一点（没有冰壳的视差裂纹，靠它读出「冰」）
	const fresS = pow( float( 1 ).sub( abs( dot( normalize( normalView ), normalize( positionViewDirection ) ) ) ), 1.8 );
	const rimS = smoothstep( 0.32, 0.55, fresS );
	const specS = smoothstep( 0.9, 0.93, sunDot );
	const soloIce = mix( iced.mul( band ).mul( mix( float( 0.78 ), float( 1.08 ), fresS ) ), color( 0xeaf8ff ), rimS.mul( 0.55 ) );
	const soloBody = mix( albedo, soloIce, k.ice );
	m.colorNode = mix( mix( body, soloBody, U.solo ), color( 0xf4fbff ), mix( k.crack.mul( B.crackGain ), crackS.mul( 0.7 ), U.solo ).mul( k.ice ) );
	// 前沿亮边（自发光；不进 bloom：角色材质不挂特效 MRT）：前沿上方 edge 高度内由白到冰蓝；解冻时裂开的边亮一下
	const front = float( 1 ).sub( smoothstep( 0, FREEZE.edge, k.d ) ).mul( step( 0, k.d ) ).mul( step( U.amount, 0.999 ) ).mul( k.keep );
	const thawEdge = smoothstep( U.thaw.mul( 1.3 ).sub( 0.15 ), U.thaw.mul( 1.3 ).sub( 0.02 ), k.nb ).sub( k.keep ).max( 0 ).mul( step( 0.001, U.thaw ) );
	m.emissiveNode = mix( color( ICE.main ), color( ICE.core ), front ).mul( front.add( thawEdge.mul( 0.6 ) ).mul( B.edge ).mul( U.flash.mul( 0.7 ).add( 0.3 ) ) )
		.mul( smoothstep( - 0.05, 0.0, k.d ) )
		// 冰自己透一点冷光（火把的暖光照上去也还是冰蓝，不发粉）
		.add( color( 0x2f7fd0 ).mul( k.ice.mul( float( 0.3 ).add( k.hN.mul( 0.08 ) ) ) ) )
		// low 档：切面、白轮廓、亮斑、裂纹自己发一点光（暖色火光、正午的白光照上去都还读得出冰的结构）
		.add( soloIce.mul( 0.22 ).add( color( 0xf2fbff ).mul( rimS.mul( 0.3 ).add( specS.mul( 0.75 ) ).add( crackS.mul( 0.22 ) ) ) ).mul( k.ice ).mul( U.solo ) );
	m.userData.freeze = U;
	m.name = 'freeze:body';
	return m;

}

/** 角色恢复原样（演示用：一轮结束、重置时调用）。 */
export function resetFreeze( mesh ) {

	const U = mesh && mesh.material && mesh.material.userData.freeze;
	if ( ! U ) return;
	U.amount.value = 0;
	U.thaw.value = 0;
	U.flash.value = 1;
	U.solo.value = 0;

}

/**
 * 冰壳材质（预乘，只画正面）。uniform 与本体共用一套 freezeKey（同样的 amount / thaw → 前沿、裂开的地方完全对齐），另有 t（秒）、glint（星闪 0..1）、lit（场景亮度 0..1）。
 */
function shellMaterial( U, noise ) {

	const S = L.shell;
	const m = premult( new MeshBasicNodeMaterial( { transparent: true, depthWrite: false, side: FrontSide } ) );
	const n0 = normalize( normalGeometry );
	m.positionNode = positionGeometry.add( n0.mul( U.thick ) );
	const k = freezeKey( noise, U );
	// 切面：按小格子打乱法线（每格一个随机方向）→ 一块块平的冰面；受光三档
	const cell = floor( positionGeometry.mul( S.facet ) );
	const hc = hash( cell.x.mul( 7.13 ).add( cell.y.mul( 157.1 ) ).add( cell.z.mul( 113.7 ) ) );
	const hd = vec3( hash( hc.mul( 91.3 ) ), hash( hc.mul( 37.9 ).add( 3.1 ) ), hash( hc.mul( 17.3 ).add( 7.7 ) ) ).sub( 0.5 );
	const nF = normalize( normalView.add( hd.mul( S.jitter ) ) );
	const v = normalize( positionViewDirection );
	const sunV = U.sunView;
	const lam = dot( nF, sunV ).mul( 0.5 ).add( 0.5 );
	const tone = mix( mix( color( ICE.accent ), color( ICE.main ), step( S.bands[ 0 ], lam ) ), color( 0xb4e6ff ), step( S.bands[ 1 ], lam ) );
	const fres = pow( float( 1 ).sub( abs( dot( nF, v ) ) ), 2.2 );
	const rim = smoothstep( 0.42, 0.62, fres ); // 硬边的白轮廓（卡通）
	// 视差裂纹：在表面下 parallax 米处取裂纹（沿视线往里挪），两层错开 → 有厚度、在折光
	const vg = normalize( U.viewGeom.sub( positionGeometry ) );
	const deep = ( dz, f, o ) => float( 1 ).sub( smoothstep( 0.012, 0.045, triplanar( noise, positionGeometry.sub( vg.mul( dz ) ), n0, f, o ).g ) );
	const c1 = deep( S.parallax[ 0 ], 1.25, 0.11 ), c2 = deep( S.parallax[ 1 ], 0.8, 0.53 );
	const inner = max( c1.mul( 0.55 ), c2.mul( 0.32 ) );
	// 霜线（前沿亮边）与星闪
	const band = float( 1 ).sub( smoothstep( 0, FREEZE.edge * 0.8, k.d ) ).mul( step( 0, k.d ) ).mul( step( U.amount, 0.999 ) ).mul( k.keep );
	const spark = step( 0.965, hash( hc.mul( 3.7 ).add( floor( U.t.div( FREEZE.glint.every ) ) ) ) ).mul( U.glint ).mul( smoothstep( 0.2, 0.5, lam ) );
	const lit = U.lit;
	const a = k.ice.mul( float( S.alpha ).add( rim.mul( S.fres ) ).add( inner.mul( 0.22 ) ).add( k.crack.mul( 0.18 ) ) ).add( band.mul( 0.6 ) ).min( 0.95 );
	// 亮场里冰的深档更深一点（白地上读得出冰的体积），暗场里本色提一点
	const base = mix( tone, tone.mul( 0.8 ), lit ).add( color( 0xe8f8ff ).mul( rim.mul( 0.6 ).add( inner.mul( 0.3 ) ).add( k.crack.mul( 0.2 ) ) ) );
	const hot = color( ICE.core ).mul( band.mul( S.edgeHdr ).add( spark.mul( S.glint ) ).mul( U.flash ) );
	m.colorNode = base.mul( a ).add( hot.mul( k.ice.max( band ) ) );
	m.opacityNode = a;
	m.name = 'vfx:freeze:shell';
	return m;

}

/** 霜斑材质（贴地预乘）：r（面片 uv 到中心）按 U.patch 长大，边缘按噪声淡出；冰裂纹细线。 */
function patchMaterial( U, noise ) {

	const m = premult( new MeshBasicNodeMaterial( { transparent: true, depthWrite: false } ) );
	const q = uv().sub( 0.5 ).mul( 2 );
	const r = length( q );
	const nz = texture( noise, positionWorld.xz.mul( 0.9 ) );
	const edge = U.patch.mul( 0.82 ).add( nz.r.sub( 0.5 ).mul( 0.28 ) );
	const inside = float( 1 ).sub( smoothstep( edge.sub( 0.22 ), edge, r ) );
	const crack = float( 1 ).sub( smoothstep( 0.012, 0.05, texture( noise, positionWorld.xz.mul( 1.6 ).add( 0.3 ) ).g ) );
	const keep = smoothstep( U.thaw.mul( 1.3 ).sub( 0.15 ), U.thaw.mul( 1.3 ).sub( 0.02 ), texture( noise, positionWorld.xz.mul( 0.45 ).add( 0.6 ) ).r );
	const lit = U.lit;
	const a = inside.mul( mix( float( 0.38 ), float( 0.5 ), lit ).add( crack.mul( 0.25 ) ) ).mul( keep );
	const col = mix( color( 0xbfe8ff ), color( 0xf2fbff ), crack ).mul( mix( float( 0.75 ), float( 0.95 ), lit ) );
	m.colorNode = col.mul( a );
	m.opacityNode = a;
	m.name = 'vfx:freeze:patch';
	return m;

}

/** 碎冰材质：卡通受光（主光方向点乘分两档）、白边；每块的缩放在实例矩阵里（缩没 = 消失）。 */
function shardMaterial( U ) {

	const m = new MeshBasicNodeMaterial();
	const nW = normalize( normalView );
	const lam = dot( nW, U.sunView ).mul( 0.5 ).add( 0.5 );
	const v = normalize( positionViewDirection );
	const rim = step( 0.55, pow( float( 1 ).sub( abs( dot( nW, v ) ) ), 1.5 ) );
	const tone = mix( mix( color( ICE.accent ), color( ICE.main ), step( 0.45, lam ) ), color( 0xdaf3ff ), step( 0.72, lam ) );
	m.colorNode = mix( tone, color( 0xf2fbff ), rim.mul( U.flash.mul( 0.6 ).add( 0.3 ) ) );
	m.name = 'vfx:freeze:shards';
	return m;

}

/** 按几何体的高度分 bins 格，记每格离中心最远的水平半径（霜粒、碎冰从这一圈出）。返回 { radius: Float32Array, yMin, yMax, cx, cz }。 */
export function bodyProfile( geometry, bins = 24 ) {

	const pos = geometry.attributes.position;
	geometry.computeBoundingBox();
	const bb = geometry.boundingBox, yMin = bb.min.y, yMax = bb.max.y;
	const cx = ( bb.min.x + bb.max.x ) / 2, cz = ( bb.min.z + bb.max.z ) / 2;
	const radius = new Float32Array( bins );
	for ( let i = 0; i < pos.count; i ++ ) {

		const y = pos.getY( i ), b = Math.min( bins - 1, Math.max( 0, Math.floor( ( y - yMin ) / ( yMax - yMin ) * bins ) ) );
		radius[ b ] = Math.max( radius[ b ], Math.hypot( pos.getX( i ) - cx, pos.getZ( i ) - cz ) );

	}

	return { radius, yMin, yMax, cx, cz, bins };

}

/** 归一化高度 h 处的身体半径（米，几何体坐标）。 */
export function profileRadius( prof, h ) {

	const b = Math.min( prof.bins - 1, Math.max( 0, Math.floor( h * prof.bins ) ) );
	return prof.radius[ b ];

}

const _m = new Matrix4(), _q = new Quaternion(), _e = new Euler(), _s = new Vector3(), _p = new Vector3(), _v = new Vector3();

export class FreezeInstance extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		if ( ! def.geometry ) throw new Error( 'freezeDef：要给 geometry（被冻住的角色几何）' );
		const geo = def.geometry.clone(); // 实例自己的一份（dispose 时释放，不碰角色的）
		this.prof = bodyProfile( geo );
		const noise = atlasTexture( 'dissolve_noise' );
		this.U = {
			amount: uniform( 0 ), thaw: uniform( 0 ), flash: uniform( 1 ), yMin: uniform( this.prof.yMin ), yMax: uniform( this.prof.yMax ),
			thick: uniform( FREEZE.thickness ), t: uniform( 0 ), glint: uniform( 0 ), lit: uniform( 0 ), patch: uniform( 0 ),
			sunView: uniform( new Vector3( 0, 1, 0 ) ), viewGeom: uniform( new Vector3( 0, 0, 5 ) )
		};
		this.shell = this.addMesh( new Mesh( geo, shellMaterial( this.U, noise ) ), 0.35 );
		this.shell.matrixAutoUpdate = false;
		this.shell.renderOrder = RENDER_ORDER.body;
		const pg = new PlaneGeometry( 2, 2 );
		pg.rotateX( - Math.PI / 2 );
		this.patch = this.addMesh( new Mesh( pg, patchMaterial( this.U, noise ) ), 0.1 );
		this.patch.renderOrder = RENDER_ORDER.ground;
		const dot = radialTexture( { size: 32, power: 1.6 } );
		const G = FREEZE.grains;
		this.grains = this.addSystem( rateSystem( {
			material: additiveMaterial( dot, { emissive: 0.6 } ),
			life: G.life, speed: [ 0.25, 0.9 ], startSize: G.size, shape: new SphereEmitter( { radius: 0.03, thickness: 1 } ),
			color: gradient( [ [ 0, 1, 1, 1, 0 ], [ 0.1, 1, 1, 1, 1 ], [ 0.6, 1, 1, 1, 0.8 ], [ 1, 1, 1, 1, 0 ] ] ),
			size: curveKeys( [ [ 0, 0.5 ], [ 0.15, 1 ], [ 1, 0.25 ] ] ),
			shade: { shape: 'star', ramp: [ [ 0, ICE.core ], [ 0.5, 0xc8eeff ], [ 1, ICE.main ] ], hdr: [ [ 0, 1.6 ], [ 1, 0.7 ] ] },
			force: [ 0, - 1, 0, 2.2 ], damp: 2.5, renderOrder: RENDER_ORDER.sparks
		} ), { layer: 'sparks', baseRate: G.rate } );
		this.shards = this.addInstanced( new OctahedronGeometry( 1, 0 ), shardMaterial( this.U ), FREEZE.shards.high, 0.15 );
		this.shards.renderOrder = RENDER_ORDER.body;
		this.pieces = Array.from( { length: FREEZE.shards.high }, () => ( { p: new Vector3(), v: new Vector3(), r: new Vector3(), w: new Vector3(), s: 1, bounced: false } ) );
		this.target = null;
		this.ring = 0;

	}

	/**
	 * params：{ target（用 freezeMaterial 的网格）, thawAt = D8_BEATS.thaw（解冻时刻，秒，从出场起）, floorY = 0, key?（随机量取哪一份，见下）}
	 * 目标此刻已经冻了一部分（重复释放）时从那个高度接着冻（进度按 freezeAmount 反解出起始时刻）。
	 */
	start( p ) {

		const tgt = p.target;
		if ( ! tgt || ! tgt.material || ! tgt.material.userData.freeze ) throw new Error( 'freezeDef spawn：target 要是用 freezeMaterial 的网格' );
		this.target = tgt;
		this.TU = tgt.material.userData.freeze;
		// key：这次冰冻的随机量（霜粒、碎冰）取哪一份；给了就不按出生序号（演示每轮传同一个 → 整轮循环逐像素相同）
		if ( p.key !== undefined && p.key !== null ) this.rng.reset( deriveSeed( this.director.seed, this.def.id + ':key', p.key ) );
		this.floorY = p.floorY ?? 0;
		this.thawAt = p.thawAt ?? D8_BEATS.thaw;
		// 接着冻：已经冻到的进度（解冻中的话按还剩多少冰折算）
		const was = this.TU.amount.value * ( 1 - this.TU.thaw.value );
		let t0 = 0;
		if ( was > 0 ) {

			let lo = 0, hi = FREEZE.duration;
			for ( let i = 0; i < 24; i ++ ) {

				const mid = ( lo + hi ) / 2;
				if ( freezeAmount( mid ) < was ) lo = mid; else hi = mid;

			}

			t0 = lo;

		}

		this.t = t0;
		this.ts = 0;
		this.phase = 'freeze';
		this.flash = this.director.requestFlash( 1 );
		this.U.flash.value = this.flash;
		this.TU.flash.value = this.flash;
		this.TU.thaw.value = 0;
		this.U.thaw.value = 0;
		this.U.glint.value = 0;
		const amb = this.director.ambientLight( 0.5 );
		this.U.lit.value = sceneLit( amb.lum );
		this.U.thick.value = FREEZE.thickness; // 几何体坐标；壳跟着目标的世界矩阵缩放
		tgt.updateMatrixWorld( true );
		this.shell.matrix.copy( tgt.matrixWorld );
		this.shell.matrixWorldNeedsUpdate = true;
		this.shell.visible = this.director.tier !== 'low'; // low 档不出冰壳（只靠角色材质冻上 + 霜斑 + 霜粒：overdraw 留 1 层余量）
		// 霜斑：目标脚下
		_p.set( this.prof.cx, this.prof.yMin, this.prof.cz ).applyMatrix4( tgt.matrixWorld );
		this.feet = _p.clone().setY( this.floorY );
		this.patch.position.set( this.feet.x, this.floorY + 0.012 * this.scale, this.feet.z );
		this.patch.scale.setScalar( FREEZE.patch.radius * this.scale * 1.25 );
		this.patch.visible = true;
		this.shards.count = 0;
		this.shardsLive = false;
		this.onTier( this.director.tier );
		this.update( ZERO_DT );

	}

	onTier( tier ) {

		this.tier = tier;
		if ( this.phase === 'freeze' || this.phase === 'thaw' ) this.shell.visible = tier !== 'low';
		if ( this.TU ) this.TU.solo.value = tier === 'low' ? 1 : 0;

	}

	_ringPoint( h, out ) {

		const P = this.prof;
		const r = profileRadius( P, Math.min( 0.999, Math.max( 0, h ) ) ) * 1.04;
		const a = this.rng.range( 0, Math.PI * 2 );
		out.set( P.cx + Math.cos( a ) * r, P.yMin + h * ( P.yMax - P.yMin ), P.cz + Math.sin( a ) * r ).applyMatrix4( this.target.matrixWorld );
		return out;

	}

	update( dt ) {

		const U = this.U, TU = this.TU;
		this.t += dt.core;
		const t = this.t;
		U.t.value = t;
		// 相机信息（冰壳的视差、受光在视空间里算）：主光方向转到视空间、相机位置转到壳的几何体坐标
		const cam = this.director.camera;
		U.sunView.value.copy( SUN ).transformDirection( cam.matrixWorldInverse );
		_m.copy( this.shell.matrix ).invert();
		U.viewGeom.value.setFromMatrixPosition( cam.matrixWorld ).applyMatrix4( _m );
		// 碎冰阶段角色已经化开（amount 归 0），不再写回（否则一化开又整个冻上）
		const amount = this.phase === 'shards' ? 0 : freezeAmount( t );
		U.amount.value = amount;
		if ( this.phase !== 'shards' ) TU.amount.value = amount;
		// 霜斑：冻的过程中长大（比前沿快一点，脚一冻上地面就结霜）
		U.patch.value = Math.min( 1, t / ( FREEZE.duration * FREEZE.patch.grow ) );
		const forming = amount < 0.999 && this.phase === 'freeze';
		// 霜粒：从前沿那一圈出（每步换一个角度；发射率乘放行系数）
		const front = freezeFront( amount );
		if ( forming && front > 0 ) {

			this._ringPoint( Math.min( 0.98, front ), this.grains.ps.emitter.position );
			this.grains.phase = this.flash;

		} else this.grains.phase = 0;

		U.glint.value = this.phase === 'freeze' && ! forming ? this.flash : 0;
		if ( this.phase === 'freeze' && t >= this.thawAt ) this._thaw();
		if ( this.phase === 'thaw' ) {

			this.ts += dt.core;
			const x = thawAmount( this.ts );
			U.thaw.value = x;
			TU.thaw.value = x;
			if ( x >= 1 ) {

				this.phase = 'shards';
				TU.amount.value = 0;
				TU.thaw.value = 0;
				this.shell.visible = false;
				this.patch.visible = false;

			}

		}

		if ( this.shardsLive ) this._updateShards( dt.sparks );
		if ( this.phase === 'shards' ) {

			this.st = ( this.st || 0 ) + dt.core;
			return this.shardsLive || this.liveParticles() > 0;

		}

		return true;

	}

	_thaw() {

		this.phase = 'thaw';
		this.ts = 0;
		this.st = 0;
		// 碎冰：从身上随机一圈崩出（数量按档位）
		const n = FREEZE.shards[ this.tier ] ?? FREEZE.shards.high;
		const P = this.prof;
		for ( let i = 0; i < n; i ++ ) {

			const c = this.pieces[ i ];
			const h = this.rng.range( 0.08, 0.95 );
			this._ringPoint( h, c.p );
			_v.set( c.p.x - this.feet.x, 0, c.p.z - this.feet.z ).normalize();
			const sp = this.rng.range( 0.6, 1.7 ) * this.scale;
			c.v.set( _v.x * sp, this.rng.range( 0.6, 2.2 ) * this.scale, _v.z * sp );
			c.r.set( this.rng.range( 0, 6.28 ), this.rng.range( 0, 6.28 ), this.rng.range( 0, 6.28 ) );
			c.w.set( this.rng.range( - 9, 9 ), this.rng.range( - 9, 9 ), this.rng.range( - 9, 9 ) );
			c.s = this.rng.range( 0.035, 0.07 ) * this.scale * ( 0.7 + 0.3 * P.radius[ Math.floor( h * P.bins ) ] / 0.3 );
			c.bounced = false;

		}

		this.shardN = n;
		this.shardT = 0;
		this.shardsLive = n > 0;

	}

	_updateShards( dt ) {

		const F = FREEZE.shards;
		this.shardT += dt;
		const x = this.shardT / F.life;
		let live = 0;
		for ( let i = 0; i < this.shardN; i ++ ) {

			const c = this.pieces[ i ];
			c.v.y -= F.gravity * this.scale * dt;
			c.p.addScaledVector( c.v, dt );
			if ( c.p.y < this.floorY + c.s * 0.6 ) {

				c.p.y = this.floorY + c.s * 0.6;
				if ( ! c.bounced ) {

					c.v.y = - c.v.y * 0.3;
					c.bounced = true;

				} else c.v.y = 0;

				c.v.x *= 0.6;
				c.v.z *= 0.6;
				c.w.multiplyScalar( 0.5 );

			}

			c.r.addScaledVector( c.w, dt );
			const k = x < 0.7 ? 1 : Math.max( 0, 1 - ( x - 0.7 ) / 0.3 );
			_q.setFromEuler( _e.set( c.r.x, c.r.y, c.r.z ) );
			_s.set( c.s, c.s * 1.5, c.s ).multiplyScalar( k );
			_m.compose( c.p, _q, _s );
			this.shards.setMatrixAt( i, _m );
			if ( k > 0 ) live ++;

		}

		this.shards.count = this.shardN;
		this.shards.instanceMatrix.needsUpdate = true;
		this.shards.visible = live > 0;
		if ( x >= 1 ) {

			this.shardsLive = false;
			this.shards.visible = false;
			this.shards.count = 0;

		}

	}

	onHide() {

		this.shardsLive = false;

	}

	/** 检查用：进度、前沿、阶段、放行的闪光、碎冰数。 */
	inspect() {

		return {
			phase: this.phase, t: +( this.t || 0 ).toFixed( 4 ), amount: +this.U.amount.value.toFixed( 4 ), front: +freezeFront( this.U.amount.value ).toFixed( 4 ),
			thaw: +this.U.thaw.value.toFixed( 4 ), flash: this.flash, shards: this.shardN || 0, grains: this.grains.ps.particleNum, emitters: this.systems.length
		};

	}

}

/** 层清单（冰冻起 = 0）。hdr：霜线 1.55、霜粒 1.6、星闪 2.2（单颗 0.22 s）、冰壳 1、霜斑 0.95、冷雾 0。 */
export const FREEZE_LAYER_LIST = Object.freeze( [
	{ id: 'body', role: 'body', start: 0, life: FREEZE.duration, blend: 'normal', hdr: 1 },
	{ id: 'shell', role: 'core', start: 0, life: 3.6, blend: 'premult', hdr: 1, parts: 'shell' },
	{ id: 'edge', role: 'flash', start: 0, life: FREEZE.duration, blend: 'premult', hdr: L.shell.edgeHdr, parts: 'shell' },
	{ id: 'patch', role: 'ground', start: 0.02, life: 3.6, blend: 'premult', hdr: 0.95, parts: 'patch' },
	{ id: 'grains', role: 'sparks', start: 0.05, life: FREEZE.duration + FREEZE.grains.life[ 1 ], blend: 'additive', hdr: 1.6, parts: 'grains' },
	{ id: 'shards', role: 'body', start: D8_BEATS.thaw, life: FREEZE.shards.life, blend: 'normal', hdr: 1, parts: 'shards' }
] );

/** 冰冻预设（N4）：geometry = 被冻住的角色几何（壳按它克隆）。priority status；出场申请一份闪光（被拒时不发亮）。 */
export function freezeDef( { id = 'freeze', geometry, maxPool = 3, preload = 1 } = {} ) {

	return {
		id, priority: PRIORITY.status, maxPool, preload, geometry,
		layerList: FREEZE_LAYER_LIST,
		layerLint: { dark: false },
		budget: { maxParticles: 260 },
		timeline: { first: 0, last: FREEZE.duration, end: D8_BEATS.thaw + FREEZE.thaw + FREEZE.shards.life },
		flashes: [ 0 ],
		hitstop: { core: 'realtime', sparks: 'freeze', ambient: 0.05 },
		factory: ( director, def ) => new FreezeInstance( director, def )
	};

}
