// M12 —— 预警法阵（N12 预警 · N3 地面法阵）：按弧长揭示的 SDF 法阵 + 预警红外圈 + 倒计时前沿 + 落地前的光照预告
//
// 配方：M12 SDF 法阵按弧长揭示、细线 >= 0.6 px 不足折成亮度（ultra-elements Sigils 的思路，G2 §1.2 R13）· M13 硬边预警圈（N12 脉冲 <= 2 Hz）。
// 画法（ART-D6）：地面一张面片（一层、一次绘制，预乘，离地 1.5 cm、不写深度），一个着色器里按前后叠：
//   危险区底色（圈里一层很淡的预警红）→ 倒计时（call → hit 一道红色前沿从圆心推到外圈，身后留一层淡红：推到外圈 = 砸下来）→
//   暗衬（预警圈与法阵笔画两侧一道深红黑的细带：正午地面亮，靠「暗 - 亮 - 暗」的明暗结构读出，不靠整体加亮）→
//   法阵笔画（金色：内双圈、六芒星 6 笔、24 格刻度、12 格符文，各自按弧长 / 顺序画出来，下笔处有一点更亮的笔尖）→
//   预警红外圈（rise → call 两支笔从起点往两边画、在对面合拢；之后 <= 2 Hz 呼吸）→ 光照预告（陨石越近，圈心的暖光池越亮）。
// 收尾（ART-D6-FIX P1-5）：命中前 SIGIL.preFade 秒起，金色笔画与暗衬从外往里收拢到圆心（一圈 0.3 m 软边的收拢前沿，各处按半径先后消失）；
//   预警红外圈与倒计时满亮到命中前一帧，外圈只把线宽、暗衬、红晕收紧；命中那一帧整张收掉（冲击的地面层同一帧接上）。不再按噪声烧（会碎成斑块、溢出圈外）。
// 正午（ART-D6-FIX P2）：金线两侧的暗衬随场景亮度加宽、加深（米色地砖上靠「暗 - 金 - 暗」读出笔画），不整体加亮。
// 线宽：每条线按 fwidth 把「米」换成「像素」，全宽不足 SIGIL.minPx（0.6 px）时画成 0.6 px、亮度按宽度比例折掉（远处变暗而不是闪烁、断线）。
// 时钟：core（顿帧期间照走）。GPU 资源：每个实例自己的几何、材质与 uniform（dispose 时释放），没有模块级共享 uniform。
import { Mesh, PlaneGeometry, MeshBasicNodeMaterial, DoubleSide, CustomBlending, AddEquation, OneFactor, OneMinusSrcAlphaFactor } from 'three/webgpu';
import { uniform, uv, vec2, vec3, float, texture, smoothstep, mix, max, min, abs, atan, sin, cos, floor, fract, exp, step, fwidth, hash, color, clamp, length } from 'three/tsl';
import { VFXInstance, PRIORITY } from '../director.js';
import { RENDER_ORDER } from '../shade-core.js';
import { atlasTexture } from '../atlas.js';
import { sceneLit } from './shield-core.js';
import {
	SIGIL, METEOR_BEATS, WARN_RED, WARN_DARK, ringReveal, strokeReveal, countdown, ringPulse, sigilFade, sigilCollapse, approachGlow, warnReadableAt, lineFold, requestFlashUnits,
	nextGroundSeq, restackGround, meteorFlashGate
} from './meteor-core.js';

export { SIGIL, ringReveal, strokeReveal, countdown, ringPulse, sigilFade, sigilCollapse, approachGlow, warnReadableAt, lineFold };

const ZERO_DT = Object.freeze( { h: 0, core: 0, sparks: 0, ambient: 0 } );
const TAU = Math.PI * 2;

const premult = ( m ) => {

	m.blending = CustomBlending;
	m.blendEquation = AddEquation;
	m.blendSrc = OneFactor;
	m.blendDst = OneMinusSrcAlphaFactor;
	return m;

};

