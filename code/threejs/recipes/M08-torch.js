// M08 / M14 / C11 —— 卡通火把（N6 · S2 卡通 · fire）：公告板火苗（只绕 y 轴朝向、锚点在底边）+ 星点光晕 + 固定 4 盏光池
//
// 思路出自 three.js webgpu_tsl_vfx_flames（MIT，G4 R8 / R14）—— 噪声往上滚、按高度收窄、step 硬边分档；星点光晕 0.05 / d − 0.1（drei Sparkles，MIT）；
// 光池出自 rollshade loopLights（MIT，G2 R9）—— 场景里所有循环共用固定 4 盏点光（LoopLightPool），光源数永远不变（变了所有材质要重编译）。
// 自己写成 TSL，没有照搬代码。参数与纯函数在 world-core.js（TORCH、torchFlicker、loopPhase、LoopLightSlots）。
// 一支火把（torchDef 的一个实例）：
//   flame    一张公告板：绕 y 轴转向相机、锚点在底边（火把头），一个着色器里画 3 条火苗（主苗 + 两侧小苗；low 档 × 0.3 → 只画主苗）
//            + 火苗上方的暗烟舌。卡通火：噪声先分 4 级（块面感），再按 4 档硬边上色（暗红勾边 / 橙 / 黄 / 近白芯），苗尖被噪声一块块切开；
//            暗红勾边在正午也把火从亮背景上分出来。maskNode 丢掉看不见的片元（overdraw 只数画出来的像素）。
//   sparks   星点光晕：几颗小火星从火苗里往上飘、左右摆、越高越小越淡（实例化 Sprite，一次绘制；位置全在着色器里按相位算）；low 档关
//   light    光池：从 LoopLightPool 借一盏点光（借不到就不点），按两条正弦闪动（±7%、±4%），正午收到 35%
// 循环无接缝：所有动画只用 loopPhase(t)（t ÷ TORCH.period 的小数部分）和它的整数倍频率，t 与 t + period 的画面逐像素相同（lab_check 首尾帧比对）。
// 光敏：火把是常驻的环境光源，不申请闪光；闪动幅度小、频率低（最快 7 圈 / 2.5 s = 2.8 Hz、±4%），不构成闪光。
// GPU 资源：每个实例自己的面片几何、材质、uniform（dispose 释放）；光池的灯归 LoopLightPool（场景持有）。
import { Mesh, PlaneGeometry, MeshBasicNodeMaterial, SpriteNodeMaterial, Sprite, PointLight, DoubleSide, CustomBlending, AddEquation, OneFactor, OneMinusSrcAlphaFactor,
	AdditiveBlending, Vector3, Color } from 'three/webgpu';
import { uniform, uv, vec2, vec3, vec4, float, texture, smoothstep, step, mix, max, min, abs, pow, sin, cos, floor, fract, hash, color, instanceIndex, length, clamp } from 'three/tsl';
import { VFXInstance, PRIORITY } from '../director.js';
import { RENDER_ORDER } from '../shade-core.js';
import { atlasTexture } from '../atlas.js';
import { PALETTE } from '../palette.js';
import { sceneLit } from './shield-core.js';
import { TORCH, torchTongues, torchFlicker, loopPhase, LoopLightSlots, sparkleFalloff } from './world-core.js';

export { TORCH, torchTongues, torchFlicker, loopPhase, LoopLightSlots, sparkleFalloff };

const FIRE = PALETTE.fire;
const TAU = Math.PI * 2;
const ZERO_DT = Object.freeze( { h: 0, core: 0, sparks: 0, ambient: 0 } );

const premult = ( m ) => {

	m.blending = CustomBlending;
	m.blendEquation = AddEquation;
	m.blendSrc = OneFactor;
	m.blendDst = OneMinusSrcAlphaFactor;
	return m;

};

// 预乘「叠在上面」
const over = ( acc, c, k ) => ( { rgb: c.mul( k ).add( acc.rgb.mul( float( 1 ).sub( k ) ) ), a: k.add( acc.a.mul( float( 1 ).sub( k ) ) ) } );

