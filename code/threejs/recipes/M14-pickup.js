// M14 / M11 / M13 / T2 —— 拾取（N8 · S2 卡通 · light）：宝石周围的星点光晕、Line2 引导线、拾取爆星 + 贴地弹跳圈
//
// 出处（都是自己重写成 TSL，没有照搬代码）：
//   M11 爆星：tslfx impact（MIT，G4 R10）—— 白环半径 t^0.5 + 星片从中心飞出；五角星的距离场用 Inigo Quilez 的 sdStar5 公式（MIT）
//   M14 星点光晕：drei Sparkles（MIT）—— 0.05 / d − 0.1；M13 贴地环：tslfx shape（MIT，G4 R9a）—— 半径 t^0.5、粗细 1 → 0
//   T2 引导线：three 自带 Line2 + Line2NodeMaterial（屏幕空间恒定像素宽，G4 §2.2 T2「N8 引导线」）
// 三个预设：
//   gemAuraDef   宝石常驻光晕：宝石周围几颗星点一闪一闪地绕着转（实例化 Sprite，一次绘制；周期 = 宝石浮动周期，循环无接缝）+ 脚下一小块暖光斑（贴地、边缘淡出）。
//                low 档关星点光晕（只留光斑）
//   guideLineDef 引导线：从英雄脚下到宝石的一条贴地弧线，暗衬（7 px、半透明）+ 亮的流动虚线（3 px，往宝石那头流）；两头按线长淡出（不是一刀切的端点）。
//                Line2 在屏幕空间画（任何距离都是同样的像素宽）
//   pickupDef    拾取爆星：一张公告板里画白环（t^0.5）+ 中心四角星（0.16 s）+ 7 颗五角星往外飞（金色、暗金勾边：正午也读得出）+ 14 颗星点往外散；
//                地面一圈弹跳环（贴地、按世界高度淡出）
// 光敏：pickupDef 出场申请一次闪光（Director.requestFlash；1 秒第 4 次起放行 0）：白环、四角星、星点的亮度乘放行系数，被拒的那一下只剩小一号的金色星片。
// GPU 资源：每个实例自己的几何、材质、uniform（dispose 释放）；没有模块级共享 uniform。
import { Mesh, PlaneGeometry, Sprite, SpriteNodeMaterial, MeshBasicNodeMaterial, Line2NodeMaterial, CustomBlending, AddEquation, OneFactor, OneMinusSrcAlphaFactor,
	AdditiveBlending, Vector3, Vector4 } from 'three/webgpu';
import { uniform, uv, vec2, vec3, float, smoothstep, step, mix, max, min, abs, sin, cos, fract, floor, hash, color, instanceIndex, length, dot, clamp, sqrt, sign,
	attribute, positionGeometry, varying, positionWorld } from 'three/tsl';
import { Line2 } from 'three/addons/lines/webgpu/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { VFXInstance, PRIORITY } from '../director.js';
import { RENDER_ORDER } from '../shade-core.js';
import { PALETTE } from '../palette.js';
import { sceneLit } from './shield-core.js';
import { starShape } from './M11-smash.js';
import { PICKUP, D8_BEATS, burstRing, burstStarSeed, burstStarPose, gemHover, outBack, guideAlpha, sparkleFalloff } from './world-core.js';

export { PICKUP, burstRing, burstStarSeed, burstStarPose, gemHover, outBack, guideAlpha };

const LIGHT = PALETTE.light;
const GOLD_LINE = 0x7a3f08; // 星片勾边（暗金）
const TAU = Math.PI * 2;
const ZERO_DT = Object.freeze( { h: 0, core: 0, sparks: 0, ambient: 0 } );

const premult = ( m ) => {

	m.blending = CustomBlending;
	m.blendEquation = AddEquation;
	m.blendSrc = OneFactor;
	m.blendDst = OneMinusSrcAlphaFactor;
	return m;

};

