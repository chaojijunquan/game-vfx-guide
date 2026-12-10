// C01b —— 贴图冲击（命中爆炸 + 贴地尘团 + 余烬 + 冲击波 + 焦痕贴花），用贴图代替多层粒子与网格叠层
//
// 和 C01（全程序化：5 个网格 + 4 批粒子 + 焦痕 4 个网格，overdraw 14–19 层）同一套接口与时序约定，画法换成：
//   爆炸     一张公告板、一层：high / med = 烘焙的「爆炸转烟」序列帧（流体模拟烘的 64 帧，管运动）在下 + 单帧火团在上（管头半秒的细节，
//            跟着烘焙云团的位置与大小走，暗处和已经转烟的地方先熄，交给下面的烘焙帧）+ 径向辉光（闪）；
//            low = 火团 + 烟团两张单帧（不加载烘焙图集）。运行时细节平铺图给两者加扭曲、咬软边、白热细纹
//   尘团     一张公告板（high / med）：单帧贴地尘团，以脚为锚点横向推开、往上翻，按场景环境光上色，头几帧被火光打暖
//   余烬     一批粒子：余烬贴图，甩出去、被湍流带着飘、往下掉
//   火星针   一批粒子：照搬 C01 的拉伸细针（冲出去、急停、往下掉）
//   冲击波   一张环形扰动面片（接法 c 且管线开了 distortion、不是 low 档才画）：只画波前那一圈，中间不占填充
//   光源     瞬时点光（过闪光限流）
//   焦痕     子特效 scorchDecalDef：一张贴地面片里焦痕 + 放射裂纹 + 刚炸完发烫的裂缝
// 层数：爆炸 1 + 尘团 1 + 焦痕 1 + 冲击波 1 + 粒子，实测见 demo/engine/demos/d1.budget.json。
// 贴图要先加载：await loadAtlasSet( 贴图目录, { tier } )（atlas.js）；档位在加载时定。
import { Sprite, Mesh, RingGeometry, PlaneGeometry, Vector3, Quaternion, Color } from 'three/webgpu';
import { VFXInstance, PRIORITY } from '../director.js';
import { radialTexture } from '../textures.js';
import { envelope, EASE } from '../envelope.js';
import { shockwaveMaterial } from '../distortion.js';
import { atlasTexture, atlasInfo, hasAtlas } from '../atlas.js';
import { burstFrame, burstDuration, burstCurves, spriteBurstCurves, dustCurves, dissolveParams, sstep, SPRITE_BURST } from '../atlas-core.js';
import { burstMaterial, spriteBurstMaterial, dustMaterial, scorchDecalMaterial } from '../sprite-fx.js';
import { additiveMaterial, premultMaterial, gradient, curveKeys, burstSystem, RenderMode, HemisphereEmitter, ConeEmitter } from './K01-quarks.js';
import { IMPACT_LAYERS, IMPACT_LIGHT, IMPACT_WAVE, IMPACT_SPARKS, SPARK_RAMP, SPARK_HDR } from './C01-impact.js';

const clamp01 = ( x ) => Math.min( 1, Math.max( 0, x ) );
const UP = new Vector3( 0, 1, 0 );
const AXIS_Z = new Vector3( 0, 0, 1 );
const ZERO_DT = Object.freeze( { h: 0, core: 0, sparks: 0, ambient: 0 } );
const lin = ( hex ) => new Color( hex ).toArray(); // sRGB 十六进制 → 线性 [r, g, b]

/**
 * 画法参数（看图定，暂定）。尺寸单位米，都乘 √power × 实例尺度。
 *   burst   爆炸面片：size 边长（烘焙云团长满时占面片的八成）；back / lift 爆心相对命中点往来向退、往上抬多少（不把目标整个盖住）；
 *           gain 火的亮度（> 1 进 bloom）；smoke 转烟之后的受光（× 场景环境光）；flash 径向辉光的包络与强度
 *   dust    贴地尘团：size 面片边长（尘团长满时宽约九成、高约五成）；delay 比火晚多少秒；life 秒；alpha 整体不透明度；color 尘的底色（sRGB）；
 *           ambGain / ambRange / fallback 按场景环境光上色（同 C01 的尘环）；fire 火光倍率、fireColor 火光颜色
 *   embers  余烬（high 档颗数）：cone 发射圆锥的半角（弧度，轴 = 来向反方向偏上）、radius 发射圆盘半径；sparks 火星针沿用 C01 的 IMPACT_SPARKS
 *   wave    冲击波：环形面片只画 r ∈ [inner, 1] 的波前；其余沿用 C01 的 IMPACT_WAVE（尺寸 1 → 7 m、0.4 s）；amp 强度倍率，
 *           rampIn 头几十毫秒从 0 升上来（波前刚出来时只有十来厘米宽，满强度是一颗套在火团外面的玻璃球，阶段 2 第 2 版看到的）
 */
