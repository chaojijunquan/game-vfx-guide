// F02-water-stream.js —— F02 流体水面配方（D10 溪流冲刷石块，FLUID-DESIGN v1.6 §14.2，ART-D10）。
//
// 封装：
//   - FluidSim（mode: 'ground', 8 × 3.2 m, channels: 'water', reaction: foamReaction, statics: [{ bake: staticSdf }], uploads: { velocity: true }）
//   - FluidSlab（mode: 'ground', anchor: 'center'）+ 水面显示材质（深度色、双相位流图法线、解析 Cauchy–Poisson 环波、Schlick 菲涅尔天光反射、克制太阳闪点、封顶 sRGB 190 泡沫、岸边/石边软边）
//   - 独立折射扰动网格（markDistortionMaterial + addDistortion，high / med 开、low 关）
//   - 贴合河床的加法焦散网格（high / med 开、low 关）
//   - K01 溅水珠爆发系统（40 / 24 / 12）
//   - N13 岸边湿痕贴花（普通混合、0 自发光、3–6 s 噪声侵蚀变干）
// 约束：
//   - setMaterials 在 addMesh 之前调；运行中换材质（?view=sim / V）只走 slab.swapMaterial(mesh, next)；
//   - onTier 只调 sim.setTier(tier) 并按返回值统一通过 _applyVisibility() 切换显示；
//   - ?layers= 与 ?d10=nowater 只改可见性，不改模拟、不改发射、不消耗实例随机流；
//   - 所有相对导入只上一级（../fluid/...），供 sync_examples.py 镜像自包含。
import {
	Mesh, PlaneGeometry, MeshBasicMaterial, MeshBasicNodeMaterial, NormalBlending, AdditiveBlending, FrontSide, DoubleSide,
	Vector2, Vector3, Vector4, Matrix4
} from 'three/webgpu';
import {
	Fn, attribute, float, int, vec2, vec3, vec4, uv, uniform,
	length, dot, normalize, reflect, abs, sin, cos, exp, pow, sqrt, min, max, clamp, mix, smoothstep, fract, select,
	positionWorld, cameraPosition
} from 'three/tsl';
import { VFXInstance } from '../director.js';
import { PRIORITY, ALL_TIERS } from '../director-core.js';
import { RENDER_ORDER } from '../shade-core.js';
import { markDistortionMaterial } from '../distortion.js';
import { markVfxMaterial, applyVfxMrt } from '../post.js';
import { fbm01 } from '../fx-nodes.js';
import { withNativeRandom } from '../rng.js';
import { burstSystem, gradient, curveKeys, HemisphereEmitter, RenderMode } from './K01-quarks.js';
import { createFluidSim } from '../fluid/fluid-sim.js';
import { FluidSlab } from '../fluid/fluid-billboard.js';
import { sampleState, worldVelocity, fluidDebugMaterial } from '../fluid/fluid-material.js';
import { valueNoiseNode } from '../fluid/fluid-passes.js';
import {
	D10_STREAM_SIZE, D10_STREAM_SPEED, D10_WATER_Y, D10_MAX_DEPTH, D10_WET_DRY_S,
	D10_TIERS, D10_ROCKS, D10_PEBBLE, D10_RING_PARAMS, D10_FOAM,
	channelCenterY, bankHalfWidth, staticSdf, bedHeight, potentialFlowVelocity, initialWaterState, foamReactionCpu,
	ringCenter, ringWave, wetMarkCurve, refractionAmp, layerVisible
} from './water-core.js';

const MAX_RINGS = 4;
const SUN_DIR = new Vector3( - 4, 9, 6 ).normalize();
const _MAT = new Matrix4();
const _POS = new Vector3();

function sstep( a, b, x ) {

	const t = Math.min( Math.max( ( x - a ) / ( b - a ), 0 ), 1 );
	return t * t * ( 3 - 2 * t );

}

/** Director.ambientLight(0.5) → 暗场 / 游戏场景 / 正午环境参数。 */
export function resolveWaterAmbient( amb ) {

	const lum = amb && Number.isFinite( amb.lum ) ? amb.lum : 0.13;
	const cool = amb && Number.isFinite( amb.cool ) ? amb.cool : 0.65;
	const noon = sstep( 0.24, 0.56, lum );
	const scene = sstep( 0.08, 0.24, lum ) * ( 1 - noon );
	return { lum, cool, noon, scene };

}

// ---------------------------------------------------------------------------
// 泡沫反应钩子 TSL 半边（与 water-core.js foamReactionCpu 逐运算同式；fluid_check.py --hook 对拍）
// ---------------------------------------------------------------------------
export function foamReactionTsl( ctx ) {

	const F = D10_FOAM;
	const s = ctx.state;
	const dt = ctx.dt;
	const gain = float( 0.5 ).add( clamp( ctx.params( 0 ), 0, 2 ).mul( 0.5 ) );
	const vx = ctx.velocity.x, vy = ctx.velocity.y;
	const ax = ctx.ambient.x, ay = ctx.ambient.y;
	const gx = ctx.sdfGrad.x, gy = ctx.sdfGrad.y;
	const sdf = ctx.sdf;
	const curl = ctx.curl;
	const px = ctx.pos.x, py = ctx.pos.y;
	const h0 = ctx.hash( 0 ), h1 = ctx.hash( 1 ), h2 = ctx.hash( 2 );

	// 排除两岸壁面剪切区（与 water-core.js foamReactionCpu 逐运算一致）
	const inChannel = float( 1 ).sub( smoothstep( F.bankYLo, F.bankYHi, abs( py ) ) );

	// 1) 迎流面泡沫：sdf ∈ (0, 2.75) 格且 velocity · sdfGrad < 0（背流面严格不注入）
	const gLen = sqrt( gx.mul( gx ).add( gy.mul( gy ) ).add( 1e-8 ) );
	const vDotN = vx.mul( gx ).add( vy.mul( gy ) ).div( gLen );
	const impHit = max( vDotN.negate().sub( F.impDotMin ), 0 );
	const nearObs = smoothstep( 0, F.sdfInner, sdf ).mul( float( 1 ).sub( smoothstep( F.sdfOuterLo, F.sdfOuterHi, sdf ) ) );
	const impFoam = impHit.mul( nearObs ).mul( inChannel ).mul( F.impRate ).mul( gain ).mul( dt ).mul( float( 0.75 ).add( h0.mul( 0.25 ) ) );

	// 2) 高 |curl| 涡街与 V 形尾流泡沫（避开左端海绵入口剪切区与两岸壁面剪切区）
	const openWater = smoothstep( 1.4, 2.0, sdf );
	const pastInlet = smoothstep( F.curlX0, F.curlX1, px );
	const absCurl = abs( curl );
	const curlExcess = max( absCurl.sub( F.curlThr ), 0 );
	const curlFoam = min( curlExcess.mul( F.curlRate ), F.curlMax ).mul( openWater ).mul( inChannel ).mul( pastInlet ).mul( gain ).mul( dt ).mul( float( 0.65 ).add( h1.mul( 0.35 ) ) );

	// 3) 上游来流稀疏白沫噪声
	const inUp = float( 1 ).sub( smoothstep( F.inflowX0, F.inflowX1, px ) ).mul( smoothstep( 2.4, 3.4, sdf ) ).mul( inChannel );
	const sparse = max( h2.sub( F.inflowHashThr ).div( 1 - F.inflowHashThr ), 0 );
	const inflowFoam = inUp.mul( sparse ).mul( F.inflowRate ).mul( gain ).mul( dt );

	const addFoam = impFoam.add( curlFoam ).add( inflowFoam );
	const newFoam = clamp( s.x.add( addFoam ), 0, F.foamMax );

	// 4) G 通道：局部扰动扬沙
	const dux = vx.sub( ax ), duy = vy.sub( ay );
	const du = sqrt( dux.mul( dux ).add( duy.mul( duy ) ) );
	const addSilt = max( du.sub( F.siltDuThr ), 0 ).mul( openWater ).mul( F.siltRate ).mul( gain ).mul( dt );
	const newSilt = clamp( s.y.add( addSilt ), 0, F.siltMax );

	// 5) B 通道：|u'| 与 |curl| 低通
	const targetB = clamp( du.mul( F.energyVelGain ).add( absCurl.mul( F.energyCurlGain ) ), 0, F.energyMax );
	const lp = clamp( dt.mul( F.energyLpRate ), 0, 1 );
	const newEnergy = clamp( s.z.add( targetB.sub( s.z ).mul( lp ) ), 0, F.energyMax );

	// 6) A 通道：年龄
	const fresh = clamp( addFoam.mul( 6.0 ), 0, 1 );
	const keep = float( 1 ).sub( fresh );
	const newAge = clamp( s.w.mul( keep ).add( dt.mul( keep ) ), 0, F.ageMax );

	return vec4( newFoam, newSilt, newEnergy, newAge );

}

