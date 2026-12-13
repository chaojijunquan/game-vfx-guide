// meteor-core.js —— D6「预警法阵 → 陨石」的纯逻辑与常数（不依赖 three，node 单测直接跑）
//
// 出处（都是自己重写，没有照搬代码）：
//   C06 节拍表：iamtechartist spell-vfx-pack stage.js 的 meteor { rise 0.5, call 1.5, sight 1.9, hit 3.3, land 4.6, end 8.4 }（MIT，G2 §1.5）——
//       画面各层都是「距节拍多少秒」的纯函数，同一张表驱动；这里压到 3.6 s（见 METEOR_BEATS 的说明）
//   M12 法阵：ultra-elements Sigils 的思路（MIT，G2 §1.2 R13）—— 笔画按弧长揭示；线宽至少 0.6 px，不够的宽度折成亮度（lineFold）
//   C13 冲击壳：ultra-elements Shockwaves（MIT，G2 §1.2 R12）—— r = r0 + (r1 − r0)·x^0.4（Sedov-Taylor r ∝ t^0.4），自发光 (1 − x)³
//   M13 地面环：tslfx shape（MIT，G4 R9a）的粗细 1 → 0（easeOutCubic）；半径改跟冲击壳走 x^0.4（环就是壳贴地的那一圈）
//   C09 地裂 / 碎石：直接用 slam-core.js 的 crackLayout / rasterizeCracks / rockSeed / rockPose（传本文件的 METEOR_GROUND 参数，不改 D5 的常数）
// 预警红（vfx-matrix §5 第 3 条保留色）：专用于「危险 / 不可挡」，和火的 accent #b3200a 明度拉开 >= 30%（WARN_RED 的 L* 比它高 30% 以上，单测核对）。
export { crackLayout, rasterizeCracks, rockSeed, rockPose, landingOffset } from './slam-core.js';

const clamp01 = ( x ) => Math.min( 1, Math.max( 0, x ) );
export const easeOutCubic = ( x ) => 1 - Math.pow( 1 - clamp01( x ), 3 );
export const smooth01 = ( x ) => {

	const k = clamp01( x );
	return k * k * ( 3 - 2 * k );

};

/** 原节拍表（秒，spell-pack meteor）。 */
export const METEOR_SOURCE_BEATS = Object.freeze( { rise: 0.5, call: 1.5, sight: 1.9, hit: 3.3, land: 4.6, end: 8.4 } );

/**
 * 压到 3.6 s 的节拍表（秒，从施放起）。不是整表等比缩（等比缩 0.43 倍会让 sight → hit 只剩 0.6 s，读不出「还剩多久」）：
 *   命中前一段 3.3 s → 1.6 s（× 0.48）、命中后 5.1 s → 2.0 s（× 0.39；N3 地面段 2–3.4 s 的下限），sight → hit 保持 1.45 s
 *   （原表 1.4 s；N12「陨石 sight 早 1.4 s」）；rise → call 是法阵外圈画完（0.12 s），之后法阵内圈、六芒星、刻度、符文继续按弧长画到 0.6 s。
 * 预警圈第 0.025 s 读得出（外圈画过一半，SIGIL.ring.readable），到命中 1.575 s（>= 1.4 s，设计书 §3.2 D6 行；N12 0.8–1.8 s）；
 * 命中在总长的 44%（N7「峰值放在总长约 50% 处」）。
 */
export const METEOR_BEATS = Object.freeze( { rise: 0, call: 0.12, sight: 0.15, hit: 1.6, land: 2.15, end: 3.6 } );

/** 原表时刻 → 压缩后时刻（分段线性；单调）。 */
export function compressBeat( tSrc ) {

	const S = METEOR_SOURCE_BEATS, D = METEOR_BEATS;
	const keys = [ [ 0, 0 ], [ S.rise, D.rise ], [ S.call, D.call ], [ S.sight, D.sight ], [ S.hit, D.hit ], [ S.land, D.land ], [ S.end, D.end ] ];
	if ( tSrc <= 0 ) return 0;
	for ( let i = 1; i < keys.length; i ++ ) {

		const [ a0, b0 ] = keys[ i - 1 ], [ a1, b1 ] = keys[ i ];
		if ( tSrc <= a1 ) return a1 === a0 ? b1 : b0 + ( b1 - b0 ) * ( tSrc - a0 ) / ( a1 - a0 );

	}

	return D.end;

}

/** 预警红（sRGB）与它下面的暗衬（亮场靠暗衬读出明暗结构）。 */
export const WARN_RED = 0xff3346;
export const WARN_DARK = 0x1c0306;
/** sRGB 十六进制 → CIE L*（明度，0..100）。 */
export function lightnessL( hex ) {

	const lin = ( c ) => ( c <= 0.04045 ? c / 12.92 : Math.pow( ( c + 0.055 ) / 1.055, 2.4 ) );
	const r = lin( ( ( hex >> 16 ) & 255 ) / 255 ), g = lin( ( ( hex >> 8 ) & 255 ) / 255 ), b = lin( ( hex & 255 ) / 255 );
	const Y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
	return Y > 216 / 24389 ? 116 * Math.cbrt( Y ) - 16 : Y * 24389 / 27;

}

