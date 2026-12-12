// M13 —— 落地冲击波（N3 N13 N1 · S2 卡通 · earth）：贴地冲击环 + 地裂 + 凹坑 + 竖直尘冠 + 卡通扬尘 + 碎石 + 砂砾，P04 屏幕冲击波另在输出 shader 里
//
// 配方：M13 地面冲击环（tslfx shape / impact 的思路：半径 t^0.5、粗细 1 → 0 easeOutCubic，G4 R9a）· C09 地裂（Lightning-VFX 递归分叉，G2 §1.8）·
//       M15 地面反应场（凹坑、落尘、地裂淡出 = N13）· P04 屏幕冲击波（P04-screen-wave.js 登记波源，post.js screenWave 着色）· K01 扬尘 / 砂砾。
// 画法（ART-D5）：
//   地面一张面片（一层、一次绘制）：落地前的阴影收拢 → 落地后凹坑 + 地裂（本实例自己的数据贴图，出场时 CPU 光栅化成「到裂纹中线的距离 ÷ 半宽」
//     + 到达路程 + 半宽 + 编号，着色器按它画：裂缝里最深处近黑、朝光的那面壁是亮的土色、背光一侧的缝沿一道暗边、朝光一侧的缝沿一道亮边，
//     刚裂开的地方里面带一点余热）+ 冲击环（贴地画，前沿一道近白的亮边、往后是土黄 → 褐、尾边按噪声撕开，外侧一圈细暗边，亮场里靠它读出）+ 落尘斑。
//     贴着地面画（离地 1.2 cm、不写深度），不会被地面深度切出直边；面片四周都是透明的。
//   竖直尘冠：一圈开口的圆筒跟着环前沿，顶边是不规则的尖（卡通土浪），外面受光、里面背光（两种颜色），0.07 s 冲到顶、0.55 s 内塌下去、被噪声咬碎。
//   扬尘（K01，toon_dust 图集，预乘）：环前沿外推的一圈尘团（快出急停，停下后浮力托着往上翻）+ 落点往上翻滚的几团（快慢不一、减速后翻卷）；
//     四档明暗、噪声侵蚀把团子边缘切出缝、越往后咬得越深（ART-D5-FIX）。竖直尘冠按视角衰减（两侧不留竖直硬边）。
//   碎石：一次绘制的实例化网格（每块是自己抖过顶点的二十面体，三档色阶受光），抛物线、落地弹一下、缩没；大块慢、小块快。砂砾（K01）最快、最细。
//   亮场景（正午）：按 Director.ambientLight 的亮度（sceneLit）调整 —— 环外侧暗边、缝沿暗边、凹坑都靠明暗结构读出，不整体加亮。
// 时钟（顿帧分层）：环、地裂、尘冠、冲击波走 core（顿帧期间照走）；碎石、砂砾、环外推的扬尘走 sparks（顿帧结束一起飞出）；往上翻的尘团走 ambient。
// GPU 资源：每个实例自己的几何、材质、地裂数据贴图（dispose 时一起释放），不释放共享资源（atlas 贴图）；场景受光写进自己发射器的起始颜色。
import {
	Mesh, PlaneGeometry, CylinderGeometry, IcosahedronGeometry, MeshBasicNodeMaterial, DataTexture, RGBAFormat, UnsignedByteType, LinearFilter,
	ClampToEdgeWrapping, DoubleSide, FrontSide, BackSide, Vector3, Matrix4, Quaternion, Euler, CustomBlending, AddEquation, OneFactor, OneMinusSrcAlphaFactor,
	LinearSRGBColorSpace
} from 'three/webgpu';
import { uniform, uv, vec2, vec3, vec4, float, texture, smoothstep, mix, max, min, abs, exp, atan, sin, step, color, dot, normalWorld, normalView, positionViewDirection } from 'three/tsl';
import { VFXInstance, PRIORITY } from '../director.js';
import { RENDER_ORDER } from '../shade-core.js';
import { atlasTexture } from '../atlas.js';
import { radialTexture } from '../textures.js';
import { PALETTE } from '../palette.js';
import { withNativeRandom } from '../rng.js';
import { EmitterMode } from 'three.quarks/webgpu';
import { burstSystem, premultMaterial, gradient, curveKeys, RenderMode, ConeEmitter } from './K01-quarks.js';
import { sceneLit, encodeInkLight, INK_LIGHT_RANGE } from './shield-core.js';
import { screenWaveBus } from './P04-screen-wave.js';
import {
	SLAM, SLAM_TIERS, slamTier, ringRadius, ringWidth, ringFade, crownShape, waveState, wavePeakOffset, waveMaxOffset, shadowAt, crackClock,
	crackLayout, rasterizeCracks, rockSeed, rockPose, landingOffset, easeOutCubic
} from './slam-core.js';

export {
	SLAM, SLAM_TIERS, slamTier, ringRadius, ringWidth, ringFade, crownShape, waveState, wavePeakOffset, waveMaxOffset, shadowAt, crackClock,
	crackLayout, rasterizeCracks, rockSeed, rockPose, landingOffset
};

const EARTH = PALETTE.earth;
const ZERO_DT = Object.freeze( { h: 0, core: 0, sparks: 0, ambient: 0 } );
const AXIS_Z = new Vector3( 0, 0, 1 ), AXIS_Y = new Vector3( 0, 1, 0 );
/** 地面面片的半边长（米）：比环的最大半径多一圈噪声起伏的余量。 */
const GROUND_HALF = 3.0;
/** 尘冠筒的几何高度（单位高的几分之几）：顶边土浪最高 0.77，筒做到 0.8 就够。 */
const CROWN_TOP = 0.8;
/** 场景光向（实验室舞台的太阳 (−4, 9, 6)）在地面上的投影方向；缝壁、凹坑壁、碎石的受光都按它（自定：没有读场景灯的方向）。 */
const SUN = new Vector3( - 4, 9, 6 ).normalize();
const SUN_XZ = [ - 4 / Math.hypot( 4, 6 ), 6 / Math.hypot( 4, 6 ) ];

