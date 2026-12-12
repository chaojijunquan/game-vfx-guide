// M03 —— 护盾（受击环形缓冲 6 槽 · 菲涅尔边 · 六角网格能量流 · 出场 outBack · 收场碎成 70 片；D4「护盾受击」，S6 霓虹，arcane 色槽）
// 出处：rollshade src/runtime/statuses.ts:406-467、prims.ts:436-469（MIT，G2 §1.1）—— 椭球包住角色、hitData vec4(方向, 年龄) 驱动的
//   沿球面波纹、六角网格、菲涅尔边、出场 outBack、收场 70 片碎片 + 一圈环。这里自写（不依赖它），改动：
//   - 槽数 4 → 6，放进「最老的槽」（shield-core.js HitRing），6 击各自独立播完、在场的波纹不会被覆盖；各槽合成取 max（不相加：
//     连挡时几道波纹叠在一起也不会把盾面亮成一片，ART-D4-FIX）；新的一击落下时老的几道让位（rippleYield：每有一道更新的，亮度 × 0.5，
//     结晶按平方），连挡时最新的那道最亮、老的退成淡纹，各道分得开（ART-D4-FIX3）；
//   - 波前先快后慢、带宽和亮度分普通 / 精防两档（槽里另记档位），波前被流动噪声扭弯（不是一圈规整的圆）；波峰后面跟一道暗谷
//     （压暗背景，亮场里波纹也有明暗）；受击处顶点往里凹一下再弹回；
//   - 精防另有自己的标志（ART-D4-FIX）：命中处一圈六角格子「结晶」—— 整格亮起、格边白热、格心半透，按格错开、撑到 0.6–0.9 s 才散，
//     外加一道跟在主波后面的细回波；普通档没有（两档在 0.3 s 之后仍分得出，不靠火花多少）；
//   - 六角网格按 (经度, 纬度 × 纵横比) 铺（rollshade 用 (经度, y)，赤道处六边形被横向拉长 2.7 倍），两极淡掉；
//   - 亮场景（ART-D4-FIX）：按 Director.ambientLight 的亮度（sceneLit）加深色衬底 —— 盾面一层深紫薄膜（边上厚）、每条网格线两侧一道暗边、
//     轮廓最外一圈压暗成描边；正午背景上网格、边缘、波纹都有能压住背景的明暗结构，不是靠整体加亮（暗场里这些是 0，画面不变）。
//     ART-D4-FIX3：暗边收窄到亮线的约 1.8 倍宽、和描边一起染成深紫（原来 3 倍宽、只压暗，中景读成灰铁丝网）；波带放宽 1.6 倍、
//     整条带的网格线都亮、波峰正中一道连续细亮线、带下垫深紫衬底（原来正午中景的波纹只剩几根细线）；
//     ART-D4-FIX4：亮场景这几样（整条带的网格线、细亮线、衬底）按自己更快的包络衰减（ripple.litFade），首击后 0.35 s 不再拖一道残纹；
//     受击那一帧少掉的量用更宽的带（1.6 → 1.9 倍）、更亮的带里网格线（× 1.9 → × 2.6）、细亮线（0.6 → 0.8）和更深的衬底（0.5 → 0.7）补回；
//     碎裂那一下在亮场景里也要明暗结构：碎裂前沿的亮带收窄、后面那段粉色余辉换成一道深紫暗带、正在碎的格子格心压成深紫 ——
//     原来一大片粉雾盖在亮背景上，正午近景高亮峰值 9.6%（暗场近景 6.3%），现在是细亮前沿压在暗带上；暗场这些都是 0，画面不变；
//   - 白热与结晶按这一击放行的闪光系数缩放（ART-D4-FIX4）：格挡把 requestFlash 的结果带进 impact，Director 限流掉的那几击
//     （连挡时 1 秒里第 4 击起）盾面上不再亮出白热点和结晶，近景闪光计不再多数一次；减闪模式下跟着降到 0.15；
//     ART-D4-FIX5：亮场景的整条带网格线、细亮线、深紫衬底也乘它（正午连挡近景闪光 4 → 3）；暗场的波带、暗谷照走，被限流的那一击照样有波纹；
//   - ART-D4-FIX5 另三处：碎裂前沿走到盾的另一头（整圈收成一点）之前淡掉（原来收拢那一下在近景又亮一次，碎裂数成两次闪光）；
//     亮场景碎裂的深紫暗带收窄、贴着前沿、遮挡 0.7 → 0.45（正午近景 3.38–3.43 s 读成淤青）；精防结晶在亮场景受击后头 0.1–0.2 s 加亮
//     （正午中景精防的亮度增量只有暗场的 0.87），结晶张开 0.07 → 0.03 s（和星芒一起亮起，连挡时老结晶让位、新结晶张开不再错开成一暗一亮）；
//   - 出场从下往上显形，前沿按噪声和格子错开（参差的一格一格，不是一条水平切口）；
//   - 收场：碎裂从最后一击处沿盾面往外传（格子按离受击点的远近碎掉，前沿是一道连续、有厚度、走得有快慢的亮带），碎片按同样的次序出生；
//     rollshade 那圈朝相机的环（会被地面深度切出水平直边、带噪声时读成一串珠子）换成贴地往外推的冲击环（细而快的前沿 + 窄而慢的后带，
//     0.45 s 走到外圈前就淡完；ART-D4-FIX3 收窄后带、去掉外沿锯齿，不再读成一块实心圆盘）；
//   - 碎片每片一个自己的不规则多边形（3–6 个角、常带一个尖角、厚度逐角不同，shield-core.js shardShapes），70 片合成一个网格、一次绘制，
//     每步在 CPU 上按各片的位置 / 朝向 / 尺寸写顶点（约 3–4 千个顶点）；各片长宽厚独立、自转、闭式阻尼 + 重力，靠受击那侧飞得快；
//   - 背面只画边缘和波纹（另一侧的波纹隔着盾看得见，读出体积）；前后两面都用 maskNode 丢掉几乎不发光、也不遮挡的片元（overdraw 只数看得见的）。
// 参数与纯函数在 shield-core.js（Node 单测 tests/engine/d4.test.mjs）。格挡命中的闪光 / 火花 / 精防层在 C07-parry.js。
//
// 用法：
//   director.register( shieldDef() )；h = director.spawn( 'shield', { target: 角色 Object3D（或 center + radius + height）} )
//   受击：shieldOf( h ).impact( { point, grade } )（C07 格挡命中会自己调）；收场：h.stop() —— 过载闪 0.22 s 后碎掉
// 时钟：全部走 core 层（顿帧期间波纹、碎片照常播；顿帧只是 hit 事件里的建议值，由游戏执行）。
// 三档：high / med 画背面（另一侧的波纹）；low 只画正面、碎片 70 片照出（一次绘制）、碎裂光点 × 0.3（Director 档位乘子）。
import {
	Mesh, SphereGeometry, PlaneGeometry, BufferGeometry, Float32BufferAttribute, MeshBasicNodeMaterial, Color, Vector3, Vector4, Matrix4, Quaternion,
	CustomBlending, AddEquation, OneFactor, OneMinusSrcAlphaFactor, DoubleSide, FrontSide, DynamicDrawUsage
} from 'three/webgpu';
import {
	uniform, uniformArray, texture, positionGeometry, positionWorld, normalView, positionView, attribute, uv, vec2, vec3, float, abs, pow, clamp, mix,
	smoothstep, step, select, frontFacing, normalize, max, dot, acos, atan, asin, exp, fract, sin, cos, fwidth, mod, round, color
} from 'three/tsl';
import { VFXInstance, PRIORITY } from '../director.js';
import { RENDER_ORDER } from '../shade-core.js';
import { atlasTexture } from '../atlas.js';
import { PALETTE } from '../palette.js';
import { burstSystem, additiveMaterial, curveKeys, SphereEmitter } from './K01-quarks.js';
import { radialTexture } from '../textures.js';
import {
	SHIELD, PARRY, HitRing, outBack, shieldPopScale, shieldRadii, rippleFront, rippleGain, rippleYield, ellipsoidPoint, ellipsoidNormal, ellipsoidDir,
	angleBetween, pickHitDir, shardLayout, shardOffset, shardScale, shieldPhase, shatterSpan, shardShapes, crumbleGate, groundRingRadius, groundRingFade, sceneLit
} from './shield-core.js';

export {
	SHIELD, PARRY, HitRing, outBack, shieldPopScale, shieldRadii, rippleFront, rippleGain, rippleYield, ellipsoidPoint, ellipsoidNormal, ellipsoidDir,
	angleBetween, pickHitDir, shardLayout, shardOffset, shardScale, shieldPhase, shatterSpan, shardShapes, crumbleGate, groundRingRadius, groundRingFade, sceneLit
};

