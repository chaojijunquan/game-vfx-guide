// director.js —— VFXDirector：所有特效从 spawn(id, params) 进，所有玩法反应挂在 hit 事件上
//
// 公开接口（设计书 source-notes/skill-content-plan.md §3.1）：
//   register(def) · preload(id, count) · warmup(renderOnce) · spawn(id, params) → VFXHandle · tick(dt)
//   setTier(tier) · setSafety({ reducedFlash, reducedMotion }) · stats() · dispose()
// 另有：advance(steps)（按固定步重放，?t= 跳转用）· reset(seed) · on(type, cb) · onStep(fn) · setHitStop(bool) · beforeRender({ frameKey })
//       setFrameKey(key)（宿主传呈现帧号）· ambientLight(sun) / invalidateAmbient()（场景环境光估计，按场景缓存）
//       usePipeline(pipe)（接法 c 打开 MRT）· footprint(id)（draw call 足迹：按档位与可见性数的峰值 + 结构上限、寿命）·
//       trackFootprint(groups) / footprintGroup(name)（几个预设合成一个特效组的足迹）· parts(id) / textures(id)（预算 JSON 实读）·
//       footprintLive()（最近一步特效真会画的 draw call）· renderUnits()（这一帧真会画的网格与批，overdraw 诊断用）· layerManifest(id)（层清单 + 检查）
//       strips(id)（条带清单：刀光带 / 尾迹带，ENG-3）
//       requestFlash / requestPulse / requestDim（闪光、整屏提亮、场景压暗都经守卫）· requestChroma / chromaValue（P02 色差脉冲）· dimValue() · light() → LightHandle · releaseLight(h)
// 实例（VFXInstance）：addSystem(ps, { layer, baseRate, baseBurst, sortEvery, spacing, spacingMode, bursts, onDeath, onFloor, rateCurve }) · addMesh · addInstanced ·
//       addDistortion / showDistortion · fire(entry) · child(name, params)（def.children）· emitSweep(entry, { points, count, duration }) · breakTrail
//       条带（ENG-3）：尾迹带 = K01 trailSystem() 建的系统，照常 addSystem；刀光带 = ribbon.js 的 BladeRibbon，addMesh(ribbon.mesh) 登记
//       （出场 / 回池时清空、预热时画一个小四边形编译着色器、切档换细分段数；采样由配方每步 ribbon.update(dt, 刀根, 刀尖) 喂）
//
// 关键约定：
//   - 固定步长 1/60；tick(dt) 里 dt 夹到 <= maxDt（缺省 0.05 s，低帧率游戏可调大）、欠账上限 maxDebt 0.25 s；只有这一层累加器
//     （调用方不要再套一层）。tier 'auto' 的调速器按两次 tick 之间的墙钟差采样（opts.clock），不吃模拟 dt。
//   - 随机流：每次 spawn 的实例种子 = deriveSeed(系统种子, 预设 id, 出生序号)；实例的 start / update 和它自己的粒子系统更新
//     都在这条流里跑（three.quarks 内部的 Math.random 也被换成它），所以一个实例的随机结果不受旁边别的特效影响
//     （全局粒子上限触顶时除外，见 rng.js）。onStep 钩子在 Director 自己的流里跑。同 seed、同后端、同 dt 序列 → 同结果。
//   - 建对象（冷建实例、quarks 批扩容、批材质重建）一律在 withNativeRandom 里：three 的 generateUUID 会调 Math.random，
//     不隔开就会让「池不够要冷建」的首轮和「池已备好」的重放吃掉不同个数的随机数（审查 P0-3）。
//   - 打击感边界：Director 只发 hit 事件 {point, power, index, role, dir, shake, hitStop, t}（结构借自 rollshade，自写，
//     不依赖它），shake / hitStop 是建议值；顿帧与震屏的时序、执行归 game-hit-feel-add。减动模式下 shake × 0.25。
//   - 顿帧期间的特效时钟分层（§0.2）：core 层按真实时间、sparks 层冻结、ambient 层 × 0.05。调用方用 setHitStop(true/false) 告知。
//   - 对象池：回收时发射器留在场景里，visible = false + pause()（冒烟 S8：移出场景一帧就会自毁）。
//   - three.quarks 没有粒子上限（maxParticle 是死参数）：由 PoolKernel 按 tier 乘子与 maxParticles 封顶。
//   - 接法：默认特效材质不挂 MRT，游戏直接 renderer.render 或用自己的后处理都能完整显示；用 post.js 的 buildPipeline 时
//     调 usePipeline(pipe)，才给特效材质挂 vfxMrtNode（emissive / vfxMask），见 post.js 文件头「三种接法」。
//   - 软粒子深度：所有软粒子批共用一张 DepthTexture（quarks 的 depthTexture 通道），由一个不可见的「深度载体」网格
//     （renderOrder -1000，最先画的透明物体）只在主相机那次渲染、每帧最多拷贝一次（额外视图不拷）；不再让每个批各自 viewportDepthTexture ——
//     那样每个批每帧拷一次全屏深度，而且每换一个渲染目标就多克隆一张贴图、永不释放（审查 P0-2）。
//     载体同时是 WebGL2 的「替死」物体（冒烟 S5：WebGL2 每帧第一个读深度拷贝的物体会读错）。
//   - setTier 不重建 quarks 批、不换 profile：只改发射乘子；med / low 关软粒子 = 不拷深度（载体一直可见，它还记录主视图的
//     渲染目标）+ 批材质的 softNearFade 设成极小值（淡出系数恒为 1）。切档不重编译着色器、不分配贴图。
//     主视图渲染目标一变（游戏换接法、重建管线）就重建全部批材质：旧材质缓存了上一个目标的状态（a → b 时 bloom 减半）。
//   - 尺度：worldScale（Director 级，游戏单位换算）× spawn 的 scale（单次等比缩放）= 实例的 scale。粒子系统由基类处理
//     （发射器缩放、起始速度、ApplyForce、TurbulenceField），网格尺寸、偏移、光源距离与强度由配方乘 this.scale（p2-notes §6）。
//   - 回退后端（WebGL2）：按 renderer.backend.isWebGPUBackend 预先关掉 atomic 与 T4 类 compute（冒烟 S3：atomic 静默失败）。
//   - 光源固定数量（光池），不在运行时增删灯（增删会触发着色器重编译）。
import { Group, Mesh, InstancedMesh, DynamicDrawUsage, PlaneGeometry, MeshBasicNodeMaterial, PointLight, Vector2, Vector3, Color, DepthTexture, Matrix4, CustomBlending, OneFactor } from 'three/webgpu';
import { vec3, screenUV, nodeObject, ViewportDepthTextureNode } from 'three/tsl';
import { BatchedRenderer, RenderMode } from 'three.quarks/webgpu';
import { PoolKernel, FlashLimiter, PulseGuard, ChromaPulse, chromaAllowed, DimGuard, DimRamp, DIM_FRAME_DT_MAX_S, isCanvasTarget, LightSlots, TIER_MULT, PRIORITY, distanceSpawnCount, distanceSpawnPlan, BurstTable, resolveChild, missingChildren, sweepDue, polylineAt, drawCallFootprint, mergeFootprints, EffectLog, claimDimIssuer, FrameGate, visibleUpTo, AmbientEstimate, syncReadFramebuffer } from './director-core.js';
import { textureKB } from './textures.js';
import { VfxRng, deriveSeed, hashSeed, withVfxRng, withNativeRandom } from './rng.js';
import { envelope, layerSpan } from './envelope.js';
import { TierGovernor } from './governor.js';
import { vfxMrtNode, markVfxMaterial, applyVfxMrt } from './post.js';
import { shadeColorNode } from './particle-shade.js';
import { distortionGain, DISTORTION_REDUCED_GAIN } from './distortion.js';
import { shadeOf } from './recipes/K01-quarks.js';
import { sortBackToFront } from './shade-core.js';
import { normalizeLayers, lintLayers, lintStrips, LINT_LIMITS } from './layer-lint.js';
import { subdivisionsFor } from './strip-core.js';

export { PRIORITY, TIER_MULT };

/** 压暗读值函数的签发钥匙：本模块加载时领走（director-core 只发一把），只有 Director 自己的 DimRamp 能给管线签发读值函数（ENG-2b 第 1 条）。 */
const DIM_KEY = claimDimIssuer();

/**
 * quarks 性能 profile 在创建时定一次（opts.quarksTarget：'desktop' 默认 / 'mobile'），之后不再换：
 * 换 profile 会重建全部批与材质（重编译着色器、旧材质的深度贴图不释放）。软粒子按档开关见 setTier。
 */
export const QUARKS_TARGETS = Object.freeze( [ 'desktop', 'mobile' ] );
const SOFT_OFF_NEAR = - 1e6; // 关软粒子时的 softNearFade：淡出系数 saturate((场景深度 - near - 粒子深度) / 淡出距离) 恒为 1

/** setMainTarget( MAIN_CANVAS )：主视图直接画到画布（先画副视图、再直绘画布时用）。也可以写 'canvas'。 */
export const MAIN_CANVAS = 'canvas';

/** 当前呈现帧的标识（浏览器里是 document.timeline.currentTime：同一帧内不变）；拿不到时 null（不去重）。 */
function presentFrameKey() {

	const tl = typeof document !== 'undefined' ? document.timeline : null;
	const t = tl ? tl.currentTime : null;
	return typeof t === 'number' ? t : null;

}

/**
 * 软粒子共用深度：不管画到哪个渲染目标，都拷进同一张 DepthTexture（父类按渲染目标各克隆一张、永不释放）。
 * 只给主视图（Director 的相机）拷：游戏同一帧再渲一个视图（小地图、反射，别的相机、别的尺寸）时不拷、不改尺寸 ——
 * 否则这张贴图每帧按两个尺寸各重建一次，WebGPU 开抗锯齿时采样数还会和管线布局对不上（P2b 复核 P1）。
 * 顺带记下主视图画到哪个渲染目标：换了目标（例如运行中从接法 a 换到 b）时让 Director 重建 quarks 批材质（p2-notes §5「先 a 后 b」）。
 * 软粒子关掉时（med / low）照样走这里（记视图），只是不拷。
 */
class SharedViewportDepthNode extends ViewportDepthTextureNode {

	getTextureForReference() {

		return this.defaultFramebuffer;

	}

	updateBefore( frame ) {

		const d = this.vfxDirector;
		if ( ! d || frame.camera !== d.camera ) return;
		// 只认主渲染目标：setMainTarget 指定的（渲染目标，或 MAIN_CANVAS = 画布本身）；没指定时自动：usePipeline 的场景 pass 目标，
		// 再没有就取「每帧第一次用主相机渲染」的那个目标。同相机渲到别的目标（反射、拾取、缩略图）不拷、不记。
		const rt = frame.renderer.getRenderTarget();
		const want = d._userMainTarget !== null ? d._userMainTarget : d._pipeMainTarget;
		const first = frame.frameId !== d._viewFrame;
		const isMain = want === MAIN_CANVAS ? isCanvasTarget( frame.renderer, rt ) : want ? rt === want : ( first || rt === d._frameMainRT );
		if ( ! isMain ) return;
		if ( first ) {

			// 每帧只记一次主视图画到哪个目标（three 画到屏幕时内部也走一张帧缓冲目标，所以按目标本身区分）
			d._viewFrame = frame.frameId;
			d._frameMainRT = rt;
			d._noteMainView( rt ? rt.texture.id : - 1 );

		}

		if ( ! d._softOn ) return;
		// WebGL2：异步读回挂着时 READ_FRAMEBUFFER 可能还留在读回用的临时帧缓冲上，拷贝前对回当前目标（director-core.js syncReadFramebuffer）
		syncReadFramebuffer( frame.renderer.backend );
		return super.updateBefore( frame );

	}

}

export const DIRECTOR_DEFAULTS = Object.freeze( {
	tier: 'high',
	seed: 1,
	maxActive: 128, // PC 128 / 移动 32（plume maxActive）
	fixedStep: 1 / 60,
	maxDt: 0.05,
	maxDebt: 0.25,
	reducedFlash: false,
	reducedMotion: false,
	lights: 2,
	// 调速器（tier: 'auto'）用的墙钟（毫秒）：缺省 performance.now()。tick(dt) 的 dt 是游戏的模拟时间（可能是 2 倍速、慢动作），
	// 调速器要的是真实帧耗时，所以按两次 tick 之间的墙钟差采样（审查 P2）；测试可以换成假时钟
	clock: null,
	// 全局粒子上限，取设计书 §5.1 的放宽建议（PC 10000 / 7500 / 5000）
	globalParticles: { high: 10000, med: 7500, low: 5000 },
	ambientHitStopScale: 0.05,
	reducedMotionShake: 0.25,
	worldScale: 1, // 游戏单位换算：1 = 米；厘米制游戏给 100
	quarksTarget: 'desktop'
} );

// ---------------------------------------------------------------------------
// VFXHandle
// ---------------------------------------------------------------------------

/**
 * 每次 spawn 发一个新句柄（带代号 gen）。实例回池再被复用后，旧句柄的 active 变成 false，
 * 旧句柄上的 kill() / stop() / setTransform() 不会碰到新特效（审查 P1-4）。
 */
const defaultClock = () => ( typeof performance !== 'undefined' ? performance.now() : Date.now() );

/**
 * director.light() 的返回值：借到的那一盏灯 + 代号。peak（峰值强度）可以每步改；灯被别人抢走后（active = false）写入不再生效。
 */
export class LightHandle {

	constructor( slot, token ) {

		this.slot = slot;
		this.token = token;

	}

	get active() {

		return this.slot.busy && this.slot.token === this.token;

	}

	get peak() {

		return this.active ? this.slot.peak : 0;

	}

	set peak( v ) {

		if ( this.active ) this.slot.peak = v;

	}

	/** 底层 PointLight（只读用；灯被抢走后它属于新主）。 */
	get light() {

		return this.slot.light;

	}

}

/**
 * onDeath / onFloor 的缺省值（暂定，首批特效后校准）：cap = 一次出场最多触发 8 次（N1 命中子上限 60 颗的量级下，
 * 每次 4 颗的尘团 8 次 = 32 颗，留出一半给主体）；puffCount = 每次在落点放 4 颗。
 */
