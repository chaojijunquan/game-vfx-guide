// C07 —— 格挡命中（普通 / 精防两档；D4「护盾受击」，N11 格挡 1.0–1.1 s，S6 霓虹，arcane 色槽）
// 出处：XSXB-Slash examples/parry_fable/recipe.json（MIT，G2 §1.7）的两档结构 —— 普通：星芒 + 闪光圈 + 瞬时光 + 火花 70；
//   精防：更亮更利的星芒与闪光圈、火花 105，另加拖尾丝、墨烟 + 暗火花、碎屑、热浪折射环；顿帧 65 / 85 ms。数值按本引擎的尺度重新定过
//   （shield-core.js PARRY 的注释）。护盾上的波纹由 M03 护盾画（impact 放进受击环形缓冲），这里只画接触点上的东西。
//
// 一次格挡 = 一个实例，从接触那一帧开始（core 时钟）：
//   0        闪光（星芒 + 闪光圈 + 白热芯，朝相机的面片，maskNode 只留看得见的片元）、瞬时光、hit 事件（顿帧 / 震屏建议值，只发事件）、
//            护盾波纹；火花 / 电弧碎光 / 拖尾丝 / 暗火花 / 碎屑在 sparks 时钟第一次走动的那一步发出（游戏执行顿帧时 = 顿帧结束那一步）
//   0.03 s   墨烟（精防）从接触点贴着盾面翻出来，0.6–0.9 s 散掉；热浪环（精防、high）0–0.33 s
//   1.05 s   回收（N11 模板 1.0–1.1 s；电弧碎光、墨烟、碎屑都在这之前散完）
// 「普通」和「精防」一眼分得出：精防的星芒大 30%、亮 30%、更细更利（加一层 45° 的小十字），闪光圈更大更实，火花多一半、
//   多出拖尾丝和墨烟（暗层压在亮火花后面，反差更硬）；两档都不铺满屏幕（星芒 0.34 / 0.44 m）。
// 三档（设计书 D4 行）：热浪只 high；拖尾丝、碎屑 med 及以上；墨烟三档都有（low × 0.3，Director 档位乘子）。
// 贴图：ink_puff（墨烟，shield.py 代码生成）、ash_flakes（碎屑形状，dissolve.py）。要先 loadAtlasSet。
import { Mesh, PlaneGeometry, MeshBasicNodeMaterial, AdditiveBlending, DoubleSide, Vector3, Quaternion, Color } from 'three/webgpu';
import { uniform, uv, vec2, float, abs, exp, max, mix, pow, smoothstep, color } from 'three/tsl';
import { VFXInstance, PRIORITY } from '../director.js';
import { RENDER_ORDER } from '../shade-core.js';
import { radialTexture } from '../textures.js';
import { atlasTexture } from '../atlas.js';
import { PALETTE } from '../palette.js';
import { shockwaveMaterial, DISTORTION_MAX } from '../distortion.js';
import { burstSystem, trailSystem, additiveMaterial, premultMaterial, gradient, curveKeys, RenderMode, ConeEmitter } from './K01-quarks.js';
import { shieldOf } from './M03-shield.js';
import { PARRY, parryGrade, parryLayerOn, flashGain, flashRingFade, flashRingRadius } from './shield-core.js';

export { PARRY, parryGrade, parryLayerOn, flashGain, flashRingFade, flashRingRadius };

const ARC = PALETTE.arcane;
const AXIS_Z = new Vector3( 0, 0, 1 );
const ZERO_DT = Object.freeze( { h: 0, core: 0, sparks: 0, ambient: 0 } );
const HI = new Color( ARC.core ).lerp( new Color( ARC.main ), 0.4 ).getHex(); // hi 槽（palette.js：core 与 main 按 0.4 混）
const lin = ( hex, k = 1 ) => {

	const c = new Color( hex );
	return [ c.r * k, c.g * k, c.b * k ];

};