const ARC = PALETTE.arcane;
const ZERO_DT = Object.freeze( { h: 0, core: 0, sparks: 0, ambient: 0 } );
const clamp01 = ( x ) => Math.min( 1, Math.max( 0, x ) );
/** 瞬时光的颜色：品红和深紫各半（纯品红把木桩照成一片红，ART-D4-FIX）。C07 的命中光同色。 */
export const SHIELD_LIGHT_COLOR = new Color( ARC.main ).lerp( new Color( ARC.accent ), 0.45 ).getHex();

/**
 * 画法参数（看图定）：
 *   hex      cols 绕一圈的格数（偶数，接缝处无缝）、line 线半宽（格子单位）、halo 线外暗边的半宽（ART-D4-FIX3 0.105 → 0.062：暗边每侧
 *            只比亮线宽一点）、poleFade 两极从 |y| 多少开始淡掉网格
 *   idle     常驻：rim 菲涅尔边强度 / 幂、line 网格线基础亮度、stream 能量流经过时网格线加亮、fill 格子里的闪烁、flow 流动速度（每秒）
 *   ripple   波纹：band 波带本身、lines 波带点亮网格线的倍数、hot 受击点白热、after 波后余辉、warp 波前被噪声扭弯的幅度（弧度）、
 *            trough 暗谷落在波峰后面几个带宽、echo 精防回波走在主波的几成处；
 *            亮场景（× sceneLit，ART-D4-FIX3）：litWide 波带放宽、litLines 整条带的网格线都亮（暗场只在波峰）、litGain 带里网格线加亮、
 *            litCore 波峰正中一道连续细亮线（宽 coreW 个带宽）；litFade 亮场景这几样（含 alpha.crest 衬底）的包络再乘 (1 − 年龄 / 寿命)^litFade，
 *            比波带本身衰减得快（ART-D4-FIX4：原来跟着波带的包络走，0.9 s 那一帧正午还残留一道）
 *   seal     精防结晶：radius 格心离受击点多远以内的格子亮起（弧度，按格随机）、grow 张开用时、hold 撑多久（按格随机）、fade 散掉用时、
 *            fill 格心亮度、edge 格边亮度；亮场景（× sceneLit，ART-D4-FIX5）：lit 格心、格边再亮几成（受击后头 litHold[0] 秒满、到 litHold[1] 秒淡完）
 *   back     背面：边缘、波纹各乘多少
 *   mask     片元丢弃阈值（密度 < mask 且几乎不遮挡的片元不画，overdraw 只数看得见的）
 *   alpha    遮挡（预乘）：rim / line / max 常驻（亮背景上护盾不会只剩一层洗白的粉）；亮场景再加（× sceneLit）：veil 深紫薄膜（盾心 → 边缘）、
 *            halo 网格线暗边、outline 轮廓描边、crest 波带衬底、trough 波纹暗谷（暗场也有三成）、seal 结晶格子、cap 总遮挡上限；
 *            碎裂（× sceneLit，ART-D4-FIX4）：crackCell 正在碎的格子格心、crackTrail 碎裂前沿后面那段暗带
 *   tint     暗边、描边、波带衬底的颜色：accent 往 main 混 mix、乘 gain（预乘里颜色 = 它 × 这几样的遮挡：深紫，不是灰）
 *   reveal   出场前沿：noise 噪声把前沿推高推低的幅度、jitter 每格错开、width 前沿亮带宽
 *   crack    碎裂前沿：width 亮带宽（夹角 / π 单位）、gain 亮度、wobble 噪声让前沿走得有快有慢的幅度、trail 前沿后面那段余辉；
 *            亮场景（× sceneLit，ART-D4-FIX4）：litTrail 余辉去掉几成（换成 alpha.crackTrail 的暗带）、litFill 正在碎的格子格心的亮度去掉几成、
 *            litWidth 亮带收窄几成；darkAt / darkW 亮场景深紫暗带落后前沿几个前沿宽、宽几个（ART-D4-FIX5 比余辉的 2.2 / 1.8 窄）；
 *            end 前沿走到离起点多远（cp，0..0.76）时淡完（ART-D4-FIX5）
 *   ground   贴地处淡出的高度（米）
 *   bloom    写进 emissive 的倍率
 *   shard    碎片材质：glass 面的底色亮度、glow 边缘发光、alpha 面 / 边的遮挡
 *   ring     贴地冲击环：width 前沿宽（环面片半径单位）、gain 亮度、trail 后带亮度、trailWide 后带宽（前沿宽的倍数）、wob 前沿半径起伏、
 *            alpha / trailAlpha 前沿 / 后带的遮挡、dark 亮场里后带再压暗多少
 */
export const SHIELD_LOOK = Object.freeze( {
	hex: { cols: 26, line: 0.035, halo: 0.062, poleFade: [ 0.7, 0.9 ] },
	idle: { rim: 0.55, rimPow: 2.6, line: 0.022, stream: 0.12, edgeLine: 0.2, fill: 0.03, flow: 0.07 },
	ripple: { band: 0.12, lines: 1.15, hot: 1.5, after: 0.07, warp: 0.16, trough: 2.0, echo: 0.56, litWide: 0.9, litLines: 1, litGain: 1.6, litCore: 0.8, coreW: 0.5, litFade: 3 },
	seal: { radius: [ 0.17, 0.36 ], grow: 0.03, hold: [ 0.36, 0.62 ], fade: 0.26, fill: 0.3, edge: 0.95, lit: [ 1.0, 1.6 ], litHold: [ 0.1, 0.2 ] },
	back: { rim: 0, ripple: 0.55 },
	mask: 0.012,
	alpha: { rim: 0.28, line: 0.1, max: 0.32, veil: [ 0.14, 0.34 ], halo: 0.6, outline: 0.72, trough: 0.42, crest: 0.7, seal: 0.45, cap: 0.9, crackCell: 0.5, crackTrail: 0.45 },
	tint: { mix: 0.2, gain: 0.55 },
	reveal: { noise: 0.55, jitter: 0.22, width: 0.07 },
	crack: { width: 0.02, gain: 1.4, wobble: 0.05, trail: 0.12, litTrail: 1, litFill: 0.7, litWidth: 0.45, darkAt: 1.5, darkW: 1.0, end: [ 0.42, 0.74 ] },
	ground: 0.3,
	bloom: 0.6,
	shard: { glass: 0.22, glow: 2.1, alphaFace: 0.5, alphaEdge: 0.85 },
	ring: { width: 0.03, gain: 1.7, trail: 0.2, trailWide: 1.7, wob: 0.025, alpha: 0.3, trailAlpha: 0.08, dark: 0.22 }
} );

const L = SHIELD_LOOK;

/** 层清单（E8）。护盾出场 = 0；受击、收场的时刻随游戏走，这里按 D4 示范的节奏写（首击 0.55 s、收场 3.15 s）。 */
export const SHIELD_LAYER_LIST = Object.freeze( [
	{ id: 'bubble', role: 'body', start: 0, life: 3.15 + SHIELD.overload + SHIELD.crumble, blend: 'premult', hdr: 1, parts: 'bubble' },
	{ id: 'ripple', role: 'core', start: 0.55, life: SHIELD.ripple.life, blend: 'premult', hdr: 2.4, parts: 'bubble' },
	{ id: 'ring', role: 'flash', start: 3.15 + SHIELD.overload, life: SHIELD.ring.life, blend: 'premult', hdr: L.ring.gain, parts: 'ringMesh' },
	{ id: 'shards', role: 'sparks', start: 3.15 + SHIELD.overload, life: shatterSpan(), blend: 'premult', hdr: L.shard.glow, parts: 'shards' },
	{ id: 'motes', role: 'sparks', start: 3.15 + SHIELD.overload + 0.02, life: SHIELD.motes.life[ 1 ], blend: 'additive', hdr: 2.2, parts: 'motes' },
	{ id: 'light', role: 'light', start: 3.15 + SHIELD.overload, life: 0.26, blend: 'none', hdr: 0 }
] );

const premult = ( m ) => {

	m.blending = CustomBlending;
	m.blendEquation = AddEquation;
	m.blendSrc = OneFactor;
	m.blendDst = OneMinusSrcAlphaFactor;
	return m;

};

/** 六角格：g（格子坐标）→ { d（0 格心 … 0.5 格边）, id（格心坐标） }。两套错开的格点取近的那个（尖顶六边形，左右两条竖边）。 */
function hexCell( g ) {

	const r = vec2( 1, 1.7320508 ), h = r.mul( 0.5 );
	const a = mod( g, r ).sub( h );
	const b = mod( g.sub( h ), r ).sub( h );
	const c = select( dot( a, a ).lessThan( dot( b, b ) ), a, b );
	const q = abs( c );
	return { d: max( q.x, dot( q, vec2( 0.5, 0.8660254 ) ) ), id: g.sub( c ) };

}

