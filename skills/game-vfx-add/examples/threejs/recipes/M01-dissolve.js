// M01 —— 溶解（dissolveMaterial + dissolveDef；D3「溶解消失」，S8 暗黑，N9 节拍 burst）
// 思路出自 rollshade src/runtime/statuses.ts dissolveField / dissolveTick（MIT，G2 §1.1）：噪声 + 高度和进度比较，maskNode 丢片元，
// 边缘亮线写 emissive 进 MRT（vfx-matrix M01）。参数与纯函数在 dissolve-core.js（Node 单测 tests/engine/d3.test.mjs）。
//
// 两半：
//   dissolveMaterial(opts)   游戏给「会被溶解的角色」用的材质（普通场景材质，不是特效材质）：平时 thr = −1 整个都在；
//                            溶解时 d = key − thr <= 0 的片元被 maskNode 丢掉（S10：阴影跟着同步），边缘带往前一段烧焦发暗、裂纹透出暗紫光，
//                            剖开后看到的背面画成焦黑的内壁。溶解作用在角色自己的材质上，不另做一张面片。
//   dissolveDef(opts)        特效预设：spawn( id, { target } )，target 是用 dissolveMaterial 的网格。实例驱动 target 材质的阈值，
//                            自己再画四样东西 ——
//     edge   边缘发光壳：和 target 同一份几何、沿法线外扩 4 mm 的加法网格（只画正面），只在边缘带里出片元（maskNode，overdraw 只数带里的），
//            白热细芯 → 紫 → 深紫，写 emissive 进选择性 bloom（low 档没有 bloom，壳照画）
//     embers 余烬：从「此刻正在边缘带里」的表面点出生的细小发光碎屑（BandEmitter），被热气托着往上飘、湍流打卷，白 → 紫 → 深紫熄灭
//     ash    灰烬：同样从边缘带出生的不规则焦黑碎片（ash_flakes 图集，每片一个随机形状），刚掉下来烧边还亮、翻转、慢慢被噪声啃碎
//     wisp   魂烟：少量大而淡的紫烟从前沿升起（S8 N9「灰烬溶解，灵魂上升」）
//     light  跟着前沿往下走的紫色光源（光池），强度跟前沿扫过的表面宽度走
//   节奏（1.6 s，N9 模板 1.6–3.6 s 节拍 burst；粒子再散 1.35 s，整段约 2.95 s）：
//     起势 0–0.2 s   头顶先烤热（烧焦区和裂纹先亮），前沿从头顶的一小块烧进去，余烬零星
//     主体 0.2–1.3 s 前沿起伏着往下扫，躯干最宽处灰和余烬最多（发射率 = 带里的表面占比 × 前沿速度）
//     收尾 1.3–1.6 s 前沿慢下来，脚下最后几块残片被边缘吃掉；之后只剩灰和余烬飘散、熄灭
// 三档：high / med 全部（med 撒点少、粒子 × 0.6、bloom 半分辨率）；low 粒子 × 0.3（Director 档位乘子）、不出魂烟、没有 bloom（边缘不进 bloom）。
import { Mesh, BoxGeometry, MeshStandardNodeMaterial, MeshBasicNodeMaterial, AdditiveBlending, DoubleSide, FrontSide, Color, Vector3, Quaternion, Matrix4 } from 'three/webgpu';
import {
	uniform, texture, positionGeometry, normalGeometry, vec2, vec3, vec4, float, abs, pow, clamp, mix, smoothstep, select, frontFacing, color, vertexColor,
	normalize, max, min, dFdx, dFdy
} from 'three/tsl';
import { VFXInstance, PRIORITY } from '../director.js';
import { envelope } from '../envelope.js';
import { colorRamp } from '../fx-nodes.js';
import { atlasTexture } from '../atlas.js';
import { PALETTE } from '../palette.js';
import { rateSystem, additiveMaterial, premultMaterial, curveKeys, RenderMode } from './K01-quarks.js';
import {
	DISSOLVE, dissolveProgress, dissolveSpeed, thresholdRange, thresholdAt, noiseSampler, surfaceTable, bandRange, bandRate, bandHeight, BandEmitter
} from './dissolve-core.js';

export { DISSOLVE, dissolveProgress, dissolveSpeed, thresholdRange, thresholdAt, noiseSampler, surfaceTable, bandRange, bandRate, bandHeight, BandEmitter };

