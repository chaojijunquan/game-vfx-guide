// sprite-fx.js —— 贴图特效材质（TSL，WebGPU 与 WebGL2 回退同一份节点）：序列帧、单帧精灵的扭曲 / 溶解、运行时细节平铺图、地面贴花
//
// 思路：一张面片里把几层合好再输出（预乘 alpha，One / OneMinusSrcAlpha），用贴图的细节代替多层粒子、多个网格叠出来的细节。
// overdraw 按光栅化片元数算，叠几张面片就是几层；合在一张面片里只有一层，多出来的是几次贴图采样。
// 时间曲线（膨胀、降温、熄灭阈值……）在 JS 里算好写进 uniform（atlas-core.js，纯函数、有单测），着色器只做采样和几行算术；
// 没有随机数，画面只取决于 uniform。坐标：u 向右、v 向下（图的坐标，和离线原型一致），采样时再换成贴图的 v 向上。
// 细节平铺图（tiles，数据贴图，重复寻址）：R 细密卷曲湍流 · G 柔和分形团块 · B R 的低频版。
//   B 做 UV 扭曲（用原分辨率的 R 扭会把轮廓撕成碎渣），R / G 咬软边、调内部明暗、给够热的地方加白热细纹。
// 为什么细节放在运行时而不烘进序列帧：图集一格只有 64–128 px，存不下比格子更细的纹理，烘进去放大照样糊；
// 运行时按屏幕分辨率采样，一张 256² 的合包所有特效共用。
import { SpriteNodeMaterial, MeshBasicNodeMaterial, CustomBlending, AddEquation, OneFactor, OneMinusSrcAlphaFactor, Vector2, Vector3 } from 'three/webgpu';
import { uniform, uv, vec2, vec3, float, texture, mix, smoothstep, clamp, floor, fract, max, min, dot, pow, abs, step } from 'three/tsl';

/** UV 扭曲场的倍率：B 通道减 0.5 后乘它（离线原型用的是 64 px 级的平铺图减 0.47 乘 2.2，那一级的对比度约是这里的 0.6）。 */
export const FLOW_GAIN = 1.3;

const LUMA = vec3( 0.2126, 0.7152, 0.0722 );
const luma = ( c ) => dot( c, LUMA );
const sat = ( x ) => clamp( x, 0, 1 );
const one = ( x ) => float( 1 ).sub( x );

/** 冲击那一下的径向辉光：d 是到爆心的距离（面片边长 = 1）。半径 0.36、往外快速收掉，颜色偏橙 —— 不是一个盖住半张面片的白盘。 */
const FLASH_COLOR = vec3( 1.0, 0.56, 0.2 );
const flashGlow = ( d ) => pow( one( smoothstep( 0, 0.36, d ) ), 2.6 );

/** 预乘 alpha 混合：rgb 是发出的光，alpha 是遮挡（火、烟在一张面片里一起画）。 */
function premult( m ) {

	m.transparent = true;
	m.depthWrite = false;
	m.blending = CustomBlending;
	m.blendEquation = AddEquation;
	m.blendSrc = OneFactor;
	m.blendDst = OneMinusSrcAlphaFactor;
	return m;

}

/** 面片的图坐标：u 向右、v 向下（0 在上边）。 */
function quadUV() {

	return { u: uv().x, v: one( uv().y ) };

}

/** 扭曲场（vec2）：平铺图的低频通道在两处取样；f 频率，ou / ov 随时间滚动。 */
function flow( tiles, u, v, f, ou = 0, ov = 0 ) {

	const a = float( ou ), b = float( ov );
	const dx = texture( tiles, vec2( u.mul( f ).add( a ), v.mul( f ).add( b ) ) ).b.sub( 0.5 );
	const dy = texture( tiles, vec2( u.mul( f ).add( 0.37 ).sub( b ), v.mul( f ).add( 0.61 ).add( a ) ) ).b.sub( 0.5 );
	return vec2( dx, dy ).mul( FLOW_GAIN );

}

