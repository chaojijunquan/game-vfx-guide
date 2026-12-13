// world-core.js —— D8「冰冻 + 火把 + 拾取 + 可交互高亮」的纯逻辑与常数（不依赖 three，node 单测直接跑）
//
// 出处（都是自己重写，没有照搬代码）：
//   M10 状态外壳：rollshade src/runtime/statuses.ts freeze（MIT，G2 §1.1 / R8）—— progress 0.9 s，冰面前沿 front = amount × 1.25 − 0.12（按角色高度归一），
//       前沿加 ±0.09 的噪声起伏；前沿一带出霜粒、冻住后偶尔一点星闪
//   C11 场景循环：rollshade loopLights（MIT，G2 R9）—— 所有循环共用固定 4 盏点光，光源数永远不变（变了所有材质要重编译）
//   M08 / M14 火苗：three.js webgpu_tsl_vfx_flames（MIT，G4 R8 / R14）—— 公告板只绕 y 轴朝向、锚点在底边，噪声往上滚、分档上色（原例是 step 硬边；这里每个色阶边改成 smoothstep(e ± fwidth) 抗锯齿，卡通硬边但没有台阶）；
//       星点光晕 0.05 / d − 0.1（drei Sparkles，MIT）
//   M11 爆星：tslfx impact（MIT，G4 R10）—— 半径 t^0.5 往外冲 + 星片从中心飞出（这里不画白环：近景读成徽章，改成往外散的星芒）
//   M06 反向外壳描边：drei Outlines（MIT，G4 R6）的 screenspace 写法 —— 外壳顶点在裁剪空间沿法线投影方向挪「像素宽 × 2 / 屏幕尺寸 × w」，任何距离都是同样的像素宽
//   M17 菲涅尔轮廓光：pow(1 − |n · v|, p)，p = 3，选中时 <= 1 Hz 呼吸（G4 R3）
// 循环无接缝：火把、呼吸、星点都只用「周期的整数倍」的频率（TORCH.period、HOVER.breathHz × D8_CYCLE 是整数），t 与 t + 周期的画面逐像素相同；
//   悬停按节拍开关（autoHover 带步内容差），各轮在同一步开始淡入 / 淡出。
const clamp01 = ( x ) => Math.min( 1, Math.max( 0, x ) );
const TAU = Math.PI * 2;
export const smooth01 = ( x ) => {

	const k = clamp01( x );
	return k * k * ( 3 - 2 * k );

};

/** 一轮（秒）。火把周期、呼吸周期都整除它。 */
export const D8_CYCLE = 5.0;

/**
 * 一轮里的节拍（秒，从本轮开始）：0 冰冻起（0.9 s 冻到头顶）→ 3.05 开始解冻（0.55 s 裂开、碎冰落地）；
 * 0.35 引导线淡入、地上的箭头往宝石流 → 2.0 拾取（爆星，宝石收掉，引导线 0.2 s 收回）→ 3.9 宝石重新冒出来；
 * 宝箱 0.55 悬停开（0.15 s 淡入）→ 4.45 悬停关。
 */
export const D8_BEATS = Object.freeze( {
	freeze: 0, thaw: 3.05, pickup: 2.0, guideIn: 0.35, respawn: 3.9, hoverOn: 0.55, hoverOff: 4.45, cycle: D8_CYCLE
} );

// ---------------------------------------------------------------------------
// M10 冰冻
// ---------------------------------------------------------------------------

/**
 * 冰冻参数（看图定，暂定）：
 *   duration 冻到头顶的时长（秒，G2：freeze 0.9）；frontK / frontB：front = amount × frontK − frontB（归一化高度）；
 *   wobble 前沿的噪声起伏（归一化高度，± 一半）；edge 前沿亮边的宽（归一化高度）；
 *   thickness 冰壳外扩（米）；thaw 解冻时长（秒：裂纹亮、壳一块块化掉、碎冰掉下来）；
 *   grains 霜粒（high 档每秒，冻的过程中从前沿一圈出）；shards 碎冰块数（high / med / low）；patch 脚下霜斑半径（米）
 */
export const FREEZE = Object.freeze( {
	duration: 0.9, frontK: 1.25, frontB: 0.12, wobble: 0.18, edge: 0.05, thickness: 0.024, thaw: 0.55,
	grains: { rate: 150, life: [ 0.35, 0.7 ], size: [ 0.018, 0.04 ] },
	shards: { high: 14, med: 10, low: 5, life: 0.75, gravity: 9.0 },
	patch: { radius: 0.62, grow: 0.55 },
	glint: { every: 0.55, life: 0.22 }
} );

