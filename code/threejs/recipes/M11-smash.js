// M11 —— Smash 爆点（赛璐璐）：一张公告板里画白环 + 四角星 + N 片尖叶形花瓣，硬边、两档色，一层
//
// 出处：tslfx impact（MIT，verekia__tslfx/src/shaders/impact.ts:28-87，G4 §1.1 / R10）—— 圆环 + N 片随机转向的尖叶形（vesica）花瓣从中心飞出，
// 环半径 t^0.5，花瓣尺寸 2t(1 − t)、沿自身方向位移 0.9t；Smash 预设 6 片、0.5 s。这里按同一组公式自己写成 TSL，没有照搬代码。
// S3 赛璐璐（vfx-matrix §S3）：硬边、2–3 档色阶，白环只亮 2–4 帧。
// 时钟（设计书顿帧分层）：白环和四角星走 core 时钟（顿帧期间按真实时间播完），花瓣走 sparks 时钟（顿帧期间冻在 0、看不见，顿帧结束一起飞出）。
// 一张面片 = 一层 overdraw、一次 draw call；没有贴图。预乘混合：亮场景里花瓣是不透明的色块，不会被背景冲淡。
import { Sprite, SpriteNodeMaterial, CustomBlending, AddEquation, OneFactor, OneMinusSrcAlphaFactor, Vector4, Color } from 'three/webgpu';
import { uniform, uv, vec2, vec3, float, mix, smoothstep, abs, max, dot, sqrt } from 'three/tsl';
import { VFXInstance, PRIORITY } from '../director.js';
import { RENDER_ORDER } from '../shade-core.js';
import { PALETTE, mixHex } from '../palette.js';
import { SMASH, petalSize } from './slash-core.js';

export { SMASH, petalSize };

const clamp01 = ( x ) => Math.min( 1, Math.max( 0, x ) );
const ZERO_DT = Object.freeze( { h: 0, core: 0, sparks: 0, ambient: 0 } );

/** 花瓣外圈的颜色：光元素本色与暗金之间（本色 0xffe17a 乘上亮度倍数、过色调映射后几乎是白的，花瓣分不出两档色）。 */
export const SMASH_MAIN = mixHex( PALETTE.light.main, PALETTE.light.accent, 0.35 );

/** 四角星（硬边）：到中心的「距离」= (√|x| + √|y|)²，沿轴等于 |x|，斜向收得很快。返回 0..1 的覆盖。 */
export function starShape( p, size, aa ) {

	const d = sqrt( abs( p.x ) ).add( sqrt( abs( p.y ) ) );
	return float( 1 ).sub( smoothstep( size.sub( aa ), size, d.mul( d ) ) ); // smoothstep 的两个边界不能倒着写（两种后端都是未定义）

}

/**
 * Smash 材质。uniform（material.userData.u）：ring / star / petal 三条进度 0..1（配方每步写）、flash 闪光放行系数（减闪时环和星缩小变暗）、
 * core / main 两档颜色、petals[i] = (方向 x, 方向 y, 长度倍率, 宽度倍率)。
 */
export function smashMaterial( { petals = SMASH.petals, core = PALETTE.light.core, main = SMASH_MAIN } = {} ) {

	const K = SMASH;
	const U = {
		ring: uniform( 1 ), star: uniform( 1 ), petal: uniform( 1 ), flash: uniform( 1 ),
		core: uniform( new Color( core ) ), main: uniform( new Color( main ) ),
		petals: Array.from( { length: petals }, () => uniform( new Vector4( 1, 0, 1, 1 ) ) )
	};
	const m = new SpriteNodeMaterial();
	m.transparent = true;
	m.depthWrite = false;
	m.blending = CustomBlending;
	m.blendEquation = AddEquation;
	m.blendSrc = OneFactor;
	m.blendDst = OneMinusSrcAlphaFactor;
	const p = uv().sub( 0.5 ).mul( 2 ); // −1..1
	const AA = 0.012; // 硬边的过渡宽度（面片半边长的 1.2%）
	// 花瓣：寿命比例开 0.6 次方后按 4g(1 − g) 长大再缩没；中心一路往外走
	const g = U.petal.pow( 0.6 );
	const s = g.mul( float( 1 ).sub( g ) ).mul( 4 );
	const c = U.petal.pow( 0.7 ).mul( K.petal.travel ).add( K.petal.from );
	let body = float( 0 ), hot = float( 0 );
	for ( const P of U.petals ) {

		const x = dot( p, P.xy ).sub( c.mul( P.z ) ), y = abs( dot( p, vec2( P.y.negate(), P.x ) ) );
		const L = s.mul( K.petal.len ).mul( P.z ).add( 1e-4 ), W = s.mul( K.petal.width ).mul( P.w );
		const q = x.div( L ), q2 = x.div( L.mul( 0.78 ) );
		body = max( body, smoothstep( 0, AA, W.mul( float( 1 ).sub( q.mul( q ) ) ).sub( y ) ) );
		hot = max( hot, smoothstep( 0, AA, W.mul( 0.42 ).mul( float( 1 ).sub( q2.mul( q2 ) ) ).sub( y ) ) );

	}

	// 白环：半径 t^0.5，由粗变细，最后 15% 收掉
	const r = p.length();
	const rr = U.ring.pow( 0.5 ).mul( K.ring.radius );
	const rw = float( 1 ).sub( U.ring ).mul( K.ring.width ).add( 0.006 );
	const ring = float( 1 ).sub( smoothstep( rw.sub( AA ), rw, abs( r.sub( rr ) ) ) ).mul( float( 1 ).sub( smoothstep( 0.85, 1, U.ring ) ) ).mul( U.flash.mul( 0.6 ).add( 0.4 ) );
	const ringHot = float( 1 ).sub( smoothstep( K.ring.white - 0.02, K.ring.white + 0.02, U.ring ) );
	// 四角星：斜十字，一边缩一边灭
	const ct = Math.cos( K.star.tilt ), st = Math.sin( K.star.tilt );
	const ps = vec2( p.x.mul( ct ).add( p.y.mul( st ) ), p.y.mul( ct ).sub( p.x.mul( st ) ) );
	const size = float( 1 ).sub( U.star ).pow( 1.5 ).mul( K.star.size ).mul( U.flash );
	const star = starShape( ps, size, float( AA * 2 ) ).mul( smoothstep( 0.01, 0.03, size ) );
	const a = max( max( body, ring ), star );
	const white = max( max( hot, star ), ring.mul( ringHot ) );
	m.colorNode = mix( vec3( U.main ), vec3( U.core ), white.min( 1 ) ).mul( K.gain ).mul( a );
	m.opacityNode = a.mul( K.occlusion );
	m.userData.u = U;
	m.name = 'vfx:smash';
	return m;

}

