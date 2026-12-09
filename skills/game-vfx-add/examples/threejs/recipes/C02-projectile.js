// C02 —— 投射物三段：蓄力 → 飞行 → 命中（交给 C01 冲击叠层）
// 结构出自 rollshade src/runtime/ctx.ts:577-596（charge / impact）与 ultra-elements PLAN.md §3 Fire（MIT），自写，不依赖它们。
// 默认值（G2 §1.2 ultra Fireball）：蓄力 0.7 s、飞行 18 m/s、火焰 600/s、60% 寿命转烟（C12）；拖尾寿命与余烬发射率按中景镜头下调（见构造函数注释）；
// 收拢颗粒 90 × (0.4 + k)/s（rollshade charge）。命中时派发 hit 事件（建议 trauma 0.5、顿帧 50 ms，ultra Fireball），
// 并 spawn 冲击预设（默认 'impact'）。
import { Mesh, SphereGeometry, Sprite, MeshBasicNodeMaterial, SpriteNodeMaterial, AdditiveBlending, Vector3 } from 'three/webgpu';
import { uniform, vec3, uv, positionLocal, float, color } from 'three/tsl';
import { VFXInstance, PRIORITY } from '../director.js';
import { radialTexture } from '../textures.js';
import { colorRamp, fbm01, erode, facing } from '../fx-nodes.js';
import { additiveMaterial, gradient, rateSystem } from './K01-quarks.js';
import { fireSmokeSystem } from './C12-fire-smoke.js';
import { SphereEmitter } from 'three.quarks/webgpu';

const easeInQuad = ( x ) => x * x;
const clamp01 = ( x ) => Math.min( 1, Math.max( 0, x ) );

/** 火球温度色标：暗红 → 橙红 → 橙 → 金黄 → 白热（sRGB）。 */
export const FIRE_CORE_RAMP = Object.freeze( [ [ 0, 0x4a0c02 ], [ 0.3, 0xc8320a ], [ 0.55, 0xff6e1a ], [ 0.8, 0xffbe5a ], [ 1, 0xfff4dc ] ] );

/**
 * 火球核心材质（TSL）：温度 = 朝向相机程度 + 滚动分形噪声，按 FIRE_CORE_RAMP 上色；加法混合；
 * 强度 > 1 的高温区进选择性 bloom（MRT emissive）。
 */
export function fireCoreMaterial( { ramp = FIRE_CORE_RAMP } = {} ) {

	const uTime = uniform( 0 );
	const uIntensity = uniform( 1 );
	const m = new MeshBasicNodeMaterial( { transparent: true, depthWrite: false, blending: AdditiveBlending } );
	const f = facing();
	const n = fbm01( positionLocal.mul( 2.6 ).add( vec3( 0, uTime.mul( - 2.4 ), uTime.mul( 0.8 ) ) ), 3 );
	const heat = f.pow( 1.3 ).mul( 0.72 ).add( n.mul( 0.42 ) ).clamp( 0, 1 );
	m.colorNode = colorRamp( heat, ramp ).mul( heat.mul( 1.2 ).add( 0.3 ) ).mul( uIntensity );
	m.opacityNode = f.pow( 0.6 ).clamp( 0, 1 );
	m.userData.uTime = uTime;
	m.userData.uIntensity = uIntensity;
	return m;

}

/**
 * 火焰外壳：比核心大一圈的球，用噪声侵蚀把轮廓啃成跳动的火舌（越靠轮廓侵蚀越多），噪声向上滚动；
 * 颜色偏橙红、强度比核心低，给火球一圈「烧着的边」而不是光滑的球面。
 */
export function flameShellMaterial() {

	const uTime = uniform( 0 );
	const uIntensity = uniform( 1 );
	const m = new MeshBasicNodeMaterial( { transparent: true, depthWrite: false, blending: AdditiveBlending } );
	const f = facing();
	const n = fbm01( positionLocal.mul( 1.9 ).add( vec3( uTime.mul( 0.6 ), uTime.mul( - 3.6 ), 0 ) ), 4 );
	const mask = erode( n, float( 1 ).sub( f.mul( 0.95 ) ).mul( 0.85 ).add( 0.1 ), 0.06 );
	m.colorNode = colorRamp( n.mul( f.add( 0.35 ) ).clamp( 0, 1 ), [ [ 0, 0x5a0c02 ], [ 0.45, 0xe0400c ], [ 1, 0xffa040 ] ] ).mul( uIntensity );
	m.opacityNode = mask;
	m.userData.uTime = uTime;
	m.userData.uIntensity = uIntensity;
	return m;

}

