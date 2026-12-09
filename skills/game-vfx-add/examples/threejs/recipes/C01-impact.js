// C01 —— 通用冲击叠层（爆炸档）。结构出自 rollshade src/runtime/ctx.ts:515-535 的 impact 叠层（MIT；分层规律见 G2 §2.3），
// 层的取值按 G6 美术标尺 §3.1 层库（L02 / L05 / L06 / L07 / L09 / L11 / L14）与 §8.1 D1 行，自写。
//
// 层（各自独立的混合模式与时间曲线，错峰起止；时间相对命中时刻，秒）：
//   光源      加法照明   起势 20 ms、保持 30 ms、0.28 s 衰减；放在命中点朝施法者一侧 1.0 m、强度 12，免得把贴脸的目标照成白板
//   星芒      加法       0–0.135 s，最先最短最亮，过闪光限流（减闪封顶 0.15）
//   热核      加法 TSL   0–0.18 s：半径 ≤ 0.42 m 的白热小核（不是盖住目标的大球），偏在来向一侧；轮廓从第一帧起就被噪声啃碎
//   光晕      加法       0.03 s 起势、0.38 s 内退，只铺一层暖光（low 档没有 bloom 时加强）
//   火球团    预乘       一次爆发 12 颗（G6 L05）：朝「来向 + 上方」的半球冲出 → 头 12% 寿命刹住 → 膨胀上浮；
//                        每颗按「年龄 + 离团心远近」查七色标：团心白热 → 黄 → 橙 → 红 → 煤烟壳（C12 fireBillowBurst）
//   次级小爆  预乘       同一个系统的不等距爆点表：晚 0.06–0.34 s 的 5 次小爆，各 2 颗，落在主爆周围（位置取实例随机流）
//   火花      加法拉伸   一次爆发 30 颗（L07）：初速 6–22 m/s、真阻尼 4 /s、重力 9；顿帧期间冻结（sparks 层）
//   碎块      预乘       一次爆发 16 块（L09）：抛物线，落地即灭并扑一小团尘（onFloor → 尘烟系统）
//   尘环      预乘       晚 0.07 s 的 14 团灰褐尘（L11 色）：贴着地面从命中点正下方向四周推开、刹住、往上翻（不贴地时在爆点处）
//   地面环    加法 TSL   3 道（L06），逐道晚 70 ms，半径 outExpo，噪声侵蚀 0.15 → 0.85 把环啃碎；只在离地 < 1.7 m 时出
//   扭曲波    扰动       0–0.4 s 的圆环冲击波（L14）；只在接法 c 且管线开了 distortion 时画，low 档关
//   焦痕 / 余烬  另 spawn（M15 / EmbersInstance）
// 粒子合计（high，力量 1）：12 + 10 + 30 + 16 + 14 + 落地扑尘 ≤ 4 = 86。超过 N1「每次命中 ≤ 60」是因为这是爆炸档（G6 §8.1 D1 = S4，
// L07 爆炸 50–200 颗），不是普通命中；普通命中要守 60 的另写轻档。
import {
	Mesh, PlaneGeometry, SphereGeometry, Sprite, MeshBasicNodeMaterial, SpriteNodeMaterial, AdditiveBlending, Vector3, Quaternion
} from 'three/webgpu';
import { uniform, uv, float, color, texture, smoothstep, positionLocal, vec3, mix } from 'three/tsl';
import { VFXInstance, PRIORITY } from '../director.js';
import { radialTexture, puffTexture, starTexture } from '../textures.js';
import { envelope, EASE } from '../envelope.js';
import { colorRamp, fbm01, erode, erodeEdge, facing, holdHue } from '../fx-nodes.js';
import { PALETTE } from '../palette.js';
import { shockwaveMaterial } from '../distortion.js';
import { additiveMaterial, premultMaterial, gradient, curveKeys, burstSystem, rateSystem, RenderMode, HemisphereEmitter, ConeEmitter } from './K01-quarks.js';
import { fireBillowBurst } from './C12-fire-smoke.js';

const clamp01 = ( x ) => Math.min( 1, Math.max( 0, x ) );
const FIRE = PALETTE.fire;
const UP = new Vector3( 0, 1, 0 );
const AXIS_Z = new Vector3( 0, 0, 1 );

/** 各层时间曲线（envelope.js）。改节奏只改这里。星芒 / 光晕 / 尘烟的时长取 G6 §3.2 N1 时间表（星芒 135–220 ms、光晕 300–450、尘烟晚 60–80）。 */
export const IMPACT_LAYERS = Object.freeze( {
	light: { attack: 0.02, hold: 0.03, release: 0.28, releaseEase: 'outQuad' },
	star: { attack: 0, hold: 0.02, release: 0.115, releaseEase: 'outQuad' },
	glow: { attack: 0.03, hold: 0.05, release: 0.3 },
	blast: { attack: 0, hold: 0.05, release: 0.13 },
	smokeDelay: 0.07
} );