/** 外观参数（ART-D5 看图定的值）。颜色是 earth 调色板的四槽加两档派生色。 */
export const SLAM_LOOK = Object.freeze( {
	crackDark: 0x1a0d05, // 缝底
	wall: 0xa8743f, // 朝光的缝壁 / 凹坑壁
	lipLight: 0xf3dcae, // 朝光一侧的缝沿
	lipDark: 0x2c1a0c, // 背光一侧的缝沿、环外侧暗边
	sand: EARTH.main, sandHi: EARTH.core, sandLo: EARTH.accent,
	dustHi: 0xe4d2b0, dustMid: 0xb7977a, dustLo: 0x7d6650, // 尘土三档（earth 的 main / accent 往灰里拉：扬尘、环身、尘冠）
	dustDeep: 0x45352a, // 尘团背光的深暗部（ART-D5-FIX：明暗分四档）
	rock: Object.freeze( [ 0x4a3020, 0x8f6a45, 0xcaa47a ] ), // 碎石暗 / 中 / 亮
	ringGain: 1.25, // 环前沿近白的亮度（暗场；正午乘 0.8）
	heat: 1.1, // 刚裂开的缝里的余热亮度
	dust: Object.freeze( { ring: 7, plume: 5, grit: 30 } ) // 外推仍 7 团（ART-D5-FIX2 试过 8–11 团：med 近景 overdraw 顶到 4，超出留余量的上限 3；只把团放大 0.5–0.8 → 0.62–0.92 m）
} );

/** 层清单（落地帧 = 0；阴影从 −lead 起）。hdr 是按材质系数估的值。 */
export const SLAM_LAYER_LIST = Object.freeze( [
	{ id: 'shadow', role: 'ground', start: - SLAM.lead, life: SLAM.lead, blend: 'premult', hdr: 0, parts: 'ground' },
	{ id: 'ring', role: 'body', start: 0, life: SLAM.ring.life, blend: 'premult', hdr: SLAM_LOOK.ringGain, parts: 'ground' },
	{ id: 'cracks', role: 'ground', start: 0, life: SLAM.duration, blend: 'premult', hdr: SLAM_LOOK.heat, parts: 'ground' },
	{ id: 'crown', role: 'core', start: 0, life: SLAM.crown.life, blend: 'premult', hdr: 1, parts: 'crown' },
	{ id: 'dust', role: 'smoke', start: 0.02, life: 2.0, blend: 'premult', hdr: 0.9, parts: [ 'dustRing', 'dustPlume' ] },
	{ id: 'rocks', role: 'sparks', start: 0, life: SLAM.rocks.life[ 1 ] + 0.05, blend: 'none', hdr: 0.9, parts: [ 'rocks', 'grit' ] },
	{ id: 'wave', role: 'distortion', start: 0, life: SLAM.ring.life, blend: 'none', hdr: 0 }
] );

const premult = ( m ) => {

	m.blending = CustomBlending;
	m.blendEquation = AddEquation;
	m.blendSrc = OneFactor;
	m.blendDst = OneMinusSrcAlphaFactor;
	return m;

};

/** 粒子颜色在着色器里怎么从显示值解码成线性（同 C07 inkLightMode：'linear' | 'fast' | 'srgb'）。 */
function lightMode( director ) {

	if ( director.renderer && director.renderer.outputColorSpace === LinearSRGBColorSpace ) return 'linear';
	return director.batch && director.batch.profile && director.batch.profile.fastColorDecode ? 'fast' : 'srgb';

}

// 预乘「叠在上面」：下层 (rgb, a) 上叠一层颜色 c、透明度 k
const over = ( acc, c, k ) => ( { rgb: c.mul( k ).add( acc.rgb.mul( float( 1 ).sub( k ) ) ), a: k.add( acc.a.mul( float( 1 ).sub( k ) ) ) } );

/**
 * 地面面片材质（预乘，平躺）：阴影 → 落尘 → 凹坑 → 地裂 → 冲击环，五样在一个着色器里按前后叠好（一层 overdraw）。
 * U：t（落地后秒数，落地前为负）、shR / shA（阴影）、ringR / ringW / ringA（米）、reveal / fade（地裂）、dep（落尘）、crater、lit（场景亮度 0..1）。
 */
