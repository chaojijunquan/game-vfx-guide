// C02b —— 贴图火球（投射物三段：蓄力 → 飞行 → 命中），用贴图代替多层网格与粒子叠层
//
// 和 C02（全程序化：5 个网格 + 3 批粒子，overdraw 8–9 层）是同一套运动与接口，画法换成：
//   火舌尾   一张公告板：烘焙的循环火舌序列帧（流体模拟烘的 64 帧，相邻帧混合）+ 运行时细节平铺图；面片在屏幕里转到尾巴方向并拉长
//   火团头   一张公告板：单帧火团做两相流动扭曲（首尾相接的循环）+ 一圈径向光晕（出膛那 80 ms 光晕冲一下 = 出膛闪光）
//   余烬     一批粒子：余烬贴图（2 × 2 图集，每颗随机取一格），从弹体身上甩下来往下掉
//   拖尾烟丝 一批粒子（C12 的拉伸烟丝，按飞过的距离发）：火后面的暗层，亮场里靠它把火和背景分开
//   收拢轨迹 一批粒子（只在蓄力段）：照搬 C02 的旋入
//   热浪     一张扰动面片（接法 c 且管线开了 distortion、不是 low 档才画）
//   跟随光源
// 层数：尾 1 + 头 1 + 热浪 1 + 粒子（烟丝、余烬），实测见 demo/engine/demos/d1.budget.json。
// 贴图要先加载：await loadAtlasSet( 贴图目录, { tier } )（atlas.js）。运动学、参数、事件、子特效声明和 C02 相同（start 的注释见 C02）。
import { Sprite, Mesh, PlaneGeometry, Vector3 } from 'three/webgpu';
import { VFXInstance, PRIORITY } from '../director.js';
import { radialTexture } from '../textures.js';
import { EASE } from '../envelope.js';
import { PALETTE } from '../palette.js';
import { heatHazeMaterial } from '../distortion.js';
import { atlasTexture, atlasInfo } from '../atlas.js';
import { flipbookFrame, sstep } from '../atlas-core.js';
import { flameTailMaterial, fireBallMaterial } from '../sprite-fx.js';
import { additiveMaterial, premultMaterial, gradient, curveKeys, rateSystem, RenderMode, SphereEmitter } from './K01-quarks.js';
import { smokeWispSystem } from './C12-fire-smoke.js';
import { PROJECTILE_RADIUS, PROJECTILE_CHARGE, PROJECTILE_FLIGHT, PROJECTILE_TRAIL, SpiralIn } from './C02-projectile.js';

const clamp01 = ( x ) => Math.min( 1, Math.max( 0, x ) );
const FIRE = PALETTE.fire;
const UP = new Vector3( 0, 1, 0 );
const AXIS_Z = new Vector3( 0, 0, 1 );

/**
 * 画法参数（看图定，暂定）。长度单位：米（× √power × 实例尺度的地方写在用处）。
 *   head   火团头：size 面片边长 = 弹体半径 × size（火团占面片的六成，外圈留给光晕）；gain 亮度；halo 光晕（各档不同：low 没有 bloom，加强）；
 *          cycle 流动扭曲一圈的秒数；muzzle 出膛那一下光晕加多少
 *          stretch / squeeze 飞起来之后沿飞行方向拉长、横向收窄多少（速度到 fullSpeed 时取满；静止时是圆的）
 *   tail   火舌尾：width 面片宽 = 弹体半径 × width；root 火根在面片里离下边多高（0..1，面片绕这一点转）；
 *          长 = clamp(速度 × perSpeed, lenMin, lenMax)，蓄力时朝上舔 chargeLen；fullSpeed 以上尾巴完全甩到身后；
 *          minProj 尾巴对着相机时面片最短缩到几成；gain 亮度
 *   embers 掉落余烬（每秒颗数是 high 档基数）；gather 收拢轨迹的发射倍率（相对 C02 的 90 颗/s）
 *   smoke  拖尾烟丝：沿用 C02 的 PROJECTILE_TRAIL（宽窄、初速、阻尼），spacing 是间距的倍率（按路程累积发射）。烟丝是沿弹道拉长的面片，
 *          侧面看一条压一条：倍率 1 时 high 档弹道上叠到 6 层（超预算），放到 2.4 之后自己最多叠 2–3 层
 *   haze   热浪面片：边长 = 尾长 × size，amp 屏高单位
 */
