// C01 —— 通用冲击叠层（rollshade src/runtime/ctx.ts:515-535 的 impact 叠层结构，MIT；分层规律见 G2 §2.3）
//
// 层（各自独立的混合模式与时间曲线，错峰起止；时间相对命中时刻，秒）：
//   光源    加法照明   起势 20 ms、保持 30 ms、0.28 s 衰减；放在命中点朝施法者一侧 0.7 m，免得把贴脸的目标照成白板
//   星芒    加法       0–0.16 s，最先最短最亮，过闪光限流（减闪封顶 0.15）
//   爆心    加法 TSL   0–0.32 s：温度色标（白热 → 橙 → 暗红）+ 噪声侵蚀消散（轮廓先蚀，形状参差），侵蚀前沿带一条高温亮边
//   光晕    加法       0.03 s 起势、0.37 s 内退，只铺一层暖光
//   火团    预乘       一次爆发 16 × 力量：冲出 → 阻尼刹住 → 膨胀上升，火转烟（C12 FIRE_BILLOW），湍流 + 自转
//   火花    加法拉伸   一次爆发 30 × 力量：阻尼 + 重力，顿帧期间冻结（sparks 层）
//   烟      预乘       延迟 0.08 s 爆发 10 × √力量：被火光照亮的暗灰烟，湍流飘散（ambient 层，顿帧 × 0.05）
//   地面环  加法 TSL   延迟 20 ms，半径按 outQuad 扩张，噪声侵蚀把环啃碎；只在离地 < 1.7 m 时出
//   焦痕 / 余烬  另 spawn（M15 / EmbersInstance）
// 粒子合计 56 × 力量（high），守住 N1 命中子上限 60（budget-tiers）。
import { Mesh, PlaneGeometry, SphereGeometry, Sprite, MeshBasicNodeMaterial, SpriteNodeMaterial, AdditiveBlending, Vector3 } from 'three/webgpu';
import { uniform, uv, float, color, texture, smoothstep, positionLocal, vec3 } from 'three/tsl';
import { VFXInstance, PRIORITY } from '../director.js';
import { radialTexture, puffTexture, starTexture } from '../textures.js';
import { envelope, EASE } from '../envelope.js';
import { colorRamp, fbm01, erode, erodeEdge, facing } from '../fx-nodes.js';
import { additiveMaterial, premultMaterial, gradient, curve, burstSystem, rateSystem, RenderMode } from './K01-quarks.js';
import { fireBillowBurst } from './C12-fire-smoke.js';

const clamp01 = ( x ) => Math.min( 1, Math.max( 0, x ) );

/** 各层时间曲线（envelope.js）。改节奏只改这里。 */
export const IMPACT_LAYERS = Object.freeze( {
	light: { attack: 0.02, hold: 0.03, release: 0.28, releaseEase: 'outQuad' },
	star: { attack: 0, hold: 0.02, release: 0.14, releaseEase: 'outQuad' },
	glow: { attack: 0.03, hold: 0.04, release: 0.3 },
	blast: { attack: 0, hold: 0.06, release: 0.26 },
	ring: { delay: 0.02, attack: 0.03, hold: 0.05, release: 0.32 },
	smokeDelay: 0.08
} );

/**
 * 层清单（E8，layer-lint.js 格式；冲击帧 = 0）。life 取 IMPACT_LAYERS 的包络长度或粒子最长寿命；
 * hdr 按材质系数估算（颜色 × 强度峰值）：爆心芯部 heat=1 时 1.55 × 1.6 ≈ 2.5，侵蚀亮边所在处 heat 不到 0.5，叠上亮边约 3.4–3.9，取 3.9。
 */
export const IMPACT_LAYER_LIST = Object.freeze( [
	{ id: 'star', role: 'flash', start: 0, life: 0.16, blend: 'additive', hdr: 2.4 },
	{ id: 'glow', role: 'flash', start: 0, life: 0.37, blend: 'additive', hdr: 0.3 },
	{ id: 'blast', role: 'core', start: 0, life: 0.32, blend: 'additive', hdr: 3.9 },
	{ id: 'billows', role: 'body', start: 0, life: 0.85, blend: 'premult', hdr: 1 },
	{ id: 'sparks', role: 'sparks', start: 0, life: 0.8, blend: 'additive', hdr: 1 },
	{ id: 'ring', role: 'ground', start: 0.02, life: 0.4, blend: 'additive', hdr: 0.35 },
	{ id: 'smoke', role: 'smoke', start: 0.08, life: 2.0, blend: 'premult', hdr: 0.2 },
	{ id: 'light', role: 'light', start: 0, life: 0.33, blend: 'none', hdr: 0 }
] );

