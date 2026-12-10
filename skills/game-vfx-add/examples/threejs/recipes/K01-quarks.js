// K01 —— three.quarks/webgpu 批渲染的配方约定（G3 §1.1；three.quarks MIT）
//
// 约定（VFXDirector 依赖这些，配方都用这里的工厂建系统）：
//   - 持续发射的系统：looping、duration 1、emissionOverTime 是 ConstantValue（Director 每步写 baseRate × phase × 档位乘子）。
//   - 一次爆发的系统：不 looping、emissionBursts[0].count 是 ConstantValue、time 0（Director 重启系统时按档位写入颗数）。
//     quarks 的 burst cycle / interval 不执行，多次爆发由配方按时间表重复 fire()（G3 §5 第 2 条）。
//   - 每个系统独立材质：批的合批键看 map / blending / renderOrder 等，不看 userData；
//     emissive 倍率记在 material.userData.vfxEmissive，批重建后 Director 据此重挂 MRT。
//   - 颜色按 sRGB 显示值写（quarks 的 webgl-compatible 色彩模式会在 GPU 上解码成线性）。
//   - 次级运动：options 里给 turbulence（湍流）/ drag（阻尼：数 = 寿命末的速度倍率，或折线 [[t, 倍率], …]）/ spin（自转），或直接传 behaviors。
//     damp（真阻尼，1/s：速度向量按指数衰减，拉伸火花慢下来条纹跟着变短）。
//   - 拉伸面片（renderMode: RenderMode.StretchedBillBoard）：streak: { seconds | perSpeed, aspect }（换算见 streak.js，ENG-2b）——
//     seconds = 拖影时长（长 ≈ 速度 × seconds 米，按起始宽度的平均值换算；缺省 STREAK_DEFAULT_SECONDS = 0.03，10 m/s 的火花拖 0.3 m），
//     或 perSpeed = 每 1 m/s 加几倍宽（长 = 宽 × 速度 × perSpeed）；aspect = 静止时的长宽比（缺省 0：停下来就缩没了，火花要的就是这个；
//     烟丝这类慢下来还要留着的给 > 0）。quarks 原名 speedFactor / lengthFactor 不再收（单位不直观，旧默认 0.02 画出来是压扁的点）。
//     尺寸曲线 size：curve(a, b, c, d)（一条贝塞尔）或 curveKeys([[t, v], …])（折线）。
//   - 序列帧（sprite sheet）：tiles: [列, 行]、blendTiles（相邻帧插值）、startTile（起始帧，数或 [min, max]）、
//     frameOverLife: [起始帧, 结束帧]（随寿命线性播放）。quarks 的 uTileCount / vTileCount / blendTiles / startTileIndex 原样转发。
//   - 尺度：配方按 1 m 世界写；VFXDirector 在 spawn 时按实例 scale 缩放发射器、起始速度、ApplyForce 与 TurbulenceField。
//   - 自定义着色（E1）：shade: { ramp, shape, erode, hdr, tiles, node, ... }（字段见 shade-core.js normalizeShade）。
//     挂 ShadeBehavior（占用 uvTile 传寿命与每粒子随机数），所以不能和 tiles / frameOverLife / startTile 同用（序列帧改写进 shade.tiles）；
//     源材质的 type 随规格变（不同规格不合批），Director 同步批材质时换 colorNode（particle-shade.js）。
//   - worldSpace：默认 true（已发出的粒子留在世界里，发射器移动只影响新粒子）；false = 粒子跟着发射器走（E12）。
//   - 渲染顺序约定见 shade-core.js RENDER_ORDER（烟 0、主体 5、核心 7、火花 8……）；烟要从远画到近时 Director 的 sortEvery（见 addSystem）。
//   - 尾迹带（ENG-3）：trailSystem(o) —— quarks RenderMode.Trail，每颗粒子每个固定步记一个点（位置、宽 = 当时的尺寸、色 = 当时的颜色），
//     连成一条朝向相机的带子。length: { seconds } | { segments }（带长，缺省 0.25 s）；width / alpha：沿带长的宽度、透明度倍率
//     （[[x, v], …]，x = 离头部的距离 / 带长：头 0、尾 1；strip-core.js TrailShape）；startSize = 头部宽度（米）；颜色曲线 color 管头部
//     随寿命变色（已记下的点保留记录时的颜色）。burst: true = 一次爆发系统（fire 触发），否则持续发射。一个尾迹系统一个批（一次 draw call）。
//     两个后端同一个批（three.quarks/webgpu WebGPUTrailBatch：点存在 storage 缓冲里，WebGL2 后端走 three r187 的 PBO 路径按纹理读，
//     p2-notes §10 实测两后端读数一致），不需要另写回退。不能和 streak / tiles / shade / frameOverLife 同用。
import { MeshBasicMaterial, AdditiveBlending, CustomBlending, OneFactor, OneMinusSrcAlphaFactor, AddEquation } from 'three/webgpu';
import {
	ParticleSystem, ConstantValue, IntervalValue, ConstantColor, Vector4, Vector3, Gradient, ColorOverLife, SizeOverLife,
	PiecewiseBezier, Bezier, ApplyForce, SphereEmitter, HemisphereEmitter, ConeEmitter, RenderMode, TurbulenceField, SpeedOverLife, RotationOverLife, FrameOverLife
} from 'three.quarks/webgpu';
import { VfxRng, withVfxRng } from '../rng.js';
import { normalizeShade, ShadeBehavior } from '../shade-core.js';
import { streakSettings } from '../streak.js';
import { TrailShape, trailLengthSteps, STRIP_STEP_HZ } from '../strip-core.js';