export const FIREBALL_ATLAS = Object.freeze( {
	head: { size: 5.2, gain: 1.25, halo: { high: 0.22, med: 0.26, low: 0.55 }, cycle: 0.85, muzzle: 0.9, stretch: 0.24, squeeze: 0.08 },
	tail: { width: 5.2, root: 0.17, perSpeed: 0.1, lenMin: 1.3, lenMax: 2.9, chargeLen: 1.1, fullSpeed: 6, minProj: 0.45, gain: 1.6 },
	embers: { rate: 30, life: [ 0.3, 0.7 ], speed: [ 1.0, 3.6 ], size: [ 0.05, 0.11 ], gravity: 6.5, damp: 2.0 },
	gather: 0.7,
	smoke: { spacing: 2.4 },
	haze: { size: 0.9, amp: 0.006 }
} );

export class ProjectileAtlasInstance extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		this.from = new Vector3();
		this.to = new Vector3();
		this.dir = new Vector3();
		this.pos = new Vector3();
		this.prev = new Vector3();
		this.lightPos = new Vector3();
		this.tail = new Vector3(); // 尾巴指向（单位向量）
		this.tmp = new Vector3();
		const A = FIREBALL_ATLAS, tiles = atlasTexture( 'tiles' ), loop = atlasInfo( 'fire_loop' );
		this.loop = loop;
		this.flame = this.addMesh( new Sprite( flameTailMaterial( { atlas: atlasTexture( 'fire_loop' ), grid: loop.grid, frames: loop.frames, tiles } ) ), 0.7 );
		this.flame.center.set( 0.5, A.tail.root );
		this.head = this.addMesh( new Sprite( fireBallMaterial( { fire: atlasTexture( 'fire_ball' ), tiles } ) ), 1.0 );
		this.flame.renderOrder = 5;
		this.head.renderOrder = 6;
		this.hazeFx = heatHazeMaterial( { scale: 4, speed: 1.4 } );
		this.haze = this.addDistortion( new Mesh( new PlaneGeometry( 1, 1 ), this.hazeFx.material ) );
		// 蓄力：收拢轨迹（C02 的 SpiralIn：球壳上出生，旋进掌心；拉伸面片沿速度方向，画出来是一道道弧线）
		const G = PROJECTILE_CHARGE.gather;
		this.spiral = new SpiralIn( G );
		this.gather = this.addSystem( rateSystem( {
			material: additiveMaterial( radialTexture( { size: 32, power: 1.5 } ), { emissive: 0.6 } ),
			life: G.life, speed: 0, startSize: G.width, shape: new SphereEmitter( { radius: G.r, thickness: 0.25 } ),
			renderMode: RenderMode.StretchedBillBoard, streak: { seconds: G.stretch },
			color: gradient( [ [ 0, 1, 1, 1, 0 ], [ 0.25, 1, 1, 1, 1 ], [ 1, 1, 1, 1, 1 ] ] ),
			shade: { ramp: [ [ 0, FIRE.deep ], [ 0.4, FIRE.main ], [ 0.8, FIRE.hi ], [ 1, FIRE.core ] ], hdr: [ [ 0, 1 ], [ 1, 2.2 ] ] },
			behaviors: [ this.spiral ], renderOrder: 8
		} ), { layer: 'core', baseRate: G.rate * A.gather } );
		// 拖尾烟丝（C12，预乘、拉伸面片）：按飞过的距离发，高速时也不留缝；初速每步按弹速写（update）。不开软粒子（在空中，不贴地）
		const TR = PROJECTILE_TRAIL;
		this.smoke = this.addSystem( smokeWispSystem( { seed: 3, soft: false, life: TR.life, width: TR.width, cone: TR.cone, radius: TR.radius, damp: TR.damp,
			stretch: TR.stretch, minLen: TR.minLen } ), { layer: 'ambient', spacing: TR.spacing * A.smoke.spacing } );
		// 掉落余烬：贴图里每颗火星自带拖影和光晕；真阻尼 + 重力，从弹体身上甩下来往下掉。预乘材质：淡出要把 rgb 一起写到 0
		const E = A.embers;
		this.embers = this.addSystem( rateSystem( {
			material: premultMaterial( atlasTexture( 'ember' ), { emissive: 0.8 } ),
			life: E.life, speed: E.speed, startSize: E.size, radius: 0.14, damp: E.damp,
			turbulence: { scale: 0.5, strength: 3.0, timeScale: 1.2, seed: 13 },
			color: gradient( [ [ 0, 1, 1, 1, 1 ], [ 0.6, 1, 1, 1, 1 ], [ 1, 0, 0, 0, 0 ] ] ),
			size: curveKeys( [ [ 0, 1 ], [ 0.5, 0.8 ], [ 1, 0.3 ] ] ),
			shade: { tiles: { cols: 2, rows: 2, random: true, loops: 0 }, hdr: [ [ 0, 1.7 ], [ 1, 0.9 ] ] },
			force: [ 0, - 1, 0, E.gravity ], renderOrder: 8
		} ), { layer: 'sparks', baseRate: E.rate } );

	}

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
		this.clock = 0; // 从出生起的总时间（序列帧与流动扭曲的相位；池里复用的实例从同一相位开始）
		this.vel = 0;
		this.radius = PROJECTILE_RADIUS * Math.sqrt( this.power ) * this.scale;
		this.pos.copy( this.from );
		this.prev.copy( this.from );
		this.tail.copy( UP );
		this.flame.visible = true;
		this.head.visible = true;
		this.flame.scale.setScalar( 0.001 );
		this.head.scale.setScalar( 0.001 );
		this.showDistortion( this.haze, false );
		this.gather.ps.emitter.position.copy( this.from );
		this.embers.ps.emitter.position.copy( this.from );
		this.smoke.ps.emitter.position.copy( this.from );
		this.smoke.ps.emitter.quaternion.setFromUnitVectors( AXIS_Z, this.dir ); // 烟丝的圆锥朝前
		this.spiral.center.copy( this.from );
		this.spiral.axis.copy( this.dir );
		this.gather.phase = 1;
		// 出膛闪光不走闪光限流（80 ms、不到 1 m、不带光源；限流名额留给命中），减闪模式下自己压到 0.15
		this.muzzleGain = this.director.reducedFlash ? 0.15 : 1;
		this.lightPos.copy( this.from );
		this.light = this.director.light( { position: this.from, color: 0xff8a3a, intensity: 0, rise: 0.001, decay: Infinity, distance: 4.5 * this.scale, follow: this.lightPos } );
		this.onTier( this.director.tier );
		this._body( 0.001, 0.5, 0.001, 0.5, 0 );

	}

	onTier( tier ) {

		// low 档没有 bloom：光晕加强，改物体级发光；高档光晕收一点，交给 bloom
		this.haloGain = FIREBALL_ATLAS.head.halo[ tier ] ?? FIREBALL_ATLAS.head.halo.high;

	}

	/** 两张面片摆到 this.pos：r 弹体半径、gain 亮度倍率、len 火舌长（米）、flame 火舌的不透明度、burst 光晕另加多少、sf 速度比例（0 静止 → 1 全速）。 */
	_body( r, gain, len, flame, burst, sf = 0 ) {

		const A = FIREBALL_ATLAS, cam = this.director.camera;
		const hu = this.head.material.userData.u, fu = this.flame.material.userData.u;
		this.head.position.copy( this.pos );
		hu.phase.value = ( this.clock / A.head.cycle ) % 1;
		hu.gain.value = A.head.gain * gain;
		hu.halo.value = this.haloGain * gain + burst;
		// 火舌：面片绕火根转到尾巴在屏幕上的方向；尾巴越对着相机，屏幕上越短
		const tv = this.tmp.copy( this.tail ).transformDirection( cam.matrixWorldInverse );
		const proj = Math.hypot( tv.x, tv.y );
		const rot = proj > 1e-4 ? Math.atan2( tv.y, tv.x ) - Math.PI / 2 : 0;
		this.flame.material.rotation = rot;
		// 火团头跟着转（面片的上方对着尾巴）：飞起来沿飞行方向拉长、横向收一点，火往身后流 —— 不是一颗正圆的球后面接一条尾巴
		const hs = r * A.head.size, st = sf * Math.max( A.tail.minProj, proj );
		this.head.material.rotation = rot;
		this.head.scale.set( hs * ( 1 - A.head.squeeze * st ), hs * ( 1 + A.head.stretch * st ), 1 );
		this.flame.position.copy( this.pos );
		this.flame.scale.set( r * A.tail.width, Math.max( 1e-3, len * Math.max( A.tail.minProj, proj ) ), 1 );
		fu.frame.value = flipbookFrame( this.clock, this.loop );
		fu.phase.value = ( this.clock * this.loop.fps / this.loop.frames ) % 1;
		fu.gain.value = A.tail.gain * gain;
		fu.alpha.value = flame;

	}

	update( dt ) {

		const h = dt.core;
		this.t += h;
		this.clock += h;
		const S = this.scale, A = FIREBALL_ATLAS, T = A.tail, ws = this.director.o.worldScale;
		// 跟随光源轻微闪烁（确定性：按本实例的模拟时间）
		const flicker = ( 1 + 0.1 * Math.sin( this.clock * 37 ) + 0.06 * Math.sin( this.clock * 71 + 1.3 ) ) * S * S;
		const C = PROJECTILE_CHARGE, F = PROJECTILE_FLIGHT;
		if ( this.phase === 'charge' ) {

			const k = clamp01( this.t / this.chargeTime );
			// 先胀后收：长到原大的同时鼓出去 swell，出手前收回；火朝上舔
			const r = this.radius * ( 0.18 + 0.82 * EASE.outCubic( k ) ) * ( 1 + C.swell * Math.sin( Math.PI * k * k ) );
			this.pos.copy( this.from );
			this.tail.copy( UP );
			this._body( r, 0.5 + 0.5 * k, T.chargeLen * S * ( 0.3 + 0.7 * k ), 0.5 + 0.5 * k, 0 );
			this.gather.ps.emitter.position.copy( this.from ); // follow 时起点会动
			this.embers.ps.emitter.position.copy( this.from );
			this.smoke.ps.emitter.position.copy( this.from );
			this.breakTrail( this.smoke ); // 蓄力时手在动也不拖烟丝（按距离发射只在飞行段用）
			this.spiral.center.copy( this.from );
			this.spiral.axis.copy( this.dir );
			this.lightPos.copy( this.from );
			this.gather.phase = this.t < this.chargeTime - C.gather.stopBefore ? 0.4 + k : 0;
			if ( this.light ) this.light.peak = 6 * k * flicker;
			if ( this.t >= this.chargeTime ) {

				this.phase = 'flight';
				this.t = 0;
				this.gather.phase = 0;
				this.embers.phase = 1;

			}

			return true;

		}

		if ( this.phase === 'flight' ) {

			// 位置：先一冲，再越飞越快；命中判定仍按匀速的那条线（命中时刻不变）
			const linear = this.t * this.speed;
			const u = clamp01( linear / this.distance );
			const s = this.distance * ( F.lunge * EASE.outCubic( clamp01( u / F.lungeEnd ) ) + ( 1 - F.lunge ) * EASE.inCubic( u ) );
			this.prev.copy( this.pos );
			this.pos.copy( this.from ).addScaledVector( this.dir, Math.min( this.distance, s ) );
			this.vel = h > 0 ? this.pos.distanceTo( this.prev ) / h : this.vel;
			// 尾巴：速度上来之后甩到身后；慢的时候（刚冲完那一下）火往上飘
			const sf = clamp01( this.vel / ( T.fullSpeed * ws ) );
			this.tail.copy( this.dir ).multiplyScalar( - sf ).addScaledVector( UP, ( 1 - sf ) * 0.9 ).normalize();
			const v1 = this.vel / ws; // 按 1 m 世界的速度取尾长
			const len = ( T.chargeLen + ( Math.min( T.lenMax, Math.max( T.lenMin, v1 * T.perSpeed ) ) - T.chargeLen ) * sf ) * S;
			// 命中前 1–2 帧最大；出膛 80 ms 光晕冲一下
			const peak = ( this.flightTime - this.t ) * 60 <= F.peakFrames;
			const km = this.t / F.muzzle;
			this._body( this.radius * ( peak ? F.peakScale : 1 ), 1, len, 1, km < 1 ? A.head.muzzle * this.muzzleGain * ( 1 - km ) : 0, sf );
			// 热浪：跟在身后，速度上来才有
			const hz = sstep( 0.3, 1, sf );
			this.showDistortion( this.haze, hz > 0 );
			this.haze.position.copy( this.pos ).addScaledVector( this.tail, len * 0.45 );
			this.haze.quaternion.copy( this.director.camera.quaternion );
			this.haze.scale.setScalar( len * A.haze.size );
			this.hazeFx.uniforms.time.value = this.clock;
			this.hazeFx.uniforms.amp.value = A.haze.amp * hz;
			this.embers.ps.emitter.position.copy( this.pos );
			// 烟丝从火舌中段发，初速是弹速的一小段（封顶），朝前：被尾流带着冲一小段再刹住
			const TR = PROJECTILE_TRAIL, fs = this.smoke.ps.startSpeed, cap = TR.wakeMax * ws;
			this.smoke.ps.emitter.position.copy( this.pos ).addScaledVector( this.tail, len * 0.35 );
			fs.a = Math.min( cap, this.vel * TR.wake[ 0 ] );
			fs.b = Math.min( cap, this.vel * TR.wake[ 1 ] );
			this.lightPos.copy( this.pos );
			if ( this.light ) this.light.peak = 7 * flicker;
			if ( linear >= this.distance ) this._hit();
			return true;

		}

		// 'fade'：火团已经交给冲击层，等余烬自然消散
		return this.liveParticles() > 0;

	}

	_hideBody() {

		this.flame.visible = false;
		this.head.visible = false;
		this.showDistortion( this.haze, false );

	}

	_hit() {

		this.phase = 'fade';
		this._hideBody();
		this.embers.phase = 0;
		this.breakTrail( this.smoke );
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
			this._hideBody();

		}

	}

	onHide() {

		if ( this.light ) {

			this.director.releaseLight( this.light );
			this.light = null;

		}

	}

}

