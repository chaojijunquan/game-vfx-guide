// atlas-core.js —— 贴图清单与「序列帧 / 单帧动画」的时间曲线（纯函数，不依赖 three，可在 Node 里测：tests/engine/atlas.test.mjs）
//
// 贴图从哪来：烘焙序列帧（source-notes/art-tex/ 的流体烘焙器）管运动，生成的单帧精灵管细节，无缝细节平铺图在运行时采样
// （做 UV 扭曲、咬软边、加白热细纹）。清单是 demo/assets/vfx-tex/manifest.json，由 source-notes/art-tex/pack.py 生成。
// 这里的曲线照搬阶段 1 的离线原型（按片元着色器写法逐像素算、看图定下来的数）：每一步在 JS 里算出几个标量写进 uniform，
// 着色器只做采样和几行算术（sprite-fx.js）。没有随机数：同一时刻的画面只取决于时间。

export const ATLAS_TIERS = Object.freeze( [ 'high', 'med', 'low' ] );

export const clamp01 = ( x ) => Math.min( 1, Math.max( 0, x ) );

export function sstep( a, b, x ) {

	const t = clamp01( ( x - a ) / ( b - a || 1e-12 ) );
	return t * t * ( 3 - 2 * t );

}

/** 某一档要加载的贴图：[{ name, file, info }]；这一档不用的（files[tier] 为 null）不列。 */
export function atlasFiles( manifest, tier ) {

	if ( ! ATLAS_TIERS.includes( tier ) ) throw new Error( `atlasFiles：档位「${ tier }」不在 ${ ATLAS_TIERS.join( ' / ' ) } 里` );
	const out = [];
	for ( const [ name, info ] of Object.entries( manifest.textures ) ) {

		const file = info.files[ tier ];
		if ( file ) out.push( { name, file, info } );

	}

	return out;

}

/** 显存估算（KB）：RGBA8，带 mipmap 时 × 4/3（和 textures.js textureKB 同一口径）。 */
export function atlasKB( width, height, mips = true ) {

	return Math.ceil( width * height * 4 * ( mips ? 4 / 3 : 1 ) / 1024 );

}

/** 序列帧的小数帧号：循环的取模，一次性的停在最后一帧。 */
export function flipbookFrame( seconds, { fps, frames, loop } ) {

	const f = Math.max( 0, seconds ) * fps;
	return loop ? f % frames : Math.min( frames - 1, f );

}

/** 逐帧轨迹（[[cx, cy, r], …]，格内 uv、y 向下）按小数帧号线性插值；越界取端点。 */
export function sampleTrack( track, frame ) {

	const n = track.length, f = Math.min( n - 1, Math.max( 0, frame ) ), i = Math.min( n - 2, Math.floor( f ) ), k = f - i;
	const a = track[ i ], b = track[ i + 1 ];
	return [ a[ 0 ] + ( b[ 0 ] - a[ 0 ] ) * k, a[ 1 ] + ( b[ 1 ] - a[ 1 ] ) * k, a[ 2 ] + ( b[ 2 ] - a[ 2 ] ) * k ];

}

/**
 * 组合爆炸的播放：烘焙图集 64 帧按 48 帧 / 秒放到 holdUntil 帧（火团交给烘焙帧的那一段保持原速），
 * 之后在 easeFrames 帧里慢到 tailFps（转烟之后放慢，烟多留一会儿）。返回小数帧号；放完停在最后一帧。
 */
export const BURST_PLAY = Object.freeze( { fps: 48, frames: 64, holdUntil: 40, easeFrames: 10, tailFps: 22 } );

export function burstFrame( seconds, P = BURST_PLAY ) {

	const t1 = P.holdUntil / P.fps, t = Math.max( 0, seconds );
	if ( t <= t1 ) return t * P.fps;
	// 速度从 fps 线性降到 tailFps，走完 easeFrames 帧要 2 · easeFrames / (fps + tailFps) 秒
	const te = 2 * P.easeFrames / ( P.fps + P.tailFps ), x = t - t1;
	let f = P.holdUntil;
	if ( x <= te ) f += P.fps * x - 0.5 * ( P.fps - P.tailFps ) / te * x * x;
	else f += P.easeFrames + ( x - te ) * P.tailFps;
	return Math.min( P.frames - 1, f );

}

/** 组合爆炸放完要几秒。 */
export function burstDuration( P = BURST_PLAY ) {

	return P.holdUntil / P.fps + 2 * P.easeFrames / ( P.fps + P.tailFps ) + ( P.frames - 1 - P.holdUntil - P.easeFrames ) / P.tailFps;

}

/**
 * 组合爆炸（一张面片里两层：烘焙序列帧在下、单帧火团在上）每步的标量。u = 帧号 / 63（0..1，和离线原型的时间轴一致）。
 *   scale / cx / cy  火团在格子里的大小与位置：跟着烘焙云团的质心与均方根半径走（track），略大一圈盖住它
 *   amp              火团的 UV 扭曲幅度（随时间加大）
 *   threshold        熄灭阈值：噪声 + 亮度 + 底下烘焙帧的明暗合成的键低于它的地方先熄（暗处、烘焙帧已经转烟的地方先退）
 *   cool / hot       降温（红慢、蓝快）与刚炸开那几十毫秒的白热倍率
 *   baseTint         烘焙段的火往饱和的橙红拉一点，和火团接上；转烟后回到 1
 */
