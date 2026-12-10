// M03 —— 护盾（受击环形缓冲 6 槽 · 菲涅尔边 · 六角网格能量流 · 出场 outBack · 收场碎成 70 片；D4「护盾受击」，S6 霓虹，arcane 色槽）
// 出处：rollshade src/runtime/statuses.ts:406-467、prims.ts:436-469（MIT，G2 §1.1）—— 椭球包住角色、hitData vec4(方向, 年龄) 驱动的
//   沿球面波纹、六角网格、菲涅尔边、出场 outBack、收场 70 片碎片 + 一圈环。这里自写（不依赖它），改动：
//   - 槽数 4 → 6，放进「最老的槽」（shield-core.js HitRing），6 击各自独立播完、在场的波纹不会被覆盖；
//   - 波前先快后慢、带宽和亮度分普通 / 精防两档（槽里另记档位），波前被流动噪声扭弯（不是一圈规整的圆）；受击处顶点往里凹一下再弹回；
//   - 六角网格按 (经度, 纬度 × 纵横比) 铺（rollshade 用 (经度, y)，赤道处六边形被横向拉长 2.7 倍），两极淡掉；
//   - 碎片是有厚度的不规则五边形实体（实例化网格、各片长宽厚独立、自转、闭式阻尼 + 重力），靠受击那侧飞得快；
//   - 背面只画边缘和波纹（另一侧的波纹隔着盾看得见，读出体积）；前后两面都用 maskNode 丢掉几乎不发光的片元（overdraw 只数看得见的）。
// 参数与纯函数在 shield-core.js（Node 单测 tests/engine/d4.test.mjs）。格挡命中的闪光 / 火花 / 精防层在 C07-parry.js。
//
// 用法：
//   director.register( shieldDef() )；h = director.spawn( 'shield', { target: 角色 Object3D（或 center + radius + height）} )
//   受击：shieldOf( h ).impact( { point, grade } )（C07 格挡命中会自己调）；收场：h.stop() —— 过载闪 0.22 s 后碎掉
// 时钟：全部走 core 层（顿帧期间波纹、碎片照常播；顿帧只是 hit 事件里的建议值，由游戏执行）。
// 三档：high / med 画背面（另一侧的波纹）；low 只画正面、碎片 70 片照出（一次绘制）、碎裂光点 × 0.3（Director 档位乘子）。
import {
	Mesh, SphereGeometry, PlaneGeometry, BufferGeometry, Float32BufferAttribute, MeshBasicNodeMaterial, Color, Vector3, Vector4, Matrix4, Quaternion,
	CustomBlending, AddEquation, OneFactor, OneMinusSrcAlphaFactor, AdditiveBlending, DoubleSide, FrontSide
} from 'three/webgpu';
import {
	uniform, uniformArray, texture, positionGeometry, positionWorld, normalView, positionView, attribute, uv, vec2, vec3, float, abs, pow, clamp, mix,
	smoothstep, select, frontFacing, normalize, max, dot, acos, atan, asin, exp, fract, sin, fwidth, mod, color
} from 'three/tsl';
import { VFXInstance, PRIORITY } from '../director.js';
import { RENDER_ORDER } from '../shade-core.js';
import { atlasTexture } from '../atlas.js';
import { PALETTE } from '../palette.js';
import { burstSystem, additiveMaterial, curveKeys, SphereEmitter } from './K01-quarks.js';
import { radialTexture } from '../textures.js';
import {
	SHIELD, PARRY, HitRing, outBack, shieldPopScale, shieldRadii, rippleFront, rippleGain, ellipsoidPoint, ellipsoidNormal, ellipsoidDir,
	angleBetween, pickHitDir, shardLayout, shardOffset, shardScale, shieldPhase
} from './shield-core.js';

export {
	SHIELD, PARRY, HitRing, outBack, shieldPopScale, shieldRadii, rippleFront, rippleGain, ellipsoidPoint, ellipsoidNormal, ellipsoidDir,
	angleBetween, pickHitDir, shardLayout, shardOffset, shardScale, shieldPhase
};

const ARC = PALETTE.arcane;
const ZERO_DT = Object.freeze( { h: 0, core: 0, sparks: 0, ambient: 0 } );
const clamp01 = ( x ) => Math.min( 1, Math.max( 0, x ) );

/**
 * 画法参数（看图定）：
 *   hex      cols 绕一圈的格数（偶数，接缝处无缝）、line 线半宽（格子单位）、poleFade 两极从 |y| 多少开始淡掉网格
 *   idle     常驻：rim 菲涅尔边强度 / 幂、line 网格线基础亮度、stream 能量流经过时网格线加亮、fill 格子里的闪烁、flow 流动速度（每秒）
 *   ripple   波纹：band 波带本身、lines 波带点亮网格线的倍数、hot 受击点白热、after 波后余辉、warp 波前被噪声扭弯的幅度（弧度）
 *   back     背面：边缘、波纹各乘多少
 *   mask     片元丢弃阈值（密度 < mask 的片元不画，overdraw 只数看得见的）
 *   alpha    遮挡（预乘）：亮背景上护盾不会只剩一层洗白的粉，边缘和网格线压暗一点背景
 *   ground   贴地处淡出的高度（米）
 *   bloom    写进 emissive 的倍率
 *   shard    碎片材质：glass 面的底色亮度、glow 边缘发光、alpha 面 / 边的遮挡
 *   ring     碎裂环：宽（半径比例）、亮度
 */