/**
 * 护盾材质（预乘混合、双面）。U：time、reveal（0..1 从下往上显形）、idle（常驻亮度倍数，过载时升高）、over（过载 0..1）、
 * crumble（破碎 0..1）、fade、backOn、floor（地面世界 y）、seam（接缝转到背面：cos / sin）、aspect（纵横比）、lit（场景亮度 0..1，sceneLit）、
 * lastHit（最后一击的参数空间方向，碎裂从这里往外传）、hits[6] = (方向 xyz, 年龄)、info[6] = (亮度倍数, 波带宽, 凹陷, 精防 0 / 1)、
 * flash[6] = (这一击放行的闪光系数 0..1, -, -, -)：白热与结晶乘它（ART-D4-FIX4）。
 */
function bubbleMaterial( noise, U ) {

	const m = premult( new MeshBasicNodeMaterial( { transparent: true, depthWrite: false, side: DoubleSide } ) );
	const n = SHIELD.slots, R = SHIELD.ripple, H = L.hex, I = L.idle, RP = L.ripple, SE = L.seal, A = L.alpha, RV = L.reveal, CK = L.crack;
	// 顶点：受击处往里凹一下再弹回（阻尼振荡），用几何体原始坐标（单位球）
	const p0 = positionGeometry;
	let dent = float( 0 );
	for ( let i = 0; i < n; i ++ ) {

		const h = U.hits.element( i ), info = U.info.element( i );
		const ang = acos( clamp( dot( p0, h.xyz ), - 1, 1 ) );
		dent = dent.add( info.z.mul( exp( ang.div( 0.34 ).pow( 2 ).negate() ) ).mul( exp( h.w.mul( - 7 ) ) ).mul( h.w.mul( 26 ).cos() ) );

	}

	m.positionNode = p0.mul( float( 1 ).sub( dent ) );

	const p = normalize( positionGeometry );
	// 接缝转到背面：绕 y 转 seam 角再取经度
	const px = p.x.mul( U.seamC ).sub( p.z.mul( U.seamS ) ), pz = p.x.mul( U.seamS ).add( p.z.mul( U.seamC ) );
	const lon = atan( pz, px ), lat = asin( clamp( p.y, - 1, 1 ) );
	const k = H.cols / ( 2 * Math.PI );
	const g = vec2( lon.mul( k ), lat.mul( k ).mul( U.aspect ) );
	const { d, id } = hexCell( g );
	// 格号取整（格心 x 是半整数格点、y 是 √3 / 2 的整数倍）：逐像素算出来的格心有浮点误差，直接拿去做 sin 哈希会被放大成逐像素的噪点
	// （ART-D4-FIX：碎裂次序、出场门槛改用格子随机数后，过渡中的格子出现雪花点）；取整后同一格每个像素拿到同一个数，接缝两边对得上
	const ix = mod( round( id.x.mul( 2 ) ).add( H.cols ), H.cols * 2 ), iy = round( id.y.div( 0.8660254 ) );
	const ch = fract( sin( ix.mul( 12.9898 ).add( iy.mul( 78.233 ) ) ).mul( 43758.5453 ) );
	const e = float( 0.5 ).sub( d );
	const fw = fwidth( d ).mul( 1.5 );
	const line = float( 1 ).sub( smoothstep( H.line, fw.add( H.line + 1e-4 ), e ) );
	// 线外暗边（亮场景的衬底）：紧贴亮线两侧的一道，不含亮线本身
	const halo = float( 1 ).sub( smoothstep( H.halo, fw.add( H.halo + 1e-4 ), e ) ).mul( float( 1 ).sub( line ) );
	const hexK = float( 1 ).sub( smoothstep( H.poleFade[ 0 ], H.poleFade[ 1 ], abs( p.y ) ) );
	const grid = line.mul( hexK );
	// 格心方向（参数空间，反转 seam）：精防结晶和碎裂次序按「整格」算，亮起 / 碎掉的是一个个完整的六边形
	const lonC = id.x.div( k ), latC = clamp( id.y.div( U.aspect.mul( k ) ), - 1.5707, 1.5707 );
	const cl = cos( latC ), qx = cl.mul( cos( lonC ) ), qz = cl.mul( sin( lonC ) );
	const cdir = vec3( qx.mul( U.seamC ).add( qz.mul( U.seamS ) ), sin( latC ), qz.mul( U.seamC ).sub( qx.mul( U.seamS ) ) );

	// 能量流：tiles 的柔和团块（G）往上漂，流过的地方网格线加亮；B 通道（R 的低频版）扭弯波前 —— 原来用 R（细密卷曲湍流），
	// 波带比扭曲幅度窄，波带里面读成一块块大理石纹（ART-D4-FIX）；mip 0，经度接缝处不出采样缝
	const flowUV = vec2( lon.mul( 3 / ( 2 * Math.PI ) ), lat.mul( 0.55 ).sub( U.time.mul( I.flow ) ) );
	const f = texture( noise, flowUV ).level( 0 );
	const stream = smoothstep( 0.5, 0.85, f.g );
	const warp = f.b.sub( 0.5 ).mul( RP.warp * 2 );
	// 不流动的噪声：出场前沿、碎裂前沿的参差（经度 2 个周期，接缝处整数对齐）
	const rn = texture( noise, vec2( lon.mul( 1 / Math.PI ).add( 0.37 ), lat.mul( 0.45 ).add( 0.21 ) ) ).level( 0 );

	// 视线夹角：菲涅尔边
	const ndv = abs( dot( normalize( normalView ), normalize( positionView ).negate() ) );
	const edge = float( 1 ).sub( ndv );
	const rim = pow( edge, I.rimPow ).mul( I.rim );

	// 常驻：边 + 网格线（能量流过处、靠边处更亮）+ 个别格子慢慢亮一下
	const tw = pow( sin( U.time.mul( ch.mul( 1.4 ).add( 0.6 ) ).add( ch.mul( 37 ) ) ).mul( 0.5 ).add( 0.5 ), 10 );
	const flick = smoothstep( 0.5, 0.55, fract( ch.mul( 13.7 ).add( U.time.mul( 19 ) ) ) ).mul( U.over );
	const lines = grid.mul( float( I.line ).add( stream.mul( I.stream ) ).add( edge.mul( edge ).mul( I.edgeLine ) ).add( flick.mul( 0.35 ) ) );
	const fill = tw.mul( hexK ).mul( I.fill ).mul( float( 1 ).sub( line ) );
	const idle = rim.add( lines ).add( fill ).mul( U.idle );

	// 波纹（6 槽各自独立，合成取 max）：波带（精防多一道回波）+ 波峰后的暗谷 + 受击点白热 + 波后余辉 + 精防结晶
	const lit = U.lit;
	// bandL / core：亮场景才用的波带与细亮线，按更快的包络 envL 衰减（ART-D4-FIX4）；暗场只用 band
	let band = float( 0 ), bandL = float( 0 ), core = float( 0 ), hot = float( 0 ), after = float( 0 ), trough = float( 0 ), seal = float( 0 ), sealHit = float( 0 );
	for ( let i = 0; i < n; i ++ ) {

		// fk：这一击放行的闪光系数（Director 限流掉的是 0）—— 白热、结晶乘它，被限流的那几击盾面上不再闪一下（ART-D4-FIX4）
		const h = U.hits.element( i ), info = U.info.element( i ), age = h.w, pf = info.w, fk = U.flash.element( i ).x;
		// 连击让位（shield-core.js rippleYield，ART-D4-FIX3）：比这一道新的每有一道（按它自己的年龄 yieldIn 秒里涨满），这一道的亮度 × yield ——
		// 6 道同时在场时最新的两三道亮、老的退成淡纹（原来 6 道同样亮，叠满整个盾面分不出来）
		let newer = float( 0 );
		for ( let j = 0; j < n; j ++ ) {

			if ( j === i ) continue;
			const aj = U.hits.element( j ).w;
			newer = newer.add( step( aj.add( 1e-4 ), age ).mul( smoothstep( 0, R.yieldIn, aj ) ) );

		}

		const give = exp( newer.mul( Math.log( R.yield ) ) );
		const ang0 = acos( clamp( dot( p, h.xyz ), - 1, 1 ) );
		const ang = ang0.add( warp ); // 波前被噪声扭弯；受击点白热用没扭过的角（扭过的话白热区是一块大理石纹）
		const front = float( R.reach ).mul( float( 1 ).sub( exp( age.mul( - R.rate ) ) ) );
		// 亮场景波带放宽（ART-D4-FIX3：正午中景里 0.07 rad 的细带不到两像素，压不住亮背景）；暗场不变
		const w = info.y.mul( age.mul( 0.3 ).add( 1 ) ).mul( lit.mul( RP.litWide ).add( 1 ) );
		const x = ang.sub( front ).div( w );
		const x2 = ang.sub( front.mul( RP.echo ) ).div( w.mul( 0.75 ) );
		const env = smoothstep( 0, 0.02, age ).mul( pow( max( float( 1 ).sub( age.div( R.life ) ), 0 ), 2.6 ) ).mul( give );
		const envL = env.mul( pow( max( float( 1 ).sub( age.div( R.life ) ), 0 ), RP.litFade ) );
		const wave = max( exp( x.mul( x ).negate() ), exp( x2.mul( x2 ).negate() ).mul( pf.mul( 0.65 ) ) );
		band = max( band, wave.mul( env ).mul( info.x ) );
		// 亮场景的整条带网格线、细亮线、深紫衬底（都从 bandL / core 来）也乘 fk（ART-D4-FIX5）：被限流的那几击在正午不再亮一道宽带、
		// 压一道深紫（连挡近景闪光计 4 → 3）；暗场的波带 band、暗谷照走，被限流的那一击盾面上仍有一道波纹
		bandL = max( bandL, wave.mul( envL ).mul( info.x ).mul( fk ) );
		const xc = x.div( RP.coreW );
		core = max( core, exp( xc.mul( xc ).negate() ).mul( envL ).mul( info.x ).mul( fk ) );
		const xt = x.add( RP.trough ).div( 0.9 );
		trough = max( trough, exp( xt.mul( xt ).negate() ).mul( env ) );
		hot = max( hot, exp( ang0.div( 0.11 ).pow( 2 ).negate() ).mul( exp( age.mul( - 16 ) ) ).mul( info.x ).mul( fk ) );
		after = max( after, float( 1 ).sub( smoothstep( front.mul( 0.3 ), front.add( 1e-3 ), ang ) ).mul( exp( age.mul( - 4.5 ) ) ).mul( info.x ).mul( give ) );
		// 精防结晶：格心离受击点 rr 以内的整格亮起（rr 按格随机、0.07 s 张开），按格错开撑到 hold、再 fade 秒散掉；连击时也让位
		const rr = mix( float( SE.radius[ 0 ] ), float( SE.radius[ 1 ] ), ch ).mul( smoothstep( 0, SE.grow, age ) );
		const inS = smoothstep( cos( rr.add( 0.015 ) ), cos( rr ), dot( cdir, h.xyz ) );
		const hold = mix( float( SE.hold[ 0 ] ), float( SE.hold[ 1 ] ), fract( ch.mul( 7.13 ) ) );
		const live = float( 1 ).sub( smoothstep( hold, hold.add( SE.fade ), age ) );
		const sealI = inS.mul( live ).mul( pf ).mul( fk ).mul( smoothstep( 0, 0.015, age ) ).mul( give.mul( give ) );
		seal = max( seal, sealI ); // 结晶格边亮、撑得久，让位按平方
		sealHit = max( sealHit, sealI.mul( float( 1 ).sub( smoothstep( SE.litHold[ 0 ], SE.litHold[ 1 ], age ) ) ) ); // 受击那一下（亮场景加亮用）

	}

	const cellIn = clamp( float( 1 ).sub( e.mul( 2 ) ), 0, 1 ); // 格心 0 → 格边 1
	// 亮场景受击那一下结晶再亮（ART-D4-FIX5：正午背景透过盾面比暗场亮得多，同样的结晶在正午中景的亮度增量只有暗场的 0.87）：
	// 格心 × (1 + lit[0])、格边 × (1 + lit[1])，只在受击后头 litHold 秒（之后撑着的结晶照旧，连挡时几片结晶叠在一起不再更亮）；
	// 下面有 alpha.seal 的深紫衬底垫着，加亮的是压在暗底上的格边与格心，不是整体提亮；暗场 × 0，不变
	const cellK = cellIn.mul( cellIn ).mul( 0.7 ).add( 0.3 );
	const sealCol = seal.mul( cellK.mul( SE.fill ).add( line.mul( SE.edge ) ) )
		.add( sealHit.mul( lit ).mul( cellK.mul( SE.fill * SE.lit[ 0 ] ).add( line.mul( SE.edge * SE.lit[ 1 ] ) ) ) );
	// 波带点亮网格线：暗场只在波峰（band²）—— 一道波纹读成一条细的亮弧，6 道同时在场也分得开（ART-D4-FIX）；
	// 亮场景（ART-D4-FIX3）整条带里的网格线都亮、亮度 × (1 + litGain)，波峰正中再加一道连续的细亮线（litCore，不靠网格线也是一整圈），
	// 下面垫一层深紫衬底（alpha.crest）：亮线压在暗带上，正午也读得出。亮场景这几样按 envL 衰减（ART-D4-FIX4：原来用 band，
	// 正午 0.9 s 那一帧还拖着一道残纹，波纹读数有一部分是拖尾垫的）
	const bandLines = mix( band.mul( band ), bandL, lit.mul( RP.litLines ) ).mul( lit.mul( RP.litGain ).add( 1 ) );
	const rip = band.mul( RP.band ).add( grid.mul( bandLines ).mul( RP.lines ) ).add( core.mul( lit ).mul( RP.litCore ) )
		.add( hot.mul( RP.hot ) ).add( after.mul( grid ).mul( RP.after ) ).add( sealCol );

	// 出场：从下往上一格一格显形。门槛 = 高度 + 噪声推高推低 + 每格错开，前沿那一圈网格线亮一下（前沿是参差的格子边，不是水平切口）
	const ry = mix( float( - 1.6 ), float( 1.6 ), U.reveal );
	const cy = p.y.add( rn.b.sub( 0.5 ).mul( RV.noise ) ).add( ch.sub( 0.5 ).mul( RV.jitter ) );
	const shown = float( 1 ).sub( smoothstep( ry.sub( 0.03 ), ry.add( 0.03 ), cy ) );
	const front = exp( cy.sub( ry ).div( RV.width ).pow( 2 ).negate() ).mul( float( 1 ).sub( smoothstep( 0.9, 1, U.reveal ) ) );
	// 破碎：从最后一击处沿盾面往外传。格子在进度走到 gate 时碎掉（crumbleGate，整格）、正在碎的那一格边亮一下；
	// 另有一道逐像素的连续前沿（噪声让它走得有快有慢）+ 后面一段宽的余辉：读成一道有厚度的碎裂波，不是一格一格随机闪
	const gate = acos( clamp( dot( cdir, U.lastHit ), - 1, 1 ) ).div( Math.PI ).mul( 0.76 ).add( ch.mul( 0.17 ) );
	const keep = float( 1 ).sub( smoothstep( gate, gate.add( 0.06 ), U.crumble ) );
	// 正在碎的那一格：格边亮、格心一层淡光；亮场景格心的光去掉 litFill 成，换成深紫（下面 occCrack）
	const crumbling = keep.mul( float( 1 ).sub( keep ) ).mul( 4 );
	const crack = crumbling.mul( line.add( float( 0.3 ).mul( float( 1 ).sub( lit.mul( CK.litFill ) ) ) ) );
	const cp = acos( clamp( dot( p, U.lastHit ), - 1, 1 ) ).div( Math.PI ).mul( 0.76 ).add( rn.b.sub( 0.5 ).mul( CK.wobble ) );
	const xc = cp.sub( U.crumble.mul( 0.98 ).sub( 0.02 ) ).div( float( CK.width ).mul( float( 1 ).sub( lit.mul( CK.litWidth ) ) ) ); // 亮场景亮带收窄（ART-D4-FIX4）
	const xcw = xc.add( 2.2 ).div( 1.8 );
	const crackOn = smoothstep( 0, 0.04, U.crumble ).mul( float( 1 ).sub( smoothstep( 0.9, 1, U.crumble ) ) );
	// 亮场景：前沿后面那段余辉去掉 litTrail 成，换成一道深紫暗带（occCrack）—— 细的亮前沿压在暗带上，不是一大片粉雾盖在亮背景上
	const crackTail = exp( xcw.mul( xcw ).negate() );
	// 亮场景的暗带（occCrack）不跟余辉同宽：更窄、更贴着前沿（落后 darkAt 个前沿宽、宽 darkW 个；ART-D4-FIX5：原来跟余辉一样落后 2.2 个、宽 1.8 个，
	// 遮挡 0.7，正午近景 3.38–3.43 s 读成一块深紫淤青）；暗场是 0，不影响
	const xcd = xc.add( CK.darkAt ).div( CK.darkW );
	const crackDark = exp( xcd.mul( xcd ).negate() );
	// 前沿走到盾的另一头（离起点 cp → 0.76，整圈收成一点）之前淡掉（ART-D4-FIX5）：原来收拢的那一圈在背面挤进同一块视野、亮一下再灭，
	// 碎裂一下在近景闪光计里数成两次（种子 2 常规节奏：第 6 击 + 碎裂 = 4 次/秒）
	const crackEnd = float( 1 ).sub( smoothstep( CK.end[ 0 ], CK.end[ 1 ], cp ) );
	const crackFront = exp( xc.mul( xc ).negate() ).add( crackTail.mul( float( CK.trail ).mul( float( 1 ).sub( lit.mul( CK.litTrail ) ) ) ) ).mul( crackOn ).mul( crackEnd ).mul( CK.gain );
	const gK = smoothstep( U.floor, U.floor.add( L.ground ), positionWorld.y );

	const densF = idle.mul( shown ).add( front.mul( grid.mul( 1.3 ).add( 0.12 ) ) ).add( rip.mul( shown ) ).mul( keep ).add( crack.mul( 1.2 ) ).add( crackFront );
	const densB = rim.mul( L.back.rim ).add( rip.mul( L.back.ripple ) ).mul( shown ).mul( keep ).add( crackFront.mul( 0.5 ) ).mul( U.backOn );
	// 亮场景的描边：轮廓最外一圈（edge > 0.93）把亮度压下去、遮挡提上来 —— 亮边里面是品红、最外面是一道深色线
	const outline = smoothstep( 0.9, 0.975, edge ).mul( U.lit );
	const dens = select( frontFacing, densF.mul( float( 1 ).sub( outline.mul( 0.8 ) ) ), densB ).mul( gK ).mul( U.fade );
	const heat = clamp( band.mul( 0.7 ).add( hot ).add( front.mul( 0.4 ) ).add( crack.mul( 0.5 ) ).add( seal.mul( line ).mul( 0.8 ) ).add( crackFront.mul( 0.4 ) ), 0, 1 );
	const base = mix( color( ARC.accent ), color( ARC.main ), clamp( dens.mul( 1.6 ), 0, 1 ) );
	const hi = mix( color( ARC.main ), color( ARC.core ), 0.4 );
	const col = mix( mix( base, color( hi ), heat.mul( 0.85 ) ), color( ARC.core ), clamp( hot.mul( 1.3 ).sub( 0.25 ), 0, 1 ) );
	// 遮挡（只在正面）：常驻的边与网格线（上限 max）；亮场景再加深紫薄膜、网格线暗边、轮廓描边、波带衬底（ART-D4-FIX3）；
	// 波纹暗谷（暗场三成）、精防结晶两档都加
	const occIdle = rim.mul( A.rim ).add( grid.mul( A.line ) ).min( A.max );
	// 暗边、描边、波带衬底染成深紫（ART-D4-FIX3：原来只压暗不上色，正午背景上读成一张灰铁丝网）：预乘里颜色 = 深紫 × 这部分遮挡
	const occInk = halo.mul( hexK ).mul( A.halo ).add( outline.mul( A.outline ) ).add( bandL.mul( A.crest ).mul( shown ) ).mul( lit );
	const occLit = mix( float( A.veil[ 0 ] ), float( A.veil[ 1 ] ), edge ).mul( lit ).add( occInk );
	const occHit = trough.mul( lit.mul( 0.65 ).add( 0.35 ) ).mul( A.trough ).add( seal.mul( A.seal ) );
	const occK = shown.mul( keep ).mul( gK ).mul( U.fade ).mul( U.idle.min( 1 ) );
	// 碎裂的明暗结构（亮场景，ART-D4-FIX4）：正在碎的格子格心、碎裂前沿后面那段暗带压成深紫；不乘 keep（格子碎掉以后暗带还跟着前沿走）
	const occCrack = crumbling.mul( float( 1 ).sub( line ) ).mul( A.crackCell ).add( crackDark.mul( crackOn ).mul( A.crackTrail ) ).mul( lit ).mul( gK ).mul( U.fade );
	const occl = occIdle.add( occLit ).add( occHit.mul( shown ) ).min( A.cap ).mul( occK ).add( occCrack ).min( A.cap );
	const deep = new Color( ARC.accent ).lerp( new Color( ARC.main ), L.tint.mix ).multiplyScalar( L.tint.gain );
	m.colorNode = col.mul( dens ).add( select( frontFacing, color( deep ).mul( occInk.min( A.cap ).mul( occK ).add( occCrack ).min( A.cap ) ), vec3( 0 ) ) );
	m.opacityNode = select( frontFacing, occl, float( 0 ) );
	m.maskNode = dens.greaterThan( L.mask ).or( select( frontFacing, occl, float( 0 ) ).greaterThan( 0.02 ) );
	m.name = 'vfx:shield:bubble';
	return m;

}