export const EVENT_DEFAULTS = Object.freeze( { cap: 8, puffCount: 4 } );

/** 落地标记随粒子出生清掉：quarks 复用粒子对象，不清的话同页 reset / 再放时复用到的粒子不再触发 onFloor（返修 3）。 */
class LandFlagReset {

	constructor() {

		this.type = 'VfxLandFlagReset';

	}

	initialize( particle ) {

		particle.vfxLanded = false;

	}

	update() {}

	frameUpdate() {}

	reset() {}

	clone() {

		return new LandFlagReset();

	}

	toJSON() {

		return { type: this.type };

	}

}

/** addSystem 的 onDeath / onFloor 规格：补默认值并校验。 */
function eventSpec( o, what ) {

	const spec = {
		child: o.child ?? null, puff: o.puff ?? null, puffCount: o.puffCount ?? EVENT_DEFAULTS.puffCount, chance: o.chance ?? 1, cap: o.cap ?? EVENT_DEFAULTS.cap,
		kill: !! o.kill, floorY: o.floorY ?? null, bounce: o.bounce ?? 0, friction: o.friction ?? 1, scaleSpeed: o.scaleSpeed ?? true
	};
	if ( ! spec.child && ! spec.puff && ! ( what === 'onFloor' && spec.bounce > 0 ) ) throw new Error( `addSystem ${ what }：要给 child（子特效名）、puff（另一个 entry）或 bounce（onFloor）` );
	if ( ! ( spec.chance >= 0 && spec.chance <= 1 ) ) throw new Error( `addSystem ${ what }：chance 要在 0..1` );
	if ( ! ( spec.bounce >= 0 && spec.bounce <= 1 ) ) throw new Error( `addSystem ${ what }：bounce 要在 0..1` );
	if ( ! ( spec.friction >= 0 && spec.friction <= 1 ) ) throw new Error( `addSystem ${ what }：friction 要在 0..1` );
	if ( spec.bounce > 0 && what !== 'onFloor' ) throw new Error( `addSystem ${ what }：bounce 只给 onFloor` );
	if ( spec.bounce > 0 && spec.kill ) throw new Error( 'addSystem onFloor：bounce 和 kill 不能同用（落地即死就不会弹）' );
	return spec;

}

export class VFXHandle {

	constructor( instance, gen = 0 ) {

		this._inst = instance;
		this._gen = gen;
		this._ls = { hit: [], end: [], release: [] };
		this._done = null;
		this._resolve = null;
		this.rejected = false;
		this.reason = null;

	}

	get active() {

		const i = this._inst;
		return !! i && i._gen === this._gen && !! i.slot && i.slot.active;

	}

	/** type：'hit' | 'end' | 'release'。回调收到 (payload, handle)。返回自身，可链式调用。 */
	on( type, cb ) {

		( this._ls[ type ] || ( this._ls[ type ] = [] ) ).push( cb );
		return this;

	}

	_emit( type, payload ) {

		const list = this._ls[ type ];
		if ( list ) for ( let i = 0; i < list.length; i ++ ) list[ i ]( payload, this );

	}

	_finish( reason ) {

		if ( reason === 'end' ) this._emit( 'end', reason );
		this._emit( 'release', reason );
		if ( this._resolve ) this._resolve( reason );

	}

	/** 停止发射，让在场粒子自然消散（fade=true）；fade=false 等于 kill()。 */
	stop( { fade = true } = {} ) {

		if ( ! this.active ) return;
		if ( fade ) this._inst.stop();
		else this.kill();

	}

	kill() {

		if ( this.active ) this._inst.director._recycle( this._inst, 'killed' );

	}

	setTransform( position, quaternion ) {

		if ( this.active ) this._inst.setTransform( position, quaternion );

	}

	/** 结束（自然结束、被淘汰或被 kill）时 resolve，值为原因。 */
	get done() {

		if ( ! this._done ) this._done = new Promise( ( r ) => {

			this._resolve = r;

		} );
		if ( ! this.active && this._resolve ) this._resolve( 'inactive' );
		return this._done;

	}

}

class RejectedHandle {

	constructor( reason ) {

		this.rejected = true;
		this.reason = reason;
		this.active = false;
		this.done = Promise.resolve( reason );

	}

	on() {

		return this;

	}

	stop() {}

	kill() {}

	setTransform() {}

}

const REJECTED = { tier: new RejectedHandle( 'tier' ), full: new RejectedHandle( 'full' ) };

function captureValue( gen ) {

	if ( ! gen ) return null;
	if ( 'value' in gen ) return { value: gen.value };
	if ( 'a' in gen && 'b' in gen ) return { a: gen.a, b: gen.b };
	return null;

}

function scaleValue( gen, base, s ) {

	if ( ! gen || ! base ) return;
	if ( 'value' in base ) gen.value = base.value * s;
	else {

		gen.a = base.a * s;
		gen.b = base.b * s;

	}

}

// ---------------------------------------------------------------------------
// VFXInstance：配方继承它
// ---------------------------------------------------------------------------

/**
 * 配方实例基类。子类在构造函数里建好全部渲染对象（addSystem / addMesh），在 start / update 里只改参数，不分配。
 * update(dt) 的 dt = { h, core, sparks, ambient }（顿帧分层后的步长），返回 false 表示播完、可回池。
 */
export class VFXInstance {

	constructor( director, def ) {

		this.director = director;
		this.def = def;
		this.group = new Group();
		this.group.name = 'vfx:' + def.id;
		this.group.visible = false;
		director.root.add( this.group );
		this.systems = [];
		this.meshes = [];
		this.distortions = [];
		this.ribbons = []; // 刀光带（ribbon.js BladeRibbon）：addMesh(ribbon.mesh) 时登记
		this.rng = new VfxRng( 1 );
		this.handle = null; // spawn 时发新句柄
		this._gen = 0;
		this.slot = null;
		this.age = 0;
		this.stopping = false;
		this.spawnIndex = 0;
		this.scale = 1; // worldScale × spawnScale，配方的空间常数都乘它
		this.spawnScale = 1; // spawn 参数 scale；配方派生子特效时把它传下去（不要传 this.scale，否则 worldScale 会乘两次）
		this.follow = null;
		this._anchor0 = new Vector3();
		this._fpos = new Vector3();

	}

	/**
	 * 登记一个 quarks 系统。layer：'core' | 'sparks' | 'ambient'（顿帧分层）。
	 * baseRate：high 档每秒发射数（emissionOverTime 必须是 ConstantValue，Director 每步写入 baseRate × phase × 档位乘子）。
	 * baseBurst：high 档一次爆发的颗数（emissionBursts[0].count 必须是 ConstantValue；调用 fire(entry) 触发）。
	 * sortEvery：每几步把在场粒子按到相机距离从远到近排一次（预乘混合的烟；0 = 不排，只对 worldSpace 系统有意义）。
	 * spacing：按移动距离发射（拖尾、轨迹）—— 发射器每移动 spacing 米（× 实例 scale）补一颗，沿本步路径等距插值、
	 *   按在路径上的先后倒推年龄（越早经过的点越老），随机数走实例流；不动不发。高速时也不留缝（30 m/s、spacing 0.15 → 最大缝 <= 0.1575）。
	 *   档位与全局上限：间距 ÷ 发射乘子（low 档间距放大到 1 / 0.3 倍）。和 baseRate 可同用（各发各的）。只支持 worldSpace 系统。
	 *   路程累积小数（ENG-2b）：走过的路每攒够一个间距出生一颗，相邻两颗正好隔一个间距（跨步也一样），慢速时不会每步至少 1 颗，
	 *   档位比例照实；补发的粒子出生那一帧按倒推的实际年龄补跑一次行为（颜色、尺寸曲线、shade 的寿命……），和下一步接得上。
	 * spacingMode：'carry'（缺省，上面的累积口径）| 'perStep'（旧口径：每步 ceil(位移 / 间距) 颗、最后一颗落在本步终点，只要在动每步至少 1 颗；
	 *   只为保住已定稿画面的配方用）。
	 * bursts：不等距爆点表 [[t, count], …]（E6）：fire(entry) 后从 0 计时，每到一个 t 在发射器处放 count × 发射乘子颗。
	 * rateCurve：发射率曲线（E11），keyframes(...) 或 (t) => 倍数，t = 实例出场后按该层时间走的秒数；乘在 baseRate × phase 上。
	 * onDeath / onFloor：粒子死亡 / 落到地面（y <= floorY，floorY 缺省取 spawn 参数 floorY ?? 0）时：
	 *   { child: '子特效名'（def.children 里的名字）, puff: 另一个 entry（在落点放 puffCount 颗）, puffCount = 4, chance = 1, cap = 8, kill = false（onFloor：落地即死） }
	 *   onFloor 另有 bounce = 0（反弹系数 0..1：落到地面时竖直速度反向并乘它，粒子留在地面以上；只支持 worldSpace 系统，不能和 kill 同用）、
	 *   friction = 1（每次落地水平速度乘它）；事件（puff / child）只在第一次落地触发。
	 *   scaleSpeed = true：puff 的速度跟着 puff 发射器相对实例尺度的缩放走（配方把扑尘发射器缩到 0.4 倍，尘团的初速也是 0.4 倍；
	 *   原来只缩尺寸不缩速度，p2-notes §8.6 第 5 条）；false = 速度只按实例尺度。
	 *   （缺省值见 EVENT_DEFAULTS）；落地判定与落点一律用世界坐标（局部空间系统按发射器的世界矩阵换算）。
	 *   chance 用实例随机流（可重放），cap 是这个实例一次出场里最多触发几次。
	 */
	addSystem( ps, { layer = 'ambient', baseRate = 0, baseBurst = 0, sortEvery = 0, spacing = 0, spacingMode = 'carry', bursts = null, onDeath = null, onFloor = null, rateCurve = null } = {} ) {

		if ( rateCurve && typeof rateCurve.at !== 'function' && typeof rateCurve !== 'function' ) throw new Error( 'addSystem：rateCurve 要是 keyframes(...) 或 (t) => 倍数' );

		if ( spacing > 0 && ! ps.worldSpace ) throw new Error( 'addSystem：spacing（按距离发射）只支持 worldSpace 系统' );
		if ( spacingMode !== 'carry' && spacingMode !== 'perStep' ) throw new Error( 'addSystem：spacingMode 只能是 \'carry\' 或 \'perStep\'' );
		if ( onFloor && ( onFloor.bounce ?? 0 ) > 0 && ! ps.worldSpace ) throw new Error( 'addSystem：onFloor.bounce（反弹）只支持 worldSpace 系统' );
		const entry = {
			ps, layer, baseRate, baseBurst, sortEvery, spacing, spacingMode, carry: 0, lastPos: null, emitScale: 1,
			table: bursts ? new BurstTable( bursts ) : null, // 不等距爆点表 [[t, count], …]：fire(entry) 时从 0 开始按表放
			onDeath: onDeath ? eventSpec( onDeath, 'onDeath' ) : null,
			onFloor: onFloor ? eventSpec( onFloor, 'onFloor' ) : null,
			events: { floor: 0, death: 0 }, eventQueue: [], // 本次出场已触发的落地 / 死亡事件数（各自对 cap 计）
			rateCurve, curveT: 0, // 发射率曲线（E11）：rate = baseRate × phase × rateCurve(出场后秒数) × 档位乘子
			sweep: null, // emitSweep 排的沿路径依次出生
			rate: baseRate > 0 ? ps.emissionOverTime : null,
			burst: baseBurst > 0 && ps.emissionBursts.length ? ps.emissionBursts[ 0 ].count : null,
			phase: 0, burstScale: 1, pendingRestart: false
		};
		if ( entry.rate ) entry.rate.value = 0;
		if ( entry.burst ) entry.burst.value = 0;
		if ( entry.onDeath ) ps.addEventListener( 'particleDied', ( ev ) => {

			const q = this.director._worldPos( ps, ev.particle.position );
			this.director._queueEvent( entry, 'death', q.x, q.y, q.z );

		} );
		if ( entry.onFloor ) ps.addBehavior( new LandFlagReset() );
		ps.emitter.visible = false;
		ps.pause();
		this.group.add( ps.emitter );
		this.director.batch.addSystem( ps );
		this.systems.push( entry );
		return entry;

	}

	/**
	 * 登记一个扰动网格（材质用 distortion.js 的 shockwaveMaterial / heatHazeMaterial）。只在接法 c 且管线开了 distortion、
	 * 当前档不是 low 时画；配方用 showDistortion(mesh, on) 开关，不要直接改 visible（Director 每帧按条件覆盖）。
	 */
	addDistortion( mesh ) {

		if ( ! mesh.material.userData.vfxDistortion ) throw new Error( 'addDistortion：材质要用 distortion.js 的工厂（shockwaveMaterial / heatHazeMaterial）' );
		applyVfxMrt( mesh.material, this.director._mrt, this.director.renderer );
		mesh.visible = false;
		mesh.frustumCulled = false;
		mesh.userData.vfxWant = false;
		mesh.renderOrder = 10;
		this.group.add( mesh );
		this.distortions.push( mesh );
		return mesh;

	}

	showDistortion( mesh, on ) {

		mesh.userData.vfxWant = !! on;

	}

	/**
	 * 登记一个网格（核心、光晕、地面环……）；weight 是写进 emissive MRT 的倍率（0 = 不进 bloom）。
	 * 也收 InstancedMesh（一次绘制画很多份，例如一串光团、一把碎块）：mesh.count = 0 时不算 draw call、不进 overdraw 诊断；
	 * 新建实例化网格用 addInstanced。
	 * 刀光带（ribbon.js BladeRibbon 的 mesh，ENG-3）也走这里：另记进 this.ribbons，按当前档位定细分段数；没有采样时几何体不画、不算 draw call。
	 */
	addMesh( mesh, weight = 1 ) {

		markVfxMaterial( mesh.material, weight );
		applyVfxMrt( mesh.material, this.director._mrt, this.director.renderer );
		mesh.visible = false;
		mesh.frustumCulled = false;
		this.group.add( mesh );
		this.meshes.push( mesh );
		const ribbon = mesh.userData.vfxRibbon;
		if ( ribbon ) {

			this.ribbons.push( ribbon );
			ribbon.setTier( this.director.tier );

		}

		return mesh;

	}