/**
 * 画法参数（看图定）：
 *   flash    闪光面片：tilt 星芒倾角、aa 边缘柔化、cross 精防多出的 45° 小十字（相对主星芒的大小）、ringW 闪光圈宽、
 *            glow 白热芯（半径、亮度）、toCam 往相机挪多少米（盖在盾面上，不被盾的网格线切）
 *   arcs     电弧碎光：沿盾面滑开、慢慢熄灭的碎亮点（两档都有，撑住 0.3–1.0 s 这一段，暗场里不会一下子空掉）
 *   ink      墨烟：size 起止、alpha（XSXB 0.78）、lift 上浮、色 / 受光
 *   寿命都按「1.05 s 内散完」定：sparks 层在自己和后面两次格挡的顿帧里各冻 6 步（85 ms 按整步走 = 0.1 s；0.4 s 一下），
 *            碎屑 0.033 + 0.1 + 0.7 + 0.2 ≈ 1.03 s、墨烟（ambient 层不冻）0.1 + 0.03 + 0.75 ≈ 0.88 s
 *            （第 3 版碎屑 0.92 s 时实测拖到 1.1 s 才回收；第 4 版 0.75 s 实测 1.083 s，改 0.7 s）
 *   inkSparks / debris   暗火花、碎屑：after = 比火花晚几秒发（sparks 时钟）；碎屑 bounce 落地反弹（XSXB 0.32）
 *   haze     热浪环：size（直径，米）、life、thickness
 */
export const PARRY_LOOK = Object.freeze( {
	flash: { tilt: 0.38, aa: 0.03, cross: 0.55, ringW: 0.05, glow: [ 0.07, 0.6 ], toCam: 0.12 },
	sparks: { width: [ 0.008, 0.016 ], stretch: 0.028, gravity: 3.2, radius: 0.09 },
	arcs: { life: [ 0.3, 0.65 ], speed: [ 0.5, 2.0 ], size: [ 0.02, 0.045 ], damp: 2.8 },
	strands: { life: [ 0.28, 0.5 ], speed: [ 3.2, 6.2 ], width: 0.016, seconds: 0.2, cone: 0.84, damp: 3.2, gravity: 2.4, hdr: 2.2 },
	ink: { life: [ 0.5, 0.75 ], size: [ 0.06, 0.1 ], grow: 2.8, speed: [ 0.6, 1.3 ], ring: 0.26, angle: 1.45, alpha: 0.78, lift: 0.35, delay: 0.03, color: 0x1a0c26 },
	inkSparks: { life: [ 0.14, 0.34 ], speed: [ 1.6, 5.5 ], width: [ 0.012, 0.022 ], after: 0.05 },
	debris: { life: [ 0.5, 0.7 ], size: [ 0.025, 0.05 ], speed: [ 1.2, 4.8 ], gravity: 9.8, bounce: 0.32, after: 0.033 },
	haze: { size: 1.3, life: 0.33, thickness: 0.18 }
} );

const L = PARRY_LOOK;

/** 层清单（E8，接触帧 = 0）。精防独有的层（strands / ink / debris / haze）普通档不出；hdr > 4 的只有星芒（0.11–0.135 s，瞬时）。 */
export const PARRY_LAYER_LIST = Object.freeze( [
	{ id: 'flash', role: 'flash', start: 0, life: PARRY.grades.perfect.star.life * 1.75, blend: 'additive', hdr: PARRY.grades.perfect.star.hdr, parts: 'flash' },
	{ id: 'light', role: 'light', start: 0, life: 0.21, blend: 'none', hdr: 0 },
	{ id: 'sparks', role: 'sparks', start: 0, life: 0.25, blend: 'additive', hdr: 3, parts: [ 'sparks', 'strands' ] },
	{ id: 'arcs', role: 'body', start: 0.01, life: L.arcs.life[ 1 ], blend: 'additive', hdr: 2.4, parts: 'arcs' },
	{ id: 'ink', role: 'smoke', start: L.ink.delay, life: L.ink.life[ 1 ], blend: 'premult', hdr: 0.6, parts: [ 'ink', 'inkSparks' ] },
	{ id: 'debris', role: 'core', start: 0.02, life: L.debris.life[ 1 ], blend: 'premult', hdr: 1.2, parts: 'debris' },
	{ id: 'haze', role: 'distortion', start: 0, life: L.haze.life, blend: 'none', hdr: 0, parts: 'haze' }
] );