const DARK = PALETTE.dark;
const ZERO_DT = Object.freeze( { h: 0, core: 0, sparks: 0, ambient: 0 } );

/**
 * 画法参数（看图定，暂定）：
 *   body   角色材质：charColor 烧焦色、char 烧焦区最深处压暗多少；crack 裂纹（贴图 G 通道 < crack 的胞边）、crackGlow 裂纹发光强度（深紫；
 *          主紫 × 1.4 时烧焦区整片发亮、读成一团紫雾，第 8 版）；band 边缘带在本体上的自发光
 *          （不进 bloom，low 档没有 bloom 时也看得见一条亮边）；interior 剖开后的内壁色
 *   edge   发光壳：inflate 外扩（米）、fringe 前沿外侧（已烧掉那一侧）留的一点余辉（edge 的比例）、cut 带子画到边缘带的多少（外沿那段很暗，
 *          不画省片元）、只画正面（剖开后的内壁那一圈靠本体材质自己的边缘自发光；壳也画背面时躯干那一段叠 4–5 层，过 low 档 overdraw 上限 3，第 3 版实测）、hdr 白热芯 / 主色倍率、
 *          coreW 白热芯宽（edge 的比例，约 0.013 key ≈ 4 cm）、bloom 写进 emissive 的倍率、ignite 起势时点燃的时长（秒）
 *   embers / ash / wisp   粒子：rate 每秒（high 档、发射率倍数 1 时）、life 秒、size 米、push / lift / spread 出生速度（米 / 秒）
 *   light  前沿光源：peak 强度（× 前沿宽度倍数）、distance 米、front 往相机一侧挪多少米、up 比前沿高多少米（离表面太近会把胸口照成一块白斑，第 2 版）、floor 最低离脚底多少米、env 包络
 */
export const DISSOLVE_LOOK = Object.freeze( {
	body: { charColor: 0x0a0610, char: 0.88, crack: 0.07, crackGlow: 1.2, band: 0.7, interior: 0x120a18, roughness: 0.78, metalness: 0.12 },
	edge: { inflate: 0.004, fringe: 0.2, cut: 0.8, coreW: 0.26, hdr: { core: 3.0, main: 1.7 }, bloom: 0.9, ignite: 0.14 },
	embers: { rate: 150, life: [ 0.55, 1.25 ], size: [ 0.012, 0.036 ], push: [ 0.05, 0.35 ], lift: [ 0.3, 0.85 ], spread: 0.3, buoy: 0.9, damp: 1.3 },
	ash: { rate: 75, life: [ 0.85, 1.4 ], size: [ 0.03, 0.08 ], push: [ 0.1, 0.45 ], lift: [ 0.05, 0.4 ], spread: 0.25, buoy: 0.3 },
	wisp: { rate: 9, life: [ 1.1, 1.6 ], size: [ 0.12, 0.22 ], push: [ 0.02, 0.1 ], lift: [ 0.5, 0.9 ], spread: 0.08, alpha: 0.28 },
	light: { peak: 4, distance: 5, front: 1.0, up: 0.25, floor: 0.7, env: { attack: 0.2, hold: 1.25, release: 0.45 } }
} );

const L = DISSOLVE_LOOK;

/** 层清单（E8）。起始时刻：本体 0、壳 0.02（前沿进表面）、光 0.04、余烬 0.1、灰 0.22、魂烟 0.34。 */
export const DISSOLVE_LAYER_LIST = Object.freeze( [
	{ id: 'char', role: 'body', start: 0, life: DISSOLVE.duration, blend: 'normal', hdr: 1 },
	{ id: 'edge', role: 'core', start: 0.02, life: DISSOLVE.duration, blend: 'additive', hdr: L.edge.hdr.core, parts: 'shell' },
	{ id: 'light', role: 'light', start: 0.04, life: L.light.env.attack + L.light.env.hold + L.light.env.release, blend: 'none', hdr: 0 },
	{ id: 'embers', role: 'sparks', start: 0.1, life: DISSOLVE.duration - 0.1 + L.embers.life[ 1 ], blend: 'additive', hdr: 2.8, parts: 'embers' },
	{ id: 'ash', role: 'smoke', start: 0.22, life: DISSOLVE.duration - 0.22 + L.ash.life[ 1 ], blend: 'premult', hdr: 1.4, parts: 'ash' },
	{ id: 'wisp', role: 'body', start: 0.34, life: DISSOLVE.duration - 0.34 + L.wisp.life[ 1 ], blend: 'additive', hdr: 0.9, parts: 'wisp' }
] );