	/**
	 * 新建并登记一个实例化网格（ENG-2b 第 6 条）：maxCount 份共用 geometry 与 material，一次绘制。
	 * 出场时 count = 0（一份都不画）；配方每步写 mesh.count（<= maxCount）、mesh.setMatrixAt(i, m)（可选 setColorAt），
	 * 再把 mesh.instanceMatrix.needsUpdate（与 instanceColor.needsUpdate）置 true。矩阵是实例组里的局部坐标，尺寸由配方乘 this.scale。
	 */
	addInstanced( geometry, material, maxCount, weight = 1 ) {

		if ( ! ( maxCount >= 1 ) ) throw new Error( 'addInstanced：maxCount 要 >= 1' );
		const mesh = new InstancedMesh( geometry, material, maxCount | 0 );
		mesh.instanceMatrix.setUsage( DynamicDrawUsage );
		mesh.count = 0;
		mesh.userData.vfxMaxCount = maxCount | 0;
		return this.addMesh( mesh, weight );

	}

	/** 按距离发射的系统断开拖尾（瞬移、换目标时调用）：下一步从发射器当前位置重新起算，不补中间这段（路程余数清零）。 */
	breakTrail( entry ) {

		entry.lastPos = null;
		entry.carry = 0;

	}

	/** 下一步重启该系统：清掉在场粒子并按当前档位乘子发出 baseBurst × burstScale 颗；有 bursts 表时从头开始按表放。 */
	fire( entry, burstScale = 1 ) {

		entry.burstScale = burstScale;
		entry.pendingRestart = true;
		if ( entry.table ) entry.table.start();

	}

	/**
	 * 生成子特效（E6）：名字在 def.children 里声明（{ scorch: 'scorch', embers: 'embers' }），spawn 参数可覆盖：
	 * params.children[name] 或 params[name]（null = 不生成）。返回句柄；不生成时返回 null。
	 */
	child( name, params = {} ) {

		const id = resolveChild( this.def.children, this.params, name );
		return id ? this.director.spawn( id, params ) : null;

	}

	liveParticles() {

		let n = 0;
		for ( let i = 0; i < this.systems.length; i ++ ) n += this.systems[ i ].ps.particleNum;
		return n;

	}

	setTransform( position, quaternion ) {

		if ( position ) this.group.position.copy( position );
		if ( quaternion ) this.group.quaternion.copy( quaternion );

	}

	/**
	 * 尺度（spawn 时 start 之前调用）：粒子系统的空间量按 this.scale 缩放 ——
	 * 发射器缩放（起始尺寸、发射形状、位置偏移；quarks 世界空间发射会乘发射器矩阵）、起始速度（quarks 用法线矩阵抵消了
	 * 发射器缩放对速度的作用，所以单独乘）、ApplyForce 力度、TurbulenceField 的空间尺度与速度倍率。
	 * 自定义行为要缩放就实现 vfxScale(s)。网格、偏移、光源由配方自己乘 this.scale。
	 */
	_applyScale() {

		const s = this.scale;
		for ( const e of this.systems ) {

			const ps = e.ps;
			ps.emitter.scale.setScalar( s );
			if ( ! ps.vfxBaseSpeed ) ps.vfxBaseSpeed = captureValue( ps.startSpeed );
			scaleValue( ps.startSpeed, ps.vfxBaseSpeed, s );
			for ( const b of ps.behaviors ) {

				if ( typeof b.vfxScale === 'function' ) b.vfxScale( s );
				else if ( b.type === 'ApplyForce' && b.magnitude && 'value' in b.magnitude ) {

					if ( b.vfxBaseMag === undefined ) b.vfxBaseMag = b.magnitude.value;
					b.magnitude.value = b.vfxBaseMag * s;
					b.magnitudeValue = b.magnitude.value;

				} else if ( b.type === 'TurbulenceField' ) {

					if ( ! b.vfxBaseScale ) {

						b.vfxBaseScale = b.scale.clone();
						b.vfxBaseVel = b.velocityMultiplier.clone();

					}

					b.scale.copy( b.vfxBaseScale ).multiplyScalar( s );
					b.velocityMultiplier.copy( b.vfxBaseVel ).multiplyScalar( s );

				}

			}

		}

	}

	/**
	 * 跟随目标的当前位置写进 out（Object3D / (out) => void 回调 / { getPosition(out) }）。
	 * Object3D 已经不在场景里（被 removeFromParent()，或挂在一棵已摘下的子树上）时不改 out、停止跟随：
	 * 特效停在最后位置，不会跳到目标的局部坐标上（P2b 复核）。
	 */
	_followPos( out ) {

		const f = this.follow;
		if ( f.isObject3D ) {

			let root = f;
			while ( root.parent ) root = root.parent;
			if ( root.isScene ) f.getWorldPosition( out );
			else this.follow = null;

		} else if ( typeof f === 'function' ) f( out );
		else if ( f && typeof f.getPosition === 'function' ) f.getPosition( out );
		return out;

	}

	/** 每个固定步、update 之前由 Director 调用（有 follow 时）。 */
	_follow() {

		this.onFollow( this._followPos( this._fpos ) );

	}

	/**
	 * 默认跟随：整组平移「目标相对出生时的位移」（配方按世界坐标摆的子物体、发射器一起走；已发出的世界空间粒子留在原地）。
	 * 不适合整组平移的配方（投射物）覆写它。
	 */
	onFollow( p ) {

		this.group.position.subVectors( p, this._anchor0 );

	}

	_show() {

		this.group.visible = true;
		for ( const e of this.systems ) {

			e.ps.restart();
			// 带内部状态的行为（湍流场的时间偏移等）在每次出场时复位，保证同 seed 重播画面一致
			for ( const b of e.ps.behaviors ) if ( b.vfxReset ) b.vfxReset();
			e.ps.play();
			e.ps.emitter.visible = true;
			e.phase = 0;
			e.pendingRestart = false;
			e.lastPos = null;
			e.carry = 0;
			e.events.floor = e.events.death = 0;
			e.eventQueue.length = 0;
			e.curveT = 0;
			e.sweep = null;
			if ( e.table ) e.table.stop();
			if ( e.rate ) e.rate.value = 0;
			if ( e.burst ) e.burst.value = 0;

		}

		for ( const m of this.meshes ) m.visible = false;
		for ( const r of this.ribbons ) r.reset(); // 重放：刀光带从空开始（时钟归零）
		for ( const m of this.distortions ) {

			m.visible = false;
			m.userData.vfxWant = false;

		}

	}

	_hide() {

		this.group.visible = false;
		for ( const e of this.systems ) {

			e.ps.pause();
			e.ps.emitter.visible = false;
			e.phase = 0;
			e.pendingRestart = false;

		}

		for ( const m of this.meshes ) {

			m.visible = false;
			if ( m.userData.vfxWarmCount !== undefined ) {

				m.count = m.userData.vfxWarmCount;
				delete m.userData.vfxWarmCount;

			}

		}

		for ( const r of this.ribbons ) r.reset();
		this.onHide();

	}

	_applyEmission( scale ) {

		for ( let i = 0; i < this.systems.length; i ++ ) {

			const e = this.systems[ i ];
			e.emitScale = scale;
			const k = e.rateCurve ? Math.max( 0, typeof e.rateCurve === 'function' ? e.rateCurve( e.curveT ) : e.rateCurve.at( e.curveT ) ) : 1;
			if ( e.rate ) e.rate.value = e.baseRate * e.phase * k * scale;
			if ( e.burst && e.pendingRestart ) e.burst.value = Math.round( e.baseBurst * e.burstScale * scale );

		}

	}

	/**
	 * 沿路径依次出生（E11）：count 颗（× 档位发射乘子）在 duration 秒内按序号出生，第 i 颗在折线 points（[[x, y, z], …]，世界坐标）
	 * 按弧长的 i / (n − 1) 处。只支持 worldSpace 系统。再调一次会替换没放完的那一串。
	 */
	emitSweep( entry, { points, count, duration = 0 } ) {

		if ( ! entry.ps.worldSpace ) throw new Error( 'emitSweep 只支持 worldSpace 系统' );
		if ( ! Array.isArray( points ) || points.length < 1 ) throw new Error( 'emitSweep 需要 points：[[x, y, z], …]' );
		entry.sweep = { points, count, duration, t: 0, n: - 1, pos: new Vector3(), tmp: [ 0, 0, 0 ] };

	}

	/** warmup 用：每个系统发 1 颗、每个网格可见，让着色器在真渲一帧时全部编译。 */
	_warmShow() {

		this.group.visible = true;
		for ( const e of this.systems ) {

			e.ps.restart();
			e.ps.play();
			e.ps.emitter.visible = true;
			e.ps.emitter.updateMatrixWorld( true );
			e.ps.normalMatrix.getNormalMatrix( e.ps.emitter.matrixWorld );
			e.ps.spawn( 1, e.ps.emissionState, e.ps.emitter.matrixWorld );
			// 尾迹带：刚发的粒子还没有记录点（quarks 在 ps.update 里才记），批没有点就不画、管线编译不到（ENG-3-FIX 第 2 条）。
			// 记两个点（第二个挪 1 mm，不留零长度段）；_hide 后发射器不可见、批不收这些点，下次出场 restart 时清掉。
			if ( e.ps.renderMode === RenderMode.Trail ) for ( let i = 0; i < e.ps.particleNum; i ++ ) warmTrailParticle( e.ps.particles[ i ] );

		}

		for ( const m of this.meshes ) {

			m.visible = true;
			// 实例化网格 count = 0 时不画、管线不会编译（ENG-2b-FIX 第 3 条）：预热时临时画 1 份，_hide 里还原
			if ( m.isInstancedMesh && m.count === 0 ) {

				m.userData.vfxWarmCount = 0;
				m.count = 1;

			}

		}

		for ( const r of this.ribbons ) r.warm(); // 刀光带没有采样时不画：预热时画一个极小的四边形让着色器编译，_hide 里清空
		for ( const m of this.distortions ) m.userData.vfxWant = true; // 有扰动通道时一起编译（beforeRender 决定画不画）
		this.onWarm();

	}

	// ---- 子类覆写 ----
	start( /* params */ ) {}

	update( /* dt */ ) {

		return false;

	}

	/** 停止发射：持续发射、爆点表、沿路径出生、按距离发射都停（返修 6），在场粒子自然消散。 */
	stop() {

		this.stopping = true;
		for ( const e of this.systems ) {

			e.phase = 0;
			if ( e.table ) e.table.stop();
			e.sweep = null;
			e.lastPos = null;
			e.carry = 0;

		}

	}

	onTier( /* tier */ ) {}

	onHide() {}

	onWarm() {}

	dispose() {

		for ( const e of this.systems ) {

			this.director.batch.deleteSystem( e.ps );
			e.ps.emitter.removeFromParent();

		}

		for ( const m of this.meshes.concat( this.distortions ) ) {

			m.geometry.dispose();
			m.material.dispose();
			if ( m.isInstancedMesh ) m.dispose(); // 实例矩阵 / 颜色缓冲

		}

		this.group.removeFromParent();

	}

}

// ---------------------------------------------------------------------------
// VFXDirector
// ---------------------------------------------------------------------------

export class VFXDirector {

