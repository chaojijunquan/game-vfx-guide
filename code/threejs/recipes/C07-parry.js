// C07 —— 格挡命中（普通 / 精防两档；D4「护盾受击」，N11 格挡 1.0–1.1 s，S6 霓虹，arcane 色槽）
// 出处：XSXB-Slash examples/parry_fable/recipe.json（MIT，G2 §1.7）的两档结构 —— 普通：星芒 + 闪光圈 + 瞬时光 + 火花 70；
//   精防：更亮更利的星芒与闪光圈、火花 105，另加拖尾丝、暗火花、碎屑、热浪折射环（XSXB 还有墨烟，本仓不做，见 shield-core.js PARRY 的注释）；
//   顿帧 65 / 85 ms。数值按本引擎的尺度重新定过（shield-core.js PARRY 的注释）。护盾上的波纹由 M03 护盾画（impact 放进受击环形缓冲），这里只画接触点上的东西。
//
// 一次格挡 = 一个实例，从接触那一帧开始（core 时钟）：
//   0        闪光（星芒 + 闪光圈 + 白热芯，朝相机的面片，maskNode 只留看得见的片元）、瞬时光、hit 事件（顿帧 / 震屏建议值，只发事件）、
//            护盾波纹；火花 / 电弧碎光 / 拖尾丝 / 暗火花 / 碎屑在 sparks 时钟第一次走动的那一步发出（游戏执行顿帧时 = 顿帧结束那一步）
//   0–0.42 s 热浪环（精防、high；只跟放行了闪光的那几击：1 秒里第 4 击起闪光被 Director 限流掉，热浪也不出；
//            同时在场的几圈按个数分摊幅度，叠在一起总幅度不超过一圈满幅 —— ART-D4-FIX4，连挡 0.85–0.95 s 三圈同时扫过时盾面不再被扭歪）
//            护盾上的白热、结晶也乘这一击放行的闪光系数（impact 的 flash，M03 画）
//            ART-D4-FIX5：被限流的那一击火花、电弧碎光、拖尾丝也不出（颗数乘放行系数），hit 事件的震屏、顿帧建议值给 0
//            （连挡时 trauma 叠高）；暗火花、碎屑、盾面波纹照出。放行了的几击顿帧也不续上（PARRY_LOOK.stopRest；连挡时一串顿帧
//            把前几击的火花冻到最后一起喷），没给顿帧的那一击火花按顿帧时长晚发
//            ART-D4-FIX6：火花喷出之前（游戏执行顿帧 / 没给顿帧时晚发的那 hitStop 秒）闪光面片（星芒、闪光圈、白热芯、圈里的雾和冲击纹）
//            定格在接触后 PARRY_LOOK.flash.hold 秒的样子，火花喷出那一步起接着播 —— 星芒一路亮着接上火花，一次格挡只有一次亮度跳变
//            （原来星芒 +0.07 s 先暗下去、火花 +0.15 s 又亮一下，近景闪光计数成两次：0.27 / 0.3 s 一下时 1 秒里 3 击放行读成 4）；
//            雾和冲击纹放开后按 flash.puffAfter 倍速散掉，热浪在定格那一段不出、放开后从按真实时间该在的位置淡入接着扫（见 PARRY_LOOK.flash、haze.resume）；
//            low 档不定格（flash.holdLow）；亮场景（sceneLit）星芒、闪光圈、拖尾丝、热浪减量（PARRY_LOOK.lit：定格以后正午连挡几击的闪光叠在一起，高亮超过 8%）
//   1.05 s   回收（N11 模板 1.0–1.1 s；电弧碎光、碎屑都在这之前散完）
// 「普通」和「精防」一眼分得出：精防的星芒大 30%、亮 30%、更细更利（加一层 45° 的小十字），闪光圈更大更实，火花多一半、
//   多出拖尾丝、暗火花和碎屑（暗层压在亮的盾面上，反差更硬）；护盾上精防另有一圈六角格子结晶，撑到 0.6–0.9 s（M03，ART-D4-FIX：
//   0.3 s 之后两档也分得出，不靠火花多少）；两档都不铺满屏幕（星芒 0.34 / 0.44 m）。
// 三档（设计书 D4 行）：热浪只 high；拖尾丝、碎屑 med 及以上。本档用不到的发射器不建（low 档格挡组
//   只有火花、电弧碎光、暗火花 3 个发射器，PC low / 手机 high 上限 4）；运行中切到更高档时补建（见 _tierLayers）。
// 碎屑的受光每个实例一份（ART-D4-FIX：原来是模块级共享 uniform，两个实例同时在场时后起的改掉先起的）：出场时按场景光算一个值，
//   写进自己碎屑发射器的起始颜色，着色器从粒子颜色里读回（同一个批材质，不同实例各是各的）。
// 贴图：ash_flakes（碎屑形状，dissolve.py）。要先 loadAtlasSet。
import { Mesh, PlaneGeometry, MeshBasicNodeMaterial, AdditiveBlending, DoubleSide, Vector3, Quaternion, Color, LinearSRGBColorSpace } from 'three/webgpu';
import { uniform, uv, vec2, float, abs, exp, max, mix, pow, smoothstep, color, atan, sin } from 'three/tsl';
import { VFXInstance, PRIORITY } from '../director.js';
import { RENDER_ORDER } from '../shade-core.js';
import { radialTexture } from '../textures.js';
import { atlasTexture } from '../atlas.js';
import { PALETTE } from '../palette.js';
import { withNativeRandom } from '../rng.js';
import { shockwaveMaterial, DISTORTION_MAX } from '../distortion.js';
import { burstSystem, trailSystem, additiveMaterial, premultMaterial, gradient, curveKeys, RenderMode, ConeEmitter } from './K01-quarks.js';
import { shieldOf, SHIELD_LIGHT_COLOR, sceneLit } from './M03-shield.js';
import {
	PARRY, parryGrade, parryLayerOn, flashGain, flashRingFade, flashRingRadius, INK_LIGHT_RANGE, encodeInkLight, decodeInkLight
} from './shield-core.js';

export { PARRY, parryGrade, parryLayerOn, flashGain, flashRingFade, flashRingRadius, INK_LIGHT_RANGE, encodeInkLight, decodeInkLight };

/** 粒子颜色在着色器里怎么从显示值解码成线性（和 particle-shade.js displayToLinear 同一个判断）：'linear' | 'fast' | 'srgb'。 */
export function inkLightMode( director ) {

	if ( director.renderer && director.renderer.outputColorSpace === LinearSRGBColorSpace ) return 'linear';
	return director.batch && director.batch.profile && director.batch.profile.fastColorDecode ? 'fast' : 'srgb';

}