export const foamReaction = Object.freeze( { tsl: foamReactionTsl, cpu: foamReactionCpu } );

// ---------------------------------------------------------------------------
// 公共 TSL 解析河道 SDF、深度、双相位流图法线与 Cauchy–Poisson 解析环波
// ---------------------------------------------------------------------------
function bankSdfNode( x, y ) {

	const yc = sin( x.mul( 0.52 ).add( 0.35 ) ).mul( 0.11 ).add( cos( x.mul( 1.08 ).sub( 0.25 ) ).mul( 0.05 ) );
	const hw = float( 1.08 ).add( sin( x.mul( 0.82 ).add( 0.85 ) ).mul( 0.12 ) ).add( cos( x.mul( 1.55 ).sub( 0.45 ) ).mul( 0.06 ) );
	const dy = y.sub( yc );
	const sgn = select( dy.greaterThanEqual( 0 ), float( 1 ), float( - 1 ) );
	const dc = cos( x.mul( 0.52 ).add( 0.35 ) ).mul( 0.11 * 0.52 ).sub( sin( x.mul( 1.08 ).sub( 0.25 ) ).mul( 0.05 * 1.08 ) );
	const dhw = cos( x.mul( 0.82 ).add( 0.85 ) ).mul( 0.12 * 0.82 ).sub( sin( x.mul( 1.55 ).sub( 0.45 ) ).mul( 0.06 * 1.55 ) );
	const slope = dc.add( sgn.mul( dhw ) );
	const invN = float( 1 ).div( sqrt( float( 1 ).add( slope.mul( slope ) ) ) );
	return hw.sub( abs( dy ) ).mul( invN );

}

function rockSdfNode( x, y ) {

	let d = float( 1e6 );
	for ( let i = 0; i < D10_ROCKS.length; i ++ ) {

		const rk = D10_ROCKS[ i ];
		const dx = x.sub( rk.x ), dy = y.sub( rk.y );
		d = min( d, sqrt( dx.mul( dx ).add( dy.mul( dy ) ).add( 1e-8 ) ).sub( rk.r ) );

	}

	return d;

}

function waterDepthNode( bs, rs ) {

	const bankProf = smoothstep( 0, 0.55, bs );
	const rockShelf = float( 0.45 ).add( smoothstep( - 0.04, 0.34, rs ).mul( 0.55 ) );
	return clamp( float( D10_MAX_DEPTH ).mul( float( 0.14 ).add( bankProf.mul( 0.86 ) ) ).mul( rockShelf ), 0, D10_MAX_DEPTH );

}

/** 双相位流图高度场（两相位差半周期交叉淡化 + 空间相位噪声偏移，防止低流速区周期跳动）。 */
function flowHeightSample( pos, vel, time ) {

	const phOff = valueNoiseNode( pos.x.mul( 1.1 ), pos.y.mul( 1.1 ), int( 0 ), int( 23 ) );
	const tFlow = time.mul( 0.72 );
	const ph0 = fract( tFlow.add( phOff ) );
	const ph1 = fract( tFlow.add( phOff ).add( 0.5 ) );
	const w = abs( ph0.mul( 2 ).sub( 1 ) );
	const p0 = pos.sub( vel.mul( ph0.mul( 0.44 ) ) );
	const p1 = pos.sub( vel.mul( ph1.mul( 0.44 ) ) );
	const wave = ( q ) => {

		const a = fbm01( vec3( q.x.mul( 2.9 ), q.y.mul( 4.1 ), float( 1.3 ) ), 2 );
		const b = fbm01( vec3( q.x.mul( 6.2 ).add( 7.4 ), q.y.mul( 8.0 ).sub( 3.1 ), float( 4.7 ) ), 2 );
		return a.mul( 0.68 ).add( b.mul( 0.32 ) );

	};
	return mix( wave( p0 ), wave( p1 ), w );

}

/** 解析环波贡献（最多 4 槽并发；静态障碍内 1 格内淡到 0）：返回 vec3(slopeX, slopeY, crestHighlight)。 */
function ringWaveContribution( pos, sSdf, u ) {

	const P = D10_RING_PARAMS;
	const mask = smoothstep( 0, max( u.dx, 1e-4 ), sSdf );
	let sx = float( 0 ), sy = float( 0 ), crest = float( 0 );
	for ( let i = 0; i < MAX_RINGS; i ++ ) {

		const rVec = u.rings[ i ]; // (cx, cy, dt, active)
		const dt = rVec.z;
		const on = rVec.w;
		const radius = float( P.r0 ).add( dt.mul( P.speed * P.peakFrac ) );
		const amp = float( P.amp0 ).mul( exp( dt.negate().div( P.tau ) ) )
			.mul( smoothstep( 0, 0.035, dt ) )
			.mul( float( 1 ).sub( smoothstep( P.maxAge - 0.35, P.maxAge, dt ) ) )
			.mul( on ).mul( mask );
		const dx = pos.x.sub( rVec.x ), dy = pos.y.sub( rVec.y );
		const r = sqrt( dx.mul( dx ).add( dy.mul( dy ) ).add( 1e-6 ) );
		const dr = radius.sub( r );
		const wLead = float( 0.080 ).add( dt.mul( 0.042 ) );
		const wTrail = float( 0.165 ).add( dt.mul( 0.210 ) );
		const ww = select( dr.greaterThanEqual( 0 ), wTrail, wLead );
		const cFade = smoothstep( 0.015, 0.10, r );
		const env = exp( dr.mul( dr ).negate().div( ww.mul( ww ) ) ).mul( cFade );
		const drPos = max( dr, 0 );
		const trailDamp = float( 1 ).div( float( 1 ).add( drPos.mul( 2.6 ) ) );
		const phi = dr.mul( P.k0 ).add( drPos.mul( drPos ).mul( P.chirp ) );
		const dPhiDr = float( P.k0 ).add( drPos.mul( 2 * P.chirp ) ).negate();
		const dEnvDr = env.mul( dr.mul( 2 ).div( ww.mul( ww ) ) );
		const c = cos( phi ), sn = sin( phi );
		const slope = amp.mul( dEnvDr.mul( c ).sub( env.mul( sn ).mul( dPhiDr ) ) ).mul( trailDamp );
		const invR = float( 1 ).div( max( r, 1e-3 ) );
		sx = sx.add( slope.mul( dx.mul( invR ) ) );
		sy = sy.add( slope.mul( dy.mul( invR ) ) );
		// 主峰前沿柔和反光高亮（前沿主峰最强、内侧密纹渐淡，中景与 lab_check 精确对准主峰半径）
		const hPos = max( amp.mul( env ).mul( c ).mul( trailDamp ), 0 );
		crest = crest.add( hPos );

	}

	return vec3( sx, sy, crest );

}