/** 五角星距离场（Inigo Quilez sdStar5，MIT）：p 面片坐标、r 外半径、rf 内外比。< 0 = 星里。 */
function sdStar5( p0, r, rf ) {

	const k1 = vec2( 0.809016994375, - 0.587785252292 ), k2 = vec2( - 0.809016994375, - 0.587785252292 );
	let p = vec2( abs( p0.x ), p0.y );
	p = p.sub( k1.mul( max( dot( k1, p ), 0 ).mul( 2 ) ) );
	p = p.sub( k2.mul( max( dot( k2, p ), 0 ).mul( 2 ) ) );
	p = vec2( abs( p.x ), p.y.sub( r ) );
	const ba = vec2( k1.y.negate(), k1.x ).mul( rf ).sub( vec2( 0, 1 ) );
	const h = clamp( dot( p, ba ).div( dot( ba, ba ) ), 0, r );
	return length( p.sub( ba.mul( h ) ) ).mul( sign( p.y.mul( ba.x ).sub( p.x.mul( ba.y ) ) ) );

}

const rot2 = ( p, a ) => {

	const c = cos( a ), s = sin( a );
	return vec2( p.x.mul( c ).sub( p.y.mul( s ) ), p.x.mul( s ).add( p.y.mul( c ) ) );

};

// ---------------------------------------------------------------------------
// 拾取爆星
// ---------------------------------------------------------------------------

/**
 * 爆星面片材质（预乘）。U：ring / star（两条进度 0..1）、flash（放行系数）、stars[i] = (x, y, 转角, 大小)（面片 −1..1 坐标，JS 每步写）。
 * S2 卡通：硬边、三档色（近白 / 金 / 暗金勾边）。
 */
function burstMaterial( U ) {

	const B = PICKUP.burst;
	const m = premult( new SpriteNodeMaterial( { transparent: true, depthWrite: false } ) );
	const p = uv().sub( 0.5 ).mul( 2 );
	const AA = 0.014;
	// 星片：五角星 + 暗金勾边 + 白芯
	let body = float( 0 ), fill = float( 0 ), hot = float( 0 );
	for ( const s of U.stars ) {

		const q = rot2( p.sub( s.xy ), s.z );
		const R = s.w.mul( 0.13 ).add( 1e-4 );
		const d = sdStar5( q, R, 0.48 );
		const on = step( 1e-3, s.w );
		body = max( body, float( 1 ).sub( smoothstep( 0, AA, d ) ).mul( on ) );
		fill = max( fill, float( 1 ).sub( smoothstep( 0, AA, d.add( R.mul( 0.16 ) ) ) ).mul( on ) );
		hot = max( hot, float( 1 ).sub( smoothstep( 0, AA, d.add( R.mul( 0.5 ) ) ) ).mul( on ) );

	}

	// 白环：半径 t^0.5，由粗变细，最后 25% 收掉；减闪时变暗
	const r = length( p );
	// 环从小半径起（不是一张实心圆片），由粗变细
	const rr = sqrt( U.ring ).mul( 0.75 ).add( 0.25 ).mul( B.ring.radius );
	const rw = float( 1 ).sub( U.ring ).mul( B.ring.width ).add( 0.006 ); // 半宽
	const ringD = abs( r.sub( rr ) );
	const ring = float( 1 ).sub( smoothstep( rw.sub( AA ), rw, ringD ) ).mul( float( 1 ).sub( smoothstep( 0.35, 1, U.ring ) ) ).mul( step( 1e-3, U.ring ) );
	// 环的外沿一道金边（卡通勾线），里面才是白
	const ringCore = float( 1 ).sub( smoothstep( rw.mul( 0.45 ).sub( AA ), rw.mul( 0.45 ), ringD ) ).mul( ring );
	// 中心四角星（斜十字）：一边缩一边灭
	const size = float( 1 ).sub( U.star ).pow( 1.4 ).mul( B.star.size ).mul( U.flash.mul( 0.6 ).add( 0.4 ) );
	const ps = rot2( p, 0.25 );
	const star = starShape( ps, size, float( AA * 2 ) ).mul( smoothstep( 0.01, 0.03, size ) ).mul( step( U.star, 0.999 ) );
	const rim = body.sub( fill ).max( 0 );
	const gold = mix( mix( color( LIGHT.main ), color( GOLD_LINE ), rim ), color( 0xfffbea ), hot );
	const white = max( ringCore.mul( U.flash.mul( 0.5 ).add( 0.3 ) ), star.mul( 0.85 ) );
	body = max( body, ring.mul( 0.8 ) );
	const a = max( body, white );
	m.colorNode = mix( gold, color( 0xfffdf2 ), white.min( 1 ) ).mul( a ).mul( mix( float( 1 ), float( 0.85 ), U.lit ) );
	m.opacityNode = a.mul( 0.95 );
	m.maskNode = a.greaterThan( 0.004 );
	m.name = 'vfx:pickup:burst';
	return m;

}