/**
 * 碎片网格（每个实例自己一份，dispose 时释放）：shapes（shardShapes）里每片一个不规则多边形挤出的楔形厚片，70 片合在一个几何体里、一次绘制。
 * 返回 { geometry, local（每个顶点在自己那片里的坐标 / 法线，Float32Array）, owner（每个顶点属于第几片）, start / count（每片的顶点区间） }。
 * 顶点属性：position / normal（每步由 CPU 按各片的变换写）、rim（面中心 0 → 外沿 1，侧壁 1）、shine（每片亮度，碎裂时写）。
 */
export function shardMeshData( shapes ) {

	const pos = [], nrm = [], rim = [], start = [], count = [];
	const push = ( a, n, r ) => {

		pos.push( a[ 0 ], a[ 1 ], a[ 2 ] );
		nrm.push( n[ 0 ], n[ 1 ], n[ 2 ] );
		rim.push( r );

	};

	for ( const s of shapes ) {

		const P = s.corners, T = s.taper, n = P.length;
		start.push( pos.length / 3 );
		for ( let i = 0; i < n; i ++ ) {

			const j = ( i + 1 ) % n;
			const a = P[ i ], b = P[ j ], ta = 0.5 * T[ i ], tb = 0.5 * T[ j ];
			// 上下两面：从片心扇形三角化（corners 绕原点排开、相邻夹角 < π，原点在多边形里面）
			push( [ 0, 0, 0.5 ], [ 0, 0, 1 ], 0 );
			push( [ a[ 0 ], a[ 1 ], ta ], [ 0, 0, 1 ], 1 );
			push( [ b[ 0 ], b[ 1 ], tb ], [ 0, 0, 1 ], 1 );
			push( [ 0, 0, - 0.5 ], [ 0, 0, - 1 ], 0 );
			push( [ b[ 0 ], b[ 1 ], - tb ], [ 0, 0, - 1 ], 1 );
			push( [ a[ 0 ], a[ 1 ], - ta ], [ 0, 0, - 1 ], 1 );
			// 侧壁
			const ex = b[ 0 ] - a[ 0 ], ey = b[ 1 ] - a[ 1 ], el = Math.hypot( ex, ey ) || 1;
			const sn = [ ey / el, - ex / el, 0 ];
			push( [ a[ 0 ], a[ 1 ], ta ], sn, 1 );
			push( [ a[ 0 ], a[ 1 ], - ta ], sn, 1 );
			push( [ b[ 0 ], b[ 1 ], - tb ], sn, 1 );
			push( [ a[ 0 ], a[ 1 ], ta ], sn, 1 );
			push( [ b[ 0 ], b[ 1 ], - tb ], sn, 1 );
			push( [ b[ 0 ], b[ 1 ], tb ], sn, 1 );

		}

		count.push( pos.length / 3 - start[ start.length - 1 ] );

	}

	const nv = pos.length / 3;
	const owner = new Uint16Array( nv );
	for ( let s = 0; s < start.length; s ++ ) owner.fill( s, start[ s ], start[ s ] + count[ s ] );
	const g = new BufferGeometry();
	const pa = new Float32BufferAttribute( new Float32Array( nv * 3 ), 3 );
	const na = new Float32BufferAttribute( new Float32Array( nv * 3 ), 3 );
	pa.setUsage( DynamicDrawUsage );
	na.setUsage( DynamicDrawUsage );
	g.setAttribute( 'position', pa );
	g.setAttribute( 'normal', na );
	g.setAttribute( 'rim', new Float32BufferAttribute( rim, 1 ) );
	g.setAttribute( 'shine', new Float32BufferAttribute( new Float32Array( nv ).fill( 1 ), 1 ) );
	g.boundingSphere = null;
	return { geometry: g, local: { pos: new Float32Array( pos ), nrm: new Float32Array( nrm ) }, owner, start, count };

}

