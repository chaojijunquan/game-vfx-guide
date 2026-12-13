// M14 / M11 / T2 —— 拾取（N8 · S2 卡通 · light）：宝石周围的星点光晕、Line2 引导线、拾取爆星
//
// 出处（都是自己重写成 TSL，没有照搬代码）：
//   M11 爆星：tslfx impact（MIT，G4 R10）—— 半径 t^0.5 往外冲 + 星片从中心飞出；五角星的距离场用 Inigo Quilez 的 sdStar5 公式（MIT）
//   M14 星点光晕：drei Sparkles（MIT）—— 0.05 / d − 0.1
//   T2 引导线：three 自带 Line2 + Line2NodeMaterial（屏幕空间恒定像素宽，G4 §2.2 T2「N8 引导线」）
// 一个预设 pickupDef = 一个实例（同屏只算 1 个特效），常驻在宝石身上，三部分：
//   光晕   宝石周围几颗星点一闪一闪地绕着转（实例化 Sprite，一次绘制；周期 = 宝石浮动周期，循环无接缝）+ 脚下一小块暖光斑（贴地、边缘淡出）。
//          跟着宝石：宝石不可见 / 缩到 0 时一起收。low 档关星点光晕（只留光斑）
//   引导线 showGuide(...)：从英雄脚下到宝石的一条贴地弧线（一条 Line2 画两层）：暗衬（7 px、半透明）+ 亮的流动虚线（中间 3 px，往宝石那头流）；两头按线长淡出。
//          Line2 在屏幕空间画（任何距离都是同样的像素宽）；照本轮节拍淡入、拾取那一刻 0.2 s 收掉（guideAlpha）
//   爆星   pick(...)：一张公告板里画 8 道往外散开的星芒（细长的尖梭形，近白芯 + 金身 + 暗金勾边：正午也读得出）+ 中心四角星（0.12 s）
//          + 7 颗五角星往外抛、落（快慢差一倍多，不排成一圈；大小差三倍、每颗各取一种色调：金 / 琥珀 / 淡柠檬 / 奶白，勾边是同色相深一档的细线，不像一排贴纸）
//          + 14 颗星点往外散。
//          不画白环：环 + 环里的星在近景读成「圆环徽章」（界面图标）；贴地弹跳环也去掉了（正午中景读成地上的一个金圈）。每次拾取的随机量由 key 定（同一个 key → 同一个爆星：整轮循环逐像素相同）
// 光敏：每次 pick 申请一次闪光（Director.requestFlash；1 秒第 4 次起放行 0）：星芒的白芯、四角星、星点的亮度乘放行系数，被拒的那一下只剩小一号的金色星片。
// GPU 资源：每个实例自己的几何、材质、uniform（dispose 释放）；没有模块级共享 uniform。
import { Mesh, PlaneGeometry, Sprite, SpriteNodeMaterial, MeshBasicNodeMaterial, Line2NodeMaterial, CustomBlending, AddEquation, OneFactor, OneMinusSrcAlphaFactor,
	AdditiveBlending, Vector3, Vector4 } from 'three/webgpu';
import { uniform, uv, vec2, vec3, float, smoothstep, step, mix, max, min, abs, sin, cos, fract, floor, hash, color, instanceIndex, length, dot, clamp, sqrt, sign, atan, pow,
	attribute, positionGeometry, varying } from 'three/tsl';
import { Line2 } from 'three/addons/lines/webgpu/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { VFXInstance, PRIORITY } from '../director.js';
import { RENDER_ORDER } from '../shade-core.js';
import { PALETTE } from '../palette.js';
import { VfxRng, deriveSeed } from '../rng.js';
import { sceneLit } from './shield-core.js';
import { starShape } from './M11-smash.js';
import { PICKUP, D8_BEATS, burstRay, burstStarSeed, burstStarPose, gemHover, outBack, guideAlpha, sparkleFalloff } from './world-core.js';

export { PICKUP, burstRay, burstStarSeed, burstStarPose, gemHover, outBack, guideAlpha };