/** 星芒（暂定）：size 米；tilt 把四芒转成斜十字 —— 正十字的横芒埋在火团里，只剩一道竖线露在外面（ART-D1 第 3 版看到的）。 */
export const IMPACT_STAR = Object.freeze( { size: 1.1, tilt: 0.62 } );

/**
 * 热核（暂定，ART-D1 看图定）：半径 r0 → r0 + grow（outExpo，growTime 秒内）再慢涨 drift；back / lift 是相对命中点往来向、往上的偏移（米）。
 * hdr 取 G6 L05 色标顶端的 3.4。
 */
export const IMPACT_BLAST = Object.freeze( { r0: 0.14, grow: 0.2, growTime: 0.08, drift: 0.08, back: 0.3, lift: 0.04, hdr: 3.4, gain: 0.65, erodeStart: 0.05 } );

/** 瞬时光源（暂定）：P2b 是强度 22、离命中点 0.7 m，贴脸的目标被照成一块白板；收到 12、挪到 1.0 m。 */
export const IMPACT_LIGHT = Object.freeze( { intensity: 12, back: 1.0, distance: 6 } );

/**
 * 火球团（G6 L05：12 颗）。aimBack / aimUp：冲出方向 = −来向 × aimBack + 上 × aimUp；back：发射中心从命中点往来向退多少米
 * （火团爆在目标前面，不把目标整个盖住）；tierGain：med / low 档补颗数（火团太少不成团）。都是暂定。
 */
export const IMPACT_BILLOWS = Object.freeze( { count: 12, aimBack: 0.85, aimUp: 0.6, back: 0.4, tierGain: { high: 1, med: 1.25, low: 2 } } );

/**
 * 次级小爆（G6 §8.1 D1：5 次，晚 50–350 ms）：[时刻, 颗数]。size 是相对主爆的尺寸倍数，
 * near / far 是离主爆中心的距离范围（米），都是暂定。
 */
export const IMPACT_SECONDARY = Object.freeze( { table: [ [ 0.06, 2 ], [ 0.12, 2 ], [ 0.18, 2 ], [ 0.26, 2 ], [ 0.34, 2 ] ], size: 0.62, near: 0.5, far: 1.0 } );

/** 火花（G6 L07）：初速 6–22 m/s、阻尼 1.8–6.5（取 4）、重力 6–12（取 9）、常规寿命 0.3–0.75 s、长 = 速度 × 0.025–0.045 s（取 0.028）；宽 14–24 mm（暂定：再宽过了 bloom 就是一把白刺）。 */
export const IMPACT_SPARKS = Object.freeze( { count: 30, speed: [ 6, 22 ], damp: 4, gravity: 9, life: [ 0.3, 0.75 ], width: [ 0.014, 0.024 ], stretch: 0.028 } );
/** 火花色标与 HDR（G6 L07）：core → hi@30% → main@65% → accent；HDR 3 → 1.5。 */
export const SPARK_RAMP = Object.freeze( [ [ 0, FIRE.core ], [ 0.3, FIRE.hi ], [ 0.65, FIRE.main ], [ 1, FIRE.accent ] ] );
export const SPARK_HDR = Object.freeze( [ [ 0, 3 ], [ 1, 1.5 ] ] );

/**
 * 碎块（G6 L09）：16 块、0.07–0.13 m、#c8663a → #6e5a4a@15% → #5e4c40。lit：冷下来之后的受光倍率（碎块不发光；
 * 不压的话在暗场里是一把白点、压到 0.3 还是火团前面的一把灰球，ART-D1 第 2、3 版看到的；压到 0.14 是火光前的深色剪影）。速度、阻尼、lit、落地扑尘的概率与上限是暂定。
 */
export const IMPACT_DEBRIS = Object.freeze( { count: 16, size: [ 0.07, 0.13 ], speed: [ 2.6, 6.5 ], gravity: 14, damp: 0.9, life: [ 1.0, 1.6 ], lit: 0.14, puffChance: 0.5, puffCap: 4 } );

/**
 * 尘环（G6 L11）：#8a7c70 → #4a443e，侵蚀 0.25 → 0.85，0.8–1.2 s，晚 60–70 ms。出生在半径 r 的圆上，贴着地面向外推（和竖直方向夹 angle 弧度）。
 * 颗数、alpha、lit（受光倍率：暗场里尘不发光）、size、速度、落地小尘团的尺寸倍数 puffSize 与受光倍率 puffLit（落地时火已经灭了）、
 * tierGain（med / low 档补颗数：一圈只剩 4 团就是几个孤零零的灰球）是暂定。
 * 第 2 版试过 L11 的「开口短圆柱尘墙」：D1 的机位俯角小，近墙和远墙叠成一块灰盘子，改成一圈尘团。
 */