const ARC = PALETTE.arcane;
const AXIS_Z = new Vector3( 0, 0, 1 );
const ZERO_DT = Object.freeze( { h: 0, core: 0, sparks: 0, ambient: 0 } );
const HI = new Color( ARC.core ).lerp( new Color( ARC.main ), 0.4 ).getHex(); // hi 槽（palette.js：core 与 main 按 0.4 混）
const lin = ( hex, k = 1 ) => {

	const c = new Color( hex );
	return [ c.r * k, c.g * k, c.b * k ];

};

/**
 * 画法参数（看图定）：
 *   flash    闪光面片：tilt 星芒倾角、aa 边缘柔化、cross 精防多出的 45° 小十字（相对主星芒的大小）、ringW 闪光圈宽、
 *            glow 白热芯（半径、亮度）、toCam 往相机挪多少米（盖在盾面上，不被盾的网格线切）；
 *            闪光圈不再是一条规整的细圆（ART-D4-FIX：像界面上的圈）：wobble 半径按角度起伏的幅度、haze 圈里一层很快散掉的雾、
 *            rays 几道放射的冲击纹 —— 读成一团有体积、不规则的能量爆开；
 *            hold（ART-D4-FIX6）：火花还没喷出来之前，闪光面片的包络时间停在这里（秒，接触后），火花喷出那一步起接着走。
 *            0.017 = 60 Hz 一步多一点：游戏不执行顿帧时火花接触后下一步就喷，包络和原来一模一样；执行顿帧时星芒、闪光圈、白热芯停在刚亮到顶的样子，
 *            和火花一起冻、一起放开。圈里的雾和冲击纹也停着（定格时它们照原样散掉的话，星芒周围一圈先暗下去，火花喷出来又亮一下，
 *            还是两次跳变），放开后按 puffAfter 倍速散（这两样本来就是「火花喷出来时已经散掉」的，ART-D4-FIX 近景 overdraw：
 *            照原速散的话，近景刚喷出的火花叠在雾上，high 档场景 overdraw 5 层、超上限）。
 *            热浪不定格：定格那一段幅度给 0（不出），波前照真实时间走，放开后 haze.resume 秒淡入 —— 淡入完以后和原来一模一样
 *            （定格时照原样扫，扭曲把盾面六角线、地面格线推来推去，近景多数一次闪光；定格时停在小圈上、放开后接着扫，刚喷出的火花叠在环带上，
 *            overdraw 超上限）。holdLow：low 档定不定格（false：low 档火花约三成、没有拖尾丝和热浪，不定格时实测每击也只有一次跳变；
 *            定格的话星芒压在刚喷出的火花上，low 档场景 overdraw 3 层、超过上限 2）
 *   lit      亮场景减量（ART-D4-FIX6，× sceneLit）：star 星芒亮度、ring 闪光圈不透明度、strands 拖尾丝颗数、haze 热浪幅度各去掉几成。
 *            闪光定格以后，正午连挡（0.1 s 一下）前 3 击的星芒、闪光圈、拖尾丝叠在亮背景上，高亮 8.4% → 10.5%；减量后种子 1 / 2 / 3 读 7.8% 上下。
 *            拖尾丝去掉 5 成时种子 1 读 8.2%，去掉 7 成；星芒、闪光圈各去 3.5 成（正午的精防星芒仍比普通档亮）。
 *            haze 热浪幅度去 3 成：正午间隔 0.25 / 0.27 s 种子 2 最后一击，热浪环扫过亮的地面格线，近景下半屏一块视野暗一下又亮一下，
 *            一击读成两次跳变（逐帧重放：去掉热浪就没有；幅度去 3 成后正午 24 种节奏 × 种子每击都只一次）。暗场不变
 *   arcs     电弧碎光：沿盾面滑开、慢慢熄灭的碎亮点（两档都有，撑住 0.3–1.0 s 这一段，暗场里不会一下子空掉）
 *   寿命都按「1.05 s 内散完」定：sparks 层在自己和后面两次格挡的顿帧里各冻 6 步（85 ms 按整步走 = 0.1 s；0.4 s 一下），
 *            碎屑 0.033 + 0.1 + 0.7 + 0.2 ≈ 1.03 s
 *            （第 3 版碎屑 0.92 s 时实测拖到 1.1 s 才回收；第 4 版 0.75 s 实测 1.083 s，改 0.7 s）
 *   inkSparks / debris   暗火花、碎屑：after = 比火花晚几秒发（sparks 时钟）；碎屑 bounce 落地反弹（XSXB 0.32）
 *   haze     热浪环：size（直径，米）、life、thickness、amp（DISTORTION_MAX 的几成）。返修：0.75 / 0.33 s / 1.3 m 时看不出 →
 *            满幅、0.42 s、1.7 m，环一路扫过盾面的六角线和地面格线（线被推弯才读得出扭曲）。share：同时在场的几圈分摊幅度时
 *            每圈的份额权重 = 淡入（头 share[0] 秒）× 淡出（最后 share[1] 成寿命），份额 = 1 / max(1, 权重和)（ART-D4-FIX4；
 *            权重是平滑的，新一圈进来、老一圈散掉时幅度不跳）。resume（ART-D4-FIX6）：顿帧放开后热浪淡入的时长（秒；没顿帧时照原来 0.03 s 淡入）。
 *            0.03 s 时正午间隔 0.25 s 种子 2 第 6 击放开后 +0.03 s 近景一块视野暗一下又亮一下（圈里的雾 3 倍速散 + 热浪一下子扭起来），多数一次
 *   stopRest 顿帧不续上（ART-D4-FIX5）：上一次给了顿帧的那一击，顿帧结束后这么多秒以内再来的一击不给顿帧建议值（连挡 0.1 s 一下时
 *            一串顿帧连成 0.3 s 的冻结，火花时钟冻到最后一起喷，近景多数一次闪光；常规节奏 0.4 s 一下不受影响）；
 *            这一击自己的火花这几样照样按 sparks 时钟晚 hitStop 秒发（星芒先亮、火花随后，和常规节奏一个样）。
 *            ART-D4-FIX6：0.2 → 0.15 s。原来 0.25 s 一下时顿帧结束后只空 0.165 s，落在 0.2 s 以内，放行的几击顿帧一击有一击没有（实测 85 / 0 / 85 ms）；
 *            现在隔 ≥ hitStop + 0.15 s（精防 0.235 s、普通 0.215 s）的每一击都给；连挡 0.1 s 一下时第 3 击离第 1 击的顿帧结束只有 0.115 s，
 *            仍不给（只有第 1 击冻）；0.15 / 0.2 s 一下隔一击给一次（顿帧之间至少空 0.15 s）
 *            ART-D4-P2：间隔（离上一个放行的一击）不到 hitStop + stopRest 时顿帧压进间隔 = min(hitStop, 间隔 − stopRest)，不再给 0
 *            （0.22 s 一下原来 85 / 0 / 85 ms，现在 85 / 70 / 70 ms；0.24 s 一下 85 / 83 / 83 ms）：照这个节奏，顿帧结束到下一击仍空 stopRest 秒。
 *            间隔 ≤ stopRest 给 0（连挡 0.1 s、0.15 s 一下只冻第一击，后面放行的几击火花照旧晚 hitStop 秒发）；0.2 s 一下 85 / 50 / 50 ms
 */
