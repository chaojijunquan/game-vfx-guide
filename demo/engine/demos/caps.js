// CAPS —— 引擎能力验证示范（P2C-ENG-1）：每项能力一格，给 lab_check 的浏览器断言用。不在正式示范清单里。
// 打开：demo/vfx-lab.html?demo=caps（可加 &paused=1&hud=0 逐步看）。每 4 s 一轮，t = 0 时所有格子同时出生。
// 每格都只用 code/threejs/ 的公开接口（配方作者能照抄）；读数接口 window.__vfx.caps（lab.js 挂）：
//   boxes()  各格在画面上的框（0..1 归一化，左上为原点）
//   e1()     E1 自定义着色：四个系统各自的批下标、批材质是否挂上规格键
//   e2()     E2 按距离发射：在场粒子沿路径的最大间距、停下前后的粒子数
//   e3()     E3 扰动：共享倍率、上限、管线有没有扰动通道、两个扰动网格画没画
import { Vector3, Mesh, PlaneGeometry, SphereGeometry, RingGeometry, MeshBasicNodeMaterial, AdditiveBlending, Color } from 'three/webgpu';
import { vec3, vec4, float, color, uniform } from 'three/tsl';
import { VFXInstance, PRIORITY } from '../../../code/threejs/director.js';
import { keyframes, colorKeys } from '../../../code/threejs/envelope.js';
import { crackDecalDef } from '../../../code/threejs/recipes/M15-ground-scorch.js';
import { burstSystem, rateSystem, additiveMaterial, premultMaterial, gradient, shadeOf } from '../../../code/threejs/recipes/K01-quarks.js';
import { shapeMask } from '../../../code/threejs/particle-shade.js';
import { shockwaveMaterial, heatHazeMaterial, distortionGain, DISTORTION_MAX } from '../../../code/threejs/distortion.js';

const CYCLE = 4;
// 各格的位置（默认机位下画面上方一排，避开施法者与木桩）
export const CAPS_CELLS = {
	// premult：同一份侵蚀规格挂在预乘材质上（被侵蚀掉的地方 rgb 也要跟着没，不能留亮方块）
	e1: { ramp: new Vector3( - 4.4, 3.3, 0 ), ring: new Vector3( - 3.45, 3.3, 0 ), erode: new Vector3( - 2.5, 3.3, 0 ), node: new Vector3( - 1.5, 3.3, 0 ), premult: new Vector3( - 2.5, 2.35, 0 ), fade: new Vector3( 0.6, 0.6, 3.2 ), ghost: new Vector3( - 0.35, 0.6, 3.2 ), size: 0.8 },
	// ghost：自定义回调输出亮色、alpha = 0 —— 画面上看不见，vfxMask 里也必须是 0
	// fade：加法粒子，自身 alpha 随寿命在 0.5 时降到 0（rgb 不变）—— alpha 为 0 后不能再写 vfxMask（放在前景地面上，离辉光远）
	// E2：发射器 0.2 s 内以 30 m/s 从 x0 飞到 x1，再停 0.3 s
	e2: { from: new Vector3( - 0.6, 3.3, 0 ), to: new Vector3( 5.4, 3.3, 0 ), speed: 30, spacing: 0.15, still: 0.3 },
	// E3：冲击波（0.6 s 扩散，幅度故意超过上限，验证夹紧）与热浪，都压在地面网格上（看得出偏移）
	e3: { wave: new Vector3( 1.7, 0.7, 2.2 ), waveSize: 2.2, haze: new Vector3( - 1.4, 0.55, 2.2 ), hazeSize: [ 1.8, 1.1 ] },
	// E4：两个一样的小核心，HDR 9 与 HDR 40；bloom 预夹到 9 之后两团辉光一样大
	e4: { a: new Vector3( - 0.2, 2.1, 0 ), b: new Vector3( 1.3, 2.1, 0 ), hdrA: 9, hdrB: 40, radius: 0.1, box: 1.1 },
	// E5：关键帧曲线驱动一个光环 —— 尺寸 outBack 弹出再收、颜色白 → 橙 → 暗红（线性空间插值）、亮度 bell 一闪
	e5: { at: new Vector3( 3.0, 2.1, 0 ) },
	// E6：一处不等距连爆（0 / 0.15 / 0.4 s：6、10、4 颗），颗粒落地起尘（cap 12）、死亡时一半几率生成子特效 pop（cap 3）
	e6: { at: new Vector3( 3.4, 1.0, 1.6 ), bursts: [ [ 0, 6 ], [ 0.15, 10 ], [ 0.4, 4 ] ], floorCap: 12, popCap: 3 },
	// E7：三层裂纹贴花（M15 crackDecalDef，同 seed 三层对齐），寿命 2.6 s
	e7: { at: new Vector3( - 2.2, 0, 3.0 ), size: 1.6, life: 2.6 },
	// E11：沿折线依次出生（24 颗、0.5 s 走完）+ 发射率曲线（baseRate 120 × 0→1→0 钟形，1 s）
	e11: { path: [ [ - 4.2, 0.4, 1.2 ], [ - 3.2, 1.4, 1.2 ], [ - 2.2, 0.4, 1.2 ] ], count: 24, duration: 0.5, rateAt: new Vector3( - 4.6, 2.6, 0 ), baseRate: 120 }
};