/** 碎片材质（预乘）：暗紫玻璃面按朝向受光（翻转时一闪一闪，读出厚度）、外沿和侧壁发光（刚碎时亮、冷却变暗）。U：heat、fade。每片亮度走 shine 属性。 */
function shardMaterial( U ) {

	const S = L.shard;
	const m = premult( new MeshBasicNodeMaterial( { transparent: true, depthWrite: false, side: FrontSide } ) );
	const r = attribute( 'rim', 'float' ), shine = attribute( 'shine', 'float' );
	const nv = normalize( normalView );
	const lit = abs( dot( nv, normalize( vec3( - 0.35, 0.75, 0.55 ) ) ) );
	const spec = pow( lit, 14 );
	const edge = smoothstep( 0.8, 1.0, r );
	const hi = mix( color( ARC.main ), color( ARC.core ), 0.4 );
	const glass = color( ARC.accent ).mul( S.glass ).add( color( ARC.main ).mul( lit.mul( 0.22 ) ) ).add( color( hi ).mul( spec.mul( 0.9 ) ) );
	const glow = mix( color( ARC.main ), color( hi ), U.heat ).mul( edge.mul( U.heat.mul( S.glow ).add( 0.3 ) ) );
	m.colorNode = glass.add( glow ).mul( shine ).mul( U.fade );
	m.opacityNode = mix( float( S.alphaFace ), float( S.alphaEdge ), edge ).mul( U.fade );
	m.name = 'vfx:shield:shards';
	return m;

}

