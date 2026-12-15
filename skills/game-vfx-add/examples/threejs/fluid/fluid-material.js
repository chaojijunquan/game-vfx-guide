// fluid-material.js —— 流体显示材质（FLUID-DESIGN v1.6 §9.1、§4.3、§8）。
//
// 全部只设 colorNode / opacityNode（不设 fragmentNode：overdraw.js:49-53 换不了它的输出）；全部读 sim.displayNodes() 的 TextureNode
// （sim 每步末尾换绑 .value，材质从不换；运行中换材质只走 FluidSlab.swapMaterial）。
// 火拆两张：fire（普通混合、emissive 权重 1、renderOrder 5）与 smoke（普通混合、权重 0、renderOrder 0），共用一张状态（§0.2）。
// 烟的常数只在 fluid-core.js 的 SMOKE_LOOK（smokeShade 是 smokeShadeCpu 的 TSL 版；配方的 K01 接力烟团也用它，§9.1、§12.1 #28）。
import { MeshBasicNodeMaterial, NormalBlending, DoubleSide, Vector3 } from 'three/webgpu';
import {
	Fn, If, float, int, vec2, vec3, vec4, ivec2, uv, uniform, textureLoad, floor, fract, min, max, abs, clamp, mix, smoothstep, exp, pow, sqrt, select, length, positionWorld
} from 'three/tsl';
import { SMOKE_LOOK, FIRE_RAMP_S4, FIRE_GLOW, FIRE_TMAX, FLUID_TIERS } from './fluid-core.js';
import { valueNoiseNode } from './fluid-passes.js';

// ---------------------------------------------------------------------------
// 公共节点
// ---------------------------------------------------------------------------
/** 状态在显示 uv 处的双线性（像素心约定同 CPU sampleStateLinear）；tex 是 displayNodes 的 TextureNode，size 是 vec2(sx, sy)。 */
export function sampleStateAt( tex, size, uvNode ) {

	const px = clamp( uvNode.x.mul( size.x ).sub( 0.5 ), 0, size.x.sub( 1 ) ), py = clamp( uvNode.y.mul( size.y ).sub( 0.5 ), 0, size.y.sub( 1 ) );
	const i0 = min( floor( px ), max( size.x.sub( 2 ), 0 ) ), j0 = min( floor( py ), max( size.y.sub( 2 ), 0 ) );
	const tx = px.sub( i0 ), ty = py.sub( j0 );
	const i1 = min( i0.add( 1 ), size.x.sub( 1 ) ), j1 = min( j0.add( 1 ), size.y.sub( 1 ) );
	const L = ( i, j ) => textureLoad( tex, ivec2( int( i ), int( j ) ) );
	const a = L( i0, j0 ), b = L( i1, j0 ), c = L( i0, j1 ), d = L( i1, j1 );
	const top = a.add( b.sub( a ).mul( tx ) ), bot = c.add( d.sub( c ).mul( tx ) );
	return top.add( bot.sub( top ).mul( ty ) );

}

/** 显示用状态（含 low 两步插值：mix(statePrev, state, mixWeight)，推进帧 0.25、不推进帧 0.75，60 Hz 时 1）。 */
export function sampleState( n, uvNode = uv() ) {

	const cur = sampleStateAt( n.state, n.stateSize, uvNode ), prev = sampleStateAt( n.statePrev, n.stateSize, uvNode );
	return mix( prev, cur, n.mixWeight );

}

/** 世界切向速度 A + u′（手写双线性，格心约定同 CPU sampleVel），给 D10 流图法线、D13 螺旋带。 */
export function worldVelocity( n, uvNode = uv() ) {

	const g = n.gridSize;
	const px = clamp( uvNode.x.mul( g.x ).sub( 0.5 ), 0, g.x.sub( 1 ) ), py = clamp( uvNode.y.mul( g.y ).sub( 0.5 ), 0, g.y.sub( 1 ) );
	const i0 = min( floor( px ), max( g.x.sub( 2 ), 0 ) ), j0 = min( floor( py ), max( g.y.sub( 2 ), 0 ) );
	const tx = px.sub( i0 ), ty = py.sub( j0 );
	const i1 = min( i0.add( 1 ), g.x.sub( 1 ) ), j1 = min( j0.add( 1 ), g.y.sub( 1 ) );
	const L = ( i, j ) => textureLoad( n.velocity, ivec2( int( i ), int( j ) ) ).xy;
	const top = mix( L( i0, j0 ), L( i1, j0 ), tx ), bot = mix( L( i0, j1 ), L( i1, j1 ), tx );
	return n.ambient.add( mix( top, bot, ty ) );

}

