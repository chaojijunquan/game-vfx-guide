// director.js —— VFXDirector：所有特效从 spawn(id, params) 进，所有玩法反应挂在 hit 事件上
//
// 公开接口（设计书 source-notes/skill-content-plan.md §3.1）：
//   register(def) · preload(id, count) · warmup(renderOnce) · spawn(id, params) → VFXHandle · tick(dt)
//   setTier(tier) · setSafety({ reducedFlash, reducedMotion }) · stats() · dispose()
// 另有：advance(steps)（按固定步重放，?t= 跳转用）· reset(seed) · on(type, cb) · onStep(fn) · setHitStop(bool) · beforeRender()
//       usePipeline(pipe)（接法 c 打开 MRT）· footprint(id)（实例结构实读：发射器、网格、批）
//
// 关键约定：
//   - 固定步长 1/60；tick(dt) 里 dt 夹到 <= 0.05 s、欠账上限 0.25 s；只有这一层累加器（调用方不要再套一层）。
//   - 随机流：每次 spawn 的实例种子 = deriveSeed(系统种子, 预设 id, 出生序号)；实例的 start / update 和它自己的粒子系统更新
//     都在这条流里跑（three.quarks 内部的 Math.random 也被换成它），所以一个实例的随机结果不受旁边别的特效影响
//     （全局粒子上限触顶时除外，见 rng.js）。onStep 钩子在 Director 自己的流里跑。同 seed、同后端、同 dt 序列 → 同结果。
//   - 建对象（冷建实例、quarks 批扩容、批材质重建）一律在 withNativeRandom 里：three 的 generateUUID 会调 Math.random，
//     不隔开就会让「池不够要冷建」的首轮和「池已备好」的重放吃掉不同个数的随机数（审查 P0-3）。
//   - 打击感边界：Director 只发 hit 事件 {point, power, index, role, dir, shake, hitStop, t}（结构借自 rollshade，自写，
//     不依赖它），shake / hitStop 是建议值；顿帧与震屏的时序、执行归 game-hit-feel 技能。减动模式下 shake × 0.25。
//   - 顿帧期间的特效时钟分层（§0.2）：core 层按真实时间、sparks 层冻结、ambient 层 × 0.05。调用方用 setHitStop(true/false) 告知。
//   - 对象池：回收时发射器留在场景里，visible = false + pause()（冒烟 S8：移出场景一帧就会自毁）。
//   - three.quarks 没有粒子上限（maxParticle 是死参数）：由 PoolKernel 按 tier 乘子与 maxParticles 封顶。
//   - 接法：默认特效材质不挂 MRT，游戏直接 renderer.render 或用自己的后处理都能完整显示；用 post.js 的 buildPipeline 时
//     调 usePipeline(pipe)，才给特效材质挂 vfxMrtNode（emissive / vfxMask），见 post.js 文件头「三种接法」。
//   - 软粒子深度：所有软粒子批共用一张 DepthTexture（quarks 的 depthTexture 通道），由一个不可见的「深度载体」网格
//     （renderOrder -1000，最先画的透明物体）每次渲染拷贝一次；不再让每个批各自 viewportDepthTexture ——
//     那样每个批每帧拷一次全屏深度，而且每换一个渲染目标就多克隆一张贴图、永不释放（审查 P0-2）。
//     载体同时是 WebGL2 的「替死」物体（冒烟 S5：WebGL2 每帧第一个读深度拷贝的物体会读错）。
//   - setTier 不重建 quarks 批、不换 profile：只改发射乘子；med / low 关软粒子 = 载体隐藏（不拷深度）+ 批材质的
//     softNearFade 设成极小值（淡出系数恒为 1）。切档不重编译着色器、不分配贴图。
//   - 尺度：worldScale（Director 级，游戏单位换算）× spawn 的 scale（单次等比缩放）= 实例的 scale。粒子系统由基类处理
//     （发射器缩放、起始速度、ApplyForce、TurbulenceField），网格尺寸、偏移、光源距离与强度由配方乘 this.scale（p2-notes §6）。
//   - 回退后端（WebGL2）：按 renderer.backend.isWebGPUBackend 预先关掉 atomic 与 T4 类 compute（冒烟 S3：atomic 静默失败）。
//   - 光源固定数量（光池），不在运行时增删灯（增删会触发着色器重编译）。
import { Group, Mesh, PlaneGeometry, MeshBasicNodeMaterial, PointLight, Vector3, Color, DepthTexture } from 'three/webgpu';
import { vec3, screenUV, nodeObject, ViewportDepthTextureNode } from 'three/tsl';
import { BatchedRenderer } from 'three.quarks/webgpu';
import { PoolKernel, FlashLimiter, PulseGuard, TIER_MULT, PRIORITY } from './director-core.js';
import { VfxRng, deriveSeed, hashSeed, withVfxRng, withNativeRandom } from './rng.js';
import { envelope, layerSpan } from './envelope.js';
import { TierGovernor } from './governor.js';
import { vfxMrtNode, markVfxMaterial, applyVfxMrt } from './post.js';