/**
 * 画法参数（看图定，暂定）：
 *   colors  四档：line 暗红勾边、outer 外焰、main 中焰、core 芯（sRGB）；hdr 各档亮度倍率（芯 1.6 进一点 bloom，外焰 < 1）
 *   steps   四档的阈值（火苗场 f 的值：> 0 外焰、> s1 中焰、> s2 黄、> s3 芯）；lineW 勾边宽（场的单位）
 *   quant   噪声分几级（块面感）；tongues 三条火苗的 [x 偏移, 宽, 高, 相位]（火苗面片的比例）
 *   smoke   暗烟舌：从 y0 起往上，透明度、颜色
 */
export const TORCH_LOOK = Object.freeze( {
	colors: { line: 0x4a1206, outer: 0xd23a12, main: 0xff8a1f, yellow: 0xffd24a, core: 0xfff3c4 },
	hdr: { outer: 0.8, main: 0.88, yellow: 1.15, core: 1.6 },
	steps: [ 0.05, 0.17, 0.34 ], lineW: 0.05, quant: 5,
	tongues: [ [ 0, 1, 1, 0 ], [ - 0.2, 0.62, 0.62, 0.37 ], [ 0.21, 0.58, 0.55, 0.71 ] ],
	smoke: { y0: 0.5, alpha: 0.42, color: 0x2a201c },
	quad: { w: 0.5, h: 1.05 } // 面片（米）：底边 = 火把头；上面 0.4 留给暗烟舌
} );

const TL = TORCH_LOOK;

/**
 * 火苗面片材质（预乘）。U：phase（0..1 周期相位）、tongues（画几条：1 或 3）、lit（场景亮度 0..1）、seed（每支火把的噪声偏移）。
 * 面片 uv：x 0..1（左 → 右）、y 0..1（底 → 顶）；火苗占下面 flame.height / quad.h，上面是暗烟舌。
 */