/** 爆开的星点（实例化 Sprite）：第 i 颗按 hash 定方向、速度，x（0..1 寿命）飞出 + 一闪一闪地淡掉；亮度 0.05 / d − 0.1。 */
function burstSparkMaterial( U ) {

	const m = new SpriteNodeMaterial( { transparent: true, depthWrite: false, blending: AdditiveBlending } );
	const i = float( instanceIndex );
	const h1 = hash( i.add( U.seed ) ), h2 = hash( i.mul( 1.37 ).add( 7.1 ).add( U.seed ) ), h3 = hash( i.mul( 2.11 ).add( 3.7 ) );
	const ang = h1.mul( TAU );
	const el = h2.mul( 1.1 ).add( 0.15 );
	const x = U.x;
	const k = float( 1 ).sub( float( 1 ).sub( x ).pow( 3 ) );
	const dist = k.mul( h3.mul( 0.55 ).add( 0.45 ) ).mul( 0.85 );
	m.positionNode = vec3( cos( ang ).mul( cos( el ) ).mul( dist ), sin( el ).mul( dist ).sub( x.mul( x ).mul( 0.25 ) ), sin( ang ).mul( cos( el ) ).mul( dist ) ).mul( U.scale );
	const sz = float( 0.08 ).mul( h3.mul( 0.6 ).add( 0.7 ) ).mul( float( 1 ).sub( x.mul( 0.5 ) ) ).mul( U.scale );
	m.scaleNode = vec2( sz, sz );
	const d = length( uv().sub( 0.5 ) );
	const glow = max( float( 0.05 ).div( max( d, 1e-3 ) ).sub( 0.1 ), 0 ).min( 1.5 );
	const tw = sin( x.mul( 22 ).add( h2.mul( 6.28 ) ) ).mul( 0.25 ).add( 0.75 );
	// 先散开再亮（全挤在中心那几帧不画：14 颗叠在一点是 overdraw 尖峰）
	const fade = smoothstep( 0.07, 0.16, x ).mul( float( 1 ).sub( smoothstep( 0.55, 1, x ) ) ).mul( step( x, 0.999 ) ).mul( U.flash );
	m.colorNode = mix( color( LIGHT.main ), color( 0xfff6d0 ), glow.min( 1 ) ).mul( glow ).mul( fade ).mul( tw ).mul( mix( float( 1 ), float( 0.75 ), U.lit ) );
	m.opacityNode = glow.min( 1 ).mul( fade );
	m.name = 'vfx:pickup:sparkles';
	return m;

}