/** 面片边软化：离四边 4% 以内 smoothstep 淡到 0（§8 第 1 条）。 */
export const edgeFade = ( uvNode = uv() ) => smoothstep( 0, 0.04, min( min( uvNode.x, float( 1 ).sub( uvNode.x ) ), min( uvNode.y, float( 1 ).sub( uvNode.y ) ) ) );

/** 地面软边：按世界高度在 groundY 之上 0.12 m 内淡入（§8 第 2 条）。 */
export const groundSoft = ( groundY ) => smoothstep( 0, 0.12, positionWorld.y.sub( groundY ) );

/** 障碍软边：显示再按 obstacle.R 淡 1 格（§8 第 3 条；贴边 1.5 格内标量已经是 0）。 */
export function obstacleFade( n, uvNode = uv() ) {

	return smoothstep( 1.5, 2.5, sampleStateAt( n.obstacle, n.gridSize, uvNode ).x );

}

/**
 * 假细节（§9.1）：两层值噪声 fbm 抖动取样 uv ≤ amp 格；噪声坐标按局部速度做两相位流图滚动（两份相位差半周期、交叉淡化，
 * 相位加噪声偏移防低速区周期跳动），不固定在面片坐标上。
 */
export function flowJitterUV( n, uvNode = uv(), amp = 0.6 ) {

	const vel = worldVelocity( n, uvNode ).sub( n.ambient ); // 扰动速度，m/s
	const size = n.size; // 米
	const cell = size.x.div( n.gridSize.x );
	const t = n.time.mul( 0.8 );
	const off = valueNoiseNode( uvNode.x.mul( 7 ), uvNode.y.mul( 7 ), int( 0 ), int( 17 ) );
	const ph0 = fract( t.add( off ) ), ph1 = fract( t.add( off ).add( 0.5 ) );
	const w = abs( ph0.mul( 2 ).sub( 1 ) );
	const fbm = ( p ) => valueNoiseNode( p.x, p.y, int( 0 ), int( 3 ) ).sub( 0.5 ).add( valueNoiseNode( p.x.mul( 2.03 ), p.y.mul( 2.03 ), int( 0 ), int( 5 ) ).sub( 0.5 ).mul( 0.5 ) );
	const meters = vec2( uvNode.x.mul( size.x ), uvNode.y.mul( size.y ) );
	const p0 = meters.sub( vel.mul( ph0 ).mul( 0.25 ) ).div( cell.mul( 3 ) ), p1 = meters.sub( vel.mul( ph1 ).mul( 0.25 ) ).div( cell.mul( 3 ) );
	const j = mix( vec2( fbm( p0 ), fbm( p0.add( 13.1 ) ) ), vec2( fbm( p1 ), fbm( p1.add( 13.1 ) ) ), w );
	return uvNode.add( j.mul( cell.mul( amp ) ).div( size ) );

}