function flameMaterial( U, noise ) {

	const m = premult( new MeshBasicNodeMaterial( { transparent: true, depthWrite: false, side: DoubleSide } ) );
	const q = uv();
	const H = TORCH.flame.height / TL.quad.h, W = TORCH.flame.width / TL.quad.w;
	const ph = U.phase;
	const [ sc0, sc1 ] = TORCH.scroll;
	// 一条火苗的场 f（> 0 = 火里，越往里越大）：底宽顶尖的水滴形，摆动、噪声切边
	const tongue = ( [ ox, sw, sh, p0 ] ) => {

		const yy = q.y.div( H * sh ); // 0 底 → 1 苗尖
		const sway = sin( ph.add( p0 ).mul( TAU * TORCH.sway ) ).mul( 0.1 ).add( sin( ph.mul( TAU * 2 ).add( p0 * 4.1 ) ).mul( 0.05 ) ).mul( pow( yy.max( 0 ), 1.4 ) );
		const xx = q.x.sub( 0.5 + ox * W ).div( W * 0.5 * sw ).sub( sway.mul( 2 ) ); // −1..1
		const prof = pow( yy.max( 0 ).min( 1 ), 0.45 ).mul( pow( float( 1 ).sub( yy ).max( 0 ), 0.85 ) ).mul( 1.45 );
		// 噪声按米取（面片 0.5 × 1.05 m，两个方向同一个尺度：不拉成竖条），往上滚的圈数是整数（循环无接缝）
		const mx = q.x.mul( TL.quad.w ), my = q.y.mul( TL.quad.h );
		const n1 = texture( noise, vec2( mx.mul( 1.6 ).add( U.seed ).add( p0 ), my.mul( 0.9 ).sub( ph.mul( sc0 ) ) ) ).level( 0 ).r;
		const n2 = texture( noise, vec2( mx.mul( 3.1 ).sub( U.seed ).add( p0 * 2 ), my.mul( 1.7 ).sub( ph.mul( sc1 ) ).add( 0.5 ) ) ).level( 0 ).r;
		const n = floor( n1.mul( 0.65 ).add( n2.mul( 0.35 ) ).mul( TL.quant ) ).div( TL.quant ); // 分级：块面
		// 噪声只啃边（乘在 prof 上，苗尖以上 prof = 0 → 不会冒出悬空的碎条）
		const body = prof.sub( abs( xx ).mul( prof.max( 0.05 ).mul( 0.9 ).add( 0.1 ) ) );
		return body.add( n.sub( 0.5 ).mul( prof.mul( 0.9 ).add( 0.02 ) ).mul( yy.mul( 0.8 ).add( 0.3 ) ) ).sub( yy.mul( 0.05 ) )
			.mul( step( 0, yy ) ).sub( step( 1, yy ) );

	};

	let f = tongue( TL.tongues[ 0 ] );
	const f2 = max( tongue( TL.tongues[ 1 ] ), tongue( TL.tongues[ 2 ] ) );
	f = max( f, f2.mul( step( 1.5, U.tongues ) ).sub( float( 1 ).sub( step( 1.5, U.tongues ) ) ) );
	const S = TL.steps, C = TL.colors, HD = TL.hdr;
	const inF = step( 0, f );
	// 暗烟舌：苗尖往上一段，噪声往上滚、越高越淡
	const sy = q.y.sub( H * TL.smoke.y0 ).div( 1 - H * TL.smoke.y0 );
	const sn = texture( noise, vec2( q.x.mul( 1.3 ).add( U.seed.mul( 1.7 ) ), q.y.mul( 0.8 ).sub( ph.mul( sc0 ) ) ) ).level( 0 ).g;
	const sw = float( 0.2 ).add( sy.mul( 0.18 ) );
	const smokeK = step( abs( q.x.sub( 0.5 ).sub( sin( ph.mul( TAU ).add( sy.mul( 3 ) ) ).mul( 0.06 ).mul( sy ) ) ), sw.mul( sn.mul( 0.7 ).add( 0.45 ) ) )
		.mul( smoothstep( 0, 0.15, sy ) ).mul( float( 1 ).sub( smoothstep( 0.45, 1, sy ) ) ).mul( step( sn, 0.75 ) );
	let acc = { rgb: vec3( 0, 0, 0 ), a: float( 0 ) };
	acc = over( acc, color( TL.smoke.color ), smokeK.mul( TL.smoke.alpha ).mul( mix( float( 0.75 ), float( 1 ), U.lit ) ) );
	// 勾边（暗红）→ 外焰 → 中焰 → 黄 → 芯
	const line = step( - TL.lineW, f ).mul( float( 1 ).sub( inF ) ).mul( step( 0.02, q.y ) );
	acc = over( acc, color( C.line ), line.mul( mix( float( 0.6 ), float( 0.9 ), U.lit ) ) );
	const band = mix( mix( mix( color( C.outer ).mul( HD.outer ), color( C.main ).mul( HD.main ), step( S[ 0 ], f ) ), color( C.yellow ).mul( HD.yellow ), step( S[ 1 ], f ) ),
		color( C.core ).mul( HD.core ), step( S[ 2 ], f ) );
	acc = over( acc, band, inF.mul( 0.94 ) );
	m.colorNode = acc.rgb;
	m.opacityNode = acc.a.min( 1 );
	m.maskNode = acc.a.greaterThan( 0.004 );
	m.name = 'vfx:torch:flame';
	return m;

}

/**
 * 星点光晕（实例化 Sprite）：第 i 颗按 hash(i + seed) 定方位、摆幅、上升圈数（每周期 1 或 2 圈，整数 → 循环无接缝）。
 * 亮度 0.05 / d − 0.1（d = 面片 uv 到中心），越高越小、两头淡入淡出（不突然出现 / 消失）。
 */
