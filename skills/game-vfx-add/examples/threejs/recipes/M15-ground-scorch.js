// M15 —— 地面反应：焦痕（scorchDef）与三层裂纹贴花（crackDecalDef）
// 思路出自 ultra-elements src/vfx/GroundField.js:5-22（MIT；A 通道 heat / char / wet / frost），这里不做整张场贴图，
// 用贴地的网格表达单次命中的地面反应（离地约 1 cm、不写深度）。完整的地面场（局部更新、多通道）留给 D5 / D6。
//
// 焦痕（ART-D1 返工，G6 §3.1 L13 + §8.1 D1「两层裂纹贴花：焦黑 + 发光回缩」）—— 时序是「冲击那一刻最热」：
//   0 s          裂纹 3 帧内从中心爬满，芯线白热（HDR 3.8）；中心一块熔痕余热；焦黑底同时烙上
//   0–1.1 s      发光裂纹冷却：白 → 黄 → 橙 → 红 → 熄灭，同时往中心回缩（外圈先冷）
//   1.1–3.2 s    只剩焦黑底 + 暗裂纹 + 浅色碎屑（冷却后的暗痕）
//   最后 35%     被噪声从外往里啃掉（不是整体淡出，也不硬切）
// 返工前是一块网格、褪去时侵蚀前沿才带余火，所以发光裂纹到最后才出现（时序反了）。
import { Mesh, PlaneGeometry, MeshBasicNodeMaterial, CustomBlending, OneFactor, OneMinusSrcAlphaFactor, AdditiveBlending, Color } from 'three/webgpu';
import { uniform, uv, float, smoothstep, vec3, vec4, texture, color } from 'three/tsl';
import { VFXInstance, PRIORITY } from '../director.js';
import { envelope, keyframes } from '../envelope.js';
import { colorRamp, fbm01, erode } from '../fx-nodes.js';
import { crackTexture } from '../textures.js';
import { PALETTE } from '../palette.js';
import { decalMaskRadius, glowColorAt, glowHdrAt } from '../crack-pattern.js';

const FIRE = PALETTE.fire;
const lin = ( hex ) => new Color( hex ).toArray(); // sRGB 十六进制 → 线性 [r, g, b]

/**
 * 焦痕的时间与取值（G6 L13）：
 *   life      暗痕停留 3.2 s（L13：3–5 s；取下限，D1 每 3.6 s 一发，同一处不叠两块）
 *   glowLife  发光裂纹从白热到熄灭 1.1 s（L13：0.7–1.3 s）
 *   fadeFrom  寿命过了 65% 开始被噪声啃掉（§3.0 第 7 条：最后 30–45% 寿命侵蚀收尾）
 *   heat      中心熔痕余热的包络；charColor 焦黑 #0c0806（L13）；size（米，× √power × scale）、charAlpha、pattern、
 *             glowEdge（发光裂纹最外圈相对中心的亮度）、glowGain（发光层整体倍率：L13 的 3.8 原样用的话，过 bloom 是地上一朵
 *             比火团还抢眼的白花，ART-D1 第 2 版看到的；× 0.55 后峰值约 2.1）是暂定
 */
export const SCORCH_LAYERS = Object.freeze( {
	life: 3.2,
	glowLife: 1.1,
	fadeFrom: 0.65,
	size: 2.8,
	heat: { attack: 0.03, hold: 0.06, release: 0.75, releaseEase: 'outQuad' },
	charColor: 0x0c0806,
	charAlpha: 0.8,
	glowEdge: 0.2,
	glowGain: 0.55,
	pattern: { seed: 5, rays: 13, cells: 6, warp: 0.08 }
} );

/** 发光裂纹的冷却色（线性 rgb，t / glowLife）：fire 七槽 core → hi → main → deep → accent。火焦痕不用 crack-pattern.js 通用色标开头的蓝白。 */
const SCORCH_GLOW_COLOR = keyframes( [ [ 0, lin( FIRE.core ) ], [ 0.05, lin( FIRE.hi ) ], [ 0.18, lin( FIRE.main ) ], [ 0.5, lin( FIRE.deep ) ], [ 1, lin( FIRE.accent ) ] ] );
/** 发光裂纹 HDR（G6 L13：3.8 → 2.3 → 1.25 → 0，时间点按 glowLife 归一）。 */
const SCORCH_GLOW_HDR = keyframes( [ [ 0, 3.8 ], [ 1 / 6, 2.3 ], [ 0.5, 1.25 ], [ 1, 0 ] ] );