/** 细芒四角星：(|x|^k + |y|^k)^(1/k) < size，k = 0.42 比 M11 的星形（k = 0.5）芒更细、腰更收（精防要「利」，第 5 版 k = 0.5 时芯糊成一块方的亮斑）。 */
function thinStar( p, size, aa ) {

	const k = 0.42;
	const d = pow( pow( abs( p.x ).add( 1e-5 ), k ).add( pow( abs( p.y ).add( 1e-5 ), k ) ), 1 / k );
	return float( 1 ).sub( smoothstep( size.sub( aa ), size, d ) );

}

/** 闪光面片材质（加法）：星芒（精防多一层 45° 小十字）+ 闪光圈 + 白热芯。U：star（芒尖，面片半边长 = 1）、starGain、cross、ringR、ringW、ringA、glow。 */
function flashMaterial( U ) {

	const F = L.flash;
	const m = new MeshBasicNodeMaterial( { transparent: true, depthWrite: false, blending: AdditiveBlending, side: DoubleSide } );
	const p = uv().mul( 2 ).sub( 1 );
	const rot = ( a ) => vec2( p.x.mul( Math.cos( a ) ).add( p.y.mul( Math.sin( a ) ) ), p.y.mul( Math.cos( a ) ).sub( p.x.mul( Math.sin( a ) ) ) );
	const q = rot( F.tilt ), q2 = rot( F.tilt + Math.PI / 4 );
	const on = smoothstep( 0.01, 0.03, U.star );
	const star = thinStar( q, U.star, float( F.aa ) ).mul( on );
	const hot = thinStar( q, U.star.mul( 0.3 ), float( F.aa ) ).mul( on );
	const cross = thinStar( q2, U.star.mul( U.cross ), float( F.aa ) ).mul( on ).mul( smoothstep( 0.01, 0.05, U.cross ) );
	const r = p.length();
	const x = r.sub( U.ringR ).div( U.ringW );
	const ring = exp( x.mul( x ).negate() ).mul( U.ringA ).mul( float( 1 ).sub( smoothstep( 0.92, 1.0, r ) ) );
	const glow = exp( r.div( F.glow[ 0 ] ).pow( 2 ).negate() ).mul( U.glow );
	const s = max( star, cross.mul( 0.8 ) );
	// 芒身亮度只给芯的一半：芯是白热的一点，芒是品红的细刺（全按芯的亮度给时整颗星在色调映射后一片白）
	const rgb = mix( color( ARC.main ).mul( 0.5 ), color( ARC.core ), max( hot, cross.mul( 0.5 ) ) ).mul( s.mul( U.starGain ) )
		.add( mix( color( ARC.main ), color( HI ), exp( x.mul( x ).mul( - 3 ) ) ).mul( ring.mul( 1.5 ) ) )
		.add( color( HI ).mul( glow ) );
	const a = max( max( s.mul( U.starGain.min( 1 ) ), ring ), glow.min( 1 ) );
	m.colorNode = rgb;
	m.opacityNode = a;
	m.maskNode = rgb.r.add( rgb.b ).greaterThan( 0.02 );
	m.name = 'vfx:parry:flash';
	return m;

}

// 墨烟（预乘）：ink_puff 图集 R 浓淡、G 团块受光、B 侵蚀键、A 覆盖。出生那一下被闪光照着带一点品红，之后是深紫黑；按 B 从边缘往里被吃掉
const INK_LIGHT = uniform( 0.3 );
function inkNode( { age, tex, a } ) {

	const thr = mix( float( 0.04 ), float( 0.92 ), age.pow( 1.2 ) );
	const keep = smoothstep( thr, thr.add( 0.16 ), tex.b );
	const alpha = a.mul( keep ).mul( L.ink.alpha ).mul( tex.r.mul( 0.5 ).add( 0.5 ) );
	const lit = tex.g.mul( 0.7 ).add( 0.3 ).mul( INK_LIGHT );
	const ink = color( L.ink.color ).mul( lit.mul( 1.4 ).add( 0.15 ) );
	// 出生那一下被闪光照亮（品红），之后边缘一直挂一圈很淡的盾光：暗场里墨烟靠这圈边读出来，不是一团看不见的黑
	const glow = color( ARC.main ).mul( float( 1 ).sub( smoothstep( 0, 0.22, age ) ).mul( tex.r ).mul( 0.55 )
		.add( float( 1 ).sub( tex.r ).mul( 0.16 ).mul( float( 1 ).sub( age ) ) ) );
	return { rgb: ink.add( glow ).mul( alpha ), a: alpha };

}