export const IMPACT_ATLAS = Object.freeze( {
	burst: { size: 3.5, back: 0.35, lift: 0.05, gain: 1.5, smoke: 0.8, flash: { attack: 0, hold: 0.03, release: 0.14, peak: 0.6 } },
	dust: { size: 4.0, delay: 0.03, life: 1.15, alpha: 0.8, color: 0xb9a48c, ambGain: 1.6, ambRange: [ 0.04, 1 ], fallback: 0.45, sun: 0.5, fire: 1.0, fireColor: 0xff9a50 },
	embers: { count: 16, life: [ 0.55, 1.25 ], speed: [ 2.0, 7.5 ], size: [ 0.06, 0.13 ], gravity: 5.5, damp: 2.4, cone: 1.0, radius: 0.25 },
	wave: { inner: 0.6, front: 0.8, amp: 0.7, rampIn: 0.035 }
} );

export class ImpactAtlasInstance extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		this.pos = new Vector3();
		this.center = new Vector3();
		this.lightPos = new Vector3();
		this.lightBase = new Vector3();
		this.aim = new Vector3();
		this.q = new Quaternion();
		const A = IMPACT_ATLAS, tiles = atlasTexture( 'tiles' );
		// 爆炸：有烘焙图集（high / med）用组合；没有（low）用纯单帧
		this.baked = hasAtlas( 'explosion' );
		if ( this.baked ) {

			const ex = atlasInfo( 'explosion' );
			this.track = ex.track;
			this.fireRadius = atlasInfo( 'fire_burst' ).rms_radius;
			this.burst = this.addMesh( new Sprite( burstMaterial( { atlas: atlasTexture( 'explosion' ), grid: ex.grid, frames: ex.frames, fire: atlasTexture( 'fire_burst' ), tiles } ) ), 0.9 );
			// 面片绕烘焙云团刚炸开时的位置摆（格内图坐标 y 向下 → 面片锚点 y 向上）
			this.burst.center.set( this.track[ 0 ][ 0 ], 1 - this.track[ 0 ][ 1 ] );
			this.duration = burstDuration();

		} else {

			this.burst = this.addMesh( new Sprite( spriteBurstMaterial( { fire: atlasTexture( 'fire_burst' ), smoke: atlasTexture( 'smoke_puff' ), tiles } ) ), 0.9 );
			this.burst.center.set( 0.5, 0.48 );
			this.duration = SPRITE_BURST.duration;

		}

		this.burst.renderOrder = 5;
		// 贴地尘团（low 档不画：纯单帧爆炸自己带烟，少一层）
		this.dust = null;
		if ( this.baked ) {

			const di = atlasInfo( 'dust_burst' );
			this.dust = this.addMesh( new Sprite( dustMaterial( { dust: atlasTexture( 'dust_burst' ), tiles, base: di.base } ) ), 0 );
			this.dust.center.set( 0.5, 1 - di.base );
			this.dust.renderOrder = 4;

		}

		// 冲击波：环形面片，波前固定在面片半径的 front 处，靠放大面片往外推
		this.wave = shockwaveMaterial( { thickness: A.wave.front - A.wave.inner } );
		this.wave.uniforms.progress.value = A.wave.front;
		this.waveMesh = this.addDistortion( new Mesh( new RingGeometry( 0.5 * A.wave.inner, 0.5, 48, 1 ), this.wave.material ) );
		// 火星针（C01 的常规档）：从火团里甩出来、急停、往下掉
		const SP = IMPACT_SPARKS;
		this.sparks = this.addSystem( burstSystem( {
			material: additiveMaterial( radialTexture( { size: 16, power: 1.0 } ), { emissive: 0.8 } ),
			life: SP.life, speed: SP.speed, startSize: SP.width, shape: new HemisphereEmitter( { radius: 0.15, thickness: 1 } ),
			renderMode: RenderMode.StretchedBillBoard, streak: { seconds: SP.stretch },
			// 出生时透明：顿帧那几帧（寿命不走）看不到一团冻住的刺，放开后才淡入
			color: gradient( [ [ 0, 1, 1, 1, 0 ], [ SP.fadeIn, 1, 1, 1, 1 ], [ 0.75, 1, 1, 1, 1 ], [ 1, 1, 1, 1, 0 ] ] ),
			size: curveKeys( [ [ 0, 1 ], [ 0.6, 0.85 ], [ 1, 0.3 ] ] ),
			shade: { ramp: SPARK_RAMP, hdr: SPARK_HDR },
			force: [ 0, - 1, 0, SP.gravity ], damp: SP.damp, renderOrder: 8
		} ), { layer: 'sparks', baseBurst: SP.count } );
		// 余烬：贴图里每颗火星自带拖影和光晕；甩出去、被湍流带着飘、往下掉。预乘材质：淡入淡出把 rgb 一起写到 0。
		// 圆锥发射（轴 = 来向反方向偏上），不用半球：半球里朝相机飞的那几颗，透视下正好叠在目标身上，停在那里像两只眼睛（阶段 2 终稿看图）
		const E = A.embers;
		this.embers = this.addSystem( burstSystem( {
			material: premultMaterial( atlasTexture( 'ember' ), { emissive: 0.8 } ),
			life: E.life, speed: E.speed, startSize: E.size, shape: new ConeEmitter( { radius: E.radius, thickness: 1, angle: E.cone } ), damp: E.damp,
			turbulence: { scale: 0.6, strength: 2.4, timeScale: 0.9, seed: 31 },
			color: gradient( [ [ 0, 0, 0, 0, 0 ], [ 0.08, 1, 1, 1, 1 ], [ 0.65, 1, 1, 1, 1 ], [ 1, 0, 0, 0, 0 ] ] ),
			size: curveKeys( [ [ 0, 1 ], [ 0.5, 0.85 ], [ 1, 0.35 ] ] ),
			shade: { tiles: { cols: 2, rows: 2, random: true, loops: 0 }, hdr: [ [ 0, 1.9 ], [ 1, 0.9 ] ] },
			force: [ 0, - 1, 0, E.gravity ], renderOrder: 8
		} ), { layer: 'sparks', baseBurst: E.count } );

	}

	/**
	 * params：{ position, power = 1, dir?, floorY = 0, scorch = 'scorch', scale?, follow? }
	 * dir（来向，单位向量）给了：爆心往来向退一点，余烬和火星针朝「来向反方向 + 上方」的半球甩 —— 目标不被盖住。
	 * 尺度：所有空间常数乘 this.scale（Director 已处理粒子系统）；光源强度乘 scale²。
	 */
	start( p ) {

		const S = this.scale, A = IMPACT_ATLAS;
		this.pos.copy( p.position );
		this.power = p.power ?? 1;
		this.floorY = p.floorY ?? 0;
		this.t = 0; // core 时钟：爆炸、闪光、冲击波、光源
		this.ta = 0; // ambient 时钟：尘团
		const sp = Math.sqrt( this.power ), ss = sp * S;
		this.nearGround = this.pos.y - this.floorY < 1.7 * S;
		// 局部闪光：辉光 + 白热 + 光源算一次，过 Director 限流（减闪封顶 0.15）
		this.flash = this.director.requestFlash( 1 );
		const dir = p.dir ? p.dir : null;
		if ( dir ) this.aim.copy( dir ).multiplyScalar( - 0.85 ).addScaledVector( UP, 0.6 ).normalize();
		else this.aim.copy( UP );
		this.q.setFromUnitVectors( AXIS_Z, this.aim );
		this.center.copy( this.pos );
		if ( dir ) this.center.addScaledVector( dir, - A.burst.back * S );
		this.center.y += A.burst.lift * S;
		this.burst.position.copy( this.center );
		this.burst.scale.setScalar( A.burst.size * ss );
		this.burst.visible = true;
		// 受光：不发光的烟和尘按场景的环境光上色（暗场是暗影，亮场是浅尘；Director.ambientLight 按场景缓存）
		const D = A.dust, amb = this.director.ambientLight( D.sun );
		this.ambLum = amb.lum === null ? D.fallback : Math.min( D.ambRange[ 1 ], Math.max( D.ambRange[ 0 ], amb.lum * D.ambGain ) );
		if ( this.dust ) {

			this.dust.visible = false;
			this.dust.position.set( this.center.x, this.floorY + 0.02 * S, this.center.z );
			const c = lin( D.color ), du = this.dust.material.userData.u;
			du.tint.value.set( c[ 0 ] * this.ambLum * 2, c[ 1 ] * this.ambLum * 2, c[ 2 ] * this.ambLum * 2 );

		}

		this.waveMesh.position.copy( this.center );
		this.waveMesh.quaternion.copy( this.director.camera.quaternion );
		this.showDistortion( this.waveMesh, true );
		for ( const e of [ this.sparks, this.embers ] ) {

			e.ps.emitter.position.copy( this.center );
			e.ps.emitter.quaternion.copy( this.q );

		}

		this.fire( this.sparks, this.power );
		this.fire( this.embers, this.power );
		if ( this.flash > 0 ) {

			// 光源挪到命中点朝来向一侧，照亮周围地面和目标正面，又不把贴脸的目标照成白板
			this.lightBase.copy( this.pos ).y += 0.25 * S;
			if ( dir ) this.lightBase.addScaledVector( dir, - IMPACT_LIGHT.back * S );
			this.lightPos.copy( this.lightBase );
			this.director.light( { position: this.lightPos, color: 0xff9a50, intensity: IMPACT_LIGHT.intensity * this.flash * this.power * S * S, distance: IMPACT_LIGHT.distance * S,
				env: IMPACT_LAYERS.light, follow: this.follow ? this.lightPos : null } );

		}

		// 子特效（def.children 声明，spawn 参数 scorch 可覆盖，null = 不生成）：传 spawnScale（不是 this.scale，否则 worldScale 乘两次）
		if ( this.nearGround ) this.child( 'scorch', { position: this.pos, floorY: this.floorY, power: this.power, scale: this.spawnScale } );
		// 冲击帧：spawn 这一帧就把面片摆到 t = 0（冲击是在弹体的 update 里 spawn 的，自己的第一次 update 要到下一步）
		this.update( ZERO_DT );

	}

	update( dt ) {

		this.t += dt.core;
		const t = this.t, S = this.scale, ss = Math.sqrt( this.power ) * S, A = IMPACT_ATLAS;
		if ( this.follow ) this.lightPos.copy( this.lightBase ).add( this.group.position );
		// 闪：减闪模式下辉光和白热一起压（flash 放行系数）
		const fl = envelope( t, A.burst.flash ) * A.burst.flash.peak * this.flash;
		const heat = 0.55 + 0.45 * this.flash;
		const U = this.burst.material.userData.u;
		const k = clamp01( t / this.duration );
		if ( this.baked ) {

			const frame = burstFrame( t ), u = frame / ( this.track.length - 1 );
			const c = burstCurves( u, { track: this.track, frame, fireRadius: this.fireRadius } );
			// 火段乘 gain（进 bloom），转烟之后按场景环境光受光
			const w = sstep( 0.34, 0.62, u ), g = A.burst.gain * heat * ( 1 - w ) + A.burst.smoke * Math.min( 1.4, this.ambLum * 2.2 ) * w;
			U.frame.value = frame;
			U.t.value = u;
			U.center.value.set( c.cx, c.cy );
			U.scale.value = c.scale;
			U.amp.value = c.amp;
			U.threshold.value = c.threshold;
			U.cool.value.set( c.cool[ 0 ], c.cool[ 1 ], c.cool[ 2 ] );
			U.hot.value = 1 + ( c.hot - 1 ) * this.flash;
			U.tint.value.set( c.baseTint[ 0 ] * g, c.baseTint[ 1 ] * g, c.baseTint[ 2 ] * g );
			U.gain.value = A.burst.gain * heat;
			U.smoke.value = w;

		} else {

			const c = spriteBurstCurves( k ), f = c.fire, s = c.smoke, d = dissolveParams( s.dissolve ), amb = Math.min( 1.4, this.ambLum * 2.2 );
			U.t.value = k;
			U.fScale.value = f.scale;
			U.fAmp.value = f.amp;
			U.fThreshold.value = f.threshold;
			U.cool.value.set( f.cool[ 0 ], f.cool[ 1 ], f.cool[ 2 ] );
			U.hot.value = 1 + ( f.hot - 1 ) * this.flash;
			U.sScale.value = s.scale;
			U.sAmp.value = s.amp;
			U.sRise.value = s.rise;
			U.sThreshold.value = d.threshold;
			U.sFade.value = d.fade * s.appear;
			// 烟的受光：底色 × 环境光，前段再加火光
			const SM = SPRITE_BURST.smoke, base = s.lift * amb, glow = s.glow * heat;
			U.lit.value.set( SM.tint[ 0 ] * base + SM.warm[ 0 ] * glow, SM.tint[ 1 ] * base + SM.warm[ 1 ] * glow, SM.tint[ 2 ] * base + SM.warm[ 2 ] * glow );
			U.gain.value = A.burst.gain * heat;

		}

		U.flash.value = fl;
		U.fade.value = 1 - sstep( 0.9, 1, k );
		this.burst.visible = t < this.duration;
		// 贴地尘团：比火晚一拍，走 ambient 时钟（顿帧期间几乎不动）
		if ( this.dust && this.nearGround ) {

			const D = A.dust;
			if ( t >= D.delay ) this.ta += dt.ambient;
			const u = clamp01( this.ta / D.life ), on = t >= D.delay && u < 1;
			this.dust.visible = on;
			if ( on ) {

				const c = dustCurves( u ), d = dissolveParams( c.dissolve ), du = this.dust.material.userData.u;
				this.dust.scale.set( D.size * ss * c.sx, D.size * ss * c.sy, 1 );
				du.t.value = u;
				du.amp.value = c.amp;
				du.threshold.value = d.threshold;
				du.fade.value = d.fade;
				du.appear.value = c.appear * D.alpha;
				const fc = lin( D.fireColor ), w = D.fire * heat * ( 1 - sstep( 0.08, 0.5, u ) );
				du.warm.value.set( fc[ 0 ] * w, fc[ 1 ] * w, fc[ 2 ] * w );

			}

		}

		// 冲击波：面片放大把波前推出去
		const WV = IMPACT_WAVE, kv = t / WV.life;
		if ( kv < 1 ) {

			const front = 0.45 * ( WV.size0 + ( WV.size1 - WV.size0 ) * EASE.outExpo( kv ) ) * ss; // 波前半径（米），和 C01 一样
			this.waveMesh.scale.setScalar( 2 * front / A.wave.front );
			this.wave.uniforms.amp.value = WV.amp * A.wave.amp * Math.pow( 1 - kv, 1.5 ) * sstep( 0, A.wave.rampIn, t );

		} else this.showDistortion( this.waveMesh, false );
		return t < this.duration || this.liveParticles() > 0;

	}

}