/**
 * 法阵（M12）与预警圈（N12）。尺寸米、时间秒（从施放起）。
 *   radius   预警圈半径 = 判定范围 = 冲击壳与贴地环最终扩到的半径（N3「范围形状必须等于判定形状」：环前沿停在预警圈上）
 *   ring     外圈（预警红）：rise → call 按弧长画一圈（两头同时从 0° 往两边画、在 180° 合拢），halfWidth 线半宽；
 *            readable 揭示到这个比例算「读得出」（预警到命中的计时起点）
 *   fill     倒计时：call → hit 一圈红色前沿从圆心推到外圈（推到外圈 = 砸下来），身后留一层很淡的红
 *   strokes  法阵笔画的揭示窗口 [起, 止]（秒）：内圈、六芒星 6 笔（依次）、刻度 24 格（依次）、符文 12 格（依次）
 *   spin     内圈符文带转速、六芒星反转速度（rad/s）；pulse 外圈呼吸频率（Hz，N12 <= 2 Hz）与幅度
 *   minPx    细线最小屏幕宽度（像素）：不足时按宽度折成亮度（ultra Sigils：0.6 px）
 *   burn     命中后法阵收掉的时长（秒）：0 = 命中那一帧收掉，冲击的地面层同一帧接上（不留几帧两张地面层叠着，overdraw）
 *   preFade  收尾（ART-D6-FIX P1-5）：命中前 preFade 秒起，金色笔画与暗衬从外往里收拢到圆心（sigilCollapse 0 → 1，收拢前沿是一圈软边，
 *            各处消失的时刻按半径错开，不是整片同一帧变暗）；预警红外圈和倒计时一直满亮到命中前一帧，外圈只把线宽、红晕收紧，命中那一帧整张收掉
 *            （原来按噪声一块块烧没：1.50–1.55 s 碎成红金斑块、溢出圈外，命中前约 0.07 s 预警就没了）
 */
export const SIGIL = Object.freeze( {
	radius: 2.0,
	half: 2.35, // 地面面片半边长（米）
	ring: Object.freeze( { reveal: Object.freeze( [ 0, 0.12 ] ), halfWidth: 0.034, readable: 0.5 } ),
	fill: Object.freeze( { from: 0.12, to: 1.6, edge: 0.035, tint: 0.07 } ),
	strokes: Object.freeze( {
		inner: Object.freeze( [ 0.05, 0.3 ] ), hex: Object.freeze( [ 0.12, 0.48 ] ), ticks: Object.freeze( [ 0.2, 0.46 ] ), runes: Object.freeze( [ 0.26, 0.6 ] ),
		halfWidth: 0.016
	} ),
	geometry: Object.freeze( { inner: 0.8, innerB: 0.74, hex: 0.74, ticksIn: 0.84, ticksOut: 0.92, runeIn: 0.56, runeOut: 0.7, ticks: 24, runes: 12 } ),
	spin: Object.freeze( { runes: 0.42, hex: - 0.26 } ),
	pulse: Object.freeze( { hz: 1.5, depth: 0.16 } ),
	minPx: 0.6, dim: 0.28,
	burn: 0, preFade: 0.3,
	gold: 0xffc46a, goldCore: 0xfff0c8
} );

/** 外圈揭示比例（0..1）：rise → call，easeOutCubic（下笔快、合拢时收住）。 */
export function ringReveal( t, S = SIGIL ) {

	const [ a, b ] = S.ring.reveal;
	return easeOutCubic( ( t - a ) / ( b - a ) );

}

/** 预警圈「读得出」的时刻（秒）：外圈揭示到 readable 的那一刻（easeOutCubic 求逆）。 */
export function warnReadableAt( S = SIGIL ) {

	const [ a, b ] = S.ring.reveal;
	const k = 1 - Math.cbrt( 1 - S.ring.readable );
	return a + ( b - a ) * k;

}

/** 某一组笔画在 t 时的揭示比例 0..1（线性：一笔一笔按顺序画，组内第 i 笔在 [i/n, (i+1)/n] 里画完）。 */
export function strokeReveal( t, win ) {

	return clamp01( ( t - win[ 0 ] ) / ( win[ 1 ] - win[ 0 ] ) );

}

/** 倒计时前沿（0 圆心 → 1 外圈）：call → hit 线性（玩家按速度估「还剩多久」，线性最好读）。 */
export function countdown( t, S = SIGIL ) {

	return clamp01( ( t - S.fill.from ) / ( S.fill.to - S.fill.from ) );

}

/** 外圈呼吸（乘在外圈亮度上）：<= 2 Hz 的正弦，幅度 depth。 */
export function ringPulse( t, S = SIGIL ) {

	return 1 - S.pulse.depth * 0.5 * ( 1 - Math.cos( 2 * Math.PI * S.pulse.hz * t ) );

}