export const IMPACT_DUST = Object.freeze( { count: 14, from: 0x8a7c70, to: 0x4a443e, erode: [ 0.25, 0.85 ], life: [ 0.8, 1.2 ], alpha: 0.42, lit: 0.7, size: [ 0.7, 1.15 ], r: 0.45, angle: 1.35, speed: [ 2.4, 4.6 ],
	puffSize: 0.42, puffLit: 0.45, tierGain: { high: 1, med: 1.25, low: 2 } } );

/**
 * 多道地面环（G6 L06）：3 道，逐道晚 70 ms，每道 0.55 + 0.1·i s，半径 outExpo，侵蚀 0.15 → 0.85，HDR 3 起。
 * 半径 r0 → r1 + r1Step·i（米；G6 给的 0.3–0.4 → 3.2–3.4 按 D1 的爆点高度收了一点，暂定）；hdrStep：后一道比前一道暗多少；
 * width：环带宽度占半径的比例（起 → 止，越扩越细）；fade：亮度按 (1 − k)^fade 衰减。后三项暂定。
 */
export const IMPACT_RINGS = Object.freeze( { count: 3, delay: 0.02, stagger: 0.07, life: 0.55, lifeStep: 0.1, r0: 0.35, r1: 2.3, r1Step: 0.35, erode: [ 0.15, 0.85 ], hdr: 3, hdrStep: 0.7, width: [ 0.16, 0.05 ], fade: 3 } );

/** 扭曲波（G6 L14）：尺寸 1 → 7 m（outExpo），强度 0.055 屏高 → 0，0.4 s；偏移上限由 distortion.js 夹到 30 px@720p。 */
export const IMPACT_WAVE = Object.freeze( { size0: 1, size1: 7, amp: 0.055, life: 0.4 } );

/**
 * 层清单（E8，layer-lint.js 格式；冲击帧 = 0）。life 取包络长度或粒子最长寿命；hdr 是色标顶端 × 倍率的估算：
 * 热核 3.4 × IMPACT_BLAST.gain 0.65 ≈ 2.2、火球团 3.4 × FIREBALL_SHADE.hdrGain 0.8 ≈ 2.7（3.4 是 G6 L05 顶端）、火花 3、
 * 地面环 3 / 2.3 / 1.6、星芒 2.4。没有超过 4 的层（§3.0 第 5 条）。
 */
export const IMPACT_LAYER_LIST = Object.freeze( [
	{ id: 'star', role: 'flash', start: 0, life: 0.135, blend: 'additive', hdr: 2.4 },
	{ id: 'glow', role: 'flash', start: 0, life: 0.38, blend: 'additive', hdr: 0.3 },
	{ id: 'blast', role: 'core', start: 0, life: 0.18, blend: 'additive', hdr: 2.2 },
	{ id: 'billows', role: 'body', start: 0, life: 1.55, blend: 'premult', hdr: 2.7 },
	{ id: 'secondary', role: 'body', start: 0.06, life: 1.83, blend: 'premult', hdr: 2.7 },
	{ id: 'sparks', role: 'sparks', start: 0, life: 0.75, blend: 'additive', hdr: 3 },
	{ id: 'debris', role: 'sparks', start: 0, life: 1.6, blend: 'premult', hdr: 1 },
	{ id: 'ring1', role: 'ground', start: 0.02, life: 0.55, blend: 'additive', hdr: 3 },
	{ id: 'ring2', role: 'ground', start: 0.09, life: 0.65, blend: 'additive', hdr: 2.3 },
	{ id: 'ring3', role: 'ground', start: 0.16, life: 0.75, blend: 'additive', hdr: 1.6 },
	{ id: 'smoke', role: 'smoke', start: 0.07, life: 1.2, blend: 'premult', hdr: 0.5 },
	{ id: 'wave', role: 'distortion', start: 0, life: 0.4, blend: 'none', hdr: 0 },
	{ id: 'light', role: 'light', start: 0, life: 0.33, blend: 'none', hdr: 0 }
] );

/** 热核温度色标（热度 0 冷 → 1 热）：fire 七槽 accent → deep → main → hi → core。 */
export const BLAST_RAMP = Object.freeze( [ [ 0, FIRE.accent ], [ 0.3, FIRE.deep ], [ 0.55, FIRE.main ], [ 0.8, FIRE.hi ], [ 1, FIRE.core ] ] );

function starMaterial() {

	const uIntensity = uniform( 0 );
	const m = new SpriteNodeMaterial( { transparent: true, depthWrite: false, blending: AdditiveBlending } );
	const s = texture( starTexture( { size: 64 } ), uv() );
	m.colorNode = color( FIRE.core ).mul( s.r ).mul( uIntensity );
	m.opacityNode = s.a;
	m.userData.uIntensity = uIntensity;
	return m;

}

function glowMaterial( tint ) {

	const uIntensity = uniform( 0 );
	const m = new SpriteNodeMaterial( { transparent: true, depthWrite: false, blending: AdditiveBlending } );
	const d = uv().sub( 0.5 ).length().mul( 2 );
	const fall = float( 1 ).sub( d ).clamp( 0, 1 ).pow( 2.5 );
	m.colorNode = color( tint ).mul( fall ).mul( uIntensity );
	m.opacityNode = fall;
	m.userData.uIntensity = uIntensity;
	return m;

}