/**
 * 层清单（layer-lint.js 格式；spawn = 0，蓄力 0.7 s，默认 10 m / 18 m/s 飞行到 1.256 s 命中；冲击另算，见 C01b）。
 * hdr 按材质系数估算：火团头贴图顶端 1 × gain 1.25；火舌（贴图顶端 1 + 白热细纹 0.55）× gain 1.6 ≈ 2.5；余烬 1.7；收拢轨迹 2.2；出膛光晕 0.9；
 * 烟丝是暗层（1）。没有超过 4 的层。
 * 层是按观感分的：火团和它的光晕、出膛闪光画在一张面片里（绘制 2 张面片 + 1 张扰动面片 + 3 批粒子）。
 */
export const PROJECTILE_ATLAS_LAYER_LIST = Object.freeze( [
	{ id: 'head', role: 'core', start: 0, life: 1.256, blend: 'premult', hdr: 1.25 },
	{ id: 'halo', role: 'core', start: 0, life: 1.256, blend: 'premult', hdr: 0.55 },
	{ id: 'flame', role: 'body', start: 0, life: 1.256, blend: 'premult', hdr: 2.5 },
	{ id: 'gather', role: 'sparks', start: 0, life: 0.7, blend: 'additive', hdr: 2.2 },
	{ id: 'muzzle', role: 'flash', start: 0.7, life: 0.08, blend: 'premult', hdr: 0.9 },
	{ id: 'smoke', role: 'smoke', start: 0.72, life: 1.09, blend: 'premult', hdr: 1 },
	{ id: 'embers', role: 'sparks', start: 0.7, life: 1.26, blend: 'premult', hdr: 1.7 },
	{ id: 'haze', role: 'distortion', start: 0.72, life: 0.53, blend: 'none', hdr: 0 },
	{ id: 'light', role: 'light', start: 0, life: 1.256, blend: 'none', hdr: 0 }
] );

/** 预设定义：priority 2（投射物）；粒子上限按 high 档算（收拢 ≈ 45 + 烟丝 ≈ 25 + 余烬 ≈ 20，留余量）。贴图要先 loadAtlasSet。 */
export function projectileAtlasDef( { id = 'fireball', impact = 'impact', maxPool = 4, preload = 2 } = {} ) {

	return {
		id,
		priority: PRIORITY.projectile,
		maxPool,
		preload,
		budget: { maxParticles: 200 },
		timeline: { first: 0.7, last: 0.7 + 10 / 18, end: 2.2 },
		flashes: [],
		hitstop: { core: 'realtime', sparks: 'freeze', ambient: 0.05 },
		children: { impact }, // 子特效声明：spawn 参数 impact 可覆盖，null = 命中不生成冲击
		layerList: PROJECTILE_ATLAS_LAYER_LIST,
		factory: ( director, def ) => new ProjectileAtlasInstance( director, def )
	};

}