/**
 * 预警（外圈 + 倒计时）在不在（0 / 1，t 从施放起）：一直满亮到命中前一帧，命中那一帧（burn = 0）收掉，冲击的地面层同一帧接上。
 * 收尾的「收紧」交给 sigilCollapse（笔画收拢、外圈线宽与红晕收紧），这里不再整体淡（整张一起淡 = 一次明暗跳变，连放时每发一次）。
 */
export function sigilFade( t, hit = METEOR_BEATS.hit, S = SIGIL ) {

	return t < hit + S.burn - 1e-9 ? 1 : 0;

}

/** 收尾进度（0..1）：命中前 preFade 秒起 smoothstep 升到 1（命中那一刻）；笔画与暗衬按它从外往里收拢到圆心，外圈线宽 / 红晕按它收紧。 */
export function sigilCollapse( t, hit = METEOR_BEATS.hit, S = SIGIL ) {

	return smooth01( ( t - ( hit - S.preFade ) ) / S.preFade );

}

/**
 * 细线抗锯齿的「折成亮度」（ultra Sigils：最少 0.6 px）：线全宽 widthPx 像素不足 minPx 时，画成 minPx 宽、亮度乘 widthPx / minPx。
 * 返回 { width（实际画多宽，像素）, gain（亮度倍率 0..1） }。着色器里同一个算法（fwidth 换算米 → 像素）。
 */
export function lineFold( widthPx, minPx = SIGIL.minPx ) {

	if ( ! ( widthPx > 0 ) ) return { width: minPx, gain: 0 };
	return widthPx >= minPx ? { width: widthPx, gain: 1 } : { width: minPx, gain: widthPx / minPx };

}

/** 落地前的光照预告（0..1）：陨石越近，法阵中心的暖光池越亮（sight → hit，三次方升）。 */
export function approachGlow( t, B = METEOR_BEATS ) {

	const u = clamp01( ( t - B.sight ) / ( B.hit - B.sight ) );
	return u * u * u;

}

/**
 * 陨石飞行（C13 前半）：从天上的起点到落点，sight → hit 用 flight 秒。路程 s(u) = d · (lunge · u + (1 − lunge) · u²)（越飞越快，不减速）。
 * 起点相对落点：ahead 沿「相机看过去」的反方向退远（从远处砸过来）、side 横向、up 高度；实际方向由示范按舞台轴给。
 *   radius 陨石火团半径（米）；tail 火舌长 = clamp(速度 × perSpeed, min, max)；light 跟随光强（随接近升）。
 *   contact  命中那一刻火团的可见半径（米）：公告板边长 radius × head.size × 1.12（竖向），火团占公告板的 FIRE_BALL.inner 0.6 × 贴图里 0.78 ≈ 0.47 →
 *            半径 ≈ 0.44 × 5 × 1.12 × 0.47 / 2 ≈ 0.58，去掉软边按 0.5 记
 *   endLift  火团中心落到离地这么高（米）就算命中（ART-D6-FIX P1-6）：小于 contact，火团底边插进地面 —— 命中前几帧就看得到陨石砸进地里；
 *            插进去的那截由公告板的贴地软边（按世界高度在离地 0.22 m 内淡到 0）接住，不被地面深度切出水平直边。
 *            原来 0.55（底边悬在地面上方，近景看火团中心在半高处、爆炸在半空生成）
 */
export const METEOR_FLIGHT = Object.freeze( {
	flight: METEOR_BEATS.hit - METEOR_BEATS.sight,
	lunge: 0.45,
	start: Object.freeze( { away: 22, side: - 14, up: 7.5 } ),
	radius: 0.44,
	head: Object.freeze( { size: 5.0, gain0: 0.55, gain1: 1.25, halo0: 0.12, halo1: 0.34, stretch: 0.8 } ),
	tail: Object.freeze( { width: 4.2, root: 0.16, perSpeed: 0.2, min: 2.2, max: 6.2, gain: 1.5 } ),
	smoke: Object.freeze( { spacing: 1.0, lowSpacing: 0.5, minScreen: 0.35, life: Object.freeze( [ 0.7, 1.0 ] ), width: Object.freeze( [ 0.26, 0.5 ] ) } ),
	embers: Object.freeze( { rate: 46, life: Object.freeze( [ 0.35, 0.8 ] ), speed: Object.freeze( [ 1.2, 4.2 ] ), size: Object.freeze( [ 0.07, 0.15 ] ) } ),
	light: Object.freeze( { peak0: 1.5, peak1: 9, distance: 11, color: 0xff8a3a } ),
	contact: 0.5,
	endLift: 0.26
} );