function premultMaterial() {

	const m = new MeshBasicNodeMaterial( { transparent: true, depthWrite: false } );
	m.blending = CustomBlending;
	m.blendSrc = OneFactor;
	m.blendDst = OneMinusSrcAlphaFactor;
	return m;

}

function radialMask( uMask ) {

	const r = uv().mul( 2 ).sub( 1 ).length();
	return float( 1 ).sub( smoothstep( uMask.sub( 0.08 ), uMask, r ) );

}

export class ScorchInstance extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		const L = SCORCH_LAYERS;
		this.uMask = uniform( 0 ); // 暗层、碎屑层的径向遮罩
		this.uGlowMask = uniform( 0 ); // 发光层的径向遮罩（回缩得更快）
		this.uGlow = uniform( new Color( 0, 0, 0 ) );
		this.uHdr = uniform( 0 );
		this.uHeat = uniform( 0 );
		this.uFade = uniform( 0 );
		const geo = new PlaneGeometry( 1, 1 );
		geo.rotateX( - Math.PI / 2 );
		const p = uv().sub( 0.5 ).mul( 2 );
		const d = p.length();
		const n = fbm01( vec3( p.mul( 3.2 ), 0.0 ), 4 );
		// 收尾：噪声侵蚀，外圈先没（进度按半径提前）
		const keep = erode( n, this.uFade.mul( 1.25 ).sub( float( 1 ).sub( d ).mul( 0.25 ) ).clamp( 0, 1 ), 0.07 );
		const t = texture( crackTexture( L.pattern ), uv() );
		const mask = radialMask( this.uMask );

		// 焦黑底 + 中心熔痕余热（预乘：rgb = 余热发出的光，alpha = 焦黑遮挡）；边缘按噪声参差，不是圆盘
		const base = premultMaterial();
		const charMask = float( 1 ).sub( smoothstep( 0.22, 0.9, d.add( n.sub( 0.5 ).mul( 0.5 ) ) ) ).mul( mask ).mul( keep );
		const heatMask = float( 1 ).sub( smoothstep( 0.0, 0.5, d.add( n.sub( 0.5 ).mul( 0.3 ) ) ) );
		const heat = colorRamp( heatMask.mul( this.uHeat ).clamp( 0, 1 ), [ [ 0, 0x000000 ], [ 0.35, FIRE.accent ], [ 0.7, FIRE.main ], [ 1, FIRE.hi ] ] ).mul( heatMask.mul( this.uHeat ).mul( 1.6 ) );
		const charA = charMask.mul( L.charAlpha );
		base.colorNode = vec4( color( L.charColor ).mul( charA ).add( heat ), charA );

		const debris = premultMaterial();
		const a0 = t.b.mul( mask ).mul( keep ).mul( 0.8 );
		debris.colorNode = vec4( vec3( 0.42, 0.37, 0.31 ).mul( a0 ), a0 );

		const dark = premultMaterial();
		dark.colorNode = vec4( 0, 0, 0, t.r.mul( mask ).mul( keep ).mul( 0.9 ) );

		const glow = new MeshBasicNodeMaterial( { transparent: true, depthWrite: false, blending: AdditiveBlending } );
		// 越靠外越暗（中心最热）：外圈只有 glowEdge 倍，整片不会烧成一朵白花
		const falloff = float( 1 ).sub( d.clamp( 0, 1 ).mul( 1 - L.glowEdge ) );
		glow.colorNode = vec4( this.uGlow.mul( this.uHdr ).mul( t.g ).mul( falloff ).mul( radialMask( this.uGlowMask ) ), 1 );

		this.layers = {
			char: this.addMesh( new Mesh( geo, base ), 0.6 ),
			debris: this.addMesh( new Mesh( geo, debris ), 0 ),
			dark: this.addMesh( new Mesh( geo, dark ), 0 ),
			glow: this.addMesh( new Mesh( geo, glow ), 1 )
		};
		this.layers.char.renderOrder = - 4;
		this.layers.debris.renderOrder = - 3;
		this.layers.dark.renderOrder = - 2;
		this.layers.glow.renderOrder = - 1;
		this.order = [ this.layers.char, this.layers.debris, this.layers.dark, this.layers.glow ];
		this.decal = this.layers.char; // 接入方与测试按这个名字读焦痕的位置和尺寸
		this.rgb = [ 0, 0, 0 ];

	}

	start( p ) {

		this.t = 0;
		this.power = p.power ?? 1;
		const y0 = ( p.floorY ?? 0 ) + 0.01 * this.scale, rot = this.rng.range( 0, Math.PI * 2 );
		const size = SCORCH_LAYERS.size * Math.sqrt( this.power ) * this.scale;
		for ( let k = 0; k < this.order.length; k ++ ) {

			const m = this.order[ k ];
			m.position.set( p.position.x, y0 + 0.002 * k * this.scale, p.position.z );
			m.rotation.y = rot;
			m.scale.setScalar( size );
			m.visible = true;

		}

		this.apply();

	}

	apply() {

		const L = SCORCH_LAYERS, t = this.t;
		const g = Math.min( 1, t / L.glowLife );
		this.uMask.value = decalMaskRadius( t, L.life );
		this.uGlowMask.value = decalMaskRadius( t, L.glowLife * 1.2 );
		SCORCH_GLOW_COLOR.at( g, this.rgb );
		this.uGlow.value.setRGB( this.rgb[ 0 ], this.rgb[ 1 ], this.rgb[ 2 ] );
		this.uHdr.value = SCORCH_GLOW_HDR.at( g ) * L.glowGain;
		this.uHeat.value = envelope( t, L.heat );
		this.uFade.value = Math.min( 1, Math.max( 0, ( t / L.life - L.fadeFrom ) / ( 1 - L.fadeFrom ) ) );
		this.layers.glow.visible = g < 1; // 冷透之后不再画发光层

	}

	update( dt ) {

		this.t += dt.ambient;
		this.apply();
		return this.t < SCORCH_LAYERS.life;

	}

}