export class SmashInstance extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		this.quad = this.addMesh( new Sprite( smashMaterial() ), 0.6 );
		this.quad.renderOrder = RENDER_ORDER.flash;

	}

	/**
	 * params：{ position, power = 1, flash?（上级已经向 Director 申请过闪光时把放行系数传进来，不再申请第二次）, scale? }
	 * 花瓣方向：一圈均分成 N 格，每格里随机偏转，长短宽窄各不相同（实例自己的随机流，同 seed 同画面）。
	 */
	start( p ) {

		const K = SMASH, U = this.quad.material.userData.u, n = U.petals.length;
		this.power = p.power ?? 1;
		this.tc = 0; // core 时钟：白环、四角星
		this.ts = 0; // sparks 时钟：花瓣
		U.flash.value = p.flash ?? this.director.requestFlash( 1 );
		const phase = this.rng.range( 0, Math.PI * 2 );
		for ( let i = 0; i < n; i ++ ) {

			const a = phase + ( i + this.rng.range( - K.petal.jitter, K.petal.jitter ) ) / n * Math.PI * 2;
			U.petals[ i ].value.set( Math.cos( a ), Math.sin( a ), this.rng.range( 0.6, 1.3 ), this.rng.range( 0.75, 1.25 ) );

		}

		this.quad.position.copy( p.position );
		this.quad.scale.setScalar( K.size * Math.sqrt( this.power ) * this.scale );
		this.quad.visible = true;
		this.update( ZERO_DT );

	}

	update( dt ) {

		const K = SMASH, U = this.quad.material.userData.u;
		this.tc += dt.core;
		this.ts += dt.sparks;
		U.ring.value = clamp01( this.tc / K.ring.life );
		U.star.value = clamp01( this.tc / K.star.life );
		U.petal.value = clamp01( this.ts / K.life );
		const alive = this.ts < K.life || this.tc < K.ring.life;
		this.quad.visible = alive;
		return alive;

	}

}

/** 层清单（冲击帧 = 0）。hdr：近白 1 × gain 1.3。 */
export const SMASH_LAYER_LIST = Object.freeze( [
	{ id: 'ring', role: 'flash', start: 0, life: SMASH.ring.life, blend: 'premult', hdr: 1.3, parts: 'quad' },
	{ id: 'star', role: 'flash', start: 0, life: SMASH.star.life, blend: 'premult', hdr: 1.3 },
	{ id: 'petals', role: 'body', start: 0, life: SMASH.life, blend: 'premult', hdr: 1.3 }
] );

/** Smash：priority 3（命中，满额也不被拒）。通常作为终结击的子特效出现（T1 刀光的 children.smash），也可以单独 spawn。 */
export function smashDef( { id = 'smash', maxPool = 3, preload = 1 } = {} ) {

	return {
		id, priority: PRIORITY.hit, maxPool, preload,
		budget: { maxParticles: 0 },
		timeline: { first: 0, last: SMASH.ring.life, end: SMASH.life },
		layerList: SMASH_LAYER_LIST,
		layerLint: { fragment: true }, // 命中反馈的一部分，不是完整特效
		flashes: [ 0 ],
		hitstop: { core: 'realtime', sparks: 'freeze', ambient: 0.05 },
		factory: ( director, def ) => new SmashInstance( director, def )
	};

}