/**
 * 热核：温度 = 朝向 + 噪声 − 年龄（越老越冷）；侵蚀进度随年龄推进，前沿一条橙色亮边。
 * 过保色相压缩（holdHue）：芯部是白热但不洗成一片死白，往外退成黄、橙。
 */
function blastMaterial() {

	const uTime = uniform( 0 );
	const uIntensity = uniform( 0 );
	const uAge = uniform( 0 );
	const uErode = uniform( 0 );
	const m = new MeshBasicNodeMaterial( { transparent: true, depthWrite: false, blending: AdditiveBlending } );
	const f = facing();
	const n = fbm01( positionLocal.mul( 2.6 ).add( vec3( 0, uTime.mul( - 1.6 ), 0 ) ), 4 );
	const heat = f.pow( 1.4 ).mul( 0.72 ).add( n.mul( 0.46 ) ).sub( uAge.mul( 0.6 ) ).clamp( 0, 1 );
	// 轮廓处侵蚀进度提前 0.5：从第一帧起就是参差的火团轮廓，而不是光滑的球
	const prog = uErode.add( float( 1 ).sub( f ).mul( 0.5 ) ).clamp( 0, 1 );
	const mask = erode( n, prog, 0.07 );
	const edge = erodeEdge( n, prog, 0.07, 0.035 );
	const hot = holdHue( colorRamp( heat, BLAST_RAMP ).mul( heat.mul( IMPACT_BLAST.hdr - 0.4 ).add( 0.4 ) ) );
	m.colorNode = hot.add( color( FIRE.main ).mul( edge.mul( 1.2 ) ) ).mul( uIntensity );
	m.opacityNode = mask.mul( f.pow( 0.6 ) );
	Object.assign( m.userData, { uTime, uIntensity, uAge, uErode } );
	return m;

}

/** 环带峰值在面片半径的这个比例处（网格缩放 = 2 × 半径 / RING_EDGE）。 */
const RING_EDGE = 0.93;

/** 地面冲击环：窄环带（外沿硬、内沿软）× 噪声明暗，随进度被噪声侵蚀啃碎；颜色随 uHeat 从黄退到暗红。seed 让三道环碎得不一样。 */
function ringMaterial( seed ) {

	const uIntensity = uniform( 0 );
	const uErode = uniform( 0 );
	const uWidth = uniform( 0.3 );
	const uHeat = uniform( 0 );
	const m = new MeshBasicNodeMaterial( { transparent: true, depthWrite: false, blending: AdditiveBlending } );
	const p = uv().sub( 0.5 ).mul( 2 );
	const d = p.length();
	const band = smoothstep( float( RING_EDGE ).sub( uWidth ), RING_EDGE, d ).mul( float( 1 ).sub( smoothstep( RING_EDGE, 1.0, d ) ) );
	const n = fbm01( vec3( p.mul( 3.5 ), seed ), 3 );
	const tint = colorRamp( uHeat, [ [ 0, FIRE.hi ], [ 0.35, FIRE.main ], [ 0.7, FIRE.deep ], [ 1, FIRE.accent ] ] );
	m.colorNode = tint.mul( band.pow( 1.5 ) ).mul( n.mul( 0.75 ).add( 0.35 ) ).mul( uIntensity );
	m.opacityNode = band.mul( erode( n, uErode, 0.1 ) );
	Object.assign( m.userData, { uIntensity, uErode, uWidth, uHeat } );
	return m;

}

/** 尘团的粒子着色（K01 shade.node）：L11 两色随寿命过渡，噪声侵蚀 0.25 → 0.85；粒子颜色 r 当受光倍率，alpha 当淡入淡出。 */
function dustNode( { age, seed, uv: quv, tex, color: pc } ) {

	const D = IMPACT_DUST;
	const n = fbm01( vec3( quv.mul( 2.8 ), seed.mul( 37.0 ) ), 3 );
	const prog = mix( float( D.erode[ 0 ] ), float( D.erode[ 1 ] ), age );
	const a = smoothstep( 0.02, 0.5, tex.a ).mul( erode( n.mul( 0.7 ).add( tex.a.mul( 0.3 ) ), prog, 0.12 ) ).mul( pc.a ).mul( D.alpha );
	return { rgb: mix( color( D.from ), color( D.to ), age ).mul( pc.r ).mul( D.lit ).mul( a ), a };

}