const LIGHT = PALETTE.light;
const GOLD_LINE = 0x7a3f08; // 星芒勾边（暗金）；星片的勾边按 PICKUP.burst.tints 各自取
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
 * 爆星面片材质（预乘）。U：ray / star（两条进度 0..1）、flash（放行系数）、seed（每次拾取的星芒长短）、stars[i] = (x, y, 转角, 大小)（面片 −1..1 坐标，JS 每步写）。
 * S2 卡通：硬边（按 AA 宽度抗锯齿）、三档色（近白芯 / 金 / 暗金勾边）。
 */
function burstMaterial( U ) {

	const B = PICKUP.burst, R = B.rays;
	const m = premult( new SpriteNodeMaterial( { transparent: true, depthWrite: false } ) );
	const p = uv().sub( 0.5 ).mul( 2 );
	const AA = 0.012;
	// 星片：五角星，每颗按序号取自己的色调（身 / 同色相深一档的细勾边 / 白芯大小 / 星角胖瘦，见 PICKUP.burst.tints），后画的盖在前面的上面
	let starA = float( 0 ), starC = vec3( 0, 0, 0 );
	U.stars.forEach( ( s, i ) => {

		const [ bodyHex, rimHex, hotK, rf ] = B.tints[ i % B.tints.length ];
		const q = rot2( p.sub( s.xy ), s.z );
		const Rs = s.w.mul( 0.12 ).add( 1e-4 );
		const d = sdStar5( q, Rs, rf );
		const on = step( 1e-3, s.w );
		const body = float( 1 ).sub( smoothstep( 0, AA, d ) ).mul( on );
		const fill = float( 1 ).sub( smoothstep( 0, AA, d.add( Rs.mul( 0.1 ) ) ) );
		const hot = float( 1 ).sub( smoothstep( 0, AA, d.add( Rs.mul( hotK ) ) ) );
		const c = mix( mix( color( rimHex ), color( bodyHex ), fill ), color( 0xfffbea ), hot );
		starC = mix( starC, c, body );
		starA = max( starA, body );

	} );

	// 星芒：R.count 道细长的尖梭，头部按 t^0.5 往外冲、尾巴跟着拉长再收短，越到后面越细；一长一短交错（每次拾取按 seed 再错一点）
	const r = length( p );
	const ang = atan( p.y, p.x );
	const u = ang.div( TAU ).mul( R.count ).add( 0.5 + 0.25 ); // 斜着放（不和四角星的十字重合）
	const idx = floor( u );
	const fu = fract( u ).sub( 0.5 ); // −0.5..0.5：离这道星芒中线的角度（一道的宽度为单位）
	const hr = hash( idx.add( U.seed ) );
	const longK = mix( float( 0.62 ), float( 1.0 ), step( 0.5, fract( idx.mul( 0.5 ) ) ) ).mul( hr.mul( 0.25 ).add( 0.88 ) );
	const x = U.ray;
	const head = sqrt( x ).mul( 0.8 ).add( 0.2 ).mul( R.radius ).mul( longK );
	const len = float( R.len ).mul( longK ).mul( smoothstep( 0, 0.25, x ).mul( float( 1 ).sub( x.mul( 0.55 ) ) ) ).add( 0.02 );
	const along = clamp( r.sub( head.sub( len ) ).div( len ), 0, 1 ); // 0 尾 → 1 头
	const inSeg = step( head.sub( len ), r ).mul( step( r, head ) );
	const perp = abs( fu ).mul( TAU / R.count ).mul( r ); // 到中线的弧长（面片单位）
	// 针形：两头尖、最宽处靠近头部（往外冲的那一头），整体随时间变细
	const spindle = clamp( min( along.div( 0.7 ), float( 1 ).sub( along ).div( 0.3 ) ), 0, 1 );
	const w = float( R.width ).mul( spindle ).mul( float( 1 ).sub( x ).pow( 0.5 ) ).mul( longK );
	const live = step( 1e-3, x ).mul( step( x, 0.999 ) );
	const ray = float( 1 ).sub( smoothstep( w.sub( AA ), w, perp ) ).mul( inSeg ).mul( live );
	const rayCore = float( 1 ).sub( smoothstep( w.mul( 0.4 ).sub( AA ), w.mul( 0.4 ), perp ) ).mul( inSeg ).mul( live );
	const rayRim = float( 1 ).sub( smoothstep( w.add( 0.012 ).sub( AA ), w.add( 0.012 ), perp ) ).mul( inSeg ).mul( live ).mul( step( 0.004, w ) );
	// 中心四角星（斜十字）：一边缩一边灭
	const size = float( 1 ).sub( U.star ).pow( 1.4 ).mul( B.star.size ).mul( U.flash.mul( 0.6 ).add( 0.4 ) );
	const ps = rot2( p, 0.25 );
	const star = starShape( ps, size, float( AA * 2 ) ).mul( smoothstep( 0.01, 0.03, size ) ).mul( step( U.star, 0.999 ) );
	// 星芒三档色：勾边暗金 → 金 → 白芯（白芯的亮度乘放行系数）；星片各自的色调盖在星芒上面
	const outline = rayRim.sub( ray ).max( 0 );
	const rayCol = mix( mix( color( LIGHT.main ), color( GOLD_LINE ), outline ), color( 0xfffbea ), rayCore.mul( U.flash.mul( 0.7 ).add( 0.3 ) ) );
	const gold = mix( rayCol, starC, starA );
	const white = star.mul( 0.85 );
	const a = max( max( starA, rayRim ), white );
	m.colorNode = mix( gold, color( 0xfffdf2 ), white.min( 1 ) ).mul( a ).mul( mix( float( 1 ), float( 0.9 ), U.lit ) );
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
	const dist = k.mul( 0.8 ).add( 0.2 ).mul( h3.mul( 0.55 ).add( 0.45 ) ).mul( 0.85 ); // 从 0.2 倍半径起（不全挤在中心：14 颗叠在一点是 overdraw 尖峰）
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
	m.maskNode = glow.mul( fade ).greaterThan( 0.004 ); // 还没散开（fade 0）、光晕以外的片元丢掉：14 颗叠在中心那几帧不算 overdraw
	m.name = 'vfx:pickup:sparkles';
	return m;

}