/**
 * 层清单（layer-lint.js 格式；冲击帧 = 0）。life 取包络长度、序列帧播完的时长或粒子最长寿命；hdr 是贴图顶端 1 × 倍率的估算：
 * 火团 1 × gain 1.5 × 刚炸开的白热 1.8（只在头 0.1 s，之后 ≤ 1.5）≈ 2.7；烘焙火 1.5 × 乘色 1.22 + 白热细纹 ≈ 2.2；
 * 辉光 0.6；余烬 1.9；火星针 2.2。没有超过 4 的层。地面层（焦痕）在子特效 scorch 里，这里列一行说明时序。
 */
export const IMPACT_ATLAS_LAYER_LIST = Object.freeze( [
	{ id: 'glow', role: 'flash', start: 0, life: 0.17, blend: 'premult', hdr: 0.6 },
	{ id: 'fire', role: 'core', start: 0, life: 0.55, blend: 'premult', hdr: 2.7 },
	{ id: 'baked', role: 'body', start: 0, life: 0.85, blend: 'premult', hdr: 2.2 },
	{ id: 'smoke', role: 'smoke', start: 0.6, life: 1.1, blend: 'premult', hdr: 0.9 },
	{ id: 'dust', role: 'smoke', start: 0.03, life: 1.35, blend: 'premult', hdr: 0.9 },
	{ id: 'sparks', role: 'sparks', start: 0, life: 0.75, blend: 'additive', hdr: 2.2 },
	{ id: 'embers', role: 'sparks', start: 0, life: 1.25, blend: 'premult', hdr: 1.9 },
	{ id: 'scorch', role: 'ground', start: 0, life: 3.2, blend: 'premult', hdr: 1.1 },
	{ id: 'wave', role: 'distortion', start: 0, life: 0.4, blend: 'none', hdr: 0 },
	{ id: 'light', role: 'light', start: 0, life: 0.33, blend: 'none', hdr: 0 }
] );