/** 贴地弹跳环（预乘、平躺）：半径 t^0.5、粗细 1 → 0、边缘软；只在离地 2 cm 处画（不和地面抢深度，不被切出直边）。 */
function groundRingMaterial( U ) {

	const m = premult( new MeshBasicNodeMaterial( { transparent: true, depthWrite: false } ) );
	const q = uv().sub( 0.5 ).mul( 2 );
	const r = length( q );
	const rr = sqrt( U.gx ).mul( 0.92 );
	const w = float( 1 ).sub( U.gx ).mul( 0.16 ).add( 0.01 );
	const ring = float( 1 ).sub( smoothstep( w.mul( 0.5 ), w, abs( r.sub( rr ) ) ) ).mul( float( 1 ).sub( smoothstep( 0.6, 1, U.gx ) ) ).mul( step( 1e-3, U.gx ) );
	const a = ring.mul( mix( float( 0.6 ), float( 0.75 ), U.lit ) );
	m.colorNode = mix( color( LIGHT.main ), color( GOLD_LINE ), U.lit.mul( 0.45 ) ).mul( a ).mul( U.flash.mul( 0.4 ).add( 0.6 ) );
	m.opacityNode = a;
	m.maskNode = a.greaterThan( 0.004 );
	m.name = 'vfx:pickup:ground-ring';
	return m;

}

export class PickupInstance extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		const B = PICKUP.burst;
		this.U = {
			ring: uniform( 0 ), star: uniform( 0 ), flash: uniform( 1 ), lit: uniform( 0 ), x: uniform( 0 ), gx: uniform( 0 ), seed: uniform( 0 ), scale: uniform( 1 ),
			stars: Array.from( { length: B.stars }, () => uniform( new Vector4( 0, 0, 0, 0 ) ) )
		};
		this.quad = this.addMesh( new Sprite( burstMaterial( this.U ) ), 0.5 );
		this.quad.renderOrder = RENDER_ORDER.flash;
		const sp = new Sprite( burstSparkMaterial( this.U ) );
		sp.count = B.sparkles;
		this.sparkles = this.addMesh( sp, 0.6 );
		this.sparkles.renderOrder = RENDER_ORDER.sparks;
		const g = new PlaneGeometry( 1, 1 );
		g.rotateX( - Math.PI / 2 );
		this.ground = this.addMesh( new Mesh( g, groundRingMaterial( this.U ) ), 0.25 );
		this.ground.renderOrder = RENDER_ORDER.ground;
		this.seeds = [];

	}

	/** params：{ position（宝石中心）, floorY = 0, flash?（上级已申请时传入） } */
	start( p ) {

		const B = PICKUP.burst;
		this.t = 0;
		this.ts = 0;
		this.flash = p.flash ?? this.director.requestFlash( 1 );
		this.U.flash.value = this.flash;
		this.U.seed.value = this.rng.range( 0, 100 );
		this.U.scale.value = this.scale;
		const amb = this.director.ambientLight( 0.5 );
		this.U.lit.value = sceneLit( amb.lum );
		this.seeds.length = 0;
		const r = () => this.rng.next();
		for ( let i = 0; i < B.stars; i ++ ) this.seeds.push( burstStarSeed( i, r ) );
		this.pos = p.position.clone();
		this.floorY = p.floorY ?? 0;
		this.quad.position.copy( this.pos );
		this.quad.scale.setScalar( B.size * this.scale );
		this.quad.visible = true;
		this.sparkles.position.copy( this.pos );
		this.sparkles.visible = this.director.tier !== 'low' && this.flash > 0;
		this.ground.position.set( this.pos.x, this.floorY + 0.02 * this.scale, this.pos.z );
		this.ground.scale.setScalar( 1.5 * this.scale );
		this.ground.visible = this.director.tier !== 'low';
		this.update( ZERO_DT );

	}

	update( dt ) {

		const B = PICKUP.burst, U = this.U;
		this.t += dt.core;
		this.ts += dt.sparks;
		U.ring.value = Math.min( 1, this.t / B.ring.life );
		U.star.value = Math.min( 1, this.t / B.star.life );
		const x = Math.min( 1, this.ts / B.life );
		U.x.value = x;
		U.gx.value = Math.min( 1, Math.max( 0, ( this.t - 0.04 ) / 0.45 ) );
		const k = this.flash > 0 ? 1 : 0.7; // 被限流的一下：星片小一号
		for ( let i = 0; i < this.seeds.length; i ++ ) {

			const s = this.seeds[ i ], ps = burstStarPose( s, x );
			U.stars[ i ].value.set( Math.cos( s.ang ) * ps.r, Math.sin( s.ang ) * ps.r + s.lift * x - 0.25 * x * x, s.spin * this.ts, ps.s * k );

		}

		const alive = this.ts < B.life || this.t < B.ring.life || U.gx.value < 1;
		this.quad.visible = alive;
		this.sparkles.visible = alive && this.director.tier !== 'low' && this.flash > 0;
		this.ground.visible = alive && this.director.tier !== 'low'; // low 档不出贴地环（overdraw 留余量）
		return alive;

	}

	inspect() {

		return { t: +this.t.toFixed( 4 ), flash: this.flash, ring: +this.U.ring.value.toFixed( 4 ), x: +this.U.x.value.toFixed( 4 ), sparkles: this.sparkles.visible };

	}

}