/**
 * 引导线材质：一条 Line2NodeMaterial（屏幕空间、underPx 像素宽）画两层 —— 整宽的暗衬（半透明）+ 中间 px 像素宽的亮虚线（往终点流）。
 * 横向位置取模板四边形的 x（−1..1，varying 插值）；不用两条线叠：Line2 每段的端帽在折点处互相重叠，两条线叠起来折点处是 4 层 overdraw。
 * 不用它自带的虚线（硬 discard）：按线上距离（varying）自己画软边虚线、往终点流，两头按线长淡出。
 * U：alpha（整体）、flow（流过的距离，米）、len（线长，米）、lit、under（暗衬画不画：low 档 0）。
 */
function guideMaterial( U ) {

	const G = PICKUP.guide;
	const m = new Line2NodeMaterial( { linewidth: G.underPx, worldUnits: false, transparent: true, depthWrite: false, dashed: false } );
	const dist = varying( positionGeometry.y.lessThan( 0.5 ).select( attribute( 'instanceDistanceStart' ), attribute( 'instanceDistanceEnd' ) ) );
	const across = abs( varying( positionGeometry.x ) ); // 0 中线 → 1 边
	const ends = smoothstep( 0, 0.35, dist ).mul( float( 1 ).sub( smoothstep( U.len.sub( 0.3 ), U.len.sub( 0.05 ), dist ) ) );
	const per = G.dash + G.gap;
	const sd = fract( dist.sub( U.flow ).div( per ) );
	const dash = smoothstep( 0, 0.12, sd ).mul( float( 1 ).sub( smoothstep( G.dash / per - 0.12, G.dash / per, sd ) ) );
	const coreW = G.px / G.underPx;
	const core = float( 1 ).sub( smoothstep( coreW - 0.1, coreW + 0.08, across ) );
	const aU = mix( float( 0.32 ), float( 0.5 ), U.lit ).mul( U.under ).mul( float( 1 ).sub( smoothstep( 0.8, 1, across ) ) );
	const aD = core.mul( dash.mul( 0.75 ).add( 0.15 ) );
	const a = aD.add( aU.mul( float( 1 ).sub( aD ) ) );
	const cD = mix( color( LIGHT.main ), color( 0xfff3c0 ), dash.mul( 0.5 ) ).mul( mix( float( 0.95 ), float( 0.85 ), U.lit ) );
	m.colorNode = cD.mul( aD ).add( color( 0x2a1a06 ).mul( aU.mul( float( 1 ).sub( aD ) ) ) ).div( a.max( 1e-4 ) );
	m.opacityNode = a.mul( ends ).mul( U.alpha );
	m.name = 'vfx:guide';
	return m;

}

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
	m.maskNode = glow.mul( tw ).mul( U.level ).greaterThan( 0.004 );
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

