// M11 —— Smash 爆点（赛璐璐）：一张公告板里画白环 + 四角星 + N 片锐角碎片，硬边、两档色，一层
//
// 出处：tslfx impact（MIT，verekia__tslfx/src/shaders/impact.ts:28-87，G4 §1.1 / R10）—— 圆环 + N 片从中心飞出的小片，环半径 t^0.5；
// Smash 预设 6 片、0.5 s。这里按同一个结构自己写成 TSL，没有照搬代码。
// 碎片不是 tslfx 的尖叶形（vesica）：6 片一样大的尖叶均分一圈，读起来是一朵花（ART-D2 审查 P1）。这里每片是一块不等边的四边形
// （头长尾短、一侧宽一侧窄、直边），顺着刀的走向甩成一把扇面：前两片最快最远，两片往两侧崩，两片往回弹；大小、速度、偏角各不相同，
// 一边飞一边慢慢转。颜色用冰元素的近白和本色，和刀光是一套。
// S3 赛璐璐（vfx-matrix §S3）：硬边、2–3 档色阶，白环只亮 2–4 帧。
// 时钟（设计书顿帧分层）：白环和四角星走 core 时钟（顿帧期间按真实时间播完），碎片走 sparks 时钟（顿帧期间冻在 0、看不见，顿帧结束一起飞出）。
// 一张面片 = 一层 overdraw、一次 draw call；没有贴图。预乘混合：亮场景里碎片是不透明的色块，不会被背景冲淡。
// 碎片每一步的位置、朝向、大小在 JS 里算好写进 uniform（slash-core.js shardPose，纯函数），着色器只画形状。
import { Sprite, SpriteNodeMaterial, CustomBlending, AddEquation, OneFactor, OneMinusSrcAlphaFactor, Vector4, Color } from 'three/webgpu';
import { uniform, uv, vec2, vec3, float, mix, smoothstep, abs, max, min, dot, sqrt } from 'three/tsl';
import { VFXInstance, PRIORITY } from '../director.js';
import { RENDER_ORDER } from '../shade-core.js';
import { PALETTE } from '../palette.js';
import { SMASH, shardSize, shardTravel, shardSeed, shardPose } from './slash-core.js';

export { SMASH, shardSize, shardTravel, shardSeed, shardPose };

const clamp01 = ( x ) => Math.min( 1, Math.max( 0, x ) );
const ZERO_DT = Object.freeze( { h: 0, core: 0, sparks: 0, ambient: 0 } );

/** 碎片和白环转色后的颜色：冰元素本色（和刀身一套；第 10 版是暗金，6 片奶黄色的小片读成花瓣）。 */
export const SMASH_MAIN = PALETTE.ice.main;
/** 碎片的勾线：和刀身贴图的描边同一个深蓝（source-notes/art-tex/slash.py ICE.line）。亮场景里靠它把浅色碎片从背景上分出来。 */
export const SMASH_LINE = 0x16309a;

/** 四角星（硬边）：到中心的「距离」= (√|x| + √|y|)²，沿轴等于 |x|，斜向收得很快。返回 0..1 的覆盖。 */
export function starShape( p, size, aa ) {

	const d = sqrt( abs( p.x ) ).add( sqrt( abs( p.y ) ) );
	return float( 1 ).sub( smoothstep( size.sub( aa ), size, d.mul( d ) ) ); // smoothstep 的两个边界不能倒着写（两种后端都是未定义）

}

/**
 * Smash 材质。uniform（material.userData.u）：ring / star 两条进度 0..1（配方每步写）、flash 闪光放行系数（减闪时环和星缩小变暗）、
 * core / main / line 三档颜色（近白芯 / 本色 / 勾线）、shards[i] = { a: (中心 x, y, 长轴方向 x, y), b: (头部长度, 上侧半宽, 下侧半宽, 最宽处的位置) }（slash-core.js shardPose 写）。
 */