/**
 * 贴地冲击环按档开关：low 档不画（ART-D4-FIX 近景 overdraw：碎裂头几帧盾面、地面环、碎片三样叠在盾脚，low 档正好压在上限 3 层）；
 * low 档碎裂靠碎片和盾面上扫过去的裂纹前沿读出来。
 */
export function ringOn( tier ) {

	return tier !== 'low';

}

/**
 * 贴地冲击环（预乘，平躺在地面上一点）：碎裂那一下从盾脚往外推。细而亮的前沿（front）+ 落在后面、窄而淡的后带（back，速度比 trail）：
 * 一道有厚度、有速度差的冲击前沿；沿环一圈亮度按噪声起伏但不断开（不读成一串珠子）、前沿半径也按噪声前后错一点。亮场里后带压暗地面
 * （lit）。贴着地面画，不会被地面深度切出直边；内侧（盾脚以内）淡掉。U：front / back / inner（面片半径单位 0..1）、gain、fade、lit。
 */
function groundRingMaterial( noise, U ) {

	const RG = L.ring;
	const m = premult( new MeshBasicNodeMaterial( { transparent: true, depthWrite: false, side: DoubleSide } ) );
	const q = uv().mul( 2 ).sub( 1 );
	const rr = q.length();
	const ang = atan( q.y, q.x );
	// 绕一圈 3 个周期（±π 处差 3，整数，repeat 贴图接得上）
	const nz = texture( noise, vec2( ang.mul( 3 / ( 2 * Math.PI ) ), rr.mul( 0.5 ).add( U.front.mul( 0.4 ) ) ) ).level( 0 );
	// 前沿半径与亮度都只按低频的 B 通道起伏（ART-D4-FIX3：原来亮度按细密的 R 通道、半径起伏 0.07，外沿读成一圈火焰状锯齿）
	const wob = nz.b.sub( 0.5 ).mul( RG.wob );
	const w = float( RG.width ).mul( U.front.mul( 0.8 ).add( 0.45 ) );
	const xf = rr.sub( U.front.add( wob ) ).div( w );
	// 后带收窄（宽度 3.4 → 1.7 个前沿宽、亮度 0.26 → 0.2）：原来一整片宽带从盾脚铺到前沿，读成一块实心圆盘
	const xb = rr.sub( U.back.add( wob.mul( 1.8 ) ) ).div( w.mul( RG.trailWide ) );
	const gb = exp( xb.mul( xb ).negate() );
	const lead = exp( xf.mul( xf ).negate() ).mul( nz.b.mul( 0.35 ).add( 0.65 ) );
	const trail = gb.mul( nz.g.mul( 0.5 ).add( 0.5 ) ).mul( RG.trail );
	const zone = smoothstep( U.inner, U.inner.add( 0.07 ), rr ).mul( float( 1 ).sub( smoothstep( 0.86, 1.0, rr ) ) ).mul( U.fade );
	const glow = lead.add( trail ).mul( zone );
	const hi = mix( color( ARC.main ), color( ARC.core ), 0.4 );
	const rgb = mix( color( ARC.main ), color( hi ), exp( xf.mul( xf ).mul( - 3 ) ) ).mul( glow ).mul( U.gain );
	// 遮挡只给细的前沿、后带很淡（原来按整个亮度 × 0.45 给，后带把地面压暗成一块暗盘）；亮场里后带再压暗一点地面
	const a = lead.mul( RG.alpha ).add( gb.mul( float( RG.trailAlpha ).add( U.lit.mul( RG.dark ) ) ) ).mul( zone ).min( 0.85 );
	m.colorNode = rgb;
	m.opacityNode = a;
	m.maskNode = rgb.r.add( rgb.b ).greaterThan( 0.004 ).or( a.greaterThan( 0.01 ) );
	m.name = 'vfx:shield:ring';
	return m;

}

/** 每个护盾句柄 → 实例（格挡命中 C07 用它找到要起波纹的护盾）。实例出场时登记；句柄失效后 shieldOf 返回 null。 */
const SHIELDS = new WeakMap();

/** 句柄（或实例本身）→ 还在场的护盾实例；不在场返回 null。 */
export function shieldOf( h ) {

	if ( ! h ) return null;
	if ( h instanceof ShieldInstance ) return h.slot ? h : null;
	const inst = SHIELDS.get( h );
	return inst && h.active && inst.handle === h ? inst : null;

}

const _m = new Matrix4(), _r = new Matrix4(), _q = new Quaternion(), _s = new Vector3(), _p = new Vector3(), _ax = new Vector3();
const _a3 = [ 0, 0, 0 ], _b3 = [ 0, 0, 0 ];