export function scorchDef( { id = 'scorch', maxPool = 6, preload = 2 } = {} ) {

	const L = SCORCH_LAYERS;
	return {
		id, priority: PRIORITY.ambient, maxPool, preload,
		budget: { maxParticles: 0 },
		timeline: { first: 0, last: 0, end: L.life },
		layers: SCORCH_LAYERS,
		// 层清单（E8）：焦黑底（带中心余热）+ 三层裂纹贴花；只作为冲击的子特效出现。发光层峰值 3.8 × glowGain，没有超过 4 的层
		layerList: [
			{ id: 'char', role: 'ground', start: 0, life: L.life, blend: 'premult', hdr: 1.6 },
			{ id: 'debris', role: 'ground', start: 0, life: L.life, blend: 'premult', hdr: 1 },
			{ id: 'dark', role: 'ground', start: 0, life: L.life, blend: 'premult', hdr: 0 },
			{ id: 'glow', role: 'ground', start: 0, life: L.glowLife, blend: 'additive', hdr: 3.8 * L.glowGain }
		],
		layerLint: { fragment: true },
		flashes: [],
		factory: ( director, def ) => new ScorchInstance( director, def )
	};

}

// ---------------------------------------------------------------------------
// 三层地面贴花（P2C-ENG-1 E7，G6 L13）：同一张裂纹图案（同 seed）三层对齐 ——
//   碎屑层（浅色斑点，预乘）· 暗裂纹层（焦黑遮挡，预乘）· 发光裂纹层（加法，进 bloom）
// 径向遮罩：前 3 帧爬到 0.95，30% 寿命收到 0.85，结束收到 0.25（crack-pattern.js decalMaskRadius）；
// 发光五段冷却 + HDR 3.8 → 2.3 → 1.25 → 0（60% 寿命之后不再有高光）。图案参数 pattern 透传给 crackTexture（rays / cells / warp / seed）。
export const CRACK_DECAL_LAYERS = Object.freeze( [
	{ id: 'debris', role: 'ground', blend: 'premult' },
	{ id: 'dark', role: 'ground', blend: 'premult' },
	{ id: 'glow', role: 'ground', blend: 'additive' }
] );