// 暗火花（预乘）：深紫黑的细针，压在亮火花后面
function inkSparkNode( { age, a } ) {

	const alpha = a.mul( 0.85 ).mul( float( 1 ).sub( smoothstep( 0.6, 1, age ) ) );
	return { rgb: color( 0x12081c ).mul( alpha ), a: alpha };

}

// 碎屑（预乘）：ash_flakes 的形状，暗紫金属碎片，刚崩出来时边缘一圈品红余热
function debrisNode( { age, tex, a } ) {

	const lit = INK_LIGHT.mul( tex.b.mul( 0.6 ).add( 0.4 ) ).mul( tex.g.mul( 0.5 ).add( 0.5 ) );
	const base = color( 0x3a3048 ).mul( lit.mul( 1.8 ).add( 0.08 ) );
	const heat = float( 1 ).sub( smoothstep( 0, 0.35, age ) ).mul( tex.r );
	const glow = mix( color( HI ), color( ARC.main ), smoothstep( 0, 0.15, age ) ).mul( heat.mul( 1.5 ) );
	return { rgb: base.add( glow ).mul( a ), a };

}

const SPARK_RAMP = Object.freeze( [ [ 0, ARC.core ], [ 0.25, HI ], [ 0.6, ARC.main ], [ 1, ARC.accent ] ] );

const _dir = new Vector3(), _n = new Vector3(), _ref = new Vector3(), _toCam = new Vector3(), _up = new Vector3( 0, 1, 0 );