	/**
	 * @param {import('three/webgpu').WebGPURenderer} renderer 已 init() 的渲染器
	 * @param {import('three/webgpu').Scene} scene
	 * @param {import('three/webgpu').Camera} camera
	 * @param {Partial<typeof DIRECTOR_DEFAULTS> & { tier?: 'low'|'med'|'high'|'auto' }} opts
	 */
	constructor( renderer, scene, camera, opts = {} ) {

		this.renderer = renderer;
		this.scene = scene;
		this.camera = camera;
		this.o = Object.assign( {}, DIRECTOR_DEFAULTS, opts );
		const isWebGPU = !! ( renderer.backend && renderer.backend.isWebGPUBackend );
		this.backend = isWebGPU ? 'WebGPU' : 'WebGL2';
		// 冒烟 S3：WebGL2 回退能跑 instancedArray + compute + toAttribute；T4 写法读回错误、atomic 静默失败 → 预先关
		this.caps = {
			compute: true,
			atomics: isWebGPU,
			t4: isWebGPU,
			note: isWebGPU ? '' : 'compute 降级：WebGL2 回退后端已关闭 atomic 与 T4 类 compute（冒烟 S3），按 M 档上限'
		};
		this.auto = this.o.tier === 'auto';
		const tier = this.auto ? 'high' : this.o.tier;
		this.tier = tier;
		this.governor = this.auto ? new TierGovernor( { tier } ) : null;
		this.kernel = new PoolKernel( { maxActive: this.o.maxActive, globalParticles: this.o.globalParticles, tier } );
		if ( ! QUARKS_TARGETS.includes( this.o.quarksTarget ) ) throw new RangeError( 'quarksTarget 必须是 desktop / mobile：' + this.o.quarksTarget );
		this.batch = new BatchedRenderer( { target: this.o.quarksTarget } );
		this.batch.name = 'VFXDirector.quarks';
		scene.add( this.batch );
		this.root = new Group();
		this.root.name = 'VFXDirector';
		scene.add( this.root );

		this.seed = this.o.seed >>> 0;
		this.rng = new VfxRng( hashSeed( this.seed, 'director' ) );
		this.reducedFlash = !! this.o.reducedFlash;
		this.reducedMotion = !! this.o.reducedMotion;
		this.flashLimiter = new FlashLimiter();
		this.pulseGuard = new PulseGuard();
		this.chromaPulse = new ChromaPulse(); // P02 色差脉冲：值在 Director 这一处，带 ca 开关的管线渲染时读（_bindChroma）
		this._chromaRead = () => this.chromaValue();
		this.dimGuard = new DimGuard(); // E9 场景压暗：和整屏提亮同在 Director 这一处调度
		this._dimRamp = new DimRamp(); // 「显示中的压暗值」全局只有这一份；各管线渲染时只读它（_bindDim），自己不存暗度
		this._stepMode = false; // step() / advance() / setStepMode(true)：步进 / 取证模式，压暗随模拟时间走；tick() 回到实时模式（墙钟）
		// 压暗限速用的单调时间线（毫秒）：传了 opts.clock 按它走；步进时每步加 fixedStep；否则按墙钟。来源切换那一刻不计时间，
		// 所以停表、换来源都不会把一段空白算成「走过的时间」。管线的 DimRamp 也用这条时间线（来源不变，不会卡住）
		this._dimMs = 0;
		this._dimSrc = null;
		this._dimSrcLast = null;
		this._dimRead = this._dimRamp.issueReader( DIM_KEY, () => this._onPipeDimRead() ); // 管线只认 Director 签发的读值函数
		this._frameGate = new FrameGate(); // 每个呈现帧只推进一次压暗（帧键：宿主帧号 > document.timeline；opts.clock 时按时钟读数）
		this._hostFrameKey = null;
		this._ambient = new AmbientEstimate(); // 场景环境光估计（ambientLight），按场景缓存
		this._disposed = false;
		this._userMainTarget = null;
		this._pipeMainTarget = null;
		this._frameMainRT = null;
		this._wp = new Vector3();
		this._invMat = new Matrix4();
		this._dbSize = new Vector2();
		this._pipe = null;
		this.fixedStep = this.o.fixedStep;
		this.time = 0;
		this.steps = 0;
		this._acc = 0;
		this.hitStop = false;
		this.defs = new Map();
		this._free = new Map();
		this._all = [];
		this._spawnIndex = new Map();
		this._hooks = [];
		this._listeners = { hit: [], tier: [], spawn: [], reset: [] };
		this._scratch = [];
		this._ldt = { h: this.fixedStep, core: this.fixedStep, sparks: this.fixedStep, ambient: this.fixedStep };
		this._particles = 0;
		this._peakParticles = 0;
		this._coldCreates = 0;
		this._fpLog = new EffectLog(); // draw call 峰值（按档位与可见性）与寿命，按预设 id、特效组名、'*'（全部特效）各记一份
		this._fpGroups = []; // trackFootprint(groups)：[[组名, Set(预设 id)], …]
		this._fpLive = mergeFootprints( [] ); // 最近一个固定步全部特效（批去重）真会画的 draw call
		this._hitEvent = { point: new Vector3(), power: 1, index: 0, role: 'final', dir: new Vector3( 1, 0, 0 ), shake: 0, hitStop: 0, t: 0, source: '' };
		this._mrt = false; // usePipeline(pipe) 才打开（接法 c）
		this._distortion = false; // 管线带扰动通道（buildPipeline distortion: true）时才画扰动网格
		this._softOn = tier === 'high' && this.batch.profile.softParticles;
		this._cur = null;
		this._ret = true;
		this._stepBound = () => this._stepBody();
		this._updateBound = () => {

			this._ret = this._cur.update( this._ldt );

		};

		this._simBound = () => this._simulate( this._cur );
		this._syncBound = () => this._syncBatchesBody();
		// WebGL2 把尾迹批的 storage 缓冲换成 PBO 贴图（three 在着色器编译时建的 DataTexture，挂在 attribute.pbo 上），
		// quarks 的批 dispose / 扩容换缓冲都不释放它：Director 记下来，扩容时释放旧的、dispose 时全释放（ENG-3-FIX，预热编译尾迹批后 leak-director 查出）
		this._trailPbos = new Map();
		this._batchBound = () => {

			const batches = this.batch.batches;
			for ( let i = 0; i < batches.length; i ++ ) {

				const b = batches[ i ];
				b.update();
				// 尾迹带的批（WebGPUTrailBatch）没有点时 drawRange 是 0、几何体也没有顶点属性，three 照样发一次 0 个顶点的绘制
				// （Chrome 报「Draw with a vertex count of 0 is unusual」）：没有点就不画（ENG-3）
				if ( b.settings && b.settings.renderMode === RenderMode.Trail ) {

					b.visible = b.geometry.drawRange.count > 0;
					const tex = b.points && b.points.pbo, old = this._trailPbos.get( b );
					if ( old !== tex ) {

						if ( old ) old.dispose();
						if ( tex ) this._trailPbos.set( b, tex ); else this._trailPbos.delete( b );

					}

				}

			}

			this._syncBatchesBody();

		};
		this._startArgs = null;
		this._startBound = () => {

			const [ inst, params ] = this._startArgs;
			inst._show();
			inst.start( params );

		};

		this._lights = [];
		this._lightSlots = new LightSlots( this.o.lights ); // 灯位代号：抢灯后原主的 releaseLight 不会关掉新主的灯（E12）
		for ( let i = 0; i < this.o.lights; i ++ ) {

			const light = new PointLight( 0xffffff, 0, 8, 2 );
			light.name = 'VFXDirector.light' + i;
			this.root.add( light );
			this._lights.push( { light, index: i, busy: false, age: 0, peak: 0, rise: 0.03, decay: 0.3, follow: null } );

		}

		this._wallPrev = null;

		// 软粒子共用深度：一张 DepthTexture + 一个深度载体（不可见、最先画的透明物体；它的材质读共用深度节点，
		// 节点每次渲染把当前深度拷进这张贴图一次）。软粒子批走 quarks 的 depthTexture 通道读这张贴图（_syncBatches）。
		this._depthTex = new DepthTexture();
		this._depthTex.name = 'VFXDirector.softDepth';
		this._viewSig = null; // 主视图画到的渲染目标（贴图 id；深度载体每帧记一次，见 SharedViewportDepthNode）
		this._viewFrame = - 1;
		this._camPos = new Vector3();
		this._dpNow = new Vector3();
		this._dpFracs = [];
		this._dpP = new Vector3();
		this._dpMat = new Matrix4();
		this._viewChanged = false;
		const depthNode = new SharedViewportDepthNode( screenUV, null, this._depthTex );
		depthNode.vfxDirector = this;
		const cm = new MeshBasicNodeMaterial( { transparent: true, depthWrite: false } );
		cm.colorNode = vec3( 0 );
		cm.opacityNode = nodeObject( depthNode ).x.mul( 0 );
		this._depthCarrier = new Mesh( new PlaneGeometry( 0.001, 0.001 ), cm );
		this._depthCarrier.name = 'VFXDirector.softDepthCarrier';
		this._depthCarrier.renderOrder = - 1000;
		this._depthCarrier.frustumCulled = false;
		// 一直可见：软粒子关掉时节点不拷深度（med / low 每帧 0 次拷贝），但仍要记录主视图画到哪（screen / target）
		scene.add( this._depthCarrier );

	}

	// ---- 注册与池 ----

	/**
	 * def: { id, factory(director, def) → VFXInstance, priority 0..3, tierMask?, maxPool? (8), budget:{ maxParticles },
	 *        timeline?:{first,last,end}, flashes?:number[], hitstop?, preload? }
	 */
	register( def ) {

		if ( ! def || ! def.id || typeof def.factory !== 'function' ) throw new Error( 'register 需要 { id, factory }' );
		const d = Object.assign( { priority: PRIORITY.ambient, maxPool: 8, preload: 1, budget: { maxParticles: Infinity } }, def );
		this.kernel.define( { id: d.id, priority: d.priority, maxPool: d.maxPool, tierMask: d.tierMask, maxParticles: d.budget.maxParticles } );
		this.defs.set( d.id, d );
		if ( ! this._free.has( d.id ) ) this._free.set( d.id, [] );
		return d;

	}

	_create( def ) {

		// 建对象不吃特效随机流（generateUUID 用 Math.random），见文件头
		const inst = withNativeRandom( () => def.factory( this, def ) );
		this._all.push( inst );
		return inst;

	}

	preload( id, count = 1 ) {

		const def = this.defs.get( id );
		if ( ! def ) throw new Error( '未注册的特效：' + id );
		const free = this._free.get( id );
		const have = free.length + this.kernel.countOf( id );
		for ( let i = have; i < count; i ++ ) free.push( this._create( def ) );

	}

	/**
	 * 预热：每个预设至少建 preload 个实例 → 全部挂上、各发 1 颗、网格可见 → renderOnce()（调用方真渲一帧管线，
	 * 让 MRT / 软粒子等变体都编译）→ 回池。之后请 reset(seed) 再开始播放。
	 */
	async warmup( renderOnce, onProgress ) {

		// 子特效声明（def.children）在预热时一次查清：注册顺序随意，但预热前都要注册好
		for ( const def of this.defs.values() ) {

			const miss = missingChildren( def.children, ( c ) => this.defs.has( c ) );
			if ( miss.length ) throw new Error( `${ def.id } 的子特效没注册：${ miss.map( ( m ) => m.name + ' → ' + m.id ).join( '、' ) }` );

		}

		for ( const def of this.defs.values() ) this.preload( def.id, Math.max( 1, def.preload | 0 ) );
		const warmRng = new VfxRng( hashSeed( this.seed, 'warmup' ) );
		withVfxRng( warmRng, () => {

			for ( const inst of this._all ) inst._warmShow();

		} );
		this.root.updateMatrixWorld( true );
		withNativeRandom( this._batchBound );
		if ( onProgress ) onProgress( 0.2 );
		// 用调用方的真实管线渲（接法 c 有 MRT 变体）；没给就按接法 a 直接 render。
		const render = renderOnce || ( () => {

			this.beforeRender();
			this.renderer.render( this.scene, this.camera );

		} );
		await render();
		// JS 这边返回时 GPU 还在编译管线（WebGPU 实测 600–700 ms），不等的话首播那一帧卡 0.5 s 以上（审查 P1-5）：
		// 等 GPU 把提交的工作做完（WebGPU onSubmittedWorkDone；WebGL2 fence），再渲 2 帧兜住第二帧才建的资源，再等一次。
		await this._waitGpu();
		if ( onProgress ) onProgress( 0.6 );
		for ( let i = 0; i < 2; i ++ ) await render();
		await this._waitGpu();
		if ( onProgress ) onProgress( 0.9 );
		for ( const inst of this._all ) inst._hide();
		withNativeRandom( this._batchBound );
		if ( onProgress ) onProgress( 1 );

	}

	/** 等 GPU 做完已提交的工作。WebGPU：queue.onSubmittedWorkDone；WebGL2：fenceSync 轮询（不阻塞主线程）。 */
	async _waitGpu( timeoutMs = 10000 ) {

		const be = this.renderer.backend;
		if ( be && be.isWebGPUBackend && be.device ) {

			await be.device.queue.onSubmittedWorkDone();
			return;

		}

		const gl = be && be.gl;
		if ( ! gl || typeof gl.fenceSync !== 'function' ) return;
		const sync = gl.fenceSync( gl.SYNC_GPU_COMMANDS_COMPLETE, 0 );
		if ( ! sync ) return;
		gl.flush();
		const t0 = performance.now();
		try {

			while ( gl.clientWaitSync( sync, 0, 0 ) === gl.TIMEOUT_EXPIRED && performance.now() - t0 < timeoutMs ) {

				await new Promise( ( r ) => setTimeout( r, 2 ) );

			}

		} finally {

			gl.deleteSync( sync );

		}

	}

	// ---- 播放 ----

	/**
	 * params 由配方解释，Director 自己读的：
	 *   scale   —— 单次等比缩放（再乘 worldScale），尺寸、速度、力、偏移、光源距离一起缩放
	 *   follow  —— 跟随：Object3D、(out: Vector3) => void 回调或 { getPosition(out) }；没给 position 时用跟随目标的当前位置
	 * 配方常用：{ position, from, to, power, dir, floorY }。element / tint / seed / quaternion 未实现（p2-notes §2）。
	 * 满额时淘汰最旧的低优先级实例，命中类不被拒；当前档不在 tierMask 里或被拒时返回 rejected 句柄（rejected = true）。
	 */
	spawn( id, params = {} ) {

		const def = this.defs.get( id );
		if ( ! def ) throw new Error( '未注册的特效：' + id );
		if ( def.children || params.children ) {

			const miss = missingChildren( def.children, ( c ) => this.defs.has( c ), params );
			if ( miss.length ) throw new Error( `${ id } 的子特效没注册：${ miss.map( ( m ) => m.name + ' → ' + m.id ).join( '、' ) }` );

		}

		const r = this.kernel.acquire( id, this.time );
		for ( const s of r.evicted ) if ( s.instance ) this._recycle( s.instance, 'evicted' );
		if ( ! r.slot ) return REJECTED[ r.reason ];
		const free = this._free.get( id );
		let inst = free.pop();
		if ( ! inst ) {

			inst = this._create( def );
			this._coldCreates ++;

		}

		r.slot.instance = inst;
		inst.slot = r.slot;
		inst.age = 0;
		inst.stopping = false;
		const idx = this._spawnIndex.get( id ) || 0;
		this._spawnIndex.set( id, idx + 1 );
		inst.spawnIndex = idx;
		inst.rng.reset( deriveSeed( this.seed, id, idx ) );
		inst._gen ++;
		inst.handle = new VFXHandle( inst, inst._gen );
		inst.spawnScale = params.scale !== undefined ? params.scale : 1;
		inst.scale = this.o.worldScale * inst.spawnScale;
		inst.follow = params.follow || null;
		inst.group.position.set( 0, 0, 0 );
		inst._applyScale();
		if ( inst.follow ) {

			inst._followPos( inst._anchor0 );
			if ( ! params.position ) params = Object.assign( {}, params, { position: inst._anchor0.clone() } );

		}

		inst.params = params;
		this._startArgs = [ inst, params ];
		try {

			withVfxRng( inst.rng, this._startBound );

		} catch ( e ) {

			// 配方 start 报错（参数不全等）：还回槽位、不占出生序号（后面的实例随机序列不变），再把错抛给调用方
			this._startArgs = null;
			this._spawnIndex.set( id, idx );
			this._recycle( inst, 'error' );
			throw e;

		}

		this._startArgs = null;
		// 按距离发射的系统从出生位置起算（实例第一次 update 就可能已经移动了一段）
		for ( const e of inst.systems ) {

			if ( e.spacing > 0 ) {

				e.ps.emitter.updateWorldMatrix( true, false );
				e.lastPos = ( e.lastPos || new Vector3() ).setFromMatrixPosition( e.ps.emitter.matrixWorld );

			}

		}

		this._fpLog.spawn( id, this.time );
		this._emit( 'spawn', inst.handle );
		return inst.handle;

	}