function groundMaterial( U, crackTex, noise, size ) {

	const m = premult( new MeshBasicNodeMaterial( { transparent: true, depthWrite: false, side: DoubleSide } ) );
	const G = GROUND_HALF, E = SLAM.cracks.extent;
	const q = uv().mul( 2 ).sub( 1 );
	const pm = vec2( q.x, q.y.negate() ).mul( G ); // 米：(世界 x, 世界 z) 相对落点
	const r = pm.length();
	const L = vec2( SUN_XZ[ 0 ], SUN_XZ[ 1 ] );
	const nz = texture( noise, pm.mul( 0.42 ) ).level( 0 );
	const lit = U.lit;
	const amb = mix( float( 0.62 ), float( 1 ), lit ); // 暗场里自发光的卡通色块压一点，正午原色

	// —— 阴影（落地前）
	const shadow = float( 1 ).sub( smoothstep( U.shR.mul( 0.55 ), U.shR, r.mul( nz.g.mul( 0.2 ).add( 0.9 ) ) ) ).mul( U.shA );
	let acc = { rgb: vec3( 0, 0, 0 ), a: shadow };

	// —— 落尘斑（环扫过以后，按噪声成片；随地裂一起淡）。ART-D5-FIX：阈值放软（0.55–0.7 的硬阈值在暗场里切成一块块迷彩），
	// 再乘一层更低频的噪声让成片的浓淡有起伏，是一层薄薄的浮土、不是贴上去的斑
	const depN = texture( noise, pm.mul( 0.55 ).add( 3.7 ) ).level( 0 );
	const depL = texture( noise, pm.mul( 0.21 ).add( 1.3 ) ).level( 0 );
	const dep = smoothstep( 0.3, 0.9, depN.g ).mul( depL.r.mul( 0.6 ).add( 0.4 ) ).mul( smoothstep( 0.5, 0.95, r ) ).mul( float( 1 ).sub( smoothstep( 1.2, 2.2, r ) ) ).mul( U.dep );
	acc = over( acc, color( SLAM_LOOK.dustMid ).mul( amb.mul( 0.8 ) ), dep.mul( 0.18 ) );

	// —— 凹坑：半径 0.5 m 起伏；坑底暗，背光一侧的坑壁（朝光）亮；坑沿一圈亮边
	const rc = nz.b.sub( 0.5 ).mul( 0.1 ).add( 0.36 );
	const rdir = pm.div( max( r, 1e-3 ) );
	const side = dot( rdir, L );
	const crater = float( 1 ).sub( smoothstep( rc.sub( 0.05 ), rc, r ) ).mul( U.crater );
	// 坑壁只在坑沿里面窄窄一圈（朝光那半边亮、另一半暗），坑底一片暗：读成一个坑，不是一个阴阳图
	const wallLit = smoothstep( 0.2, 0.7, side.negate() ).mul( smoothstep( rc.mul( 0.68 ), rc.mul( 0.9 ), r ) );
	const craterRgb = mix( color( SLAM_LOOK.crackDark ).mul( 1.5 ), color( SLAM_LOOK.wall ).mul( amb.mul( 0.8 ) ), wallLit.mul( 0.7 ) );
	acc = over( acc, craterRgb, crater.mul( 0.8 ) );
	const rim = smoothstep( rc.sub( 0.02 ), rc.add( 0.01 ), r ).mul( float( 1 ).sub( smoothstep( rc.add( 0.05 ), rc.add( 0.13 ), r ) ) ).mul( U.crater );
	acc = over( acc, mix( color( SLAM_LOOK.lipDark ), color( SLAM_LOOK.lipLight ).mul( amb ), smoothstep( - 0.1, 0.35, side ) ), rim.mul( 0.7 ) );

	// —— 地裂：数据贴图（R 距离比 / 3、G 到达路程、B 半宽、A 编号）；另取两个邻点估距离场的梯度（缝的哪一侧）
	const tuv = pm.div( 2 * E ).add( 0.5 );
	const inBox = step( max( abs( pm.x ), abs( pm.y ) ), float( E ) );
	const T = texture( crackTex, tuv ).level( 0 );
	const d = 1.5 / size;
	const fx = texture( crackTex, tuv.add( vec2( d, 0 ) ) ).level( 0 ).r, fz = texture( crackTex, tuv.add( vec2( 0, d ) ) ).level( 0 ).r;
	const gd = vec2( fx.sub( T.r ), fz.sub( T.r ) );
	const sideC = dot( gd.div( max( gd.length(), 1e-5 ) ), L ); // > 0：这一点在缝的朝光一侧
	const f = T.r.mul( 3 ).add( nz.r.sub( 0.5 ).mul( 0.5 ) ); // 边缘按噪声起伏（不是光滑的管子）
	const arr = T.g, wn = T.b, cid = T.a;
	const vis = float( 1 ).sub( smoothstep( U.reveal.sub( 0.04 ), U.reveal.add( 0.001 ), arr ) );
	// 淡出：梢部先细、先没（按到达路程），各条错开一点；最后 30% 整体再淡掉
	const k = U.fade;
	const e = float( 1 ).sub( smoothstep( 0, 1, k.mul( arr.mul( 0.95 ).add( 0.6 ) ).add( cid.sub( 0.5 ).mul( 0.25 ).mul( k ) ) ) ).mul( vis ).mul( inBox );
	const live = step( 0.03, e ).mul( float( 1 ).sub( smoothstep( 0.7, 1, k ) ) );
	const inside = float( 1 ).sub( smoothstep( e.sub( 0.14 ), e, f ) ).mul( live );
	const lip = float( 1 ).sub( smoothstep( e.add( 0.2 ), e.add( 0.75 ), f ) ).mul( float( 1 ).sub( inside ) ).mul( live );
	const depth = float( 1 ).sub( f.div( max( e, 1e-3 ) ) ).clamp( 0, 1 );
	const wall = smoothstep( 0.0, 0.5, sideC.negate() ).mul( float( 1 ).sub( depth ).mul( 1.8 ).clamp( 0, 1 ) );
	const heat = exp( max( U.t.sub( arr.mul( SLAM.cracks.reveal ) ), 0 ).div( - 0.26 ) ).mul( wn.mul( 0.5 ).add( 0.5 ) );
	const crackRgb = mix( color( SLAM_LOOK.crackDark ), color( SLAM_LOOK.wall ).mul( amb ), wall.mul( 0.75 ) )
		.add( color( SLAM_LOOK.sand ).mul( heat.mul( depth.mul( 0.6 ).add( 0.4 ) ).mul( SLAM_LOOK.heat ) ) );
	const lipLitK = smoothstep( - 0.05, 0.35, sideC );
	acc = over( acc, mix( color( SLAM_LOOK.lipDark ), color( SLAM_LOOK.lipLight ).mul( amb.mul( 0.9 ) ), lipLitK ), lip.mul( mix( float( 0.6 ), float( 0.7 ), lipLitK ) ) );
	acc = over( acc, crackRgb, inside.mul( 0.95 ) );

	// —— 冲击环：前沿近白、往后土黄 → 褐、尾边按噪声撕开；外侧一道细暗边（亮场靠它）
	const ang = atan( pm.y, pm.x );
	const rn = texture( noise, vec2( ang.mul( 3 / ( 2 * Math.PI ) ), 0.31 ) ).level( 0 );
	const streak = texture( noise, vec2( ang.mul( 16 / ( 2 * Math.PI ) ), r.mul( 0.3 ).sub( U.t.mul( 0.6 ) ) ) ).level( 0 );
	const R = U.ringR.mul( rn.b.sub( 0.5 ).mul( 0.08 ).add( 1 ) );
	const W = U.ringW.mul( rn.r.mul( 0.6 ).add( 0.7 ) );
	const x = R.sub( r ).div( max( W, 1e-3 ) ); // 0 = 前沿，1 = 带尾
	const front = smoothstep( - 0.05, 0.0, x );
	// 尾边：按角向噪声与放射状的尘纹撕开（一段长一段短，不是整齐的圈）
	// 角向噪声在环心附近收掉（所有角度在圆心汇成一点，不收会在落点上拧出一个漩涡）
	const far = smoothstep( 0.25, 0.9, r );
	const cut = mix( float( 0.78 ), rn.g.mul( 0.5 ).add( streak.g.mul( 0.12 ) ).add( 0.42 ), far );
	const torn = float( 1 ).sub( smoothstep( cut.sub( 0.05 ), cut, x ) );
	// 往后越来越薄（尘是一道有厚度的浪：前沿实、后面散）
	const thin = float( 1 ).sub( smoothstep( 0.25, 1.0, x ).mul( 0.55 ) ).mul( streak.r.sub( 0.5 ).mul( 0.35 ).mul( far ).add( 0.92 ) ).min( 1 );
	const body = front.mul( torn ).mul( thin ).mul( U.ringA );
	// 前沿亮边：粗细与亮度沿圈起伏（最暗也有六成，是一道连续的浪头，不断开）
	const coreW = rn.a.mul( 0.12 ).add( 0.08 );
	const core = float( 1 ).sub( smoothstep( coreW, coreW.add( 0.06 ), x ) ).mul( rn.g.mul( 0.4 ).add( 0.6 ) );
	const mid = float( 1 ).sub( smoothstep( 0.35, 0.5, x.add( streak.r.sub( 0.5 ).mul( 0.25 ).mul( far ) ) ) );
	const ringGain = mix( float( SLAM_LOOK.ringGain ), float( SLAM_LOOK.ringGain * 0.8 ), lit );
	const ringRgb = mix( mix( color( SLAM_LOOK.dustMid ).mul( amb.mul( 0.8 ) ), color( SLAM_LOOK.dustHi ).mul( amb ), mid ), color( SLAM_LOOK.sandHi ).mul( ringGain ), core );
	const outline = smoothstep( - 0.2, - 0.12, x ).mul( float( 1 ).sub( smoothstep( - 0.07, - 0.03, x ) ) ).mul( U.ringA ).mul( mix( float( 0.25 ), float( 0.6 ), lit ) );
	acc = over( acc, color( SLAM_LOOK.lipDark ), outline );
	acc = over( acc, ringRgb, body.mul( mix( float( 0.82 ), float( 1 ), core ) ) );

	m.colorNode = acc.rgb;
	m.opacityNode = acc.a.min( 1 );
	m.maskNode = acc.a.greaterThan( 0.004 );
	m.name = 'vfx:slam:ground';
	return m;

}