/** E11 发射率曲线：0 → 1（0.5 s）→ 0（1 s），之后保持 0。 */
export const E11_RATE = keyframes( [ [ 0, 0 ], [ 0.5, 1 ], [ 1, 0 ] ] );

// E5 用的三条曲线（配方作者速查里的写法）
// 第三项 = 从这个关键帧到下一个关键帧用的插值（缺省 linear）
export const E5_SCALE = keyframes( [ [ 0, 0.2, 'outBack' ], [ 0.25, 1.2, 'smooth' ], [ 0.7, 1.0 ], [ 1.2, 0 ] ] );
export const E5_COLOR = colorKeys( [ [ 0, 0xffffff ], [ 0.3, 0xffa040 ], [ 1.2, 0x5a1004 ] ] );
export const E5_GLOW = keyframes( [ [ 0, 1 ], [ 0.4, 3 ], [ 1.2, 1 ] ], { interp: 'smooth' } );

// ---- E1：自定义着色（随寿命的颜色、解析形状、噪声侵蚀 + 亮边、回调拿每粒子随机数）----
const tintBySeed = ( { seed, a, uv } ) => ( { rgb: vec3( seed, float( 1 ).sub( seed ), 0.6 ).mul( 1.4 ), a: a.mul( shapeMask( 'softDot', uv ) ) } );
// 回调输出亮色、alpha = 0（加法材质下看不见）：rgb 清零要在回调之后按最终 alpha 判，否则会写进 vfxMask / 辉光
const brightZeroAlpha = ( { a } ) => ( { rgb: vec3( 4, 4, 4 ), a: a.mul( 0 ) } );