export { PRIORITY, TIER_MULT };

/**
 * quarks 性能 profile 在创建时定一次（opts.quarksTarget：'desktop' 默认 / 'mobile'），之后不再换：
 * 换 profile 会重建全部批与材质（重编译着色器、旧材质的深度贴图不释放）。软粒子按档开关见 setTier。
 */
export const QUARKS_TARGETS = Object.freeze( [ 'desktop', 'mobile' ] );
const SOFT_OFF_NEAR = - 1e6; // 关软粒子时的 softNearFade：淡出系数 saturate((场景深度 - near - 粒子深度) / 淡出距离) 恒为 1

/** 软粒子共用深度：不管画到哪个渲染目标，都拷进同一张 DepthTexture（父类按渲染目标各克隆一张、永不释放）。 */
class SharedViewportDepthNode extends ViewportDepthTextureNode {

	getTextureForReference() {

		return this.defaultFramebuffer;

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
	 */
	addSystem( ps, { layer = 'ambient', baseRate = 0, baseBurst = 0 } = {} ) {

		const entry = {
			ps, layer, baseRate, baseBurst,
			rate: baseRate > 0 ? ps.emissionOverTime : null,
			burst: baseBurst > 0 && ps.emissionBursts.length ? ps.emissionBursts[ 0 ].count : null,
			phase: 0, burstScale: 1, pendingRestart: false
		};
		if ( entry.rate ) entry.rate.value = 0;
		if ( entry.burst ) entry.burst.value = 0;
		ps.emitter.visible = false;
		ps.pause();
		this.group.add( ps.emitter );
		this.director.batch.addSystem( ps );
		this.systems.push( entry );
		return entry;

	}

	/** 登记一个网格（核心、光晕、地面环……）；weight 是写进 emissive MRT 的倍率（0 = 不进 bloom）。 */
	addMesh( mesh, weight = 1 ) {

		markVfxMaterial( mesh.material, weight );
		applyVfxMrt( mesh.material, this.director._mrt );
		mesh.visible = false;
		mesh.frustumCulled = false;
		this.group.add( mesh );
		this.meshes.push( mesh );
		return mesh;

	}

	/** 下一步重启该系统：清掉在场粒子并按当前档位乘子发出 baseBurst × burstScale 颗。 */
	fire( entry, burstScale = 1 ) {

		entry.burstScale = burstScale;
		entry.pendingRestart = true;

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

	/** 跟随目标的当前位置写进 out（Object3D / (out) => void 回调 / { getPosition(out) }）。 */
	_followPos( out ) {

		const f = this.follow;
		if ( f.isObject3D ) f.getWorldPosition( out );
		else if ( typeof f === 'function' ) f( out );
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
			if ( e.rate ) e.rate.value = 0;
			if ( e.burst ) e.burst.value = 0;

		}

		for ( const m of this.meshes ) m.visible = false;

	}

	_hide() {

		this.group.visible = false;
		for ( const e of this.systems ) {

			e.ps.pause();
			e.ps.emitter.visible = false;
			e.phase = 0;
			e.pendingRestart = false;

		}

		for ( const m of this.meshes ) m.visible = false;
		this.onHide();

	}

	_applyEmission( scale ) {

		for ( let i = 0; i < this.systems.length; i ++ ) {

			const e = this.systems[ i ];
			if ( e.rate ) e.rate.value = e.baseRate * e.phase * scale;
			if ( e.burst && e.pendingRestart ) e.burst.value = Math.round( e.baseBurst * e.burstScale * scale );

		}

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

		}

		for ( const m of this.meshes ) m.visible = true;
		this.onWarm();

	}