export function smashMaterial( { count = SMASH.count, core = PALETTE.ice.core, main = SMASH_MAIN, line = SMASH_LINE } = {} ) {

	const K = SMASH;
	const U = {
		ring: uniform( 1 ), star: uniform( 1 ), flash: uniform( 1 ),
		core: uniform( new Color( core ) ), main: uniform( new Color( main ) ), line: uniform( new Color( line ) ),
		shards: Array.from( { length: count }, () => ( { a: uniform( new Vector4( 0, 0, 1, 0 ) ), b: uniform( new Vector4( 0, 0, 0, 0 ) ) } ) )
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
	// 碎片：不等边四边形。沿长轴 x 从尾（−尾长）到头（+头长），上、下两侧各是一个「帐篷」（最宽处在各自的位置、两头收到 0）的直边，
	// 两侧半宽不同、最宽处也错开 —— 四个顶点都不对称。e > 0 的地方在碎片里面；三档色：最外一圈勾线、中间本色、里面近白的芯（按窄的那一侧半宽 m 分：0.22 m / 0.5 m）
	let body = float( 0 ), fill = float( 0 ), hot = float( 0 );
	for ( const { a: A, b: B } of U.shards ) {

		const d = p.sub( A.xy ), x = dot( d, A.zw ), y = dot( d, vec2( A.w.negate(), A.z ) );
		const L = B.x.add( 1e-4 ), Lt = L.mul( K.shard.tail ), xa = B.w.negate().mul( L ), xb = float( 0.32 ).sub( B.w ).mul( L );
		const up = min( x.add( Lt ).div( xa.add( Lt ) ), L.sub( x ).div( L.sub( xa ) ) ), dn = min( x.add( Lt ).div( xb.add( Lt ) ), L.sub( x ).div( L.sub( xb ) ) );
		const e = min( B.y.mul( up ).sub( y ), B.z.mul( dn ).add( y ) );
		const m = min( B.y, B.z ), on = smoothstep( 0, 1e-3, B.x );
		body = max( body, smoothstep( 0, AA, e ) );
		fill = max( fill, smoothstep( 0, AA, e.sub( m.mul( 0.22 ) ) ).mul( on ) );
		hot = max( hot, smoothstep( 0, AA, e.sub( m.mul( 0.5 ) ) ).mul( on ) );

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
	const rim = body.sub( fill ).max( 0 ).mul( float( 1 ).sub( max( ring, star ) ) ); // 勾线只在碎片自己的外圈；压在环和星下面的地方不描
	m.colorNode = mix( mix( vec3( U.main ), vec3( U.line ), rim ), vec3( U.core ), white.min( 1 ) ).mul( K.gain ).mul( a );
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
		this.seeds = [];

	}

	/**
	 * params：{ position, power = 1, dir?, flash?, scale? }
	 *   dir     刀在命中处的走向（世界坐标的方向 {x, y, z}）：碎片顺着它在屏幕上的投影甩成扇面。不给、或者正对着相机（投影太短）时取一个随机方向
	 *   flash   上级已经向 Director 申请过闪光时把放行系数传进来，不再申请第二次
	 * 每片的方向、速度、大小、形状、偏角来自实例自己的随机流（同 seed 同画面）。
	 */
	start( p ) {

		const K = SMASH, U = this.quad.material.userData.u, n = U.shards.length;
		this.power = p.power ?? 1;
		this.tc = 0; // core 时钟：白环、四角星
		this.ts = 0; // sparks 时钟：碎片
		U.flash.value = p.flash ?? this.director.requestFlash( 1 );
		// 面片的 x / y 轴就是相机的右 / 上：把走向投到这两根轴上得到屏幕上的角度。随机方向总是先取（随机数的个数不随分支变）
		let base = this.rng.range( 0, Math.PI * 2 );
		if ( p.dir ) {

			const e = this.director.camera.matrixWorld.elements;
			const rx = p.dir.x * e[ 0 ] + p.dir.y * e[ 1 ] + p.dir.z * e[ 2 ], uy = p.dir.x * e[ 4 ] + p.dir.y * e[ 5 ] + p.dir.z * e[ 6 ];
			if ( Math.hypot( rx, uy ) > 0.2 ) base = Math.atan2( uy, rx );

		}

		this.seeds.length = 0;
		for ( let i = 0; i < n; i ++ ) this.seeds.push( shardSeed( i, this.rng, base ) );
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
		const x = clamp01( this.ts / K.life );
		for ( let i = 0; i < this.seeds.length; i ++ ) shardPose( this.seeds[ i ], x, U.shards[ i ].a.value, U.shards[ i ].b.value );
		const alive = this.ts < K.life || this.tc < K.ring.life;
		this.quad.visible = alive;
		return alive;

	}

}

/** 层清单（冲击帧 = 0）。hdr：近白 1 × gain 1.3。 */
export const SMASH_LAYER_LIST = Object.freeze( [
	{ id: 'ring', role: 'flash', start: 0, life: SMASH.ring.life, blend: 'premult', hdr: 1.3, parts: 'quad' },
	{ id: 'star', role: 'flash', start: 0, life: SMASH.star.life, blend: 'premult', hdr: 1.3 },
	{ id: 'shards', role: 'body', start: 0, life: SMASH.life, blend: 'premult', hdr: 1.3 }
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
