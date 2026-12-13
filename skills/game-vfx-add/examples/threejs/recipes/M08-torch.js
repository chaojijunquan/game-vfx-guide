// M08 / M14 / C11 —— 卡通火把（N6 · S2 卡通 · fire）：公告板火苗（只绕 y 轴朝向、锚点在底边）+ 星点光晕 + 固定 4 盏光池
//
// 思路出自 three.js webgpu_tsl_vfx_flames（MIT，G4 R8 / R14）—— 噪声往上滚、按高度收窄、分档上色；星点光晕 0.05 / d − 0.1（drei Sparkles，MIT）；
// 光池出自 rollshade loopLights（MIT，G2 R9）—— 场景里所有循环共用固定 4 盏点光（LoopLightPool），光源数永远不变（变了所有材质要重编译）。
// 自己写成 TSL，没有照搬代码。参数与纯函数在 world-core.js（TORCH、torchFlicker、loopPhase、LoopLightSlots）。
// 一个实例 = 一排火把（torchDef 的 spawn 参数 positions：几支火把的火把头；同屏只算 1 个特效，光池照样每支借一盏）。每支火把：
//   flame    一张公告板：绕 y 轴转向相机、锚点在底边（火把头），一个着色器里画 3 条火苗（主苗 + 两侧小苗；low 档 × 0.3 → 只画主苗）；
//            每条火苗底部鼓、往上一路收到苗尖（半宽 = y^0.35 (1 − y)^tip × bulge：水滴形，不是平顶的长条）
//            + 火苗上方一缕淡烟。卡通火：四档色（暗红勾边 / 橙 / 黄 / 近白芯），档与档之间按 fwidth 抗锯齿（一个像素宽的过渡，没有台阶）；
//            白芯只占火苗面积的两成上下（底部一小团），色阶层次读得出。火苗本体不透（背景不透进来，地平线上下颜色一致）。
//            暗红勾边在正午换成暖一点的深红、不透明，把火从亮背景上分出来（半透明暗红压在蓝天上会混成发紫的一圈）。
//            淡烟：低频分形噪声（贴图 R 通道）做软边、往上收窄的柔和舌形，越高越淡（不用裂纹通道、不用硬切）。
//            maskNode 丢掉看不见的片元（overdraw 只数画出来的像素）。
//   sparks   星点光晕：几颗小火星从火苗里往上飘、左右摆、越高越小越淡（实例化 Sprite，一次绘制；位置全在着色器里按相位算）；low 档关
//   light    光池：每支火把从 LoopLightPool 借一盏点光（借不到就不点），按两条正弦闪动（±7%、±4%），正午收到 35%
// 循环无接缝：所有动画只用 loopPhase(t)（t ÷ TORCH.period 的小数部分）和它的整数倍频率，t 与 t + period 的画面逐像素相同（lab_check 首尾帧比对）。
// 光敏：火把是常驻的环境光源，不申请闪光；闪动幅度小、频率低（最快 7 圈 / 2.5 s = 2.8 Hz、±4%），不构成闪光。
// GPU 资源：每个实例自己的面片几何、材质、uniform（dispose 释放）；光池的灯归 LoopLightPool（场景持有）。
import { Mesh, PlaneGeometry, MeshBasicNodeMaterial, SpriteNodeMaterial, Sprite, PointLight, DoubleSide, CustomBlending, AddEquation, OneFactor, OneMinusSrcAlphaFactor,
	AdditiveBlending, Vector3, Color } from 'three/webgpu';
import { uniform, uv, vec2, vec3, vec4, float, texture, smoothstep, step, mix, max, min, abs, pow, sin, cos, floor, fract, hash, color, instanceIndex, length, clamp, fwidth } from 'three/tsl';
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
 *   colors  四档：line 暗红勾边（lineNoon 正午的勾边）、outer 外焰、main 中焰、yellow 黄、core 芯（sRGB）；hdr 各档亮度倍率（芯 1.3 进一点 bloom，外焰 < 1）
 *   steps   三个分界（火苗场 f 的值：> 0 外焰、> s0 中焰、> s1 黄、> s2 芯；芯只占火苗面积两成上下）；lineW 勾边宽（场的单位）
 *   tongues 三条火苗的 [x 偏移, 宽, 高, 相位]（火苗面片的比例）；edgeNoise 噪声啃边的强度；tip / bulge 半宽曲线 y^0.35 (1 − y)^tip × bulge（苗尖收多快、底部多鼓）
 *   smoke   淡烟：从苗尖下方 y0（火苗高的比例）起往上，宽（面片 uv）、透明度、颜色（暗场 / 正午）
 */