	// ---- 子类覆写 ----
	start( /* params */ ) {}

	update( /* dt */ ) {

		return false;

	}

	stop() {

		this.stopping = true;
		for ( const e of this.systems ) e.phase = 0;

	}

	onTier( /* tier */ ) {}

	onHide() {}

	onWarm() {}

	dispose() {

		for ( const e of this.systems ) {

			this.director.batch.deleteSystem( e.ps );
			e.ps.emitter.removeFromParent();

		}

		for ( const m of this.meshes ) {

			m.geometry.dispose();
			m.material.dispose();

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
		this._hitEvent = { point: new Vector3(), power: 1, index: 0, role: 'final', dir: new Vector3( 1, 0, 0 ), shake: 0, hitStop: 0, t: 0, source: '' };
		this._mrt = false; // usePipeline(pipe) 才打开（接法 c）
		this._softOn = tier === 'high' && this.batch.profile.softParticles;
		this._cur = null;
		this._ret = true;
		this._stepBound = () => this._stepBody();
		this._updateBound = () => {

			this._ret = this._cur.update( this._ldt );

		};

		this._simBound = () => this._simulate( this._cur );
		this._syncBound = () => this._syncBatchesBody();
		this._batchBound = () => {

			for ( let i = 0; i < this.batch.batches.length; i ++ ) this.batch.batches[ i ].update();
			this._syncBatchesBody();

		};
		this._startArgs = null;
		this._startBound = () => {

			const [ inst, params ] = this._startArgs;
			inst._show();
			inst.start( params );

		};

		this._lights = [];
		for ( let i = 0; i < this.o.lights; i ++ ) {

			const light = new PointLight( 0xffffff, 0, 8, 2 );
			light.name = 'VFXDirector.light' + i;
			this.root.add( light );
			this._lights.push( { light, busy: false, age: 0, peak: 0, rise: 0.03, decay: 0.3, follow: null } );

		}

		// 软粒子共用深度：一张 DepthTexture + 一个深度载体（不可见、最先画的透明物体；它的材质读共用深度节点，
		// 节点每次渲染把当前深度拷进这张贴图一次）。软粒子批走 quarks 的 depthTexture 通道读这张贴图（_syncBatches）。
		this._depthTex = new DepthTexture();
		this._depthTex.name = 'VFXDirector.softDepth';
		const depthNode = new SharedViewportDepthNode( screenUV, null, this._depthTex );
		const cm = new MeshBasicNodeMaterial( { transparent: true, depthWrite: false } );
		cm.colorNode = vec3( 0 );
		cm.opacityNode = nodeObject( depthNode ).x.mul( 0 );
		this._depthCarrier = new Mesh( new PlaneGeometry( 0.001, 0.001 ), cm );
		this._depthCarrier.name = 'VFXDirector.softDepthCarrier';
		this._depthCarrier.renderOrder = - 1000;
		this._depthCarrier.frustumCulled = false;
		this._depthCarrier.visible = this._softOn;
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

		this._startArgs = [ inst, params ];
		withVfxRng( inst.rng, this._startBound );
		this._startArgs = null;
		this._emit( 'spawn', inst.handle );
		return inst.handle;

	}

	_recycle( inst, reason ) {

		const slot = inst.slot;
		if ( ! slot ) return;
		this.kernel.release( slot );
		inst.slot = null;
		inst._hide();
		this._free.get( inst.def.id ).push( inst );
		inst.handle._finish( reason );

	}

	/** 每帧调用一次：内部按 1/60 固定步推进（dt 夹到 maxDt、欠账上限 maxDebt）。返回本帧走了几步。 */
	tick( dt ) {

		if ( this.auto && this.governor ) {

			const change = this.governor.sample( dt * 1000 );
			if ( change ) this.setTier( change.to, change );

		}

		this._acc = Math.min( this._acc + Math.min( Math.max( dt, 0 ), this.o.maxDt ), this.o.maxDebt );
		let n = 0;
		while ( this._acc >= this.fixedStep - 1e-9 ) {

			this.step();
			this._acc -= this.fixedStep;
			n ++;

		}

		return n;

	}

	/** 不看墙钟、按固定步走 steps 步（?t= 跳转、确定性重放用）。 */
	advance( steps ) {

		for ( let i = 0; i < steps; i ++ ) this.step();

	}

	step() {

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

			e.ps.update( ldt[ e.layer ] );

		}

	}