/**
 * 被限流的一发（ART-D6-FIX P2）：读成「暗画的弱化版」，不是无火的飞石。
 *   fire   火团头、火舌的亮度倍率（放行的一发 = 1）：还有火色，但不发亮、没有光晕、不点灯、不拖烟；公告板再小一号（size）
 *   shake  命中震屏倍率：连放时每 0.3 s 一次满幅震屏，正午近景里画面里的高反差边（木桩、地砖）跟着抖，也是明暗跳变的来源之一
 *   blast  哑火爆炸的亮度（命中那一下的暗火）与烟量倍率（正午连放时一发发的烟积成一大片灰雾）
 */
export const METEOR_DIM = Object.freeze( { fire: 0.42, size: 0.7, shake: 0.25, blast: 0.36, smoke: 0.45 } );

/** 飞行进度 u（0..1）→ 走过的路程比例。 */
export function flightProgress( u, F = METEOR_FLIGHT ) {

	const k = clamp01( u );
	return F.lunge * k + ( 1 - F.lunge ) * k * k;

}

/** 飞行速度（米 / 秒）：路程 d、进度 u。 */
export function flightSpeed( u, d, F = METEOR_FLIGHT ) {

	return d * ( F.lunge + 2 * ( 1 - F.lunge ) * clamp01( u ) ) / F.flight;

}

/**
 * 冲击（C13 + C01 + M13，t 从命中起）。
 *   shell   冲击壳（ART-D6-FIX P1-4 改成贴地气浪）：r = r0 + (r1 − r0)·x^0.4、life 秒；一圈往外推的矮墙（不是罩住火团的半球）：
 *           高 = min(半径 × height, maxHeight)，墙顶软边、贴地一圈也软；自发光 (1 − x)³，透明度 (1 − x)³（随扩张快速淡掉）
 *   ring    贴地冲击环：半径跟冲击壳（x^0.4），带宽 width0 → width1（easeOutCubic），前 30% 寿命不淡、之后边收细边淡
 *   blast   爆炸面片：size 边长、lift 离地（ART-D6-FIX P1-6：0.12 → −0.06，火团中心压在接触点上，从地面往上翻，贴地软边 0.12 m 接住；软边按真实离地高度算，见 C13 groundSoft 的 offU）；gain 火的亮度；lead 从爆炸序列的第几秒起播（命中那一帧火团头收掉、爆炸接上，所以命中那一帧就得和火团头一样大：
 *           ART-D6-FIX 从 0.03 改 0.12 s，第 6 帧左右的火团半径 ≈ 火团头的可见半径）；flash 辉光包络（过闪光限流）
 *   crater  焦坑半径；char 焦黑地半径；heat 缝里的余热冷却时间常数（秒）
 *   life    实例回收（命中后）：= end − hit
 */
export const METEOR_IMPACT = Object.freeze( {
	shell: Object.freeze( { r0: 0.2, r1: 2.0, life: 0.45, height: 0.2, maxHeight: 0.36 } ),
	ring: Object.freeze( { life: 0.62, width0: 0.7, width1: 0.24 } ),
	blast: Object.freeze( { size: 2.7, grow: 4.2, growT: 0.6, lift: - 0.06, gain: 0.56, smoke: 0.8, lead: 0.12, leadSprite: 0.24, fire0: 0.92, liftSprite: 0.12, boost: 1.5, boostTau: 0.07, dim: 1.5, flash: Object.freeze( { attack: 0, hold: 0.03, release: 0.16, peak: 0.12 } ) } ),
	dust: Object.freeze( { size: 5.6, squash: 0.72, delay: 0.42, life: 1.45, alpha: 0.85, color: 0xa8957e } ),
	crater: 0.62, char: 1.35, heat: 0.55,
	light: Object.freeze( { intensity: 7, distance: 9, attack: 0, hold: 0.06, release: 0.9, lift: 0.8, rise: 0.2 } ),
	// shake（ART-D6-FIX P0-1）：0.9 → 0.6。震屏按 trauma² 走（0.81 → 0.36），正午近景里木桩、地砖的高反差边跟着 12–19 Hz 抖，
	// 命中后逐帧亮暗交替（seed 3、gap 0.3 实测 5.20–5.28 s 连续 6 帧各翻一次 = 3 次 / 秒）；比 D5 落地（0.55）略重，仍是全套最重的一下
	hit: Object.freeze( { power: 2, shake: 0.6, hitStop: 0.08 } ),
	life: METEOR_BEATS.end - METEOR_BEATS.hit
} );

/**
 * 一发陨石申请几份闪光额度（Director.requestFlash 每份占 1 秒窗口里的一个名额，3 个封顶）。首版近景实测一发读出 2 次明暗跳变
 * （陨石逼近把画面照亮 → 命中前后的火光起落一对；爆炸翻滚、碎屑飞出又一对），所以按 2 份申请、要么全放行要么全不放行。
 * ART-D6-FIX2 修掉命中那一帧的暗谷（跟随光交给冲击的光源、爆炸从火团头的亮度起步再单调回落）后单发近景读 1，仍按 2 份申请：
 * 命中段在 1 秒窗里占 2 个名额，同一秒里别的特效只剩 1 个（留余量，不按刚好够用申请）。
 * D6 里整招在法阵出场时一次申请 1（法阵笔画画出来那一下）+ 这 2 份，被拒 / 没过闪光闸的那几发整招暗画 / 哑火。
 */