export const SHIELD_LOOK = Object.freeze( {
	hex: { cols: 26, line: 0.035, poleFade: [ 0.7, 0.9 ] },
	idle: { rim: 0.55, rimPow: 2.6, line: 0.022, stream: 0.12, edgeLine: 0.2, fill: 0.03, flow: 0.07 },
	ripple: { band: 0.16, lines: 1.0, hot: 1.5, after: 0.1, warp: 0.16 },
	back: { rim: 0, ripple: 0.55 },
	mask: 0.012,
	alpha: { rim: 0.28, line: 0.1, max: 0.32 },
	ground: 0.3,
	bloom: 0.6,
	shard: { glass: 0.22, glow: 2.1, alphaFace: 0.5, alphaEdge: 0.85 },
	ring: { width: 0.09, gain: 2.4 }
} );

const L = SHIELD_LOOK;

/** 层清单（E8）。护盾出场 = 0；受击、收场的时刻随游戏走，这里按 D4 示范的节奏写（首击 0.55 s、收场 3.15 s）。 */
export const SHIELD_LAYER_LIST = Object.freeze( [
	{ id: 'bubble', role: 'body', start: 0, life: 3.15 + SHIELD.overload + SHIELD.crumble, blend: 'premult', hdr: 1, parts: 'bubble' },
	{ id: 'ripple', role: 'core', start: 0.55, life: SHIELD.ripple.life, blend: 'premult', hdr: 2.4, parts: 'bubble' },
	{ id: 'ring', role: 'flash', start: 3.15 + SHIELD.overload, life: SHIELD.ring.life, blend: 'additive', hdr: L.ring.gain, parts: 'ring' },
	{ id: 'shards', role: 'sparks', start: 3.15 + SHIELD.overload, life: SHIELD.shards.life[ 1 ] + 0.05, blend: 'premult', hdr: L.shard.glow, parts: 'shards' },
	{ id: 'motes', role: 'sparks', start: 3.15 + SHIELD.overload + 0.02, life: SHIELD.motes.life[ 1 ], blend: 'additive', hdr: 2.2, parts: 'motes' },
	{ id: 'light', role: 'light', start: 3.15 + SHIELD.overload, life: 0.26, blend: 'none', hdr: 0 }
] );

const premult = ( m ) => {

	m.blending = CustomBlending;
	m.blendEquation = AddEquation;
	m.blendSrc = OneFactor;
	m.blendDst = OneMinusSrcAlphaFactor;
	return m;

};

/** 六角格：g（格子坐标）→ { d（0 格心 … 0.5 格边）, id（格心坐标） }。两套错开的格点取近的那个（尖顶六边形，左右两条竖边）。 */
function hexCell( g ) {

	const r = vec2( 1, 1.7320508 ), h = r.mul( 0.5 );
	const a = mod( g, r ).sub( h );
	const b = mod( g.sub( h ), r ).sub( h );
	const c = select( dot( a, a ).lessThan( dot( b, b ) ), a, b );
	const q = abs( c );
	return { d: max( q.x, dot( q, vec2( 0.5, 0.8660254 ) ) ), id: g.sub( c ) };

}

/**
 * 护盾材质（预乘混合、双面）。U：time、reveal（0..1 从下往上显形）、idle（常驻亮度倍数，过载时升高）、over（过载 0..1）、
 * crumble（破碎 0..1）、fade、backOn、floor（地面世界 y）、seam（接缝转到背面：cos / sin）、aspect（纵横比）、
 * hits[6] = (方向 xyz, 年龄)、info[6] = (亮度倍数, 波带宽, 凹陷, 0)。
 */