	/** 渲染前每帧调用（暂停时也调）：同步 quarks 批材质（共用深度、MRT、软粒子开关）；深度载体贴到相机前。 */
	beforeRender() {

		this._syncBatches();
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

		const on = !! ( pipe && pipe.mrt );
		if ( on === this._mrt ) return this;
		this._mrt = on;
		for ( const inst of this._all ) for ( const m of inst.meshes ) applyVfxMrt( m.material, on );
		this._syncBatches();
		return this;

	}

	_syncBatches() {

		withNativeRandom( this._syncBound );

	}

	_syncBatchesBody() {

		const batches = this.batch.batches;
		const ws = this.o.worldScale;
		const softKey = this._softOn ? ws : - 1;
		for ( let i = 0; i < batches.length; i ++ ) {

			const b = batches[ i ];
			// 软粒子批改读共用深度贴图（quarks 只在 profile 与 settings 都开软粒子时才重建材质）
			if ( typeof b.applyDepthTexture === 'function' && 'depthTexture_' in b && b.depthTexture_ !== this._depthTex ) b.applyDepthTexture( this._depthTex );
			const m = b.material;
			if ( ! m ) continue;
			applyVfxMrt( m, this._mrt );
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
	 * 从光池借一盏灯。两种时间曲线：
	 *   - 默认：钟形（rise 线性升、之后按 decay 指数衰减；decay = Infinity 常亮，由配方 releaseLight）
	 *   - env：envelope.js 的分层包络 { delay, attack, hold, release, attackEase, releaseEase }，有限时长、到点自动归还
	 * follow 给了就每步跟随该 Vector3。
	 */
	light( { position, color = 0xffaa55, intensity = 20, rise = 0.03, decay = 0.3, distance = 8, follow = null, env = null } ) {

		let slot = null;
		for ( const l of this._lights ) if ( ! l.busy ) {

			slot = l;
			break;

		}

		if ( ! slot ) for ( const l of this._lights ) if ( ! slot || l.age > slot.age ) slot = l;
		if ( ! slot ) return null;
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
		return slot;

	}

	releaseLight( slot ) {

		if ( ! slot ) return;
		slot.busy = false;
		slot.follow = null;
		slot.light.intensity = 0;

	}

	_updateLights( h ) {

		for ( const l of this._lights ) {

			if ( ! l.busy ) continue;
			l.age += h;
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
		this._depthCarrier.visible = this._softOn;
		this._syncBatches();
		for ( const inst of this._all ) inst.onTier( tier );
		this._emit( 'tier', { tier, auto: this.auto, change } );

	}

	setSafety( { reducedFlash = this.reducedFlash, reducedMotion = this.reducedMotion } = {} ) {

		this.reducedFlash = !! reducedFlash;
		this.reducedMotion = !! reducedMotion;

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
		this.flashLimiter.reset();
		this.pulseGuard.reset();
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
	footprint( id ) {

		const inst = this._all.find( ( i ) => i.def.id === id );
		if ( ! inst ) return null;
		const batches = new Set();
		for ( const e of inst.systems ) {

			const k = this.batch.systemToBatchIndex.get( e.ps );
			if ( k !== undefined ) batches.add( k );

		}

		return { emitters: inst.systems.length, meshes: inst.meshes.length, batches: batches.size, drawCalls: inst.meshes.length + batches.size };

	}

	/**
	 * 释放：全部实例的几何体与材质、quarks 批（几何体 + 材质）、光池、深度载体与共用深度贴图。
	 * textures.js 的程序化贴图是模块级缓存、多个 Director 共用，不在这里释放（同参数再建会复用，不会越建越多）。
	 */
	dispose() {

		this.reset();
		for ( const inst of this._all ) inst.dispose();
		this._all.length = 0;
		this.batch.dispose();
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
		this.root.removeFromParent();

	}

}

/** 小工具：sRGB 十六进制颜色 → 线性 Color（给 TSL uniform 用）。 */
export function linearColor( hex ) {

	return new Color( hex );

}