export const METEOR_FLASH_UNITS = 2;

/**
 * 一发整招在画面上会读出明暗跳变的两段（秒，相对施放；ART-D6-FIX P0-1）：
 *   法阵出场（笔画画出来，0 → strokes.runes 止）、陨石逼近 → 命中 → 冲击（命中前 0.15 s 到命中后 0.75 s：越来越亮的火团、命中的火光起落、气浪、扬尘浓起来）。
 * Director.requestFlash 按「申请那一刻」记 1 秒窗口，可这一发的冲击要在 1.6 s 后才亮：上一发的冲击会和下一发放行的法阵落进同一个 1 秒窗
 * （high 档正午近景 seed 7、gap 0.4 实测 4 次 / 秒：1.68–1.82 s 是第一发的冲击两对，2.33–2.62 s 是 2.4 s 放行的法阵出场 + 同时落地的哑火震屏）。
 */
export function meteorFlashSpans( t0 = 0, hitAt = METEOR_BEATS.hit, S = SIGIL ) {

	return [ [ t0, t0 + S.strokes.runes[ 1 ] ], [ t0 + hitAt - 0.15, t0 + hitAt + 0.75 ] ];

}

/** 闪光段之间至少隔开多少秒：测量器（WCAG 2.3.1 近似）按 1 秒闭区间滑窗数，多留 0.1 s 余量（实际帧时刻抖动、读回 1–3 帧延迟）。 */
export const METEOR_FLASH_SEPARATION = 1.1;
/** 任意一个 separation 宽的窗里最多落几段闪光（每段按 1 次算：单发近景实测法阵出场 + 命中合起来读 1 次，按段数算是往严里算）。 */
export const METEOR_FLASH_CAP = 2;

/** spans 里有没有 cap + 1 段（至少一段是 mine 的）能被同一个 sep 宽的窗同时碰到：max(起) − min(止) <= sep。 */
function crowded( mine, others, cap, sep ) {

	const all = mine.map( ( s ) => [ s, true ] ).concat( others.map( ( s ) => [ s, false ] ) );
	const k = cap + 1, pick = [];
	const walk = ( from ) => {

		if ( pick.length === k ) {

			if ( ! pick.some( ( x ) => x[ 1 ] ) ) return false;
			let a = - Infinity, b = Infinity;
			for ( const [ s ] of pick ) {

				a = Math.max( a, s[ 0 ] );
				b = Math.min( b, s[ 1 ] );

			}

			return a - b <= sep + 1e-9; // 浮点：恰好隔 sep 的也算挤（大时刻上 15.95 − 14.85 会算成 1.0999…）

		}

		for ( let i = from; i < all.length; i ++ ) {

			pick.push( all[ i ] );
			const hit = walk( i + 1 );
			pick.pop();
			if ( hit ) return true;

		}

		return false;

	};

	return walk( 0 );

}

/**
 * 闪光闸（ART-D6-FIX P0-1「同一窗口只放一次峰值」；ART-D6-FIX2 改成按段数限、按 director 共享）：
 * 一发整招的两段闪光（meteorFlashSpans）加上之前放行的各发的段，任意一个 separation（1.1 s）宽的窗里最多 cap（2）段才放行；
 * 放行的再去 Director 申请 1 + METEOR_FLASH_UNITS 份额度（全局还要跟别的特效分）；没放行的整招暗画 / 哑火。
 *   原来要求「和已放行的每一段都隔开 > 1.1 s」：放行的两发至少隔 3.45 s（gap 2.5 s 时隔一发哑一发）。
 *   现在：一发自己的两段已占 2，第三段（上一发的命中段或下一发的法阵段）不能落进同一个窗 → 放行的两发隔 > 2.0 s 就行
 *   （gap 2.5 / 3.0 s 每发都放行，连放 0.3 s 一发时每 2.1 s 放行一发）；1 秒窗里仍最多 1 发放行，读数按段数算 <= 2 次 / 秒。
 * 纯逻辑：admits(t, hitAt) 只问不记，grant(t, hitAt) 记下放行的那一发；时间倒退（director.reset / 实验室 seek）时自动清空。
 * 游戏里多个施法者要共用同一个闸：用 meteorFlashGate(director) 取（按 director 各一个）；M12 法阵按 1 + METEOR_FLASH_UNITS 份申请时自动接这个闸。
 */
export class MeteorFlashGate {

	constructor( { separation = METEOR_FLASH_SEPARATION, hitAt = METEOR_BEATS.hit, cap = METEOR_FLASH_CAP } = {} ) {

		this.separation = separation;
		this.hitAt = hitAt;
		this.cap = cap;
		this.granted = []; // { t, spans }

	}

	_rewind( t ) {

		const last = this.granted[ this.granted.length - 1 ];
		if ( last && t < last.t - 1e-6 ) this.granted.length = 0;

	}