// ---------------------------------------------------------------------------
// 材质工厂：水面主材质、独立折射扰动材质、河床焦散材质、岸边湿痕材质、溅水珠材质
// ---------------------------------------------------------------------------
function waterSurfaceMaterial( sim, u ) {

	const n = sim.displayNodes();
	const m = new MeshBasicNodeMaterial();
	m.name = 'fluid-water-surface';
	m.transparent = true;
	m.depthWrite = false;
	m.side = DoubleSide;
	m.blending = NormalBlending;
	m.toneMapped = true;
	m.fog = false;

	const rgba = Fn( () => {

		const uvn = uv();
		const pos = vec2( uvn.x.sub( 0.5 ).mul( D10_STREAM_SIZE[ 0 ] ), uvn.y.sub( 0.5 ).mul( D10_STREAM_SIZE[ 1 ] ) );
		const bs = bankSdfNode( pos.x, pos.y );
		const rs = rockSdfNode( pos.x, pos.y );
		const sSdf = min( bs, rs );
		const depth = waterDepthNode( bs, rs );
		const depthT = clamp( depth.div( D10_MAX_DEPTH ), 0, 1 );

		const st = sampleState( n, uvn ); // R=foam, G=silt, B=energy, A=age
		const vel = worldVelocity( n, uvn );
		const energy = clamp( st.z, 0, 1.8 );

		// 1) 双相位流图法线 + 解析环波梯度
		const eps = 0.036;
		const hC = flowHeightSample( pos, vel, u.time );
		const hX = flowHeightSample( pos.add( vec2( eps, 0 ) ), vel, u.time );
		const hY = flowHeightSample( pos.add( vec2( 0, eps ) ), vel, u.time );
		const ripAmp = float( 0.14 ).add( energy.mul( 0.17 ) );
		const gxFlow = hX.sub( hC ).div( eps ).mul( ripAmp );
		const gyFlow = hY.sub( hC ).div( eps ).mul( ripAmp );

		const rw = ringWaveContribution( pos, sSdf, u ).mul( u.ringGain );
		const rwScale = float( 0.015 );
		const gx = gxFlow.add( rw.x.mul( rwScale ) );
		const gy = gyFlow.add( rw.y.mul( rwScale ) );
		// slab +y = 世界 -Z，因此世界法线 N = normalize(-gx, 1, +gy)
		const N = normalize( vec3( gx.negate(), float( 1.0 ), gy ) );
		const V = normalize( cameraPosition.sub( positionWorld ) );
		const ndotv = clamp( dot( N, V ), 0.0, 1.0 );

		// 2) 深度水色（浅岸透明翠青 → 河心深青蓝，含扰动扬沙暖调；low 档在水面主着色中补轻流纹与浅底微光以拉齐三档观感）
		const shDark = vec3( 0.15, 0.36, 0.33 ), dpDark = vec3( 0.024, 0.115, 0.175 );
		const shNoon = vec3( 0.055, 0.165, 0.200 ), dpNoon = vec3( 0.008, 0.048, 0.100 );
		const shCol = mix( shDark, shNoon, u.noon );
		const dpCol = mix( dpDark, dpNoon, u.noon );
		const baseWater = mix( shCol, dpCol, depthT );
		const siltCol = mix( vec3( 0.14, 0.12, 0.09 ), vec3( 0.22, 0.18, 0.14 ), u.noon );
		let waterBody = mix( baseWater, siltCol, clamp( st.y.mul( 0.26 ), 0, 0.32 ) );
		// low 档关闭独立焦散/折射网格时，复用已算流图高度 hC 补细腻水纹明暗（0 额外 pass、0 额外 overdraw），消除三档材质割裂
		const lowShimmer = float( 1 ).sub( u.glintOn ).mul( smoothstep( 0.38, 0.88, hC ) ).mul( float( 1 ).sub( depthT.mul( 0.45 ) ) );
		waterBody = waterBody.add( mix( vec3( 0.055, 0.14, 0.16 ), vec3( 0.10, 0.16, 0.13 ), u.noon ).mul( lowShimmer ) );

		// 3) Schlick 菲涅尔（F0 = 0.02）+ 程序化天光渐变反射
		const fresnel = float( 0.02 ).add( float( 0.98 ).mul( pow( float( 1 ).sub( ndotv ), 5.0 ) ) );
		const R = reflect( V.negate(), N );
		const skyT = clamp( R.y.mul( 1.4 ), 0, 1 );
		const skyHorizDark = mix( vec3( 0.11, 0.16, 0.25 ), vec3( 0.24, 0.30, 0.38 ), u.scene );
		const skyZenDark = mix( vec3( 0.04, 0.07, 0.14 ), vec3( 0.13, 0.18, 0.26 ), u.scene );
		const skyHorizNoon = vec3( 0.34, 0.46, 0.58 );
		const skyZenNoon = vec3( 0.12, 0.26, 0.44 );
		const skyCol = mix( mix( skyHorizDark, skyZenDark, skyT ), mix( skyHorizNoon, skyZenNoon, skyT ), u.noon );
		// 反射混合（压制正午发白，保留深水透明感与清晰天光倒影）
		const reflW = clamp( fresnel.mul( mix( float( 0.80 ), float( 0.36 ), u.noon ) ), 0, 0.64 );
		let col = mix( waterBody, skyCol, reflW );

		// 4) 环波波峰微高光与斜坡明暗（双频流图噪声强打散成自然水波斑驳亮线，low 档压柔杜绝几何声呐圈感）
		const lace = flowHeightSample( pos.mul( 2.35 ).add( vec2( 4.1, - 2.7 ) ), vel, u.time );
		const ringDapple = smoothstep( 0.28, 0.86, lace ).mul( 0.78 ).add( 0.14 ).mul( float( 0.65 ).add( hC.mul( 0.65 ) ) );
		const ringTierGain = mix( mix( float( 0.28 ), float( 0.50 ), u.glintOn ), mix( float( 0.32 ), float( 0.56 ), u.glintOn ), u.noon );
		const ringLight = clamp( rw.z, 0, 1.35 ).mul( ringDapple ).mul( ringTierGain );
		const ringShade = clamp( rw.x.mul( - 0.009 ).add( rw.y.mul( 0.009 ) ), - 0.09, 0.15 ).mul( ringDapple );
		col = col.add( mix( vec3( 0.58, 0.78, 0.88 ), vec3( 0.78, 0.89, 0.96 ), u.noon ).mul( ringLight.add( max( ringShade, 0 ) ) ) );

		// 5) 泡沫（聚焦迎流堆沫、贴石环沫、下游涡尾与木棍 V 尾流，保留 ≥ 75% 清澈水面露河床与焦散；反照率封顶 sRGB ≤ 190）
		const rawFoam = st.x;
		// 石头贴边自然泡沫环（只在水面贴石 0.008–0.105 m 外沿，破碎成蕾丝边）
		const collarBand = smoothstep( 0.008, 0.032, rs ).mul( float( 1 ).sub( smoothstep( 0.036, 0.105, rs ) ) );
		const collar = collarBand.mul( smoothstep( 0.22, 0.74, lace ) ).mul( 0.52 );
		const foamTotal = clamp( rawFoam.mul( 2.25 ).add( collar ), 0, 2.4 );
		// 抬高下限至 0.30 并用流图噪声啃蚀外缘（B-1）：清澈水面严格归 0，石头迎流堆沫/尾迹/V 臂核心扎实显白（正午 Weber ≥ 0.45）
		const laceErode = foamTotal.sub( float( 1 ).sub( lace ).mul( 0.20 ) );
		const foamMask = clamp( smoothstep( 0.30, 0.46, laceErode ), 0, 0.97 );
		// 严格封顶 sRGB 190（线性 ~0.50）：暗场冷乳白 (0.42, 0.46, 0.50)，正午明净溪沫 (0.505, 0.516, 0.520)
		const foamColDark = mix( vec3( 0.42, 0.46, 0.50 ), vec3( 0.47, 0.495, 0.51 ), u.scene );
		const foamColNoon = vec3( 0.505, 0.516, 0.520 );
		const foamCol = mix( foamColDark, foamColNoon, u.noon );
		col = mix( col, foamCol, foamMask );

		// 6) 太阳高光：high/med 克制小闪点（单点 ≤ 4 px、总面积 ≤ 0.5% 屏，受 requestFlash、reducedFlash 与 glintDisplay 控），low 柔和微光
		const sunDir = vec3( SUN_DIR.x, SUN_DIR.y, SUN_DIR.z );
		const H = normalize( sunDir.add( V ) );
		const ndoth = max( dot( N, H ), 0.0 );
		// 叠加细波扰动，确保只在最陡水波小棱面出现真实微闪点（不压成大片亮斑，也不被封顶吞成 0）
		const glintMask = float( 1 ).sub( foamMask.mul( 0.75 ) );
		const sharpSpec = pow( ndoth, 115.0 ).mul( 2.6 ).mul( u.glintGain ).mul( u.glintDisplay ).mul( glintMask );
		const softSpec = pow( ndoth, 34.0 ).mul( 0.08 ).mul( u.glintDisplay );
		const spec = select( u.glintOn.greaterThan( 0.5 ), sharpSpec.add( softSpec.mul( 0.45 ) ), softSpec );
		const sunCol = mix( vec3( 0.78, 0.88, 1.0 ), vec3( 1.0, 0.95, 0.86 ), u.noon );
		col = col.add( sunCol.mul( spec ) );

		// 总亮度封顶（水体与泡沫维持 0.74/0.82 严防大片泛白，仅对 pinpoint 太阳微闪点放行至 0.96 使真实小闪点可被检出且不破光敏红线）
		const peak = max( max( col.x, col.y ), col.z );
		const baseCap = mix( float( 0.74 ), float( 0.82 ), u.glintOn );
		const maxLum = mix( baseCap, float( 0.98 ), smoothstep( 0.08, 0.35, sharpSpec ) );
		col = col.mul( min( float( 1 ), maxLum.div( max( peak, 1e-5 ) ) ) );

		// 7) 软边与透明度：浅岸透明见卵石与焦散、深心润泽通透、石内严格 0、两端柔顺羽化（外 3% 归零）、掠射淡至 0.6
		const bankFade = smoothstep( 0.0, 0.18, bs );
		const rockCut = smoothstep( 0.0, 0.055, rs );
		const endFade = smoothstep( 0.032, 0.145, uvn.x ).mul( smoothstep( 0.032, 0.145, float( 1 ).sub( uvn.x ) ) );
		const grazing = mix( float( 0.6 ), float( 1.0 ), smoothstep( 0.0, 0.25, abs( V.y ) ) );
		const waterAlpha = mix( mix( float( 0.26 ), float( 0.58 ), depthT ), mix( float( 0.42 ), float( 0.76 ), depthT ), u.noon );
		const alpha = mix( waterAlpha, float( 0.94 ), foamMask ).mul( bankFade ).mul( rockCut ).mul( endFade ).mul( grazing );

		return vec4( col, alpha );

	} )();

	m.colorNode = vec4( rgba.xyz, 1 );
	m.opacityNode = rgba.w;
	return m;

}