/** 公告板光晕（物体级发光：low 档没有 bloom 时靠它撑辉光）。 */
export function haloMaterial( tint = 0xff8a30 ) {

	const uIntensity = uniform( 0.5 );
	const m = new SpriteNodeMaterial( { transparent: true, depthWrite: false, blending: AdditiveBlending } );
	const d = uv().sub( 0.5 ).length().mul( 2 );
	const fall = float( 1 ).sub( d ).clamp( 0, 1 ).pow( 2.2 );
	m.colorNode = color( tint ).mul( fall ).mul( uIntensity );
	m.opacityNode = fall;
	m.userData.uIntensity = uIntensity;
	return m;

}

export class ProjectileInstance extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		this.from = new Vector3();
		this.to = new Vector3();
		this.dir = new Vector3();
		this.pos = new Vector3();
		this.lightPos = new Vector3();

		// 分层：核心（白热、进 bloom）→ 火焰外壳（侵蚀火舌）→ 光晕（物体级发光）→ 粒子（收拢 / 拖尾转烟 / 余烬）→ 跟随光源
		this.core = this.addMesh( new Mesh( new SphereGeometry( 1, 24, 16 ), fireCoreMaterial() ), 1.0 );
		this.shell = this.addMesh( new Mesh( new SphereGeometry( 1, 32, 20 ), flameShellMaterial() ), 0.6 );
		this.halo = this.addMesh( new Sprite( haloMaterial() ), 0.0 );

		// 蓄力：收拢颗粒（球面发射、速度向内）
		const gatherShape = new SphereEmitter( { radius: 1.1, thickness: 0.2 } );
		this.gather = this.addSystem( rateSystem( {
			material: additiveMaterial( radialTexture( { size: 32, power: 1.5 } ), { emissive: 0.5 } ),
			life: [ 0.42, 0.55 ], speed: [ - 2.4, - 1.9 ], startSize: [ 0.05, 0.09 ], shape: gatherShape,
			color: gradient( [ [ 0, 1.0, 0.7, 0.35, 0 ], [ 0.3, 1.0, 0.62, 0.25, 1 ], [ 1, 1.0, 0.85, 0.5, 1 ] ] ),
			renderOrder: 2
		} ), { layer: 'core', baseRate: 90 * 1.4 } );

		// 飞行：火焰拖尾 → 烟（C12，预乘一套系统）。寿命比 ultra 的 0.5 s 短、尺寸随机更大：
		// 18 m/s 下 0.5 s 寿命会拖成贯穿全程的一根「香肠」，缩到 0.2–0.36 s 后火焰段约 1.5 m，后面是飘散的烟。
		this.flame = this.addSystem( fireSmokeSystem( { seed: 3, soft: true, life: [ 0.2, 0.36 ], startSize: [ 0.32, 0.62 ], intensity: 0.5 } ), { layer: 'ambient', baseRate: 600 } );

		// 余烬：小亮点。ultra 是 200/s、寿命 2.5 s；中景镜头下会在弹道上留一串均匀的亮点（像虚线），
		// 这里降到 70/s、寿命 0.5–0.9 s，加湍流和阻尼让它们散在拖尾周围而不是排成一条线
		this.embers = this.addSystem( rateSystem( {
			material: additiveMaterial( radialTexture( { size: 16, power: 1.2 } ), { emissive: 0.8 } ),
			life: [ 0.5, 0.9 ], speed: [ 0.6, 1.8 ], startSize: [ 0.03, 0.055 ], radius: 0.16, drag: 0.4,
			turbulence: { scale: 0.5, strength: 4.0, timeScale: 1.2, seed: 13 },
			color: gradient( [ [ 0, 1.0, 0.82, 0.45, 1 ], [ 0.5, 1.0, 0.45, 0.12, 1 ], [ 1, 0.6, 0.12, 0.03, 0 ] ] ),
			force: [ 0, - 1, 0, 1.2 ], renderOrder: 3
		} ), { layer: 'sparks', baseRate: 70 } );

	}

	/**
	 * params：{ from, to, power = 1, speed = 18, chargeTime = 0.7, impact?（覆盖 def.children.impact，null = 不生成）, shake = 0.5, hitStop = 0.05, floorY?, scale?, follow? }
	 * 尺度：火球尺寸、光源距离（强度乘 scale²）随 this.scale；飞行速度只随 worldScale（单位换算），单次 scale 不改命中时刻。
	 * floorY 原样传给冲击（地面不在 y = 0 时才有地面环和焦痕）。follow：蓄力期间起点跟随（施法的手），出手后不再跟。
	 * 只给 follow 不给 from：起点取跟随目标出生时的位置（Director 已写进 position）。from、position 都没有时报错。
	 */
	start( p ) {

		const from = p.from ?? p.position;
		if ( ! from || ! from.isVector3 ) throw new Error( `${ this.def.id }：需要起点 from（Vector3），或给 follow 让起点跟随施法者` );
		if ( ! p.to || ! p.to.isVector3 ) throw new Error( `${ this.def.id }：需要终点 to（Vector3）` );
		this.from.copy( from );
		this.to.copy( p.to );
		this.power = p.power ?? 1;
		this.speed = ( p.speed ?? 18 ) * this.director.o.worldScale;
		this.floorY = p.floorY;
		this.chargeTime = p.chargeTime ?? 0.7;
		this.shake = p.shake ?? 0.5;
		this.hitStopS = p.hitStop ?? 0.05;
		this.dir.subVectors( this.to, this.from );
		this.distance = this.dir.length();
		this.dir.normalize();
		this.flightTime = this.distance / this.speed;
		this.phase = 'charge';
		this.t = 0;
		this.radius = 0.28 * Math.sqrt( this.power ) * this.scale;
		this.pos.copy( this.from );
		this.core.visible = true;
		this.shell.visible = true;
		this.halo.visible = true;
		this.core.scale.setScalar( 0.001 );
		this.shell.scale.setScalar( 0.001 );
		this.core.material.userData.uTime.value = 0; // 池里复用的实例从同一噪声相位开始（确定性）
		this.shell.material.userData.uTime.value = 0;
		this.gather.ps.emitter.position.copy( this.from );
		this.flame.ps.emitter.position.copy( this.from );
		this.embers.ps.emitter.position.copy( this.from );
		this.gather.phase = 1;
		this.lightPos.copy( this.from );
		this.light = this.director.light( { position: this.from, color: 0xff8a3a, intensity: 0, rise: 0.001, decay: Infinity, distance: 4.5 * this.scale, follow: this.lightPos } );
		this.onTier( this.director.tier );

	}

	onTier( tier ) {

		// low 档没有 bloom：光晕加强，改物体级发光；高档光晕收一点，交给 bloom
		this.haloGain = tier === 'low' ? 1.6 : tier === 'med' ? 0.9 : 0.75;

	}

	update( dt ) {

		const h = dt.core;
		this.t += h;
		const mat = this.core.material;
		const shell = this.shell.material.userData;
		mat.userData.uTime.value += h;
		shell.uTime.value += h;
		// 跟随光源轻微闪烁（确定性：按本实例的模拟时间）
		const flicker = ( 1 + 0.1 * Math.sin( this.t * 37 ) + 0.06 * Math.sin( this.t * 71 + 1.3 ) ) * this.scale * this.scale;

		if ( this.phase === 'charge' ) {

			const k = clamp01( this.t / this.chargeTime );
			const r = this.radius * ( 0.15 + 0.85 * easeInQuad( k ) );
			this.core.position.copy( this.from );
			this.core.scale.setScalar( r );
			this.shell.position.copy( this.from );
			this.shell.scale.setScalar( r * 1.45 );
			shell.uIntensity.value = 0.5 + 0.7 * k;
			mat.userData.uIntensity.value = 0.9 + 0.9 * k;
			this.halo.position.copy( this.from );
			this.halo.scale.setScalar( r * 5.5 );
			this.halo.material.userData.uIntensity.value = 0.35 * k * this.haloGain;
			this.gather.ps.emitter.position.copy( this.from ); // follow 时起点会动
			this.flame.ps.emitter.position.copy( this.from );
			this.embers.ps.emitter.position.copy( this.from );
			this.lightPos.copy( this.from );
			this.gather.phase = 0.4 + k; // 90 × (0.4 + k)
			if ( this.light ) this.light.peak = 6 * k * flicker;
			if ( this.t >= this.chargeTime ) {

				this.phase = 'flight';
				this.t = 0;
				this.gather.phase = 0;
				this.flame.phase = 1;
				this.embers.phase = 1;

			}

			return true;

		}

		if ( this.phase === 'flight' ) {

			const s = Math.min( this.distance, this.t * this.speed );
			this.pos.copy( this.from ).addScaledVector( this.dir, s );
			this.core.position.copy( this.pos );
			this.core.scale.setScalar( this.radius );
			this.shell.position.copy( this.pos );
			this.shell.scale.setScalar( this.radius * 1.5 );
			shell.uIntensity.value = 1.3;
			mat.userData.uIntensity.value = 1.9;
			this.halo.position.copy( this.pos );
			this.halo.scale.setScalar( this.radius * 5.5 );
			this.halo.material.userData.uIntensity.value = 0.35 * this.haloGain;
			this.flame.ps.emitter.position.copy( this.pos );
			this.embers.ps.emitter.position.copy( this.pos );
			this.lightPos.copy( this.pos );
			if ( this.light ) this.light.peak = 7 * flicker;
			if ( s >= this.distance ) this._hit();
			return true;

		}

		// 'fade'：核心已经交给冲击层，等拖尾与余烬自然消散
		return this.liveParticles() > 0;

	}

	_hit() {

		this.phase = 'fade';
		this.core.visible = false;
		this.shell.visible = false;
		this.halo.visible = false;
		this.flame.phase = 0;
		this.embers.phase = 0;
		if ( this.light ) {

			this.director.releaseLight( this.light );
			this.light = null;

		}

		this.director.emitHit( this, { point: this.to, power: this.power, index: 0, role: 'final', dir: this.dir, shake: this.shake * this.power, hitStop: this.hitStopS } );
		this.child( 'impact', { position: this.to, power: this.power, dir: this.dir, floorY: this.floorY, scale: this.spawnScale } );

	}

	/** 蓄力期间起点跟随（施法的手）；出手后弹道固定。 */
	onFollow( p ) {

		if ( this.phase !== 'charge' ) return;
		this.from.copy( p );
		this.dir.subVectors( this.to, this.from );
		this.distance = this.dir.length();
		this.dir.normalize();
		this.flightTime = this.distance / this.speed;

	}

	stop() {

		super.stop();
		if ( this.phase !== 'fade' ) {

			this.phase = 'fade';
			this.core.visible = false;
			this.shell.visible = false;
			this.halo.visible = false;

		}

	}

	onHide() {

		if ( this.light ) {

			this.director.releaseLight( this.light );
			this.light = null;

		}

	}

}