	_recycle( inst, reason ) {

		const slot = inst.slot;
		if ( ! slot ) return;
		this.kernel.release( slot );
		inst.slot = null;
		if ( reason === 'end' ) this._fpLog.end( inst.def.id, inst.age ); // 寿命 = 出场后走过的固定步（预算 JSON 的 duration_ms）
		inst._hide();
		this._free.get( inst.def.id ).push( inst );
		inst.handle._finish( reason );

	}

	/** 每帧调用一次：内部按 1/60 固定步推进（dt 夹到 maxDt、欠账上限 maxDebt）。返回本帧走了几步。 */
	tick( dt ) {

		this._stepMode = false;
		if ( this.auto && this.governor ) {

			const now = ( this.o.clock || defaultClock )();
			const frameMs = this._wallPrev === null ? dt * 1000 : now - this._wallPrev;
			this._wallPrev = now;
			const change = this.governor.sample( frameMs );
			if ( change ) this.setTier( change.to, change );

		}

		this._acc = Math.min( this._acc + Math.min( Math.max( dt, 0 ), this.o.maxDt ), this.o.maxDebt );
		let n = 0;
		while ( this._acc >= this.fixedStep - 1e-9 ) {

			this._stepOnce();
			this._acc -= this.fixedStep;
			n ++;

		}

		return n;

	}

	/** 不看墙钟、按固定步走 steps 步（?t= 跳转、确定性重放用）。进入步进 / 取证模式。 */
	advance( steps ) {

		this._stepMode = true;
		for ( let i = 0; i < steps; i ++ ) this._stepOnce();

	}

	/** 走一个固定步（实验室逐帧取证用）。进入步进 / 取证模式（压暗随模拟时间走）。 */
	step() {

		this._stepMode = true;
		this._stepOnce();

	}

	/**
	 * 显式切换步进 / 取证模式（取证工具在 reset 之前调用，之后才能 resetDim({ immediate: true })）。tick() 会自动回到实时模式。
	 * 步进模式下的可见跳转（一次推进多步、seek）是开发者取证工具，不算玩家可见输出，不受单帧限速约束。
	 */
	setStepMode( on = true ) {

		this._stepMode = !! on;
		return this;

	}

	get stepMode() {

		return this._stepMode;

	}

	_stepOnce() {

		withVfxRng( this.rng, this._stepBound );

	}

	_stepBody() {

		const h = this.fixedStep;
		for ( let i = 0; i < this._hooks.length; i ++ ) this._hooks[ i ]( h, this );
		const ldt = this._ldt;
		ldt.h = h;
		ldt.core = h;
		ldt.sparks = this.hitStop ? 0 : h;
		ldt.ambient = this.hitStop ? h * this.o.ambientHitStopScale : h;

		const list = this._scratch;
		list.length = 0;
		for ( const s of this.kernel.active() ) list.push( s );
		for ( let i = 0; i < list.length; i ++ ) {

			const s = list[ i ];
			if ( ! s.active ) continue;
			const inst = s.instance;
			inst.age += h;
			if ( inst.follow ) inst._follow();
			// 配方逻辑在实例自己的随机流里跑（旁边多一个特效不改变它）
			this._cur = inst;
			withVfxRng( inst.rng, this._updateBound );
			this._cur = null;
			if ( ! this._ret ) this._recycle( inst, 'end' );

		}

		this._updateLights( h );
		this.root.updateMatrixWorld( true );
		this.camera.getWorldPosition( this._camPos ); // 烟排序用（sortEvery）

		let total = 0;
		for ( const s of this.kernel.active() ) total += s.instance.liveParticles();
		for ( const s of this.kernel.active() ) if ( s.instance.systems.length ) s.instance._applyEmission( this.kernel.emissionScale( s, s.instance.liveParticles(), total ) ); // 纯网格预设（如焦痕）不参与粒子上限
		list.length = 0;
		for ( const s of this.kernel.active() ) list.push( s );
		for ( let i = 0; i < list.length; i ++ ) {

			// 粒子系统也在实例自己的流里更新（quarks 内部 Math.random 换成实例流）
			this._cur = list[ i ].instance;
			withVfxRng( this._cur.rng, this._simBound );
			this._cur = null;

		}

		// 批更新（可能扩容缓冲区、重建几何体）与批材质同步都会建对象：不吃特效随机流
		withNativeRandom( this._batchBound );
		let live = 0;
		for ( const s of this.kernel.active() ) live += s.instance.liveParticles();
		this._particles = live;
		if ( live > this._peakParticles ) this._peakParticles = live;
		this.time += h;
		this.steps ++;
		this._noteFootprints();
		if ( this._stepMode ) {

			// 步进 / 取证（传没传 opts.clock 都一样）：压暗和其他模拟状态一样按固定步推进，和 beforeRender 调几次、外部时钟怎么走无关。
			// 实时时间线不动（回到实时模式那一帧从这里接着算，不会把暂停的这段算成走过的时间）
			this._dimSrc = 'sim';
			this._dimSrcLast = null;
			this._dimRamp.setTarget( this.dimGuard.value( this.time ) );
			this._dimRamp.advanceBy( h );

		}

	}

	_simulate( inst ) {

		const systems = inst.systems;
		const ldt = this._ldt;
		for ( let j = 0; j < systems.length; j ++ ) {

			const e = systems[ j ];
			if ( e.pendingRestart ) {

				e.ps.restart();
				e.pendingRestart = false;

			}

			// 尾迹带在 dt = 0（顿帧时的 sparks 层）不更新：quarks 每次 update 都给每颗粒子记一个点（dt = 0 也记，记满就丢最老的），
			// 顿帧时带子会被同一个点挤短（ENG-3-FIX 第 2 条）。其他系统 dt = 0 照常 update（不动，和以前一样）。
			if ( ldt[ e.layer ] > 0 || e.ps.renderMode !== RenderMode.Trail ) e.ps.update( ldt[ e.layer ] );
			if ( e.table ) {

				const n = e.table.advance( ldt[ e.layer ] );
				if ( n > 0 && e.emitScale > 0 ) this._spawnAt( e, Math.round( n * e.emitScale ), null );

			}

			if ( e.rateCurve ) e.curveT += ldt[ e.layer ];
			if ( e.sweep ) this._stepSweep( e, ldt[ e.layer ] );
			if ( e.onFloor ) this._checkFloor( inst, e );
			if ( e.eventQueue.length ) this._flushEvents( inst, e );
			if ( e.spacing > 0 && ! inst.stopping ) this._emitByDistance( inst, e, ldt[ e.layer ] );
			if ( e.sortEvery > 0 && e.ps.particleNum > 1 && this.steps % e.sortEvery === 0 ) sortBackToFront( e.ps.particles, e.ps.particleNum, this._camPos );

		}

	}

	/** 在 entry 的发射器处（pos 给了就在 pos）放 n 颗（实例随机流里调用）。 */
	/**
	 * 在 entry 的发射器处放 n 颗；pos（世界坐标）给了就放在 pos（实例随机流里调用）。
	 * 世界空间系统：出生矩阵的平移换成 pos。局部空间系统不吃出生矩阵（quarks 只在世界空间时乘它），
	 * 所以把 pos 换算到发射器局部坐标，加到这次新出生的粒子上（复核 5）。
	 */
	_spawnAt( e, n, pos ) {

		if ( n <= 0 ) return;
		const ps = e.ps;
		if ( ! ps.worldSpace ) ps.emitter.updateMatrixWorld( true );
		const m = this._dpMat.copy( ps.emitter.matrixWorld );
		if ( pos && ps.worldSpace ) m.setPosition( pos );
		ps.normalMatrix.getNormalMatrix( ps.emitter.matrixWorld );
		const before = ps.particleNum;
		ps.spawn( n, ps.emissionState, m );
		if ( pos && ! ps.worldSpace ) {

			const local = this._wp.copy( pos ).applyMatrix4( this._invMat.copy( ps.emitter.matrixWorld ).invert() );
			for ( let i = before; i < ps.particleNum; i ++ ) ps.particles[ i ].position.add( local );

		}

	}

	/** emitSweep 的逐步出生：本步时间段 [t, t + dt) 里到点的序号逐颗放在折线上（第一步含 t = 0 的那颗）。 */
	_stepSweep( e, dt ) {

		const sw = e.sweep;
		if ( sw.n < 0 ) sw.n = Math.max( 0, Math.round( sw.count * e.emitScale ) ); // 档位乘子在开始那一步定下
		const n = sw.n;
		const [ from, to ] = sweepDue( n, sw.duration, sw.t, sw.t + dt );
		for ( let i = from; i < to; i ++ ) {

			polylineAt( sw.points, n > 1 ? i / ( n - 1 ) : 0, sw.tmp );
			this._spawnAt( e, 1, sw.pos.set( sw.tmp[ 0 ], sw.tmp[ 1 ], sw.tmp[ 2 ] ) );

		}

		sw.t += dt;
		if ( to >= n ) e.sweep = null;

	}

	/** onFloor：本步新落到地面以下的粒子排进事件队列（chance 用实例流）；kill 时让它下一步死掉。 */
	_checkFloor( inst, e ) {

		const spec = e.onFloor, ps = e.ps;
		const floorY = ( spec.floorY ?? ( inst.params && inst.params.floorY ) ?? 0 );
		if ( ! ps.worldSpace ) ps.emitter.updateMatrixWorld( true );
		const bounce = spec.bounce > 0;
		for ( let i = 0; i < ps.particleNum; i ++ ) {

			const pt = ps.particles[ i ];
			if ( pt.died || ( pt.vfxLanded && ! bounce ) ) continue;
			const q = this._worldPos( ps, pt.position );
			if ( q.y > floorY ) continue;
			if ( ! pt.vfxLanded ) {

				pt.vfxLanded = true;
				if ( spec.kill ) pt.age = pt.life;
				this._queueEvent( e, 'floor', q.x, floorY, q.z );

			}

			if ( bounce ) {

				// 反弹（只有世界空间系统）：放回地面，竖直速度反向乘反弹系数，水平速度乘 friction；之后每次碰地照样弹，越弹越低直到停住
				pt.position.y = floorY;
				const v = pt.velocity;
				if ( v.y < 0 ) v.y = - v.y * spec.bounce;
				v.x *= spec.friction;
				v.z *= spec.friction;

			}

		}

	}

	/** 粒子位置 → 世界坐标（世界空间系统原样返回；局部空间系统乘发射器的世界矩阵）。返回共用的临时向量。 */
	_worldPos( ps, p ) {

		const q = this._wp.copy( p );
		return ps.worldSpace ? q : q.applyMatrix4( ps.emitter.matrixWorld );

	}

	_queueEvent( e, kind, x, y, z ) {

		const spec = kind === 'floor' ? e.onFloor : e.onDeath;
		if ( e.events[ kind ] >= spec.cap ) return;
		if ( spec.chance < 1 && Math.random() >= spec.chance ) return;
		e.events[ kind ] ++;
		e.eventQueue.push( x, y, z, kind === 'floor' ? 1 : 0 );

	}

	/** 处理事件队列：子特效（def.children）或在落点放 puff。在实例随机流里跑（子特效的 start 进它自己的流）。 */
	_flushEvents( inst, e ) {

		const q = e.eventQueue;
		const p = this._dpP;
		for ( let i = 0; i < q.length; i += 4 ) {

			const spec = q[ i + 3 ] ? e.onFloor : e.onDeath;
			p.set( q[ i ], q[ i + 1 ], q[ i + 2 ] );
			if ( spec.puff ) {

				const pe = spec.puff, before = pe.ps.particleNum;
				this._spawnAt( pe, Math.max( 1, Math.round( spec.puffCount * pe.emitScale ) ), p );
				// 扑尘速度跟着 puff 发射器相对实例尺度的缩放（quarks 用法线矩阵抵消了发射器缩放对速度的作用，起始速度只按实例尺度乘过）
				const k = spec.scaleSpeed ? pe.ps.emitter.scale.x / Math.max( 1e-6, inst.scale ) : 1;
				if ( k !== 1 ) for ( let j = before; j < pe.ps.particleNum; j ++ ) pe.ps.particles[ j ].velocity.multiplyScalar( k );

			}
			if ( spec.child ) inst.child( spec.child, { position: p.clone(), floorY: inst.params && inst.params.floorY, scale: inst.spawnScale } );

		}

		q.length = 0;

	}

	/**
	 * 按移动距离补发（addSystem 的 spacing）：在 ps.update 之后调用，新粒子按路径先后倒推年龄并沿速度前移，
	 * 所以和本步之前发出的粒子首尾相接。顿帧冻结（dt = 0）时只记位置、不发。
	 */
	_emitByDistance( inst, e, dt ) {

		const ps = e.ps;
		const now = this._dpNow.setFromMatrixPosition( ps.emitter.matrixWorld );
		if ( ! e.lastPos ) {

			e.lastPos = ( e.lastPos || new Vector3() ).copy( now );
			return;

		}

		const spacing = e.spacing * inst.scale / Math.max( 1e-3, e.emitScale );
		const d = now.distanceTo( e.lastPos );
		const fracs = this._dpFracs;
		fracs.length = 0;
		if ( e.emitScale > 0 && dt > 0 ) {

			if ( e.spacingMode === 'perStep' ) {

				const n = distanceSpawnCount( d, spacing );
				for ( let k = 1; k <= n; k ++ ) fracs.push( k / n );

			} else {

				const plan = distanceSpawnPlan( e.carry, d, spacing );
				for ( const f of plan.fracs ) fracs.push( f );
				e.carry = plan.carry;

			}

		}

		if ( fracs.length ) {

			const m = this._dpMat.copy( ps.emitter.matrixWorld );
			ps.normalMatrix.getNormalMatrix( ps.emitter.matrixWorld );
			for ( const f of fracs ) {

				const age = ( 1 - f ) * dt;
				this._dpP.lerpVectors( e.lastPos, now, f );
				m.setPosition( this._dpP );
				ps.spawn( 1, ps.emissionState, m );
				const pt = ps.particles[ ps.particleNum - 1 ];
				if ( age > 0 ) {

					pt.position.addScaledVector( pt.velocity, age * ( pt.speedModifier ?? 1 ) );
					pt.age = age;

				}

				bornBehaviors( ps, pt );

			}

		}

		e.lastPos.copy( now );

	}