/** 独立折射扰动网格材质（markDistortionMaterial：仅写 distortion MRT，颜色恒 0，high / med 开）。 */
function waterRefractionMaterial( sim, u ) {

	const n = sim.displayNodes();
	const offset = Fn( () => {

		const uvn = uv();
		const pos = vec2( uvn.x.sub( 0.5 ).mul( D10_STREAM_SIZE[ 0 ] ), uvn.y.sub( 0.5 ).mul( D10_STREAM_SIZE[ 1 ] ) );
		const bs = bankSdfNode( pos.x, pos.y );
		const rs = rockSdfNode( pos.x, pos.y );
		const sSdf = min( bs, rs );
		const st = sampleState( n, uvn );
		const vel = worldVelocity( n, uvn );
		const eps = 0.04;
		const hC = flowHeightSample( pos, vel, u.time );
		const hX = flowHeightSample( pos.add( vec2( eps, 0 ) ), vel, u.time );
		const hY = flowHeightSample( pos.add( vec2( 0, eps ) ), vel, u.time );
		const rip = float( 0.16 ).add( clamp( st.z, 0, 1.5 ).mul( 0.18 ) );
		const rw = ringWaveContribution( pos, sSdf, u ).mul( u.ringGain );
		const nx = hX.sub( hC ).div( eps ).mul( rip ).add( rw.x.mul( 0.032 ) );
		const ny = hY.sub( hC ).div( eps ).mul( rip ).add( rw.y.mul( 0.032 ) );
		const mask = smoothstep( 0.04, 0.20, bs ).mul( smoothstep( 0.03, 0.11, rs ) )
			.mul( smoothstep( 0.0, 0.06, uvn.x ) ).mul( smoothstep( 0.0, 0.06, float( 1 ).sub( uvn.x ) ) );
		const raw = vec2( nx, ny ).mul( u.refractAmp ).mul( mask );
		const len = length( raw );
		return raw.mul( min( float( 1 ), u.refractCap.div( max( len, 1e-6 ) ) ) );

	} )();
	const m = markDistortionMaterial( new MeshBasicNodeMaterial(), offset );
	m.name = 'fluid-water-refraction';
	m.side = FrontSide;
	return m;

}

