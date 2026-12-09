// M15 简化版 —— 地面反应场：焦痕（char）+ 余热（heat）两个通道
// 思路出自 ultra-elements src/vfx/GroundField.js:5-22（MIT；A 通道 heat / char / wet / frost），这里不做整张场贴图，
// 用一块贴地的预乘网格表达单次命中的焦痕与余热（离地 0.012 m、不写深度）。完整的地面场（局部更新、多通道）留给 D5 / D6。
import { Mesh, PlaneGeometry, MeshBasicNodeMaterial, CustomBlending, OneFactor, OneMinusSrcAlphaFactor } from 'three/webgpu';
import { uniform, uv, float, smoothstep, vec3 } from 'three/tsl';
import { VFXInstance, PRIORITY } from '../director.js';
import { envelope } from '../envelope.js';
import { colorRamp, fbm01, erode, erodeEdge } from '../fx-nodes.js';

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
		flashes: [],
		factory: ( director, def ) => new ScorchInstance( director, def )
	};

}