export const PARRY_LOOK = Object.freeze( {
	flash: { tilt: 0.38, aa: 0.03, cross: 0.55, ringW: 0.06, glow: [ 0.07, 0.6 ], toCam: 0.12, wobble: 0.1, haze: 0.42, rays: 0.55, hold: 0.017, puffAfter: 3, holdLow: false },
	lit: { star: 0.35, ring: 0.35, strands: 0.7, haze: 0.3 },
	sparks: { width: [ 0.008, 0.016 ], stretch: 0.024, gravity: 3.2, radius: 0.09 },
	arcs: { life: [ 0.3, 0.65 ], speed: [ 0.5, 2.0 ], size: [ 0.02, 0.045 ], damp: 2.8 },
	strands: { life: [ 0.28, 0.5 ], speed: [ 3.2, 6.2 ], width: 0.016, seconds: 0.2, cone: 0.84, damp: 3.2, gravity: 2.4, hdr: 2.2 },
	inkSparks: { life: [ 0.14, 0.34 ], speed: [ 1.6, 5.5 ], width: [ 0.012, 0.022 ], after: 0.05 },
	debris: { life: [ 0.5, 0.7 ], size: [ 0.025, 0.05 ], speed: [ 1.2, 4.8 ], gravity: 9.8, bounce: 0.32, after: 0.033 },
	haze: { size: 1.7, life: 0.42, thickness: 0.22, amp: 1.0, share: Object.freeze( [ 0.03, 0.2 ] ), resume: 0.1 },
	stopRest: 0.15
} );

const L = PARRY_LOOK;

/**
 * 火花、电弧碎光、暗火花、拖尾丝、碎屑的锥形发射器只用外圈（quarks ConeEmitter：出生半径 r = √U[1 − thickness, 1]，飞出角 = angle × r）：
 * 外圈出生、斜着往外喷，读成一圈放射的火花；不再有一批顺着法线直冲镜头、在屏幕上一直叠在接触点上的（ART-D4-FIX：近景 overdraw
 * 原来火花一组在接触点叠到 20 层）。0.6 = 出生半径 0.63–1 倍、飞出角是锥角的 0.63–1 倍。
 */
const SPRAY = 0.6;

/** 层清单（E8，接触帧 = 0）。精防独有的层（strands / inkSparks / debris / haze）普通档不出；hdr > 4 的只有星芒（0.11–0.135 s，瞬时）。
 * 暗层（smoke 角色：火、金属碰撞要有暗层）是精防的暗火花（深紫黑细针，预乘），比火花晚 0.05 s（sparks 时钟）。 */
export const PARRY_LAYER_LIST = Object.freeze( [
	{ id: 'flash', role: 'flash', start: 0, life: PARRY.grades.perfect.star.life * 1.75, blend: 'additive', hdr: PARRY.grades.perfect.star.hdr, parts: 'flash' },
	{ id: 'light', role: 'light', start: 0, life: 0.21, blend: 'none', hdr: 0 },
	{ id: 'sparks', role: 'sparks', start: 0, life: 0.25, blend: 'additive', hdr: 3, parts: [ 'sparks', 'strands' ] },
	{ id: 'arcs', role: 'body', start: 0.01, life: L.arcs.life[ 1 ], blend: 'additive', hdr: 2.4, parts: 'arcs' },
	{ id: 'inkSparks', role: 'smoke', start: L.inkSparks.after, life: L.inkSparks.life[ 1 ], blend: 'premult', hdr: 0.1, parts: 'inkSparks' },
	{ id: 'debris', role: 'core', start: 0.02, life: L.debris.life[ 1 ], blend: 'premult', hdr: 1.2, parts: 'debris' },
	{ id: 'haze', role: 'distortion', start: 0, life: L.haze.life, blend: 'none', hdr: 0, parts: 'haze' }
] );

/** 细芒四角星：(|x|^k + |y|^k)^(1/k) < size，k = 0.42 比 M11 的星形（k = 0.5）芒更细、腰更收（精防要「利」，第 5 版 k = 0.5 时芯糊成一块方的亮斑）。 */
function thinStar( p, size, aa ) {

	const k = 0.42;
	const d = pow( pow( abs( p.x ).add( 1e-5 ), k ).add( pow( abs( p.y ).add( 1e-5 ), k ) ), 1 / k );
	return float( 1 ).sub( smoothstep( size.sub( aa ), size, d ) );

}

/**
 * 闪光面片材质（加法）：星芒（精防多一层 45° 小十字）+ 不规则的闪光圈（半径、粗细、亮度沿圈起伏，不断开）+ 圈里一层雾和几道放射纹 + 白热芯。
 * U：star（芒尖，面片半边长 = 1）、starGain、cross、ringR、ringW、ringA、glow、phase（每个实例不同，圈的起伏不重样）。
 */