/** 贴合水面河道范围的折射扰动几何（局部 XY 与 slab 同基，裁剪干岸区域避免与岸边湿痕叠层）。 */
function buildRefractionGeometry() {

	const W = D10_STREAM_SIZE[ 0 ], H = D10_STREAM_SIZE[ 1 ];
	const geo = new PlaneGeometry( 1, 1, 56, 16 );
	const pos = geo.attributes.position;
	const uvAttr = geo.attributes.uv;
	for ( let i = 0; i < pos.count; i ++ ) {

		const u = uvAttr.getX( i ), v = uvAttr.getY( i );
		const x = ( u - 0.5 ) * ( W - 0.16 );
		const yc = channelCenterY( x );
		const hw = Math.max( 0.2, bankHalfWidth( x ) - 0.04 );
		const y = yc + ( v * 2 - 1 ) * hw;
		pos.setXYZ( i, x, y, 0 );
		uvAttr.setXY( i, x / W + 0.5, y / H + 0.5 );

	}

	geo.computeVertexNormals();
	return geo;

}

/** 水下河道范围的程序化漂移焦散贴花网格（high / med 开、low 关；单面水平带避免低仰角自叠，着色端按视角深度视差贴合河床）。 */
function buildCausticsGeometry() {

	const W = D10_STREAM_SIZE[ 0 ], H = D10_STREAM_SIZE[ 1 ];
	const geo = new PlaneGeometry( 1, 1, 72, 20 );
	geo.rotateX( - Math.PI / 2 );
	const pos = geo.attributes.position;
	const uvAttr = geo.attributes.uv;
	for ( let i = 0; i < pos.count; i ++ ) {

		const u = uvAttr.getX( i ), v = uvAttr.getY( i );
		const x = ( u - 0.5 ) * ( W - 0.30 );
		const yc = channelCenterY( x );
		const hw = Math.max( 0.2, bankHalfWidth( x ) - 0.12 );
		const ySlab = yc + ( v * 2 - 1 ) * hw;
		const z = - ySlab;
		pos.setXYZ( i, x, D10_WATER_Y - 0.012, z );
		uvAttr.setXY( i, x / W + 0.5, ySlab / H + 0.5 );

	}

	geo.computeVertexNormals();
	return geo;

}

function waterCausticsMaterial( sim, u ) {

	const n = sim.displayNodes();
	const m = new MeshBasicNodeMaterial();
	m.name = 'fluid-water-caustics';
	m.transparent = true;
	m.depthWrite = false;
	m.blending = AdditiveBlending;
	m.side = FrontSide;
	m.toneMapped = true;
	m.fog = false;

	const colNode = Fn( () => {

		const uvn = uv();
		// PlaneGeometry rotateX(-PI/2) 后：u 沿 +X，v = 0 在 +Z（ySlab = -H/2），v = 1 在 -Z（ySlab = +H/2），与 slab uv 完全一致！
		const pos = vec2( uvn.x.sub( 0.5 ).mul( D10_STREAM_SIZE[ 0 ] ), uvn.y.sub( 0.5 ).mul( D10_STREAM_SIZE[ 1 ] ) );
		const bs = bankSdfNode( pos.x, pos.y );
		const rs = rockSdfNode( pos.x, pos.y );
		const depth = waterDepthNode( bs, rs );
		const vel = worldVelocity( n, uvn );
		const st = sampleState( n, uvn );

		// 按视角与水深做河床投影视差，使水平单层焦散贴花视觉贴合水下河床且任意俯仰角零自叠
		const Vc = normalize( cameraPosition.sub( positionWorld ) );
		const parShift = vec2( Vc.x, Vc.z.negate() ).div( max( Vc.y, float( 0.28 ) ) ).mul( depth.mul( 0.55 ) );
		const cPos = pos.sub( parShift );

		// 双相位流场漂移焦散干涉网（亮丝细腻，参考 tslfx_water_sheet.jpg 的清透网状焦散观感）
		const phOff = valueNoiseNode( cPos.x.mul( 0.9 ), cPos.y.mul( 0.9 ), int( 0 ), int( 41 ) );
		const tf = u.time.mul( 0.62 );
		const p0 = fract( tf.add( phOff ) ), p1 = fract( tf.add( phOff ).add( 0.5 ) );
		const bw = abs( p0.mul( 2 ).sub( 1 ) );
		const web = ( q ) => {

			const a = fbm01( vec3( q.x.mul( 3.8 ), q.y.mul( 4.4 ), float( 2.1 ) ), 2 );
			const b = fbm01( vec3( q.x.mul( 4.5 ).add( 6.7 ), q.y.mul( 3.9 ).sub( 4.2 ), float( 5.9 ) ), 2 );
			const r1 = float( 1 ).sub( abs( a.mul( 2 ).sub( 1 ) ) );
			const r2 = float( 1 ).sub( abs( b.mul( 2 ).sub( 1 ) ) );
			return pow( r1.mul( r2 ), 4.1 );

		};
		const c0 = web( cPos.sub( vel.mul( p0.mul( 0.45 ) ) ) );
		const c1 = web( cPos.sub( vel.mul( p1.mul( 0.45 ) ) ) );
		const caustic = mix( c0, c1, bw );

		const bankMask = smoothstep( 0.04, 0.22, bs );
		const rockMask = smoothstep( 0.04, 0.18, rs );
		const endMask = smoothstep( 0.03, 0.13, uvn.x ).mul( smoothstep( 0.03, 0.13, float( 1 ).sub( uvn.x ) ) );
		const depthMask = smoothstep( 0.015, 0.07, depth ).mul( float( 1 ).sub( smoothstep( 0.20, 0.28, depth ).mul( 0.30 ) ) );
		const foamAtten = float( 1 ).sub( clamp( st.x.mul( 0.85 ), 0, 0.85 ) );

		// 细腻水底亮丝网（高指数收细亮丝，保留深青清澈水体不泛白冰沙，与 low 档水体色调高度统一）
		const gain = mix( float( 0.44 ), float( 0.34 ), u.noon ).mul( float( 1 ).add( u.scene.mul( 0.22 ) ) );
		const tint = mix( vec3( 0.24, 0.72, 0.86 ), vec3( 0.62, 0.84, 0.72 ), u.noon );
		const intensity = caustic.mul( gain ).mul( bankMask ).mul( rockMask ).mul( endMask ).mul( depthMask ).mul( foamAtten );
		return vec4( tint.mul( intensity ), 1 );

	} )();

	m.colorNode = colNode;
	return m;

}

/** 贴合前景岸坡的 N13 岸边湿痕贴花（普通混合、0 自发光、3–6 s 从外缘噪声侵蚀变干）。 */
function buildWetMarkGeometry() {

	const r = D10_PEBBLE.wetRadius;
	const cx = D10_PEBBLE.wetCenter[ 0 ], cy = D10_PEBBLE.wetCenter[ 1 ];
	const geo = new PlaneGeometry( r * 2.1, r * 1.4, 20, 14 );
	geo.rotateX( - Math.PI / 2 );
	const pos = geo.attributes.position;
	const uvAttr = geo.attributes.uv;
	for ( let i = 0; i < pos.count; i ++ ) {

		const lx = pos.getX( i );
		const v = uvAttr.getY( i ); // 0 = 靠外干岸，1 = 靠水线内缘
		const wx = cx + lx;
		// 严守干岸前景坡，不侵入水下焦散与折射带（零叠层、无退化三角形）
		const maxBankY = channelCenterY( wx ) - bankHalfWidth( wx ) - 0.03;
		const minBankY = maxBankY - r * 1.35;
		const wySlab = minBankY + v * ( maxBankY - minBankY );
		pos.setZ( i, cy - wySlab );
		pos.setY( i, bedHeight( wx, wySlab ) + 0.007 );

	}

	geo.computeVertexNormals();
	return geo;

}