/**
 * 溶解键的节点（和 dissolve-core.js dissolveKey 同一套常数；GPU 端多一层细颗粒）。用几何体原始坐标（positionGeometry / normalGeometry），
 * 本体和外扩的壳算出来的键完全一样。返回 { key, crack, grain, slope }：slope = 平滑部分（不含细颗粒）在表面上的梯度大小（每米），
 * 用屏幕空间导数估（沿屏幕 x / y 两个方向的方向导数合起来）；bandWidth 拿它把带宽限在 DISSOLVE.spatial 米以内。
 */
export function dissolveKeyNode( noise, U, P = DISSOLVE ) {

	const p = positionGeometry, n = normalize( normalGeometry );
	const w = pow( abs( n ), vec3( 4 ) );
	const ws = w.div( max( w.x.add( w.y ).add( w.z ), 1e-5 ) );
	const tri = ( f, o ) => texture( noise, vec2( p.z, p.y ).mul( f ).add( vec2( o[ 0 ][ 0 ], o[ 0 ][ 1 ] ) ) ).mul( ws.x )
		.add( texture( noise, vec2( p.x, p.z ).mul( f ).add( vec2( o[ 1 ][ 0 ], o[ 1 ][ 1 ] ) ) ).mul( ws.y ) )
		.add( texture( noise, vec2( p.x, p.y ).mul( f ).add( vec2( o[ 2 ][ 0 ], o[ 2 ][ 1 ] ) ) ).mul( ws.z ) );
	const base = tri( P.freq, P.offsets );
	const fine = tri( P.detail.freq, [ [ 0.61, 0.17 ], [ 0.23, 0.83 ], [ 0.79, 0.47 ] ] );
	const hN = clamp( p.y.sub( U.yMin ).div( max( U.yMax.sub( U.yMin ), 1e-4 ) ), 0, 1 );
	const smooth = float( P.height ).mul( float( 1 ).sub( hN ) ).add( base.r.mul( P.noise ) );
	const key = smooth.add( fine.b.sub( 0.5 ).mul( P.detail.amp * 2 ) );
	const gx = dFdx( smooth ).div( max( dFdx( p ).length(), 1e-6 ) );
	const gy = dFdy( smooth ).div( max( dFdy( p ).length(), 1e-6 ) );
	return { key, crack: base.g, grain: fine.b, slope: vec2( gx, gy ).length() };

}

/** key 单位的带宽：min(width, slope × meters)（平台处收窄，见 DISSOLVE.spatial）。 */
export function bandWidth( slope, width, meters ) {

	return max( min( float( width ), slope.mul( meters ) ), 1e-4 );

}

/**
 * 会被溶解的角色材质（普通场景材质）。opts：
 *   geometry（算 y 范围）或 bounds { yMin, yMax }；color（十六进制，缺省白）· vertexColors（几何体带 color 属性时 true）；
 *   noise（缺省 atlasTexture('dissolve_noise')）；roughness / metalness。
 * 返回材质；material.userData.dissolve = { thr, heat, yMin, yMax }（uniform），溶解特效写 thr / heat。thr = −1：完整（平时）。
 */