export class ImpactInstance extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		this.pos = new Vector3();
		this.lightPos = new Vector3();
		this.lightBase = new Vector3();
		this.aim = new Vector3();
		this.center = new Vector3(); // 火球团的发射中心（命中点往来向挪一点）
		this.q = new Quaternion();
		this.tmp = new Vector3();
		this.secondary = IMPACT_SECONDARY.table.map( () => new Vector3() );

		this.star = this.addMesh( new Sprite( starMaterial() ), 1.0 );
		this.star.material.rotation = IMPACT_STAR.tilt;
		this.glow = this.addMesh( new Sprite( glowMaterial( FIRE.main ) ), 0.0 );
		this.blast = this.addMesh( new Mesh( new SphereGeometry( 1, 32, 20 ), blastMaterial() ), 0.8 );
		this.star.renderOrder = 9;
		this.glow.renderOrder = 6;
		this.blast.renderOrder = 7;

		const ringGeo = new PlaneGeometry( 1, 1 );
		ringGeo.rotateX( - Math.PI / 2 );
		this.rings = [];
		for ( let i = 0; i < IMPACT_RINGS.count; i ++ ) {

			const r = this.addMesh( new Mesh( ringGeo, ringMaterial( i * 3.7 ) ), 0.5 );
			r.renderOrder = - 1;
			this.rings.push( r );

		}

		this.ring = this.rings[ 0 ]; // 第一道（接入方与测试按这个名字读）

		this.wave = shockwaveMaterial( { thickness: 0.2 } );
		this.waveMesh = this.addDistortion( new Mesh( new PlaneGeometry( 1, 1 ), this.wave.material ) );

		// 火球团 + 次级小爆（同一个系统：主爆走 baseBurst，小爆走爆点表，update 里在每次小爆前把发射器挪到那一处）
		this.billows = this.addSystem( fireBillowBurst( { seed: 5 } ), { layer: 'core', baseBurst: IMPACT_BILLOWS.count, bursts: IMPACT_SECONDARY.table } );

		const SP = IMPACT_SPARKS;
		this.sparks = this.addSystem( burstSystem( {
			material: additiveMaterial( radialTexture( { size: 16, power: 1.0 } ), { emissive: 0.9 } ),
			life: SP.life, speed: SP.speed, startSize: SP.width, shape: new HemisphereEmitter( { radius: 0.15, thickness: 1 } ),
			// 拉伸面片的长度 = 速度 × speedFactor × 宽度（quarks）；要「长 = 速度 × stretch 秒」，speedFactor = stretch / 平均宽度
			renderMode: RenderMode.StretchedBillBoard, speedFactor: SP.stretch / ( ( SP.width[ 0 ] + SP.width[ 1 ] ) / 2 ),
			color: gradient( [ [ 0, 1, 1, 1, 1 ], [ 0.75, 1, 1, 1, 1 ], [ 1, 1, 1, 1, 0 ] ] ),
			size: curveKeys( [ [ 0, 1 ], [ 0.6, 0.85 ], [ 1, 0.3 ] ] ),
			shade: { ramp: SPARK_RAMP, hdr: SPARK_HDR },
			force: [ 0, - 1, 0, SP.gravity ], damp: SP.damp, renderOrder: 8
		} ), { layer: 'sparks', baseBurst: SP.count } );

		// 尘环：晚一拍的一圈灰褐尘团，贴地向外推；碎块落地时在落点再扑一小团（同一个系统，update 里把发射器缩小）
		const DU = IMPACT_DUST;
		this.smoke = this.addSystem( burstSystem( {
			material: premultMaterial( puffTexture( { seed: 11, size: 64, power: 0.9 } ), { emissive: 0.1 } ),
			life: DU.life, speed: DU.speed, startSize: DU.size, shape: new ConeEmitter( { radius: DU.r, thickness: 0.3, angle: DU.angle } ),
			// r 通道 = 受光倍率：刚翻起来时被火光照亮，之后暗下去
			color: gradient( [ [ 0, 1.0, 1, 1, 0 ], [ 0.1, 0.95, 1, 1, 1 ], [ 0.5, 0.7, 1, 1, 1 ], [ 1, 0.6, 1, 1, 0.6 ] ] ),
			size: curveKeys( [ [ 0, 0.4 ], [ 0.2, 0.9 ], [ 1, 1.3 ] ] ), force: [ 0, 1, 0, 0.7 ], drag: [ [ 0, 1 ], [ 0.25, 0.3 ], [ 1, 0.08 ] ],
			turbulence: { scale: 1.1, strength: 1.2, timeScale: 0.5, seed: 21 }, spin: [ - 0.6, 0.6 ],
			shade: { node: dustNode }, soft: true, softFar: 0.3, renderOrder: 1
		} ), { layer: 'ambient', baseBurst: DU.count } );

		const DB = IMPACT_DEBRIS;
		this.debris = this.addSystem( burstSystem( {
			material: premultMaterial( radialTexture( { size: 16, power: 0.4, premultiplied: true } ), { emissive: 0 } ),
			life: DB.life, speed: DB.speed, startSize: DB.size, shape: new HemisphereEmitter( { radius: 0.2, thickness: 1 } ),
			// 刚崩出来带一点余温的橙褐，15% 寿命冷成石灰褐
			color: gradient( [ [ 0, 0.78, 0.4, 0.23, 1 ], [ 0.15, 0.43 * DB.lit, 0.35 * DB.lit, 0.29 * DB.lit, 1 ], [ 0.85, 0.37 * DB.lit, 0.3 * DB.lit, 0.25 * DB.lit, 1 ], [ 1, 0.37 * DB.lit, 0.3 * DB.lit, 0.25 * DB.lit, 0 ] ] ),
			force: [ 0, - 1, 0, DB.gravity ], damp: DB.damp, renderOrder: 6
		} ), { layer: 'sparks', baseBurst: DB.count, onFloor: { puff: this.smoke, puffCount: 1, chance: DB.puffChance, cap: DB.puffCap, kill: true } } );

	}

	/**
	 * params：{ position, power = 1, dir?, floorY = 0, scorch = 'scorch', embers = 'embers', scale?, follow? }
	 * dir（来向，单位向量）给了：火球团、火花、碎块朝「来向反方向 + 上方」的半球喷，热核偏在来向一侧 —— 目标不被盖住。
	 * 尺度：所有空间常数乘 this.scale（Director 已处理粒子系统）；光源强度乘 scale²（距离放大后照度不变）。
	 */
	start( p ) {

		const S = this.scale;
		this.pos.copy( p.position );
		this.power = p.power ?? 1;
		this.floorY = p.floorY ?? 0;
		this.t = 0;
		this.smokePending = true;
		this.secIdx = 0;
		const sp = Math.sqrt( this.power );
		const nearGround = this.pos.y - this.floorY < 1.7 * S;
		this.nearGround = nearGround;
		// 局部闪光：星芒 + 热核 + 光源算一次，过 Director 限流（减闪封顶 0.15）；减闪时火球团的 HDR 也压一档
		this.flash = this.director.requestFlash( 1 );
		const heatGain = 0.55 + 0.45 * this.flash;
		const dir = p.dir ? p.dir : null;
		const B = IMPACT_BILLOWS;
		if ( dir ) this.aim.copy( dir ).multiplyScalar( - B.aimBack ).addScaledVector( UP, B.aimUp ).normalize();
		else this.aim.copy( UP );
		this.q.setFromUnitVectors( AXIS_Z, this.aim );
		this.center.copy( this.pos );
		if ( dir ) this.center.addScaledVector( dir, - B.back * S );

		// 星芒、光晕、热核同心：给了来向时一起往来向退一点（没有来向 = 原地爆，就在命中点）。
		// 星芒留在命中点的话，一半被目标挡住、另一半露在火团外面，只剩一道竖线（ART-D1 第 2 版看到的）
		for ( const m of [ this.star, this.glow, this.blast ] ) {

			m.position.copy( this.pos );
			if ( dir ) m.position.addScaledVector( dir, - IMPACT_BLAST.back * S ).y += IMPACT_BLAST.lift * S;
			m.visible = true;

		}
		const bm = this.blast.material.userData;
		bm.uTime.value = 0;
		bm.uErode.value = 0;
		this.star.material.userData.uIntensity.value = 0;

		const groundY = this.floorY + 0.03 * S;
		for ( let i = 0; i < this.rings.length; i ++ ) {

			const r = this.rings[ i ];
			r.visible = nearGround;
			r.position.set( this.pos.x, groundY + 0.004 * i * S, this.pos.z );
			r.rotation.y = this.rng.range( 0, Math.PI * 2 );
			r.material.userData.uIntensity.value = 0;

		}

		this.waveMesh.position.copy( this.pos );
		this.waveMesh.quaternion.copy( this.director.camera.quaternion );
		this.waveMesh.scale.setScalar( IMPACT_WAVE.size1 * sp * S );
		this.showDistortion( this.waveMesh, true );

		// 粒子：火球团、火花、碎块朝 aim 半球；尘环贴地时从命中点正下方的地面推开（圆锥朝上、张得很开）
		for ( const e of [ this.billows, this.sparks, this.debris ] ) {

			e.ps.emitter.position.copy( this.center );
			e.ps.emitter.quaternion.copy( this.q );

		}

		this.billows.ps.emitter.scale.setScalar( S );
		this.billows.ps.startColor.color.x = Math.pow( heatGain, 1 / 2.2 ); // r = 亮度倍率（显示值，着色时解码成线性）
		this.smoke.ps.emitter.scale.setScalar( S );
		this.smoke.ps.startColor.color.x = 1;
		this.smoke.ps.emitter.quaternion.setFromUnitVectors( AXIS_Z, UP );
		if ( nearGround ) this.smoke.ps.emitter.position.set( this.center.x, this.floorY + 0.12 * S, this.center.z );
		else this.smoke.ps.emitter.position.copy( this.center ).y += 0.3 * S;

		// 次级小爆的位置：主爆周围、aim 半球里，取实例随机流（同 seed 重播一致）
		const SEC = IMPACT_SECONDARY;
		for ( const v of this.secondary ) {

			const a = this.rng.range( 0, Math.PI * 2 ), up = this.rng.range( 0.15, 0.85 ), r = Math.sqrt( 1 - up * up );
			v.set( Math.cos( a ) * r, Math.sin( a ) * r, up ).applyQuaternion( this.q ).multiplyScalar( this.rng.range( SEC.near, SEC.far ) * sp * S ).add( this.center );

		}

		this.fire( this.billows, this.power * ( B.tierGain[ this.director.tier ] ?? 1 ) );
		this.fire( this.sparks, this.power );
		this.fire( this.debris, this.power );
		if ( this.flash > 0 ) {

			// 光源挪到命中点朝来向一侧，照亮周围地面和目标正面，又不把贴脸的目标照成白板
			this.lightBase.copy( this.pos ).y += 0.25 * S;
			if ( dir ) this.lightBase.addScaledVector( dir, - IMPACT_LIGHT.back * S );
			this.lightPos.copy( this.lightBase );
			this.director.light( { position: this.lightPos, color: 0xff9a50, intensity: IMPACT_LIGHT.intensity * this.flash * this.power * S * S, distance: IMPACT_LIGHT.distance * S,
				env: IMPACT_LAYERS.light, follow: this.follow ? this.lightPos : null } );

		}

		this.onTier( this.director.tier );

		// 子特效（def.children 声明，spawn 参数 scorch / embers 可覆盖，null = 不生成）：传 spawnScale（不是 this.scale，
		// 否则 worldScale 乘两次）；焦痕和余烬留在原地，不跟随
		if ( nearGround ) this.child( 'scorch', { position: this.pos, floorY: this.floorY, power: this.power, scale: this.spawnScale } );
		this.child( 'embers', { position: this.pos, power: this.power, scale: this.spawnScale } );

	}

	onTier( tier ) {

		// low 档没有 bloom：光晕加强，改物体级发光
		this.glowGain = tier === 'low' ? 2.2 : 1;

	}

	update( dt ) {

		const h = dt.core;
		this.t += h;
		const t = this.t, P = this.power, sp = Math.sqrt( P ), S = this.scale, ss = sp * S, L = IMPACT_LAYERS; // ss：尺寸用（乘尺度）
		if ( this.follow ) this.lightPos.copy( this.lightBase ).add( this.group.position );

		// 星芒：强度乘闪光放行系数；尺寸略涨
		const ks = envelope( t, L.star );
		this.star.material.userData.uIntensity.value = 2.4 * this.flash * ks;
		this.star.scale.setScalar( IMPACT_STAR.size * ss * ( 1.3 - 0.3 * ks ) );
		this.star.visible = ks > 0;

		// 光晕
		const kg = envelope( t, L.glow );
		this.glow.material.userData.uIntensity.value = 0.3 * kg * this.glowGain * ( 0.4 + 0.6 * this.flash );
		this.glow.scale.setScalar( 2.6 * ss );
		this.glow.visible = kg > 0;

		// 热核：growTime 内从 r0 涨到 r0 + grow（outExpo），之后慢涨；年龄推进温度下降，erodeStart 之后被噪声啃掉
		const BL = IMPACT_BLAST;
		const life = L.blast.hold + L.blast.release;
		const a = clamp01( t / life );
		const bm = this.blast.material.userData;
		this.blast.scale.setScalar( ( BL.r0 + BL.grow * EASE.outExpo( clamp01( t / BL.growTime ) ) + BL.drift * a ) * ss );
		bm.uTime.value += h;
		bm.uAge.value = a;
		bm.uErode.value = EASE.smooth( clamp01( ( t - BL.erodeStart ) / ( life - BL.erodeStart ) ) );
		bm.uIntensity.value = ( t < life ? IMPACT_BLAST.gain : 0 ) * ( 0.35 + 0.65 * this.flash );
		this.blast.visible = t < life;

		// 次级小爆：这一步要放的那次，先把发射器挪过去、缩小（爆点表在本步稍后的模拟里放）
		const SEC = IMPACT_SECONDARY;
		while ( this.secIdx < SEC.table.length && SEC.table[ this.secIdx ][ 0 ] <= t + 1e-9 ) {

			this.billows.ps.emitter.position.copy( this.secondary[ this.secIdx ] );
			this.billows.ps.emitter.scale.setScalar( S * SEC.size );
			this.secIdx ++;

		}

		// 尘环：比火团晚一拍；放完之后把发射器缩小，留给碎块落地扑尘
		if ( this.smokePending && t >= L.smokeDelay ) {

			this.smokePending = false;
			this.fire( this.smoke, sp * ( IMPACT_DUST.tierGain[ this.director.tier ] ?? 1 ) );

		} else if ( ! this.smokePending && t >= L.smokeDelay + 0.05 ) {

			this.smoke.ps.emitter.scale.setScalar( S * IMPACT_DUST.puffSize );
			this.smoke.ps.startColor.color.x = Math.pow( IMPACT_DUST.puffLit, 1 / 2.2 ); // r = 受光倍率（显示值）

		}

		// 地面环：逐道晚 stagger
		if ( this.nearGround ) {

			const R = IMPACT_RINGS;
			for ( let i = 0; i < this.rings.length; i ++ ) {

				const mesh = this.rings[ i ], u = mesh.material.userData;
				const k = ( t - R.delay - R.stagger * i ) / ( R.life + R.lifeStep * i );
				const kc = clamp01( k );
				const radius = ( R.r0 + ( R.r1 + R.r1Step * i - R.r0 ) * EASE.outExpo( kc ) ) * ss;
				mesh.scale.setScalar( 2 * radius / RING_EDGE );
				u.uIntensity.value = k < 0 ? 0 : ( R.hdr - R.hdrStep * i ) * Math.pow( 1 - kc, R.fade ) * Math.min( 1, k / 0.04 );
				u.uErode.value = R.erode[ 0 ] + ( R.erode[ 1 ] - R.erode[ 0 ] ) * kc;
				u.uWidth.value = R.width[ 0 ] + ( R.width[ 1 ] - R.width[ 0 ] ) * EASE.outQuad( kc );
				u.uHeat.value = kc;
				if ( k >= 1 ) mesh.visible = false;

			}

		}

		// 扭曲波
		const WV = IMPACT_WAVE;
		const kv = t / WV.life;
		if ( kv < 1 ) {

			this.wave.uniforms.progress.value = 0.9 * ( WV.size0 + ( WV.size1 - WV.size0 ) * EASE.outExpo( kv ) ) / WV.size1;
			this.wave.uniforms.amp.value = WV.amp * Math.pow( 1 - kv, 1.5 );

		} else this.showDistortion( this.waveMesh, false );

		return t < 0.6 || this.smokePending || this.liveParticles() > 0;

	}

}