	/**
	 * 渲染前每帧调用（暂停时也调）：同步 quarks 批材质（共用深度、MRT、软粒子开关）；深度载体贴到相机前。
	 * frameKey：宿主的呈现帧号（同 setFrameKey；不传就沿用上次传的 / 自动）。
	 */
	beforeRender( { frameKey } = {} ) {

		if ( frameKey !== undefined ) this.setFrameKey( frameKey );
		this._syncBatches();
		// 扰动网格：只在管线有 distortion 通道、档位不是 low 时画；倍率按减动设置
		const allowDist = this._distortion && this.tier !== 'low';
		distortionGain.value = allowDist ? ( this.reducedMotion ? DISTORTION_REDUCED_GAIN : 1 ) : 0;
		this._updateDim();
		for ( let k = 0; k < this._all.length; k ++ ) {

			// 全部池内实例（预热时实例不在活跃表里；不活跃的实例整组隐藏，这里设了也不画）
			const ds = this._all[ k ].distortions;
			for ( let i = 0; i < ds.length; i ++ ) ds[ i ].visible = allowDist && ds[ i ].userData.vfxWant;

		}

		const c = this._depthCarrier;
		if ( c ) {

			const cam = this.camera;
			cam.getWorldDirection( c.position );
			c.position.multiplyScalar( cam.near * 2 ).add( cam.position );
			c.quaternion.copy( cam.quaternion );

		}

	}

	/**
	 * 接法 c：用 post.js buildPipeline 的管线时调用 usePipeline(pipe)，特效材质挂 MRT（emissive / vfxMask）；
	 * 传 null 或不带 MRT 的管线 = 接法 a / b（默认）。请在 warmup 之前调用（切换会重编译特效材质）。
	 */
	usePipeline( pipe ) {

		const next = pipe || null;
		// 压暗：管线渲染时只读本 Director 的显示值（全局一份），自己不存暗度。旧管线保持绑定 —— 游戏还在渲它、或之后切回它，都显示同一个值
		if ( next && typeof next._bindDim === 'function' ) next._bindDim( this._dimRead );
		if ( next && typeof next._bindChroma === 'function' ) next._bindChroma( this._chromaRead ); // P02：管线开了 ca 才有这个入口
		this._pipe = next;

		this._pipeMainTarget = next && next.scenePass && next.scenePass.renderTarget ? next.scenePass.renderTarget : null;
		this._distortion = !! ( pipe && pipe.distortion );
		const on = !! ( pipe && pipe.mrt );
		if ( on === this._mrt ) return this;
		this._mrt = on;
		for ( const inst of this._all ) for ( const m of inst.meshes ) applyVfxMrt( m.material, on, this.renderer );
		for ( const inst of this._all ) for ( const m of inst.distortions ) applyVfxMrt( m.material, on, this.renderer );
		this._syncBatches();
		return this;

	}

	_syncBatches() {

		withNativeRandom( this._syncBound );

	}

	/** 深度载体在主视图渲染时调用：记下画到屏幕还是渲染目标，两者切换时下一次同步重建批材质。 */
	_noteMainView( sig ) {

		if ( this._viewSig !== null && sig !== this._viewSig ) this._viewChanged = true;
		this._viewSig = sig;

	}

	_syncBatchesBody() {

		const batches = this.batch.batches;
		const ws = this.o.worldScale;
		if ( this._viewChanged ) {

			// 主视图换了渲染目标（例如运行中从接法 a 换到 b）：重建 quarks 批材质。
			// 实测（p2-notes §5）：软粒子批材质先在接法 a 画过、再进接法 b 的 pass 时，材质参数、深度贴图内容 / 格式 / 采样数、
			// 绘制顺序都一样，画面却和直接用接法 b 不同（暖色像素 1576 vs 1962）；needsUpdate 不管用，换一个新材质就对。
			this._viewChanged = false;
			for ( let i = 0; i < batches.length; i ++ ) if ( typeof batches[ i ].rebuildMaterial === 'function' ) batches[ i ].rebuildMaterial();

		}

		const softKey = this._softOn ? ws : - 1;
		for ( let i = 0; i < batches.length; i ++ ) {

			const b = batches[ i ];
			// 软粒子批改读共用深度贴图（quarks 只在 profile 与 settings 都开软粒子时才重建材质）
			if ( typeof b.applyDepthTexture === 'function' && 'depthTexture_' in b && b.depthTexture_ !== this._depthTex ) b.applyDepthTexture( this._depthTex );
			const m = b.material;
			if ( ! m ) continue;
			// 自定义着色（K01 shade）：quarks 每次重建材质都是新对象，这里按规格键重挂 colorNode
			const shade = shadeOf( b.settings.material );
			if ( shade && m.isParticleSpriteNodeMaterial && m.userData.vfxShadeKey !== shade.key ) {

				m.colorNode = shadeColorNode( shade, { map: m.map || null, soft: !! m.softParticles, depthTexture: m.depthTexture || null, fastColorDecode: !! this.batch.profile.fastColorDecode,
					premultiplied: m.blending === CustomBlending && m.blendSrc === OneFactor } );
				m.userData.vfxShadeKey = shade.key;
				m.needsUpdate = true;

			}

			applyVfxMrt( m, this._mrt, this.renderer );
			if ( m.isParticleSpriteNodeMaterial && m.softParticles && m.userData.vfxSoftKey !== softKey ) {

				m.userData.vfxSoftKey = softKey;
				const near = b.settings.softNearFade || 0, far = b.settings.softFarFade;
				if ( this._softOn ) {

					m.softNearFade = near * ws;
					m.softInvFadeDistance = 1 / ( ( far - near ) * ws );

				} else m.softNearFade = SOFT_OFF_NEAR;

			}

		}

	}

	// ---- 配方调用的服务 ----

	/** 配方在接触帧调用：派发 hit 事件（先给实例句柄，再给全局监听）。事件对象复用，监听方要保存请自行拷贝。 */
	emitHit( inst, { point, power = 1, index = 0, role = 'final', dir = null, shake = 0, hitStop = 0 } ) {

		const e = this._hitEvent;
		e.point.copy( point );
		if ( dir ) e.dir.copy( dir );
		else e.dir.set( 0, 0, 0 ); // 没给方向就是没有方向，不沿用上一个事件的
		e.power = power;
		e.index = index;
		e.role = role;
		e.shake = this.reducedMotion ? shake * this.o.reducedMotionShake : shake;
		e.hitStop = hitStop;
		e.t = this.time;
		e.source = inst ? inst.def.id : '';
		if ( inst ) inst.handle._emit( 'hit', e );
		this._emit( 'hit', e );
		return e;

	}

	/** 局部闪光（星芒、闪光圈、瞬时光源）请求：返回放行强度 0..1（减闪封顶 0.15；1 秒内第 4 次起返回 0）。 */
	requestFlash( intensity = 1 ) {

		return this.flashLimiter.request( this.time, intensity, { reducedFlash: this.reducedFlash } );

	}

	/** 全屏弱提亮请求（Δ 为整屏 WCAG 相对亮度增量）：返回放行的 Δ（<= 0.08；减闪模式与超频返回 0）。 */
	requestPulse( delta ) {

		return this.pulseGuard.request( this.time, delta, { reducedFlash: this.reducedFlash } );

	}

	/**
	 * 色差脉冲请求（P02，受击那一下）：strength 夹到 0.6、seconds 夹到 0.15；减动模式与 low 档返回 0。返回放行的强度。
	 * 要管线开了 ca 才看得见（buildPipeline({ ca: true }) + usePipeline）；接法 a / b 读 chromaValue() 自己做。
	 */
	requestChroma( strength, seconds = 0.12 ) {

		if ( this.tier === 'low' ) return 0;
		return this.chromaPulse.request( this.time, strength, seconds, { reducedMotion: this.reducedMotion } );

	}

	/**
	 * 当前色差强度 0..0.6（按模拟时间线性衰减；顿帧期间模拟时间照走，脉冲照常播完）。
	 * low 档或减动模式下一律 0：脉冲播到一半才切档 / 开减动的，这一帧起就读到 0（setTier / setSafety 同时把在场的脉冲丢掉）。
	 */
	chromaValue() {

		return this.chromaPulse.value( this.time, chromaAllowed( this ) );

	}

	/**
	 * 场景压暗请求（E9，G6 L18）：amount 夹到 DIM_MAX = 0.35；attack / release 不足 0.4 s 时拉长到 0.4 s（每 100 ms 最多变 0.0875，
	 * 整屏全白也不到 WCAG 的 0.1 跳变，不算闪光）；hold 秒（Infinity = 常驻到 reset）。多个请求同时在场取最大值。返回放行的压暗量。
	 * 接法 c（usePipeline）由管线只压暗非特效像素；接法 a / b 读 dimValue() 自己压暗场景。
	 */
	requestDim( amount, opts = {} ) {

		return this.dimGuard.request( this.time, amount, opts );

	}

	/**
	 * 当前压暗量 0..0.35（显示值，全局只有这一份；接法 c 的管线渲染时只读它）。目标按模拟时间走（顿帧冻结时不变），显示值按限速追目标：
	 *   - 实时游玩（tick 驱动）：每个呈现帧在 beforeRender 里按墙钟推进一次（同一帧里再调不推进），100 ms 最多变 0.0875，单次最多按 0.1 s 算；
	 *     传了 opts.clock 时按这个时钟推进（可注入的时钟，算取证口径，允许 resetDim 立即归零）；
	 *   - 步进 / 取证（step / advance / setStepMode(true)，不管传没传 opts.clock）：每个固定步推进一次，随模拟时间走，同 seed 同曲线。
	 * reset、dispose、换管线都只改目标，显示值照样按限速走；只有步进 / 取证模式下的 resetDim({ immediate: true }) 能直接归零。
	 */
	dimValue() {

		return this._dimRamp.value;

	}

	/**
	 * 压暗归零。缺省只清目标（按限速回落，实时模式可用）。immediate: true 直接把显示值归零 —— 只在步进 / 取证模式（或传了 opts.clock）可用，
	 * 给离屏取证开头用；实时模式下调用会抛错（不归零），避免玩家看到一帧回亮。
	 */
	resetDim( { immediate = false } = {} ) {

		if ( immediate && ! this._stepMode && ! this.o.clock ) {

			throw new Error( 'resetDim({ immediate: true }) 只能在步进 / 取证模式下用（step / advance / setStepMode(true) 之后，或传了 opts.clock）；实时模式请用 resetDim() 按限速回落' );

		}

		this.dimGuard.reset();
		if ( immediate ) this._dimRamp.snap( 0 );
		return this;

	}

	_feedDimClock( src, now ) {

		if ( src === this._dimSrc && this._dimSrcLast !== null ) this._dimMs += Math.max( 0, now - this._dimSrcLast );
		this._dimSrc = src;
		this._dimSrcLast = now;

	}

	_stepDimRamp( maxDtS = Infinity ) {

		this._dimRamp.setTarget( this.dimGuard.value( this.time ) );
		this._dimRamp.step( this._dimMs, 'director', maxDtS );

	}

	/**
	 * 实时模式下推进压暗：墙钟（单次最多按 DIM_FRAME_DT_MAX_S 算），传了 opts.clock 时按它。每个呈现帧只推进一次（FrameGate）：
	 *   帧键优先用宿主传的帧号（setFrameKey / beforeRender({ frameKey })）；没传时用 document.timeline.currentTime
	 *   （时间线停住超过 DIM_STALE_FRAME_MS 算新帧）；两样都没有（离屏 Worker）时不去重，每次读值按墙钟差推进。opts.clock 按时钟读数去重。
	 */
	_advanceRealtimeDim() {

		const clock = this.o.clock;
		const src = clock ? 'clock' : 'wall';
		const now = clock ? clock() : defaultClock();
		if ( src !== this._dimSrc ) this._frameGate.reset();
		const host = this._hostFrameKey;
		const key = clock ? now : host !== null ? host : presentFrameKey();
		if ( ! this._frameGate.enter( key, clock ? 'clock' : host !== null ? 'host' : 'timeline', now ) ) return;
		this._feedDimClock( src, now );
		this._stepDimRamp( clock ? Infinity : DIM_FRAME_DT_MAX_S );

	}

	/** 每个呈现帧在 beforeRender 里调一次。步进模式下压暗在 step 里推进，这里不动。 */
	_updateDim() {

		if ( this._stepMode ) return;
		this._advanceRealtimeDim();

	}

	/**
	 * 管线读值时的钩子（DimRamp.issueReader 发给管线的函数先调它）。Director 释放后不再有 beforeRender，
	 * 由仍在渲染的管线读值时推进（同样每个呈现帧只推进一次，同一帧里各管线读到同一个值），目标已归 0，按限速回到 0。
	 */
	_onPipeDimRead() {

		if ( this._disposed ) this._advanceRealtimeDim();

	}

	/**
	 * 宿主传当前呈现帧的帧号（ENG-2b 第 3 条）：任何每帧不同、同一帧内不变的值（自己的帧计数、rAF 的时间戳……）。
	 * 之后压暗的「每个呈现帧只推进一次」按它去重：同一帧里 beforeRender 和各条管线读值都读到同一个值（Director 释放后管线读值也一样）。
	 * 后台标签页（时间线停住）、离屏 Worker（没有 document.timeline）里要稳定去重就传它。null = 回到自动（document.timeline，
	 * 停住超过 100 ms 视为新帧；没有时间线时不去重）。传过之后每帧都要传新值：同值视为同一帧，压暗不再推进。释放后仍可调用。
	 */
	setFrameKey( key ) {

		this._hostFrameKey = key ?? null;
		return this;

	}

