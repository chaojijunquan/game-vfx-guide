// streak.js —— 拉伸面片（RenderMode.StretchedBillBoard）参数换算，纯逻辑（不依赖 three，node 单测直接跑；ENG-2b 第 8 条）
//
// quarks 的拉伸面片：长 = 宽 × (速度 × speedFactor + lengthFactor)（three.quarks.webgpu stretchedBillboardPositionView）。
// speedFactor 的单位是「每 1 m/s 加几倍宽」，原来 K01 的默认 0.02 画出来是压扁的点（2 cm 宽、10 m/s 的火花只有 4 mm 长），
// 配方只好自己按「想要的秒数 ÷ 平均宽度」换算（p2-notes §8.6 第 6 条）。K01 改收 streak 选项，在这里换成 quarks 的两个数：
//
//   streak: { seconds }   长 ≈ 速度 × seconds（米）—— 拖影时长：按起始宽度的平均值换算，speedFactor = seconds / 平均宽度
//                         （各粒子宽度不同，宽的那颗按比例更长，和 quarks 的公式一致）
//   streak: { perSpeed }  长 = 宽 × 速度 × perSpeed —— 直接按「每 1 m/s 加几倍宽」写（= quarks 的 speedFactor）
//   streak: { aspect }    静止时的长宽比（= quarks 的 lengthFactor）：0 = 停下来就缩没了（火花）；烟丝这类慢下来还要留着的给 > 0
//   seconds 与 perSpeed 只能给一个；都不给时 seconds = STREAK_DEFAULT_SECONDS。

/** 默认拖影时长（秒）：10 m/s 的火花拖 0.3 m。暂定。 */
export const STREAK_DEFAULT_SECONDS = 0.03;

const STREAK_KEYS = new Set( [ 'seconds', 'perSpeed', 'aspect' ] );

/** 起始宽度的平均值：数，或 [最小, 最大]。 */
export function meanWidth( startSize ) {

	if ( Array.isArray( startSize ) ) return ( startSize[ 0 ] + startSize[ 1 ] ) / 2;
	return startSize;

}

/**
 * streak 选项 + 起始宽度 → { speedFactor, lengthFactor }（quarks rendererEmitterSettings 的两个数）。
 * @param {{ seconds?: number, perSpeed?: number, aspect?: number } | undefined} streak
 * @param {number | [number, number]} startSize
 */
export function streakSettings( streak, startSize ) {

	const o = streak || {};
	for ( const k of Object.keys( o ) ) if ( ! STREAK_KEYS.has( k ) ) throw new Error( `streak：不认识的字段 ${ k }（只收 seconds / perSpeed / aspect）` );
	if ( o.seconds !== undefined && o.perSpeed !== undefined ) throw new Error( 'streak：seconds 和 perSpeed 只能给一个' );
	const aspect = o.aspect ?? 0;
	if ( ! ( aspect >= 0 ) ) throw new Error( 'streak.aspect 要 >= 0' );
	if ( o.perSpeed !== undefined ) {

		if ( ! ( o.perSpeed >= 0 ) ) throw new Error( 'streak.perSpeed 要 >= 0' );
		return { speedFactor: o.perSpeed, lengthFactor: aspect };

	}

	const seconds = o.seconds ?? STREAK_DEFAULT_SECONDS;
	if ( ! ( seconds >= 0 ) ) throw new Error( 'streak.seconds 要 >= 0' );
	const w = meanWidth( startSize );
	if ( ! ( w > 0 ) ) throw new Error( 'streak.seconds 要按起始宽度换算：startSize 要 > 0' );
	return { speedFactor: seconds / w, lengthFactor: aspect };

}