export const BURST_FIRE = Object.freeze( { cover: 1.12, minScale: 0.12, amp: [ 0.006, 0.05 ], fade: [ 0.08, 0.64 ], coolRate: 5.0, coolFrom: 0.05,
	hot: 0.8, hotTau: 0.045, tint: [ 0.22, 0.04, - 0.12 ], tintOut: [ 0.28, 0.52 ] } );

export function burstCurves( u, { track, frame, fireRadius }, F = BURST_FIRE ) {

	const [ cx, cy, r ] = sampleTrack( track, frame );
	const g = Math.exp( - F.coolRate * Math.max( u - F.coolFrom, 0 ) );
	const k = 1 - sstep( F.tintOut[ 0 ], F.tintOut[ 1 ], u );
	return {
		cx, cy,
		scale: Math.min( 1, Math.max( F.minScale, F.cover * r / fireRadius ) ),
		amp: F.amp[ 0 ] + F.amp[ 1 ] * u,
		threshold: sstep( F.fade[ 0 ], F.fade[ 1 ], u ) * 1.5,
		cool: [ Math.pow( g, 0.45 ), Math.pow( g, 1.25 ), Math.pow( g, 2.6 ) ],
		hot: 1 + F.hot * Math.exp( - u / F.hotTau ),
		baseTint: [ 1 + F.tint[ 0 ] * k, 1 + F.tint[ 1 ] * k, 1 + F.tint[ 2 ] * k ]
	};

}

/**
 * 纯单帧爆炸（low 档：不加载烘焙图集，一张面片里火团 + 烟团两张单帧）每步的标量。u = 已过时间 / 总时长（0..1）。
 * 火：快速膨胀、降温、暗处与烟团的缝之外先熄；烟：稍晚出现、慢膨胀、上升、后段溶解，前段被火光打暖。
 * 烟的颜色不在这里合成：返回 lift（前段压暗 0.55 → 1）和 glow（火光 1.5 → 0），配方按 tint × lift × 环境光 + warm × glow 写 uniform。
 */
export const SPRITE_BURST = Object.freeze( { duration: 1.5, fire: { s0: 0.26, s1: 0.70, rate: 8.0, amp: [ 0.006, 0.05 ], fade: [ 0.10, 0.70 ], coolRate: 4.2 },
	smoke: { s0: 0.40, s1: 0.62, rate: 3.2, amp: [ 0.004, 0.04 ], rise: 0.05, appear: [ 0.03, 0.30 ], dissolveFrom: 0.30, tint: [ 0.47, 0.44, 0.42 ], warm: [ 2.4, 0.62, 0.10 ] } } );

export function spriteBurstCurves( u, S = SPRITE_BURST ) {

	const F = S.fire, K = S.smoke;
	const g = Math.exp( - F.coolRate * Math.max( u - 0.05, 0 ) );
	const lift = 0.55 + 0.45 * sstep( 0.2, 0.6, u ), glow = 1.5 * g * ( 1 - sstep( 0.25, 0.7, u ) );
	return {
		fire: {
			scale: F.s0 + F.s1 * ( 1 - Math.exp( - F.rate * u ) ),
			amp: F.amp[ 0 ] + F.amp[ 1 ] * u,
			threshold: sstep( F.fade[ 0 ], F.fade[ 1 ], u ) * 1.5,
			cool: [ Math.pow( g, 0.45 ), Math.pow( g, 1.25 ), Math.pow( g, 2.6 ) ],
			hot: 1 + 0.8 * Math.exp( - u / 0.045 )
		},
		smoke: {
			scale: K.s0 + K.s1 * ( 1 - Math.exp( - K.rate * u ) ),
			amp: K.amp[ 0 ] + K.amp[ 1 ] * u,
			rise: K.rise * u,
			dissolve: clamp01( ( u - K.dissolveFrom ) / ( 1 - K.dissolveFrom ) ),
			appear: sstep( K.appear[ 0 ], K.appear[ 1 ], u ),
			lift, glow // 烟的受光 = tint × lift × 环境光 + warm × glow（火光）；配方按场景合成
		}
	};

}

/** 贴地尘团（单帧）每步的标量：横向、纵向各自膨胀（以脚为锚点），扭曲随时间加大，四分之一寿命后开始溶解。 */
export const DUST_ANIM = Object.freeze( { sx: [ 0.40, 0.62, 4.0 ], sy: [ 0.26, 0.60, 3.0 ], amp: [ 0.004, 0.05 ], dissolveFrom: 0.12 } );

export function dustCurves( u, D = DUST_ANIM ) {

	return {
		sx: D.sx[ 0 ] + D.sx[ 1 ] * ( 1 - Math.exp( - D.sx[ 2 ] * u ) ),
		sy: D.sy[ 0 ] + D.sy[ 1 ] * ( 1 - Math.exp( - D.sy[ 2 ] * u ) ),
		amp: D.amp[ 0 ] + D.amp[ 1 ] * u,
		dissolve: clamp01( ( u - D.dissolveFrom ) / ( 1 - D.dissolveFrom ) ),
		appear: 0.55 + 0.45 * sstep( 0, 0.06, u )
	};

}

/** 溶解：进度 k（0 完整 → 1 没了）换成阈值与整体淡出；着色器里 mask = smoothstep(th − 0.5, th, 0.6·噪声 + 0.4·alpha) × fade。 */
export function dissolveParams( k ) {

	const x = clamp01( k );
	return { threshold: x * 1.2, fade: Math.pow( 1 - x, 0.9 ) };

}