// ---------------------------------------------------------------------------
// 一个实例：光晕 + 引导线 + 爆星
// ---------------------------------------------------------------------------

export class PickupInstance extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		const B = PICKUP.burst;
		// 爆星
		this.U = {
			ray: uniform( 0 ), star: uniform( 0 ), flash: uniform( 1 ), lit: uniform( 0 ), x: uniform( 0 ), seed: uniform( 0 ), scale: uniform( 1 ),
			stars: Array.from( { length: B.stars }, () => uniform( new Vector4( 0, 0, 0, 0 ) ) )
		};
		this.quad = this.addMesh( new Sprite( burstMaterial( this.U ) ), 0.5 );
		this.quad.renderOrder = RENDER_ORDER.flash;
		const sp = new Sprite( burstSparkMaterial( this.U ) );
		sp.count = B.sparkles;
		this.sparkles = this.addMesh( sp, 0.6 );
		this.sparkles.renderOrder = RENDER_ORDER.sparks;
		this.seeds = [];
		this.burstRng = new VfxRng( 1 );
		// 引导线
		this.GU = { alpha: uniform( 0 ), flow: uniform( 0 ), len: uniform( 1 ), lit: uniform( 0 ), under: uniform( 1 ) };
		this.n = def.points || 24;
		this.guideLine = this.addMesh( new Line2( new LineGeometry(), guideMaterial( this.GU ) ), 0.25 );
		this.guideLine.renderOrder = RENDER_ORDER.ground + 1;
		this.pts = new Float32Array( this.n * 3 );
		// 预热时就要有段数据（空的 LineGeometry 没有 instanceStart，实例数是 Infinity，画不出来）：先放一条极短的线，showGuide 时换成真的
		for ( let i = 0; i < this.n; i ++ ) this.pts[ i * 3 ] = i * 1e-3;
		this.guideLine.geometry.setPositions( this.pts );
		this.guideLine.computeLineDistances();
		// 光晕
		const nA = PICKUP.sparkles.count;
		this.AU = { phase: uniform( 0 ), level: uniform( 0 ), lit: uniform( 0 ), scale: uniform( 1 ) };
		const as = new Sprite( auraSparkMaterial( this.AU, nA ) );
		as.count = nA;
		this.auraSparkles = this.addMesh( as, 0.5 );
		this.auraSparkles.renderOrder = RENDER_ORDER.sparks;
		const pg = new PlaneGeometry( 1, 1 );
		pg.rotateX( - Math.PI / 2 );
		this.auraPool = this.addMesh( new Mesh( pg, auraPoolMaterial( this.AU ) ), 0.1 );
		this.auraPool.renderOrder = RENDER_ORDER.ground;

	}

	/** params：{ gem（宝石网格：光晕跟着它；它不可见 / 缩到 0 时光晕也收）, base（宝石的世界中心，浮动之前）, floorY = 0 } */
	start( p ) {

		this.gem = p.gem || null;
		this.base = ( p.base || ( p.gem ? p.gem.position : new Vector3() ) ).clone();
		this.floorY = p.floorY ?? 0;
		this.baseScale = ( p.gem && p.gem.scale.x ) || 1;
		this.t = 0;
		const lit = sceneLit( this.director.ambientLight( 0.5 ).lum );
		this.U.lit.value = this.GU.lit.value = this.AU.lit.value = lit;
		this.U.scale.value = this.AU.scale.value = this.scale;
		this.auraPool.position.set( this.base.x, this.floorY + 0.015 * this.scale, this.base.z );
		this.auraPool.scale.setScalar( 1.1 * this.scale );
		this.burstOn = false;
		this.picks = 0;
		this.flash = null;
		this.gt = null; // 引导线：本轮里的时刻（null = 没有）
		for ( const m of [ this.quad, this.sparkles, this.guideLine ] ) m.visible = false;
		this.update( ZERO_DT );

	}

	/**
	 * 引导线：{ from（起点，地面上）, to（终点：宝石脚下）, bend = 0.6（往侧面弯多少米，正 = 起点看过去的右手边）, cycleT = 0（本轮里此刻的时刻）}。
	 * 照本轮节拍淡入、拾取那一刻收掉（guideAlpha）。
	 */
	showGuide( p ) {

		const G = PICKUP.guide;
		const a = p.from, b = p.to, y = this.floorY + G.lift * this.scale;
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

		this.guideLine.geometry.setPositions( this.pts );
		this.guideLine.computeLineDistances();
		this.GU.len.value = total;
		this.gt = p.cycleT ?? 0;
		this._guide( 0 );

	}

	/**
	 * 拾取：在 position（宝石中心）放一次爆星，申请一份闪光（上级已申请时传 flash）。key：这次爆星的随机量取哪一份（缺省用拾取次数；
	 * 演示按本轮传 0 → 每轮同一个爆星）。返回放行系数。
	 */
	pick( position, { key = null, flash = null } = {} ) {

		const B = PICKUP.burst;
		this.flash = flash ?? this.director.requestFlash( 1 );
		this.U.flash.value = this.flash;
		const r = this.burstRng.reset( deriveSeed( this.director.seed, this.def.id + ':burst', key ?? this.picks ) );
		this.picks ++;
		this.U.seed.value = r.next() * 100;
		this.seeds.length = 0;
		for ( let i = 0; i < B.stars; i ++ ) this.seeds.push( burstStarSeed( i, r.next ) );
		this.bt = 0;
		this.bts = 0;
		this.burstOn = true;
		this.pos = position.clone();
		this.quad.position.copy( this.pos );
		this.quad.scale.setScalar( B.size * this.scale );
		this.sparkles.position.copy( this.pos );
		this._burst( ZERO_DT );
		return this.flash;

	}

	_burst( dt ) {

		const B = PICKUP.burst, U = this.U;
		this.bt += dt.core;
		this.bts += dt.sparks;
		U.ray.value = Math.min( 1, this.bt / B.rays.life );
		U.star.value = Math.min( 1, this.bt / B.star.life );
		const x = Math.min( 1, this.bts / B.life );
		U.x.value = x;
		const k = this.flash > 0 ? 1 : 0.7; // 被限流的一下：星片小一号
		for ( let i = 0; i < this.seeds.length; i ++ ) {

			const s = this.seeds[ i ], ps = burstStarPose( s, x );
			U.stars[ i ].value.set( Math.cos( s.ang ) * ps.r, Math.sin( s.ang ) * ps.r * 0.8 + s.lift * x - 0.55 * x * x, s.spin * this.bts, ps.s * k );

		}

		const alive = this.bts < B.life || this.bt < B.rays.life;
		this.burstOn = alive;
		this.quad.visible = alive;
		this.sparkles.visible = alive && this.director.tier !== 'low' && this.flash > 0;
		this.sparkles.count = this.director.tier === 'high' ? B.sparkles : Math.round( B.sparkles * 0.6 ); // med 档少几颗（overdraw 留余量）

	}

	_guide( dt ) {

		if ( this.gt === null ) {

			this.guideLine.visible = false;
			return;

		}

		this.gt += dt;
		const a = guideAlpha( this.gt );
		this.GU.alpha.value = a;
		this.GU.flow.value = this.gt * PICKUP.guide.speed * this.scale;
		if ( this.gt >= D8_BEATS.pickup + PICKUP.guide.fadeOut ) this.gt = null;
		this.guideLine.visible = this.gt !== null && a > 0;
		this.GU.under.value = this.director.tier !== 'low' ? 1 : 0; // low 档不画暗衬

	}

	update( dt ) {

		this.t += dt.ambient;
		// 光晕：跟着宝石
		const x = this.t / PICKUP.gem.bobPeriod;
		this.AU.phase.value = Math.round( ( x - Math.floor( x ) ) * 1048576 ) / 1048576 % 1; // 对齐到 2^-20 的格子（循环首尾帧逐像素相同）
		const g = this.gem;
		const lv = g && g.visible ? Math.min( 1, Math.max( 0, g.scale.x / this.baseScale ) ) : 0;
		this.AU.level.value = lv;
		this.auraSparkles.position.copy( g ? g.position : this.base );
		this.auraSparkles.visible = lv > 0 && this.director.tier !== 'low';
		this.auraPool.visible = lv > 0;
		this._guide( dt.ambient );
		if ( this.burstOn ) this._burst( dt );
		return true;

	}

	/** 检查用：拾取次数、最近一次的放行系数、爆星是否在画（星芒 / 星片进度）、引导线透明度、光晕开度。 */
	inspect() {

		return {
			picks: this.picks, flash: this.flash, burst: this.burstOn, ray: +this.U.ray.value.toFixed( 4 ), x: +this.U.x.value.toFixed( 4 ), sparkles: this.sparkles.visible,
			guide: this.gt === null ? null : +this.GU.alpha.value.toFixed( 4 ), guideAlpha: +this.GU.alpha.value.toFixed( 4 ), len: +this.GU.len.value.toFixed( 4 ),
			aura: +this.AU.level.value.toFixed( 4 ), auraSparkles: this.auraSparkles.visible
		};

	}

}