/** 层清单（拾取 = 0）。hdr：白环 / 四角星 1（压在高亮判据附近，不是闪光）、星片 1、星点 1.5（单颗 0.05 / d 封顶）、弹跳环 0.75。 */
export const PICKUP_LAYER_LIST = Object.freeze( [
	{ id: 'star', role: 'flash', start: 0, life: PICKUP.burst.star.life, blend: 'premult', hdr: 1, parts: 'quad' },
	{ id: 'ring', role: 'core', start: 0, life: PICKUP.burst.ring.life, blend: 'premult', hdr: 1, parts: 'quad' },
	{ id: 'stars', role: 'body', start: 0.01, life: PICKUP.burst.life, blend: 'premult', hdr: 1, parts: 'quad' },
	{ id: 'sparkles', role: 'sparks', start: 0.02, life: PICKUP.burst.life, blend: 'additive', hdr: 1.5, parts: 'sparkles' },
	{ id: 'bounce', role: 'ground', start: 0.04, life: 0.45, blend: 'premult', hdr: 0.75, parts: 'ground' }
] );

/** 拾取爆星预设（N8）：priority hit（满额也不被拒）；出场申请一份闪光。 */
export function pickupDef( { id = 'pickup', maxPool = 4, preload = 1 } = {} ) {

	return {
		id, priority: PRIORITY.hit, maxPool, preload,
		layerList: PICKUP_LAYER_LIST,
		layerLint: { dark: false },
		budget: { maxParticles: 0 },
		timeline: { first: 0, last: PICKUP.burst.ring.life, end: PICKUP.burst.life },
		flashes: [ 0 ],
		hitstop: { core: 'realtime', sparks: 'freeze', ambient: 0.05 },
		factory: ( director, def ) => new PickupInstance( director, def )
	};

}

// ---------------------------------------------------------------------------
// 引导线（T2）
// ---------------------------------------------------------------------------

/**
 * 引导线材质：Line2NodeMaterial（屏幕空间、px 像素宽）。不用它自带的虚线（硬 discard）：按线上距离（varying）自己画软边虚线、往终点流，
 * 两头按线长淡出。U：alpha（整体）、flow（流过的距离，米）、len（线长，米）、lit。under = true 是下面那条暗衬（不虚、宽一点、半透明）。
 */
function guideMaterial( U, { under = false } = {} ) {

	const G = PICKUP.guide;
	const m = new Line2NodeMaterial( { linewidth: under ? G.underPx : G.px, worldUnits: false, transparent: true, depthWrite: false, dashed: false } );
	const dist = varying( positionGeometry.y.lessThan( 0.5 ).select( attribute( 'instanceDistanceStart' ), attribute( 'instanceDistanceEnd' ) ) );
	const ends = smoothstep( 0, 0.35, dist ).mul( float( 1 ).sub( smoothstep( U.len.sub( 0.3 ), U.len.sub( 0.05 ), dist ) ) );
	if ( under ) {

		m.colorNode = color( 0x2a1a06 );
		m.opacityNode = ends.mul( U.alpha ).mul( mix( float( 0.32 ), float( 0.5 ), U.lit ) );

	} else {

		const per = G.dash + G.gap;
		const s = fract( dist.sub( U.flow ).div( per ) );
		const dash = smoothstep( 0, 0.12, s ).mul( float( 1 ).sub( smoothstep( G.dash / per - 0.12, G.dash / per, s ) ) );
		m.colorNode = mix( color( LIGHT.main ), color( 0xfff3c0 ), dash.mul( 0.5 ) ).mul( mix( float( 0.95 ), float( 0.85 ), U.lit ) );
		m.opacityNode = ends.mul( U.alpha ).mul( dash.mul( 0.75 ).add( 0.15 ) );

	}

	m.name = under ? 'vfx:guide:under' : 'vfx:guide:dash';
	return m;

}