function bubbleMaterial( noise, U ) {

	const m = premult( new MeshBasicNodeMaterial( { transparent: true, depthWrite: false, side: DoubleSide } ) );
	const n = SHIELD.slots, R = SHIELD.ripple, H = L.hex, I = L.idle, RP = L.ripple;
	// 顶点：受击处往里凹一下再弹回（阻尼振荡），用几何体原始坐标（单位球）
	const p0 = positionGeometry;
	let dent = float( 0 );
	for ( let i = 0; i < n; i ++ ) {

		const h = U.hits.element( i ), info = U.info.element( i );
		const ang = acos( clamp( dot( p0, h.xyz ), - 1, 1 ) );
		dent = dent.add( info.z.mul( exp( ang.div( 0.34 ).pow( 2 ).negate() ) ).mul( exp( h.w.mul( - 7 ) ) ).mul( h.w.mul( 26 ).cos() ) );

	}

	m.positionNode = p0.mul( float( 1 ).sub( dent ) );

	const p = normalize( positionGeometry );
	// 接缝转到背面：绕 y 转 seam 角再取经度
	const px = p.x.mul( U.seamC ).sub( p.z.mul( U.seamS ) ), pz = p.x.mul( U.seamS ).add( p.z.mul( U.seamC ) );
	const lon = atan( pz, px ), lat = asin( clamp( p.y, - 1, 1 ) );
	const k = H.cols / ( 2 * Math.PI );
	const g = vec2( lon.mul( k ), lat.mul( k ).mul( U.aspect ) );
	const { d, id } = hexCell( g );
	const idx = mod( id.x.add( H.cols / 2 ), H.cols ); // 格号在接缝两边对得上
	const ch = fract( sin( idx.mul( 12.9898 ).add( id.y.mul( 78.233 ) ) ).mul( 43758.5453 ) );
	const e = float( 0.5 ).sub( d );
	const line = float( 1 ).sub( smoothstep( H.line, fwidth( d ).mul( 1.5 ).add( H.line + 1e-4 ), e ) );
	const hexK = float( 1 ).sub( smoothstep( H.poleFade[ 0 ], H.poleFade[ 1 ], abs( p.y ) ) );
	const grid = line.mul( hexK );

	// 能量流：tiles 的柔和团块（G）往上漂，流过的地方网格线加亮；R 通道扭弯波前（mip 0，经度接缝处不出采样缝）
	const flowUV = vec2( lon.mul( 3 / ( 2 * Math.PI ) ), lat.mul( 0.55 ).sub( U.time.mul( I.flow ) ) );
	const f = texture( noise, flowUV ).level( 0 );
	const stream = smoothstep( 0.5, 0.85, f.g );
	const warp = f.r.sub( 0.5 ).mul( RP.warp * 2 );

	// 视线夹角：菲涅尔边
	const ndv = abs( dot( normalize( normalView ), normalize( positionView ).negate() ) );
	const edge = float( 1 ).sub( ndv );
	const rim = pow( edge, I.rimPow ).mul( I.rim );

	// 常驻：边 + 网格线（能量流过处、靠边处更亮）+ 个别格子慢慢亮一下
	const tw = pow( sin( U.time.mul( ch.mul( 1.4 ).add( 0.6 ) ).add( ch.mul( 37 ) ) ).mul( 0.5 ).add( 0.5 ), 10 );
	const flick = smoothstep( 0.5, 0.55, fract( ch.mul( 13.7 ).add( U.time.mul( 19 ) ) ) ).mul( U.over );
	const lines = grid.mul( float( I.line ).add( stream.mul( I.stream ) ).add( edge.mul( edge ).mul( I.edgeLine ) ).add( flick.mul( 0.35 ) ) );
	const fill = tw.mul( hexK ).mul( I.fill ).mul( float( 1 ).sub( line ) );
	const idle = rim.add( lines ).add( fill ).mul( U.idle );

	// 波纹（6 槽各自独立）：波带 + 受击点白热 + 波后余辉
	let band = float( 0 ), hot = float( 0 ), after = float( 0 );
	for ( let i = 0; i < n; i ++ ) {

		const h = U.hits.element( i ), info = U.info.element( i ), age = h.w;
		const ang0 = acos( clamp( dot( p, h.xyz ), - 1, 1 ) );
		const ang = ang0.add( warp ); // 波前被噪声扭弯；受击点白热用没扭过的角（扭过的话白热区是一块大理石纹）
		const front = float( R.reach ).mul( float( 1 ).sub( exp( age.mul( - R.rate ) ) ) );
		const w = info.y.mul( age.mul( 0.6 ).add( 1 ) );
		const x = ang.sub( front ).div( w );
		const env = smoothstep( 0, 0.02, age ).mul( pow( max( float( 1 ).sub( age.div( R.life ) ), 0 ), 2.2 ) );
		band = band.add( exp( x.mul( x ).negate() ).mul( env ).mul( info.x ) );
		hot = hot.add( exp( ang0.div( 0.11 ).pow( 2 ).negate() ).mul( exp( age.mul( - 16 ) ) ).mul( info.x ) );
		after = after.add( float( 1 ).sub( smoothstep( front.mul( 0.3 ), front.add( 1e-3 ), ang ) ).mul( exp( age.mul( - 4.5 ) ) ).mul( info.x ) );

	}

	const rip = band.mul( float( RP.band ).add( grid.mul( RP.lines ) ) ).add( hot.mul( RP.hot ) ).add( after.mul( grid ).mul( RP.after ) );

	// 出场：从下往上一格一格显形，前沿那一圈网格线亮一下（每格的门槛错开一点，前沿不是一条直线）
	const ry = mix( float( - 1.25 ), float( 1.25 ), U.reveal );
	const cy = p.y.add( ch.sub( 0.5 ).mul( 0.22 ) );
	const shown = float( 1 ).sub( smoothstep( ry.sub( 0.03 ), ry.add( 0.03 ), cy ) );
	const front = exp( p.y.sub( ry ).div( 0.08 ).pow( 2 ).negate() ).mul( float( 1 ).sub( smoothstep( 0.9, 1, U.reveal ) ) );
	// 破碎：格子按随机次序碎掉，正在碎的那一格边亮一下
	const gate = ch.mul( 0.9 );
	const keep = float( 1 ).sub( smoothstep( gate, gate.add( 0.1 ), U.crumble ) );
	const crack = keep.mul( float( 1 ).sub( keep ) ).mul( 4 ).mul( line.add( 0.3 ) );
	const gK = smoothstep( U.floor, U.floor.add( L.ground ), positionWorld.y );

	const densF = idle.mul( shown ).add( front.mul( grid.mul( 1.3 ).add( 0.12 ) ) ).add( rip.mul( shown ) ).mul( keep ).add( crack.mul( 1.2 ) );
	const densB = rim.mul( L.back.rim ).add( rip.mul( L.back.ripple ) ).mul( shown ).mul( keep ).mul( U.backOn );
	const dens = select( frontFacing, densF, densB ).mul( gK ).mul( U.fade );
	const heat = clamp( band.mul( 0.7 ).add( hot ).add( front.mul( 0.4 ) ).add( crack.mul( 0.5 ) ), 0, 1 );
	const base = mix( color( ARC.accent ), color( ARC.main ), clamp( dens.mul( 1.6 ), 0, 1 ) );
	const hi = mix( color( ARC.main ), color( ARC.core ), 0.4 );
	const col = mix( mix( base, color( hi ), heat.mul( 0.85 ) ), color( ARC.core ), clamp( hot.mul( 1.3 ).sub( 0.25 ), 0, 1 ) );
	m.colorNode = col.mul( dens );
	const occl = rim.mul( L.alpha.rim ).add( grid.mul( L.alpha.line ) ).min( L.alpha.max ).mul( shown ).mul( keep ).mul( gK ).mul( U.fade ).mul( U.idle.min( 1 ) );
	m.opacityNode = select( frontFacing, occl, float( 0 ) );
	m.maskNode = dens.greaterThan( L.mask );
	m.name = 'vfx:shield:bubble';
	return m;

}