export function dissolveMaterial( { geometry = null, bounds = null, color: baseHex = 0xffffff, vertexColors = false, noise = null, roughness = L.body.roughness, metalness = L.body.metalness } = {} ) {

	if ( ! bounds ) {

		if ( ! geometry ) throw new Error( 'dissolveMaterial：要给 geometry 或 bounds { yMin, yMax }' );
		geometry.computeBoundingBox();
		bounds = { yMin: geometry.boundingBox.min.y, yMax: geometry.boundingBox.max.y };

	}

	const tex = noise || atlasTexture( 'dissolve_noise' );
	const U = { thr: uniform( - 1 ), heat: uniform( 0 ), yMin: uniform( bounds.yMin ), yMax: uniform( bounds.yMax ) };
	const B = L.body, E = DISSOLVE.edge;
	const m = new MeshStandardNodeMaterial( { roughness, metalness, side: DoubleSide } );
	const { key, crack, slope } = dissolveKeyNode( tex, U );
	const d = key.sub( U.thr );
	m.maskNode = d.greaterThan( 0 );
	const w = bandWidth( slope, E, DISSOLVE.spatial.edge );
	const x = d.div( w ); // 0 = 前沿，1 = 边缘带外沿
	const cw = bandWidth( slope, DISSOLVE.char, DISSOLVE.spatial.char );
	const charK = float( 1 ).sub( smoothstep( w, w.add( cw ), d ) ); // 1 = 紧贴边缘带，0 = 还没烤到
	const albedo = vertexColors ? vertexColor().mul( color( baseHex ) ) : color( baseHex );
	const front = mix( albedo, color( B.charColor ), charK.mul( B.char ) );
	m.colorNode = select( frontFacing, front, color( B.interior ) );
	const band = pow( float( 1 ).sub( clamp( x, 0, 1 ) ), 2 );
	const crackK = float( 1 ).sub( smoothstep( 0.02, B.crack, crack ) ).mul( pow( charK, 1.5 ) ).mul( U.heat );
	const glow = colorRamp( clamp( x, 0, 1 ), [ [ 0, DARK.hi ], [ 0.35, DARK.main ], [ 1, DARK.deep ] ] ).mul( band.mul( B.band ) )
		.add( color( DARK.deep ).mul( crackK.mul( B.crackGlow ) ) );
	m.emissiveNode = glow.mul( U.heat );
	m.userData.dissolve = U;
	return m;

}

/** 发光壳材质（特效材质，加法）：和本体同一个键，只在边缘带里出片元。U = { thr, heat, yMin, yMax }（实例自己的一份，和 target 同值）。 */
function shellMaterial( noise, U ) {

	const E = DISSOLVE.edge, S = L.edge;
	const m = new MeshBasicNodeMaterial( { transparent: true, depthWrite: false, blending: AdditiveBlending, side: FrontSide } );
	m.positionNode = positionGeometry.add( normalize( normalGeometry ).mul( S.inflate ) );
	const { key, grain, slope } = dissolveKeyNode( noise, U );
	const x = key.sub( U.thr ).div( bandWidth( slope, E, DISSOLVE.spatial.edge ) );
	m.maskNode = x.greaterThan( - S.fringe ).and( x.lessThan( S.cut ) );
	const band = pow( float( 1 ).sub( smoothstep( 0, 1, x ) ), 1.4 ).mul( smoothstep( - S.fringe, 0, x ) );
	const hot = float( 1 ).sub( smoothstep( 0, S.coreW, x ) );
	const ramp = colorRamp( clamp( x, 0, 1 ), [ [ 0, DARK.core ], [ 0.14, DARK.hi ], [ 0.4, DARK.main ], [ 0.78, DARK.deep ], [ 1, DARK.accent ] ] );
	const gain = mix( float( S.hdr.main ), float( S.hdr.core ), hot ).mul( grain.mul( 0.6 ).add( 0.7 ) ).mul( U.heat );
	m.colorNode = vec4( ramp.mul( gain ), band );
	return m;

}

// 粒子着色（shade.node）：用灰烬图集的通道自己配色。inputs.a 已含贴图覆盖度 × 粒子 alpha × 侵蚀
const EMBER_RAMP = [ [ 0, DARK.core ], [ 0.18, DARK.hi ], [ 0.5, DARK.main ], [ 1, DARK.deep ] ];
function emberNode( { age, seed, tex, a } ) {

	const hdr = mix( float( 2.8 ), float( 0.7 ), smoothstep( 0, 1, age ) );
	const flick = seed.mul( 61.7 ).add( age.mul( 23.0 ) ).sin().mul( 0.2 ).add( 0.85 );
	const alpha = a.mul( float( 1 ).sub( smoothstep( 0.72, 1, age ) ) );
	return { rgb: colorRamp( age, EMBER_RAMP ).mul( hdr ).mul( tex.r.mul( 0.4 ).add( 0.6 ) ).mul( flick ), a: alpha };

}