/** 烟伪法线（面片内）：密度梯度取反（顶面朝外 = 密度向上减小 → 法线朝上），没有梯度时朝上。 */
export function smokeLitNormal( n, uvNode = uv(), ch = 2, withDepth = false ) {

	const e = vec2( float( 1.5 ).div( n.stateSize.x ), float( 1.5 ).div( n.stateSize.y ) );
	// low 的密度和受光共用显示时刻，否则 30 Hz 的梯度会提前一帧跳到下一条烟带。
	const gradient = ( tex ) => {

		const s = ( o ) => sampleStateAt( tex, n.stateSize, uvNode.add( o ) )[ 'xyzw'[ ch ] ];
		const gx = s( vec2( e.x.negate(), 0 ) ).sub( s( vec2( e.x, 0 ) ) );
		const gy = s( vec2( 0, e.y.negate() ) ).sub( s( vec2( 0, e.y ) ) );
		return vec2( gx, gy );

	};
	return Fn( () => {

		const xy = gradient( n.state ).toVar();
		// 差分是线性的，可先差分再插值。60 Hz 不多读一份状态。
		const interpolated = n.mixWeight.lessThan( 1 );
		If( interpolated, () => { xy.assign( mix( gradient( n.statePrev ), xy, n.mixWeight ) ); } );
		xy.y.addAssign( 0.02 );
		// 默认仍返回面片内 vec2。火烟材质使用三维法线，插值帧的深度分量
		// 让弱密度梯度朝向相机，避免按步分层的小起伏归一化后产生整幅明暗翻转。
		const g = withDepth ? vec3( xy, select( interpolated, 0.2, 0 ) ) : xy;
		return g.div( max( length( g ), 1e-5 ) );

	} )();

}

/**
 * 烟着色（smokeShadeCpu 的 TSL 版，常数全取 SMOKE_LOOK）：density ≥ 0、up（vec2）、fireLight 0–1、ambientColor（vec3 线性）、noon 0–1。返回 vec4(rgb, α)。
 */
export function smokeShade( { density, up, fireLight, ambientColor, noon } ) {

	const L = SMOKE_LOOK;
	const a = float( 1 ).sub( exp( max( density, 0 ).mul( - L.kappa ) ) );
	const nn = max( length( up ), 1e-9 );
	const top = clamp( up.y.div( nn ).mul( 0.5 ).add( 0.5 ), 0, 1 );
	const albedo = float( L.albedoDark ).add( float( L.albedoNoon - L.albedoDark ).mul( clamp( noon, 0, 1 ) ) );
	const sky = float( L.skyMin ).add( top.mul( L.skyGain ) );
	const fire = float( L.fireGain ).mul( clamp( fireLight, 0, 1 ) ).mul( float( 1 ).sub( top.mul( L.underFire ) ) );
	const rgb = ambientColor.mul( albedo ).mul( sky ).add( vec3( ...L.fireColor ).mul( fire ).mul( albedo ) );
	return vec4( rgb, a );

}

/** 色带 FIRE_RAMP_S4（线性）：u < 0.90 分段线性黑体，u ∈ [0.90, 1] smoothstep 混到奶白（与 fireRampCpu 同式）。 */
export function fireRamp( u ) {

	const s = FIRE_RAMP_S4.stops;
	const uu = clamp( u, 0, 1 );
	let body = vec3( ...s[ s.length - 1 ].slice( 1 ) );
	for ( let i = s.length - 2; i >= 0; i -- ) {

		const t = clamp( uu.sub( s[ i ][ 0 ] ).div( s[ i + 1 ][ 0 ] - s[ i ][ 0 ] ), 0, 1 );
		const seg = mix( vec3( ...s[ i ].slice( 1 ) ), vec3( ...s[ i + 1 ].slice( 1 ) ), t );
		body = select( uu.lessThanEqual( s[ i + 1 ][ 0 ] ), seg, body );

	}

	const w = smoothstep( FIRE_RAMP_S4.creamU, 1, uu );
	return mix( body, vec3( ...FIRE_RAMP_S4.cream ), w );

}

export const rampUNode = ( T ) => clamp( T.sub( FIRE_GLOW ).div( FIRE_TMAX - FIRE_GLOW ), 0, 1 );

/** 每档火锋宽（§6）。 */
const frontFor = ( tier ) => FLUID_TIERS[ tier ] ? FLUID_TIERS[ tier ].frontWidth : 0.1;

// ---------------------------------------------------------------------------
// 材质
// ---------------------------------------------------------------------------
function baseMat( blending ) {

	const m = new MeshBasicNodeMaterial();
	m.transparent = true;
	m.depthWrite = false;
	m.side = DoubleSide;
	m.blending = blending;
	m.toneMapped = true;
	m.fog = false;
	return m;

}