/** 碎片几何（每个实例自己一份，dispose 时释放）：不规则五边形挤出的厚片（一个尖角、边长不等），rim 属性 = 面中心 0 → 外沿 1，侧壁 1。 */
export function shardGeometry() {

	const P = [ [ 1.0, 0.04 ], [ 0.22, 0.6 ], [ - 0.58, 0.42 ], [ - 0.78, - 0.22 ], [ - 0.02, - 0.66 ] ];
	const C = [ 0.02, 0.02 ];
	const pos = [], nrm = [], rim = [];
	const tri = ( a, b, c, n, ra, rb, rc ) => {

		pos.push( ...a, ...b, ...c );
		for ( let i = 0; i < 3; i ++ ) nrm.push( ...n );
		rim.push( ra, rb, rc );

	};

	for ( let i = 0; i < P.length; i ++ ) {

		const a = P[ i ], b = P[ ( i + 1 ) % P.length ];
		tri( [ C[ 0 ], C[ 1 ], 0.5 ], [ a[ 0 ], a[ 1 ], 0.5 ], [ b[ 0 ], b[ 1 ], 0.5 ], [ 0, 0, 1 ], 0, 1, 1 );
		tri( [ C[ 0 ], C[ 1 ], - 0.5 ], [ b[ 0 ], b[ 1 ], - 0.5 ], [ a[ 0 ], a[ 1 ], - 0.5 ], [ 0, 0, - 1 ], 0, 1, 1 );
		const ex = b[ 0 ] - a[ 0 ], ey = b[ 1 ] - a[ 1 ], el = Math.hypot( ex, ey );
		const sn = [ ey / el, - ex / el, 0 ];
		tri( [ a[ 0 ], a[ 1 ], 0.5 ], [ a[ 0 ], a[ 1 ], - 0.5 ], [ b[ 0 ], b[ 1 ], - 0.5 ], sn, 1, 1, 1 );
		tri( [ a[ 0 ], a[ 1 ], 0.5 ], [ b[ 0 ], b[ 1 ], - 0.5 ], [ b[ 0 ], b[ 1 ], 0.5 ], sn, 1, 1, 1 );

	}

	const g = new BufferGeometry();
	g.setAttribute( 'position', new Float32BufferAttribute( pos, 3 ) );
	g.setAttribute( 'normal', new Float32BufferAttribute( nrm, 3 ) );
	g.setAttribute( 'rim', new Float32BufferAttribute( rim, 1 ) );
	g.computeBoundingSphere();
	return g;

}