export const TORCH_LOOK = Object.freeze( {
	colors: { line: 0x4a1206, lineNoon: 0x8c2a0a, outer: 0xd23a12, main: 0xff7a1a, yellow: 0xffc23a, core: 0xfff1c0 },
	hdr: { outer: 0.82, main: 0.9, yellow: 1.0, core: 1.3 },
	steps: [ 0.08, 0.23, 0.49 ], lineW: 0.05, edgeNoise: 0.75, tip: 0.8, bulge: 1.9,
	tongues: [ [ 0, 1, 1, 0 ], [ - 0.2, 0.62, 0.62, 0.37 ], [ 0.21, 0.58, 0.55, 0.71 ] ],
	smoke: { y0: 0.78, width: 0.15, alpha: 0.26, color: 0x3b302b, noon: 0x6f6660 },
	quad: { w: 0.5, h: 1.05 } // 面片（米）：底边 = 火把头；上面 0.4 留给淡烟
} );

const TL = TORCH_LOOK;

/**
 * 火苗面片材质（预乘）。U：phase（0..1 周期相位）、tongues（画几条：1 或 3）、lit（场景亮度 0..1）、seed（每支火把的噪声偏移）。
 * 面片 uv：x 0..1（左 → 右）、y 0..1（底 → 顶）；火苗占下面 flame.height / quad.h，上面是淡烟。
 */