export { RenderMode, IntervalValue, ConstantValue, Vector3 as QVector3 };
// 发射形状（options.shape）：球、半球（朝发射器局部 +Z）、圆锥（朝 +Z）。有方向的形状靠转发射器定朝向（ps.emitter.quaternion）。
export { SphereEmitter, HemisphereEmitter, ConeEmitter };

/** 加法混合材质（发光层：火焰头、火花、余烬）。 */
export function additiveMaterial( map, { emissive = 0.6 } = {} ) {

	const m = new MeshBasicMaterial( { map, transparent: true, depthWrite: false, blending: AdditiveBlending } );
	m.userData.vfxEmissive = emissive;
	return m;

}

/**
 * 预乘 alpha 材质（One, OneMinusSrcAlpha）：rgb 是发出的光、alpha 是遮挡。
 * alpha≈0 时等于加法发光，rgb≈0 时等于吸收遮挡——火转烟（C12）、烟团都用它（贴图要用预乘版）。
 */
export function premultMaterial( map, { emissive = 0.4 } = {} ) {

	const m = new MeshBasicMaterial( { map, transparent: true, depthWrite: false } );
	m.blending = CustomBlending;
	m.blendEquation = AddEquation;
	m.blendSrc = OneFactor;
	m.blendDst = OneMinusSrcAlphaFactor;
	m.userData.vfxEmissive = emissive;
	return m;

}

/** [[t, r, g, b, a], ...] → quarks Gradient（颜色与 alpha 各一条折线）。 */
export function gradient( stops ) {

	return new Gradient(
		stops.map( ( s ) => [ new Vector3( s[ 1 ], s[ 2 ], s[ 3 ] ), s[ 0 ] ] ),
		stops.map( ( s ) => [ s[ 4 ], s[ 0 ] ] )
	);

}

/** 三次贝塞尔尺寸曲线（0..1 寿命 → 倍率）。 */
export function curve( a, b, c, d ) {

	return new PiecewiseBezier( [ [ new Bezier( a, b, c, d ), 0 ] ] );

}

/**
 * 折线曲线（0..1 寿命 → 倍率）：keys = [[t, v], …]，t 从 0 递增到 1。每段是一条控制点等距的贝塞尔（= 直线）。
 * 「前 20% 寿命长到九成」这类先快后慢的尺寸曲线（G6 §3.0 第 6 条）一条三次贝塞尔拟不出来，用它。
 */