function wetMarkMaterial( u ) {

	const m = new MeshBasicNodeMaterial();
	m.name = 'fluid-water-wetmark';
	m.transparent = true;
	m.depthWrite = false;
	m.blending = NormalBlending;
	m.side = FrontSide;
	m.toneMapped = true;
	m.fog = false;

	const rgba = Fn( () => {

		const q = uv();
		const p = q.mul( 2 ).sub( 1 );
		const r = length( p );
		const n1 = fbm01( vec3( q.mul( 4.2 ), float( 3.7 ) ), 2 );
		const n2 = fbm01( vec3( q.mul( 8.5 ).add( 5.1 ), float( 7.3 ) ), 2 );
		const splatter = n1.mul( 0.65 ).add( n2.mul( 0.35 ) );
		// 随 u.wetLevel 变干，湿斑从不规则外缘向内收缩消退
		const edge = float( 0.25 ).add( u.wetLevel.mul( 0.72 ) );
		const mask = float( 1 ).sub( smoothstep( edge.mul( 0.42 ), edge, r.add( splatter.sub( 0.5 ).mul( 0.42 ) ) ) );
		const alpha = mask.mul( u.wetLevel ).mul( mix( float( 0.78 ), float( 0.88 ), u.noon ) );
		const col = mix( vec3( 0.015, 0.018, 0.022 ), vec3( 0.055, 0.050, 0.042 ), u.noon );
		return vec4( col, alpha );

	} )();

	m.colorNode = vec4( rgba.xyz, 1 );
	m.opacityNode = rgba.w;
	return m;

}

/** K01 溅水珠材质（普通混合软圆水珠，不溢出高亮、不进高 bloom）。 */
function splashDropletMaterial() {

	const m = new MeshBasicMaterial( { map: null, transparent: true, depthWrite: false, blending: NormalBlending } );
	m.userData.vfxEmissive = 0.08;
	return m;

}

function splashDropletNode( { age, uv: quv } ) {

	const raw = attribute( 'color', 'vec4' );
	const p = quv.mul( 2 ).sub( 1 );
	const r = length( p );
	const disc = float( 1 ).sub( smoothstep( 0.62, 0.99, r ) );
	const spec = float( 1 ).sub( smoothstep( 0.0, 0.50, length( p.sub( vec2( - 0.20, 0.24 ) ) ) ) ).mul( 0.48 );
	const fade = float( 1 ).sub( smoothstep( 0.72, 1.0, age ) );
	const rgb = raw.xyz.add( vec3( spec, spec, spec ) );
	return { rgb, a: disc.mul( raw.w ).mul( fade ) };

}

// ---------------------------------------------------------------------------
// VFXInstance 子类：WaterStreamInstance
// ---------------------------------------------------------------------------
class WaterStreamInstance extends VFXInstance {

	constructor( director, def, cfg ) {

		super( director, def );
		this.cfg = cfg;
		this.backend = cfg.backend || 'auto';
		this.residualProbe = !! cfg.residualProbe;
		this.debugView = false;
		this.layerMask = null;
		this.lastFlashGrant = 1;
		this.rings = [];
		this.wetAge = - 1;
		this.simTime = 0;
		this._simAllowed = true;
		this.centerPos = new Vector3();
		this._colliders = [];

		// 1) FluidSim（mode: 'ground'，anchor: [0.5, 0.5] 在 _bake 前即生效，静态岸线 + 3 石烘焙，uploads.velocity 开启势流上传）
		this.sim = createFluidSim( director.renderer, {
			size: [ ...D10_STREAM_SIZE ],
			tier: director.tier,
			backend: this.backend,
			mode: 'ground',
			anchor: [ 0.5, 0.5 ],
			channels: 'water',
			reaction: foamReaction,
			director,
			priority: 1,
			regrant: 'restart',
			boundary: { left: 'open', right: 'open', top: 'wall', bottom: 'wall' },
			sponge: 0.04,
			exit: { band: 0.08, rate: 'auto', noise: 0.35 },
			decay: { cool: 0.64, radiate: 0, soot: 0.45, fuel: 0.35, velocity: 0.05 },
			forces: { buoyancy: 0, sootWeight: 0, vorticity: D10_TIERS[ director.tier ].vorticity },
			high: { cellsPerM: D10_TIERS.high.cellsPerM, k: D10_TIERS.high.k, vorticity: D10_TIERS.high.vorticity },
			med: { cellsPerM: D10_TIERS.med.cellsPerM, k: D10_TIERS.med.k, vorticity: D10_TIERS.med.vorticity },
			low: { cellsPerM: D10_TIERS.low.cellsPerM, k: D10_TIERS.low.k, vorticity: D10_TIERS.low.vorticity },
			statics: [ { bake: staticSdf } ],
			uploads: { velocity: true, state: true },
			residualProbe: this.residualProbe
		} );

		// 2) FluidSlab（水平面片，用 fireMesh 当水面显示网格，保证 swapMaterial 无缝切换调试视图）
		this.slab = new FluidSlab( this.sim, { mode: 'ground', anchor: 'center', cap: false, renderer: director.renderer, director } );
		this.waterMesh = this.slab.fireMesh;
		this.waterMesh.name = 'fluid-water';

		// 每实例独立 uniform（绝无模块级共享 uniform）
		const ringUniforms = [];
		for ( let i = 0; i < MAX_RINGS; i ++ ) ringUniforms.push( uniform( new Vector4( 0, 0, - 1, 0 ) ) );
		this.waterUniforms = {
			time: uniform( 0 ),
			noon: uniform( 0 ),
			scene: uniform( 0 ),
			dx: uniform( this.sim.gridFor().dx ),
			glintOn: uniform( D10_TIERS[ director.tier ].glint ? 1 : 0 ),
			glintGain: uniform( 1 ),
			glintDisplay: uniform( 1 ),
			refractAmp: uniform( refractionAmp( 0.012, 1 ) ),
			refractCap: uniform( refractionAmp( 0.041, 1 ) ),
			wetLevel: uniform( 0 ),
			ringGain: uniform( 1 ),
			rings: ringUniforms
		};

		// 3) 先设材质再 addMesh（§3 硬契约）
		this.waterMat = waterSurfaceMaterial( this.sim, this.waterUniforms );
		this.slab.setMaterials( { fire: this.waterMat } );
		this.waterMesh.renderOrder = RENDER_ORDER.body;
		this.addMesh( this.waterMesh, 0 );

		// 调试视图材质（?view=sim / V），构造时 markVfxMaterial，切换只走 slab.swapMaterial
		this.debugMat = fluidDebugMaterial( this.sim );
		markVfxMaterial( this.debugMat, 0 );
		applyVfxMrt( this.debugMat, !! director._mrt, director.renderer );

		// 4) 独立折射扰动网格（high / med 开，low 由 Director 与 _applyVisibility 共同关掉）
		this.refractGeo = buildRefractionGeometry();
		this.refractMat = waterRefractionMaterial( this.sim, this.waterUniforms );
		this.refractMesh = new Mesh( this.refractGeo, this.refractMat );
		this.refractMesh.name = 'fluid-water-refraction';
		this.refractMesh.matrixAutoUpdate = false;
		this.addDistortion( this.refractMesh );

		// 5) 河床加法焦散网格（high / med 开，low 关）
		this.causticsGeo = buildCausticsGeometry();
		this.causticsMat = waterCausticsMaterial( this.sim, this.waterUniforms );
		this.causticsMesh = new Mesh( this.causticsGeo, this.causticsMat );
		this.causticsMesh.name = 'fluid-water-caustics';
		this.causticsMesh.renderOrder = RENDER_ORDER.ground + 1;
		this.addMesh( this.causticsMesh, 0.16 );

		// 6) N13 岸边湿痕贴花（普通混合、0 自发光）
		this.wetGeo = buildWetMarkGeometry();
		this.wetMat = wetMarkMaterial( this.waterUniforms );
		this.wetMesh = new Mesh( this.wetGeo, this.wetMat );
		this.wetMesh.name = 'fluid-water-wetmark';
		this.wetMesh.renderOrder = RENDER_ORDER.ground;
		this.wetMesh.position.set( D10_PEBBLE.wetCenter[ 0 ], 0, - D10_PEBBLE.wetCenter[ 1 ] );
		this.addMesh( this.wetMesh, 0 );

		// 7) K01 落石溅水珠爆发系统（40 / 24 / 12，TIER_MULT 1 / 0.6 / 0.3 精确对齐；高抛喷溅避免在近景水面上过度叠层）
		const dropShape = new HemisphereEmitter( { radius: 0.13, thickness: 0.65 } );
		this.splashSys = burstSystem( {
			duration: 2.0,
			life: [ 0.42, 0.78 ],
			speed: [ 3.2, 4.9 ],
			startSize: [ 0.013, 0.022 ],
			shape: dropShape,
			material: splashDropletMaterial(),
			renderMode: RenderMode.BillBoard,
			renderOrder: RENDER_ORDER.sparks,
			worldSpace: true,
			force: [ 0.55, - 11.8, - 0.35, 1 ],
			damp: 0.55,
			size: curveKeys( [ [ 0, 0.82 ], [ 0.26, 1.08 ], [ 1, 0.36 ] ] ),
			color: gradient( [
				[ 0, 0.96, 0.99, 1.0, 0.98 ],
				[ 0.5, 0.85, 0.92, 0.97, 0.88 ],
				[ 1, 0.72, 0.80, 0.88, 0.0 ]
			] ),
			shade: { node: splashDropletNode }
		} );
		// HemisphereEmitter 默认朝局部 +Z，转到局部 +Y 向上喷溅
		this.splashSys.emitter.rotation.x = - Math.PI / 2;
		this.splashEntry = this.addSystem( this.splashSys, { baseBurst: D10_TIERS.high.droplets } );

	}