/** 灰烬受光（场景环境光，D3 实例 start 时按 Director.ambientLight 写；同一场景共用一份）。 */
export const ASH_LIGHT = uniform( 0.3 );
function ashNode( { age, tex, a } ) {

	const lit = ASH_LIGHT.mul( tex.b.mul( 0.55 ).add( 0.45 ) ).mul( tex.g.mul( 0.5 ).add( 0.5 ) );
	const base = color( 0x2a2230 ).mul( lit.mul( 1.6 ).add( 0.05 ) );
	// 烧边冷却得比碎片本身慢一点（暗场里灰烬只靠这一圈亮边读出来；第 4 版 0.32 时掉下来不久就看不见了）
	const burn = float( 1 ).sub( smoothstep( 0, 0.5, age ) ).mul( tex.r );
	const glow = mix( color( DARK.hi ), color( DARK.main ), smoothstep( 0, 0.22, age ) ).mul( burn.mul( 1.4 ) );
	return { rgb: base.add( glow ).mul( a ), a };

}

const WISP_RAMP = [ [ 0, DARK.hi ], [ 0.35, DARK.main ], [ 1, DARK.deep ] ];

/** 网格 → 撒点表（同一份几何、同一个点数只算一次；所有实例共用）。 */
const tables = new WeakMap();
function tableFor( geometry, count, sample ) {

	let byCount = tables.get( geometry );
	if ( ! byCount ) tables.set( geometry, byCount = new Map() );
	let t = byCount.get( count );
	if ( ! t ) {

		const index = geometry.index ? geometry.index.array : null;
		t = surfaceTable( { position: geometry.attributes.position.array, normal: geometry.attributes.normal.array, index }, count, sample );
		byCount.set( count, t );

	}

	return t;

}

const WARM_GEO = new BoxGeometry( 0.02, 0.02, 0.02 );
const _p = new Vector3(), _q = new Quaternion(), _s = new Vector3(), _c = new Vector3();