// ---------------------------------------------------------------------------
// 余烬（环境层，只在 med / high 出现：tierMask）：湍流让火星飘忽上升，而不是直线
// ---------------------------------------------------------------------------

export class EmbersInstance extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		this.rise = this.addSystem( rateSystem( {
			material: additiveMaterial( radialTexture( { size: 16, power: 1.3 } ), { emissive: 0.7 } ),
			life: [ 0.9, 1.6 ], speed: [ 0.3, 1.2 ], startSize: [ 0.028, 0.05 ], radius: 0.5,
			color: gradient( [ [ 0, 1.0, 0.7, 0.3, 0 ], [ 0.12, 1.0, 0.62, 0.22, 1 ], [ 0.7, 0.9, 0.3, 0.06, 0.8 ], [ 1, 0.6, 0.12, 0.03, 0 ] ] ),
			force: [ 0, 1, 0, 0.6 ], turbulence: { scale: 0.6, strength: 3.0, timeScale: 0.9, seed: 31 }, renderOrder: 3
		} ), { layer: 'ambient', baseRate: 40 } );

	}

	start( p ) {

		this.t = 0;
		this.rise.ps.emitter.position.copy( p.position );
		this.rise.phase = Math.sqrt( p.power ?? 1 );

	}

	update( dt ) {

		this.t += dt.ambient;
		if ( this.t > 0.7 ) this.rise.phase = 0;
		return this.t < 0.7 || this.liveParticles() > 0;

	}

}