/** 单帧精灵按图坐标取样（线性预乘色）；出了图取 0（贴图边上有 1/255 的残留时不往外拖）。 */
function sprite( tex, x, y ) {

	const inside = step( 0, min( min( x, one( x ) ), min( y, one( y ) ) ) );
	return texture( tex, vec2( x, one( y ) ) ).mul( inside );

}

/**
 * 序列帧取样：cell 是格内图坐标（vec2，超出 0..1 夹在格边——格边留了透明），frame 是小数帧号（相邻两帧按小数部分混合）。
 * 帧 0 在左上、行优先。loop 时帧号取模（首尾相接的循环），否则停在最后一帧。
 */
function flipbook( tex, cell, frame, { cols, rows, frames, loop } ) {

	const f0 = floor( frame ), k = fract( frame );
	const cu = sat( cell.x ), cv = sat( cell.y );
	const pick = ( i ) => {

		const idx = loop ? i.sub( floor( i.div( frames ) ).mul( frames ) ) : clamp( i, 0, frames - 1 );
		const row = floor( idx.add( 0.5 ).div( cols ) ), col = idx.sub( row.mul( cols ) );
		return texture( tex, vec2( col.add( cu ).div( cols ), one( row.add( cv ).div( rows ) ) ) );

	};
	return mix( pick( f0 ), pick( f0.add( 1 ) ), k );

}

/**
 * 给烘焙帧加运行时细节（离线原型的 c_detail）：小幅 UV 扭曲、只咬低 alpha 的软边、内部明暗起伏；fire 时在够热的地方加白热细纹。
 * 返回 { rgb, a }（线性预乘）。s1..s5：各处的滚动量（节点或数）。smoke（节点，0 火 → 1 烟）：烟的明暗起伏收到一半、不加白热细纹
 * （细密的卷曲纹理乘在一大片浅灰上是大理石花纹，阶段 2 第 1 版看到的）。
 */
function detailed( tiles, sample, u, v, { s1, s2, s3, s4, s5, fire, smoke = null } ) {

	const d = flow( tiles, u, v, 0.8, s1, s2 );
	const c = sample( vec2( u, v ).add( d.mul( 0.020 ) ) );
	const n = texture( tiles, vec2( u.mul( 0.9 ).add( 0.2 ), v.mul( 0.9 ).add( s3 ) ) ).r;
	const ns = texture( tiles, vec2( u.mul( 1.3 ).add( 0.6 ), v.mul( 1.3 ).add( s4 ) ) ).g;
	const a = c.a;
	const e = sat( a.sub( one( n.mul( 0.4 ) ).sub( ns.mul( 0.6 ) ).mul( 0.22 ) ).div( max( a, 1e-4 ) ) );
	const hotK = fire ? ( smoke ? one( smoke ) : float( 1 ) ) : float( 0 ); // 1 = 按火处理
	// 明暗起伏：火用细密的卷曲纹理（0.80 + 0.45 n），烟用柔和的团块（0.90 + 0.20 ns）
	let rgb = c.rgb.mul( mix( ns.mul( 0.20 ).add( 0.90 ), n.mul( 0.45 ).add( 0.80 ), hotK ) );
	if ( fire ) {

		const nf = texture( tiles, vec2( u.mul( 1.7 ).add( 0.55 ), v.mul( 1.7 ).add( s5 ) ) ).r;
		const fil = smoothstep( 0.50, 0.92, nf ).mul( smoothstep( 0.10, 0.45, luma( c.rgb ) ) ).mul( hotK );
		rgb = rgb.add( vec3( 1.0, 0.80, 0.42 ).mul( fil ).mul( 0.55 ).mul( a ) );

	}

	return { rgb: rgb.mul( e ), a: a.mul( e ) };

}