export class CrackDecalInstance extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		const tex = crackTexture( def.pattern );
		this.tex = tex;
		this.uMask = uniform( 0 );
		this.uGlow = uniform( new Color( 0, 0, 0 ) );
		this.uHdr = uniform( 0 );
		this.uAmt = uniform( 1 );
		const geo = new PlaneGeometry( 1, 1 );
		geo.rotateX( - Math.PI / 2 );
		const t = texture( tex, uv() );
		const mask = radialMask( this.uMask );
		const debris = premultMaterial();
		const a0 = t.b.mul( mask ).mul( this.uAmt ).mul( 0.85 );
		debris.colorNode = vec4( vec3( 0.62, 0.56, 0.48 ).mul( a0 ), a0 );
		const dark = premultMaterial();
		dark.colorNode = vec4( 0, 0, 0, t.r.mul( mask ).mul( this.uAmt ).mul( 0.88 ) );
		const glow = new MeshBasicNodeMaterial( { transparent: true, depthWrite: false, blending: AdditiveBlending } );
		glow.colorNode = vec4( this.uGlow.mul( this.uHdr ).mul( t.g ).mul( mask ), 1 );
		this.layers = {
			debris: this.addMesh( new Mesh( geo, debris ), 0 ),
			dark: this.addMesh( new Mesh( geo, dark ), 0 ),
			glow: this.addMesh( new Mesh( geo, glow ), 1 )
		};
		this.layers.debris.renderOrder = - 3;
		this.layers.dark.renderOrder = - 2;
		this.layers.glow.renderOrder = - 1;
		this.rgb = [ 0, 0, 0 ];

	}

	start( p ) {

		this.t = 0;
		this.life = this.def.life;
		const y0 = ( p.floorY ?? 0 ) + 0.01 * this.scale, rot = this.rng.range( 0, Math.PI * 2 );
		const size = this.def.size * Math.sqrt( p.power ?? 1 ) * this.scale;
		let k = 0;
		for ( const m of [ this.layers.debris, this.layers.dark, this.layers.glow ] ) {

			m.position.set( p.position.x, y0 + 0.002 * k * this.scale, p.position.z );
			m.rotation.y = rot;
			m.scale.setScalar( size );
			m.visible = true;
			k ++;

		}

		this.apply();

	}

	apply() {

		const f = Math.min( 1, this.t / this.life );
		this.uMask.value = decalMaskRadius( this.t, this.life );
		glowColorAt( f, this.rgb );
		this.uGlow.value.setRGB( this.rgb[ 0 ], this.rgb[ 1 ], this.rgb[ 2 ] );
		this.uHdr.value = glowHdrAt( f );
		this.layers.glow.visible = this.uHdr.value > 0; // 60% 之后不再画发光层

	}

	update( dt ) {

		this.t += dt.ambient;
		this.apply();
		return this.t < this.life;

	}

}

/** 三层裂纹贴花。life 秒、size 米（× sqrt(power) × scale）；pattern 透传给 crackTexture。 */
export function crackDecalDef( { id = 'crackDecal', maxPool = 4, preload = 1, life = 2.6, size = 2.4, pattern = {} } = {} ) {

	return {
		id, priority: PRIORITY.ambient, maxPool, preload,
		budget: { maxParticles: 0 },
		timeline: { first: 0, last: 0, end: life },
		// 发光层 HDR 3.8 只在前 10% 寿命（之后 ≤ 2.3），按 HDR > 4 才算长亮的口径不报
		layerList: CRACK_DECAL_LAYERS.map( ( l ) => ( { ...l, start: 0, life: l.id === 'glow' ? 0.6 * life : life, hdr: l.id === 'glow' ? 3.8 : 1 } ) ),
		layerLint: { fragment: true },
		flashes: [],
		life, size, pattern,
		factory: ( director, def ) => new CrackDecalInstance( director, def )
	};

}