/** 碎片材质（预乘）：暗紫玻璃面按朝向受光（翻转时一闪一闪，读出厚度）、外沿和侧壁发光（刚碎时亮、冷却变暗）。U：heat、fade。每片亮度走 instanceColor。 */
function shardMaterial( U ) {

	const S = L.shard;
	const m = premult( new MeshBasicNodeMaterial( { transparent: true, depthWrite: false, side: FrontSide } ) );
	const r = attribute( 'rim', 'float' );
	const nv = normalize( normalView );
	const lit = abs( dot( nv, normalize( vec3( - 0.35, 0.75, 0.55 ) ) ) );
	const spec = pow( lit, 14 );
	const edge = smoothstep( 0.8, 1.0, r );
	const hi = mix( color( ARC.main ), color( ARC.core ), 0.4 );
	const glass = color( ARC.accent ).mul( S.glass ).add( color( ARC.main ).mul( lit.mul( 0.22 ) ) ).add( color( hi ).mul( spec.mul( 0.9 ) ) );
	const glow = mix( color( ARC.main ), color( hi ), U.heat ).mul( edge.mul( U.heat.mul( S.glow ).add( 0.3 ) ) );
	m.colorNode = glass.add( glow ).mul( U.fade );
	m.opacityNode = mix( float( S.alphaFace ), float( S.alphaEdge ), edge ).mul( U.fade );
	m.name = 'vfx:shield:shards';
	return m;

}

/** 碎裂环（朝相机的面片，加法）：被噪声啃得断断续续的一圈，往外扩到 × 1.3。U：r（0..1 环半径）、gain、fade。片元只在环带里（maskNode）。 */
function ringMaterial( noise, U ) {

	const m = new MeshBasicNodeMaterial( { transparent: true, depthWrite: false, blending: AdditiveBlending, side: FrontSide } );
	const q = uv().mul( 2 ).sub( 1 );
	const rr = q.length();
	const ang = atan( q.y, q.x );
	const nz = texture( noise, vec2( ang.mul( 2 / Math.PI ), U.r.mul( 0.6 ) ) ).level( 0 );
	const w = float( L.ring.width ).mul( U.r.mul( 0.6 ).add( 0.4 ) );
	const x = rr.sub( U.r.mul( 0.92 ) ).div( w );
	const band = exp( x.mul( x ).negate() ).mul( smoothstep( 0.25, 0.65, nz.r.add( U.r.mul( 0.15 ) ) ) ).mul( float( 1 ).sub( smoothstep( 0.9, 1.0, rr ) ) );
	const hi = mix( color( ARC.main ), color( ARC.core ), 0.4 );
	const a = band.mul( U.fade );
	m.colorNode = mix( color( ARC.main ), color( hi ), exp( x.mul( x ).mul( - 3 ) ) ).mul( U.gain ).mul( a );
	m.opacityNode = a;
	m.maskNode = a.greaterThan( 0.004 );
	m.name = 'vfx:shield:ring';
	return m;

}

/** 每个护盾句柄 → 实例（格挡命中 C07 用它找到要起波纹的护盾）。实例出场时登记；句柄失效后 shieldOf 返回 null。 */
const SHIELDS = new WeakMap();

/** 句柄（或实例本身）→ 还在场的护盾实例；不在场返回 null。 */
export function shieldOf( h ) {

	if ( ! h ) return null;
	if ( h instanceof ShieldInstance ) return h.slot ? h : null;
	const inst = SHIELDS.get( h );
	return inst && h.active && inst.handle === h ? inst : null;

}

const _m = new Matrix4(), _q = new Quaternion(), _s = new Vector3(), _p = new Vector3(), _ax = new Vector3(), _c = new Color();
const _a3 = [ 0, 0, 0 ], _b3 = [ 0, 0, 0 ];