export class GuideLineInstance extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		this.U = { alpha: uniform( 0 ), flow: uniform( 0 ), len: uniform( 1 ), lit: uniform( 0 ) };
		this.n = def.points || 24;
		this.under = this.addMesh( new Line2( new LineGeometry(), guideMaterial( this.U, { under: true } ) ), 0 );
		this.line = this.addMesh( new Line2( new LineGeometry(), guideMaterial( this.U ) ), 0.25 );
		this.under.renderOrder = RENDER_ORDER.ground;
		this.line.renderOrder = RENDER_ORDER.ground + 1;
		this.pts = new Float32Array( this.n * 3 );
		// 预热时就要有段数据（空的 LineGeometry 没有 instanceStart，实例数是 Infinity，画不出来）：先放一条极短的线，start 时换成真的
		for ( let i = 0; i < this.n; i ++ ) this.pts[ i * 3 ] = i * 1e-3;
		for ( const l of [ this.under, this.line ] ) {

			l.geometry.setPositions( this.pts );
			l.computeLineDistances();

		}

	}

	/**
	 * params：{ from（起点，地面上）, to（终点：宝石脚下）, floorY = 0, bend = 0.6（往侧面弯多少米，正 = 起点看过去的右手边）, cycleT = 0（本轮里的起始时刻）}
	 * 引导线照本轮节拍淡入、拾取那一刻收掉（guideAlpha）。
	 */
	start( p ) {

		const G = PICKUP.guide;
		const a = p.from, b = p.to, y = ( p.floorY ?? 0 ) + G.lift * this.scale;
		const dx = b.x - a.x, dz = b.z - a.z, len = Math.hypot( dx, dz ) || 1;
		const nx = - dz / len, nz = dx / len, bend = ( p.bend ?? 0.6 ) * this.scale;
		let total = 0, px = a.x, pz = a.z;
		for ( let i = 0; i < this.n; i ++ ) {

			const k = i / ( this.n - 1 ), w = Math.sin( k * Math.PI ) * bend;
			const x = a.x + dx * k + nx * w, z = a.z + dz * k + nz * w;
			if ( i > 0 ) total += Math.hypot( x - px, z - pz );
			px = x;
			pz = z;
			this.pts.set( [ x, y, z ], i * 3 );

		}

		for ( const l of [ this.under, this.line ] ) {

			l.geometry.setPositions( this.pts );
			l.computeLineDistances();
			l.visible = true;

		}

		this.U.len.value = total;
		const amb = this.director.ambientLight( 0.5 );
		this.U.lit.value = sceneLit( amb.lum );
		this.t = p.cycleT ?? 0;
		this.update( ZERO_DT );

	}

	update( dt ) {

		this.t += dt.ambient;
		const a = guideAlpha( this.t );
		this.U.alpha.value = a;
		this.U.flow.value = this.t * PICKUP.guide.speed * this.scale;
		const live = this.t < D8_BEATS.pickup + PICKUP.guide.fadeOut;
		this.line.visible = live && a > 0;
		this.under.visible = this.line.visible && this.director.tier !== 'low'; // low 档不画暗衬线
		return live;

	}

	inspect() {

		return { t: +this.t.toFixed( 4 ), alpha: +this.U.alpha.value.toFixed( 4 ), len: +this.U.len.value.toFixed( 4 ) };

	}

}