class CapsShade extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		const big = { life: 2, speed: 0, startSize: CAPS_CELLS.e1.size, radius: 0.0001, rotation: 0 };
		this.ramp = this.addSystem( burstSystem( { ...big, material: additiveMaterial( null, { emissive: 0.5 } ), soft: true, softFar: 0.3,
			shade: { shape: 'softDot', ramp: [ [ 0, 0xffffff ], [ 1, 0xff1a00 ] ], hdr: 1.2 } } ), { layer: 'core', baseBurst: 1 } );
		this.ring = this.addSystem( burstSystem( { ...big, material: additiveMaterial( null, { emissive: 0.5 } ), tint: [ 1, 0.65, 0.25, 1 ],
			shade: { shape: 'ring', hdr: 1.5 } } ), { layer: 'core', baseBurst: 1 } );
		this.erode = this.addSystem( burstSystem( { ...big, material: additiveMaterial( null, { emissive: 0.5 } ),
			shade: { ramp: [ [ 0, 0xff7a2a ], [ 1, 0xc0401a ] ], erode: { from: 0, to: 1, edge: 0.08, edgeColor: 0xffd27a, edgeHdr: 3, scale: 4 } } } ), { layer: 'core', baseBurst: 1 } );
		this.fade = this.addSystem( burstSystem( { ...big, material: additiveMaterial( null, { emissive: 0.5 } ),
			color: gradient( [ [ 0, 0.6, 0.9, 1, 1 ], [ 0.5, 0.6, 0.9, 1, 0 ], [ 1, 0.6, 0.9, 1, 0 ] ] ), shade: { shape: 'softDot' } } ), { layer: 'core', baseBurst: 1 } );
		this.node = this.addSystem( burstSystem( { life: 2, speed: 0, startSize: 0.2, radius: 0.42, rotation: 0, material: additiveMaterial( null, { emissive: 0.5 } ),
			shade: { node: tintBySeed } } ), { layer: 'core', baseBurst: 14 } );
		this.ghost = this.addSystem( burstSystem( { ...big, material: additiveMaterial( null, { emissive: 0.5 } ), shade: { node: brightZeroAlpha } } ), { layer: 'core', baseBurst: 1 } );
		this.premult = this.addSystem( burstSystem( { ...big, material: premultMaterial( null, { emissive: 0.5 } ),
			shade: { ramp: [ [ 0, 0xff7a2a ], [ 1, 0xc0401a ] ], erode: { from: 0, to: 1, edge: 0.08, edgeColor: 0xffd27a, edgeHdr: 3, scale: 4 } } } ), { layer: 'core', baseBurst: 1 } );

	}

	start() {

		const c = CAPS_CELLS.e1;
		for ( const [ e, p ] of [ [ this.ramp, c.ramp ], [ this.ring, c.ring ], [ this.erode, c.erode ], [ this.node, c.node ], [ this.premult, c.premult ], [ this.fade, c.fade ], [ this.ghost, c.ghost ] ] ) {

			e.ps.emitter.position.copy( p );
			this.fire( e );

		}

		this.t = 0;

	}

	update( dt ) {

		this.t += dt.core;
		return this.t < 2.2;

	}

}

// ---- E2：按移动距离发射（高速不留缝、不动不发）----
class CapsTrail extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		this.trail = this.addSystem( rateSystem( { life: 1.5, speed: 0, startSize: 0.09, radius: 0.0001, rotation: 0, material: additiveMaterial( null, { emissive: 0.6 } ),
			tint: [ 0.55, 0.85, 1, 1 ], shade: { shape: 'softDot', hdr: 1.6 } } ), { layer: 'core', spacing: CAPS_CELLS.e2.spacing } );

	}

	start() {

		this.t = 0;
		this.trail.ps.emitter.position.copy( CAPS_CELLS.e2.from );
		this.countAtStop = null;
		this.countLater = null;

	}

	update( dt ) {

		const c = CAPS_CELLS.e2;
		this.t += dt.core;
		const travel = c.from.distanceTo( c.to ) / c.speed;
		const f = Math.min( 1, this.t / travel );
		this.trail.ps.emitter.position.lerpVectors( c.from, c.to, f );
		if ( this.t >= travel + 0.05 && this.countAtStop === null ) this.countAtStop = this.trail.ps.particleNum; // 停下之后（终点那段已补完）
		if ( this.t >= travel + c.still && this.countLater === null ) this.countLater = this.trail.ps.particleNum;
		return this.t < 1.8;

	}

}