/**
 * 层清单（本轮开始 = 0；爆星在 D8_BEATS.pickup）。hdr：四角星 1、星芒 1（压在高亮判据附近，不是闪光）、星片 1、星点 1.5（单颗 0.05 / d 封顶）、
 * 引导线暗衬 0（暗层）/ 虚线 0.95、宝石星点 1.4、光斑 0.32。
 */
const PK = D8_BEATS.pickup, D8_CYCLE_END = D8_BEATS.cycle;
export const PICKUP_LAYER_LIST = Object.freeze( [
	{ id: 'gem-sparkles', role: 'sparks', start: 0, life: PICKUP.gem.bobPeriod, blend: 'additive', hdr: 1.4, parts: 'auraSparkles' },
	{ id: 'gem-pool', role: 'ground', start: 0, life: PICKUP.gem.bobPeriod, blend: 'premult', hdr: 0.32, parts: 'auraPool' },
	{ id: 'guide-under', role: 'smoke', start: D8_BEATS.guideIn, life: PK - D8_BEATS.guideIn, blend: 'normal', hdr: 0, parts: 'guideLine' },
	{ id: 'guide-dash', role: 'body', start: D8_BEATS.guideIn, life: PK - D8_BEATS.guideIn, blend: 'normal', hdr: 0.95, parts: 'guideLine' },
	{ id: 'star', role: 'flash', start: PK, life: PICKUP.burst.star.life, blend: 'premult', hdr: 1, parts: 'quad' },
	{ id: 'rays', role: 'core', start: PK, life: PICKUP.burst.rays.life, blend: 'premult', hdr: 1, parts: 'quad' },
	{ id: 'stars', role: 'body', start: PK + 0.01, life: PICKUP.burst.life, blend: 'premult', hdr: 1, parts: 'quad' },
	{ id: 'sparkles', role: 'sparks', start: PK + 0.02, life: PICKUP.burst.life, blend: 'additive', hdr: 1.5, parts: 'sparkles' }
] );

/** 拾取预设（N8）：常驻在宝石身上的一个实例（光晕 + 引导线 + 爆星）。priority status；每次 pick 申请一份闪光。 */
export function pickupDef( { id = 'pickup', maxPool = 1, preload = 1, points = 24 } = {} ) {

	return {
		id, priority: PRIORITY.status, maxPool, preload, points,
		layerList: PICKUP_LAYER_LIST,
		layerLint: { dark: false },
		budget: { maxParticles: 0 },
		timeline: { first: 0, last: PK + PICKUP.burst.rays.life, end: D8_CYCLE_END },
		flashes: [ PK ],
		hitstop: { core: 'realtime', sparks: 'freeze', ambient: 0.05 },
		factory: ( director, def ) => new PickupInstance( director, def )
	};

}

/** 宝石摆位（演示与游戏共用的纯 JS）：t 秒（相对出场 / 重新冒出）时的高度与缩放。返回 { y, s }（s = 冒出时的 outBack 缩放，拾取后 0）。 */
export function gemPose( t, popT, P = PICKUP ) {

	const s = popT === null ? 1 : outBack( popT / P.pop.life );
	return { y: gemHover( t ), s: Math.max( 0, s ) };

}

export { sparkleFalloff };
