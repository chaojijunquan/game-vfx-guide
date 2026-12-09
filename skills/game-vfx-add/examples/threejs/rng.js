// rng.js —— 特效专用随机数 rng_vfx（不碰玩法随机数）
//
// - CPU 流：mulberry32（与 three-nebula src/math/rng.ts 的写法同源，MIT）。
// - 种子派生：FNV-1a 32 位三级派生「系统种子 → 发射器 / 预设 id → 出生序号」（设计书 source-notes/skill-content-plan.md
//   §2.2「rng_vfx 规范」）。VFXDirector 让每个实例的配方逻辑和它自己的粒子系统都在这条派生流里更新，所以一个实例的
//   随机结果只取决于「谁、第几个」和它自己的经历，旁边多放、少放别的特效不影响它。
//   例外：全局粒子上限触顶时，Director 按总量压低各实例的发射率，这时别的特效会通过上限间接影响它（预算行为，不是随机流串扰）。
// - three.quarks 内部约 80 处直接调用 Math.random，不能注入种子：用 withVfxRng(rng, fn) 只在回调期间替换，
//   回调结束（包括抛异常）一定恢复原函数。
// - three 建对象时 generateUUID 也调 Math.random：在随机流里新建材质、几何体、粒子批会多吃掉随机数，
//   让首轮（池不够、要冷建或扩容）和重放（池已备好）走出不同结果。建对象的代码一律包在 withNativeRandom(fn) 里。
// - 复现口径：同 seed、同后端、同定义、同时间步才保证可复现。
//
// 纯 JS，不依赖 three，可以在 Node 里直接测（tests/engine/rng.test.mjs）。

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

/** mulberry32：返回 [0, 1) 均匀分布的生成函数。 */
export function mulberry32( seed ) {

	let a = seed >>> 0;
	return function () {

		a = ( a + 0x6D2B79F5 ) >>> 0;
		let t = a;
		t = Math.imul( t ^ ( t >>> 15 ), t | 1 );
		t ^= t + Math.imul( t ^ ( t >>> 7 ), t | 61 );
		return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296;

	};

}

function fnvByte( h, b ) {

	return Math.imul( h ^ ( b & 0xff ), FNV_PRIME ) >>> 0;

}

function fnvPart( h, part ) {

	if ( typeof part === 'number' ) {

		const v = part >>> 0;
		h = fnvByte( h, 0x6e ); // 类型标记，避免数字 1 与字符串 "1" 撞值
		h = fnvByte( h, v );
		h = fnvByte( h, v >>> 8 );
		h = fnvByte( h, v >>> 16 );
		return fnvByte( h, v >>> 24 );

	}

	const s = String( part );
	h = fnvByte( h, 0x73 );
	for ( let i = 0; i < s.length; i ++ ) {

		const c = s.charCodeAt( i );
		h = fnvByte( h, c );
		if ( c > 0xff ) h = fnvByte( h, c >>> 8 );

	}

	return fnvByte( h, 0x00 ); // 分隔符：保证 ("ab","c") 与 ("a","bc") 不同

}

/** 标准 32 位 FNV-1a（字符串按 UTF-16 码元的低字节，ASCII 与标准测试向量一致）。 */
export function fnv1a( str ) {

	let h = FNV_OFFSET;
	const s = String( str );
	for ( let i = 0; i < s.length; i ++ ) h = fnvByte( h, s.charCodeAt( i ) );
	return h >>> 0;

}

/** 把种子和任意个部件（字符串或整数）混成一个 32 位无符号种子。 */
export function hashSeed( seed, ...parts ) {

	let h = fnvPart( FNV_OFFSET, seed );
	for ( let i = 0; i < parts.length; i ++ ) h = fnvPart( h, parts[ i ] );
	// 末尾再搅一次（murmur3 fmix32），让相邻序号的种子在高位也充分分开
	h ^= h >>> 16;
	h = Math.imul( h, 0x85ebca6b ) >>> 0;
	h ^= h >>> 13;
	h = Math.imul( h, 0xc2b2ae35 ) >>> 0;
	h ^= h >>> 16;
	return h >>> 0;

}

/** 三级派生：系统种子 → 发射器（预设 id）→ 出生序号。 */
export function deriveSeed( systemSeed, emitterId, spawnIndex ) {

	return hashSeed( hashSeed( systemSeed, emitterId ), spawnIndex );

}

/** 可重置的随机流。实例复用（池里每个实例一个），施法时 reset 不分配。 */
export class VfxRng {

	constructor( seed = 1 ) {

		this.seed = 0;
		this._a = 0;
		this.next = this.next.bind( this ); // 可以直接当 Math.random 的替身传给 withVfxRng
		this.reset( seed );

	}

	reset( seed = this.seed ) {

		this.seed = seed >>> 0;
		this._a = this.seed;
		return this;

	}

	next() {

		this._a = ( this._a + 0x6D2B79F5 ) >>> 0;
		let t = this._a;
		t = Math.imul( t ^ ( t >>> 15 ), t | 1 );
		t ^= t + Math.imul( t ^ ( t >>> 7 ), t | 61 );
		return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296;

	}

	u32() {

		return Math.floor( this.next() * 4294967296 ) >>> 0;

	}

	range( a, b ) {

		return a + ( b - a ) * this.next();

	}

	int( n ) {

		return Math.floor( this.next() * n );

	}

	/** 派生子流（不推进父流）。 */
	fork( ...parts ) {

		return new VfxRng( hashSeed( this.seed, ...parts ) );

	}

}

/**
 * 在 fn 执行期间把 Math.random 换成 rng（VfxRng 或裸函数），结束后一定恢复；返回 fn 的返回值。
 * 嵌套调用时内层结束恢复到外层的替身。
 */
export function withVfxRng( rng, fn ) {

	const replacement = typeof rng === 'function' ? rng : rng.next;
	const saved = Math.random;
	Math.random = replacement;
	try {

		return fn();

	} finally {

		Math.random = saved;

	}

}

const NATIVE_RANDOM = Math.random;

/**
 * 在 fn 执行期间临时换回模块加载时的原生 Math.random（建对象、扩容缓冲区用），结束后恢复成调用前的函数；返回 fn 的返回值。
 * 用在 withVfxRng 里面：three 的 generateUUID 等「只要唯一、不影响画面」的随机不再消耗特效随机流。
 */
export function withNativeRandom( fn ) {

	const saved = Math.random;
	Math.random = NATIVE_RANDOM;
	try {

		return fn();

	} finally {

		Math.random = saved;

	}

}