/**
 * 组合爆炸（一层）：烘焙序列帧在下（管运动和转烟）+ 单帧火团在上（管前半秒的细节），再加一圈径向辉光（闪）。
 * uniform（每步由 atlas-core.js burstCurves 给）：frame 小数帧号 · t 帧号 / 63 · center 火团中心（格内图坐标）· scale 火团大小 ·
 *   amp 扭曲幅度 · threshold 熄灭阈值 · cool 降温（vec3）· hot 白热倍率 · tint 烘焙段乘色 · gain 总亮度 · flash 辉光 · fade 整体淡出 ·
 *   smoke 烘焙帧转烟的进度 0..1（细节按烟处理）。
 */
export function burstMaterial( { atlas, grid, frames, fire, tiles } ) {

	const U = { frame: uniform( 0 ), t: uniform( 0 ), center: uniform( new Vector2( 0.5, 0.5 ) ), scale: uniform( 1 ), amp: uniform( 0 ), threshold: uniform( 0 ),
		cool: uniform( new Vector3( 1, 1, 1 ) ), hot: uniform( 1 ), tint: uniform( new Vector3( 1, 1, 1 ) ), gain: uniform( 1 ), flash: uniform( 0 ), fade: uniform( 1 ), smoke: uniform( 0 ) };
	const m = premult( new SpriteNodeMaterial() );
	const { u, v } = quadUV(), t = U.t;
	const book = { cols: grid[ 0 ], rows: grid[ 1 ], frames, loop: false };
	const base = detailed( tiles, ( p ) => flipbook( atlas, p, U.frame, book ), u, v,
		{ s1: t.mul( 0.05 ), s2: t.mul( - 0.12 ), s3: t.mul( 0.15 ), s4: t.mul( 0.10 ), s5: t.mul( 0.30 ), fire: true, smoke: U.smoke } );
	const baseRgb = base.rgb.mul( U.tint );
	// 火团：摆到烘焙云团上（center / scale），暗处、噪声低处、烘焙帧已经转烟的地方先熄；熄到一半先暗成深红再透明
	const d1 = flow( tiles, u, v, 0.55, t.mul( 0.10 ), t.mul( - 0.16 ) );
	const f = sprite( fire, U.center.x.add( u.sub( U.center.x ).div( U.scale ) ).add( d1.x.mul( U.amp ) ), U.center.y.add( v.sub( U.center.y ).div( U.scale ) ).add( d1.y.mul( U.amp ) ) );
	const n2 = texture( tiles, vec2( u.mul( 0.9 ).add( 0.13 ), v.mul( 0.9 ).add( t.mul( 0.22 ) ) ) ).g;
	const key = n2.mul( 0.30 ).add( sat( luma( f.rgb ).mul( 1.6 ) ).mul( 0.50 ) ).add( sat( luma( baseRgb ).mul( 2.2 ) ).mul( 0.20 ) );
	const mF = smoothstep( U.threshold.sub( 0.5 ), U.threshold, key );
	const fr = f.rgb.mul( U.cool ).mul( U.hot ).mul( mF ).mul( mF.mul( 0.65 ).add( 0.35 ) );
	const fa = f.a.mul( mF );
	const glow = flashGlow( vec2( u, v ).sub( U.center ).length() ).mul( U.flash );
	m.colorNode = fr.mul( U.gain ).add( baseRgb.mul( one( fa ) ) ).add( FLASH_COLOR.mul( glow ) ).mul( U.fade );
	m.opacityNode = fa.add( base.a.mul( one( fa ) ) ).mul( U.fade );
	m.userData.u = U;
	return m;

}

/**
 * 纯单帧爆炸（一层，low 档）：火团 + 烟团两张单帧，不要烘焙图集。uniform 由 atlas-core.js spriteBurstCurves 给。
 * 烟团是归一过的中性灰（rgb / a = 自阴影明暗），颜色 lit 在运行时乘（环境色 + 前段的火光）。
 */