// ---- E3：屏幕扰动（只在接法 c + 管线开 distortion 时画；low 档关、减动弱化）----
class CapsDistort extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		const c = CAPS_CELLS.e3;
		this.wave = shockwaveMaterial();
		this.waveMesh = this.addDistortion( new Mesh( new PlaneGeometry( c.waveSize, c.waveSize ), this.wave.material ) );
		this.haze = heatHazeMaterial();
		this.hazeMesh = this.addDistortion( new Mesh( new PlaneGeometry( c.hazeSize[ 0 ], c.hazeSize[ 1 ] ), this.haze.material ) );

	}

	start() {

		const c = CAPS_CELLS.e3, cam = this.director.camera;
		this.waveMesh.position.copy( c.wave );
		this.hazeMesh.position.copy( c.haze );
		this.waveMesh.quaternion.copy( cam.quaternion );
		this.hazeMesh.quaternion.copy( cam.quaternion );
		this.showDistortion( this.waveMesh, true );
		this.showDistortion( this.hazeMesh, true );
		this.t = 0;
		this.update( { core: 0 } );

	}

	update( dt ) {

		this.t += dt.core;
		const k = Math.min( 1, this.t / 0.6 );
		// 包络：半径先快后慢（out-quad），幅度 0.08 屏高（> 上限 DISTORTION_MAX ≈ 0.042）按 (1 - k)^1.5 衰减
		this.wave.uniforms.progress.value = 0.12 + 0.8 * ( 1 - ( 1 - k ) * ( 1 - k ) );
		this.wave.uniforms.amp.value = 0.08 * Math.pow( 1 - k, 1.5 );
		if ( k >= 1 ) this.showDistortion( this.waveMesh, false );
		this.haze.uniforms.time.value = this.t;
		this.haze.uniforms.amp.value = 0.02;
		if ( this.t > 1.6 ) this.showDistortion( this.hazeMesh, false );
		return this.t < 1.7;

	}

}

// ---- E4：bloom 预夹（HDR 40 的核心不再炸出比 HDR 9 大得多的辉光）----
class CapsBloom extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		const c = CAPS_CELLS.e4;
		const core = ( hdr ) => {

			const m = new MeshBasicNodeMaterial();
			m.colorNode = vec4( color( 0xffb070 ).mul( hdr ), 1 );
			return this.addMesh( new Mesh( new SphereGeometry( c.radius, 16, 12 ), m ), 1 );

		};

		this.a = core( c.hdrA );
		this.b = core( c.hdrB );

	}

	start() {

		const c = CAPS_CELLS.e4;
		this.a.position.copy( c.a );
		this.b.position.copy( c.b );
		this.a.visible = this.b.visible = true;
		this.t = 0;

	}

	update( dt ) {

		this.t += dt.core;
		return this.t < 1.5;

	}

}

// ---- E5：关键帧曲线（envelope.js keyframes / colorKeys）----
class CapsKeys extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		this.tint = uniform( new Color( 1, 1, 1 ) );
		const m = new MeshBasicNodeMaterial( { transparent: true, depthWrite: false, blending: AdditiveBlending } );
		m.colorNode = vec4( this.tint, 1 );
		this.ring = this.addMesh( new Mesh( new RingGeometry( 0.28, 0.4, 48 ), m ), 0.6 );
		this.rgb = [ 1, 1, 1 ];
		this.history = [];

	}

	start() {

		this.ring.position.copy( CAPS_CELLS.e5.at );
		this.ring.quaternion.copy( this.director.camera.quaternion );
		this.ring.visible = true;
		this.t = 0;
		this.history = [];
		this.apply();

	}

	apply() {

		const s = E5_SCALE.at( this.t );
		this.ring.scale.setScalar( Math.max( 1e-3, s ) );
		E5_COLOR.at( this.t, this.rgb );
		const g = E5_GLOW.at( this.t );
		this.tint.value.setRGB( this.rgb[ 0 ] * g, this.rgb[ 1 ] * g, this.rgb[ 2 ] * g );
		this.history.push( [ this.t, s, g ] );

	}

	update( dt ) {

		this.t += dt.core;
		this.apply();
		return this.t < 1.25;

	}

}

// ---- E6：子特效声明 + 不等距爆点表 + 死亡 / 落地生成 ----
class CapsBurst extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		const c = CAPS_CELLS.e6;
		this.puff = this.addSystem( rateSystem( { life: [ 0.4, 0.7 ], speed: [ 0.2, 0.6 ], startSize: [ 0.06, 0.1 ], radius: 0.02, material: additiveMaterial( null, { emissive: 0.2 } ),
			tint: [ 0.55, 0.5, 0.45, 0.6 ], shade: { shape: 'softDot' } } ), { layer: 'ambient' } );
		this.burst = this.addSystem( rateSystem( { life: 3, speed: [ 2, 3.5 ], startSize: 0.07, radius: 0.05, material: additiveMaterial( null, { emissive: 0.7 } ),
			tint: [ 1, 0.7, 0.3, 1 ], force: [ 0, - 1, 0, 9.8 ], shade: { shape: 'softDot', hdr: 2 } } ), {
			layer: 'sparks', bursts: c.bursts,
			onFloor: { puff: this.puff, puffCount: 5, cap: c.floorCap, kill: true },
			onDeath: { child: 'pop', chance: 0.5, cap: c.popCap }
		} );

	}

	start() {

		this.burst.ps.emitter.position.copy( CAPS_CELLS.e6.at );
		this.puff.ps.emitter.position.copy( CAPS_CELLS.e6.at );
		this.fire( this.burst );
		this.t = 0;

	}

	update( dt ) {

		this.t += dt.core;
		return this.t < 2.5;

	}

}