function flashMaterial( U ) {

	const F = L.flash;
	const m = new MeshBasicNodeMaterial( { transparent: true, depthWrite: false, blending: AdditiveBlending, side: DoubleSide } );
	const p = uv().mul( 2 ).sub( 1 );
	const rot = ( a ) => vec2( p.x.mul( Math.cos( a ) ).add( p.y.mul( Math.sin( a ) ) ), p.y.mul( Math.cos( a ) ).sub( p.x.mul( Math.sin( a ) ) ) );
	const q = rot( F.tilt ), q2 = rot( F.tilt + Math.PI / 4 );
	const on = smoothstep( 0.01, 0.03, U.star );
	const star = thinStar( q, U.star, float( F.aa ) ).mul( on );
	const hot = thinStar( q, U.star.mul( 0.3 ), float( F.aa ) ).mul( on );
	const cross = thinStar( q2, U.star.mul( U.cross ), float( F.aa ) ).mul( on ).mul( smoothstep( 0.01, 0.05, U.cross ) );
	const r = p.length();
	const ang = atan( p.y, p.x ), ph = U.phase;
	// 圈的半径按角度起伏（几个不等频的正弦叠加）、粗细也起伏；亮度沿圈一段强一段弱，但最暗也有 45%（是一道冲击，不是一串珠子）
	const wob = sin( ang.mul( 5 ).add( ph ) ).mul( 0.5 ).add( sin( ang.mul( 9 ).sub( ph.mul( 1.7 ) ) ).mul( 0.3 ) ).add( sin( ang.mul( 17 ).add( ph.mul( 2.3 ) ) ).mul( 0.2 ) );
	const rr = U.ringR.mul( wob.mul( F.wobble ).add( 1 ) );
	const wv = U.ringW.mul( sin( ang.mul( 3 ).add( ph.mul( 0.7 ) ) ).mul( 0.45 ).add( 1 ) );
	const x = r.sub( rr ).div( wv );
	const arcs = smoothstep( - 0.4, 0.7, sin( ang.mul( 4 ).add( ph.mul( 1.3 ) ).add( wob.mul( 1.5 ) ) ) ).mul( 0.55 ).add( 0.45 );
	const inQuad = float( 1 ).sub( smoothstep( 0.92, 1.0, r ) );
	const band = exp( x.mul( x ).negate() ).mul( U.ringA ).mul( arcs ).mul( inQuad );
	// 圈里一层雾（体积感）和几道放射的冲击纹（从圈内往外收）：都跟着 puff（白热芯同一条 e^(−t/0.05)）的平方走，只在接触后头 ~60 ms，
	// 顿帧放开、火花喷出来时已经散掉 —— 火花不叠在一片还亮着的雾上（ART-D4-FIX 近景 overdraw）。ART-D4-FIX6 起 puff 单独一个 uniform：
	// 定格时和白热芯一起停着，放开后按 flash.puffAfter 倍速散
	const puff = U.puff;
	const haze = exp( r.div( rr.add( 0.02 ) ).pow( 2 ).mul( - 2.2 ) ).mul( puff.mul( puff ) ).mul( F.haze ).mul( inQuad );
	const rays = pow( sin( ang.mul( 11 ).add( ph.mul( 3 ) ) ).mul( 0.5 ).add( 0.5 ), 8 ).mul( smoothstep( rr.mul( 0.3 ), rr.mul( 0.9 ), r ) )
		.mul( float( 1 ).sub( smoothstep( rr.mul( 0.95 ), rr.mul( 1.12 ), r ) ) ).mul( puff ).mul( U.ringA ).mul( F.rays ).mul( inQuad );
	const ring = band.add( rays );
	const glow = exp( r.div( F.glow[ 0 ] ).pow( 2 ).negate() ).mul( U.glow );
	const s = max( star, cross.mul( 0.8 ) );
	// 芒身亮度只给芯的一半：芯是白热的一点，芒是品红的细刺（全按芯的亮度给时整颗星在色调映射后一片白）
	const rgb = mix( color( ARC.main ).mul( 0.5 ), color( ARC.core ), max( hot, cross.mul( 0.5 ) ) ).mul( s.mul( U.starGain ) )
		.add( mix( color( ARC.main ), color( HI ), exp( x.mul( x ).mul( - 3 ) ) ).mul( ring.mul( 1.5 ) ) )
		.add( color( ARC.main ).mul( haze.mul( 0.8 ) ) )
		.add( color( HI ).mul( glow ) );
	const a = max( max( max( s.mul( U.starGain.min( 1 ) ), ring ), glow.min( 1 ) ), haze.mul( 0.6 ) );
	m.colorNode = rgb;
	m.opacityNode = a;
	m.maskNode = rgb.r.add( rgb.b ).greaterThan( 0.02 );
	m.name = 'vfx:parry:flash';
	return m;

}

// 暗火花（预乘）：深紫黑的细针，压在亮火花后面
function inkSparkNode( { age, a } ) {

	const alpha = a.mul( 0.85 ).mul( float( 1 ).sub( smoothstep( 0.6, 1, age ) ) );
	return { rgb: color( 0x12081c ).mul( alpha ), a: alpha };

}

// 碎屑（预乘）：ash_flakes 的形状，暗紫金属碎片，刚崩出来时边缘一圈品红余热；受光从粒子颜色读（这个实例出场时写进发射器起始颜色，
// 见 ParryInstance.start，每个实例一份）
function debrisNode( { age, tex, a, color: pc } ) {

	const lit = pc.r.mul( INK_LIGHT_RANGE ).mul( tex.b.mul( 0.6 ).add( 0.4 ) ).mul( tex.g.mul( 0.5 ).add( 0.5 ) );
	const base = color( 0x3a3048 ).mul( lit.mul( 1.8 ).add( 0.08 ) );
	const heat = float( 1 ).sub( smoothstep( 0, 0.35, age ) ).mul( tex.r );
	const glow = mix( color( HI ), color( ARC.main ), smoothstep( 0, 0.15, age ) ).mul( heat.mul( 1.5 ) );
	return { rgb: base.add( glow ).mul( a ), a };

}

const SPARK_RAMP = Object.freeze( [ [ 0, ARC.core ], [ 0.25, HI ], [ 0.6, ARC.main ], [ 1, ARC.accent ] ] );

/**
 * 每个 Director 上正在播的热浪环：实例 → 份额权重（ART-D4-FIX4）。同时在场的几圈按权重和分摊幅度。
 * 实例在自己的 update 里登记 / 注销、回池（onHide）时注销；别的实例这一步还没更新时读到的是它上一步的权重（差一步，确定性不受影响）。
 */
const HAZES = new WeakMap();

/**
 * 每个 Director 上一个放行了闪光的那一击：{ hit 接触时刻, end 它的顿帧结束时刻 }（模拟时间；ART-D4-FIX5 顿帧不续上，ART-D4-P2 改按放行的两击间隔压顿帧）。Director reset（重放、seek）时清掉
 * （和它的闪光限流器一起归零：seek 回来重放同一段，第一击照样有顿帧，确定性不受影响）；时间倒回也作废。
 */