export class ParryInstance extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		// 闪光面片：每个实例自己的几何（dispose 时一起释放）
		this.FU = { star: uniform( 0 ), starGain: uniform( 0 ), cross: uniform( 0 ), ringR: uniform( 0 ), ringW: uniform( L.flash.ringW ), ringA: uniform( 0 ), glow: uniform( 0 ) };
		this.flashMesh = this.addMesh( new Mesh( new PlaneGeometry( 2, 2 ), flashMaterial( this.FU ) ), 1 );
		this.flashMesh.renderOrder = RENDER_ORDER.flash;
		const G = PARRY.grades.perfect, SP = L.sparks;
		const dot = radialTexture( { size: 16, power: 1.0 } );
		this.sparks = this.addSystem( burstSystem( {
			material: additiveMaterial( dot, { emissive: 0.8 } ),
			life: G.life, speed: G.speed, startSize: SP.width, shape: new ConeEmitter( { radius: SP.radius, thickness: 1, angle: 1.05 } ),
			renderMode: RenderMode.StretchedBillBoard, streak: { seconds: SP.stretch },
			// 出生透明：顿帧冻住的那几帧看不到一团刺，放开后才淡入
			color: gradient( [ [ 0, 1, 1, 1, 0 ], [ 0.1, 1, 1, 1, 1 ], [ 0.7, 1, 1, 1, 1 ], [ 1, 1, 1, 1, 0 ] ] ),
			size: curveKeys( [ [ 0, 1 ], [ 0.6, 0.8 ], [ 1, 0.25 ] ] ),
			shade: { ramp: SPARK_RAMP, hdr: [ [ 0, 3 ], [ 1, 1.2 ] ] },
			force: [ 0, - 1, 0, SP.gravity ], damp: G.damp, renderOrder: RENDER_ORDER.sparks
		} ), { layer: 'sparks', baseBurst: G.sparks } );
		const A = L.arcs;
		this.arcs = this.addSystem( burstSystem( {
			material: additiveMaterial( dot, { emissive: 0.8 } ),
			life: A.life, speed: A.speed, startSize: A.size, shape: new ConeEmitter( { radius: 0.08, thickness: 1, angle: 1.35 } ),
			color: gradient( [ [ 0, 1, 1, 1, 0 ], [ 0.06, 1, 1, 1, 1 ], [ 0.75, 1, 1, 1, 0.8 ], [ 1, 1, 1, 1, 0 ] ] ),
			size: curveKeys( [ [ 0, 1 ], [ 0.5, 0.7 ], [ 1, 0.2 ] ] ),
			shade: { shape: 'spark', ramp: [ [ 0, HI ], [ 0.35, ARC.main ], [ 1, ARC.accent ] ], hdr: [ [ 0, 2.4 ], [ 0.4, 1.3 ], [ 1, 0.4 ] ] },
			force: [ 0, - 1, 0, 0.8 ], damp: A.damp, turbulence: { scale: 0.6, strength: 1.4, timeScale: 1.2, seed: 71 }, renderOrder: RENDER_ORDER.sparks
		} ), { layer: 'sparks', baseBurst: G.arcs } );
		const T = L.strands;
		this.strands = this.addSystem( trailSystem( {
			burst: true, duration: 3, life: T.life, speed: T.speed, startSize: T.width, length: { seconds: T.seconds },
			width: [ [ 0, 1 ], [ 1, 0 ] ], alpha: [ [ 0, 1 ], [ 1, 0 ] ],
			shape: new ConeEmitter( { radius: 0.03, angle: T.cone } ), material: additiveMaterial( null, { emissive: 0.9 } ),
			tint: [ ...lin( HI, T.hdr ), 1 ],
			color: gradient( [ [ 0, 1, 1, 1, 0 ], [ 0.05, 1, 1, 1, 1 ], [ 0.55, 0.85, 0.55, 0.95, 0.9 ], [ 1, 0.5, 0.2, 0.7, 0 ] ] ),
			force: [ 0, - 1, 0, T.gravity ], damp: T.damp, renderOrder: RENDER_ORDER.sparks
		} ), { layer: 'sparks', baseBurst: G.strands } );
		const I = L.ink;
		this.ink = this.addSystem( burstSystem( {
			material: premultMaterial( atlasTexture( 'ink_puff' ), { emissive: 0.2 } ),
			// 从接触点周围一圈（半径 ring）出生、贴着盾面往外翻（锥角 83°）：10 团各走各的，不在接触点上叠成一坨（第 3 版 overdraw 拆分：墨烟叠 5.6 层）
			life: I.life, speed: I.speed, startSize: I.size, shape: new ConeEmitter( { radius: I.ring, thickness: 0.2, angle: I.angle } ),
			rotation: [ 0, Math.PI * 2 ], spin: [ - 1.2, 1.2 ],
			color: gradient( [ [ 0, 1, 1, 1, 0 ], [ 0.08, 1, 1, 1, 1 ], [ 1, 1, 1, 1, 1 ] ] ),
			size: curveKeys( [ [ 0, 0.55 ], [ 0.25, 0.55 + ( I.grow - 0.55 ) * 0.7 ], [ 1, I.grow ] ] ),
			force: [ 0, 1, 0, I.lift ], damp: 2.6, turbulence: { scale: 0.9, strength: 0.7, timeScale: 0.6, seed: 83 },
			shade: { tiles: { cols: 2, rows: 2, random: true, loops: 0 }, node: inkNode }, renderOrder: RENDER_ORDER.smoke + 3
		} ), { layer: 'ambient', baseBurst: G.ink, sortEvery: 4 } );
		const IS = L.inkSparks;
		this.inkSparks = this.addSystem( burstSystem( {
			material: premultMaterial( radialTexture( { size: 16, power: 0.8, premultiplied: true } ), { emissive: 0 } ),
			life: IS.life, speed: IS.speed, startSize: IS.width, shape: new ConeEmitter( { radius: 0.05, thickness: 1, angle: 0.95 } ),
			renderMode: RenderMode.StretchedBillBoard, streak: { seconds: 0.05 },
			color: gradient( [ [ 0, 1, 1, 1, 0 ], [ 0.1, 1, 1, 1, 1 ], [ 1, 1, 1, 1, 1 ] ] ),
			size: curveKeys( [ [ 0, 1 ], [ 1, 0.4 ] ] ),
			shade: { shape: 'spark', node: inkSparkNode }, force: [ 0, - 1, 0, 2.5 ], damp: 6, renderOrder: RENDER_ORDER.sparks - 1
		} ), { layer: 'sparks', baseBurst: G.inkSparks } );
		const D = L.debris;
		this.debris = this.addSystem( burstSystem( {
			material: premultMaterial( atlasTexture( 'ash_flakes' ), { emissive: 0.3 } ),
			life: D.life, speed: D.speed, startSize: D.size, shape: new ConeEmitter( { radius: 0.06, thickness: 1, angle: 1.1 } ),
			rotation: [ 0, Math.PI * 2 ], spin: [ - 14, 14 ],
			color: gradient( [ [ 0, 1, 1, 1, 0 ], [ 0.04, 1, 1, 1, 1 ], [ 0.85, 1, 1, 1, 1 ], [ 1, 1, 1, 1, 0 ] ] ),
			size: curveKeys( [ [ 0, 1 ], [ 0.8, 1 ], [ 1, 0.5 ] ] ),
			shade: { tiles: { cols: 4, rows: 4, random: true, loops: 0 }, node: debrisNode },
			force: [ 0, - 1, 0, D.gravity ], damp: 1.2, renderOrder: RENDER_ORDER.sparks - 2
		} ), { layer: 'sparks', baseBurst: G.debris, onFloor: { bounce: D.bounce, friction: 0.55 } } );
		// 热浪折射环（high）：扰动网格，自己一份平面几何；片元只在环带里（maskNode）
		const H = L.haze;
		this.wave = shockwaveMaterial( { thickness: H.thickness } );
		const wq = uv().mul( 2 ).sub( 1 ), wr = wq.length();
		const wring = float( 1 ).sub( smoothstep( 0, H.thickness, abs( wr.sub( this.wave.uniforms.progress ) ) ) ).mul( float( 1 ).sub( smoothstep( 0.92, 1, wr ) ) );
		this.wave.material.maskNode = wring.mul( this.wave.uniforms.amp ).greaterThan( 1e-5 );
		this.haze = this.addDistortion( new Mesh( new PlaneGeometry( 1, 1 ), this.wave.material ) );
		this.point = new Vector3();
		this.normal = new Vector3();
		this.out = new Vector3();
		this.lightPos = new Vector3();
		this._q = new Quaternion();

	}

	/**
	 * params：
	 *   shield     护盾句柄（M03 shieldDef 的 spawn 返回值）或实例：接触点投到它的椭球面上，波纹放进它的受击环形缓冲
	 *   point      接触点（世界坐标；有 shield 时会投到盾面上）
	 *   dir        来袭方向（攻击者 → 接触点，单位向量；火花朝反射方向偏）
	 *   normal     没有护盾时的接触面法线（缺省 = −dir）
	 *   grade      'normal' | 'perfect'
	 *   index      第几下（原样带进 hit 事件）
	 */
	start( p ) {

		const d = this.director, S = this.scale;
		this.grade = parryGrade( p.grade );
		const G = this.G = PARRY.grades[ this.grade ];
		this.t = 0;
		this.inkFired = false;
		this.flash = d.requestFlash( 1 );
		_dir.set( p.dir ? p.dir.x : 1, p.dir ? p.dir.y : 0, p.dir ? p.dir.z : 0 ).normalize();
		const sh = shieldOf( p.shield );
		this.hit = null;
		if ( sh ) this.hit = sh.impact( { point: p.point, grade: this.grade, flash: this.flash } );
		if ( this.hit ) {

			this.point.copy( this.hit.point );
			this.normal.copy( this.hit.normal );
			this.ringSlot = this.hit.slot;

		} else {

			this.point.copy( p.point );
			if ( p.normal ) this.normal.copy( p.normal ).normalize();
			else this.normal.copy( _dir ).negate();
			this.ringSlot = - 1;

		}

		// 火花往哪喷：法线和反射方向之间，略往上
		_ref.copy( _dir ).reflect( this.normal );
		this.out.copy( this.normal ).multiplyScalar( 0.6 ).addScaledVector( _ref, 0.4 ).addScaledVector( _up, 0.15 ).normalize();
		d.emitHit( this, { point: this.point, power: G.power, index: p.index ?? 0, role: this.grade === 'perfect' ? 'perfect' : 'block', dir: _dir, shake: G.shake, hitStop: G.hitStop } );

		const q = this._q.setFromUnitVectors( AXIS_Z, this.out );
		const tier = d.tier;
		const place = ( e, along = 0.02 ) => {

			e.ps.emitter.position.copy( this.point ).addScaledVector( this.normal, along * S );
			e.ps.emitter.quaternion.copy( q );

		};

		place( this.sparks );
		place( this.arcs, 0.03 );
		this.strandsOn = G.strands > 0 && parryLayerOn( 'strands', tier );
		if ( this.strandsOn ) place( this.strands, 0.04 );
		if ( G.inkSparks > 0 ) place( this.inkSparks, 0.03 );
		this.debrisOn = G.debris > 0 && parryLayerOn( 'debris', tier );
		if ( this.debrisOn ) place( this.debris, 0.05 );
		this.burst = false; // sparks 层的几样等 sparks 时钟走起来再发（见 _burst）

		// 墨烟晚 0.03 s（ink.delay）：从接触点贴着盾面翻出来，锥轴取法线（不跟火花一起喷远）
		this.ink.ps.emitter.position.copy( this.point ).addScaledVector( this.normal, 0.04 * S );
		this.ink.ps.emitter.quaternion.copy( this._q.setFromUnitVectors( AXIS_Z, this.normal ) );
		const amb = d.ambientLight( 0.5 );
		INK_LIGHT.value = amb.lum === null ? 0.3 : Math.min( 1.1, Math.max( 0.12, amb.lum * 1.4 ) );
		// 闪光面片与热浪：朝相机，往相机挪一点
		_toCam.subVectors( d.camera.position, this.point ).normalize();
		const F = L.flash;
		this.flashMesh.position.copy( this.point ).addScaledVector( this.normal, 0.03 * S ).addScaledVector( _toCam, F.toCam * S );
		this.extent = Math.max( G.star.size, G.ring.size ) * 1.12 * S;
		this.flashMesh.scale.setScalar( this.extent );
		this.flashMesh.visible = this.flash > 0;
		this.FU.cross.value = this.grade === 'perfect' ? F.cross : 0;
		this.hazeOn = G.haze && parryLayerOn( 'haze', tier );
		this.haze.position.copy( this.point ).addScaledVector( _toCam, 0.05 * S );
		this.haze.scale.setScalar( L.haze.size * S );
		this.showDistortion( this.haze, false );
		if ( this.flash > 0 ) {

			this.lightPos.copy( this.point ).addScaledVector( _toCam, 0.18 * S ).addScaledVector( this.normal, 0.1 * S );
			d.light( { position: this.lightPos, color: ARC.main, intensity: G.light.intensity * this.flash * S * S, distance: G.light.distance * S,
				env: { attack: 0.01, hold: 0.025, release: G.light.release, releaseEase: 'outQuad' } } );

		}

		this.update( ZERO_DT );

	}

	/**
	 * sparks 层的火花、电弧碎光、拖尾丝、暗火花、碎屑：在 sparks 时钟第一次走动的那一步发出。游戏执行顿帧时（Director.setHitStop），
	 * 顿帧结束那一步才发 —— 不在接触点上冻着一把叠在一起的刺（第 3 版 overdraw：顿帧 5 帧里 105 根火花全叠在出生点，拆分读数 3.8 层）；
	 * 游戏不执行顿帧时就是接触后的下一步。配方自己不计顿帧的时长、不冻自己的画面，只看 Director 给的分层时钟。
	 */
	_burst() {

		const G = this.G;
		this.burst = true;
		this.fire( this.sparks, G.sparks / PARRY.grades.perfect.sparks );
		this.fire( this.arcs, G.arcs / PARRY.grades.perfect.arcs );
		if ( this.strandsOn ) this.fire( this.strands );
		this.ts = 0; // sparks 时钟：暗火花、碎屑按 PARRY_LOOK 的 after 晚几步发（火花出生点那一小块最密的几帧错开）
		this.late = { inkSparks: G.inkSparks > 0, debris: this.debrisOn };

	}

	update( dt ) {

		const t = this.t += dt.core;
		const G = this.G, F = this.FU, d = this.director, S = this.scale;
		if ( ! this.burst && dt.sparks > 0 ) this._burst();
		else if ( this.burst ) {

			this.ts += dt.sparks;
			if ( this.late.inkSparks && this.ts >= L.inkSparks.after ) {

				this.late.inkSparks = false;
				this.fire( this.inkSparks );

			}

			if ( this.late.debris && this.ts >= L.debris.after ) {

				this.late.debris = false;
				this.fire( this.debris );

			}

		}
		// 星芒与闪光圈（XSXB 包络），放行系数 flash 乘在亮度上（减闪时缩小变暗）
		const fk = this.flash;
		const starX = t / G.star.life;
		F.star.value = fk > 0 ? ( G.star.size / ( this.extent / S ) ) * ( 0.45 + 0.55 * Math.min( 1, t / 0.02 ) ) * Math.max( 0, 1 - starX * 0.55 ) : 0;
		F.starGain.value = flashGain( t, G.star.life, G.star.hdr ) * fk;
		F.ringR.value = flashRingRadius( t, G.ring.life ) * G.ring.size / ( this.extent / S );
		F.ringA.value = flashRingFade( t, G.ring.life ) * G.ring.opacity * fk;
		F.glow.value = L.flash.glow[ 1 ] * fk * Math.exp( - t / 0.05 ) * ( this.grade === 'perfect' ? 1.2 : 1 );
		this.flashMesh.visible = fk > 0 && t < Math.max( G.star.life * 2.2, G.ring.life * 1.75 );
		if ( this.flashMesh.visible ) this.flashMesh.quaternion.copy( d.camera.quaternion );
		// 墨烟晚一点出
		if ( ! this.inkFired && G.ink > 0 && t >= L.ink.delay ) {

			this.inkFired = true;
			this.fire( this.ink );

		}

		// 热浪环（high）：0 → 1 张开，振幅按 DISTORTION_MAX 的 0.75 起、淡出
		const hx = t / L.haze.life;
		const hazeLive = this.hazeOn && hx < 1;
		this.showDistortion( this.haze, hazeLive );
		if ( hazeLive ) {

			this.wave.uniforms.progress.value = 0.15 + 0.8 * ( 1 - Math.pow( 1 - hx, 2 ) );
			this.wave.uniforms.amp.value = DISTORTION_MAX * 0.75 * Math.pow( 1 - hx, 1.5 ) * Math.min( 1, t / 0.03 );
			this.haze.quaternion.copy( d.camera.quaternion );

		}

		return t < PARRY.duration || ( this.liveParticles() > 0 && t < PARRY.duration + 0.05 );

	}

	onTier( tier ) {

		if ( ! parryLayerOn( 'haze', tier ) ) this.hazeOn = false;

	}

	onHide() {

		this.showDistortion( this.haze, false );

	}

}

/**
 * 格挡命中预设（N11）：一次格挡一个实例，1.05 s 回收。D4 示范 0.4 s 一下，同时在场最多 3 个（maxPool 留到 6，?volley=1 连挡 6 下）。
 * flashes：接触帧（过 Director 限流）。粒子上限按精防 high 档：105 + 20 + 12 + 10 + 32 + 26 ≈ 205，留余量。
 */
export function parryDef( { id = 'parry', maxPool = 6, preload = 3 } = {} ) {

	return {
		id, priority: PRIORITY.hit, maxPool, preload,
		layerList: PARRY_LAYER_LIST,
		budget: { maxParticles: 240 },
		timeline: { first: 0, last: L.ink.delay, end: PARRY.duration },
		flashes: [ 0 ],
		hitstop: { core: 'realtime', sparks: 'freeze', ambient: 0.05 },
		factory: ( director, def ) => new ParryInstance( director, def )
	};

}