function sparkMaterial( U, count ) {

	const m = new SpriteNodeMaterial( { transparent: true, depthWrite: false, blending: AdditiveBlending } );
	const i = float( instanceIndex );
	const h1 = hash( i.add( U.seed.mul( 31.7 ) ) ), h2 = hash( i.mul( 1.7 ).add( 13.1 ).add( U.seed ) ), h3 = hash( i.mul( 2.3 ).add( 41.3 ) );
	const laps = floor( h3.mul( 2 ) ).add( 1 );
	const k = fract( U.phase.mul( laps ).add( h1 ) ); // 0..1 上升进度
	const ang = h2.mul( TAU ).add( U.phase.mul( TAU ) );
	const rad = float( 0.05 ).add( k.mul( 0.09 ) ).mul( h1.mul( 0.6 ).add( 0.5 ) );
	m.positionNode = vec3( cos( ang ).mul( rad ).add( sin( k.mul( 9 ).add( h2.mul( 6 ) ) ).mul( 0.03 ) ), k.mul( TORCH.sparks.rise ).add( TORCH.flame.height * 0.35 ), sin( ang ).mul( rad ) ).mul( U.scale );
	const size = float( TORCH.sparks.size ).mul( float( 1 ).sub( k.mul( 0.6 ) ) ).mul( h3.mul( 0.5 ).add( 0.75 ) ).mul( U.scale );
	m.scaleNode = vec2( size, size );
	const d = length( uv().sub( 0.5 ) );
	const glow = max( float( 0.05 ).div( max( d, 1e-3 ) ).sub( 0.1 ), 0 ).min( 1.6 );
	const fade = smoothstep( 0, 0.12, k ).mul( float( 1 ).sub( smoothstep( 0.6, 1, k ) ) ).mul( U.on );
	m.colorNode = mix( color( FIRE.main ), color( 0xffe7a0 ), glow.min( 1 ) ).mul( glow ).mul( fade ).mul( mix( float( 1 ), float( 0.7 ), U.lit ) );
	m.opacityNode = glow.min( 1 ).mul( fade );
	m.name = 'vfx:torch:sparks';
	m.userData.count = count;
	return m;

}

/**
 * C11 固定光池：size 盏点光（缺省 TORCH.pool = 4）一次建好放进场景、永远不增减（只改强度与位置）。循环特效 acquire(who) 借一盏（返回 PointLight 或 null）、release(who) 还（灯灭）。
 * dispose() 把灯从场景拿走。光源数不变 → 打开 / 关掉火把不触发任何材质重编译。
 */
export class LoopLightPool {

	constructor( scene, size = TORCH.pool ) {

		this.slots = new LoopLightSlots( size );
		this.lights = Array.from( { length: size }, ( _, i ) => {

			const l = new PointLight( TORCH.light.color, 0, TORCH.light.distance, 2 );
			l.name = `loop-light-${i}`;
			l.position.set( 0, - 100, 0 );
			scene.add( l );
			return l;

		} );

	}

	acquire( who ) {

		const i = this.slots.acquire( who );
		return i < 0 ? null : this.lights[ i ];

	}

	release( who ) {

		const i = this.slots.owner.indexOf( who );
		if ( i < 0 ) return;
		this.lights[ i ].intensity = 0;
		this.slots.release( who );

	}

	get used() {

		return this.slots.used;

	}

	dispose() {

		for ( const l of this.lights ) l.removeFromParent();

	}

}

const _v = new Vector3();