export class ShieldInstance extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		this.noise = atlasTexture( 'tiles' );
		const hits = Array.from( { length: SHIELD.slots }, () => new Vector4( 0, 1, 0, SHIELD.empty ) );
		const info = Array.from( { length: SHIELD.slots }, () => new Vector4( 0, 0.2, 0, 0 ) );
		const flash = Array.from( { length: SHIELD.slots }, () => new Vector4( 0, 0, 0, 0 ) ); // .x = 这一击放行的闪光系数（ART-D4-FIX4）
		this.U = {
			time: uniform( 0 ), reveal: uniform( 0 ), idle: uniform( 1 ), over: uniform( 0 ), crumble: uniform( 0 ), fade: uniform( 1 ), backOn: uniform( 1 ),
			floor: uniform( 0 ), seamC: uniform( 1 ), seamS: uniform( 0 ), aspect: uniform( 1 ), lit: uniform( 0 ), lastHit: uniform( new Vector3( 0, 0, 1 ) ),
			hits: uniformArray( hits, 'vec4' ), info: uniformArray( info, 'vec4' ), flash: uniformArray( flash, 'vec4' )
		};
		this.hitVecs = hits;
		this.infoVecs = info;
		this.flashVecs = flash;
		this.ring = new HitRing();
		// 每个实例自己的几何与材质（dispose 时一起释放，不碰共用资源）
		this.bubble = this.addMesh( new Mesh( new SphereGeometry( 1, 64, 40 ), bubbleMaterial( this.noise, this.U ) ), L.bloom );
		this.bubble.renderOrder = RENDER_ORDER.body;
		this.SU = { heat: uniform( 1 ), fade: uniform( 1 ) };
		this.shardData = shardMeshData( shardShapes( SHIELD.shards.count ) );
		this.shards = this.addMesh( new Mesh( this.shardData.geometry, shardMaterial( this.SU ) ), 0.8 );
		this.shards.renderOrder = RENDER_ORDER.body + 1;
		this.shardLive = 0;
		this.RU = { front: uniform( 0 ), back: uniform( 0 ), inner: uniform( 0 ), gain: uniform( L.ring.gain ), fade: uniform( 0 ), lit: uniform( 0 ) };
		const ringGeo = new PlaneGeometry( 2, 2 );
		ringGeo.rotateX( - Math.PI / 2 ); // 平躺（uv 不变）
		this.ringMesh = this.addMesh( new Mesh( ringGeo, groundRingMaterial( this.noise, this.RU ) ), 1 );
		this.ringMesh.renderOrder = RENDER_ORDER.body - 1;
		const M = SHIELD.motes;
		this.motes = this.addSystem( burstSystem( {
			material: additiveMaterial( radialTexture( { size: 16, power: 1.2 } ), { emissive: 0.8 } ),
			life: M.life, speed: M.speed, startSize: [ 0.018, 0.04 ], shape: new SphereEmitter( { radius: 1, thickness: 0.05 } ),
			size: curveKeys( [ [ 0, 0.4 ], [ 0.1, 1 ], [ 1, 0.3 ] ] ),
			shade: { shape: 'spark', ramp: [ [ 0, ARC.core ], [ 0.25, mixHi() ], [ 0.6, ARC.main ], [ 1, ARC.accent ] ], hdr: [ [ 0, 2.2 ], [ 0.5, 1.4 ], [ 1, 0.5 ] ] },
			force: [ 0, 1, 0, 0.5 ], damp: 2.2, turbulence: { scale: 0.8, strength: 1.2, timeScale: 0.7, seed: 61 }, renderOrder: RENDER_ORDER.sparks
		} ), { layer: 'core', baseBurst: M.count } );
		this.center = new Vector3();
		this.radii = { rx: 1, ry: 1 };
		this.layout = [];
		this._v0 = [];
		this.impacts = [];
		this.breakLight = new Vector3();
		this.hitTarget = null;

	}

	/**
	 * params：
	 *   target            被护住的角色（Object3D）：按它的包围盒定中心、水平半径、身高（椭球 rollshade 口径）
	 *   center / radius / height   不给 target 时直接给（世界坐标、米）
	 *   floorY = 0        地面高度（护盾贴地处淡出、冲击环贴着它）
	 */
	start( p ) {

		const S = this.scale;
		if ( p.target ) {

			const box = boundsOf( p.target );
			this.center.set( ( box.min.x + box.max.x ) / 2, ( box.min.y + box.max.y ) / 2, ( box.min.z + box.max.z ) / 2 );
			this.dims = { radius: Math.max( box.max.x - box.min.x, box.max.z - box.min.z ) / 2, height: box.max.y - box.min.y };

		} else {

			const c = p.center || [ 0, 1, 0 ];
			this.center.set( c.x ?? c[ 0 ], c.y ?? c[ 1 ], c.z ?? c[ 2 ] );
			this.dims = { radius: p.radius ?? 0.4, height: p.height ?? 1.8 };

		}

		this.radii = shieldRadii( this.dims );
		this.radii.rx *= S;
		this.radii.ry *= S;
		this.floorY = p.floorY ?? 0;
		this.t = 0;
		this.breakAt = null;
		this.broke = false;
		this.flash = 0;
		this.ring.reset();
		this.impacts.length = 0;
		this.lastHit = null;
		this.shardLive = 0;
		for ( let i = 0; i < SHIELD.slots; i ++ ) {

			this.hitVecs[ i ].set( 0, 1, 0, SHIELD.empty );
			this.infoVecs[ i ].set( 0, 0.2, 0, 0 );
			this.flashVecs[ i ].set( 0, 0, 0, 0 );

		}

		const U = this.U;
		U.floor.value = this.floorY;
		U.aspect.value = this.radii.ry / this.radii.rx;
		U.crumble.value = 0;
		U.over.value = 0;
		U.idle.value = 1;
		U.fade.value = 1;
		U.backOn.value = this.director.tier === 'low' ? 0 : 1;
		// 场景多亮：亮场景加深色衬底与描边（暗场是 0，画面不变）。Director 按场景缓存，灯变了 / reset 会重算
		U.lit.value = this.RU.lit.value = sceneLit( this.director.ambientLight( 0.5 ).lum );
		// 经度接缝转到背对相机的一侧
		const cam = this.director.camera.position;
		const yaw = Math.atan2( cam.z - this.center.z, cam.x - this.center.x );
		U.seamC.value = Math.cos( - yaw );
		U.seamS.value = Math.sin( - yaw );
		this.bubble.position.copy( this.center );
		this.bubble.visible = true;
		this.shards.visible = false;
		this.ringMesh.visible = false;
		this.RU.fade.value = 0;
		SHIELDS.set( this.handle, this );
		this.update( ZERO_DT );

	}

	/** 参数空间方向 dir 处的世界点（写进 out，Vector3）。 */
	pointAt( dir, out = new Vector3() ) {

		ellipsoidPoint( [ this.center.x, this.center.y, this.center.z ], this.radii, dir, _a3 );
		return out.set( _a3[ 0 ], _a3[ 1 ], _a3[ 2 ] );

	}

	/** 参数空间方向 dir 处的外法线（Vector3）。 */
	normalAt( dir, out = new Vector3() ) {

		ellipsoidNormal( this.radii, dir, _a3 );
		return out.set( _a3[ 0 ], _a3[ 1 ], _a3[ 2 ] );

	}

	/**
	 * 受击：{ point（世界坐标，会投到椭球面上）| dir（参数空间方向）, grade = 'normal' | 'perfect', flash = 1（这一击放行的闪光系数：记进日志，
	 * 白热与结晶乘它 —— 格挡 C07 传它 requestFlash 的结果；游戏自己调时，要过闪光限流就先 requestFlash 再把结果传进来） }。
	 * 放进受击环形缓冲（最老的槽），返回 { slot, dir, point（Vector3，盾面上）, normal } ；护盾已经在碎 / 碎完返回 null。
	 */
	impact( { point = null, dir = null, grade = 'normal', flash = 1 } = {} ) {

		if ( this.breakAt !== null ) return null;
		const d = dir ? dir.slice() : ellipsoidDir( [ this.center.x, this.center.y, this.center.z ], this.radii, [ point.x, point.y, point.z ], [ 0, 0, 0 ] );
		const G = PARRY.grades[ grade ] || PARRY.grades.normal;
		const perfect = grade === 'perfect';
		const slot = this.ring.add( d, perfect ? 1 : 0 );
		const l = Math.hypot( d[ 0 ], d[ 1 ], d[ 2 ] ) || 1;
		d[ 0 ] /= l;
		d[ 1 ] /= l;
		d[ 2 ] /= l;
		this.hitVecs[ slot ].set( d[ 0 ], d[ 1 ], d[ 2 ], 0 );
		// 背面看到的那一侧波纹，以及低档（只画正面）都用同一个亮度；凹陷按盾的尺度不变；w = 精防（结晶 + 回波）
		this.infoVecs[ slot ].set( G.ripple, G.rippleWidth, G.dent, perfect ? 1 : 0 );
		this.flashVecs[ slot ].set( clamp01( flash ), 0, 0, 0 );
		this.lastHit = d;
		const out = { slot, dir: d, point: this.pointAt( d ), normal: this.normalAt( d ), grade, t: this.director.time, flash };
		this.impacts.push( { slot, dir: d.slice(), point: out.point.toArray(), grade, t: out.t, flash } );
		return out;

	}

	/** 收场：先过载闪 SHIELD.overload 秒，再碎。 */
	stop() {

		super.stop();
		if ( this.breakAt === null ) this.breakAt = this.t;

	}

	_shatter() {

		const S = this.scale, d = this.director;
		this.broke = true;
		this.flash = d.requestFlash( 1 );
		this.breakTime = d.time;
		// 碎裂从最后一击处往外传；一下都没挨过就从朝相机的那一点开始
		let lh = this.lastHit;
		if ( ! lh ) {

			_ax.subVectors( d.camera.position, this.center );
			lh = ellipsoidDir( [ 0, 0, 0 ], this.radii, [ _ax.x, _ax.y, _ax.z ], [ 0, 0, 0 ] );

		}

		this.U.lastHit.value.set( lh[ 0 ], lh[ 1 ], lh[ 2 ] ).normalize();
		this.layout = shardLayout( this.rng, SHIELD.shards.count, { lastHit: lh } );
		this._v0 = this.layout.map( ( s ) => {

			ellipsoidNormal( this.radii, s.dir, _b3 );
			const up = SHIELD.shards.lift * ( 0.4 + 0.6 * s.heat );
			return [ _b3[ 0 ] * s.speed * S, ( _b3[ 1 ] * s.speed + up ) * S, _b3[ 2 ] * s.speed * S ];

		} );
		// 每片亮度写进 shine（这一片的全部顶点）
		const D = this.shardData, shine = D.geometry.attributes.shine;
		for ( let i = 0; i < this.layout.length; i ++ ) shine.array.fill( 0.65 + 0.35 * this.layout[ i ].heat, D.start[ i ], D.start[ i ] + D.count[ i ] );
		shine.needsUpdate = true;
		this.shards.visible = true;
		// 碎裂光点：贴着盾面出生，往外飘
		const ps = this.motes.ps;
		ps.emitter.position.copy( this.center );
		ps.emitter.scale.set( this.radii.rx, this.radii.ry, this.radii.rx );
		this.fire( this.motes );
		// 贴地冲击环：平躺在盾脚的地面上（略高 1.2 cm，不和地面抢深度），面片半径 = 终点半径
		this.ringMesh.position.set( this.center.x, this.floorY + 0.012 * S, this.center.z );
		this.ringMesh.scale.setScalar( this.radii.rx * SHIELD.ring.to );
		this.ringMesh.visible = ringOn( d.tier );
		this.RU.gain.value = L.ring.gain * ( 0.35 + 0.65 * this.flash );
		this.RU.inner.value = SHIELD.ring.from / SHIELD.ring.to * 0.92;
		if ( this.flash > 0 ) {

			// 光源放在盾面外（往相机挪 0.95 m），颜色偏紫：把角色正面照成一片淡紫，不在角色身上烫出一块红斑
			this.breakLight.copy( this.center ).addScaledVector( _ax.subVectors( d.camera.position, this.center ).normalize(), 0.95 * S );
			d.light( { position: this.breakLight, color: SHIELD_LIGHT_COLOR, intensity: 1.0 * this.flash * S * S, distance: 3.5 * S,
				env: { attack: 0.015, hold: 0.04, release: 0.2, releaseEase: 'outQuad' } } );

		}

	}

	update( dt ) {

		const h = dt.core;
		this.t += h;
		const t = this.t, U = this.U, K = SHIELD;
		U.time.value = t;
		this.ring.step( h );
		for ( let i = 0; i < K.slots; i ++ ) this.hitVecs[ i ].w = this.ring.ages[ i ];
		// 出场：缩放 outBack、从下往上显形
		const pop = shieldPopScale( t );
		U.reveal.value = clamp01( t / K.reveal );
		let swell = 1;
		if ( this.breakAt !== null ) {

			const x = t - this.breakAt;
			const ov = clamp01( x / K.overload );
			U.over.value = ov < 1 ? ov : 0;
			U.idle.value = 1 + 1.4 * ov * ov;
			swell = 1 + 0.035 * ov * ov;
			if ( x >= K.overload && ! this.broke ) this._shatter();
			if ( this.broke ) {

				const y = x - K.overload;
				U.crumble.value = clamp01( y / K.crumble );
				this.bubble.visible = y < K.crumble + 0.02;
				this._updateShards( y );
				// 贴地冲击环：前沿快而细、后带慢而宽
				const rl = K.ring.life, rx = clamp01( y / rl );
				this.ringMesh.visible = rx < 1 && ringOn( this.director.tier );
				if ( rx < 1 ) {

					const r = groundRingRadius( rx );
					this.RU.front.value = r.front / K.ring.to;
					this.RU.back.value = r.back / K.ring.to;
					this.RU.fade.value = groundRingFade( rx );

				}

			}

		}

		this.bubble.scale.set( this.radii.rx * pop * swell, this.radii.ry * pop * swell, this.radii.rx * pop * swell );
		U.backOn.value = this.director.tier === 'low' ? 0 : 1;
		if ( this.breakAt === null ) return true;
		const y = t - this.breakAt - K.overload;
		return ! this.broke || y < shatterSpan() || this.liveParticles() > 0;

	}

	/** 碎片：每片按闭式运动定位置、朝向、尺寸，在 CPU 上把它的顶点写进合并的几何体（还没出生 / 已经缩没的片塌成一点，不画面积）。 */
	_updateShards( y ) {

		const K = SHIELD.shards, S = this.scale, D = this.shardData;
		const posA = D.geometry.attributes.position, nrmA = D.geometry.attributes.normal;
		const pos = posA.array, nrm = nrmA.array, lp = D.local.pos, ln = D.local.nrm;
		this.SU.heat.value = Math.exp( - y * 3.2 );
		let alive = 0;
		for ( let i = 0; i < this.layout.length; i ++ ) {

			const s = this.layout[ i ], age = y - s.delay;
			const k = age < 0 ? 0 : shardScale( age / s.life );
			const v0 = D.start[ i ], v1 = v0 + D.count[ i ];
			if ( k <= 0 ) {

				for ( let v = v0; v < v1; v ++ ) {

					pos[ v * 3 ] = this.center.x;
					pos[ v * 3 + 1 ] = this.center.y;
					pos[ v * 3 + 2 ] = this.center.z;

				}

				continue;

			}

			alive ++;
			ellipsoidPoint( [ this.center.x, this.center.y, this.center.z ], this.radii, s.dir, _a3 );
			shardOffset( this._v0[ i ], Math.max( 0, age ), { gravity: K.gravity * S, drag: K.drag }, _b3 );
			_p.set( _a3[ 0 ] + _b3[ 0 ], Math.max( this.floorY + 0.01, _a3[ 1 ] + _b3[ 1 ] ), _a3[ 2 ] + _b3[ 2 ] );
			// 朝向：先贴着盾面（片的法线 = 盾面法线），再绕自己的轴转
			ellipsoidNormal( this.radii, s.dir, _b3 );
			_ax.set( _b3[ 0 ], _b3[ 1 ], _b3[ 2 ] );
			_q.setFromUnitVectors( Z_AXIS, _ax );
			_ax.set( s.axis[ 0 ], s.axis[ 1 ], s.axis[ 2 ] );
			_q.premultiply( _qs.setFromAxisAngle( _ax, s.phase + s.spin * Math.max( 0, age ) ) );
			_s.set( s.size[ 0 ] * S * k, s.size[ 1 ] * S * k, s.size[ 2 ] * S * k );
			const e = _m.compose( _p, _q, _s ).elements, r = _r.makeRotationFromQuaternion( _q ).elements;
			const ix = 1 / _s.x, iy = 1 / _s.y, iz = 1 / _s.z; // 法线按逆转置：R × S⁻¹
			for ( let v = v0; v < v1; v ++ ) {

				const o = v * 3, x = lp[ o ], yy = lp[ o + 1 ], z = lp[ o + 2 ];
				pos[ o ] = e[ 0 ] * x + e[ 4 ] * yy + e[ 8 ] * z + e[ 12 ];
				pos[ o + 1 ] = e[ 1 ] * x + e[ 5 ] * yy + e[ 9 ] * z + e[ 13 ];
				pos[ o + 2 ] = e[ 2 ] * x + e[ 6 ] * yy + e[ 10 ] * z + e[ 14 ];
				const nx = ln[ o ] * ix, ny = ln[ o + 1 ] * iy, nz = ln[ o + 2 ] * iz;
				const wx = r[ 0 ] * nx + r[ 4 ] * ny + r[ 8 ] * nz, wy = r[ 1 ] * nx + r[ 5 ] * ny + r[ 9 ] * nz, wz = r[ 2 ] * nx + r[ 6 ] * ny + r[ 10 ] * nz;
				const wl = Math.hypot( wx, wy, wz ) || 1;
				nrm[ o ] = wx / wl;
				nrm[ o + 1 ] = wy / wl;
				nrm[ o + 2 ] = wz / wl;

			}

		}

		posA.needsUpdate = true;
		nrmA.needsUpdate = true;
		this.shards.visible = alive > 0;
		this.shardLive = alive;

	}

	onTier( tier ) {

		this.U.backOn.value = tier === 'low' ? 0 : 1;

	}

	onHide() {

		SHIELDS.delete( this.handle );
		this.shardLive = 0;

	}

	/** 读数 / 检查用：当前状态。 */
	inspect() {

		return {
			t: this.t, phase: shieldPhase( this.t, this.breakAt ), center: this.center.toArray(), radii: Object.assign( {}, this.radii ),
			slots: Array.from( this.ring.ages ), grades: Array.from( this.ring.grades ), impacts: this.impacts.map( ( x ) => Object.assign( {}, x ) ),
			shards: this.layout.length, shardsLive: this.shards.visible ? this.shardLive : 0, broke: this.broke, breakFlash: this.flash, breakTime: this.breakTime ?? null,
			lit: this.U.lit.value
		};

	}

}