export class ShieldInstance extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		this.noise = atlasTexture( 'tiles' );
		const hits = Array.from( { length: SHIELD.slots }, () => new Vector4( 0, 1, 0, SHIELD.empty ) );
		const info = Array.from( { length: SHIELD.slots }, () => new Vector4( 0, 0.2, 0, 0 ) );
		this.U = {
			time: uniform( 0 ), reveal: uniform( 0 ), idle: uniform( 1 ), over: uniform( 0 ), crumble: uniform( 0 ), fade: uniform( 1 ), backOn: uniform( 1 ),
			floor: uniform( 0 ), seamC: uniform( 1 ), seamS: uniform( 0 ), aspect: uniform( 1 ),
			hits: uniformArray( hits, 'vec4' ), info: uniformArray( info, 'vec4' )
		};
		this.hitVecs = hits;
		this.infoVecs = info;
		this.ring = new HitRing();
		// 每个实例自己的几何与材质（dispose 时一起释放，不碰共用资源）
		this.bubble = this.addMesh( new Mesh( new SphereGeometry( 1, 64, 40 ), bubbleMaterial( this.noise, this.U ) ), L.bloom );
		this.bubble.renderOrder = RENDER_ORDER.body;
		this.SU = { heat: uniform( 1 ), fade: uniform( 1 ) };
		this.shards = this.addInstanced( shardGeometry(), shardMaterial( this.SU ), SHIELD.shards.count, 0.8 );
		this.shards.renderOrder = RENDER_ORDER.body + 1;
		for ( let i = 0; i < SHIELD.shards.count; i ++ ) this.shards.setColorAt( i, _c.setRGB( 1, 1, 1 ) );
		this.RU = { r: uniform( 0 ), gain: uniform( L.ring.gain ), fade: uniform( 0 ) };
		this.ringMesh = this.addMesh( new Mesh( new PlaneGeometry( 2, 2 ), ringMaterial( this.noise, this.RU ) ), 1 );
		this.ringMesh.renderOrder = RENDER_ORDER.flash;
		const M = SHIELD.motes;
		this.motes = this.addSystem( burstSystem( {
			material: additiveMaterial( radialTexture( { size: 16, power: 1.2 } ), { emissive: 0.8 } ),
			life: M.life, speed: M.speed, startSize: [ 0.018, 0.04 ], shape: new SphereEmitter( { radius: 1, thickness: 0.05 } ),
			size: curveKeys( [ [ 0, 0.4 ], [ 0.1, 1 ], [ 1, 0.3 ] ] ),
			shade: { shape: 'spark', ramp: [ [ 0, ARC.core ], [ 0.25, mixHi() ], [ 0.6, ARC.main ], [ 1, ARC.accent ] ], hdr: [ [ 0, 2.2 ], [ 0.5, 1.4 ], [ 1, 0.5 ] ] },
			force: [ 0, 1, 0, 0.5 ], damp: 2.2, turbulence: { scale: 0.8, strength: 1.2, timeScale: 0.7, seed: 61 }, renderOrder: RENDER_ORDER.sparks
		} ), { layer: 'core', baseBurst: M.count } );
		this.center = new Vector3();
		this.radii = { rx: 1, ry: 1 };
		this.layout = [];
		this._v0 = [];
		this.impacts = [];
		this.breakLight = new Vector3();
		this.hitTarget = null;

	}

	/**
	 * params：
	 *   target            被护住的角色（Object3D）：按它的包围盒定中心、水平半径、身高（椭球 rollshade 口径）
	 *   center / radius / height   不给 target 时直接给（世界坐标、米）
	 *   floorY = 0        地面高度（护盾贴地处淡出）
	 */
	start( p ) {

		const S = this.scale;
		if ( p.target ) {

			const box = boundsOf( p.target );
			this.center.set( ( box.min.x + box.max.x ) / 2, ( box.min.y + box.max.y ) / 2, ( box.min.z + box.max.z ) / 2 );
			this.dims = { radius: Math.max( box.max.x - box.min.x, box.max.z - box.min.z ) / 2, height: box.max.y - box.min.y };

		} else {

			const c = p.center || [ 0, 1, 0 ];
			this.center.set( c.x ?? c[ 0 ], c.y ?? c[ 1 ], c.z ?? c[ 2 ] );
			this.dims = { radius: p.radius ?? 0.4, height: p.height ?? 1.8 };

		}

		this.radii = shieldRadii( this.dims );
		this.radii.rx *= S;
		this.radii.ry *= S;
		this.floorY = p.floorY ?? 0;
		this.t = 0;
		this.breakAt = null;
		this.broke = false;
		this.flash = 0;
		this.ring.reset();
		this.impacts.length = 0;
		this.lastHit = null;
		for ( let i = 0; i < SHIELD.slots; i ++ ) {

			this.hitVecs[ i ].set( 0, 1, 0, SHIELD.empty );
			this.infoVecs[ i ].set( 0, 0.2, 0, 0 );

		}

		const U = this.U;
		U.floor.value = this.floorY;
		U.aspect.value = this.radii.ry / this.radii.rx;
		U.crumble.value = 0;
		U.over.value = 0;
		U.idle.value = 1;
		U.fade.value = 1;
		U.backOn.value = this.director.tier === 'low' ? 0 : 1;
		// 经度接缝转到背对相机的一侧
		const cam = this.director.camera.position;
		const yaw = Math.atan2( cam.z - this.center.z, cam.x - this.center.x );
		U.seamC.value = Math.cos( - yaw );
		U.seamS.value = Math.sin( - yaw );
		this.bubble.position.copy( this.center );
		this.bubble.visible = true;
		this.shards.visible = false;
		this.shards.count = 0;
		this.ringMesh.visible = false;
		this.RU.fade.value = 0;
		SHIELDS.set( this.handle, this );
		this.update( ZERO_DT );

	}

	/** 参数空间方向 dir 处的世界点（写进 out，Vector3）。 */
	pointAt( dir, out = new Vector3() ) {

		ellipsoidPoint( [ this.center.x, this.center.y, this.center.z ], this.radii, dir, _a3 );
		return out.set( _a3[ 0 ], _a3[ 1 ], _a3[ 2 ] );

	}

	/** 参数空间方向 dir 处的外法线（Vector3）。 */
	normalAt( dir, out = new Vector3() ) {

		ellipsoidNormal( this.radii, dir, _a3 );
		return out.set( _a3[ 0 ], _a3[ 1 ], _a3[ 2 ] );

	}

	/**
	 * 受击：{ point（世界坐标，会投到椭球面上）| dir（参数空间方向）, grade = 'normal' | 'perfect', flash = 1（这一击放行的闪光系数，记进日志） }。
	 * 放进受击环形缓冲（最老的槽），返回 { slot, dir, point（Vector3，盾面上）, normal } ；护盾已经在碎 / 碎完返回 null。
	 */
	impact( { point = null, dir = null, grade = 'normal', flash = 1 } = {} ) {

		if ( this.breakAt !== null ) return null;
		const d = dir ? dir.slice() : ellipsoidDir( [ this.center.x, this.center.y, this.center.z ], this.radii, [ point.x, point.y, point.z ], [ 0, 0, 0 ] );
		const G = PARRY.grades[ grade ] || PARRY.grades.normal;
		const slot = this.ring.add( d, grade === 'perfect' ? 1 : 0 );
		const l = Math.hypot( d[ 0 ], d[ 1 ], d[ 2 ] ) || 1;
		d[ 0 ] /= l;
		d[ 1 ] /= l;
		d[ 2 ] /= l;
		this.hitVecs[ slot ].set( d[ 0 ], d[ 1 ], d[ 2 ], 0 );
		// 背面看到的那一侧波纹，以及低档（只画正面）都用同一个亮度；凹陷按盾的尺度不变
		this.infoVecs[ slot ].set( G.ripple, G.rippleWidth, G.dent, 0 );
		this.lastHit = d;
		const out = { slot, dir: d, point: this.pointAt( d ), normal: this.normalAt( d ), grade, t: this.director.time, flash };
		this.impacts.push( { slot, dir: d.slice(), point: out.point.toArray(), grade, t: out.t, flash } );
		return out;

	}

	/** 收场：先过载闪 SHIELD.overload 秒，再碎。 */
	stop() {

		super.stop();
		if ( this.breakAt === null ) this.breakAt = this.t;

	}

	_shatter() {

		const S = this.scale, d = this.director;
		this.broke = true;
		this.flash = d.requestFlash( 1 );
		this.breakTime = d.time;
		this.layout = shardLayout( this.rng, SHIELD.shards.count, { lastHit: this.lastHit } );
		this._v0 = this.layout.map( ( s ) => {

			ellipsoidNormal( this.radii, s.dir, _b3 );
			const up = SHIELD.shards.lift * ( 0.4 + 0.6 * s.heat );
			return [ _b3[ 0 ] * s.speed * S, ( _b3[ 1 ] * s.speed + up ) * S, _b3[ 2 ] * s.speed * S ];

		} );
		this.shards.count = this.layout.length;
		this.shards.visible = true;
		for ( let i = 0; i < this.layout.length; i ++ ) this.shards.setColorAt( i, _c.setScalar( 0.65 + 0.35 * this.layout[ i ].heat ) );
		this.shards.instanceColor.needsUpdate = true;
		// 碎裂光点：贴着盾面出生，往外飘
		const ps = this.motes.ps;
		ps.emitter.position.copy( this.center );
		ps.emitter.scale.set( this.radii.rx, this.radii.ry, this.radii.rx );
		this.fire( this.motes );
		this.ringMesh.position.copy( this.center );
		this.ringMesh.visible = true;
		this.RU.gain.value = L.ring.gain * ( 0.35 + 0.65 * this.flash );
		if ( this.flash > 0 ) {

			// 光源放在盾面外（往相机挪 0.95 m），把角色正面照成一片淡紫，不在角色身上烫出一块红斑（第 4 版 0.4 m、1.8 时木桩中间一团红热）
			this.breakLight.copy( this.center ).addScaledVector( _ax.subVectors( d.camera.position, this.center ).normalize(), 0.95 * S );
			d.light( { position: this.breakLight, color: ARC.main, intensity: 1.0 * this.flash * S * S, distance: 3.5 * S,
				env: { attack: 0.015, hold: 0.04, release: 0.2, releaseEase: 'outQuad' } } );

		}

	}

	update( dt ) {

		const h = dt.core;
		this.t += h;
		const t = this.t, U = this.U, K = SHIELD, S = this.scale;
		U.time.value = t;
		this.ring.step( h );
		for ( let i = 0; i < K.slots; i ++ ) this.hitVecs[ i ].w = this.ring.ages[ i ];
		// 出场：缩放 outBack、从下往上显形
		const pop = shieldPopScale( t );
		U.reveal.value = clamp01( t / K.reveal );
		let swell = 1;
		if ( this.breakAt !== null ) {

			const x = t - this.breakAt;
			const ov = clamp01( x / K.overload );
			U.over.value = ov < 1 ? ov : 0;
			U.idle.value = 1 + 1.4 * ov * ov;
			swell = 1 + 0.035 * ov * ov;
			if ( x >= K.overload && ! this.broke ) this._shatter();
			if ( this.broke ) {

				const y = x - K.overload;
				U.crumble.value = clamp01( y / K.crumble );
				this.bubble.visible = y < K.crumble + 0.02;
				this._updateShards( y );
				// 碎裂环
				const rl = K.ring.life, rx = clamp01( y / rl );
				this.ringMesh.visible = rx < 1;
				if ( rx < 1 ) {

					this.RU.r.value = 1 - Math.pow( 1 - rx, 3 );
					this.RU.fade.value = Math.pow( 1 - rx, 1.3 ) * smooth01( y / 0.02 );
					this.ringMesh.quaternion.copy( this.director.camera.quaternion );
					this.ringMesh.scale.setScalar( Math.max( this.radii.rx, this.radii.ry * 0.8 ) * K.ring.scale );

				}

			}

		}

		this.bubble.scale.set( this.radii.rx * pop * swell, this.radii.ry * pop * swell, this.radii.rx * pop * swell );
		U.backOn.value = this.director.tier === 'low' ? 0 : 1;
		if ( this.breakAt === null ) return true;
		const y = t - this.breakAt - K.overload;
		return ! this.broke || y < K.shards.life[ 1 ] + 0.06 || this.liveParticles() > 0;

	}

	_updateShards( y ) {

		const K = SHIELD.shards, m = this.shards, S = this.scale;
		this.SU.heat.value = Math.exp( - y * 3.2 );
		let alive = 0;
		for ( let i = 0; i < this.layout.length; i ++ ) {

			const s = this.layout[ i ], age = y - s.delay;
			const k = age < 0 ? 0 : shardScale( age / s.life );
			if ( k > 0 ) alive ++;
			ellipsoidPoint( [ this.center.x, this.center.y, this.center.z ], this.radii, s.dir, _a3 );
			shardOffset( this._v0[ i ], Math.max( 0, age ), { gravity: K.gravity * S, drag: K.drag }, _b3 );
			_p.set( _a3[ 0 ] + _b3[ 0 ], Math.max( this.floorY + 0.01, _a3[ 1 ] + _b3[ 1 ] ), _a3[ 2 ] + _b3[ 2 ] );
			// 朝向：先贴着盾面（片的法线 = 盾面法线），再绕自己的轴转
			ellipsoidNormal( this.radii, s.dir, _b3 );
			_ax.set( _b3[ 0 ], _b3[ 1 ], _b3[ 2 ] );
			_q.setFromUnitVectors( Z_AXIS, _ax );
			_ax.set( s.axis[ 0 ], s.axis[ 1 ], s.axis[ 2 ] );
			_q.premultiply( _qs.setFromAxisAngle( _ax, s.phase + s.spin * Math.max( 0, age ) ) );
			_s.set( s.size[ 0 ] * S * k, s.size[ 1 ] * S * k, s.size[ 2 ] * S * k );
			m.setMatrixAt( i, _m.compose( _p, _q, _s ) );

		}

		m.instanceMatrix.needsUpdate = true;
		m.visible = alive > 0;

	}

	onTier( tier ) {

		this.U.backOn.value = tier === 'low' ? 0 : 1;

	}

	onHide() {

		SHIELDS.delete( this.handle );
		this.shards.count = 0;

	}

	/** 读数 / 检查用：当前状态。 */
	inspect() {

		return {
			t: this.t, phase: shieldPhase( this.t, this.breakAt ), center: this.center.toArray(), radii: Object.assign( {}, this.radii ),
			slots: Array.from( this.ring.ages ), grades: Array.from( this.ring.grades ), impacts: this.impacts.map( ( x ) => Object.assign( {}, x ) ),
			shards: this.layout.length, shardsLive: this.shards.visible ? this.shards.count : 0, broke: this.broke, breakFlash: this.flash, breakTime: this.breakTime ?? null
		};

	}

}