// 预乘「叠在上面」：下层 (rgb, a) 上叠一层颜色 c、透明度 k
const over = ( acc, c, k ) => ( { rgb: c.mul( k ).add( acc.rgb.mul( float( 1 ).sub( k ) ) ), a: k.add( acc.a.mul( float( 1 ).sub( k ) ) ) } );
// 只加光、不挡（预乘 alpha = 0 的部分）
const glowAdd = ( acc, c ) => ( { rgb: acc.rgb.add( c ), a: acc.a } );

/**
 * 细线覆盖度（0..1）：d 到线中心的距离（米），hw 线半宽（米）。按 fwidth(d) 换成像素：半宽不足 minPx / 2 像素时画成 minPx / 2、
 * 覆盖度乘「真实宽 ÷ 画出来的宽」（折成亮度，lineFold 同一算法）；边缘留 1 像素抗锯齿。返回 { cov, px }（px = 每像素多少米）。
 */
function aaLine( d, hw, minPx = SIGIL.minPx ) {

	const px = max( fwidth( d ), 1e-5 );
	const hwf = float( hw );
	const eff = max( hwf, px.mul( minPx * 0.5 ) );
	const gain = min( hwf.div( eff ), 1 );
	const cov = float( 1 ).sub( smoothstep( eff.sub( px.mul( 0.5 ) ), eff.add( px.mul( 0.5 ) ), d ) );
	return { cov: cov.mul( gain ), px };

}

// 角度差折回 [−π, π]
const wrapPi = ( x ) => x.sub( floor( x.add( Math.PI ).div( TAU ) ).mul( TAU ) );

// 点到线段的距离与沿段参数（0..1）
function segment( p, a, b ) {

	const ba = b.sub( a );
	const h = clamp( p.sub( a ).dot( ba ).div( ba.dot( ba ) ), 0, 1 );
	return { d: length( p.sub( a ).sub( ba.mul( h ) ) ), h };

}

const rot2 = ( p, ang ) => {

	const c = cos( ang ), s = sin( ang );
	return vec2( p.x.mul( c ).add( p.y.mul( s ) ), p.y.mul( c ).sub( p.x.mul( s ) ) );

};

/**
 * 法阵面片材质（预乘，平躺）。U：ring（外圈揭示 0..1）、inner / hex / ticks / runes（各组笔画揭示 0..1）、cd（倒计时前沿 0..1）、
 * pulse（外圈呼吸倍率）、fade（整体，命中后烧掉）、glow（光照预告 0..1）、a0（外圈下笔的角度）、hexRot / runeRot（转角）、lit（场景亮度 0..1）、t（秒）。
 */