	admits( t, hitAt = this.hitAt ) {

		this._rewind( t );
		const others = [];
		for ( const g of this.granted ) others.push( ...g.spans );
		return ! crowded( meteorFlashSpans( t, hitAt ), others, this.cap, this.separation );

	}

	grant( t, hitAt = this.hitAt ) {

		this._rewind( t );
		this.granted.push( { t, spans: meteorFlashSpans( t, hitAt ) } );
		// 只留还可能和以后的段挤进同一个窗的（最晚一段的止 >= t − separation）
		while ( this.granted.length && Math.max( ...this.granted[ 0 ].spans.map( ( s ) => s[ 1 ] ) ) < t - this.separation - 1e-9 ) this.granted.shift();

	}

	reset() {

		this.granted.length = 0;

	}

}

const gates = new WeakMap();

/** 按 director 共享的闪光闸（同一个 director 里的所有施法者共用；不跨 director）。 */
export function meteorFlashGate( owner ) {

	let g = gates.get( owner );
	if ( ! g ) gates.set( owner, g = new MeteorFlashGate() );
	return g;

}

/** 按份申请闪光：全部放行才返回放行系数（取最小），任何一份被拒就返回 0。request 是 Director.requestFlash。 */
export function requestFlashUnits( request, units = METEOR_FLASH_UNITS ) {

	let k = 1;
	for ( let i = 0; i < units; i ++ ) {

		const g = request( 1 );
		if ( g <= 0 ) return 0;
		k = Math.min( k, g );

	}

	return k;

}

/**
 * 贴地层的叠放次序（ART-D6-FIX2 P1）：冲击地面（焦坑、熔缝、贴地环）和预警法阵都是 RENDER_ORDER.ground 上不写深度的平面，同一个 renderOrder 时
 * three 按「离相机远近」排，连放时新一发的冲击地面常被前几发留下的焦坑、法阵盖住（贴地环看不见，只剩冲击壳读成一圈玻璃矮墙）。
 * 改成按出场先后排：冲击地面在 band.impact 里、预警法阵在 band.telegraph 里（法阵是读招信息，总在冲击地面上面），各自越新越靠上。
 * 出场时按 director 上的出场序号把在场的同类按先后重排一遍（相对次序不变，序号只增不减；同一次重放同样的序号 → 同样的画面）。
 */
export const GROUND_STACK = Object.freeze( { impact: Object.freeze( [ 0, 0.45 ] ), telegraph: Object.freeze( [ 0.5, 0.95 ] ), step: 0.05 } );
const groundSeqs = new WeakMap();

/** 下一个出场序号（按 director 各自计数，不跨实验室 / 游戏里的不同 director 共享）。 */
export function nextGroundSeq( owner ) {

	const n = ( groundSeqs.get( owner ) || 0 ) + 1;
	groundSeqs.set( owner, n );
	return n;

}

/** n 个同类贴地层（按出场先后，旧 → 新）的 renderOrder 偏移：band 起点起每个 step，超出 band 的都压在 band 终点。 */
export function groundStackOffsets( n, band, step = GROUND_STACK.step ) {

	const out = [];
	for ( let i = 0; i < n; i ++ ) out.push( Math.min( band[ 1 ], band[ 0 ] + i * step ) );
	return out;

}

/** 把 director 里在场的 kind 类贴地层按出场序号重排 renderOrder（base = RENDER_ORDER.ground）。实例上要有 groundKind、groundSeq、groundMesh。 */
export function restackGround( director, kind, base ) {

	const list = director._all.filter( ( i ) => i.groundKind === kind && i.slot && i.slot.active && i.groundMesh ).sort( ( a, b ) => a.groundSeq - b.groundSeq );
	const off = groundStackOffsets( list.length, GROUND_STACK[ kind ] );
	list.forEach( ( inst, k ) => {

		inst.groundMesh.renderOrder = base + off[ k ];

	} );
	return list.length;

}

/**
 * 爆炸面片的边长与火的亮度倍率（ART-D6-FIX2 P1 / P2；t 从命中起，k 放行系数，grow 关掉时不长）：
 *   size  命中那一刻 = blast.size（爆炸的火团和陨石火团头一样大），growT 秒里 easeOutCubic 长到 blast.grow（参考仓成品的爆炸约是火团的 3 倍）；
 *   gain  命中那一刻 1 + boost（火从火团头的亮度起步：blast.gain × (1 + boost) >= 火团头 head.gain1），按 boostTau 指数回落，
 *         再按 (size0 / 当前 size)^dim 随长大变暗（越散越凉，亮核不随面积涨，近景高亮不超线）—— 对 t 单调不增，命中之后不会再亮一次。
 * 原来（ART-D6-FIX）命中那一帧火团头收掉、爆炸从 lead 0.12 s 起播：火只有火团头的一半亮（0.56 对 1.25）、跟随光同时熄掉，
 * 命中那一帧是整段最暗的一帧（近景 seed 1 平均亮度 −12%、高亮 1.23% → 0.05%），之后 +3–+6 帧爆炸长起来又亮一次 → 单发近景读 2 次闪光。
 */