/** 竖直尘冠（开口圆筒，预乘）：顶边不规则的尖；外面受光（亮 / 本色两档 + 底部暗一档），里面背光。U：a、erode、t、lit、phase。 */
function crownMaterial( U, noise ) {

	// 只画后半圈的内壁（BackSide）。ART-D5-FIX2：前壁（朝相机的外侧面）近景正对着看是一张半透明平片、挡住木桩脚；
	// 前半圈的体积交给外推那圈尘团（11 团连成的尘墙，是软边粒子），这里不再画前壁 —— 也省下前后两层筒壁叠出来的一层 overdraw
	const m = premult( new MeshBasicNodeMaterial( { transparent: true, depthWrite: false, side: BackSide } ) );
	const u = uv().x, v = uv().y.mul( CROWN_TOP );
	const ang = u.mul( Math.PI * 2 );
	// 顶边：几道起伏的土浪（解析的正弦叠加，不取细噪声 —— 细噪声会把尘幕切成一排竖条、读成栅栏）
	// 后半圈是远处那道尘幕，本来就该显得低一点
	const top = sin( ang.mul( 5 ).add( U.phase ) ).mul( 0.22 ).add( sin( ang.mul( 11 ).sub( U.phase.mul( 1.7 ) ) ).mul( 0.12 ) ).add( 0.62 ).clamp( 0.2, 1 ).mul( 0.8 );
	const shape = float( 1 ).sub( smoothstep( top.sub( 0.08 ), top, v ) );
	// 塌下去时从上往下、按低频团块噪声一大块一大块地缺
	const n1 = texture( noise, vec2( u.mul( 7 ), v.mul( 0.35 ).add( 0.21 ) ) ).level( 0 );
	const keep = smoothstep( U.erode, U.erode.add( 0.1 ), n1.g.mul( 0.5 ).add( float( 1 ).sub( v.div( top ) ).mul( 0.5 ) ) );
	// 往上越来越薄：是一道扬起的尘幕，不是一堵墙。按视角衰减（ART-D5-FIX）：左右两侧的筒壁是侧着看的，一层叠得很密、
	// 轮廓是一条竖直的硬边 —— 面和视线越平行越透明，两侧自然虚掉
	const facing = abs( dot( normalView, positionViewDirection ) );
	const a = shape.mul( keep ).mul( U.a ).mul( float( 1 ).sub( v.div( top ).mul( 0.45 ) ) ).mul( smoothstep( 0.08, 0.5, facing ) );
	const hi = step( top.mul( 0.55 ), v );
	const amb = mix( float( 0.62 ), float( 1 ), U.lit );
	const rgb = mix( mix( color( SLAM_LOOK.dustLo ), color( SLAM_LOOK.dustMid ), v.mul( 0.5 ) ), color( SLAM_LOOK.dustHi ), hi.mul( 0.35 ) ).mul( amb.mul( 0.8 ) );
	m.colorNode = rgb.mul( a );
	m.opacityNode = a.mul( 0.92 );
	m.maskNode = a.greaterThan( 0.01 );
	m.name = 'vfx:slam:crown';
	return m;

}