const Z_AXIS = new Vector3( 0, 0, 1 );
const _qs = new Quaternion();

function smooth01( x ) {

	const t = clamp01( x );
	return t * t * ( 3 - 2 * t );

}

function mixHi() {

	const a = new Color( ARC.core ), b = new Color( ARC.main );
	return a.lerp( b, 0.4 ).getHex();

}

/** Object3D 的世界包围盒（只算可见的网格）。 */
function boundsOf( obj ) {

	obj.updateWorldMatrix( true, true );
	const min = new Vector3( Infinity, Infinity, Infinity ), max = new Vector3( - Infinity, - Infinity, - Infinity );
	const v = new Vector3();
	obj.traverse( ( o ) => {

		if ( ! o.isMesh || ! o.geometry ) return;
		const g = o.geometry;
		if ( ! g.boundingBox ) g.computeBoundingBox();
		const b = g.boundingBox;
		for ( let i = 0; i < 8; i ++ ) {

			v.set( i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z ).applyMatrix4( o.matrixWorld );
			min.min( v );
			max.max( v );

		}

	} );
	return { min, max };

}

/**
 * 护盾预设。贴图要先 loadAtlasSet（tiles）。一个实例包住一个角色；timeline 按 D4 示范的节奏写（出场 0、首击 0.55 s、收场 3.15 s）。
 * 闪光：碎裂那一下（requestFlash，过限流）。
 */
export function shieldDef( { id = 'shield', maxPool = 2, preload = 1 } = {} ) {

	return {
		id, priority: PRIORITY.hit, maxPool, preload,
		layerList: SHIELD_LAYER_LIST,
		layerLint: { dark: false }, // 能量护盾（arcane）没有暗层；暗层在格挡命中 C07（精防的暗火花）
		budget: { maxParticles: SHIELD.motes.count + 10 },
		timeline: { first: 0, last: 3.15 + SHIELD.overload, end: 3.15 + SHIELD.overload + Math.max( SHIELD.motes.life[ 1 ], shatterSpan() ) },
		flashes: [ 3.15 + SHIELD.overload ],
		factory: ( director, def ) => new ShieldInstance( director, def )
	};

}