export class DissolveInstance extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		this.noise = atlasTexture( 'dissolve_noise' );
		const img = this.noise.image;
		this.sample = noiseSampler( img.data, img.width, img.height );
		this.U = { thr: uniform( - 1 ), heat: uniform( 0 ), yMin: uniform( 0 ), yMax: uniform( 1 ) };
		this.shell = this.addMesh( new Mesh( WARM_GEO, shellMaterial( this.noise, this.U ) ), L.edge.bloom );
		this.shell.matrixAutoUpdate = false;
		this.shell.renderOrder = 7;
		this.lightPos = new Vector3();
		this.target = null;
		this.table = null;
		const flakes = atlasTexture( 'ash_flakes' );
		const tiles = { cols: 4, rows: 4, random: true, loops: 0 };
		const E = L.embers, A = L.ash, W = L.wisp;
		this.emberShape = new BandEmitter( null, { push: E.push, lift: E.lift, spread: E.spread, out: 0.012 } );
		this.embers = this.addSystem( rateSystem( {
			material: additiveMaterial( flakes, { emissive: 0.85 } ), shape: this.emberShape,
			life: E.life, speed: 1, startSize: E.size, rotation: [ 0, Math.PI * 2 ], spin: [ - 7, 7 ],
			size: curveKeys( [ [ 0, 0.6 ], [ 0.12, 1 ], [ 1, 0.55 ] ] ),
			force: [ 0, 1, 0, E.buoy ], damp: E.damp, turbulence: { scale: 0.9, strength: 2.2, timeScale: 0.8, seed: 41 },
			shade: { tiles, node: emberNode }, renderOrder: 8
		} ), { layer: 'sparks', baseRate: E.rate } );
		this.ashShape = new BandEmitter( null, { push: A.push, lift: A.lift, spread: A.spread, out: 0.02 } );
		this.ash = this.addSystem( rateSystem( {
			material: premultMaterial( flakes, { emissive: 0.5 } ), shape: this.ashShape,
			life: A.life, speed: 1, startSize: A.size, rotation: [ 0, Math.PI * 2 ], spin: [ - 4, 4 ],
			size: curveKeys( [ [ 0, 0.7 ], [ 0.15, 1 ], [ 1, 0.8 ] ] ),
			force: [ 0, 1, 0, A.buoy ], drag: [ [ 0, 1 ], [ 0.3, 0.5 ], [ 1, 0.35 ] ], turbulence: { scale: 1.4, strength: 0.9, timeScale: 0.5, seed: 31 },
			shade: { tiles, node: ashNode, erode: { from: - 0.5, to: 1, soft: 0.1, scale: 3 } }, renderOrder: 3
		} ), { layer: 'ambient', baseRate: A.rate, sortEvery: 4 } );
		this.wispShape = new BandEmitter( null, { push: W.push, lift: W.lift, spread: W.spread, out: 0.1 } );
		this.wisp = this.addSystem( rateSystem( {
			material: additiveMaterial( null, { emissive: 0.15 } ), shape: this.wispShape,
			life: W.life, speed: 1, startSize: W.size, rotation: [ 0, Math.PI * 2 ], spin: [ - 0.6, 0.6 ],
			renderMode: RenderMode.StretchedBillBoard, streak: { seconds: 0.3, aspect: 1.4 },
			size: curveKeys( [ [ 0, 0.55 ], [ 0.3, 1 ], [ 1, 1.5 ] ] ), drag: [ [ 0, 1 ], [ 1, 0.5 ] ],
			turbulence: { scale: 0.7, strength: 0.6, timeScale: 0.4, seed: 53 },
			// 淡入（hdr 从 0 起）：刚出生的几缕叠在前沿上会亮成一团紫雾（第 8 版近景 1.17 s）
			shade: { shape: 'softDot', ramp: WISP_RAMP, erode: { from: 0.2, to: 0.95, soft: 0.18, scale: 2.2 }, hdr: [ [ 0, 0 ], [ 0.3, 0.8 ], [ 1, 0.25 ] ], alpha: W.alpha },
			renderOrder: 5
		} ), { layer: 'ambient', baseRate: W.rate } );
		this.shapes = [ this.emberShape, this.ashShape, this.wispShape ];

	}

	/**
	 * params：{ target }。target：用 dissolveMaterial 的网格（会被溶解的角色）。开始时 target 设为可见、阈值从头开始；
	 * 溶解完 target.visible = false（材质阈值停在终点）。复活由游戏做：thr 写回 −1、visible = true（resetDissolve）。
	 */
	start( p ) {

		const target = p.target;
		const D = target && target.material && target.material.userData.dissolve;
		if ( ! D ) throw new Error( 'dissolve：target 要是用 dissolveMaterial 建的网格' );
		this.target = target;
		this.D = D;
		this.t = 0;
		target.visible = true;
		target.updateWorldMatrix( true, false );
		this.U.yMin.value = D.yMin.value;
		this.U.yMax.value = D.yMax.value;
		this.shell.geometry = target.geometry;
		this.shell.matrix.copy( target.matrixWorld );
		const count = DISSOLVE.samples[ this.director.tier ] || DISSOLVE.samples.high;
		this.table = tableFor( target.geometry, count, this.sample );
		this.range = thresholdRange( this.table.kMin, this.table.kMax );
		for ( const s of this.shapes ) s.setTable( this.table );
		// 发射器摆到 target 的世界变换上（撒点表是物体空间）
		target.matrixWorld.decompose( _p, _q, _s );
		for ( const e of [ this.embers, this.ash, this.wisp ] ) {

			e.ps.emitter.position.copy( _p );
			e.ps.emitter.quaternion.copy( _q );
			e.ps.emitter.scale.copy( _s );

		}

		this.worldScale = ( _s.x + _s.y + _s.z ) / 3;
		const amb = this.director.ambientLight( 0.5 );
		ASH_LIGHT.value = amb.lum === null ? 0.3 : Math.min( 1.2, Math.max( 0.12, amb.lum * 1.4 ) );
		this.center = _c.set( 0, ( D.yMin.value + D.yMax.value ) * 0.5, 0 ).applyMatrix4( target.matrixWorld ).clone();
		this.floorY = _c.set( 0, D.yMin.value, 0 ).applyMatrix4( target.matrixWorld ).y;
		this.toCam = new Vector3().subVectors( this.director.camera.position, this.center ).setY( 0 ).normalize();
		// 光源从头顶前方起步（带还是空的时候不动；原来起步在身体中心，第一个点进带时跳到前面，披风被从里面照亮一下又暗掉，第 5 版帧条）
		this.lightPos.set( this.center.x, _c.set( 0, D.yMax.value, 0 ).applyMatrix4( target.matrixWorld ).y + L.light.up * this.worldScale, this.center.z )
			.addScaledVector( this.toCam, L.light.front * this.worldScale );
		const LT = L.light;
		this.light = this.director.light( { position: this.lightPos, color: DARK.main, intensity: LT.peak * this.worldScale * this.worldScale, distance: LT.distance * this.worldScale,
			env: Object.assign( { delay: 0.04 }, LT.env ), follow: this.lightPos } );
		this.shell.visible = true;
		this.update( ZERO_DT );

	}

	update( dt ) {

		this.t += dt.core;
		const t = this.t, T = DISSOLVE.duration, u = t / T, E = DISSOLVE.edge;
		const thr = thresholdAt( Math.min( t, T ), this.range, T );
		const heat = envelope( t, { attack: L.edge.ignite, hold: T - L.edge.ignite, release: 0.2 } );
		this.D.thr.value = thr;
		this.D.heat.value = heat;
		this.U.thr.value = thr;
		this.U.heat.value = heat;
		const done = t >= T;
		if ( done ) this.target.visible = false;
		this.shell.visible = ! done;
		// 带里的表面点：余烬贴着亮线（−0.1 … 0.7 个带宽），灰从亮线和刚烧焦的那一圈掉（0 … 1.4 个带宽），魂烟同余烬
		const [ e0, e1 ] = bandRange( this.table, thr, - 0.1 * E, 0.7 * E );
		const [ a0, a1 ] = bandRange( this.table, thr, 0, 1.4 * E );
		this.emberShape.setBand( e0, e1 );
		this.ashShape.setBand( a0, a1 );
		this.wispShape.setBand( e0, e1 );
		const live = ! done && u >= 0;
		const rate = live ? bandRate( e1 - e0, this.table.count, u ) : 0;
		this.embers.phase = rate;
		this.ash.phase = live ? bandRate( a1 - a0, this.table.count, u, { ref: 0.12 } ) : 0;
		this.wisp.phase = live && this.director.tier !== 'low' ? rate : 0;
		// 光源：跟着前沿的平均高度，往相机一侧挪一点；强度跟前沿扫过的表面宽度走
		const y = bandHeight( this.table, e0, e1 );
		if ( y !== null ) {

			_c.set( 0, y, 0 ).applyMatrix4( this.target.matrixWorld );
			// 不低于脚下 0.7 m：前沿到了脚边光源还贴着地，会在地上烫出一块很亮的光斑（第 3 版）
			const ly = Math.max( _c.y + L.light.up * this.worldScale, this.floorY + L.light.floor * this.worldScale );
			this.lightPos.set( this.center.x, ly, this.center.z ).addScaledVector( this.toCam, L.light.front * this.worldScale );

		}

		// 主体溶解完：0.25 s 内收掉（不等包络走完，角色没了光还亮着会很怪）
		const k = live ? 0.3 + 0.7 * Math.min( 1.3, rate ) : 0.3 * Math.max( 0, 1 - ( t - T ) / 0.25 );
		if ( this.light && this.light.active ) this.light.peak = L.light.peak * this.worldScale * this.worldScale * k;
		return t < T + DISSOLVE.tail || this.liveParticles() > 0;

	}

	onWarm() {

		this.shell.geometry = WARM_GEO;

	}

	onHide() {

		this.shell.geometry = WARM_GEO;
		if ( this.light ) this.director.releaseLight( this.light );
		this.light = null;
		this.target = null;

	}

}

/** 复活：材质阈值写回 −1（完整）、可见。示范每轮开头调；游戏里角色重生时调。 */
export function resetDissolve( mesh ) {

	const D = mesh.material.userData.dissolve;
	if ( D ) {

		D.thr.value = - 1;
		D.heat.value = 0;

	}

	mesh.visible = true;

}

/**
 * 溶解特效预设。贴图要先 loadAtlasSet（dissolve_noise、ash_flakes）。一个实例溶解一个角色；同时溶解几个就开几个（maxPool）。
 * timeline：0 前沿进表面、1.6 s 主体溶解完、约 2.95 s 粒子散完（N9 模板 1.6–3.6 s）。没有闪光（flashes 空）。
 */
export function dissolveDef( { id = 'dissolve', maxPool = 2, preload = 1 } = {} ) {

	return {
		id, priority: PRIORITY.hit, maxPool, preload,
		layerList: DISSOLVE_LAYER_LIST,
		budget: { maxParticles: 300 },
		timeline: { first: 0, last: DISSOLVE.duration, end: DISSOLVE.duration + DISSOLVE.tail },
		flashes: [],
		factory: ( director, def ) => new DissolveInstance( director, def )
	};

}