class CapsPop extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		const m = new MeshBasicNodeMaterial( { transparent: true, depthWrite: false, blending: AdditiveBlending } );
		m.colorNode = vec4( color( 0xffc070 ).mul( 2.5 ), 1 );
		this.core = this.addMesh( new Mesh( new SphereGeometry( 0.06, 10, 8 ), m ), 0.8 );

	}

	start( p ) {

		this.core.position.copy( p.position );
		this.core.visible = true;
		this.t = 0;

	}

	update( dt ) {

		this.t += dt.core;
		return this.t < 0.25;

	}

}

// ---- E11：沿路径依次出生 + 发射率曲线 ----
class CapsSweep extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		const mat = () => additiveMaterial( null, { emissive: 0.6 } );
		this.sweep = this.addSystem( rateSystem( { life: 5, speed: 0, startSize: 0.08, radius: 0, material: mat(), tint: [ 0.5, 0.9, 1, 1 ], shade: { shape: 'softDot', hdr: 1.5 } } ), { layer: 'core' } );
		this.rated = this.addSystem( rateSystem( { life: 5, speed: [ 0.1, 0.3 ], startSize: 0.05, radius: 0.15, material: mat(), tint: [ 1, 0.85, 0.4, 1 ], shade: { shape: 'softDot' } } ), {
			layer: 'core', baseRate: CAPS_CELLS.e11.baseRate, rateCurve: E11_RATE
		} );

	}

	start() {

		const c = CAPS_CELLS.e11;
		this.rated.ps.emitter.position.copy( c.rateAt );
		this.rated.phase = 1;
		this.emitSweep( this.sweep, { points: c.path, count: c.count, duration: c.duration } );
		this.t = 0;

	}

	update( dt ) {

		this.t += dt.core;
		return this.t < 3.5;

	}

}

function capsDef( id, Cls, extra = {} ) {

	return { id, priority: PRIORITY.ambient, maxPool: 1, preload: 1, budget: { maxParticles: 400 }, timeline: { first: 0, last: 0, end: 2.2 },
		factory: ( director, def ) => new Cls( director, def ), ...extra };

}