/** 冲击：priority 3（命中，满额也不被拒）。flashes 声明局部闪光时刻（相对开始，秒）。粒子上限按力量 1.5 留余量。贴图要先 loadAtlasSet。 */
export function impactAtlasDef( { id = 'impact', maxPool = 4, preload = 2, scorch = 'scorch' } = {} ) {

	return {
		id, priority: PRIORITY.hit, maxPool, preload,
		children: { scorch }, // 子特效声明：预热时检查都注册了
		layerList: IMPACT_ATLAS_LAYER_LIST,
		layerLint: { grounded: true },
		budget: { maxParticles: 80 },
		timeline: { first: 0, last: 0.17, end: 2.0 },
		flashes: [ 0 ],
		layers: IMPACT_LAYERS,
		hitstop: { core: 'realtime', sparks: 'freeze', ambient: 0.05 },
		factory: ( director, def ) => new ImpactAtlasInstance( director, def )
	};

}

// ---------------------------------------------------------------------------
// 焦痕贴花（一张贴地面片）：冲击那一刻裂缝发烫 → 橙 → 红 → 冷成暗缝；焦痕停留 life 秒，末段被噪声啃掉
// ---------------------------------------------------------------------------
/**
 *   life      暗痕停留（秒）；glowLife 裂缝从发烫到熄灭（秒）；fadeFrom 寿命过了这个比例开始被噪声啃掉
 *   size      面片边长（米，× √power × 尺度）；grow 几秒内从中心长满；glow 刚炸完时裂缝的热度（> 1 橙黄，往下是橙红、暗红）
 */