/** 爆心温度色标（sRGB）。 */
export const BLAST_RAMP = Object.freeze( [ [ 0, 0x3a0802 ], [ 0.25, 0xa8280a ], [ 0.5, 0xff6a18 ], [ 0.75, 0xffc060 ], [ 1, 0xfffaf0 ] ] );

function starMaterial() {

	const uIntensity = uniform( 0 );
	const m = new SpriteNodeMaterial( { transparent: true, depthWrite: false, blending: AdditiveBlending } );
	const s = texture( starTexture( { size: 64 } ), uv() );
	m.colorNode = color( 0xfff0d0 ).mul( s.r ).mul( uIntensity );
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

/** 爆心：温度 = 朝向 + 噪声 − 年龄（越老越冷）；侵蚀进度随年龄推进，前沿一条高温亮边。 */
function blastMaterial() {

	const uTime = uniform( 0 );
	const uIntensity = uniform( 0 );
	const uAge = uniform( 0 );
	const uErode = uniform( 0 );
	const m = new MeshBasicNodeMaterial( { transparent: true, depthWrite: false, blending: AdditiveBlending } );
	const f = facing();
	const n = fbm01( positionLocal.mul( 2.4 ).add( vec3( 0, uTime.mul( - 1.2 ), 0 ) ), 4 );
	const heat = f.pow( 1.1 ).mul( 0.6 ).add( n.mul( 0.5 ) ).sub( uAge.mul( 0.55 ) ).clamp( 0, 1 );
	// 轮廓处侵蚀进度提前 0.45：爆心从第一帧起就是参差的火团轮廓，而不是光滑的球
	const prog = uErode.add( float( 1 ).sub( f ).mul( 0.45 ) ).clamp( 0, 1 );
	const mask = erode( n, prog, 0.07 );
	const edge = erodeEdge( n, prog, 0.07, 0.035 );
	m.colorNode = colorRamp( heat, BLAST_RAMP ).mul( heat.mul( 1.3 ).add( 0.25 ) ).add( color( 0xff8a2a ).mul( edge.mul( 1.5 ) ) ).mul( uIntensity );
	m.opacityNode = mask.mul( f.pow( 0.5 ) );
	Object.assign( m.userData, { uTime, uIntensity, uAge, uErode } );
	return m;

}

/** 地面冲击环：环带 × 噪声明暗，随进度被噪声侵蚀啃碎。 */
function ringMaterial() {

	const uIntensity = uniform( 0 );
	const uErode = uniform( 0 );
	const m = new MeshBasicNodeMaterial( { transparent: true, depthWrite: false, blending: AdditiveBlending } );
	const p = uv().sub( 0.5 ).mul( 2 );
	const d = p.length();
	const band = smoothstep( 0.55, 0.88, d ).mul( float( 1 ).sub( smoothstep( 0.88, 1.0, d ) ) );
	const n = fbm01( vec3( p.mul( 3.5 ), 0.0 ), 3 );
	m.colorNode = color( 0xffa060 ).mul( band ).mul( n.mul( 0.8 ).add( 0.2 ) ).mul( uIntensity );
	m.opacityNode = band.mul( erode( n, uErode, 0.1 ) );
	Object.assign( m.userData, { uIntensity, uErode } );
	return m;

}

export class ImpactInstance extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		this.pos = new Vector3();
		this.lightPos = new Vector3();
		this.lightBase = new Vector3();
		this.star = this.addMesh( new Sprite( starMaterial() ), 1.0 );
		this.glow = this.addMesh( new Sprite( glowMaterial( 0xff9a4a ) ), 0.0 );
		this.blast = this.addMesh( new Mesh( new SphereGeometry( 1, 32, 20 ), blastMaterial() ), 0.8 );
		const ringGeo = new PlaneGeometry( 1, 1 );
		ringGeo.rotateX( - Math.PI / 2 );
		this.ring = this.addMesh( new Mesh( ringGeo, ringMaterial() ), 0.3 );

		this.billows = this.addSystem( fireBillowBurst( { seed: 5 } ), { layer: 'core', baseBurst: 16 } );

		this.sparks = this.addSystem( burstSystem( {
			material: additiveMaterial( radialTexture( { size: 16, power: 1.0 } ), { emissive: 0.9 } ),
			life: [ 0.35, 0.8 ], speed: [ 4, 10 ], startSize: [ 0.045, 0.08 ], radius: 0.15,
			renderMode: RenderMode.StretchedBillBoard, speedFactor: 0.03,
			color: gradient( [ [ 0, 1.0, 0.95, 0.78, 1 ], [ 0.3, 1.0, 0.62, 0.22, 1 ], [ 1, 0.8, 0.16, 0.04, 0 ] ] ),
			force: [ 0, - 1, 0, 9.8 ], drag: 0.3, renderOrder: 4
		} ), { layer: 'sparks', baseBurst: 30 } );

		this.smoke = this.addSystem( burstSystem( {
			material: premultMaterial( puffTexture( { seed: 11, size: 64 } ), { emissive: 0.15 } ),
			life: [ 1.3, 2.0 ], speed: [ 0.4, 1.2 ], startSize: [ 0.7, 1.0 ], radius: 0.4,
			color: gradient( [ [ 0, 0.20, 0.10, 0.05, 0.0 ], [ 0.12, 0.06, 0.05, 0.045, 0.45 ], [ 0.6, 0.042, 0.04, 0.038, 0.36 ], [ 1, 0, 0, 0, 0 ] ] ),
			size: curve( 0.6, 1.15, 1.6, 1.95 ), force: [ 0, 1, 0, 0.55 ], drag: 0.35,
			turbulence: { scale: 1.1, strength: 1.4, timeScale: 0.5, seed: 21 }, spin: [ - 0.6, 0.6 ],
			soft: true, softFar: 0.3, renderOrder: 1
		} ), { layer: 'ambient', baseBurst: 10 } );

	}

	/**
	 * params：{ position, power = 1, dir?, floorY = 0, scorch = 'scorch', embers = 'embers', scale?, follow? }
	 * 尺度：所有空间常数乘 this.scale（Director 已处理粒子系统）；光源强度乘 scale²（距离放大后照度不变）。
	 */
	start( p ) {

		const S = this.scale;
		this.pos.copy( p.position );
		this.power = p.power ?? 1;
		this.floorY = p.floorY ?? 0;
		this.t = 0;
		this.smokePending = true;
		const nearGround = this.pos.y - this.floorY < 1.7 * S;
		// 局部闪光：星芒 + 光源算一次，过 Director 限流（减闪封顶 0.15）
		this.flash = this.director.requestFlash( 1 );
		for ( const m of [ this.star, this.glow, this.blast ] ) {

			m.position.copy( this.pos );
			m.visible = true;

		}

		this.ring.visible = nearGround;
		this.ring.position.set( this.pos.x, this.floorY + 0.03 * S, this.pos.z );
		const bm = this.blast.material.userData;
		bm.uTime.value = 0;
		bm.uErode.value = 0;
		this.star.material.userData.uIntensity.value = 0;
		// 命中点通常贴着目标表面：火团和烟往来向一侧、上方挪一点，免得一半埋进目标里被软粒子淡掉
		const back = p.dir ? p.dir : null;
		for ( const e of [ this.billows, this.sparks, this.smoke ] ) e.ps.emitter.position.copy( this.pos );
		if ( back ) {

			this.billows.ps.emitter.position.addScaledVector( back, - 0.3 * S );
			this.smoke.ps.emitter.position.addScaledVector( back, - 0.5 * S );

		}

		this.smoke.ps.emitter.position.y += 0.3 * S;
		this.fire( this.billows, this.power );
		this.fire( this.sparks, this.power );
		if ( this.flash > 0 ) {

			// 光源挪到命中点朝来向一侧，照亮周围地面和目标正面，又不把贴脸的目标照成白板
			this.lightBase.copy( this.pos ).y += 0.25 * S;
			if ( p.dir ) this.lightBase.addScaledVector( p.dir, - 0.7 * S );
			this.lightPos.copy( this.lightBase );
			this.director.light( { position: this.lightPos, color: 0xff9a50, intensity: 22 * this.flash * this.power * S * S, distance: 6 * S,
				env: IMPACT_LAYERS.light, follow: this.follow ? this.lightPos : null } );

		}

		// 子特效（def.children 声明，spawn 参数 scorch / embers 可覆盖，null = 不生成）：传 spawnScale（不是 this.scale，
		// 否则 worldScale 乘两次）；焦痕和余烬留在原地，不跟随
		if ( nearGround ) this.child( 'scorch', { position: this.pos, floorY: this.floorY, power: this.power, scale: this.spawnScale } );
		this.child( 'embers', { position: this.pos, power: this.power, scale: this.spawnScale } );

	}

	update( dt ) {

		const h = dt.core;
		this.t += h;
		const t = this.t, P = this.power, sp = Math.sqrt( P ), ss = sp * this.scale, L = IMPACT_LAYERS; // ss：尺寸用（乘尺度）
		if ( this.follow ) this.lightPos.copy( this.lightBase ).add( this.group.position );

		// 星芒：强度乘闪光放行系数；尺寸略涨
		const ks = envelope( t, L.star );
		this.star.material.userData.uIntensity.value = 2.4 * this.flash * ks;
		this.star.scale.setScalar( 1.4 * ss * ( 1.3 - 0.3 * ks ) );
		this.star.visible = ks > 0;

		// 光晕
		const kg = envelope( t, L.glow );
		this.glow.material.userData.uIntensity.value = 0.3 * kg;
		this.glow.scale.setScalar( 2.6 * ss );
		this.glow.visible = kg > 0;

		// 爆心：0.18 s 内从 0.15 m 涨到 0.75 m（outExpo）；年龄推进温度下降，0.08 s 后开始被噪声侵蚀
		const life = L.blast.hold + L.blast.release;
		const a = clamp01( t / life );
		const bm = this.blast.material.userData;
		this.blast.scale.setScalar( ( 0.15 + 0.5 * EASE.outExpo( clamp01( t / 0.18 ) ) ) * ss );
		bm.uTime.value += h;
		bm.uAge.value = a;
		bm.uErode.value = EASE.smooth( clamp01( ( t - 0.08 ) / ( life - 0.08 ) ) );
		bm.uIntensity.value = 1.6 * ( t < life ? 1 : 0 );
		this.blast.visible = t < life;

		// 烟：比火团晚一拍
		if ( this.smokePending && t >= L.smokeDelay ) {

			this.smokePending = false;
			this.fire( this.smoke, sp );

		}

		// 地面环
		if ( this.ring.visible ) {

			const kr = envelope( t, L.ring );
			const span = L.ring.attack + L.ring.hold + L.ring.release;
			const pr = clamp01( ( t - L.ring.delay ) / span );
			this.ring.scale.setScalar( 2 * ( 0.3 + 1.9 * EASE.outQuad( pr ) ) * ss );
			this.ring.material.userData.uIntensity.value = 0.35 * kr;
			this.ring.material.userData.uErode.value = 0.25 + pr * 0.7;
			if ( t > L.ring.delay && kr <= 0 ) this.ring.visible = false;

		}

		return t < 0.5 || this.smokePending || this.liveParticles() > 0;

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

/** 冲击叠层：priority 3（命中，满额也不被拒）。flashes 声明局部闪光时刻（相对开始，秒）。 */
export function impactDef( { id = 'impact', maxPool = 4, preload = 2, scorch = 'scorch', embers = 'embers' } = {} ) {

	return {
		id, priority: PRIORITY.hit, maxPool, preload,
		children: { scorch, embers }, // 子特效声明：预热时检查都注册了（E6）
		layerList: IMPACT_LAYER_LIST,
		budget: { maxParticles: 60 },
		timeline: { first: 0, last: 0.16, end: 2.2 },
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