export function spriteBurstMaterial( { fire, smoke, tiles } ) {

	const U = { t: uniform( 0 ), fScale: uniform( 0.3 ), fAmp: uniform( 0 ), fThreshold: uniform( 0 ), cool: uniform( new Vector3( 1, 1, 1 ) ), hot: uniform( 1 ),
		sScale: uniform( 0.4 ), sAmp: uniform( 0 ), sRise: uniform( 0 ), sThreshold: uniform( 0 ), sFade: uniform( 1 ), lit: uniform( new Vector3( 0.4, 0.4, 0.4 ) ),
		gain: uniform( 1 ), flash: uniform( 0 ), fade: uniform( 1 ) };
	const m = premult( new SpriteNodeMaterial() );
	const { u, v } = quadUV(), t = U.t, cx = 0.5, cy = 0.52;
	const d2 = flow( tiles, u, v, 0.5, t.mul( - 0.07 ), t.mul( - 0.10 ) );
	const s = sprite( smoke, u.sub( cx ).div( U.sScale ).add( cx ).add( d2.x.mul( U.sAmp ) ), v.sub( cy ).div( U.sScale ).add( cy ).sub( U.sRise ).add( d2.y.mul( U.sAmp ) ) );
	const shade = sat( luma( s.rgb ).div( max( s.a, 1e-3 ) ) );
	const ns = texture( tiles, vec2( u.mul( 0.8 ).add( 0.5 ), v.mul( 0.8 ).add( 0.3 ).add( t.mul( 0.18 ) ) ) ).g;
	const mS = smoothstep( U.sThreshold.sub( 0.5 ), U.sThreshold, ns.mul( 0.6 ).add( s.a.mul( 0.4 ) ) ).mul( U.sFade );
	const sRgb = U.lit.mul( shade ).mul( s.a ).mul( mS ), sA = s.a.mul( mS );
	const d1 = flow( tiles, u, v, 0.55, t.mul( 0.10 ), t.mul( - 0.16 ) );
	const f = sprite( fire, u.sub( cx ).div( U.fScale ).add( cx ).add( d1.x.mul( U.fAmp ) ), v.sub( cy ).div( U.fScale ).add( cy ).add( d1.y.mul( U.fAmp ) ) );
	const n1 = texture( tiles, vec2( u.mul( 0.9 ).add( 0.13 ), v.mul( 0.9 ).add( t.mul( 0.22 ) ) ) ).g;
	const key = n1.mul( 0.20 ).add( sat( luma( f.rgb ).mul( 1.6 ) ).mul( 0.45 ) ).add( one( shade ).mul( 0.35 ) );
	const mF = smoothstep( U.fThreshold.sub( 0.5 ), U.fThreshold, key );
	const fr = f.rgb.mul( U.cool ).mul( U.hot ).mul( mF ).mul( mF.mul( 0.65 ).add( 0.35 ) );
	const fa = f.a.mul( mF );
	const glow = flashGlow( vec2( u.sub( cx ), v.sub( cy ) ).length() ).mul( U.flash );
	m.colorNode = fr.mul( U.gain ).add( sRgb.mul( one( fa ) ) ).add( FLASH_COLOR.mul( glow ) ).mul( U.fade );
	m.opacityNode = fa.add( sA.mul( one( fa ) ) ).mul( U.fade );
	m.userData.u = U;
	return m;

}

/**
 * 循环火舌（一层）：烘焙的循环序列帧 + 运行时细节。面片的下边是火根、上边是火尖（配方把面片转到尾巴方向并拉长）。
 * uniform：frame 小数帧号 · phase 循环相位 0..1（滚动量一圈走整数张平铺图，首尾相接）· gain 亮度 · alpha 整体不透明度。
 */