function sigilMaterial( U, noise ) {

	const m = premult( new MeshBasicNodeMaterial( { transparent: true, depthWrite: false, side: DoubleSide } ) );
	const R = SIGIL.radius, G = SIGIL.half, GE = SIGIL.geometry;
	const q = uv().mul( 2 ).sub( 1 );
	const p = vec2( q.x, q.y.negate() ).mul( G ); // 米：(世界 x, 世界 z) 相对圈心
	const r = length( p );
	const ang = atan( p.y, p.x );
	const lit = U.lit;
	const nz = texture( noise, p.mul( 0.35 ) ).level( 0 );
	// 暗衬的不透明度：暗场轻、正午重；被限流（暗色画）时收到 lum^1.5（正午里一圈暗带出现 / 消失本身就是一次明暗跳变，连放时每发一次）
	// 被限流（暗画，lum = SIGIL.dim）的一发只留线（外圈、倒计时前沿、笔画）：大面积的危险区底色、倒计时身后的淡红、暗衬都收掉 ——
	// 连放时每 0.3 s 出现 / 消失一张，正午近景里整片地面跟着暗一下亮一下（ART-D6-FIX P0-1 实测：去掉暗画那几发，读数从 3 降到 1）
	const full = smoothstep( SIGIL.dim + 0.05, 1, U.lum );
	const dark = mix( float( 0.32 ), float( 0.85 ), lit ).mul( full );
	// 收尾：笔画与暗衬从外往里收拢（collapse 0 → 1；0 时前沿在圈外，1 时收到圆心以内），外圈线宽与红晕收紧
	const col = U.collapse;
	const keepR = mix( float( R + 0.4 ), float( - 0.3 ), col );
	const keep = float( 1 ).sub( smoothstep( keepR.sub( 0.3 ), keepR, r ) );
	const red = color( WARN_RED ), gold = color( SIGIL.gold ), goldCore = color( SIGIL.goldCore );
	const inside = float( 1 ).sub( smoothstep( R - 0.02, R + 0.02, r ) );

	// —— 危险区底色 + 倒计时（前沿从圆心推到外圈）
	let acc = { rgb: vec3( 0, 0, 0 ), a: inside.mul( mix( float( 0.05 ), float( 0.08 ), lit ) ).mul( U.ring ).mul( full ) };
	acc.rgb = red.mul( 0.35 ).mul( acc.a );
	const cdR = U.cd.mul( R );
	const behind = float( 1 ).sub( smoothstep( cdR.sub( 0.02 ), cdR, r ) ).mul( step( 0.001, U.cd ) );
	const trail = smoothstep( cdR.sub( 0.55 ), cdR, r ).mul( behind ); // 前沿身后一段渐浓
	acc = over( acc, red.mul( 0.55 ), behind.mul( SIGIL.fill.tint ).add( trail.mul( 0.1 ) ).mul( inside ).mul( full ) );
	const edge = aaLine( abs( r.sub( cdR ) ), SIGIL.fill.edge );
	const edgeA = edge.cov.mul( step( 0.002, U.cd ) ).mul( float( 1 ).sub( step( 0.999, U.cd ) ) );
	const edgeDark = float( 1 ).sub( smoothstep( SIGIL.fill.edge, SIGIL.fill.edge + 0.07, abs( r.sub( cdR ) ) ) ).mul( step( 0.002, U.cd ) ).mul( float( 1 ).sub( step( 0.999, U.cd ) ) );
	acc = over( acc, color( WARN_DARK ), edgeDark.mul( dark ).mul( 0.6 ) );
	acc = over( acc, red.mul( mix( float( 0.5 ), float( 0.45 ), lit ) ).mul( U.lum.mul( 0.6 ).add( 0.4 ) ), edgeA.mul( 0.9 ) );

	// —— 外圈（预警红）：两支笔从 a0 往两边画，在对面合拢；两侧暗衬
	const dRing = abs( r.sub( R ) );
	const angDist = abs( wrapPi( ang.sub( U.a0 ) ) ).div( Math.PI ); // 0 = 下笔处、1 = 对面
	// 揭示前沿的软边放在揭示比例「之外」（ART-D6-FIX2 P2：原来 1 − smoothstep(ring − 0.012, ring, d)，ring = 1 时 d = 1 处仍是 0，合拢点留约 4.3° 的缺口）
	const ringOn = float( 1 ).sub( smoothstep( U.ring.mul( 1.012 ).sub( 0.012 ), U.ring.mul( 1.012 ), angDist ) );
	const ringHw = float( SIGIL.ring.halfWidth ).mul( float( 1 ).sub( col.mul( 0.45 ) ) );
	const ringLine = aaLine( dRing, ringHw );
	const ringDark = float( 1 ).sub( smoothstep( ringHw, ringHw.add( 0.09 ), dRing ) ).mul( ringOn ).mul( float( 1 ).sub( col.mul( 0.6 ) ) );
	// 外圈外侧一道很淡的红晕（危险区的边在暗场里有一点体积，不是一根细线）；收尾时收掉
	const halo = exp( dRing.mul( dRing ).div( - 0.012 ) ).mul( ringOn ).mul( float( 1 ).sub( lit.mul( 0.6 ) ) ).mul( float( 1 ).sub( col ) );

	// —— 法阵笔画（金色）：每组一个揭示比例
	const sw = SIGIL.strokes.halfWidth;
	// 内双圈：一支笔顺时针画一圈（从 a0 + π 起）
	const s1 = fract( ang.sub( U.a0 ).sub( Math.PI ).div( TAU ).add( 1 ) );
	const innerOn = float( 1 ).sub( smoothstep( U.inner.mul( 1.01 ).sub( 0.01 ), U.inner.mul( 1.01 ), s1 ) ); // 同外圈：画完时首尾接上，没有接缝
	const dIn = min( abs( r.sub( GE.inner * R ) ), abs( r.sub( GE.innerB * R ) ) );
	const inner = aaLine( dIn, sw );
	const innerTip = float( 1 ).sub( smoothstep( 0, 0.05, U.inner.sub( s1 ) ) ).mul( innerOn ).mul( step( U.inner, 0.999 ) );
	// 六芒星：两个三角形 6 笔，依次画（每笔沿段参数揭示）
	const ph = rot2( p, U.hexRot );
	const RH = GE.hex * R;
	let hexCov = float( 0 ), hexTip = float( 0 ), hexD = float( 1e3 );
	for ( let i = 0; i < 6; i ++ ) {

		const tri = i < 3 ? 0 : 1, k = i % 3;
		const a0 = Math.PI / 2 + tri * Math.PI + k * TAU / 3, a1 = a0 + TAU / 3;
		const A = vec2( Math.cos( a0 ) * RH, Math.sin( a0 ) * RH ), B = vec2( Math.cos( a1 ) * RH, Math.sin( a1 ) * RH );
		const sg = segment( ph, A, B );
		const rv = clamp( U.hex.mul( 6 ).sub( i ), 0, 1 );
		const on = float( 1 ).sub( smoothstep( rv.mul( 1.02 ).sub( 0.02 ), rv.mul( 1.02 ), sg.h ) ).mul( step( 0.001, rv ) );
		const ln = aaLine( sg.d, sw * 0.85 );
		hexCov = max( hexCov, ln.cov.mul( on ) );
		hexTip = max( hexTip, float( 1 ).sub( smoothstep( 0, 0.08, rv.sub( sg.h ) ) ).mul( on ).mul( ln.cov ).mul( step( rv, 0.999 ) ) );
		hexD = min( hexD, sg.d.add( float( 1 ).sub( on ).mul( 1e3 ) ) );

	}

	// 刻度：24 格径向短线（每 6 格一根长的），按格依次出现
	const sT = fract( ang.div( TAU ).add( 1 ) ).mul( GE.ticks );
	const cellT = floor( sT );
	const major = float( 1 ).sub( step( 0.01, fract( cellT.div( 6 ).add( 0.001 ) ) ) ); // 每 6 格一根长的
	const tIn = mix( float( GE.ticksIn * R ), float( ( GE.ticksIn - 0.06 ) * R ), major );
	const tang = abs( fract( sT ).sub( 0.5 ) ).mul( TAU / GE.ticks ).mul( r );
	const radEx = max( max( tIn.sub( r ), r.sub( GE.ticksOut * R ) ), 0 );
	const dTick = length( vec2( tang, radEx ) );
	const tickOn = clamp( U.ticks.mul( GE.ticks ).sub( cellT ), 0, 1 );
	const tick = aaLine( dTick, sw * 0.8 );
	// 符文带：12 格，每格由格号哈希挑 3–5 个部件（竖笔、横笔、斜笔、小圈、点），整带随 runeRot 转
	const angR = ang.sub( U.runeRot );
	const sR = fract( angR.div( TAU ).add( 2 ) ).mul( GE.runes );
	const cellR = floor( sR );
	const rIn = GE.runeIn * R, rOut = GE.runeOut * R, rMid = ( rIn + rOut ) * 0.5, band = rOut - rIn;
	const gx = fract( sR ).sub( 0.5 ).mul( TAU * rMid / GE.runes ); // 格内切向坐标（米）
	const gy = r.sub( rMid ); // 格内径向坐标（米）
	const h1 = hash( cellR.add( 17 ) ), h2 = hash( cellR.add( 53 ) ), h3 = hash( cellR.add( 91 ) ), h4 = hash( cellR.add( 131 ) );
	const hb = band * 0.42;
	const gp = vec2( gx, gy );
	const dV = segment( gp, vec2( h1.sub( 0.5 ).mul( 0.12 ), - hb ), vec2( h1.sub( 0.5 ).mul( 0.12 ), hb ) ).d;
	const yH = h2.sub( 0.5 ).mul( band * 0.6 );
	const dH = segment( gp, vec2( - 0.11, yH ), vec2( 0.11, yH ) ).d.add( step( h2, 0.35 ).mul( 1e3 ) );
	const dD = segment( gp, vec2( - 0.1, - hb ), vec2( 0.1, hb ).mul( h3.sub( 0.5 ).sign() ) ).d.add( step( 0.55, h3 ).mul( 1e3 ) );
	const dO = abs( length( gp.sub( vec2( h4.sub( 0.5 ).mul( 0.14 ), hb * 0.35 ) ) ).sub( 0.045 ) ).add( step( 0.6, h4 ).mul( 1e3 ) );
	const dP = length( gp.sub( vec2( 0.13, - hb * 0.5 ) ) ).sub( 0.012 ).max( 0 ).add( step( h4, 0.4 ).mul( 1e3 ) );
	const dRune = min( min( min( dV, dH ), min( dD, dO ) ), dP );
	const bandD = min( abs( r.sub( rIn - 0.03 ) ), abs( r.sub( rOut + 0.03 ) ) );
	const runeOn = clamp( U.runes.mul( GE.runes ).sub( cellR ), 0, 1 ).mul( step( abs( gy ), band * 0.7 ) );
	const runeBandOn = float( 1 ).sub( smoothstep( U.runes.mul( 1.01 ).sub( 0.01 ), U.runes.mul( 1.01 ), fract( angR.div( TAU ).add( 2 ) ) ) );
	const rune = aaLine( dRune, sw * 0.75 );
	const runeBand = aaLine( bandD, sw * 0.55 );
	// 圈心小环
	const dCore = abs( r.sub( 0.2 * R ) );
	const coreRing = aaLine( dCore, sw );

	const sigil = max( max( max( inner.cov.mul( innerOn ), hexCov ), max( tick.cov.mul( tickOn ), rune.cov.mul( runeOn ) ) ),
		max( runeBand.cov.mul( runeBandOn ), coreRing.cov.mul( U.inner ) ) ).mul( keep );
	// 笔画的暗衬：笔画两侧一道深色带（亮场的明暗结构）；正午加宽（3.2 → 5.7 倍半宽），米色地砖上金线靠两侧的暗带读出
	const nearOut = mix( float( sw * 3.2 ), float( sw * 5.7 ), lit );
	const near = ( dd, on ) => float( 1 ).sub( smoothstep( float( sw * 1.2 ), nearOut, dd ) ).mul( on );
	const sigilDark = max( max( near( dIn, innerOn ), near( hexD, 1 ) ), max( near( dTick, tickOn ), near( dRune, runeOn ) ) ).mul( keep );
	const tip = max( innerTip.mul( inner.cov ), hexTip ).mul( keep );

	// 叠：暗衬（外圈 + 笔画）→ 外圈红晕 → 笔画 → 外圈 → 笔尖
	acc = over( acc, color( WARN_DARK ), max( ringDark.mul( dark ), sigilDark.mul( dark ).mul( 0.85 ) ) );
	acc = glowAdd( acc, red.mul( halo.mul( 0.16 ).mul( U.lum ) ) );
	// 亮度压在「高亮」判据以下（金：max < 240、Rec.601 < 200；红：max < 200）：法阵是读招信息，不是高光；读得出靠两侧暗衬的明暗结构
	const goldGain = mix( float( 0.8 ), float( 0.72 ), lit ).mul( nz.g.mul( 0.16 ).add( 0.88 ) ).mul( U.lum );
	acc = over( acc, gold.mul( goldGain ), sigil.mul( 0.92 ) );
	const ringGain = mix( float( 0.42 ), float( 0.4 ), lit ).mul( U.pulse ).mul( U.lum.mul( 0.7 ).add( 0.3 ) );
	acc = over( acc, red.mul( ringGain ), ringLine.cov.mul( ringOn ) );
	acc = glowAdd( acc, goldCore.mul( tip.mul( 0.9 ).mul( U.lum ) ) );
	// 光照预告：陨石越近，圈心越亮的暖光池（只加光，不挡地面；亮场里收一点）
	const pool = exp( r.mul( r ).div( - 1.3 ) ).mul( U.glow ).mul( mix( float( 0.13 ), float( 0.08 ), lit ) );
	acc = glowAdd( acc, color( 0xff7a28 ).mul( pool ) );

	// 在不在（命中那一帧收掉；收尾的「收紧」在上面按 collapse 做）
	m.colorNode = acc.rgb.mul( U.fade );
	m.opacityNode = acc.a.min( 1 ).mul( U.fade );
	m.maskNode = acc.a.add( pool ).mul( U.fade ).greaterThan( 0.003 );
	m.name = 'vfx:sigil:ground';
	return m;

}