export const SCORCH_DECAL = Object.freeze( { life: 3.2, glowLife: 1.1, fadeFrom: 0.65, size: 3.0, grow: 0.05, glow: 1.6 } );

export class ScorchDecalInstance extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		const geo = new PlaneGeometry( 1, 1 );
		geo.rotateX( - Math.PI / 2 );
		this.decal = this.addMesh( new Mesh( geo, scorchDecalMaterial( { decal: atlasTexture( 'decal' ), tiles: atlasTexture( 'tiles' ) } ) ), 0.6 );
		this.decal.renderOrder = - 2;

	}

	start( p ) {

		const K = SCORCH_DECAL;
		this.t = 0;
		this.decal.position.set( p.position.x, ( p.floorY ?? 0 ) + 0.012 * this.scale, p.position.z );
		this.decal.rotation.y = this.rng.range( 0, Math.PI * 2 );
		this.decal.scale.setScalar( K.size * Math.sqrt( p.power ?? 1 ) * this.scale );
		this.decal.visible = true;
		this.flash = this.director.reducedFlash ? 0.5 : 1; // 发烫的裂缝不是闪光，减闪模式下收一半
		this.apply();

	}

	apply() {

		const K = SCORCH_DECAL, t = this.t, u = this.decal.material.userData.u;
		u.grow.value = 1.3 * Math.min( 1, ( t + 1 / 60 ) / K.grow );
		u.glow.value = t < K.glowLife ? K.glow * this.flash * Math.pow( 1 - t / K.glowLife, 1.6 ) : 0;
		u.erode.value = sstep( K.fadeFrom, 1, t / K.life );

	}

	update( dt ) {

		this.t += dt.ambient;
		this.apply();
		return this.t < SCORCH_DECAL.life;

	}

}

export function scorchDecalDef( { id = 'scorch', maxPool = 4, preload = 2 } = {} ) {

	const K = SCORCH_DECAL;
	return {
		id, priority: PRIORITY.ambient, maxPool, preload,
		budget: { maxParticles: 0 },
		timeline: { first: 0, last: 0, end: K.life },
		layerList: [
			{ id: 'char', role: 'ground', start: 0, life: K.life, blend: 'premult', hdr: 1 },
			{ id: 'crackGlow', role: 'ground', start: 0, life: K.glowLife, blend: 'premult', hdr: 1.1 }
		],
		layerLint: { fragment: true }, // 只作为冲击的子特效出现
		flashes: [],
		factory: ( director, def ) => new ScorchDecalInstance( director, def )
	};

}