export function curveKeys( keys ) {

	if ( ! Array.isArray( keys ) || keys.length < 2 || keys[ 0 ][ 0 ] !== 0 ) throw new Error( 'K01 curveKeys：要 [[0, v0], …, [1, vn]]，至少两个点、从 t = 0 起' );
	const segs = [];
	for ( let i = 0; i < keys.length - 1; i ++ ) {

		const a = keys[ i ][ 1 ], b = keys[ i + 1 ][ 1 ];
		if ( ! ( keys[ i + 1 ][ 0 ] > keys[ i ][ 0 ] ) ) throw new Error( 'K01 curveKeys：t 必须递增' );
		segs.push( [ new Bezier( a, a + ( b - a ) / 3, a + ( b - a ) * 2 / 3, b ), keys[ i ][ 0 ] ] );

	}

	return new PiecewiseBezier( segs );

}

/**
 * 次级运动：湍流（速度场噪声，让烟和余烬「飘」而不是直线走）。
 * quarks 的 TurbulenceField 在构造时用 Math.random 取时间偏移，这里用 seed 固定，并挂 vfxReset 让每次出场复位
 * （VFXInstance._show 调用），保证同 seed 重播一致。
 * @param {{ scale?:number, octaves?:number, strength?:number|[number,number,number], timeScale?:number, seed?:number }} o
 */
export function turbulence( { scale = 1.2, octaves = 2, strength = 1.5, timeScale = 0.6, seed = 1 } = {} ) {

	const k = Array.isArray( strength ) ? strength : [ strength, strength, strength ];
	const field = withVfxRng( new VfxRng( seed ), () => new TurbulenceField(
		new Vector3( scale, scale, scale ), octaves, new Vector3( k[ 0 ], k[ 1 ], k[ 2 ] ), new Vector3( timeScale, timeScale, timeScale ) ) );
	const initial = field.timeOffset.clone();
	field.vfxReset = () => field.timeOffset.copy( initial );
	return field;

}

/** 次级运动：阻尼（速度倍率随寿命从 1 降到 end，火花「冲出去再刹住」）。 */
export function drag( end = 0.3, bend = 0.5 ) {

	const mid = 1 - ( 1 - end ) * bend;
	return new SpeedOverLife( new PiecewiseBezier( [ [ new Bezier( 1, mid, end + ( mid - end ) * 0.3, end ), 0 ] ] ) );

}

/** 阻尼的折线版：速度倍率按 keys = [[t, 倍率], …] 走（「冲出去、头 15% 寿命就刹住、之后慢慢漂」）。 */
export function dragKeys( keys ) {

	return new SpeedOverLife( curveKeys( keys ) );

}

/**
 * 真阻尼（options.damp = k，1/s）：速度向量本身按 exp(−k·t) 衰减。和 drag 的区别：drag（SpeedOverLife）只改位移倍率，
 * 速度向量不变，拉伸面片（StretchedBillBoard 按速度拉长）慢下来也不变短；火花、碎块用它，刹住的时候条纹跟着缩。
 * 无量纲（速度已由 Director 按尺度缩放），确定性（不取随机数）。
 */
export class VelocityDamp {

	constructor( k ) {

		this.type = 'VfxVelocityDamp';
		this.k = k;
		this.f = 1;
		this.d = 0;

	}

	initialize() {}

	frameUpdate( delta ) {

		this.d = delta;
		this.f = Math.exp( - this.k * delta );

	}

	// 按传进来的 delta 算（同一帧共用 frameUpdate 算好的系数）：Director 给补发的粒子补跑行为时传 delta = 0，不能顺手阻尼一次（ENG-2b）
	update( particle, delta ) {

		if ( delta !== this.d ) {

			this.d = delta;
			this.f = Math.exp( - this.k * delta );

		}

		particle.velocity.multiplyScalar( this.f );

	}

	reset() {}

	clone() {

		return new VelocityDamp( this.k );

	}

	toJSON() {

		return { type: this.type, k: this.k };

	}

}

/** 粒子自转（rad/s 区间），烟团慢转避免贴图一眼重复。 */
export function spin( min, max ) {

	return new RotationOverLife( new IntervalValue( min, max ) );

}