function flameMaterial( U, noise ) {

	const m = premult( new MeshBasicNodeMaterial( { transparent: true, depthWrite: false, side: DoubleSide } ) );
	const q = uv();
	const H = TORCH.flame.height / TL.quad.h, W = TORCH.flame.width / TL.quad.w;
	const ph = U.phase;
	const [ sc0, sc1 ] = TORCH.scroll;
	// 一条火苗的场 f（> 0 = 火里，越往里越大）：底宽顶尖的水滴形，摆动、噪声啃边（连续的噪声，不分级：边是平滑的曲线）
	const tongue = ( [ ox, sw, sh, p0 ] ) => {

		const yy = q.y.div( H * sh ); // 0 底 → 1 苗尖
		const sway = sin( ph.add( p0 ).mul( TAU * TORCH.sway ) ).mul( 0.1 ).add( sin( ph.mul( TAU * 2 ).add( p0 * 4.1 ) ).mul( 0.05 ) ).mul( pow( yy.max( 0 ), 1.4 ) );
		const xx = q.x.sub( 0.5 + ox * W ).div( W * 0.5 * sw ).sub( sway.mul( 2 ) ); // −1..1
		const prof = pow( yy.max( 0 ).min( 1 ), 0.45 ).mul( pow( float( 1 ).sub( yy ).max( 0 ), 0.85 ) ).mul( 1.45 );
		// 半宽（xx 的单位）：底部鼓、往上一路收到苗尖（水滴形）；场 f 在中线 = prof，往两边按 |xx| / 半宽 线性降到 0
		// （原来的 prof − |xx|(0.9 prof + 0.1) 让半宽在大半个高度上都停在 0.8–0.9，只在最后几成才收 —— 读成平顶的圆角长条）
		const yc = yy.max( 0 ).min( 1 );
		const hw = pow( yc, 0.35 ).mul( pow( float( 1 ).sub( yc ), TL.tip ) ).mul( TL.bulge ).max( 0.03 );
		// 噪声按米取（面片 0.5 × 1.05 m，两个方向同一个尺度：不拉成竖条），往上滚的圈数是整数（循环无接缝）
		const mx = q.x.mul( TL.quad.w ), my = q.y.mul( TL.quad.h );
		const n1 = texture( noise, vec2( mx.mul( 1.6 ).add( U.seed ).add( p0 ), my.mul( 0.9 ).sub( ph.mul( sc0 ) ) ) ).level( 0 ).r;
		const n2 = texture( noise, vec2( mx.mul( 3.1 ).sub( U.seed ).add( p0 * 2 ), my.mul( 1.7 ).sub( ph.mul( sc1 ) ).add( 0.5 ) ) ).level( 0 ).r;
		const n = n1.mul( 0.65 ).add( n2.mul( 0.35 ) );
		// 噪声只啃边（乘在 prof 上，苗尖以上 prof = 0 → 不会冒出悬空的碎条）
		// 往外夹到 −0.3（比勾边外沿还远）：苗尖 / 底边半宽趋于 0 时 |xx| / 半宽 会陡增，不夹的话 fwidth 在那一行爆掉、画出横线
		const body = prof.max( 0.05 ).mul( float( 1 ).sub( abs( xx ).div( hw ) ) ).max( - 0.3 );
		// 苗尖以上连续地压到负值（不用 step 硬切：场 f 一跳变，fwidth 会在那一行画出一条横线）
		return body.add( n.sub( 0.5 ).mul( prof.mul( 0.9 ).add( 0.02 ) ).mul( yy.mul( 0.8 ).add( 0.3 ) ).mul( TL.edgeNoise ) ).sub( yy.mul( 0.05 ) )
			.sub( yy.sub( 1 ).max( 0 ).mul( 2 ) );

	};

	let f = tongue( TL.tongues[ 0 ] );
	const f2 = max( tongue( TL.tongues[ 1 ] ), tongue( TL.tongues[ 2 ] ) );
	f = max( f, f2.mul( step( 1.5, U.tongues ) ).sub( float( 1 ).sub( step( 1.5, U.tongues ) ) ) );
	const S = TL.steps, C = TL.colors, HD = TL.hdr;
	// 抗锯齿：每个分界按 f 在屏幕上一个像素的变化量做 smoothstep（卡通的硬边，但没有台阶）
	const aa = fwidth( f ).max( 1e-4 ).mul( 0.75 );
	const edge = ( e ) => smoothstep( float( e ).sub( aa ), float( e ).add( aa ), f );
	const inF = edge( 0 );
	// 淡烟：苗尖下方起，一条往上收窄、左右轻摆的柔和舌形；低频分形噪声（R 通道）只让边缘起伏、浓淡变化，边是软的
	const sy = q.y.sub( H * TL.smoke.y0 ).div( 1 - H * TL.smoke.y0 ); // 0 起点 → 1 面片顶
	const sn = texture( noise, vec2( q.x.mul( 0.55 ).add( U.seed.mul( 1.7 ) ), q.y.mul( 0.45 ).sub( ph ) ) ).level( 0 ).r; // 每周期往上滚 1 圈（整数 → 无接缝）
	const sway = sin( ph.mul( TAU ).add( sy.mul( 2.4 ) ) ).mul( 0.045 ).mul( sy );
	const sw = float( TL.smoke.width ).mul( float( 1 ).sub( sy.mul( 0.65 ) ) ).mul( sn.mul( 0.5 ).add( 0.75 ) );
	const sdx = abs( q.x.sub( 0.5 ).sub( sway ) );
	const smokeK = float( 1 ).sub( smoothstep( sw.mul( 0.35 ), sw, sdx ) )
		.mul( smoothstep( 0, 0.18, sy ) ).mul( float( 1 ).sub( smoothstep( 0.3, 1, sy ) ) ).mul( sn.mul( 0.6 ).add( 0.4 ) ).mul( step( 0, sy ) );
	let acc = { rgb: vec3( 0, 0, 0 ), a: float( 0 ) };
	acc = over( acc, mix( color( TL.smoke.color ), color( TL.smoke.noon ), U.lit ), smokeK.mul( TL.smoke.alpha ) );
	// 勾边（暗红）→ 外焰 → 中焰 → 黄 → 芯
	// 勾边铺满 f > −lineW（火苗本体再叠在上面盖住）：不乘 (1 − inF)，否则两者的抗锯齿过渡处合起来不满 1，正午露出一圈浅色细缝
	const line = edge( - TL.lineW ).mul( smoothstep( 0.0, 0.03, q.y ) );
	// 正午：勾边换成暖一点的深红、不透明（半透明的暗红压在蓝天上会混成发紫发脏的一圈）
	acc = over( acc, mix( color( C.line ), color( C.lineNoon ), U.lit ), line.mul( mix( float( 0.6 ), float( 1 ), U.lit ) ) );
	const band = mix( mix( mix( color( C.outer ).mul( HD.outer ), color( C.main ).mul( HD.main ), edge( S[ 0 ] ) ), color( C.yellow ).mul( HD.yellow ), edge( S[ 1 ] ) ),
		color( C.core ).mul( HD.core ), edge( S[ 2 ] ) );
	acc = over( acc, band, inF ); // 火苗里不透（原来 × 0.94：背景透进来 6%，地平线上下的火苗颜色不一样）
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
	m.maskNode = glow.mul( fade ).greaterThan( 0.004 );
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

/** 相位对齐到 2^-20 的格子（0..1，1 折回 0）。 */
export function snapPhase( x ) {

	const k = Math.round( x * 1048576 ) / 1048576;
	return k >= 1 ? 0 : k;

}

/**
 * 一排火把（一个实例）。def.count = 几支（缺省 4，= 光池大小）。部件按支编号：flame0..、sparks0..（每支一张火苗面片 + 一批火星）。
 * 每支自己一套 uniform（this.U[i]：phase / tongues / lit / seed / on / scale）与材质；光池每支借一盏（借不到那支就不点灯）。
 */
export class TorchInstance extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		this.pool = def.pool || null;
		this.count = def.count || TORCH.pool;
		const noise = atlasTexture( 'dissolve_noise' );
		this.U = [];
		this.flames = {};
		this.sparks = {};
		this.torches = [];
		for ( let i = 0; i < this.count; i ++ ) {

			const U = { phase: uniform( 0 ), tongues: uniform( 3 ), lit: uniform( 0 ), seed: uniform( 0 ), on: uniform( 1 ), scale: uniform( 1 ) };
			const g = new PlaneGeometry( TL.quad.w, TL.quad.h );
			g.translate( 0, TL.quad.h / 2, 0 ); // 锚点在底边
			const flame = this.addMesh( new Mesh( g, flameMaterial( U, noise ) ), 0.55 );
			flame.renderOrder = RENDER_ORDER.body;
			const n = TORCH.sparks.count;
			const sp = new Sprite( sparkMaterial( U, n ) );
			sp.count = n;
			const sparks = this.addMesh( sp, 0.7 );
			sparks.renderOrder = RENDER_ORDER.sparks;
			this.U.push( U );
			this.flames[ 'flame' + i ] = flame;
			this.sparks[ 'sparks' + i ] = sparks;
			this.torches.push( { U, flame, sparks, base: new Vector3(), phase0: 0, light: null, key: { torch: i } } );

		}

	}

	/** params：{ positions（每支火把头 = 火苗底边的世界坐标，最多 count 支）, phases = [0…]（0..1，各支错开）, seeds = [0…]（噪声偏移）} */
	start( p ) {

		const pos = p.positions || ( p.position ? [ p.position ] : [] );
		this.t = 0;
		this.n = Math.min( this.count, pos.length );
		const amb = this.director.ambientLight( 0.5 );
		this.lit = sceneLit( amb.lum );
		for ( let i = 0; i < this.count; i ++ ) {

			const T = this.torches[ i ];
			const on = i < this.n;
			T.flame.visible = on;
			T.sparks.visible = on;
			if ( ! on ) continue;
			T.base.copy( pos[ i ] );
			T.phase0 = ( p.phases && p.phases[ i ] ) ?? 0;
			T.U.seed.value = ( p.seeds && p.seeds[ i ] ) ?? i * 0.173;
			T.U.scale.value = this.scale;
			T.U.lit.value = this.lit;
			T.flame.position.copy( T.base );
			T.flame.scale.setScalar( this.scale );
			T.sparks.position.copy( T.base );
			T.light = this.pool ? this.pool.acquire( T.key ) : null;
			if ( T.light ) T.light.position.copy( T.base ).add( _v.set( 0, 0.3 * this.scale, 0 ) );

		}

		this.onTier( this.director.tier );
		this.update( ZERO_DT );

	}

	onTier( tier ) {

		this.tier = tier;
		for ( const T of this.torches ) {

			T.U.tongues.value = torchTongues( tier );
			T.U.on.value = tier === 'low' ? 0 : 1;

		}

	}

	update( dt ) {

		this.t += dt.ambient;
		const cam = this.director.camera.position;
		const L = TORCH.light;
		for ( let i = 0; i < this.n; i ++ ) {

			const T = this.torches[ i ];
			// 相位按周期折回（不累积成大数），再对齐到 2^-20 的格子：t 是一步步加出来的，t 与 t + period 的小数部分差 1e-15 量级，
			// 写进 uniform 后偶尔差一个最低位、整帧差 1 个像素（lab_check 全分辨率首尾帧比对会抓到）；对齐后两者完全相同
			const ph = snapPhase( loopPhase( this.t + T.phase0 * TORCH.period ) );
			T.U.phase.value = ph;
			// 只绕 y 轴转向相机
			T.flame.rotation.set( 0, Math.atan2( cam.x - T.base.x, cam.z - T.base.z ), 0 );
			T.sparks.visible = this.tier !== 'low';
			if ( T.light ) {

				const k = torchFlicker( ph * TORCH.period, T.phase0 );
				T.light.intensity = L.intensity * k * ( 1 - this.lit * ( 1 - L.noon ) ) * this.scale * this.scale;
				T.light.distance = L.distance * this.scale;

			}

		}

		return true;

	}

	onHide() {

		for ( const T of this.torches ) {

			if ( this.pool ) this.pool.release( T.key );
			T.light = null;

		}

	}

	/** 检查用：几支、每支的相位 / 火苗数 / 火星 / 光池那盏灯的强度、只绕 y 轴、锚点（面片几何的最低点）。 */
	inspect() {

		const list = this.torches.slice( 0, this.n ).map( ( T ) => ( {
			phase: +T.U.phase.value.toFixed( 5 ), tongues: T.U.tongues.value, sparks: T.sparks.visible, light: T.light ? +T.light.intensity.toFixed( 4 ) : null,
			yawOnly: T.flame.rotation.x === 0 && T.flame.rotation.z === 0
		} ) );
		return { torches: this.n, tongues: list.length ? list[ 0 ].tongues : null, sparks: list.length ? list[ 0 ].sparks : false, list, emitters: this.systems.length };

	}

}