/** 预设定义：priority 2（投射物）；粒子上限按 high 档算（600/s × 0.36 s + 70/s × 0.9 s + 收拢 ≈ 330，留余量）。 */
/**
 * 层清单（E8，layer-lint.js 格式；spawn = 0，蓄力 0.7 s，默认 10 m / 18 m/s 飞行到 1.256 s 命中；冲击另算，见 C01 IMPACT_LAYER_LIST）。
 * hdr 按材质系数估算：核心 FIRE_CORE_RAMP 顶端 1 × (1.2 + 0.3) × 1.9 ≈ 2.85；壳 1 × 1.3；光晕 0.35。
 */
export const PROJECTILE_LAYER_LIST = Object.freeze( [
	{ id: 'core', role: 'core', start: 0, life: 1.256, blend: 'additive', hdr: 2.85 },
	{ id: 'halo', role: 'core', start: 0, life: 1.256, blend: 'additive', hdr: 0.35 },
	{ id: 'shell', role: 'body', start: 0, life: 1.256, blend: 'additive', hdr: 1.3 },
	{ id: 'gather', role: 'sparks', start: 0, life: 0.7, blend: 'additive', hdr: 1 },
	{ id: 'flame', role: 'smoke', start: 0.7, life: 0.92, blend: 'premult', hdr: 1 },
	{ id: 'embers', role: 'sparks', start: 0.7, life: 1.46, blend: 'additive', hdr: 1 },
	{ id: 'light', role: 'light', start: 0, life: 1.256, blend: 'none', hdr: 0 }
] );

export function projectileDef( { id = 'fireball', impact = 'impact', maxPool = 4, preload = 2 } = {} ) {

	return {
		id,
		priority: PRIORITY.projectile,
		maxPool,
		preload,
		budget: { maxParticles: 800 },
		timeline: { first: 0.7, last: 0.7 + 10 / 18, end: 2.6 },
		flashes: [],
		hitstop: { core: 'realtime', sparks: 'freeze', ambient: 0.05 },
		children: { impact }, // 子特效声明（E6）：spawn 参数 impact 可覆盖，null = 命中不生成冲击
		layerList: PROJECTILE_LAYER_LIST,
		factory: ( director, def ) => new ProjectileInstance( director, def )
	};

}