// 每个着色规格一个 MeshBasicMaterial 子类：quarks 建批时 clone() 源材质（type 被重置、userData 走 JSON 丢掉回调），
// 合批又比较 material.type —— 用子类让 clone 出来的 type 不变（同规格合批、不同规格分开），规格挂在类上（Director 读 constructor.vfxShade）。
const shadedClasses = new Map();

function shadedMaterial( source, shade ) {

	let Cls = shadedClasses.get( shade.key );
	if ( ! Cls ) {

		const type = 'MeshBasicMaterial#vfxShade' + shadedClasses.size;
		Cls = class extends MeshBasicMaterial {

			constructor( params ) {

				super( params );
				this.type = type;

			}

		};
		Cls.vfxShade = shade;
		shadedClasses.set( shade.key, Cls );

	}

	if ( ! source.isMeshBasicMaterial ) throw new Error( 'K01：shade 的 material 要是 MeshBasicMaterial（additiveMaterial / premultMaterial）' );
	const m = new Cls();
	m.copy( source );
	m.userData = Object.assign( {}, source.userData );
	return m;

}

/** 系统材质上的着色规格（K01 shade；没有时 null）。Director 同步批材质时用。 */
export function shadeOf( material ) {

	return ( material && material.constructor && material.constructor.vfxShade ) || null;

}

function range( v ) {

	return Array.isArray( v ) ? new IntervalValue( v[ 0 ], v[ 1 ] ) : new ConstantValue( v );

}

function baseParams( o ) {

	const behaviors = [];
	if ( o.color ) behaviors.push( new ColorOverLife( o.color ) );
	if ( o.size ) behaviors.push( new SizeOverLife( o.size ) );
	if ( o.force ) behaviors.push( new ApplyForce( new Vector3( o.force[ 0 ], o.force[ 1 ], o.force[ 2 ] ), new ConstantValue( o.force[ 3 ] ?? 1 ) ) );
	if ( o.turbulence ) behaviors.push( turbulence( o.turbulence ) );
	if ( o.drag !== undefined ) behaviors.push( Array.isArray( o.drag ) ? dragKeys( o.drag ) : drag( o.drag ) );
	if ( o.damp > 0 ) behaviors.push( new VelocityDamp( o.damp ) );
	if ( o.spin ) behaviors.push( spin( o.spin[ 0 ], o.spin[ 1 ] ) );
	if ( o.frameOverLife ) {

		const [ f0, f1 ] = o.frameOverLife;
		behaviors.push( new FrameOverLife( new PiecewiseBezier( [ [ new Bezier( f0, f0 + ( f1 - f0 ) / 3, f0 + ( f1 - f0 ) * 2 / 3, f1 ), 0 ] ] ) ) );

	}

	if ( o.behaviors ) behaviors.push( ...o.behaviors );
	let shade = null;
	if ( o.shade ) {

		if ( o.tiles || o.frameOverLife || o.startTile !== undefined ) throw new Error( 'K01：shade 占用 uvTile，不能和 tiles / frameOverLife / startTile 同用（序列帧写进 shade.tiles）' );
		if ( ! o.material ) throw new Error( 'K01：shade 也要给 material（决定混合方式与贴图）' );
		shade = normalizeShade( o.shade );
		behaviors.push( new ShadeBehavior() );
		o.material = shadedMaterial( o.material, shade );

	}

	const p = {
		startLife: range( o.life ?? 1 ),
		startSpeed: range( o.speed ?? 0 ),
		startSize: range( o.startSize ?? 0.2 ),
		startRotation: range( o.rotation ?? [ 0, Math.PI * 2 ] ),
		startColor: new ConstantColor( new Vector4( ...( o.tint ?? [ 1, 1, 1, 1 ] ) ) ),
		shape: o.shape ?? new SphereEmitter( { radius: o.radius ?? 0.1, thickness: 1 } ),
		material: o.material,
		renderMode: o.renderMode ?? RenderMode.BillBoard,
		renderOrder: o.renderOrder ?? 0,
		worldSpace: o.worldSpace ?? true,
		behaviors,
		softParticles: !! o.soft,
		softNearFade: 0,
		softFarFade: o.softFar ?? 0.5
	};
	if ( o.speedFactor !== undefined || o.lengthFactor !== undefined ) {

		throw new Error( 'K01：拉伸面片改用 streak: { seconds | perSpeed, aspect }（speedFactor = perSpeed，lengthFactor = aspect；见 streak.js）' );

	}

	if ( p.renderMode === RenderMode.StretchedBillBoard ) {

		const st = streakSettings( o.streak, o.startSize ?? 0.2 );
		p.speedFactor = st.speedFactor;
		if ( st.lengthFactor ) p.rendererEmitterSettings = { lengthFactor: st.lengthFactor };

	} else if ( o.streak ) throw new Error( 'K01：streak 只给拉伸面片（renderMode: RenderMode.StretchedBillBoard）' );

	if ( o.tiles ) {

		p.uTileCount = o.tiles[ 0 ];
		p.vTileCount = o.tiles[ 1 ];
		p.blendTiles = !! o.blendTiles;
		p.startTileIndex = range( o.startTile ?? 0 );

	}

	return p;

}