const Z_AXIS = new Vector3( 0, 0, 1 );
const _qs = new Quaternion();

function smooth01( x ) {

	const t = clamp01( x );
	return t * t * ( 3 - 2 * t );

}

function mixHi() {

	const a = new Color( ARC.core ), b = new Color( ARC.main );
	return a.lerp( b, 0.4 ).getHex();

}

/** Object3D 的世界包围盒（只算可见的网格）。 */
function boundsOf( obj ) {

	obj.updateWorldMatrix( true, true );
	const min = new Vector3( Infinity, Infinity, Infinity ), max = new Vector3( - Infinity, - Infinity, - Infinity );
	const v = new Vector3();
	obj.traverse( ( o ) => {

		if ( ! o.isMesh || ! o.geometry ) return;
		const g = o.geometry;
		if ( ! g.boundingBox ) g.computeBoundingBox();
		const b = g.boundingBox;
		for ( let i = 0; i < 8; i ++ ) {

			v.set( i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z ).applyMatrix4( o.matrixWorld );
			min.min( v );
			max.max( v );

		}

	} );
	return { min, max };

}

/**
 * 护盾预设。贴图要先 loadAtlasSet（tiles）。一个实例包住一个角色；timeline 按 D4 示范的节奏写（出场 0、首击 0.55 s、收场 3.15 s）。
 * 闪光：碎裂那一下（requestFlash，过限流）。
 */
export function shieldDef( { id = 'shield', maxPool = 2, preload = 1 } = {} ) {

	return {
		id, priority: PRIORITY.hit, maxPool, preload,
		layerList: SHIELD_LAYER_LIST,
		layerLint: { dark: false }, // 能量护盾（arcane）没有暗层；格挡命中 C07 的精防档有墨烟
		budget: { maxParticles: SHIELD.motes.count + 10 },
		timeline: { first: 0, last: 3.15 + SHIELD.overload, end: 3.15 + SHIELD.overload + SHIELD.motes.life[ 1 ] },
		flashes: [ 3.15 + SHIELD.overload ],
		factory: ( director, def ) => new ShieldInstance( director, def )
	};

}