export function flameTailMaterial( { atlas, grid, frames, tiles } ) {

	const U = { frame: uniform( 0 ), phase: uniform( 0 ), gain: uniform( 1 ), alpha: uniform( 1 ) };
	const m = premult( new SpriteNodeMaterial() );
	const { u, v } = quadUV(), p = U.phase;
	const book = { cols: grid[ 0 ], rows: grid[ 1 ], frames, loop: true };
	const c = detailed( tiles, ( q ) => flipbook( atlas, q, U.frame, book ), u, v, { s1: 0, s2: p.negate(), s3: p, s4: p, s5: p.mul( 2 ), fire: true } );
	m.colorNode = c.rgb.mul( U.gain ).mul( U.alpha );
	m.opacityNode = c.a.mul( U.alpha );
	m.userData.u = U;
	return m;

}

/**
 * 循环火团（一层，火球头）：单帧火团做两相流动扭曲（两份各差半个相位、三角权重相加，位移到头的那一份权重正好是 0），
 * 噪声一圈滚一整张平铺图，首尾严格相接；外加一圈径向光晕（low 档没有 bloom 时靠它撑辉光）。
 * 面片比火团大（inner = 火团占面片的比例），光晕画在多出来的那一圈里。
 */
export const FIRE_BALL = Object.freeze( { inner: 0.6, shift: 0.11, outward: 0.8, up: 0.25, erode: 0.30 } );

export function fireBallMaterial( { fire, tiles } ) {

	const U = { phase: uniform( 0 ), gain: uniform( 1 ), halo: uniform( 0 ), alpha: uniform( 1 ) };
	const m = premult( new SpriteNodeMaterial() );
	const { u, v } = quadUV(), B = FIRE_BALL;
	const fl = flow( tiles, u, v, 0.6 );
	const fx = fl.x.add( u.sub( 0.5 ).mul( B.outward ) ), fy = fl.y.add( v.sub( 0.5 ).mul( B.outward ) ).sub( B.up );
	let acc = null;
	for ( const off of [ 0, 0.5 ] ) {

		const ph = fract( U.phase.add( off ) ), w = one( abs( ph.mul( 2 ).sub( 1 ) ) ), k = ph.sub( 0.5 ).mul( B.shift );
		const s = sprite( fire, u.sub( 0.5 ).div( B.inner ).add( 0.5 ).sub( fx.mul( k ) ), v.sub( 0.5 ).div( B.inner ).add( 0.5 ).sub( fy.mul( k ) ) ).mul( w );
		acc = acc ? acc.add( s ) : s;

	}

	const n = texture( tiles, vec2( u.mul( 1.6 ), v.mul( 1.6 ).add( U.phase ) ) ).g;
	const a = acc.a;
	const e = sat( a.sub( one( n ).mul( B.erode ) ).div( max( a, 1e-4 ) ) );
	// 亮度起伏按「降温」做（往橙红走），两相叠出来的半透明边也按更凉处理，不留橄榄色；白核直接乘暗会发灰
	const k = clamp( n.mul( 0.62 ).add( 0.62 ), 0, 1.15 ).mul( smoothstep( 0, 0.8, a ).mul( 0.65 ).add( 0.35 ) );
	const rgb = acc.rgb.mul( vec3( pow( k, 0.3 ), pow( k, 1.2 ), pow( k, 2.6 ) ) ).mul( e );
	const fall = pow( sat( one( vec2( u, v ).sub( 0.5 ).length().mul( 2 ) ) ), 2.2 );
	m.colorNode = rgb.mul( U.gain ).add( vec3( 1.0, 0.52, 0.16 ).mul( fall ).mul( U.halo ) ).mul( U.alpha );
	m.opacityNode = a.mul( e ).mul( U.alpha );
	m.userData.u = U;
	return m;

}

/**
 * 贴地尘团（一层）：单帧精灵（归一过的中性灰）+ 扭曲（脚上少扭，不乱飘）+ 溶解。膨胀由配方缩放面片（以脚为锚点）。
 * base：精灵里尘团的脚在图里的哪一行（清单的 base）。uniform：t · amp · threshold · fade（溶解）· appear · tint 环境色 · warm 火光（前段）。
 */