/** 冻结进度（0..1）：t 秒（从冰冻起）。前 0.9 s 由慢到快再收住（ease in-out，看起来是「爬上去」而不是匀速平推）。 */
export function freezeAmount( t, F = FREEZE ) {

	const x = clamp01( t / F.duration );
	return x < 0.5 ? 2 * x * x : 1 - 2 * ( 1 - x ) * ( 1 - x );

}

/** 冰面前沿（归一化高度 0 = 脚底，1 = 头顶）：amount × 1.25 − 0.12。amount = 0 时 −0.12（整个都没冻），= 1 时 1.13（盖过头顶）。 */
export function freezeFront( amount, F = FREEZE ) {

	return amount * F.frontK - F.frontB;

}

/** 解冻进度（0..1）：t 秒（从解冻起）。 */
export function thawAmount( t, F = FREEZE ) {

	return clamp01( t / F.thaw );

}

/** 某个高度（归一化）此刻冻上了没有（不含噪声）：h < front。 */
export function frozenAt( h, amount, F = FREEZE ) {

	return h < freezeFront( amount, F );

}

// ---------------------------------------------------------------------------
// C11 / M08 / M14 火把
// ---------------------------------------------------------------------------

/**
 * 火把参数：period 动画周期（秒，整除 D8_CYCLE：首尾帧逐像素相同）；scroll 噪声往上滚的圈数（每周期，整数）；
 * flame 火苗公告板（宽 × 高，米；tongues = 每支火把的火苗数，high / med 3、low × 0.3 → 1）；
 * light 光池：intensity / distance / 闪动（两个正弦，频率是每周期的整数圈），noon 正午光池收到多少；
 * sparks 星点光晕（每支火把几颗、升多高；low 档关）；smoke 火苗上方的暗烟舌（卡通的小黑烟，读出「烧着东西」）
 */
export const TORCH = Object.freeze( {
	period: 2.5, scroll: [ 2, 3 ], sway: 1,
	flame: { width: 0.36, height: 0.62, tongues: 3 },
	light: { intensity: 5.5, distance: 6.5, color: 0xff9a4a, flicker: [ [ 3, 0.07 ], [ 7, 0.04 ] ], noon: 0.35 },
	sparks: { count: 6, rise: 0.75, size: 0.05 },
	smoke: { height: 0.5, width: 0.26 },
	pool: 4
} );

/** 每支火把的火苗数：high / med = TORCH.flame.tongues，low × 0.3（至少 1）。 */
export function torchTongues( tier, T = TORCH ) {

	return tier === 'low' ? Math.max( 1, Math.round( T.flame.tongues * 0.3 ) ) : T.flame.tongues;

}

/** 光池闪动倍率（t 秒、phase 0..1）：1 + Σ a·sin(2π(k t / period + phase·k))；k 是整数 → 周期 = TORCH.period。 */
export function torchFlicker( t, phase = 0, T = TORCH ) {

	let v = 1;
	for ( const [ k, a ] of T.light.flicker ) v += a * Math.sin( TAU * ( k * t / T.period + phase * ( k + 0.37 ) ) );
	return v;

}

/** 动画相位（0..1，按周期折回）：着色器里只用它，t 与 t + period 完全相同。 */
export function loopPhase( t, period = TORCH.period ) {

	const x = t / period;
	return x - Math.floor( x );

}

/**
 * C11 固定光池：size 盏灯（缺省 4），循环特效 acquire() 借一盏、release() 还。借满了返回 -1（不扩容：光源数变了所有材质要重编译）。
 * 纯逻辑（不碰 three），实际的 PointLight 由持有它的对象按槽号摆。
 */
export class LoopLightSlots {

	constructor( size = TORCH.pool ) {

		this.size = size;
		this.owner = new Array( size ).fill( null );

	}

	acquire( who ) {

		const i = this.owner.indexOf( who );
		if ( i >= 0 ) return i;
		const k = this.owner.indexOf( null );
		if ( k < 0 ) return - 1;
		this.owner[ k ] = who;
		return k;

	}

	release( who ) {

		const i = this.owner.indexOf( who );
		if ( i >= 0 ) this.owner[ i ] = null;

	}