const STOPS = new WeakMap();
const STOPS_HOOKED = new WeakSet();

function lastStop( d ) {

	if ( ! STOPS_HOOKED.has( d ) ) {

		STOPS_HOOKED.add( d );
		d.on( 'reset', () => STOPS.delete( d ) );

	}

	return STOPS.get( d );

}

function hazeShares( director ) {

	let m = HAZES.get( director );
	if ( ! m ) HAZES.set( director, m = new Map() );
	return m;

}

const _dir = new Vector3(), _n = new Vector3(), _ref = new Vector3(), _toCam = new Vector3(), _up = new Vector3( 0, 1, 0 );

export class ParryInstance extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		// 闪光面片：每个实例自己的几何（dispose 时一起释放）
		this.FU = {
			star: uniform( 0 ), starGain: uniform( 0 ), cross: uniform( 0 ), ringR: uniform( 0 ), ringW: uniform( L.flash.ringW ), ringA: uniform( 0 ), glow: uniform( 0 ),
			phase: uniform( 0 ), puff: uniform( 0 )
		};
		this.flashMesh = this.addMesh( new Mesh( new PlaneGeometry( 2, 2 ), flashMaterial( this.FU ) ), 1 );
		this.flashMesh.renderOrder = RENDER_ORDER.flash;
		const G = PARRY.grades.perfect, SP = L.sparks;
		const dot = radialTexture( { size: 16, power: 1.0 } );
		this.sparks = this.addSystem( burstSystem( {
			material: additiveMaterial( dot, { emissive: 0.8 } ),
			life: G.life, speed: G.speed, startSize: SP.width, shape: new ConeEmitter( { radius: SP.radius, thickness: SPRAY, angle: 1.05 } ),
			renderMode: RenderMode.StretchedBillBoard, streak: { seconds: SP.stretch },
			// 出生透明：顿帧冻住的那几帧看不到一团刺，放开后才淡入
			color: gradient( [ [ 0, 1, 1, 1, 0 ], [ 0.1, 1, 1, 1, 1 ], [ 0.7, 1, 1, 1, 1 ], [ 1, 1, 1, 1, 0 ] ] ),
			// 出生时短、细（拖影长 ∝ 宽）：拖影不往出生点后面倒拉一截，105 根不在接触点上叠成一团（ART-D4-FIX 近景 overdraw）
			size: curveKeys( [ [ 0, 0.12 ], [ 0.28, 1 ], [ 0.6, 0.8 ], [ 1, 0.25 ] ] ),
			shade: { ramp: SPARK_RAMP, hdr: [ [ 0, 3 ], [ 1, 1.2 ] ] },
			force: [ 0, - 1, 0, SP.gravity ], damp: G.damp, renderOrder: RENDER_ORDER.sparks
		} ), { layer: 'sparks', baseBurst: G.sparks } );
		const A = L.arcs;
		this.arcs = this.addSystem( burstSystem( {
			material: additiveMaterial( dot, { emissive: 0.8 } ),
			life: A.life, speed: A.speed, startSize: A.size, shape: new ConeEmitter( { radius: 0.08, thickness: SPRAY, angle: 1.35 } ),
			color: gradient( [ [ 0, 1, 1, 1, 0 ], [ 0.06, 1, 1, 1, 1 ], [ 0.75, 1, 1, 1, 0.8 ], [ 1, 1, 1, 1, 0 ] ] ),
			size: curveKeys( [ [ 0, 0.45 ], [ 0.12, 1 ], [ 0.5, 0.7 ], [ 1, 0.2 ] ] ),
			shade: { shape: 'spark', ramp: [ [ 0, HI ], [ 0.35, ARC.main ], [ 1, ARC.accent ] ], hdr: [ [ 0, 2.4 ], [ 0.4, 1.3 ], [ 1, 0.4 ] ] },
			force: [ 0, - 1, 0, 0.8 ], damp: A.damp, turbulence: { scale: 0.6, strength: 1.4, timeScale: 1.2, seed: 71 }, renderOrder: RENDER_ORDER.sparks
		} ), { layer: 'sparks', baseBurst: G.arcs } );
		const IS = L.inkSparks;
		this.inkSparks = this.addSystem( burstSystem( {
			material: premultMaterial( radialTexture( { size: 16, power: 0.8, premultiplied: true } ), { emissive: 0 } ),
			life: IS.life, speed: IS.speed, startSize: IS.width, shape: new ConeEmitter( { radius: 0.05, thickness: SPRAY, angle: 0.95 } ),
			renderMode: RenderMode.StretchedBillBoard, streak: { seconds: 0.04 },
			color: gradient( [ [ 0, 1, 1, 1, 0 ], [ 0.1, 1, 1, 1, 1 ], [ 1, 1, 1, 1, 1 ] ] ),
			size: curveKeys( [ [ 0, 0.12 ], [ 0.3, 1 ], [ 1, 0.4 ] ] ), // 同火花：出生时短、细，不在出生点上叠成一团
			shade: { shape: 'spark', node: inkSparkNode }, force: [ 0, - 1, 0, 2.5 ], damp: 6, renderOrder: RENDER_ORDER.sparks - 1
		} ), { layer: 'sparks', baseBurst: G.inkSparks } );
		// 拖尾丝、碎屑：按加载时的档位建（low 档不建，见 _tierLayers）
		this.strands = null;
		this.debris = null;
		this._tierLayers( director.tier );
		// 热浪折射环（high）：扰动网格，自己一份平面几何；片元只在环带里（maskNode）
		const H = L.haze;
		this.wave = shockwaveMaterial( { thickness: H.thickness } );
		const wq = uv().mul( 2 ).sub( 1 ), wr = wq.length();
		const wring = float( 1 ).sub( smoothstep( 0, H.thickness, abs( wr.sub( this.wave.uniforms.progress ) ) ) ).mul( float( 1 ).sub( smoothstep( 0.92, 1, wr ) ) );
		this.wave.material.maskNode = wring.mul( this.wave.uniforms.amp ).greaterThan( 1e-5 );
		this.haze = this.addDistortion( new Mesh( new PlaneGeometry( 1, 1 ), this.wave.material ) );
		this.point = new Vector3();
		this.normal = new Vector3();
		this.out = new Vector3();
		this.lightPos = new Vector3();
		this._q = new Quaternion();
		this.inkLight = 0.3; // 碎屑受光（每个实例一份，start 时按场景光写；名字沿用当初墨烟、碎屑共用时的）
		this.lit = 0; // 场景亮度 0..1（start 时按场景光写，ART-D4-FIX6）
		this.tb = - 1;
		this.holdOn = true;

	}

	/**
	 * 按档建精防的可选层（拖尾丝、碎屑）：本档用不到的发射器不建（预算按实例结构数发射器：low 档只有火花、电弧碎光、暗火花 3 个）。
	 * 运行中切到更高档时 onTier 补建（在 withNativeRandom 里建，不吃特效随机流；补建的批第一次画时才编译着色器，切档那一下可能卡一帧）；
	 * 降档不拆（只是不发）。像贴图一样按加载档定的还有：low 档加载的 128 小图（atlas.js）。
	 */
	_tierLayers( tier ) {

		const T = L.strands, D = L.debris, G = PARRY.grades.perfect;
		if ( ! this.strands && parryLayerOn( 'strands', tier ) ) {

			this.strands = this.addSystem( trailSystem( {
				burst: true, duration: 3, life: T.life, speed: T.speed, startSize: T.width, length: { seconds: T.seconds },
				width: [ [ 0, 1 ], [ 1, 0 ] ], alpha: [ [ 0, 1 ], [ 1, 0 ] ],
				shape: new ConeEmitter( { radius: 0.03, thickness: SPRAY, angle: T.cone } ), material: additiveMaterial( null, { emissive: 0.9 } ),
				tint: [ ...lin( HI, T.hdr ), 1 ],
				color: gradient( [ [ 0, 1, 1, 1, 0 ], [ 0.05, 1, 1, 1, 1 ], [ 0.55, 0.85, 0.55, 0.95, 0.9 ], [ 1, 0.5, 0.2, 0.7, 0 ] ] ),
				force: [ 0, - 1, 0, T.gravity ], damp: T.damp, renderOrder: RENDER_ORDER.sparks
			} ), { layer: 'sparks', baseBurst: G.strands } );

		}

		if ( ! this.debris && parryLayerOn( 'debris', tier ) ) {

			this.debris = this.addSystem( burstSystem( {
				material: premultMaterial( atlasTexture( 'ash_flakes' ), { emissive: 0.3 } ),
				life: D.life, speed: D.speed, startSize: D.size, shape: new ConeEmitter( { radius: 0.06, thickness: SPRAY, angle: 1.1 } ),
				rotation: [ 0, Math.PI * 2 ], spin: [ - 14, 14 ],
				color: gradient( [ [ 0, 1, 1, 1, 0 ], [ 0.04, 1, 1, 1, 1 ], [ 0.85, 1, 1, 1, 1 ], [ 1, 1, 1, 1, 0 ] ] ),
				size: curveKeys( [ [ 0, 0.35 ], [ 0.08, 1 ], [ 0.8, 1 ], [ 1, 0.5 ] ] ),
				shade: { tiles: { cols: 4, rows: 4, random: true, loops: 0 }, node: debrisNode },
				force: [ 0, - 1, 0, D.gravity ], damp: 1.2, renderOrder: RENDER_ORDER.sparks - 2
			} ), { layer: 'sparks', baseBurst: G.debris, onFloor: { bounce: D.bounce, friction: 0.55 } } );

		}

	}

	/**
	 * params：
	 *   shield     护盾句柄（M03 shieldDef 的 spawn 返回值）或实例：接触点投到它的椭球面上，波纹放进它的受击环形缓冲
	 *   point      接触点（世界坐标；有 shield 时会投到盾面上）
	 *   dir        来袭方向（攻击者 → 接触点，单位向量；火花朝反射方向偏）
	 *   normal     没有护盾时的接触面法线（缺省 = −dir）
	 *   grade      'normal' | 'perfect'
	 *   index      第几下（原样带进 hit 事件）
	 */
	start( p ) {

		const d = this.director, S = this.scale;
		this.grade = parryGrade( p.grade );
		const G = this.G = PARRY.grades[ this.grade ];
		this.t = 0;
		this.tb = - 1; // 火花喷出那一步的 core 时刻（< 0 = 还没喷；闪光面片定格用，ART-D4-FIX6）
		this.holdOn = d.tier !== 'low' || L.flash.holdLow; // 出场时的档定（运行中换档不改这一击）
		this.flash = d.requestFlash( 1 );
		_dir.set( p.dir ? p.dir.x : 1, p.dir ? p.dir.y : 0, p.dir ? p.dir.z : 0 ).normalize();
		const sh = shieldOf( p.shield );
		this.hit = null;
		if ( sh ) this.hit = sh.impact( { point: p.point, grade: this.grade, flash: this.flash } );
		if ( this.hit ) {

			this.point.copy( this.hit.point );
			this.normal.copy( this.hit.normal );
			this.ringSlot = this.hit.slot;

		} else {

			this.point.copy( p.point );
			if ( p.normal ) this.normal.copy( p.normal ).normalize();
			else this.normal.copy( _dir ).negate();
			this.ringSlot = - 1;

		}

		// 火花往哪喷：法线和反射方向之间，略往上
		_ref.copy( _dir ).reflect( this.normal );
		this.out.copy( this.normal ).multiplyScalar( 0.6 ).addScaledVector( _ref, 0.4 ).addScaledVector( _up, 0.15 ).normalize();
		// 震屏、顿帧建议值（ART-D4-FIX5；审查实测正午连挡近景闪光 4 次/秒）：
		//   - 闪光被 Director 限流掉的那一击（1 秒里第 4 击起）两样都给 0：连挡时 6 击的 trauma 叠到 0.7，地平线、木桩跟着 12 Hz 抖；
		//   - 放行的那几击顿帧也不一击接一击续上（PARRY_LOOK.stopRest）：0.1 s 一下、每下 85 ms 的顿帧连成 0.3 s 的冻结，
		//     火花时钟冻到最后，前几击的火花攒到一起喷，近景多数一次闪光。
		// 两种情况都照发 hit 事件（游戏照样知道挨了一下）
		//   - ART-D4-P2：离上一个放行的一击不到 hitStop + stopRest 秒时，顿帧压进间隔（min(hitStop, 间隔 − stopRest)），不再直接给 0 ——
		//     原来按「上一次顿帧结束后 stopRest 秒以内」判，0.22 s 一下读 85 / 0 / 85 ms、0.24 s 一下 85 / 85 / 0 ms（一击有一击没有）；
		//     现在按放行的两击之间的间隔判，同一节奏放行的每一击顿帧一样长；间隔 ≤ stopRest（连挡 0.1 s、0.15 s 一下）照旧给 0
		const go = this.flash > 0, now = d.time, prev = lastStop( d );
		const fresh = ! prev || now + 1e-9 < prev.hit; // 第一击，或时间倒回（重放）
		const room = fresh ? G.hitStop : Math.min( G.hitStop, now - prev.hit - L.stopRest );
		const stop = go && room > 1e-9 ? room : 0;
		if ( go ) STOPS.set( d, { hit: now, end: now + stop } );
		// 放行了、但顿帧没续上的那一击：火花这几样按 sparks 时钟晚 hitStop 秒发（像自己顿了一下：星芒先亮、火花随后喷，和常规节奏一个样，
		// 不和星芒叠在同一刻；也不冻别的格挡的火花）
		this.burstAfter = go && stop === 0 ? G.hitStop : 0;
		this.tw = 0;
		d.emitHit( this, { point: this.point, power: G.power, index: p.index ?? 0, role: this.grade === 'perfect' ? 'perfect' : 'block', dir: _dir, shake: go ? G.shake : 0, hitStop: stop } );

		const q = this._q.setFromUnitVectors( AXIS_Z, this.out );
		const tier = d.tier;
		const place = ( e, along = 0.02 ) => {

			e.ps.emitter.position.copy( this.point ).addScaledVector( this.normal, along * S );
			e.ps.emitter.quaternion.copy( q );

		};

		place( this.sparks );
		place( this.arcs, 0.03 );
		this.strandsOn = G.strands > 0 && !! this.strands && parryLayerOn( 'strands', tier );
		if ( this.strandsOn ) place( this.strands, 0.04 );
		if ( G.inkSparks > 0 ) place( this.inkSparks, 0.03 );
		this.debrisOn = G.debris > 0 && !! this.debris && parryLayerOn( 'debris', tier );
		if ( this.debrisOn ) place( this.debris, 0.05 );
		this.burst = false; // sparks 层的几样等 sparks 时钟走起来再发（见 _burst）

		// 碎屑受光：按场景环境光算这个实例自己的值，写进自己发射器的起始颜色（着色器从粒子颜色读回，不碰别的实例）
		const amb = d.ambientLight( 0.5 );
		this.inkLight = amb.lum === null ? 0.3 : Math.min( 1.1, Math.max( 0.12, amb.lum * 1.4 ) );
		this.lit = sceneLit( amb.lum ); // 亮场景 0..1（M03 同一个判法）：星芒、闪光圈、拖尾丝按 PARRY_LOOK.lit 减量（ART-D4-FIX6）
		const enc = encodeInkLight( this.inkLight, inkLightMode( d ) );
		if ( this.debris ) this.debris.ps.startColor.color.set( enc, enc, enc, 1 );

		// 闪光面片与热浪：朝相机，往相机挪一点
		_toCam.subVectors( d.camera.position, this.point ).normalize();
		const F = L.flash;
		this.flashMesh.position.copy( this.point ).addScaledVector( this.normal, 0.03 * S ).addScaledVector( _toCam, F.toCam * S );
		this.extent = Math.max( G.star.size, G.ring.size * ( 1 + F.wobble ) ) * 1.12 * S;
		this.flashMesh.scale.setScalar( this.extent );
		this.flashMesh.visible = this.flash > 0;
		this.FU.cross.value = this.grade === 'perfect' ? F.cross : 0;
		this.FU.phase.value = ( this.spawnIndex * 2.39996323 ) % ( Math.PI * 2 ); // 每次格挡圈的起伏不重样（不吃随机流）
		// 热浪只跟放行了闪光的那几击（ART-D4-FIX3）：连挡时 1 秒里第 4 击起闪光被 Director 限流掉，热浪也不出 ——
		// 6 圈满幅的扰动同时扫过盾面时，整个盾被扭成一团，6 道波纹分不开；正常节奏（0.4 s 一下）每击都放行，不受影响
		this.hazeOn = G.haze && parryLayerOn( 'haze', tier ) && this.flash > 0;
		this.haze.position.copy( this.point ).addScaledVector( _toCam, 0.05 * S );
		this.haze.scale.setScalar( L.haze.size * S );
		this.showDistortion( this.haze, false );
		if ( this.flash > 0 ) {

			// 命中光放在盾面外 0.3 m、偏紫：照亮接触点周围的盾脚与地面，木桩只沾一点淡紫（原来 0.1 m、纯品红，木桩被染成一片红）
			this.lightPos.copy( this.point ).addScaledVector( this.normal, 0.3 * S ).addScaledVector( _toCam, 0.12 * S );
			d.light( { position: this.lightPos, color: SHIELD_LIGHT_COLOR, intensity: G.light.intensity * this.flash * S * S, distance: G.light.distance * S,
				env: { attack: 0.01, hold: 0.025, release: G.light.release, releaseEase: 'outQuad' } } );

		}

		this.update( ZERO_DT );

	}

	/**
	 * sparks 层的火花、电弧碎光、拖尾丝、暗火花、碎屑：在 sparks 时钟第一次走动的那一步发出。游戏执行顿帧时（Director.setHitStop），
	 * 顿帧结束那一步才发 —— 不在接触点上冻着一把叠在一起的刺（第 3 版 overdraw：顿帧 5 帧里 105 根火花全叠在出生点，拆分读数 3.8 层）；
	 * 游戏不执行顿帧时就是接触后的下一步。配方自己不计顿帧的时长、不冻自己的画面，只看 Director 给的分层时钟。
	 */
	_burst() {

		const G = this.G, fk = this.flash;
		this.burst = true;
		// 火花、电弧碎光、拖尾丝（亮层）的颗数乘这一击放行的闪光系数（ART-D4-FIX5）：Director 限流掉的那几击（1 秒里第 4 击起）不再喷一把亮的 ——
		// 快节奏连挡（0.15–0.2 s 一下）时这几击的火花各自隔开，近景闪光计各数一次（审查实测 4 次/秒）；减闪模式下跟着降到 0.15。
		// 暗火花、碎屑是暗层，照出（被限流的那一击仍有暗的碎片崩开、盾面波纹照走，读得出挨了一下）
		this.fire( this.sparks, G.sparks / PARRY.grades.perfect.sparks * fk );
		this.fire( this.arcs, G.arcs / PARRY.grades.perfect.arcs * fk );
		if ( this.strandsOn ) this.fire( this.strands, fk * ( 1 - L.lit.strands * this.lit ) );
		this.ts = 0; // sparks 时钟：暗火花、碎屑按 PARRY_LOOK 的 after 晚几步发（火花出生点那一小块最密的几帧错开）
		this.late = { inkSparks: G.inkSparks > 0, debris: this.debrisOn };

	}

	update( dt ) {

		const t = this.t += dt.core;
		const G = this.G, F = this.FU, d = this.director, S = this.scale;
		if ( ! this.burst && dt.sparks > 0 && ( this.tw += dt.sparks ) >= this.burstAfter - 1e-9 ) this._burst();
		else if ( this.burst ) {

			this.ts += dt.sparks;
			if ( this.late.inkSparks && this.ts >= L.inkSparks.after ) {

				this.late.inkSparks = false;
				this.fire( this.inkSparks );

			}

			if ( this.late.debris && this.ts >= L.debris.after ) {

				this.late.debris = false;
				this.fire( this.debris );

			}

		}
		// 星芒与闪光圈（XSXB 包络），放行系数 flash 乘在亮度上（减闪时缩小变暗）
		const fk = this.flash;
		// 闪光面片的包络时间（ART-D4-FIX6，见 PARRY_LOOK.flash.hold）：te 星芒、闪光圈、白热芯，火花还没喷出来之前停在 hold，喷出那一步起接着走
		// （定格的那一段不算进包络）；tp 圈里的雾和冲击纹，定格时一样停着，放开后按 puffAfter 倍速走，追上真实时间为止；
		// ta 热浪的淡入时间，定格那一段是 0（不出），放开那一步从 0 起（淡入 haze.resume 秒）。游戏不执行顿帧时火花接触后下一步就喷（那一步 t = 1/60 < hold），
		// 三个都等于 t，和原来一样；low 档不定格（holdLow）
		if ( this.burst && this.tb < 0 ) this.tb = t;
		const H = L.flash.hold;
		const te = this.holdOn ? t - Math.max( 0, ( this.burst ? this.tb : t ) - H ) : t;
		const tp = this.holdOn && this.burst ? Math.min( t, Math.min( this.tb, H ) + ( t - this.tb ) * L.flash.puffAfter ) : te;
		const ta = ! this.holdOn ? t : this.burst ? ( this.tb <= H ? t : t - this.tb ) : 0;
		const hazeIn = this.holdOn && this.burst && this.tb > H ? L.haze.resume : 0.03; // 热浪淡入时长：顿帧放开后慢一点（haze.resume）
		const starX = te / G.star.life;
		F.star.value = fk > 0 ? ( G.star.size / ( this.extent / S ) ) * ( 0.45 + 0.55 * Math.min( 1, te / 0.02 ) ) * Math.max( 0, 1 - starX * 0.55 ) : 0;
		F.starGain.value = flashGain( te, G.star.life, G.star.hdr ) * fk * ( 1 - L.lit.star * this.lit );
		F.ringR.value = flashRingRadius( te, G.ring.life ) * G.ring.size / ( this.extent / S );
		F.ringA.value = flashRingFade( te, G.ring.life ) * G.ring.opacity * fk * ( 1 - L.lit.ring * this.lit );
		const glowK = fk * ( this.grade === 'perfect' ? 1.2 : 1 );
		F.glow.value = L.flash.glow[ 1 ] * glowK * Math.exp( - te / 0.05 );
		F.puff.value = Math.min( 1, glowK * Math.exp( - tp / 0.05 ) / 1.2 );
		this.flashMesh.visible = fk > 0 && te < Math.max( G.star.life * 2.2, G.ring.life * 1.75 );
		if ( this.flashMesh.visible ) this.flashMesh.quaternion.copy( d.camera.quaternion );
		// 热浪环（high）：0 → 1 张开，满幅（DISTORTION_MAX × amp）起、淡出；环一路扫过盾面的六角线和地面格线
		const hx = t / L.haze.life; // 波前按真实时间走；定格那一段幅度给 0（ta，ART-D4-FIX6）
		const hazeLive = this.hazeOn && hx < 1;
		this.showDistortion( this.haze, hazeLive );
		const shares = hazeShares( d );
		if ( hazeLive ) {

			// 同时在场的几圈按权重和分摊幅度（ART-D4-FIX4）：单独一圈照旧满幅；连挡三圈同时扫过时总幅度不超过一圈满幅
			const SH = L.haze.share;
			shares.set( this, Math.min( 1, ta / SH[ 0 ] ) * Math.min( 1, ( 1 - hx ) / SH[ 1 ] ) );
			let n = 0;
			for ( const w of shares.values() ) n += w;
			this.wave.uniforms.progress.value = 0.12 + 0.82 * ( 1 - Math.pow( 1 - hx, 2 ) );
			this.wave.uniforms.amp.value = DISTORTION_MAX * L.haze.amp * Math.pow( 1 - hx, 1.2 ) * Math.min( 1, ta / hazeIn ) / Math.max( 1, n ) * ( 1 - L.lit.haze * this.lit );
			this.haze.quaternion.copy( d.camera.quaternion );

		} else shares.delete( this );

		return t < PARRY.duration || ( this.liveParticles() > 0 && t < PARRY.duration + 0.05 );

	}

	onTier( tier ) {

		if ( ! parryLayerOn( 'haze', tier ) ) this.hazeOn = false;
		const n = this.systems.length;
		withNativeRandom( () => this._tierLayers( tier ) );
		if ( this.systems.length !== n ) this._applyScale(); // 补建的系统按这个实例当前的尺度（_applyScale 按基准值重设，可以重复调）

	}

	onHide() {

		this.showDistortion( this.haze, false );
		hazeShares( this.director ).delete( this );

	}

}

/**
 * 格挡命中预设（N11）：一次格挡一个实例，1.05 s 回收。D4 示范 0.4 s 一下，同时在场最多 3 个（maxPool 留到 6，?volley=1 连挡 6 下）。
 * flashes：接触帧（过 Director 限流）。粒子上限按精防 high 档：105 + 20 + 12 + 32 + 26 = 195，留余量。
 */
export function parryDef( { id = 'parry', maxPool = 6, preload = 3 } = {} ) {

	return {
		id, priority: PRIORITY.hit, maxPool, preload,
		layerList: PARRY_LAYER_LIST,
		budget: { maxParticles: 240 },
		timeline: { first: 0, last: L.inkSparks.after, end: PARRY.duration },
		flashes: [ 0 ],
		hitstop: { core: 'realtime', sparks: 'freeze', ambient: 0.05 },
		factory: ( director, def ) => new ParryInstance( director, def )
	};

}