/** 碎石（实例化网格，不透明）：三档色阶受光 + 背光边压暗；受光量 U.amb（场景亮度）。 */
function rockMaterial( U ) {

	const m = new MeshBasicNodeMaterial( { side: FrontSide } );
	const n = normalWorld;
	const l = dot( n, vec3( SUN.x, SUN.y, SUN.z ) );
	const R = SLAM_LOOK.rock;
	const tone = mix( mix( color( R[ 0 ] ), color( R[ 1 ] ), step( - 0.15, l ) ), color( R[ 2 ] ), step( 0.5, l ) );
	m.colorNode = tone.mul( U.amb );
	m.name = 'vfx:slam:rocks';
	return m;

}

// 卡通尘团（预乘，toon_dust 图集）。ART-D5-FIX（审查：像棉花、平涂、像贴纸）：
//   轮廓：按低频噪声把图集采样坐标扭一点（±1.2% 图集宽，不越过格边留白），鼓包的圆边变得不规整、团块之间的交界是歪的
//   侵蚀：图集的侵蚀键 B 混一层随寿命往上滚的噪声（每颗粒子偏一块），阈值随寿命升 —— 刚冲出来时边缘就切出几道缝，
//     越往后缝越深，最后整团被咬成几块散掉；被咬开的边一圈薄一点、暗一点（翻卷的尘边）
//   明暗：G 受光叠一点噪声（明暗交界线不是规整圆弧），四档 —— 背光的深暗部 / 暗 / 本色 / 亮，交界只留 0.03 的过渡（卡通的干净色块，
//     但有体积，不是一块颜色）；越往后亮面收窄、整体沉暗
// 受光（场景亮度）从粒子颜色读：这个实例出场时写进发射器的起始颜色（每个实例一份）
function dustNode( { age, seed, uv: quv, tileUV, color: pc } ) {

	const light = pc.r.mul( INK_LIGHT_RANGE ); // 0.45（暗场）.. 1.1（正午）
	const n = texture( atlasTexture( 'tiles' ), quv.mul( 0.38 ).add( vec2( seed.mul( 7.3 ), seed.mul( 3.1 ).sub( age.mul( 0.22 ) ) ) ) ).level( 0 );
	const tex = texture( atlasTexture( 'toon_dust' ), tileUV.add( n.ba.sub( 0.5 ).mul( 0.024 ) ) );
	const key = tex.b.mul( 0.6 ).add( n.g.mul( 0.5 ) ).sub( 0.08 );
	const thr = mix( float( 0.2 ), float( 0.62 ), age.pow( 1.2 ) );
	const keep = smoothstep( thr, thr.add( 0.035 ), key );
	const rim = float( 1 ).sub( smoothstep( thr.add( 0.035 ), thr.add( 0.12 ), key ) );
	const thin = float( 1 ).sub( smoothstep( 0.62, 1, age ) );
	const alpha = pc.a.mul( tex.a ).mul( keep ).mul( thin ).mul( mix( float( 1 ), float( 0.6 ), rim ) ).mul( smoothstep( 0.0, 0.3, tex.r ).mul( 0.3 ).add( 0.7 ) );
	const g = tex.g.add( n.r.sub( 0.5 ).mul( 0.2 ) ).sub( age.mul( 0.1 ) );
	const s1 = smoothstep( 0.32, 0.35, g ), s2 = smoothstep( 0.5, 0.53, g ), hiAt = mix( float( 0.75 ), float( 0.88 ), age ), s3 = smoothstep( hiAt, hiAt.add( 0.03 ), g );
	let col = mix( mix( mix( color( SLAM_LOOK.dustDeep ), color( SLAM_LOOK.dustLo ), s1 ), color( SLAM_LOOK.dustMid ), s2 ), color( SLAM_LOOK.dustHi ), s3 );
	col = mix( col, color( SLAM_LOOK.dustDeep ), rim.mul( 0.4 ) );
	const rgb = col.mul( light.mul( 0.72 ).add( 0.06 ) ).mul( mix( float( 1 ), float( 0.7 ), age ) );
	return { rgb: rgb.mul( alpha ), a: alpha };

}

// 砂砾（预乘，拉伸的小点）：土色，近处一头亮
function gritNode( { age, a } ) {

	const alpha = a.mul( float( 1 ).sub( smoothstep( 0.7, 1, age ) ) );
	return { rgb: mix( color( 0xd9b07a ), color( 0x5a3a20 ), age ).mul( alpha ), a: alpha };

}

/** 碎石几何：二十面体按整数哈希抖顶点（每块形状由实例的缩放 / 自转再拉开），平面法线。 */
function rockGeometry() {

	const g = new IcosahedronGeometry( 1, 0 );
	const p = g.attributes.position;
	const key = ( x, y, z ) => `${x.toFixed( 3 )},${y.toFixed( 3 )},${z.toFixed( 3 )}`;
	const jit = new Map();
	let k = 0;
	for ( let i = 0; i < p.count; i ++ ) {

		const id = key( p.getX( i ), p.getY( i ), p.getZ( i ) );
		if ( ! jit.has( id ) ) jit.set( id, 0.72 + 0.4 * ( ( ( k ++ ) * 0.6180339887 ) % 1 ) );
		const s = jit.get( id );
		p.setXYZ( i, p.getX( i ) * s, p.getY( i ) * s * 0.8, p.getZ( i ) * s );

	}

	g.computeVertexNormals();
	return g;

}

const _q = new Quaternion(), _qSpin = new Quaternion(), _e = new Euler(), _m = new Matrix4(), _s = new Vector3(), _p = new Vector3();