/**
 * 冲击叠层：priority 3（命中，满额也不被拒）。flashes 声明局部闪光时刻（相对开始，秒）。
 * 粒子上限 140：力量 1 时 86 颗（见文件头的合计），留出力量 1.5 的余量（火球团颗数还要乘 med / low 档的补偿）。
 */
export function impactDef( { id = 'impact', maxPool = 4, preload = 2, scorch = 'scorch', embers = 'embers' } = {} ) {

	return {
		id, priority: PRIORITY.hit, maxPool, preload,
		children: { scorch, embers }, // 子特效声明：预热时检查都注册了（E6）
		layerList: IMPACT_LAYER_LIST,
		budget: { maxParticles: 140 },
		timeline: { first: 0, last: 0.34, end: 2.0 },
		flashes: [ 0 ],
		layers: IMPACT_LAYERS,
		hitstop: { core: 'realtime', sparks: 'freeze', ambient: 0.05 },
		factory: ( director, def ) => new ImpactInstance( director, def )
	};

}

export function embersDef( { id = 'embers', maxPool = 4, preload = 2 } = {} ) {

	return {
		id, priority: PRIORITY.ambient, maxPool, preload,
		tierMask: [ 'med', 'high' ],
		budget: { maxParticles: 80 },
		timeline: { first: 0, last: 0, end: 2.2 },
		layerList: [ { id: 'rise', role: 'sparks', start: 0, life: 1.6, blend: 'additive', hdr: 1 } ],
		layerLint: { fragment: true }, // 只作为冲击的子特效出现
		flashes: [],
		factory: ( director, def ) => new EmbersInstance( director, def )
	};

}