export function blastEnvelope( t, k = 1, grow = true, B = METEOR_IMPACT.blast ) {

	const g = grow ? easeOutCubic( Math.max( 0, t ) / B.growT ) : 0;
	const size = B.size + ( B.grow - B.size ) * g;
	const gain = ( 1 + B.boost * k * Math.exp( - Math.max( 0, t ) / B.boostTau ) ) * Math.pow( B.size / size, B.dim );
	return { size, gain };

}

/** 按弧长揭示的「在不在」（0..1，x 是这一点的弧长比例 0..1，reveal 揭示比例）：软边 soft 放在 reveal 之外 —— reveal = 1 时 x = 1 处也是 1（整圈合拢，没有缺口）。
 *  M12 着色器里外圈、内双圈、六芒星、符文带都按这个式子（ART-D6-FIX2 P2：原来 1 − smoothstep(reveal − soft, reveal, x)，合拢处留约 4.3° 缺口）。 */
export function revealOn( x, reveal, soft ) {

	const e1 = reveal * ( 1 + soft ), e0 = e1 - soft;
	return 1 - smooth01( ( x - e0 ) / ( e1 - e0 ) );

}

/** 冲击壳半径（米）：r0 + (r1 − r0)·x^0.4，x = t / life。 */
export function shellRadius( t, S = METEOR_IMPACT ) {

	const C = S.shell, x = clamp01( t / C.life );
	return C.r0 + ( C.r1 - C.r0 ) * Math.pow( x, 0.4 );

}

/** 冲击壳自发光（0..1）：(1 − x)³。 */
export function shellGlow( t, S = METEOR_IMPACT ) {

	const x = t / S.shell.life;
	return x < 0 || x >= 1 ? 0 : Math.pow( 1 - x, 3 );

}

/** 冲击壳透明度（0..1）：头 0.03 s 升起，之后 (1 − x)³（随扩张快速淡掉：扫到一半半径以外时已经很淡）。 */
export function shellAlpha( t, S = METEOR_IMPACT ) {

	const x = t / S.shell.life;
	if ( x < 0 || x >= 1 ) return 0;
	return Math.min( 1, t / 0.03 ) * Math.pow( 1 - x, 3 );

}

/** 冲击壳（贴地气浪）的墙高（米）：半径 × height，封顶 maxHeight（矮墙，火团从墙里冒出来，不被罩住）。 */
export function shellHeight( t, S = METEOR_IMPACT ) {

	return Math.min( shellRadius( t, S ) * S.shell.height, S.shell.maxHeight );

}

/** 贴地环的半径（米）：和冲击壳同一条 x^0.4（环是壳贴地的那一圈），寿命 ring.life。 */
export function groundRingRadius( t, S = METEOR_IMPACT ) {

	return shellRadius( Math.min( t, S.shell.life ), S );

}

/** 贴地环带宽（米）：width0 → width1，easeOutCubic。 */
export function groundRingWidth( t, S = METEOR_IMPACT ) {

	const R = S.ring;
	return R.width1 + ( R.width0 - R.width1 ) * ( 1 - easeOutCubic( t / R.life ) );

}

/** 贴地环透明度：命中第一帧就满，前 30% 不动，之后边收细边淡（不留一圈细线）。 */
export function groundRingFade( t, S = METEOR_IMPACT ) {

	const x = t / S.ring.life;
	if ( x < 0 || x >= 1 ) return 0;
	return 1 - Math.pow( clamp01( ( x - 0.3 ) / 0.7 ), 1.25 );

}

/** 缝里的余热（0..1）：命中时满，按 heat 秒指数冷却（橙 → 红 → 暗）。 */
export function crackHeat( t, S = METEOR_IMPACT ) {

	return t < 0 ? 0 : Math.exp( - t / S.heat );

}

/** 地面层整体的淡出（0..1）：命中后到 life 末尾的最后 0.55 s 淡完。 */
export function groundFade( t, S = METEOR_IMPACT ) {

	return 1 - smooth01( ( t - ( S.life - 0.55 ) ) / 0.55 );

}

/** 地裂与碎石的参数（传给 slam-core 的 crackLayout / rasterizeCracks / rockSeed / rockPose；D5 的 SLAM 不变）。 */
export const METEOR_GROUND = Object.freeze( {
	cracks: Object.freeze( { count: Object.freeze( [ 6, 8 ] ), branch: 0.62, depth: 2, length: Object.freeze( [ 1.0, 2.05 ] ), step: 0.1,
		halfWidth: Object.freeze( [ 0.022, 0.07 ] ), reveal: 0.14, hold: 0.3, fade: 1.2, extent: 2.3 } ),
	rocks: Object.freeze( { count: 12, gravity: 18, speed: Object.freeze( [ 4.0, 8.4 ] ), size: Object.freeze( [ 0.06, 0.16 ] ), life: Object.freeze( [ 0.95, 1.5 ] ),
		bounce: 0.3, friction: 0.5 } )
} );

