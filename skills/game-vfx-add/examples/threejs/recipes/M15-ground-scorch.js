// M15 简化版 —— 地面反应场：焦痕（char）+ 余热（heat）两个通道
// 思路出自 ultra-elements src/vfx/GroundField.js:5-22（MIT；A 通道 heat / char / wet / frost），这里不做整张场贴图，
// 用一块贴地的预乘网格表达单次命中的焦痕与余热（离地 0.012 m、不写深度）。完整的地面场（局部更新、多通道）留给 D5 / D6。
import { Mesh, PlaneGeometry, MeshBasicNodeMaterial, CustomBlending, OneFactor, OneMinusSrcAlphaFactor, AdditiveBlending, Color } from 'three/webgpu';
import { uniform, uv, float, smoothstep, vec3, vec4, texture } from 'three/tsl';
import { VFXInstance, PRIORITY } from '../director.js';
import { envelope } from '../envelope.js';
import { colorRamp, fbm01, erode, erodeEdge } from '../fx-nodes.js';
import { crackTexture } from '../textures.js';
import { decalMaskRadius, glowColorAt, glowHdrAt } from '../crack-pattern.js';

/** 两个通道的时间曲线：余热快起慢退，焦痕先烙上、最后被噪声侵蚀褪去（不是线性淡出）。 */
export const SCORCH_LAYERS = Object.freeze( {
	heat: { attack: 0.05, hold: 0.1, release: 1.4, releaseEase: 'outQuad' },
	char: { attack: 0.12, hold: 1.4, release: 0 },
	fade: { start: 1.5, duration: 1.1 }
} );

function scorchMaterial() {

	const uHeat = uniform( 0 );
	const uChar = uniform( 0 );
	const uFade = uniform( 0 );
	const m = new MeshBasicNodeMaterial( { transparent: true, depthWrite: false } );
	// 预乘：rgb = 余热发出的光，alpha = 焦黑遮挡
	m.blending = CustomBlending;
	m.blendSrc = OneFactor;
	m.blendDst = OneMinusSrcAlphaFactor;
	const p = uv().sub( 0.5 ).mul( 2 );
	const d = p.length();
	const n = fbm01( vec3( p.mul( 3.2 ), 0.0 ), 4 );
	const charMask = float( 1 ).sub( smoothstep( 0.3, 0.95, d.add( n.sub( 0.5 ).mul( 0.4 ) ) ) );
	const heatMask = float( 1 ).sub( smoothstep( 0.0, 0.6, d.add( n.sub( 0.5 ).mul( 0.3 ) ) ) );
	const keep = erode( n, uFade, 0.06 );
	// 余热：中心发亮的熔痕，按温度色标从橙黄退到暗红；褪去时侵蚀前沿带一点余火
	const glow = colorRamp( heatMask.mul( uHeat ).clamp( 0, 1 ), [ [ 0, 0x000000 ], [ 0.35, 0x8a1a04 ], [ 0.7, 0xff5a12 ], [ 1, 0xffb050 ] ] );
	m.colorNode = glow.mul( keep ).add( vec3( 0.9, 0.25, 0.04 ).mul( erodeEdge( n, uFade, 0.05, 0.03 ).mul( charMask ).mul( 0.6 ) ) );
	m.opacityNode = charMask.mul( uChar ).mul( keep ).mul( 0.62 );
	Object.assign( m.userData, { uHeat, uChar, uFade } );
	return m;

}

export class ScorchInstance extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		const geo = new PlaneGeometry( 1, 1 );
		geo.rotateX( - Math.PI / 2 );
		this.decal = this.addMesh( new Mesh( geo, scorchMaterial() ), 0.6 );
		this.decal.renderOrder = - 1;

	}

	start( p ) {

		this.t = 0;
		this.power = p.power ?? 1;
		this.decal.position.set( p.position.x, ( p.floorY ?? 0 ) + 0.012 * this.scale, p.position.z );
		this.decal.scale.setScalar( 2.6 * Math.sqrt( this.power ) * this.scale );
		this.decal.rotation.y = this.rng.range( 0, Math.PI * 2 );
		this.decal.visible = true;

	}

	update( dt ) {

		this.t += dt.ambient;
		const t = this.t;
		const u = this.decal.material.userData;
		const L = SCORCH_LAYERS;
		u.uHeat.value = envelope( t, L.heat );
		u.uChar.value = Math.min( 1, t / L.char.attack );
		u.uFade.value = Math.min( 1, Math.max( 0, ( t - L.fade.start ) / L.fade.duration ) );
		return t < L.fade.start + L.fade.duration;

	}

}

export function scorchDef( { id = 'scorch', maxPool = 6, preload = 2 } = {} ) {

	return {
		id, priority: PRIORITY.ambient, maxPool, preload,
		budget: { maxParticles: 0 },
		timeline: { first: 0, last: 0, end: 2.6 },
		layers: SCORCH_LAYERS,
		// 层清单（E8）：同一块网格的两个通道（焦黑遮挡 + 余热发光）；只作为冲击的子特效出现
		layerList: [
			{ id: 'char', role: 'ground', start: 0, life: 2.6, blend: 'premult', hdr: 0 },
			{ id: 'heat', role: 'ground', start: 0, life: 1.55, blend: 'premult', hdr: 1 }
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

function radialMask( uMask ) {

	const r = uv().mul( 2 ).sub( 1 ).length();
	return float( 1 ).sub( smoothstep( uMask.sub( 0.08 ), uMask, r ) );

}

function premultMaterial() {

	const m = new MeshBasicNodeMaterial( { transparent: true, depthWrite: false } );
	m.blending = CustomBlending;
	m.blendSrc = OneFactor;
	m.blendDst = OneMinusSrcAlphaFactor;
	return m;

}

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