/** 持续发射系统（发射率由 Director 控制）。 */
export function rateSystem( o ) {

	return new ParticleSystem( Object.assign( baseParams( o ), {
		duration: 1,
		looping: true,
		emissionOverTime: new ConstantValue( 0 )
	} ) );

}

/** 一次爆发系统（颗数由 Director 按档位写入；fire() 触发）。 */
export function burstSystem( o ) {

	return new ParticleSystem( Object.assign( baseParams( o ), {
		duration: o.duration ?? 10,
		looping: false,
		emissionOverTime: new ConstantValue( 0 ),
		emissionBursts: [ { time: 0, count: new ConstantValue( 0 ), cycle: 1, interval: 0.01, probability: 1 } ]
	} ) );

}

/**
 * 尾迹带系统（quarks RenderMode.Trail，ENG-3）。o 同 rateSystem / burstSystem（life、speed、startSize = 头部宽度、color、tint、shape、material、
 * force、damp、turbulence、worldSpace、renderOrder……），另收：
 *   length = { seconds: 0.25 } | { segments }  带长（每个固定步一个点；seconds 按 stepHz = 60 换段数）
 *   width = 1、alpha = 1                       沿带长的宽度 / 透明度倍率（[[x, v], …]，x：头 0 → 尾 1；乘在记录点自己的宽度与透明度上）
 *   burst = false                              true = 一次爆发系统（duration 同 burstSystem），否则持续发射
 * 粒子死了以后带子从尾部一步收一个点（quarks 的做法），收完才回收这颗粒子。
 */
export function trailSystem( o ) {

	const { length = { seconds: 0.25 }, width = 1, alpha = 1, burst = false, stepHz = STRIP_STEP_HZ, ...rest } = o;
	if ( rest.renderMode !== undefined && rest.renderMode !== RenderMode.Trail ) throw new Error( 'K01 trailSystem：renderMode 固定是 RenderMode.Trail' );
	for ( const k of [ 'streak', 'tiles', 'shade', 'frameOverLife', 'startTile' ] ) if ( rest[ k ] !== undefined ) throw new Error( `K01 trailSystem：不支持 ${k}（尾迹带的贴图 u 沿带长、v 横跨带宽）` );
	const segments = trailLengthSteps( length, stepHz );
	const p = baseParams( Object.assign( {}, rest, { renderMode: RenderMode.Trail, behaviors: [ ...( rest.behaviors || [] ), new TrailShape( { width, alpha } ) ] } ) );
	p.rendererEmitterSettings = { startLength: new ConstantValue( segments ), followLocalOrigin: false };
	const ps = new ParticleSystem( Object.assign( p, burst ? {
		duration: o.duration ?? 10,
		looping: false,
		emissionOverTime: new ConstantValue( 0 ),
		emissionBursts: [ { time: 0, count: new ConstantValue( 0 ), cycle: 1, interval: 0.01, probability: 1 } ]
	} : {
		duration: 1,
		looping: true,
		emissionOverTime: new ConstantValue( 0 )
	} ) );
	ps.vfxTrail = { segments };
	return ps;

}