export class TelegraphInstance extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		this.U = {
			t: uniform( 0 ), ring: uniform( 0 ), inner: uniform( 0 ), hex: uniform( 0 ), ticks: uniform( 0 ), runes: uniform( 0 ), cd: uniform( 0 ),
			pulse: uniform( 1 ), fade: uniform( 1 ), glow: uniform( 0 ), a0: uniform( 0 ), hexRot: uniform( 0 ), runeRot: uniform( 0 ), lit: uniform( 0 ),
			lum: uniform( 1 ), collapse: uniform( 0 )
		};
		const g = new PlaneGeometry( SIGIL.half * 2, SIGIL.half * 2 );
		g.rotateX( - Math.PI / 2 );
		this.plane = this.addMesh( new Mesh( g, sigilMaterial( this.U, atlasTexture( 'tiles' ) ) ), 0.55 );
		this.plane.renderOrder = RENDER_ORDER.ground;
		// 贴地层叠放（ART-D6-FIX2 P1）：按出场先后排在 GROUND_STACK.telegraph 里，总在冲击地面（焦坑、贴地环）上面
		this.groundKind = 'telegraph';
		this.groundMesh = this.plane;
		this.groundSeq = 0;
		this.center = null;
		this.hitAt = METEOR_BEATS.hit;
		this.glowK = 1;

	}

	/** 光照预告的放行系数（陨石出场时按它申请到的闪光放行系数设：被限流的那一发，圈心暖光也不亮）。陨石调了它就算「接上了」：预警等陨石落地再收。 */
	setGlowGain( k ) {

		this.glowK = Math.min( 1, Math.max( 0, k ) );
		this.linked = true;

	}

	/** 陨石落地那一步调：预警同一帧收掉（和冲击的地面层同一帧交接，不空一帧、也不和冲击地面叠一帧）。 */
	land() {

		this.landed = true;
		this.plane.visible = false;

	}

	/**
	 * params：{ position（圈心，世界坐标；y 取地面）, floorY = 0, hitAt = METEOR_BEATS.hit（从出场起多少秒砸下来：倒计时推到外圈、法阵收掉的时刻）,
	 *   flashUnits = 1（出场申请几份闪光额度，全给才放行）, flash?（直接给放行系数 0..1：不再申请，暗画、不占 Director 的额度）,
	 *   gate?（闪光闸：flashUnits > 1（接 C13 陨石的整招）时缺省自动用 meteorFlashGate(director) —— 同一个 director 里所有施法者共用一个闸；
	 *          传 null 才不过闸。没过闸的整招直接暗画（flash 0），不去 Director 申请）}
	 * 实例在施放那一刻出场（rise），命中后 SIGIL.burn 秒回收。
	 * 光敏（ART-D6-FIX2 P2）：接 C13 陨石时必须过闪光闸，只靠 Director 的 1 秒窗限流挡不住（它按「申请那一刻」记，冲击 1.6 s 后才亮，
	 *   上一发的冲击和下一发的法阵会落进同一个 1 秒窗；返修前实测 4 次 / 秒）。这里缺省就接上，游戏代码照常 spawn 即可。
	 */
	start( p ) {

		const S = this.scale;
		this.floorY = p.floorY ?? 0;
		this.center = p.position.clone().setY( this.floorY );
		this.hitAt = p.hitAt ?? METEOR_BEATS.hit;
		this.t = 0;
		this.glowK = p.glow ?? 1;
		this.linked = false;
		this.landed = false;
		// 法阵笔画一画出来就是一次明暗跳变（近景金线一大片）：出场申请闪光额度（flashUnits 份，全给才算放行）；被限流时（连放）用暗色画 ——
		// 位置、范围、倒计时照样读得出，只是不发亮。D6 一发整招在这里一次申请 1 + METEOR_FLASH_UNITS 份，陨石、冲击沿用这一发的放行系数
		// （分开申请会出现「法阵亮了、陨石被拒」或法阵把额度占光、后面的陨石全哑的情况）
		const units = p.flashUnits ?? 1, now = this.director.time;
		const gate = p.gate !== undefined ? p.gate : ( units > 1 ? meteorFlashGate( this.director ) : null );
		this.gated = false;
		if ( typeof p.flash === 'number' ) this.flash = Math.min( 1, Math.max( 0, p.flash ) );
		else if ( gate && ! gate.admits( now, this.hitAt ) ) {

			this.flash = 0;
			this.gated = true;

		} else {

			this.flash = requestFlashUnits( ( x ) => this.director.requestFlash( x ), units );
			if ( gate && this.flash > 0 ) gate.grant( now, this.hitAt );

		}
		this.U.lum.value = this.flash > 0 ? 1 : SIGIL.dim;
		this.U.a0.value = this.rng.range( 0, Math.PI * 2 );
		this.spin0 = this.rng.range( 0, Math.PI * 2 );
		const amb = this.director.ambientLight( 0.5 );
		this.U.lit.value = sceneLit( amb.lum );
		this.groundSeq = nextGroundSeq( this.director );
		restackGround( this.director, 'telegraph', RENDER_ORDER.ground );
		this.plane.position.set( this.center.x, this.floorY + 0.015 * S, this.center.z );
		this.plane.scale.setScalar( S );
		this.plane.visible = true;
		this.update( ZERO_DT );

	}

	update( dt ) {

		this.t += dt.core;
		const t = this.t, U = this.U, ST = SIGIL.strokes;
		// 倒计时窗口按这个实例的命中时刻走（hitAt 可改，缺省 = 节拍表）
		const fill = { fill: { from: SIGIL.fill.from, to: this.hitAt } };
		U.t.value = t;
		U.ring.value = ringReveal( t );
		U.inner.value = strokeReveal( t, ST.inner );
		U.hex.value = strokeReveal( t, ST.hex );
		U.ticks.value = strokeReveal( t, ST.ticks );
		U.runes.value = strokeReveal( t, ST.runes );
		U.cd.value = countdown( t, Object.assign( {}, SIGIL, fill ) );
		U.pulse.value = ringPulse( t );
		// 接了陨石的：等陨石落地（land()）同一帧收，按节拍表的命中时刻再宽 LINK_GRACE 兜底（步号取整差一两步时不空一帧）；单独用的按节拍表收
		U.fade.value = this.landed ? 0 : sigilFade( t, this.hitAt + ( this.linked ? LINK_GRACE : 0 ) );
		U.collapse.value = sigilCollapse( t, this.hitAt );
		U.glow.value = approachGlow( t, Object.assign( {}, METEOR_BEATS, { hit: this.hitAt } ) ) * this.glowK;
		U.hexRot.value = this.spin0 + SIGIL.spin.hex * t;
		U.runeRot.value = - this.spin0 + SIGIL.spin.runes * t;
		// 淡没之后再留 HOLD 秒（不画）：命中那一步实例还在，倒计时读得到「推到外圈」（burn = 0 时淡没正好落在命中那一刻）
		const live = t < this.hitAt + SIGIL.burn + HOLD + ( this.linked ? LINK_GRACE : 0 );
		this.plane.visible = live && U.fade.value > 0;
		return live;

	}

	/** 检查用：圈心、各组揭示比例、倒计时、读得出的时刻。 */
	inspect() {

		const U = this.U;
		return {
			center: this.center ? this.center.toArray() : null, t: +this.t.toFixed( 4 ), ring: +U.ring.value.toFixed( 4 ), inner: +U.inner.value.toFixed( 4 ),
			hex: +U.hex.value.toFixed( 4 ), ticks: +U.ticks.value.toFixed( 4 ), runes: +U.runes.value.toFixed( 4 ), cd: +U.cd.value.toFixed( 4 ),
			fade: +U.fade.value.toFixed( 4 ), collapse: +U.collapse.value.toFixed( 4 ), glow: +U.glow.value.toFixed( 4 ), readable: U.ring.value >= SIGIL.ring.readable, hitAt: this.hitAt, flash: this.flash,
			gated: this.gated
		};

	}

}