	get used() {

		return this.owner.filter( ( x ) => x !== null ).length;

	}

}

/** 星点光晕的亮度（drei Sparkles）：max(0, 0.05 / d − 0.1)，d = 到中心的距离（面片 uv 单位，0..0.5）。 */
export function sparkleFalloff( d ) {

	return Math.max( 0, 0.05 / Math.max( d, 1e-4 ) - 0.1 );

}

// ---------------------------------------------------------------------------
// M14 / M11 / T2 拾取
// ---------------------------------------------------------------------------

/**
 * 拾取参数：burst 爆星（life 秒；rays 星芒：几道、寿命、头部跑多远（面片半宽的比例，t^0.5）、长、宽；star 中心四角星；
 * stars 星片数、飞多远；size 面片边长米）；gem 宝石（悬浮高、上下浮动幅度与周期，周期整除 D8_CYCLE）；pop 重新冒出（outBack 0.3 s）；
 * guide 引导线（像素宽、暗衬宽、虚线长 / 空、流速：每秒走多少米）；sparkles 宝石周围的星点（low 档关）
 */
export const PICKUP = Object.freeze( {
	burst: { life: 0.6, size: 1.4, rays: { count: 8, life: 0.28, radius: 0.8, len: 0.32, width: 0.026 }, star: { life: 0.12, size: 0.16 }, stars: 7, travel: 0.62, sparkles: 14,
		// 星片色调（按序号取）：[身, 勾边, 白芯比例, 内外比]（sRGB）。金 / 琥珀 / 淡柠檬 / 奶白 / 橙金交替，勾边是同色相的深一档（不压成暗褐 → 不像贴纸描边）
		tints: [ [ 0xffd84a, 0xd0780e, 0.5, 0.48 ], [ 0xfff3b8, 0xd89a2a, 0.62, 0.42 ], [ 0xffb340, 0xc8560c, 0.32, 0.5 ], [ 0xfff07a, 0xc89a10, 0.45, 0.45 ],
			[ 0xffc85c, 0xcc6a12, 0.4, 0.52 ], [ 0xfffbe0, 0xd8a440, 0.7, 0.44 ], [ 0xffa82e, 0xc04e0a, 0.28, 0.47 ] ] },
	gem: { height: 0.55, bob: 0.06, bobPeriod: 1.25, spin: TAU / 2.5 },
	pop: { life: 0.3 },
	guide: { px: 3, underPx: 7, dash: 0.16, gap: 0.12, speed: 0.7, lift: 0.04, fadeIn: 0.25, fadeOut: 0.2 },
	sparkles: { count: 8, radius: 0.34 }
} );

/** 星芒头部离中心多远（面片半宽的比例）：radius × (0.2 + 0.8 x^0.5)，x = t / rays.life（从中心附近往外冲，先快后慢）。 */
export function burstRay( t, P = PICKUP ) {

	const R = P.burst.rays;
	return R.radius * ( 0.2 + 0.8 * Math.sqrt( clamp01( t / R.life ) ) );

}

/** 星片 i 的出生参数（rng：() => 0..1）：方向角（大致均分、各自偏开）、速度倍率（快慢差一倍多：不排成一圈）、大小（大小差三倍：不像一排同款贴纸）、自转、往上抛多少。 */
export function burstStarSeed( i, rng, n = PICKUP.burst.stars ) {

	const base = ( i + 0.5 ) / n * TAU;
	return { ang: base + ( rng() - 0.5 ) * 0.8, speed: 0.5 + rng() * 0.75, size: 0.45 + rng() * 0.9, spin: ( rng() - 0.5 ) * 7, lift: 0.15 + rng() * 0.4 };

}

/** 星片在 x（0..1 寿命）时离中心多远（面片半宽比例）：easeOutCubic 飞出、末段收小。返回 { r, s }（距离、缩放）。 */
export function burstStarPose( seed, x, P = PICKUP ) {

	const k = clamp01( x );
	const r = P.burst.travel * seed.speed * ( 1 - Math.pow( 1 - k, 3 ) );
	const s = seed.size * ( k < 0.12 ? k / 0.12 : 1 - smooth01( ( k - 0.55 ) / 0.45 ) );
	return { r, s };

}

/** 宝石的浮动高度（米，相对地面）：height + bob × sin(2π t / bobPeriod)。 */
export function gemHover( t, P = PICKUP ) {

	return P.gem.height + P.gem.bob * Math.sin( TAU * t / P.gem.bobPeriod );

}