/**
 * 火（覆盖率混合）+ 烟（普通混合）两张（§9.1）。opts：{ ramp: 'fire-s4', hdrMax 3, gain 1, tier, smoke: 'ash', ambient: { color: Vector3 | [r,g,b], noon }, jitter, groundY, smokeHotMask（缺省 true，火锋内烟让位，显式 false 关闭） }。
 * 返回 { fire, smoke, uniforms }；uniforms.ambientColor / noon / hdrMax / gain 可在 update 里改（不换材质）。
 */
export function fluidFireMaterials( sim, opts = {} ) {

	const n = sim.displayNodes();
	const amb = opts.ambient || {};
	const ambC = amb.color && amb.color.isVector3 ? amb.color : new Vector3( ...( amb.color || [ 0.3, 0.32, 0.36 ] ) );
	const u = {
		ambientColor: uniform( ambC.clone() ), noon: uniform( amb.noon ?? 0 ), hdrMax: uniform( opts.hdrMax ?? 3 ), gain: uniform( opts.gain ?? 1 ),
		front: uniform( frontFor( opts.tier || sim.tier ) ), groundY: uniform( opts.groundY ?? - 1e6 ), jitter: uniform( opts.jitter === false ? 0 : 1 ),
		hotMask: uniform( opts.smokeHotMask === false ? 0 : 1 )
	};
	const fade = ( uvn ) => edgeFade( uvn ).mul( obstacleFade( n, uvn ) ).mul( groundSoft( u.groundY ) );
	const uvJ = () => select( u.jitter.greaterThan( 0.5 ), flowJitterUV( n ), uv() );
	// 火：emit = ramp(u) · T^1.5 · gain，HDR 上限 hdrMax（N6 常驻层 ≤ 3），火锋窄 smoothstep
	const fire = baseMat( NormalBlending );
	fire.name = 'fluid-fire';
	const fireRGBA = Fn( () => {

		const s = sampleState( n, uvJ() );
		const T = s.x;
		const front = smoothstep( FIRE_GLOW, float( FIRE_GLOW ).add( u.front ), T );
		const thermal = fireRamp( rampUNode( T ) ).mul( pow( max( T, 0 ), 1.5 ) );
		// 正午低温外锋也受天光照明。只补暗处的暖色散射，火锋覆盖率与 HDR 上限不变。
		const sky = u.ambientColor.mul( vec3( 0.24, 0.085, 0.026 ) ).mul( clamp( u.noon, 0, 1 ) );
		const ambientEdge = sky.mul( float( 1 ).sub( smoothstep( FIRE_GLOW, 1.2, T ) ) );
		const emit = thermal.add( ambientEdge ).mul( u.gain );
		const peak = max( max( emit.x, emit.y ), emit.z );
		const capped = emit.mul( min( float( 1 ), u.hdrMax.div( max( peak, 1e-6 ) ) ) );
		return vec4( capped, front.mul( fade( uv() ) ) );

	} )();
	// 覆盖率只乘一次，让热芯遮住亮天空，边缘仍能透出背景。
	fire.colorNode = vec4( fireRGBA.xyz, 1 );
	fire.opacityNode = fireRGBA.w;
	// 烟：α = 1 − exp(−κ·soot)，颜色 smokeShade（伪法线受天光、下方 2–3 格的温度当火光照底）
	const smoke = baseMat( NormalBlending );
	smoke.name = 'fluid-smoke';
	const smokeRGBA = Fn( () => {

		const uvn = uvJ();
		const s = sampleState( n, uvn );
		const below = sampleState( n, uvn.sub( vec2( 0, float( 2.5 ).div( n.stateSize.y ) ) ) ).x;
		const sh = smokeShade( { density: s.z, up: smokeLitNormal( n, uvn, 2, true ), fireLight: clamp( below.div( 1.2 ), 0, 1 ).mul( smoothstep( 0, FIRE_GLOW, s.x ) ), ambientColor: u.ambientColor, noon: u.noon } );
		// 火锋内烟让位（同 smokeAlphaCpu）：火锋半透明处避免灰烟稀释火色
		const hot = smoothstep( FIRE_GLOW, float( FIRE_GLOW ).add( u.front ), s.x );
		return vec4( sh.xyz, sh.w.mul( float( 1 ).sub( u.hotMask.mul( hot ) ) ).mul( fade( uv() ) ) );

	} );
	const sr = smokeRGBA();
	smoke.colorNode = vec4( sr.xyz, 1 );
	smoke.opacityNode = sr.w;
	return { fire, smoke, uniforms: u };

}