export function dustMaterial( { dust, tiles, base } ) {

	const U = { t: uniform( 0 ), amp: uniform( 0 ), threshold: uniform( 0 ), fade: uniform( 1 ), appear: uniform( 1 ), tint: uniform( new Vector3( 0.5, 0.45, 0.4 ) ), warm: uniform( new Vector3( 0, 0, 0 ) ) };
	const m = premult( new SpriteNodeMaterial() );
	const { u, v } = quadUV(), t = U.t;
	const d = flow( tiles, u, v, 0.5, t.mul( 0.05 ), t.mul( - 0.10 ) );
	const k = one( smoothstep( base - 0.25, base, v ) ).mul( U.amp );
	const s = sprite( dust, u.add( d.x.mul( k ) ), v.add( d.y.mul( k ) ) );
	const n = texture( tiles, vec2( u.mul( 0.8 ).add( 0.7 ), v.mul( 0.8 ).add( t.mul( 0.16 ) ) ) ).g;
	const mm = smoothstep( U.threshold.sub( 0.5 ), U.threshold, n.mul( 0.6 ).add( s.a.mul( 0.4 ) ) ).mul( U.fade ).mul( U.appear );
	// 火在尘团上方：火光除了按自阴影明暗照亮，再给暗面补一层（0.18），不然头几帧火团底下是一坨黑烟（阶段 2 第 3 版看到的）
	m.colorNode = s.rgb.mul( U.tint.add( U.warm ) ).add( U.warm.mul( s.a ).mul( 0.18 ) ).mul( mm );
	m.opacityNode = s.a.mul( mm );
	m.userData.u = U;
	return m;

}

/**
 * 地面贴花（一层，普通网格、面朝上）：焦痕 + 放射裂纹 + 刚炸完时发烫的裂缝，合在一张面片里。
 * 贴图（数据）：R 焦痕明暗（开平方存）· G 焦痕不透明度 · B 裂纹遮罩。
 * uniform：opacity · grow 从中心往外长出来的半径（0..1.3）· glow 裂缝的热度（> 1 橙黄，→ 0 冷成暗缝；亮度封顶 1.1，不发白）·
 *   erode 末段被噪声啃掉的进度 0..1 · tint 焦痕颜色。
 */
export function scorchDecalMaterial( { decal, tiles } ) {

	const U = { opacity: uniform( 1 ), grow: uniform( 1.3 ), glow: uniform( 0 ), erode: uniform( 0 ), tint: uniform( new Vector3( 0.05, 0.04, 0.035 ) ) };
	const m = premult( new MeshBasicNodeMaterial() );
	const q = uv(), d = texture( decal, q );
	const r = q.sub( 0.5 ).length().mul( 2 );
	const reveal = one( smoothstep( U.grow.sub( 0.3 ), U.grow, r ) );
	const n = texture( tiles, q.mul( 1.5 ) ).g;
	const th = U.erode.mul( 1.3 );
	const keep = smoothstep( th.sub( 0.3 ), th, n.mul( 0.6 ).add( d.g.mul( 0.4 ) ) ).mul( reveal ).mul( U.opacity );
	const crack = d.b.mul( keep );
	const a = max( d.g.mul( 0.92 ), d.b ).mul( keep );
	const hot = mix( vec3( 1.0, 0.16, 0.02 ), vec3( 1.0, 0.46, 0.08 ), sat( U.glow.sub( 1 ) ) ).mul( min( U.glow, 1.1 ) );
	m.colorNode = U.tint.mul( d.r.mul( d.r ).mul( 6 ).add( 0.25 ) ).mul( one( d.b.mul( 0.85 ) ) ).mul( a ).add( hot.mul( crack ) );
	m.opacityNode = a;
	m.userData.u = U;
	return m;

}