	_warmShow() {

		this.sim.warm();

	}

	start( params ) {

		this.simTime = 0;
		this.rings = [];
		this.wetAge = - 1;
		this.lastFlashGrant = 1;
		this._colliders = [];
		this.centerPos.copy( params.at || params.position || new Vector3( 0, 0, 0 ) );
		// FluidSlab 输出世界坐标矩阵，group 固定在原点防止双重平移
		this.group.position.set( 0, 0, 0 );
		this.group.updateMatrixWorld( true );
		const acq = this.sim.acquire();
		this._simAllowed = acq === undefined ? true : !! ( acq && acq.ok );
		this.sim.reset( this.rng.int() );
		this.sim.setAmbient( [ D10_STREAM_SPEED, 0, 0 ] );
		const initTc = D10_TIERS[ this.sim.tier ] || D10_TIERS.high;
		this.sim.setReactionParams( [ initTc.foamGain, 0, 0, 0, 0, 0, 0, 0 ] );

		// 水平面片摆在中心河床水位 y = centerPos.y + D10_WATER_Y
		_POS.set( this.centerPos.x, this.centerPos.y + D10_WATER_Y, this.centerPos.z );
		this.slab.place( _POS, this.director.camera );
		this._syncMatrices();

		// 解析势流初值 + 稀疏稳态初始泡沫（start 里不跑预热步，同时消除 frame 0 → 60 白沫骤变，§14.2）
		this.sim.init( { velocity: potentialFlowVelocity, state: initialWaterState } );

		this.waterUniforms.refractAmp.value = refractionAmp( 0.012, this.scale );
		this.waterUniforms.refractCap.value = refractionAmp( 0.041, this.scale );
		this.waterUniforms.dx.value = this.sim.gridFor().dx;
		this._syncRingUniforms();
		this._applyVisibility();
		return true;

	}

	_syncMatrices() {

		// FluidSlab 已将 waterMesh.matrix 设为世界坐标，折射网格复用同基并抬高 2 mm，焦散与湿痕按中心偏移摆世界位
		_MAT.copy( this.waterMesh.matrix );
		_MAT.elements[ 13 ] += 0.002;
		this.refractMesh.matrix.copy( _MAT );
		this.refractMesh.matrixWorldNeedsUpdate = true;

		this.causticsMesh.position.set( this.centerPos.x, this.centerPos.y, this.centerPos.z );
		this.wetMesh.position.set(
			this.centerPos.x + D10_PEBBLE.wetCenter[ 0 ],
			this.centerPos.y,
			this.centerPos.z - D10_PEBBLE.wetCenter[ 1 ]
		);

	}

	setColliders( list ) {

		this._colliders = list || [];

	}

	setDebugView( on ) {

		const next = !! on;
		if ( next === this.debugView ) return;
		this.debugView = next;
		this.slab.swapMaterial( this.waterMesh, next ? this.debugMat : this.waterMat );

	}

	setLayerMask( mask ) {

		this.layerMask = mask;
		this._applyVisibility();

	}

	setRingDisplay( on ) {

		this.waterUniforms.ringGain.value = on ? 1 : 0;

	}

	setGlintDisplay( on ) {

		this.waterUniforms.glintDisplay.value = on ? 1 : 0;

	}

	/** 触发一次落石溅水（环波 + 流体冲量 + K01 水珠 + N13 岸边湿痕 + requestFlash 校验）。 */
	triggerSplash( x = D10_PEBBLE.drop[ 0 ], y = D10_PEBBLE.drop[ 1 ], tNow = this.simTime ) {

		const grant = typeof this.director.requestFlash === 'function'
			? this.director.requestFlash( 0.45 )
			: 1;
		this.lastFlashGrant = typeof grant === 'number' && Number.isFinite( grant ) ? grant : ( grant ? 1 : 0 );

		// 流体冲量：落点紧凑局部扰流与微白沫（不遮挡外扩解析环波主峰）
		this.sim.impulse( {
			at: [ x, y ],
			radius: 0.11,
			velocity: [ 0.10, 0 ],
			expand: 1.3,
			heat: 0.15,
			fuel: 0.14,
			soot: 0.45
		} );

		// 解析环波入队（最多 MAX_RINGS 槽，超额顶掉最旧的）
		this.rings.push( { p0: [ x, y ], t0: tNow } );
		if ( this.rings.length > MAX_RINGS ) this.rings.shift();

		// 岸边湿痕复位到 0 时刻（溅湿后 3–6 s 慢慢变干）
		this.wetAge = 0;

		// K01 溅水珠在落石世界水面位置爆发（发射照常，?layers= 只控 emitter 显示不改随机流）
		this.splashSys.emitter.position.set(
			this.centerPos.x + x,
			this.centerPos.y + D10_WATER_Y + 0.02,
			this.centerPos.z - y
		);
		this.fire( this.splashEntry );

	}