/** 引导线层清单：暗衬（smoke：读得出靠它的明暗）+ 亮虚线（body）。只是拾取的一部分（fragment）。 */
export const GUIDE_LAYER_LIST = Object.freeze( [
	{ id: 'under', role: 'smoke', start: D8_BEATS.guideIn, life: D8_BEATS.pickup - D8_BEATS.guideIn, blend: 'normal', hdr: 0, parts: 'under' },
	{ id: 'dash', role: 'body', start: D8_BEATS.guideIn, life: D8_BEATS.pickup - D8_BEATS.guideIn, blend: 'normal', hdr: 0.95, parts: 'line' }
] );

export function guideLineDef( { id = 'guide', maxPool = 3, preload = 1, points = 24 } = {} ) {

	return {
		id, priority: PRIORITY.status, maxPool, preload, points,
		layerList: GUIDE_LAYER_LIST,
		layerLint: { fragment: true },
		budget: { maxParticles: 0 },
		timeline: { first: D8_BEATS.guideIn, last: D8_BEATS.pickup, end: D8_BEATS.pickup + PICKUP.guide.fadeOut },
		flashes: [],
		hitstop: { core: 'realtime', sparks: 'realtime', ambient: 0.05 },
		factory: ( director, def ) => new GuideLineInstance( director, def )
	};

}

// ---------------------------------------------------------------------------
// 宝石常驻光晕（M14 星点光晕 + 贴地光斑）
// ---------------------------------------------------------------------------

/** 星点绕宝石转（周期 = 宝石浮动周期，整数圈 → 循环无接缝），一闪一闪（亮度 0.05 / d − 0.1 × 闪烁）。 */
function auraSparkMaterial( U, count ) {

	const m = new SpriteNodeMaterial( { transparent: true, depthWrite: false, blending: AdditiveBlending } );
	const i = float( instanceIndex );
	const h1 = hash( i.add( 5.3 ) ), h2 = hash( i.mul( 1.91 ).add( 2.2 ) );
	const ang = i.div( count ).mul( TAU ).add( U.phase.mul( TAU ) ).add( h1.mul( 0.6 ) );
	const rad = float( PICKUP.sparkles.radius ).mul( h2.mul( 0.4 ).add( 0.75 ) );
	m.positionNode = vec3( cos( ang ).mul( rad ), sin( U.phase.mul( TAU * 2 ).add( h1.mul( 6.28 ) ) ).mul( 0.14 ), sin( ang ).mul( rad ) ).mul( U.scale );
	const tw = smoothstep( 0.45, 1, sin( U.phase.mul( TAU * 2 ).add( h2.mul( 6.28 ) ) ).mul( 0.5 ).add( 0.5 ) );
	const sz = float( 0.09 ).mul( tw.mul( 0.6 ).add( 0.4 ) ).mul( U.scale );
	m.scaleNode = vec2( sz, sz );
	const d = length( uv().sub( 0.5 ) );
	const glow = max( float( 0.05 ).div( max( d, 1e-3 ) ).sub( 0.1 ), 0 ).min( 1.4 );
	m.colorNode = mix( color( LIGHT.main ), color( 0xfff8dc ), glow.min( 1 ) ).mul( glow ).mul( tw ).mul( U.level ).mul( mix( float( 1 ), float( 0.7 ), U.lit ) );
	m.opacityNode = glow.min( 1 ).mul( tw ).mul( U.level );
	m.name = 'vfx:gem:sparkles';
	return m;

}

/** 宝石脚下的暖光斑（贴地预乘，只加光、边缘淡出）。 */
function auraPoolMaterial( U ) {

	const m = premult( new MeshBasicNodeMaterial( { transparent: true, depthWrite: false } ) );
	const r = length( uv().sub( 0.5 ).mul( 2 ) );
	const pool = float( 1 ).sub( smoothstep( 0.1, 1, r ) ).pow( 2 ).mul( U.level ).mul( mix( float( 0.32 ), float( 0.12 ), U.lit ) );
	m.colorNode = color( LIGHT.main ).mul( pool );
	m.opacityNode = float( 0 );
	m.maskNode = pool.greaterThan( 0.003 );
	m.name = 'vfx:gem:pool';
	return m;

}