export class TorchInstance extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		this.pool = def.pool || null;
		const noise = atlasTexture( 'dissolve_noise' );
		this.U = { phase: uniform( 0 ), tongues: uniform( 3 ), lit: uniform( 0 ), seed: uniform( 0 ), on: uniform( 1 ), scale: uniform( 1 ) };
		const g = new PlaneGeometry( TL.quad.w, TL.quad.h );
		g.translate( 0, TL.quad.h / 2, 0 ); // 锚点在底边
		this.flame = this.addMesh( new Mesh( g, flameMaterial( this.U, noise ) ), 0.55 );
		this.flame.renderOrder = RENDER_ORDER.body;
		const n = TORCH.sparks.count;
		const sp = new Sprite( sparkMaterial( this.U, n ) );
		sp.count = n;
		this.sparks = this.addMesh( sp, 0.7 );
		this.sparks.renderOrder = RENDER_ORDER.sparks;
		this.light = null;

	}

	/** params：{ position（火把头，火苗底边的世界坐标）, phase = 0（0..1，各支火把错开）, seed = 0（噪声偏移）} */
	start( p ) {

		this.base = p.position.clone();
		this.t = 0;
		this.phase0 = p.phase ?? 0;
		this.U.seed.value = p.seed ?? 0;
		this.U.scale.value = this.scale;
		this.flame.position.copy( this.base );
		this.flame.scale.setScalar( this.scale );
		this.flame.visible = true;
		this.sparks.position.copy( this.base );
		const amb = this.director.ambientLight( 0.5 );
		this.lit = sceneLit( amb.lum );
		this.U.lit.value = this.lit;
		this.light = this.pool ? this.pool.acquire( this ) : null;
		if ( this.light ) this.light.position.copy( this.base ).add( _v.set( 0, 0.3 * this.scale, 0 ) );
		this.onTier( this.director.tier );
		this.update( ZERO_DT );

	}

	onTier( tier ) {

		this.tier = tier;
		this.U.tongues.value = torchTongues( tier );
		this.U.on.value = tier === 'low' ? 0 : 1;
		this.sparks.visible = tier !== 'low' && !! this.base;

	}

	update( dt ) {

		this.t += dt.ambient;
		// 相位按周期折回（不累积成大数）：t 与 t + period 完全相同
		const ph = loopPhase( this.t + this.phase0 * TORCH.period );
		this.U.phase.value = ph;
		// 只绕 y 轴转向相机
		const cam = this.director.camera.position;
		this.flame.rotation.set( 0, Math.atan2( cam.x - this.base.x, cam.z - this.base.z ), 0 );
		this.sparks.visible = this.tier !== 'low';
		if ( this.light ) {

			const L = TORCH.light;
			const k = torchFlicker( ph * TORCH.period, this.phase0 );
			this.light.intensity = L.intensity * k * ( 1 - this.lit * ( 1 - L.noon ) ) * this.scale * this.scale;
			this.light.distance = L.distance * this.scale;

		}

		return true;

	}

	onHide() {

		if ( this.pool ) this.pool.release( this );
		this.light = null;

	}

	/** 检查用：相位、火苗数、光池那盏灯的强度。 */
	inspect() {

		return { phase: +this.U.phase.value.toFixed( 5 ), tongues: this.U.tongues.value, sparks: this.sparks.visible, light: this.light ? +this.light.intensity.toFixed( 4 ) : null, emitters: this.systems.length };

	}

}

/** 层清单（循环特效，出场 = 0）。hdr：芯 1.6、黄 1.25、星点 1.6（0.05 / d − 0.1 封顶）、勾边与烟 0。 */
export const TORCH_LAYER_LIST = Object.freeze( [
	{ id: 'core', role: 'core', start: 0, life: TORCH.period, blend: 'premult', hdr: TL.hdr.core, parts: 'flame' },
	{ id: 'flame', role: 'body', start: 0, life: TORCH.period, blend: 'premult', hdr: TL.hdr.yellow, parts: 'flame' },
	{ id: 'smoke', role: 'smoke', start: 0.05, life: TORCH.period, blend: 'premult', hdr: 0, parts: 'flame' },
	{ id: 'sparks', role: 'sparks', start: 0.1, life: TORCH.period, blend: 'additive', hdr: 1.6, parts: 'sparks' },
	{ id: 'light', role: 'light', start: 0, life: TORCH.period, blend: 'none', hdr: 0 }
] );

/** 火把预设（N6 循环）：pool = LoopLightPool（固定 4 盏光池）。priority ambient；不申请闪光。 */
export function torchDef( { id = 'torch', pool = null, maxPool = 4, preload = 4 } = {} ) {

	return {
		id, priority: PRIORITY.ambient, maxPool, preload, pool,
		layerList: TORCH_LAYER_LIST,
		layerLint: { dark: true },
		budget: { maxParticles: 0 },
		timeline: { first: 0, last: TORCH.period, end: TORCH.period },
		flashes: [],
		hitstop: { core: 'realtime', sparks: 'realtime', ambient: 0.05 },
		factory: ( director, def ) => new TorchInstance( director, def )
	};

}