	_applyVisibility() {

		const t = this.sim.tier;
		const tc = D10_TIERS[ t ] || D10_TIERS.high;
		const granted = this._simAllowed && this.sim.granted;
		const showWater = granted && layerVisible( this.layerMask, 'water' );
		const showRefract = granted && tc.refraction && layerVisible( this.layerMask, 'refraction' );
		const showCaustics = granted && tc.caustics && layerVisible( this.layerMask, 'caustics' );
		const showSplash = layerVisible( this.layerMask, 'splash' );
		const showWet = layerVisible( this.layerMask, 'wetMark' ) && this.wetAge >= 0 && this.wetAge < D10_WET_DRY_S;

		this.waterMesh.visible = showWater;
		this.showDistortion( this.refractMesh, showRefract );
		this.causticsMesh.visible = showCaustics;
		this.wetMesh.visible = showWet;
		if ( this.splashSys && this.splashSys.emitter ) this.splashSys.emitter.visible = showSplash;
		this.waterUniforms.glintOn.value = tc.glint ? 1 : 0;

	}

	_syncRingUniforms() {

		const A = [ D10_STREAM_SPEED, 0 ];
		for ( let i = 0; i < MAX_RINGS; i ++ ) {

			const slot = this.rings[ i ];
			const u = this.waterUniforms.rings[ i ].value;
			if ( ! slot ) {

				u.set( 0, 0, - 1, 0 );
				continue;

			}

			const dt = this.simTime - slot.t0;
			if ( dt > 0 && dt < D10_RING_PARAMS.maxAge ) {

				const c = ringCenter( slot.p0, A, dt );
				u.set( c[ 0 ], c[ 1 ], dt, 1 );

			} else {

				u.set( 0, 0, - 1, 0 );

			}

		}

	}

	onTier( tier ) {

		const res = this.sim.setTier( tier );
		this._simAllowed = !! ( res && res.ok );
		this.waterUniforms.dx.value = this.sim.gridFor().dx;
		this._applyVisibility();

	}

	update( ldt ) {

		const h = typeof ldt === 'number' ? ldt : ( ldt && ( ldt.h ?? ldt.core ) ) || ( 1 / 60 );
		this.simTime += h;
		if ( this.wetAge >= 0 ) this.wetAge += h;

		// 清理过寿命的环波
		if ( this.rings.length ) {

			this.rings = this.rings.filter( ( r ) => ( this.simTime - r.t0 ) < D10_RING_PARAMS.maxAge );

		}

		// 环境光联动（暗场 / 游戏场景 / 正午）
		const amb = resolveWaterAmbient( this.director.ambientLight ? this.director.ambientLight( 0.5 ) : null );
		this.waterUniforms.noon.value = amb.noon;
		this.waterUniforms.scene.value = amb.scene;
		this.waterUniforms.time.value = this.simTime;
		this.waterUniforms.wetLevel.value = this.wetAge >= 0 ? wetMarkCurve( this.wetAge ) : 0;
		const reduced = this.director.reducedFlash ? 0.4 : 1.0;
		const flashMod = this.lastFlashGrant <= 0 ? 0.0 : Math.min( this.lastFlashGrant, 1.0 );
		this.waterUniforms.glintGain.value = ( 0.45 + 0.55 * flashMod ) * reduced;

		// 更新面片坐标系与流体步进
		_POS.set( this.centerPos.x, this.centerPos.y + D10_WATER_Y, this.centerPos.z );
		this.slab.setPosition( _POS );
		this.slab.orient( this.director.camera, h );
		this._syncMatrices();

		const tc = D10_TIERS[ this.sim.tier ] || D10_TIERS.high;
		this.sim.setAmbient( [ D10_STREAM_SPEED, 0, 0 ] );
		this.sim.setColliders( this._colliders );
		this.sim.setReactionParams( [ tc.foamGain, 0, 0, 0, 0, 0, 0, 0 ] );
		this.sim.step( h );

		this._syncRingUniforms();
		this._applyVisibility();
		return true;

	}

	/** 最新活跃环波快照（供 d10.js inspect().ring 报告，与 lab_check 核对环心平移与半径 ±2 格）。 */
	ringSnapshot() {

		const A = [ D10_STREAM_SPEED, 0 ];
		const list = [];
		for ( const r of this.rings ) {

			const dt = this.simTime - r.t0;
			if ( dt > 0 && dt < D10_RING_PARAMS.maxAge ) {

				const c = ringCenter( r.p0, A, dt );
				const w = ringWave( 0, dt );
				list.push( {
					t0: r.t0,
					age: dt,
					p0: [ r.p0[ 0 ], r.p0[ 1 ] ],
					center: [ c[ 0 ], c[ 1 ] ],
					worldCenter: [ this.centerPos.x + c[ 0 ], this.centerPos.y + D10_WATER_Y, this.centerPos.z - c[ 1 ] ],
					radius: w.radius,
					amp: w.amp
				} );

			}

		}

		const latest = list.length ? list[ list.length - 1 ] : null;
		return {
			active: !! latest,
			t0: latest ? latest.t0 : null,
			age: latest ? latest.age : 0,
			center: latest ? latest.center : null,
			worldCenter: latest ? latest.worldCenter : null,
			radius: latest ? latest.radius : 0,
			rings: list
		};

	}

	release() {

		this.sim.release();
		super.release();

	}

	dispose() {

		withNativeRandom( () => {

			this.sim.dispose();
			this.slab.dispose();
			this.waterMat.dispose();
			this.debugMat.dispose();
			this.refractGeo.dispose();
			this.refractMat.dispose();
			this.causticsGeo.dispose();
			this.causticsMat.dispose();
			this.wetGeo.dispose();
			this.wetMat.dispose();

		} );
		super.dispose();

	}

}

/** 注册给 VFXDirector 的 F02 溪流配方定义（显式 maxPool: 1，不浪费显存）。 */
export function waterStreamDef( { id = 'stream', backend = 'auto', residualProbe = false } = {} ) {

	const layerList = [
		{ id: 'waterSurface', role: 'body', start: 0, life: 8, blend: 'normal', hdr: 0.78, parts: 'waterMesh' },
		{ id: 'waterRefraction', role: 'distortion', start: 0, life: 8, blend: 'none', hdr: 0, parts: 'refractMesh' },
		{ id: 'bedCaustics', role: 'ground', start: 0.05, life: 8, blend: 'additive', hdr: 0.56, parts: 'causticsMesh' },
		{ id: 'splashDroplets', role: 'sparks', start: 5.2, life: 0.75, blend: 'normal', hdr: 0.85, parts: 'splashSys' },
		{ id: 'bankWetMark', role: 'ground', start: 5.25, life: D10_WET_DRY_S, blend: 'normal', hdr: 0, parts: 'wetMesh' }
	];
	return {
		id,
		priority: PRIORITY.ambient,
		maxPool: 1,
		preload: 1,
		tierMask: ALL_TIERS,
		flashes: [],
		layerList,
		factory: ( director, def ) => new WaterStreamInstance( director, def, { backend, residualProbe } )
	};

}