export class GemAuraInstance extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		const n = PICKUP.sparkles.count;
		this.U = { phase: uniform( 0 ), level: uniform( 0 ), lit: uniform( 0 ), scale: uniform( 1 ) };
		const sp = new Sprite( auraSparkMaterial( this.U, n ) );
		sp.count = n;
		this.sparkles = this.addMesh( sp, 0.5 );
		this.sparkles.renderOrder = RENDER_ORDER.sparks;
		const g = new PlaneGeometry( 1, 1 );
		g.rotateX( - Math.PI / 2 );
		this.pool = this.addMesh( new Mesh( g, auraPoolMaterial( this.U ) ), 0.1 );
		this.pool.renderOrder = RENDER_ORDER.ground;

	}

	/** params：{ gem（宝石网格：跟着它的位置；它不可见 / 缩到 0 时光晕也收）, base（宝石的世界中心，浮动之前）, floorY = 0 } */
	start( p ) {

		this.gem = p.gem;
		this.base = p.base.clone();
		this.floorY = p.floorY ?? 0;
		this.baseScale = p.gem.scale.x || 1;
		this.t = 0;
		this.U.scale.value = this.scale;
		const amb = this.director.ambientLight( 0.5 );
		this.U.lit.value = sceneLit( amb.lum );
		this.pool.position.set( this.base.x, this.floorY + 0.015 * this.scale, this.base.z );
		this.pool.scale.setScalar( 1.1 * this.scale );
		this.update( ZERO_DT );

	}

	update( dt ) {

		this.t += dt.ambient;
		const x = this.t / PICKUP.gem.bobPeriod;
		this.U.phase.value = x - Math.floor( x );
		const g = this.gem;
		const lv = g && g.visible ? Math.min( 1, Math.max( 0, g.scale.x / this.baseScale ) ) : 0;
		this.U.level.value = lv;
		this.sparkles.position.copy( g ? g.position : this.base );
		this.sparkles.visible = lv > 0 && this.director.tier !== 'low';
		this.pool.visible = lv > 0;
		return true;

	}

	inspect() {

		return { level: +this.U.level.value.toFixed( 4 ), sparkles: this.sparkles.visible };

	}

}

export const GEM_AURA_LAYER_LIST = Object.freeze( [
	{ id: 'sparkles', role: 'sparks', start: 0, life: PICKUP.gem.bobPeriod, blend: 'additive', hdr: 1.4, parts: 'sparkles' },
	{ id: 'pool', role: 'ground', start: 0, life: PICKUP.gem.bobPeriod, blend: 'premult', hdr: 0.32, parts: 'pool' }
] );

export function gemAuraDef( { id = 'gemfx', maxPool = 2, preload = 1 } = {} ) {

	return {
		id, priority: PRIORITY.ambient, maxPool, preload,
		layerList: GEM_AURA_LAYER_LIST,
		layerLint: { fragment: true },
		budget: { maxParticles: 0 },
		timeline: { first: 0, last: PICKUP.gem.bobPeriod, end: PICKUP.gem.bobPeriod },
		flashes: [],
		hitstop: { core: 'realtime', sparks: 'realtime', ambient: 0.05 },
		factory: ( director, def ) => new GemAuraInstance( director, def )
	};

}

/** 宝石摆位（演示与游戏共用的纯 JS）：t 秒（相对出场 / 重新冒出）时的高度与缩放。返回 { y, s }（s = 冒出时的 outBack 缩放，拾取后 0）。 */
export function gemPose( t, popT, P = PICKUP ) {

	const s = popT === null ? 1 : outBack( popT / P.pop.life );
	return { y: gemHover( t ), s: Math.max( 0, s ) };

}

export { sparkleFalloff };