/**
 * 各档开关与数量（high 档基数；粒子再乘 Director 的档位发射乘子 1 / 0.6 / 0.3）。
 *   compute   K05 compute 击飞：只在 high 且 WebGPU 后端（设计书 §3.2 D6 行）；否则用 quarks 爆散 debris 代替
 *   shell     冲击壳（只 high：med / low 少一层 overdraw，近景实测 med 带壳读 5 层超出 med 上限 4）；dust 贴地尘团面片（只 high：med / low 少一层 overdraw）；smoke 陨石烟迹（三档都有，暗层，亮场靠它）
 *   tail      陨石的火舌公告板（low 不画，ART-D6-FIX P1-3：落地前火团 + 火舌 + 预警法阵三张面片叠在一起，low 全画面 overdraw 顶到上限 3；
 *             low 靠火团 + 烟迹读出轨迹）
 *   embers    陨石掉的余烬与命中后的飘散余烬（low 不出）；rocks 碎石块数、rockScale 碎石尺寸倍率（飞过爆炸时叠的面积小一点）；crackTex 地裂数据贴图边长
 *   blastScale 爆炸面片尺寸倍率（low 0.8：爆炸 + 地面 + 碎石叠 3 层正好顶到 low 上限 3，缩一点让碎石崩出点落在面片外，留 1 层余量）
 *   debris    quarks 爆散（compute 不开时的替身；low 不出：爆炸 + 地面已经两层，再叠火星超出 low 的 overdraw 余量，只留碎石）
 *   smoke / smokeOut  low 档单帧烟团的烟量倍率、从爆炸时间线的哪一段（0..1）开始散（ART-D6-FIX P2：余韵三档逐级递减，原来 low 在 2.5 s 还剩一团烟、med 已经散完）
 */
export const METEOR_TIERS = Object.freeze( {
	high: Object.freeze( { compute: true, debris: true, shell: true, dust: true, embers: true, rocks: 12, rockScale: 0.75, blastScale: 1, crackTex: 256 } ),
	med: Object.freeze( { compute: false, debris: true, shell: false, dust: false, embers: true, rocks: 9, rockScale: 0.7, blastScale: 1, crackTex: 256 } ),
	low: Object.freeze( { compute: false, debris: false, shell: false, dust: false, embers: false, tail: false, rocks: 5, rockScale: 0.5, blastScale: 0.8, blastGrow: false, crackTex: 128, smoke: 0.55, smokeOut: 0.5 } )
} );
export const meteorTier = ( tier ) => METEOR_TIERS[ tier ] || METEOR_TIERS.high;

/**
 * K05 compute 击飞：颗数、速度、重力、寿命、落地反弹（high + WebGPU）。quarks 爆散代替时用 burst 颗数（high 基数，再乘档位乘子）。
 * hotShare 是一出生就烧红的那部分（其余是冷的土石碎屑）：几百颗全烧红会在近景铺成一大片白（高亮超线、还多出一对明暗跳变），只让少数发亮。
 * alpha 冷碎屑的不透明度：碎屑云一扫而过，不透明的暗点在正午近景里也会读成明暗跳变（实测 0.95 时正午近景一发读 3–4 次），压到 0.6。
 */
export const KNOCKBACK = Object.freeze( {
	count: 512, spawn: Object.freeze( [ 1.2, 1.5 ] ), speed: Object.freeze( [ 3.5, 13 ] ), up: 0.55, gravity: 15, drag: 1.6, life: Object.freeze( [ 0.7, 1.7 ] ), bounce: 0.28, friction: 0.55,
	size: Object.freeze( [ 0.012, 0.03 ] ), alpha: 0.6, hot: 0.16, hotShare: 0.1, hotGain: 0.9, burst: 64
} );

/**
 * 是否用 compute 击飞：high 档 + WebGPU 后端 + 渲染器能 compute（Node 单测的假渲染器没有 compute，走 quarks）。
 * WebGL2 回退后端能跑基本 compute，但设计书定了只在 WebGPU 开（回退后端 compute 性能未测，§3.3）。
 */
export function useCompute( tier, backend, renderer ) {

	return meteorTier( tier ).compute && backend === 'WebGPU' && !! renderer && typeof renderer.compute === 'function';

}

/**
 * 快节奏重复释放（?gap=秒）：没给 / 不是正数 → 0（常规节奏，每轮一发）；夹到 [0.25, 4]。
 * 用来量连放时的闪光（每发整招按 1 + METEOR_FLASH_UNITS 份申请 requestFlash，1 秒里最多放行 1 发完整的，其余几发跟着放行系数暗画 / 哑火）。
 */
export function meteorGap( v ) {

	const x = v === null || v === undefined || v === '' ? NaN : Number( v );
	return Number.isFinite( x ) && x > 0 ? Math.min( 4, Math.max( 0.25, x ) ) : 0;

}