/** 法阵淡没后实例多留的时长（秒，不画）。 */
const HOLD = 0.05;
/** 接了陨石时，节拍表命中时刻之后还等陨石落地多久（秒，两步）。 */
const LINK_GRACE = 2 / 60;

/** 层清单（施放 = 0）。hdr 按材质系数估：外圈 0.42 × 呼吸、金色笔画 0.8 × 1.04、笔尖 0.9、倒计时前沿 0.5、光池 0.13（都压在高亮判据以下：读招信息不是高光）。 */
export const SIGIL_LAYER_LIST = Object.freeze( [
	{ id: 'zone', role: 'ground', start: 0, life: METEOR_BEATS.hit + SIGIL.burn, blend: 'premult', hdr: 0.4, parts: 'plane' },
	{ id: 'ring', role: 'body', start: 0, life: METEOR_BEATS.hit + SIGIL.burn, blend: 'premult', hdr: 0.42, parts: 'plane' },
	{ id: 'underlay', role: 'smoke', start: 0, life: METEOR_BEATS.hit + SIGIL.burn, blend: 'premult', hdr: 0, parts: 'plane' },
	{ id: 'strokes', role: 'core', start: SIGIL.strokes.inner[ 0 ], life: METEOR_BEATS.hit, blend: 'premult', hdr: 0.85, parts: 'plane' },
	{ id: 'tip', role: 'flash', start: SIGIL.strokes.hex[ 0 ], life: SIGIL.strokes.runes[ 1 ] - SIGIL.strokes.hex[ 0 ], blend: 'premult', hdr: 0.9, parts: 'plane' },
	{ id: 'countdown', role: 'ground', start: SIGIL.fill.from, life: SIGIL.fill.to - SIGIL.fill.from, blend: 'premult', hdr: 0.5, parts: 'plane' }
] );

/** 预警法阵预设（N12）：一次施放一个实例，命中那一帧回收（SIGIL.burn = 0）；出场申请一份闪光额度（被限流时用暗色画），呼吸 <= 2 Hz、幅度 16%（不是闪）。 */
export function telegraphDef( { id = 'sigil', maxPool = 8, preload = 1 } = {} ) {

	return {
		id, priority: PRIORITY.status, maxPool, preload,
		layerList: SIGIL_LAYER_LIST,
		layerLint: { grounded: true },
		budget: { maxParticles: 0 },
		timeline: { first: 0, last: SIGIL.strokes.runes[ 1 ], end: METEOR_BEATS.hit + SIGIL.burn },
		flashes: [ 0 ],
		hitstop: { core: 'realtime', sparks: 'freeze', ambient: 0.05 },
		factory: ( director, def ) => new TelegraphInstance( director, def )
	};

}