	/**
	 * 场景的环境受光估计 { lum, cool }（ENG-2b 第 9 条：原来 C01 配方自己扫场景、自己缓存）：环境光 + 半球光 + 平行光 × sun，
	 * lum 已除 π（一盏灯都没有时 null，调用方回退），cool 0 暖 → 1 冷。按场景缓存：灯的颜色 / 强度改了、灯被删 / 藏、场景根上加了灯、
	 * reset()、invalidateAmbient() 时立刻重算；其余情况最多 AMBIENT_TTL_STEPS 步（0.25 s）兜底重扫一次。返回缓存对象本身，只读。
	 */
	ambientLight( sun = 0.5 ) {

		return this._ambient.get( this.scene, sun, this.steps );

	}

	/** 场景的灯改在了深层子节点上（场景根收不到事件）时，宿主可以调它让下一次 ambientLight 重算。 */
	invalidateAmbient() {

		this._ambient.invalidate();
		return this;

	}

	/**
	 * 指定主渲染目标：软粒子共用深度只在渲染它时拷。rt 可以是渲染目标，或 MAIN_CANVAS（= 'canvas'，主视图直接画到画布）；
	 * null = 恢复自动识别（有 usePipeline 的管线时取它的场景 pass 目标，没有时取每帧第一次用主相机渲染的那个目标）。
	 * 游戏先用主相机画别的视图（反射、半分辨率主视图、同尺寸副视图）再画主视图时要指定。
	 */
	setMainTarget( rt ) {

		if ( rt === undefined || rt === null ) this._userMainTarget = null;
		else if ( rt === MAIN_CANVAS || rt.isRenderTarget ) this._userMainTarget = rt;
		else throw new TypeError( 'setMainTarget：要渲染目标、MAIN_CANVAS（\'canvas\'）或 null' );
		return this;

	}

	/**
	 * 从光池借一盏灯。两种时间曲线：
	 *   - 默认：钟形（rise 线性升、之后按 decay 指数衰减；decay = Infinity 常亮，由配方 releaseLight）
	 *   - env：envelope.js 的分层包络 { delay, attack, hold, release, attackEase, releaseEase }，有限时长、到点自动归还
	 * follow 给了就每步跟随该 Vector3。
	 */
	light( { position, color = 0xffaa55, intensity = 20, rise = 0.03, decay = 0.3, distance = 8, follow = null, env = null } ) {

		const token = this._lightSlots.acquire(); // 先空闲的，全忙时抢最老的
		if ( ! token ) return null;
		const slot = this._lights[ token.index ];
		slot.token = token;
		slot.busy = true;
		slot.age = 0;
		slot.peak = intensity;
		slot.rise = Math.max( 1e-3, rise );
		slot.decay = decay;
		slot.env = env;
		slot.envEnd = env ? layerSpan( env ).end : Infinity;
		slot.follow = follow;
		slot.light.color.set( color );
		slot.light.distance = distance;
		if ( position ) slot.light.position.copy( position );
		slot.light.intensity = 0;
		return new LightHandle( slot, token );

	}

	/** 归还灯（句柄或内部灯位）。句柄的代号和灯位当前代号不符（灯已被别人抢走）时什么也不做。 */
	releaseLight( h ) {

		if ( ! h ) return;
		const slot = h instanceof LightHandle ? h.slot : h;
		const token = h instanceof LightHandle ? h.token : slot.token;
		if ( ! this._lightSlots.release( token ) ) return;
		slot.busy = false;
		slot.follow = null;
		slot.light.intensity = 0;

	}

	_updateLights( h ) {

		for ( const l of this._lights ) {

			if ( ! l.busy ) continue;
			l.age += h;
			this._lightSlots.slots[ l.index ].age = l.age;
			if ( l.follow ) l.light.position.copy( l.follow );
			if ( l.env ) {

				l.light.intensity = l.peak * envelope( l.age, l.env );
				if ( l.age > l.envEnd ) this.releaseLight( l );
				continue;

			}

			const f = l.age < l.rise ? l.age / l.rise : Math.exp( - ( l.age - l.rise ) / Math.max( 1e-3, l.decay ) );
			l.light.intensity = l.peak * f;
			if ( l.decay !== Infinity && l.age > l.rise + l.decay * 6 ) this.releaseLight( l );

		}

	}

	// ---- 档位、安全、重置 ----

	/** tier：'low' | 'med' | 'high' | 'auto'。auto 交给 governor.js（tick 里按帧耗时升降）。 */
	setTier( tier, change = null ) {

		if ( tier === 'auto' ) {

			this.auto = true;
			this.governor = new TierGovernor( { tier: this.tier } );
			this._emit( 'tier', { tier: this.tier, auto: true, change: null } );
			return;

		}

		if ( ! change ) this.auto = false;
		if ( ! ( tier in TIER_MULT ) ) throw new RangeError( 'tier 必须是 low / med / high / auto：' + tier );
		this.tier = tier;
		this.kernel.setTier( tier );
		// 不换 quarks profile、不重建批：只开关软粒子（载体隐藏 = 不拷深度；批材质淡出系数恒为 1）
		this._softOn = tier === 'high' && this.batch.profile.softParticles;
		this._syncBatches();
		for ( const inst of this._all ) {

			for ( const r of inst.ribbons ) r.setTier( tier ); // 刀光带细分段数随档位降（ENG-3）
			inst.onTier( tier );

		}
		if ( ! chromaAllowed( this ) ) this.chromaPulse.cancel(); // 色差脉冲播到一半切到 low 档：立刻停
		this._emit( 'tier', { tier, auto: this.auto, change } );

	}

	setSafety( { reducedFlash = this.reducedFlash, reducedMotion = this.reducedMotion } = {} ) {

		this.reducedFlash = !! reducedFlash;
		this.reducedMotion = !! reducedMotion;
		if ( ! chromaAllowed( this ) ) this.chromaPulse.cancel(); // 色差脉冲播到一半开了减动：立刻停

	}

	setHitStop( active ) {

		this.hitStop = !! active;

	}

	/** 全部回池、时间归零、种子重设（同 seed 重放结果相同）。 */
	reset( seed = this.seed ) {

		for ( const s of [ ...this.kernel.active() ] ) if ( s.instance ) this._recycle( s.instance, 'reset' );
		this.kernel.clear();
		this.seed = seed >>> 0;
		this.rng.reset( hashSeed( this.seed, 'director' ) );
		this._spawnIndex.clear();
		this.time = 0;
		this.steps = 0;
		this._acc = 0;
		this.hitStop = false;
		this._particles = 0;
		this._peakParticles = 0;
		this._fpLog.reset();
		this._fpLive = mergeFootprints( [] );
		this._ambient.invalidate(); // 换灯后 reset、同一步命中也不复用旧的环境光（ART-D1 第 8 版审查 P2）
		this.flashLimiter.reset();
		this.pulseGuard.reset();
		this.chromaPulse.reset();
		this.dimGuard.reset(); // 只清目标；显示值按限速回到 0（reset 不能一帧回亮）。离屏取证要立即归零用 resetDim({ immediate: true })
		for ( const l of this._lights ) this.releaseLight( l );
		withNativeRandom( this._batchBound );
		this._emit( 'reset', this.seed );

	}

	// ---- 事件 ----

	on( type, cb ) {

		( this._listeners[ type ] || ( this._listeners[ type ] = [] ) ).push( cb );
		return () => {

			const list = this._listeners[ type ];
			const i = list.indexOf( cb );
			if ( i >= 0 ) list.splice( i, 1 );

		};

	}

	_emit( type, payload ) {

		const list = this._listeners[ type ];
		if ( list ) for ( let i = 0; i < list.length; i ++ ) list[ i ]( payload );

	}

	/** 每个固定步开头调用 fn(h, director)（在 rng_vfx 里执行）：示范脚本、打击感消费端放这里，和特效同步走。 */
	onStep( fn ) {

		this._hooks.push( fn );
		return () => {

			const i = this._hooks.indexOf( fn );
			if ( i >= 0 ) this._hooks.splice( i, 1 );

		};

	}

	// ---- 读数与释放 ----

	stats() {

		const k = this.kernel;
		return {
			activeInstances: k.activeCount,
			particles: this._particles,
			peakParticles: this._peakParticles,
			batches: this.batch.batches.length,
			overflow: k.stats.overflow,
			rejected: k.stats.rejected,
			rejectedByTier: k.stats.rejectedByTier,
			evicted: k.stats.evicted,
			coldCreates: this._coldCreates,
			flashes1s: this.flashLimiter.count( this.time ),
			flashesDenied: this.flashLimiter.stats.denied,
			lightsBusy: this._lights.filter( ( l ) => l.busy ).length,
			tier: this.tier,
			auto: this.auto,
			backend: this.backend,
			time: this.time,
			steps: this.steps
		};

	}

	/** 某预设一个实例的结构实读（预算 JSON 用）：发射器数、网格数、所在 quarks 批数、draw call = 网格 + 批。 */
	/**
	 * 层清单（E8）：{ id, layers（def.layerList 补默认值并冻结）, children（def.children）, strips, lint（lintLayers + lintStrips 结果） }；没注册返回 null。
	 * def.layerLint：{ grounded, dark, fragment }。fragment = 只作为子特效出现的碎片（焦痕、余烬），只查逐层规则（烟尘不加法、HDR 瞬时），
	 * 不查层数、起始档、暗层 —— 这些按整个特效（父预设）算。
	 * strips（ENG-3）：这个预设实例里的条带（按已建的实例实读，见 strips(id)）；每条都要被某层的 parts 认领，否则 lint 报 STRIP_UNLISTED。
	 */
	layerManifest( id ) {

		const def = this.defs.get( id );
		if ( ! def ) return null;
		const layers = normalizeLayers( def.layerList );
		const o = def.layerLint || {};
		const opts = o.fragment
			? { grounded: false, dark: false, limits: Object.assign( {}, LINT_LIMITS, { minLayers: 0, minStartTiers: 0 } ) }
			: { grounded: !! o.grounded, dark: o.dark ?? true };
		const strips = this.strips( id ) || [];
		return { id, layers, children: Object.assign( {}, def.children ), strips, lint: lintLayers( layers, opts ).concat( lintStrips( layers, strips ) ) };

	}

	/**
	 * 某预设的条带（ENG-3，按已建的实例实读；还没建实例返回 null）：
	 *   刀光带 { name, kind: 'ribbon', capacity, life, subdivisions: { high, med, low } } · 尾迹带 { name, kind: 'trail', segments }
	 * name 是部件名（配方存放它的属性名，_partNames），层清单的 parts 用同一个名字认领。
	 */
	strips( id ) {

		const inst = this._all.find( ( i ) => i.def.id === id );
		if ( ! inst ) return null;
		const names = this._partNames( inst );
		const out = [];
		for ( const r of inst.ribbons ) out.push( { name: names.get( r.mesh ), kind: 'ribbon', capacity: r.ring.capacity, life: r.life, subdivisions: ribbonTiers( r ) } );
		for ( const e of inst.systems ) if ( e.ps.renderMode === RenderMode.Trail ) out.push( { name: names.get( e ), kind: 'trail', segments: trailSegments( e.ps ) } );
		return out;

	}

	/** 实例的足迹描述（drawCallFootprint 的输入）：网格（含扰动网格）自己和上级一路可见到实例组（与 renderUnits 同一判据）、几何体画不画；系统所在批、发射器可见、在场粒子。 */
	_fpDesc( inst ) {

		const meshes = [];
		for ( const m of inst.meshes ) meshes.push( { visible: visibleUpTo( m, inst.group ), drawn: drawnOf( m ) } );
		for ( const m of inst.distortions ) meshes.push( { visible: visibleUpTo( m, inst.group ), drawn: drawnOf( m ) } );
		const systems = [];
		for ( const e of inst.systems ) systems.push( { batch: this.batch.systemToBatchIndex.get( e.ps ), visible: e.ps.emitter.visible, particles: e.ps.particleNum } );
		return { active: !! inst.slot && inst.group.visible, meshes, systems };

	}

	/** 每个固定步末尾：按预设、按特效组（trackFootprint）、按全部特效记 draw call 峰值（这一步真会画的网格 + 有在场粒子的批）。 */
	_noteFootprints() {

		const all = [];
		for ( const s of this.kernel.active() ) {

			const inst = s.instance;
			if ( ! inst ) continue;
			const f = drawCallFootprint( this._fpDesc( inst ) );
			all.push( [ inst.def.id, f ] );
			this._fpLog.frame( inst.def.id, f, this.tier, this.time ); // 同一预设几个实例同时在场：EffectLog 记的是其中最大的那个

		}

		for ( const [ name, ids ] of this._fpGroups ) this._fpLog.frame( name, mergeFootprints( all.filter( ( a ) => ids.has( a[ 0 ] ) ).map( ( a ) => a[ 1 ] ) ), this.tier, this.time );
		this._fpLive = mergeFootprints( all.map( ( a ) => a[ 1 ] ) );
		this._fpLog.frame( '*', this._fpLive, this.tier, this.time );

	}

	/**
	 * 最近一个固定步全部特效真会画的 draw call（{ drawCalls, liveMeshes, liveBatches }，批去重）。
	 * 渲染完读 renderer.info.render.drawCalls 减去它，就是这一帧特效以外的绘制（场景、后处理全屏绘制、深度载体等）。
	 */
	footprintLive() {

		const f = this._fpLive;
		return { drawCalls: f.drawCalls, liveMeshes: f.liveMeshes, liveBatches: f.liveBatches };

	}

	/**
	 * 登记特效组（预算 JSON 里一个特效 = 几个预设，例如 D1-impact = impact + scorch + embers）：{ 组名: [预设 id, …] }。
	 * 之后每个固定步按组记 draw call 峰值（组内同一个批只算一次），footprintGroup(组名) 读。reset 只清读数，不清组。
	 */
	trackFootprint( groups ) {

		this._fpGroups = Object.entries( groups ).map( ( [ name, ids ] ) => [ name, new Set( ids ) ] );
		return this;

	}