export class SlamInstance extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		this.noise = atlasTexture( 'tiles' );
		const T = slamTier( director.tier );
		this.texSize = T.crackTex;
		this.crackData = new Uint8Array( this.texSize * this.texSize * 4 );
		// 每个实例自己的地裂数据贴图（dispose 时释放）
		this.crackTex = new DataTexture( this.crackData, this.texSize, this.texSize, RGBAFormat, UnsignedByteType );
		this.crackTex.magFilter = this.crackTex.minFilter = LinearFilter;
		this.crackTex.wrapS = this.crackTex.wrapT = ClampToEdgeWrapping;
		this.crackTex.generateMipmaps = false;
		this.crackTex.needsUpdate = true;
		this.U = {
			t: uniform( - 1 ), shR: uniform( 0 ), shA: uniform( 0 ), ringR: uniform( 0 ), ringW: uniform( 0.1 ), ringA: uniform( 0 ),
			reveal: uniform( 0 ), fade: uniform( 0 ), dep: uniform( 0 ), crater: uniform( 0 ), lit: uniform( 0 )
		};
		const gg = new PlaneGeometry( GROUND_HALF * 2, GROUND_HALF * 2 );
		gg.rotateX( - Math.PI / 2 );
		this.ground = this.addMesh( new Mesh( gg, groundMaterial( this.U, this.crackTex, this.noise, this.texSize ) ), 0.5 );
		this.ground.renderOrder = RENDER_ORDER.ground;
		this.CU = { a: uniform( 0 ), erode: uniform( 0 ), t: uniform( 0 ), lit: uniform( 0 ), phase: uniform( 0 ) };
		// 筒只做到 0.8 高（顶边的土浪最高到 0.77；原来 1 高的筒上面两成全是透明片元，白占 overdraw；ART-D5-FIX2），uv.y 在着色里乘回 0.8
		const cg = new CylinderGeometry( 1 + 0.12 * CROWN_TOP, 1, CROWN_TOP, 72, 1, true );
		cg.translate( 0, CROWN_TOP * 0.5, 0 );
		this.crown = this.addMesh( new Mesh( cg, crownMaterial( this.CU, this.noise ) ), 0.35 );
		this.crown.renderOrder = RENDER_ORDER.body;
		this.RU = { amb: uniform( 1 ) };
		this.rocks = this.addInstanced( rockGeometry(), rockMaterial( this.RU ), SLAM_TIERS.high.rocks, 0.3 );
		this.rocks.renderOrder = RENDER_ORDER.core;
		const L = SLAM_LOOK.dust;
		this.grit = this.addSystem( burstSystem( {
			material: Object.assign( premultMaterial( radialTexture( { size: 16, power: 0.9, premultiplied: true } ), { emissive: 0.1 } ), { alphaTest: 0.04 } ),
			life: [ 0.45, 0.8 ], speed: [ 5.5, 9.5 ], startSize: [ 0.022, 0.04 ], shape: new ConeEmitter( { radius: 0.35, thickness: 0.4, angle: 1.0 } ),
			renderMode: RenderMode.StretchedBillBoard, streak: { seconds: 0.025 },
			color: gradient( [ [ 0, 1, 1, 1, 0 ], [ 0.06, 1, 1, 1, 1 ], [ 1, 1, 1, 1, 1 ] ] ),
			size: curveKeys( [ [ 0, 0.5 ], [ 0.1, 1 ], [ 1, 0.6 ] ] ),
			shade: { shape: 'spark', node: gritNode }, force: [ 0, - 1, 0, 16 ], damp: 0.6, renderOrder: RENDER_ORDER.sparks
		} ), { layer: 'sparks', baseBurst: L.grit, onFloor: { bounce: 0.25, friction: 0.5 } } );
		this.dustRing = null;
		this.dustPlume = null;
		this._tierLayers( director.tier );
		this.center = new Vector3();
		this.waveCenter = this.center;
		this.waveNorm = SLAM.wave.norm;
		this.waveTime = - 1;
		this.waveBorn = 0;
		this.seeds = [];
		this.layout = null;

	}

	/** 扬尘（两个发射器）：low 档不建（预算按实例结构数发射器：low 只有砂砾 1 个）。运行中升档时 onTier 补建。 */
	_tierLayers( tier ) {

		if ( ! slamTier( tier ).dust || this.dustRing ) return;
		const L = SLAM_LOOK.dust;
		// 不设 alphaTest：quarks 的丢片元判据按整张贴图（不分格）取 alpha，和 shade 按格取的不是同一块，会把一团切成四块
		const mat = () => premultMaterial( atlasTexture( 'toon_dust' ), { emissive: 0.15 } );
		// 环前沿外推的一圈：从半径 0.9 m 的一圈出生、几乎平着往外冲（锥角 80°），速度有快有慢（2.8–6.6 m/s，ART-D5-FIX2 收窄一点、团排得齐一些），阻尼大：快出、急停；
		// 停下来以后靠浮力往上翻、边转边涨大（翻卷），侵蚀把它咬散（ART-D5-FIX：原来冲出去就停住）
		this.dustRing = this.addSystem( burstSystem( {
			material: mat(),
			life: [ 0.8, 1.35 ], speed: [ 2.8, 6.6 ], startSize: [ 0.62, 0.92 ], shape: new ConeEmitter( { radius: 0.9, thickness: 0.3, angle: 1.4, mode: EmitterMode.Burst } ),
			rotation: [ - 0.45, 0.45 ], spin: [ - 0.7, 0.7 ],
			color: gradient( [ [ 0, 1, 1, 1, 0 ], [ 0.05, 1, 1, 1, 1 ], [ 1, 1, 1, 1, 1 ] ] ),
			size: curveKeys( [ [ 0, 0.3 ], [ 0.25, 1.0 ], [ 0.7, 1.3 ], [ 1, 1.45 ] ] ),
			force: [ 0, 1, 0, 1.1 ], damp: 3.4,
			shade: { tiles: { cols: 2, rows: 2, random: true, loops: 0 }, node: dustNode }, renderOrder: RENDER_ORDER.smoke
		} ), { layer: 'sparks', baseBurst: L.ring, sortEvery: 4 } );
		// 落点往上翻滚的尘团：落地就翻起来，快的冲高（4.6 m/s）、慢的贴着坑口鼓起来（1 m/s），阻尼让快的很快减速，
		// 之后浮力托着慢慢往上翻、边转边涨大、被侵蚀咬散（竖直方向的体积，N3 斜视要有竖直元素）
		this.dustPlume = this.addSystem( burstSystem( {
			material: mat(),
			life: [ 1.0, 1.7 ], speed: [ 1.0, 4.6 ], startSize: [ 0.42, 0.72 ], shape: new ConeEmitter( { radius: 0.45, thickness: 0.3, angle: 0.55 } ),
			rotation: [ - 0.45, 0.45 ], spin: [ - 0.6, 0.6 ],
			color: gradient( [ [ 0, 1, 1, 1, 0 ], [ 0.06, 1, 1, 1, 1 ], [ 1, 1, 1, 1, 1 ] ] ),
			size: curveKeys( [ [ 0, 0.35 ], [ 0.25, 1.0 ], [ 0.7, 1.45 ], [ 1, 1.7 ] ] ),
			force: [ 0, 1, 0, 0.5 ], damp: 2.6,
			shade: { tiles: { cols: 2, rows: 2, random: true, loops: 0 }, node: dustNode }, renderOrder: RENDER_ORDER.smoke + 0.5
		} ), { layer: 'ambient', baseBurst: L.plume, sortEvery: 4 } );

	}

	/**
	 * params：{ position（落点，世界坐标；y 取地面）, floorY = 0, offset?: [dx, dz]（已经取好的小偏移，示范用 rng_vfx 取）}
	 * 实例在落地前 SLAM.lead 秒出场：先是收拢的阴影，落地那一步发 hit 事件（role 'slam'）、起环、裂地、出冲击波。
	 */
	start( p ) {

		const d = this.director, S = this.scale;
		this.floorY = p.floorY ?? 0;
		this.center.set( p.position.x + ( p.offset ? p.offset[ 0 ] : 0 ), this.floorY, p.position.z + ( p.offset ? p.offset[ 1 ] : 0 ) );
		this.t = - SLAM.lead;
		this.ts = 0;
		this.landed = false;
		this.wavePeak = 0;
		this.waveTime = - 1;
		this.waveBorn = d.steps;
		this.waveNorm = SLAM.wave.norm * S; // 波的距离单位跟实例尺度走：环前沿乘了 S，波峰也要乘（ART-D5-FIX2：scale ≠ 1 时波离开环）
		this.tierAtStart = d.tier;
		const T = slamTier( d.tier );
		// 地裂：本实例的随机流取布局、光栅化进自己的数据贴图
		const rng = () => this.rng.next();
		this.layout = crackLayout( rng );
		rasterizeCracks( this.layout, this.texSize, this.crackData );
		this.crackTex.needsUpdate = true;
		// 碎石种子（本档块数）
		this.rockCount = T.rocks;
		this.seeds.length = 0;
		for ( let i = 0; i < SLAM_TIERS.high.rocks; i ++ ) this.seeds.push( rockSeed( i, rng ) );
		this.CU.phase.value = this.rng.range( 0, Math.PI * 2 );
		// 场景亮度：环外侧暗边、缝沿、碎石受光、扬尘受光都按它
		const amb = d.ambientLight( 0.5 );
		const lit = sceneLit( amb.lum );
		this.U.lit.value = this.CU.lit.value = lit;
		this.RU.amb.value = 0.7 + 0.45 * lit;
		const enc = encodeInkLight( 0.45 + 0.6 * lit, lightMode( d ) );
		for ( const e of [ this.dustRing, this.dustPlume ] ) if ( e ) e.ps.startColor.color.set( enc, enc, enc, 1 );
		// 位置
		this.ground.position.set( this.center.x, this.floorY + 0.012 * S, this.center.z );
		this.ground.scale.setScalar( S );
		this.crown.position.set( this.center.x, this.floorY, this.center.z );
		this.rocks.position.set( this.center.x, this.floorY, this.center.z );
		const up = _q.setFromUnitVectors( AXIS_Z, AXIS_Y );
		const spin = this.rng.range( 0, Math.PI * 2 ); // 外推尘团等分一圈（Burst 模式），整圈的起始角每次落地随机转一下
		this.grit.ps.emitter.position.set( this.center.x, this.floorY + 0.05 * S, this.center.z );
		this.grit.ps.emitter.quaternion.copy( up );
		if ( this.dustRing ) {

			this.dustRing.ps.emitter.position.set( this.center.x, this.floorY + 0.12 * S, this.center.z );
			this.dustRing.ps.emitter.quaternion.copy( up ).multiply( _qSpin.setFromAxisAngle( AXIS_Z, spin ) );
			this.dustPlume.ps.emitter.position.set( this.center.x, this.floorY + 0.22 * S, this.center.z );
			this.dustPlume.ps.emitter.quaternion.copy( up );

		}

		this.dustOn = T.dust && !! this.dustRing;
		this.crownOn = T.crown;
		this.fired = { ring: false, plume: false, grit: false };
		this.ground.visible = true;
		screenWaveBus( d ).add( this );
		this.update( ZERO_DT );

	}

	/** P04 波源接口（P04-screen-wave.js）：落地后到环收完（波带跟着环前沿走，同寿命）。 */
	waveLive() {

		return !! this.slot && this.t >= 0 && this.t < SLAM.ring.life;

	}

	update( dt ) {

		const d = this.director, S = this.scale, U = this.U;
		this.t += dt.core;
		const t = this.t;
		if ( ! this.landed && t >= 0 ) {

			this.landed = true;
			const H = SLAM.hit;
			d.emitHit( this, { point: this.center, power: H.power, index: 0, role: 'slam', dir: AXIS_Y.clone().negate(), shake: H.shake, hitStop: H.hitStop } );

		}

		if ( this.landed ) this.ts += dt.sparks;
		U.t.value = t;
		// 阴影（落地前）
		const sh = shadowAt( t );
		U.shR.value = sh.r * S;
		U.shA.value = sh.a;
		// 冲击环
		const tr = Math.max( 0, t );
		U.ringR.value = ringRadius( tr ) * S;
		U.ringW.value = ringWidth( tr ) * S;
		U.ringA.value = this.landed ? ringFade( tr ) : 0;
		// 地裂、凹坑、落尘
		const cc = crackClock( t );
		U.reveal.value = this.landed ? cc.reveal : 0;
		U.fade.value = cc.fade;
		U.crater.value = this.landed ? Math.min( 1, tr / 0.03 ) * ( 1 - easeOutCubic( ( cc.fade - 0.35 ) / 0.65 ) ) : 0;
		U.dep.value = this.landed ? Math.min( 1, Math.max( 0, ( tr - 0.12 ) / 0.35 ) ) * ( 1 - cc.fade ) : 0;
		// 竖直尘冠
		const cs = crownShape( tr );
		const crownLive = this.landed && this.crownOn && cs.a > 0.01 && cs.h > 0.01;
		this.crown.visible = crownLive;
		if ( crownLive ) {

			const R = Math.max( 0.2, ringRadius( tr ) * 0.97 ) * S;
			this.crown.scale.set( R, cs.h * S, R );
			this.CU.a.value = cs.a;
			this.CU.t.value = tr;
			this.CU.erode.value = Math.max( 0, ( tr - 0.2 ) / ( SLAM.crown.life - 0.2 ) ) * 0.9;

		}

		// 粒子：sparks 时钟第一次走动（顿帧结束）那一步发碎屑类；往上翻滚的尘团落地后 0.05 s 就翻起来（和尘冠一起，是同一股往上冲的土）
		if ( this.landed && ! this.fired.grit && ( dt.sparks > 0 || this.ts > 0 ) ) {

			this.fired.grit = true;
			this.fire( this.grit );
			if ( this.dustOn ) {

				this.fired.ring = true;
				this.fire( this.dustRing );

			}

		}

		if ( this.dustOn && ! this.fired.plume && tr >= 0.05 ) {

			this.fired.plume = true;
			this.fire( this.dustPlume );

		}

		// 碎石（sparks 时钟）
		let n = 0;
		if ( this.landed ) {

			for ( let i = 0; i < this.rockCount; i ++ ) {

				const pose = rockPose( this.seeds[ i ], this.ts );
				if ( ! pose.live || pose.s <= 0.001 ) continue;
				const sd = this.seeds[ i ];
				_e.set( pose.rx, pose.ry, pose.rz );
				_q.setFromEuler( _e );
				_s.set( sd.stretch[ 0 ], sd.stretch[ 1 ], sd.stretch[ 2 ] ).multiplyScalar( sd.size * pose.s * S );
				_p.set( pose.x * S, pose.y * S, pose.z * S );
				this.rocks.setMatrixAt( n ++, _m.compose( _p, _q, _s ) );

			}

		}

		this.rocks.count = n;
		this.rocks.visible = n > 0;
		if ( n > 0 ) this.rocks.instanceMatrix.needsUpdate = true;
		// 冲击波（P04）读数：这一刻推开画面的最大幅度
		this.waveTime = t;
		if ( this.landed ) this.wavePeak = Math.max( this.wavePeak, wavePeakOffset( t, d.reducedMotion ? 0.35 : 1 ) );
		this.ground.visible = t < SLAM.duration;
		return t < SLAM.duration || ( this.liveParticles() > 0 && t < SLAM.duration + 0.1 );

	}

	onTier( tier ) {

		const n = this.systems.length;
		withNativeRandom( () => this._tierLayers( tier ) );
		if ( this.systems.length !== n ) this._applyScale();
		if ( ! slamTier( tier ).dust ) this.dustOn = false;
		if ( ! slamTier( tier ).crown ) this.crownOn = false;

	}

	onHide() {

		screenWaveBus( this.director ).remove( this );

	}

	/** 检查用：落点、裂纹条数 / 段数、碎石块数、冲击波读数。 */
	inspect() {

		return {
			center: this.center.toArray(), t: +this.t.toFixed( 4 ), landed: this.landed, cracks: this.layout ? this.layout.count : 0,
			segments: this.layout ? this.layout.segs.length : 0, rocks: this.rocks.count, rockCount: this.rockCount, wavePeak: +this.wavePeak.toFixed( 5 ),
			dust: !! this.dustOn, crown: !! this.crownOn, texSize: this.texSize, emitters: this.systems.length
		};

	}

	dispose() {

		super.dispose();
		this.crackTex.dispose();

	}

}

/**
 * 落地冲击波预设（N3 + N13 + N1）：一次落地一个实例，落地前 0.24 s 出场、落地后 3.36 s 回收（地裂淡完）。
 * 没有闪光（flashes 空、不申请 requestFlash；设计书 §3.2 D5 行：闪光 0）。粒子上限按 high：砂砾 30 + 扬尘 14 + 5。
 */
export function groundSlamDef( { id = 'slam', maxPool = 2, preload = 1 } = {} ) {

	return {
		id, priority: PRIORITY.hit, maxPool, preload,
		layerList: SLAM_LAYER_LIST,
		layerLint: { grounded: true },
		budget: { maxParticles: 80 },
		timeline: { first: - SLAM.lead, last: 0.06, end: SLAM.duration },
		flashes: [],
		hitstop: { core: 'realtime', sparks: 'freeze', ambient: 0.05 },
		factory: ( director, def ) => new SlamInstance( director, def )
	};

}