/** 只有烟（D12 电离烟转灰、K01 接力参照）。 */
export function fluidSmokeOnlyMaterial( sim, opts = {} ) {

	return fluidFireMaterials( sim, opts ).smoke;

}

/**
 * 赛璐璐尘（D13）：density = 状态 R（尘）；lowpass 先 3 × 3 低通再分档（§14.5）；bands 0 / 2 / 3；edge 'soft' / 'hard'；outline 外缘描暗边。
 */
export function fluidDustMaterial( sim, { bands = 3, edge = 'soft', outline = true, lowpass = true, color = [ 0.62, 0.52, 0.40 ], dark = [ 0.32, 0.26, 0.20 ], kappa = 2.0 } = {} ) {

	const n = sim.displayNodes();
	const m = baseMat( NormalBlending );
	m.name = 'fluid-dust';
	const rgba = Fn( () => {

		const uvn = uv();
		const d = float( 0 ).toVar();
		if ( lowpass ) {

			const e = vec2( float( 1 ).div( n.stateSize.x ), float( 1 ).div( n.stateSize.y ) );
			for ( let j = - 1; j <= 1; j ++ ) for ( let i = - 1; i <= 1; i ++ ) d.addAssign( sampleState( n, uvn.add( vec2( e.x.mul( i ), e.y.mul( j ) ) ) ).x );
			d.divAssign( 9 );

		} else d.assign( sampleState( n, uvn ).x );

		const a = float( 1 ).sub( exp( max( d, 0 ).mul( - kappa ) ) ).toVar();
		if ( bands > 0 ) {

			const q = floor( a.mul( bands ).add( 0.5 ) ).div( bands );
			a.assign( edge === 'hard' ? q : mix( a, q, 0.75 ) );

		}

		const col = vec3( ...color ).toVar();
		if ( outline ) col.assign( mix( vec3( ...dark ), col, smoothstep( 0.15, 0.32, a ) ) );
		return vec4( col, a.mul( edgeFade( uvn ) ) );

	} )();
	m.colorNode = vec4( rgba.xyz, 1 );
	m.opacityNode = rgba.w;
	return m;

}

/** 调试视图（?view=sim）：黑底，温度 紫 → 橙 → 白、烟灰、燃料青，障碍内画暗红；不透明（运行中切换只走 slab.swapMaterial）。 */
export function fluidDebugMaterial( sim ) {

	const n = sim.displayNodes();
	const m = new MeshBasicNodeMaterial();
	m.name = 'fluid-debug';
	m.side = DoubleSide;
	m.toneMapped = false;
	m.colorNode = Fn( () => {

		const s = sampleState( n, uv() );
		const t = clamp( s.x.div( 2.4 ), 0, 1 );
		const heat = mix( mix( vec3( 0.25, 0.0, 0.5 ), vec3( 1.0, 0.42, 0.05 ), smoothstep( 0, 0.5, t ) ), vec3( 1, 1, 0.88 ), smoothstep( 0.5, 1, t ) ).mul( smoothstep( 0, 0.05, t ) );
		const soot = vec3( clamp( s.z.mul( 0.5 ), 0, 0.6 ) );
		const fuel = vec3( 0, 0.4, 0.5 ).mul( clamp( s.y.mul( 0.3 ), 0, 1 ) );
		const solid = select( obstacleFade( n ).lessThan( 0.5 ), vec3( 0.25, 0.02, 0.02 ), vec3( 0 ) );
		return vec4( max( max( heat, soot ), fuel ).add( solid ), 1 );

	} )();
	return m;

}

/** 调试 / 对拍用：把显示 uv 处的 sampleState 原样画出（fluid_check 显示节点读回；不进场景）。 */
export function fluidStateReadMaterial( sim ) {

	const n = sim.displayNodes();
	const m = new MeshBasicNodeMaterial();
	m.name = 'fluid-state-read';
	m.toneMapped = false;
	m.colorNode = sampleState( n, uv() );
	return m;

}

void If; void abs; void sqrt;