	/** 特效组的足迹：{ drawCalls（reset 以来的峰值）, drawCallsTier, drawCallsAt, drawCallsMax（本档会出的各预设一个实例的结构上限，批去重） }；'*' = 全部特效。 */
	footprintGroup( name ) {

		const log = this._fpLog.get( name );
		const g = this._fpGroups.find( ( x ) => x[ 0 ] === name );
		let meshes = 0;
		const batches = new Set();
		for ( const id of g ? g[ 1 ] : this.defs.keys() ) {

			const def = this.defs.get( id );
			if ( def && def.tierMask && ! def.tierMask.includes( this.tier ) ) continue; // 本档不出的预设不算进结构上限
			const inst = this._all.find( ( i ) => i.def.id === id );
			if ( ! inst ) continue;
			const f = drawCallFootprint( Object.assign( this._fpDesc( inst ), { active: true } ) );
			meshes += f.meshes;
			for ( const e of inst.systems ) {

				const k = this.batch.systemToBatchIndex.get( e.ps );
				if ( k !== undefined ) batches.add( k );

			}

		}

		return { drawCalls: log ? log.drawCalls : 0, drawCallsTier: log ? log.tier : null, drawCallsAt: log ? log.drawCallsAt : null, drawCallsMax: meshes + batches.size };

	}

	/**
	 * 某预设的足迹（预算 JSON 用）：
	 *   emitters / meshes / batches —— 一个实例的结构（发射器数、网格数含扰动网格、所在 quarks 批数）；drawCallsMax = 网格 + 批（结构上限）
	 *   drawCalls —— reset 以来实际画出的峰值：每个固定步只数真会画的网格（配方按档位、阶段关掉的不算）与有在场粒子的批，
	 *                同时在场的几个实例取最大的那个（drawCallsTier / drawCallsAt：峰值时的档位与模拟时刻）；drawCallsLive —— 这一步的值
	 *   lifeS / ends —— 正常回收的实例里最长的寿命（spawn 到 update 返回 false，秒）与回收次数
	 * 整帧 renderer.info.render.drawCalls 另含场景物体、后处理全屏绘制、深度载体；几个特效共用一个批时整帧只画一次（mergeFootprints）。
	 */
	footprint( id ) {

		const list = this._all.filter( ( i ) => i.def.id === id );
		if ( ! list.length ) return null;
		const inst = list[ 0 ];
		const s = drawCallFootprint( Object.assign( this._fpDesc( inst ), { active: true } ) );
		let liveNow = 0;
		for ( const i of list ) if ( i.slot ) liveNow = Math.max( liveNow, drawCallFootprint( this._fpDesc( i ) ).drawCalls );
		const log = this._fpLog.get( id );
		return {
			emitters: inst.systems.length, meshes: s.meshes, batches: s.batches, drawCallsMax: s.drawCallsMax,
			drawCalls: log ? log.drawCalls : 0, drawCallsTier: log ? log.tier : null, drawCallsAt: log ? log.drawCallsAt : null, drawCallsLive: liveNow,
			lifeS: log ? log.maxLifeS : 0, ends: log ? log.ends : 0, spawns: log ? log.spawns : 0
		};

	}

	/** 实例里网格 / 系统条目 → 名字（配方把它们存在哪个属性上，例如 impact.sparks；焦痕的 layers.char 记成 char）。 */
	_partNames( inst ) {

		if ( inst._partNameMap ) return inst._partNameMap;
		const map = new Map();
		const parts = new Set( [ ...inst.meshes, ...inst.distortions, ...inst.systems ] );
		const skip = new Set( [ 'director', 'def', 'group', 'systems', 'meshes', 'distortions', 'rng', 'handle', 'slot', 'follow', 'params' ] );
		for ( const key of Object.keys( inst ) ) {

			if ( skip.has( key ) || key.startsWith( '_' ) ) continue;
			const v = partOf( inst[ key ] );
			if ( ! v || typeof v !== 'object' ) continue;
			if ( parts.has( v ) ) {

				if ( ! map.has( v ) ) map.set( v, key );

			} else if ( Object.getPrototypeOf( v ) === Object.prototype ) {

				for ( const k2 of Object.keys( v ) ) {

					const w = partOf( v[ k2 ] );
					if ( parts.has( w ) && ! map.has( w ) ) map.set( w, k2 );

				}

			}

		}

		inst.meshes.forEach( ( m, i ) => map.has( m ) || map.set( m, 'mesh' + i ) );
		inst.distortions.forEach( ( m, i ) => map.has( m ) || map.set( m, 'distortion' + i ) );
		inst.systems.forEach( ( e, i ) => map.has( e ) || map.set( e, 'system' + i ) );
		inst._partNameMap = map;
		return map;

	}

	/**
	 * 某预设的组成（预算 JSON 的 particles_note 用，按配方实读）：{ id, tierMask, systems: [{ name, baseBurst, baseRate, spacing, bursts }], meshes: [名字] }。
	 * 发射参数是配方写的 high 档基数（med / low 由 Director 乘发射乘子）。
	 */
	parts( id ) {

		const def = this.defs.get( id );
		const inst = this._all.find( ( i ) => i.def.id === id );
		if ( ! def || ! inst ) return null;
		const names = this._partNames( inst );
		return {
			id,
			tierMask: def.tierMask ? [ ...def.tierMask ] : null,
			systems: inst.systems.map( ( e ) => {

				const s = { name: names.get( e ), baseBurst: e.baseBurst || 0, baseRate: e.baseRate || 0, spacing: e.spacing || 0,
					bursts: e.table && e.table.table ? e.table.table.length : 0 };
				if ( e.ps.renderMode === RenderMode.Trail ) s.trail = trailSegments( e.ps ); // 尾迹带：每颗粒子的带长（段数，ENG-3）
				return s;

			} ),
			meshes: inst.meshes.concat( inst.distortions ).map( ( m ) => names.get( m ) ),
			ribbons: inst.ribbons.map( ( r ) => names.get( r.mesh ) ) // 刀光带（也在 meshes 里，ENG-3）
		};

	}

	/**
	 * 某预设实际用到的贴图（预算 JSON 的 texture_kb 用）：网格材质、quarks 源材质与它所在批的材质，沿节点图找 TextureNode 与 map；
	 * 深度贴图、渲染目标不算。返回 [{ key（textures.js 的缓存键，存在 texture.name 里；没有就用 uuid）, kb }]，按贴图去重。
	 */
	textures( id ) {

		const inst = this._all.find( ( i ) => i.def.id === id );
		if ( ! inst ) return null;
		const mats = [];
		for ( const m of inst.meshes.concat( inst.distortions ) ) mats.push( ...[ m.material ].flat() );
		for ( const e of inst.systems ) {

			if ( e.ps.material ) mats.push( e.ps.material );
			const k = this.batch.systemToBatchIndex.get( e.ps );
			const b = k !== undefined ? this.batch.batches[ k ] : null;
			if ( b && b.material ) mats.push( b.material );

		}

		const found = new Map();
		for ( const m of mats ) collectTextures( m, found );
		return [ ...found.values() ].map( ( t ) => ( { key: t.name || t.uuid, kb: textureKB( t ) } ) );

	}

	/**
	 * 这一帧真会画的特效绘制单元（overdraw 诊断模式用，overdraw.js）：
	 *   { kind: 'mesh', object, materials, defs: [预设 id], name } —— 在场实例里自己和上级都可见的网格（含扰动网格）
	 *   { kind: 'batch', object, materials, defs: [预设 id…], name, systems: [名字…] } —— 至少有一个可见、有在场粒子的系统的 quarks 批（一个批一次绘制）
	 * idle = true 时把整组可见的池内实例也算上（预热时实例不在活跃表里）。
	 */
	renderUnits( { idle = false } = {} ) {

		const units = [];
		const batchUnits = new Map();
		const insts = idle ? this._all : [ ...this.kernel.active() ].map( ( s ) => s.instance ).filter( Boolean );
		for ( const inst of insts ) {

			if ( ! inst.group.visible || ! this.root.visible ) continue;
			const names = this._partNames( inst );
			for ( const m of inst.meshes.concat( inst.distortions ) ) {

				if ( ! visibleUpTo( m, inst.group ) || ! drawnOf( m ) ) continue;
				units.push( { kind: 'mesh', object: m, materials: [ m.material ].flat(), defs: [ inst.def.id ], name: inst.def.id + '.' + names.get( m ) } );

			}

			for ( const e of inst.systems ) {

				if ( ! e.ps.emitter.visible || ! ( e.ps.particleNum > 0 ) ) continue;
				const k = this.batch.systemToBatchIndex.get( e.ps );
				const b = k !== undefined ? this.batch.batches[ k ] : null;
				if ( ! b || ! b.visible || ! b.material ) continue;
				let u = batchUnits.get( k );
				if ( ! u ) {

					u = { kind: 'batch', object: b, materials: [ b.material ], defs: [], name: '', systems: [], batch: k };
					batchUnits.set( k, u );
					units.push( u );

				}

				if ( ! u.defs.includes( inst.def.id ) ) u.defs.push( inst.def.id );
				u.systems.push( inst.def.id + '.' + names.get( e ) );

			}

		}

		for ( const u of batchUnits.values() ) u.name = `batch${u.batch}[${u.systems.join( ', ' )}]`;
		return units;

	}

	/**
	 * 释放：全部实例的几何体与材质、quarks 批（几何体 + 材质；WebGL2 尾迹批的 PBO 贴图）、光池、深度载体与共用深度贴图。
	 * textures.js 的程序化贴图是模块级缓存、多个 Director 共用，不在这里释放（同参数再建会复用，不会越建越多）。
	 */
	dispose() {

		this.reset();
		// 管线还归游戏：它们仍读本 Director 的压暗值（目标已归 0），由管线读值时按墙钟推进回到 0（不卡在暗、不一帧跳亮）
		this._disposed = true;
		this._pipe = null;
		const pbos = new Set( this._trailPbos.values() );
		for ( const b of this.batch.batches ) if ( b.points && b.points.pbo ) pbos.add( b.points.pbo );
		for ( const inst of this._all ) inst.dispose();
		this._all.length = 0;
		this.batch.dispose();
		for ( const t of pbos ) t.dispose();
		this._trailPbos.clear();
		this.batch.removeFromParent();
		for ( const l of this._lights ) {

			l.light.removeFromParent();
			l.light.dispose();

		}

		const c = this._depthCarrier;
		c.geometry.dispose();
		c.material.dispose();
		c.removeFromParent();
		this._depthTex.dispose();
		this._ambient.dispose();
		this.root.removeFromParent();

	}

}

/** 网格这一帧画不画：几何体 drawRange.count 为 0、实例化网格 count 为 0 时一个图元都不画。 */
/** 部件查找用：刀光带对象（BladeRibbon）换成它的网格（实例里登记的是网格）。 */
function partOf( v ) {

	return v && v.isBladeRibbon ? v.mesh : v;

}

/** 刀光带三档的细分段数。 */
function ribbonTiers( r ) {

	return { high: subdivisionsFor( r.spec, 'high' ), med: subdivisionsFor( r.spec, 'med' ), low: subdivisionsFor( r.spec, 'low' ) };

}

/** 预热用：给尾迹粒子记两个点（第二个沿 x 挪 1 mm），让尾迹批在预热那一帧有东西画。 */
function warmTrailParticle( p ) {

	if ( ! p || ! p.previous || typeof p.update !== 'function' ) return;
	p.update();
	p.position.x += 1e-3;
	p.update();
	p.position.x -= 1e-3;

}

/** quarks 尾迹系统每颗粒子的带长（段数）：K01 trailSystem 记在 ps.vfxTrail，自己建的读 startLength 常数。 */
function trailSegments( ps ) {

	if ( ps.vfxTrail ) return ps.vfxTrail.segments;
	const g = ps.rendererEmitterSettings && ps.rendererEmitterSettings.startLength;
	return g && 'value' in g ? g.value : null;

}

function drawnOf( m ) {

	if ( m.isInstancedMesh && m.count === 0 ) return false;
	const g = m.geometry;
	return ! ( g && g.drawRange && g.drawRange.count === 0 );

}

/**
 * 补发的粒子（按距离发射，在 ps.update 之后放进去）出生那一帧补跑一次行为：按补发时倒推的实际年龄（pt.age = (1 − f) × dt，
 * 调用前已写好）算 —— 颜色曲线、尺寸曲线、shade 的寿命都是这个年龄的值，和下一步 ps.update 接得上；delta = 0（力、阻尼、湍流、
 * 自转这一帧不再积分：位置已按初速倒推前移）。原来没跑，状态停在 startColor / startSize（p2-notes §8.9 第 14 条）。
 * ENG-2b 曾按 0 岁跑并把颜色写 0，审查指出没有颜色曲线的系统会一直看不见、shade 的年龄失真（ENG-2b-FIX 改回按实际年龄、不清颜色）。
 * 配方要出生那一帧透明，写在自己的颜色曲线里（起点的 rgb 与 alpha 都给 0）。
 */
function bornBehaviors( ps, pt ) {

	for ( let j = 0; j < ps.behaviors.length; j ++ ) ps.behaviors[ j ].update( pt, 0 );

}

/** 沿材质的节点图（*Node 属性与子节点）和 map 找贴图，放进 found（uuid → texture）。深度贴图、渲染目标不算。 */
function collectTextures( material, found ) {

	const seen = new Set();
	const take = ( t ) => {

		if ( t && t.isTexture && ! t.isDepthTexture && ! t.isRenderTargetTexture && t.image && t.image.width ) found.set( t.uuid, t );

	};

	const walk = ( node ) => {

		if ( ! node || ! node.isNode || seen.has( node ) || seen.size > 20000 ) return;
		seen.add( node );
		if ( node.isTextureNode ) take( node.value );
		if ( typeof node.getChildren === 'function' ) for ( const c of node.getChildren() ) walk( c );

	};

	take( material.map );
	for ( const key of Object.getOwnPropertyNames( material ) ) {

		const v = material[ key ];
		if ( v && v.isNode ) walk( v );

	}

}

/** 小工具：sRGB 十六进制颜色 → 线性 Color（给 TSL uniform 用）。 */
export function linearColor( hex ) {

	return new Color( hex );

}