export const CAPS = {
	id: 'CAPS',
	name: '引擎能力验证（E1–E7）',
	covers: 'P2C-ENG-1',
	style: '测试',
	recipes: 'K01 shade',
	cycle: CYCLE,
	effectIds: { fireball: [], impact: [ 'caps.e1', 'caps.e2', 'caps.e3', 'caps.e4', 'caps.e5', 'caps.e6', 'caps.e6.pop', 'caps.e7', 'caps.e11' ] }, // lab.js 按这两组统计粒子峰值

	setup( { director, stage } ) {

		director.register( capsDef( 'caps.e1', CapsShade ) );
		director.register( capsDef( 'caps.e2', CapsTrail ) );
		director.register( capsDef( 'caps.e3', CapsDistort ) );
		director.register( capsDef( 'caps.e4', CapsBloom ) );
		director.register( capsDef( 'caps.e5', CapsKeys ) );
		director.register( capsDef( 'caps.e6', CapsBurst, { children: { pop: 'caps.e6.pop' } } ) );
		director.register( capsDef( 'caps.e6.pop', CapsPop, { maxPool: 4, preload: 3 } ) );
		director.register( capsDef( 'caps.e11', CapsSweep ) );
		director.register( crackDecalDef( { id: 'caps.e7', maxPool: 1, life: CAPS_CELLS.e7.life, size: CAPS_CELLS.e7.size, pattern: { seed: 5 } } ) );
		let nextAt = 0, casts = 0;
		const handles = {};
		const hook = ( h, d ) => {

			if ( d.time + 1e-9 >= nextAt ) {

				casts += 1;
				handles.e1 = d.spawn( 'caps.e1', {} );
				handles.e2 = d.spawn( 'caps.e2', {} );
				handles.e3 = d.spawn( 'caps.e3', {} );
				handles.e4 = d.spawn( 'caps.e4', {} );
				handles.e5 = d.spawn( 'caps.e5', {} );
				handles.e6 = d.spawn( 'caps.e6', { floorY: 0 } );
				handles.e7 = d.spawn( 'caps.e7', { position: CAPS_CELLS.e7.at, floorY: 0 } );
				handles.e11 = d.spawn( 'caps.e11', {} );
				nextAt += CYCLE;

			}

		};

		const find = ( id ) => {

			for ( const s of director.kernel.active() ) if ( s.instance && s.instance.def.id === id ) return s.instance;
			return null;

		};

		const project = ( p, half ) => {

			const cam = stage.camera;
			const v = new Vector3();
			const corners = [ [ - half, - half ], [ half, - half ], [ - half, half ], [ half, half ] ].map( ( [ dx, dy ] ) => {

				v.set( p.x + dx, p.y + dy, p.z ).project( cam );
				return [ ( v.x + 1 ) / 2, ( 1 - v.y ) / 2 ];

			} );
			const xs = corners.map( ( c ) => c[ 0 ] ), ys = corners.map( ( c ) => c[ 1 ] );
			return [ Math.min( ...xs ), Math.min( ...ys ), Math.max( ...xs ), Math.max( ...ys ) ];

		};

		const projectGround = ( p, half ) => {

			const cam = stage.camera;
			const v = new Vector3();
			const pts = [ [ - half, - half ], [ half, - half ], [ - half, half ], [ half, half ] ].map( ( [ dx, dz ] ) => {

				v.set( p.x + dx, p.y, p.z + dz ).project( cam );
				return [ ( v.x + 1 ) / 2, ( 1 - v.y ) / 2 ];

			} );
			return [ Math.min( ...pts.map( ( q ) => q[ 0 ] ) ), Math.min( ...pts.map( ( q ) => q[ 1 ] ) ), Math.max( ...pts.map( ( q ) => q[ 0 ] ) ), Math.max( ...pts.map( ( q ) => q[ 1 ] ) ) ];

		};

		const caps = {
			boxes() {

				const c = CAPS_CELLS.e1, half = c.size / 2, c3 = CAPS_CELLS.e3;
				return {
					e1: { ramp: project( c.ramp, half ), ring: project( c.ring, half ), erode: project( c.erode, half ), node: project( c.node, 0.55 ), premult: project( c.premult, half ), fade: project( c.fade, half ), ghost: project( c.ghost, half ) },
					e3: { wave: project( c3.wave, c3.waveSize / 2 ), haze: project( c3.haze, c3.hazeSize[ 1 ] / 2 ) },
					e4: { a: project( CAPS_CELLS.e4.a, CAPS_CELLS.e4.box / 2 ), b: project( CAPS_CELLS.e4.b, CAPS_CELLS.e4.box / 2 ) },
					e7: projectGround( CAPS_CELLS.e7.at, CAPS_CELLS.e7.size / 2 )
				};

			},
			e11() {

				const inst = find( 'caps.e11' );
				if ( ! inst ) return null;
				const sw = inst.sweep.ps, rt = inst.rated.ps;
				const xs = [];
				for ( let i = 0; i < sw.particleNum; i ++ ) xs.push( +sw.particles[ i ].position.x.toFixed( 4 ) );
				return { t: inst.t, swept: sw.particleNum, xs, rated: rt.particleNum, rate: inst.rated.rate ? inst.rated.rate.value : null };

			},
			e7() {

				const inst = find( 'caps.e7' );
				if ( ! inst ) return null;
				const L = inst.layers, ms = [ L.debris, L.dark, L.glow ];
				const sameXform = ms.every( ( m ) => Math.abs( m.position.x - ms[ 0 ].position.x ) < 1e-9 && Math.abs( m.position.z - ms[ 0 ].position.z ) < 1e-9
					&& m.rotation.y === ms[ 0 ].rotation.y && m.scale.x === ms[ 0 ].scale.x );
				return { t: inst.t, mask: inst.uMask.value, hdr: inst.uHdr.value, glowVisible: L.glow.visible, sameXform, oneTexture: !! inst.tex, layerList: director.layerManifest ? director.layerManifest( 'caps.e7' ) : null };

			},
			e6() {

				const inst = find( 'caps.e6' );
				if ( ! inst ) return null;
				const b = inst.burst;
				let sx = 0;
				for ( let i = 0; i < b.ps.particleNum; i ++ ) sx += b.ps.particles[ i ].position.x + 3 * b.ps.particles[ i ].position.y;
				return { live: b.ps.particleNum, released: b.table.next, floorEvents: b.events.floor, deathEvents: b.events.death, puffLive: inst.puff.ps.particleNum,
					pops: director._spawnIndex.get( 'caps.e6.pop' ) || 0, sig: +sx.toFixed( 6 ), t: inst.t };

			},
			e5() {

				const inst = find( 'caps.e5' );
				if ( ! inst ) return null;
				const h = inst.history;
				let peak = 0, peakT = 0;
				for ( const [ t, sc ] of h ) if ( sc > peak ) {

					peak = sc;
					peakT = t;

				}

				const mismatch = h.reduce( ( m, [ t, sc, g ] ) => Math.max( m, Math.abs( sc - E5_SCALE.at( t ) ), Math.abs( g - E5_GLOW.at( t ) ) ), 0 );
				return { steps: h.length, peak, peakT, glowAt04: E5_GLOW.at( 0.4 ), mismatch, rgb: inst.rgb.slice(), t: inst.t };

			},
			e3() {

				const inst = find( 'caps.e3' );
				return { gain: distortionGain.value, max: DISTORTION_MAX, pipeDistortion: !! director._distortion,
					waveVisible: inst ? inst.waveMesh.visible : null, hazeVisible: inst ? inst.hazeMesh.visible : null, amp: inst ? inst.wave.uniforms.amp.value : null };

			},
			e2() {

				const inst = find( 'caps.e2' );
				if ( ! inst ) return null;
				const c = CAPS_CELLS.e2;
				const ps = inst.trail.ps;
				const xs = [];
				for ( let i = 0; i < ps.particleNum; i ++ ) xs.push( ps.particles[ i ].position.x );
				xs.sort( ( a, b ) => a - b );
				let maxGap = 0;
				for ( let i = 1; i < xs.length; i ++ ) maxGap = Math.max( maxGap, xs[ i ] - xs[ i - 1 ] );
				return { count: xs.length, maxGap, first: xs[ 0 ] ?? null, last: xs[ xs.length - 1 ] ?? null, from: c.from.x, to: c.to.x, spacing: c.spacing,
					countAtStop: inst.countAtStop, countLater: inst.countLater, t: inst.t };

			},
			e1() {

				const inst = find( 'caps.e1' );
				if ( ! inst ) return null;
				const br = director.batch;
				const out = { batches: br.batches.length, emptyBatches: br.batches.filter( ( b ) => b.systems.size === 0 ).length };
				for ( const k of [ 'ramp', 'ring', 'erode', 'node', 'premult' ] ) {

					const ps = inst[ k ].ps;
					const bi = br.systemToBatchIndex.get( ps );
					const b = br.batches[ bi ];
					out[ k ] = { batch: bi, keyed: !! ( b && b.material.userData.vfxShadeKey === shadeOf( ps.rendererSettings.material ).key ), live: ps.particleNum };

				}

				return out;

			}
		};

		return {
			hook,
			caps,
			reset() {

				nextAt = 0;
				casts = 0;

			},
			hitTime: 1.0,
			endTime: null,
			casts: () => casts
		};

	}
};