/** outBack（重新冒出：先冲过一点再落回 1）。 */
export function outBack( x, s = 1.70158 ) {

	const k = clamp01( x ) - 1;
	return 1 + ( s + 1 ) * k * k * k + s * k * k;

}

/** 引导线透明度（t 秒相对本轮）：guideIn 起 fadeIn 秒淡入，拾取起 fadeOut 秒收掉；其余 0。 */
export function guideAlpha( t, B = D8_BEATS, P = PICKUP ) {

	if ( t < B.guideIn || t >= B.pickup + P.guide.fadeOut ) return 0;
	if ( t >= B.pickup ) return 1 - ( t - B.pickup ) / P.guide.fadeOut;
	return smooth01( ( t - B.guideIn ) / P.guide.fadeIn );

}

// ---------------------------------------------------------------------------
// M06 / M17 / P05 可交互高亮
// ---------------------------------------------------------------------------

/**
 * 高亮参数：px 反向外壳描边的像素宽（自定 2 px）；rimPower 菲涅尔幂（p = 3）；breathHz 呼吸频率（<= 1 Hz；× D8_CYCLE 是整数）；
 * rim 轮廓光强度的呼吸上下限；ramp 悬停开 / 关的淡入淡出（秒）；color 描边色（冷青白：和宝箱的金色包边、暖色火光都拉开；暖黄会和金边融在一起）；rimColor 轮廓光色
 */
export const HOVER = Object.freeze( {
	px: 2, rimPower: 3, breathHz: 0.8, rim: [ 0.5, 0.95 ], hull: [ 0.86, 1.0 ], ramp: 0.15, color: 0x3fd4ff, rimColor: 0xffd77a
} );

/** 呼吸（0..1）：0.5 − 0.5 cos(2π f t)，f = breathHz。 */
export function breath( t, H = HOVER ) {

	return 0.5 - 0.5 * Math.cos( TAU * H.breathHz * t );

}

/** 悬停开度（0..1）：on 状态下往 1、off 往 0，每秒走 1 / ramp（调用方每步传 dt）。 */
export function hoverStep( level, on, dt, H = HOVER ) {

	const d = dt / H.ramp;
	return on ? Math.min( 1, level + d ) : Math.max( 0, level - d );

}

/**
 * 自动演示里本轮此刻悬停没有：hoverOn <= t < hoverOff。比较带 1e-6 s 容差（远小于一步 1/60 s）：时钟按步浮点累加，
 * 节拍正好落在步上时（0.55 s = 第 33 步）各轮的 t 会在节拍两侧差 1e-15 级，不加容差第二轮的淡入会晚一步，t 与 t + 5 s 就不再逐像素相同。
 */
export function autoHover( t, B = D8_BEATS ) {

	const e = 1e-6;
	return t + e >= B.hoverOn && t + e < B.hoverOff;

}

/**
 * 反向外壳描边的裁剪空间偏移（M06 恒定像素宽，和着色器同一个式子）：clip = [x, y, z, w]，n = 法线投到裁剪空间的 [x, y]，
 * size = [宽, 高]（像素）。返回挪过以后的 [x, y, z, w]。屏幕上挪了 px 像素（与深度无关）。
 */
export function hullClipOffset( clip, n, size, px = HOVER.px ) {

	const l = Math.hypot( n[ 0 ], n[ 1 ] ) || 1;
	return [ clip[ 0 ] + n[ 0 ] / l * px * 2 / size[ 0 ] * clip[ 3 ], clip[ 1 ] + n[ 1 ] / l * px * 2 / size[ 1 ] * clip[ 3 ], clip[ 2 ], clip[ 3 ] ];

}

/** 菲涅尔轮廓光（M17）：pow(1 − |n · v|, p)。 */
export function rimFresnel( ndotv, p = HOVER.rimPower ) {

	return Math.pow( 1 - Math.min( 1, Math.abs( ndotv ) ), p );

}

// ---------------------------------------------------------------------------
// 连放（量快节奏闪光用）
// ---------------------------------------------------------------------------

/** ?rapid=秒：冰冻与拾取每隔这么久各触发一次（0.25–2 s；不合法 / 没给 → 0 = 常规节奏）。 */
export function rapidGap( v ) {

	const x = Number( v );
	if ( ! ( x > 0 ) ) return 0;
	return Math.min( 2, Math.max( 0.25, x ) );

}