/** 层清单（循环特效，出场 = 0；n 支火把的部件都认领）。hdr：芯 1.3、黄 1.0、星点 1.6（0.05 / d − 0.1 封顶）、勾边与烟 0。 */
export function torchLayerList( n = TORCH.pool ) {

	const flames = Array.from( { length: n }, ( _, i ) => 'flame' + i ), sparks = Array.from( { length: n }, ( _, i ) => 'sparks' + i );
	return Object.freeze( [
		{ id: 'core', role: 'core', start: 0, life: TORCH.period, blend: 'premult', hdr: TL.hdr.core, parts: flames },
		{ id: 'flame', role: 'body', start: 0, life: TORCH.period, blend: 'premult', hdr: TL.hdr.yellow, parts: flames },
		{ id: 'smoke', role: 'smoke', start: 0.05, life: TORCH.period, blend: 'premult', hdr: 0, parts: flames },
		{ id: 'sparks', role: 'sparks', start: 0.1, life: TORCH.period, blend: 'additive', hdr: 1.6, parts: sparks },
		{ id: 'light', role: 'light', start: 0, life: TORCH.period, blend: 'none', hdr: 0 }
	] );

}

export const TORCH_LAYER_LIST = torchLayerList();

/**
 * 火把预设（N6 循环）：一个实例画一排 count 支（缺省 4）；pool = LoopLightPool（固定 4 盏光池，每支借一盏）。priority ambient；不申请闪光。
 * spawn( id, { positions: [火把头…], phases, seeds } )。
 */
export function torchDef( { id = 'torch', pool = null, count = TORCH.pool, maxPool = 1, preload = 1 } = {} ) {

	return {
		id, priority: PRIORITY.ambient, maxPool, preload, pool, count,
		layerList: torchLayerList( count ),
		layerLint: { dark: true },
		budget: { maxParticles: 0 },
		timeline: { first: 0, last: TORCH.period, end: TORCH.period },
		flashes: [],
		hitstop: { core: 'realtime', sparks: 'realtime', ambient: 0.05 },
		factory: ( director, def ) => new TorchInstance( director, def )
	};

}
