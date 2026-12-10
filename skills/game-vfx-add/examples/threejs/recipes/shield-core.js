// shield-core.js —— D4「护盾受击」的参数与纯函数（不依赖 three，Node 里可测：tests/engine/d4.test.mjs）
//
// 出处（G2 §1.1 / §1.7，都是 MIT）：
//   护盾 —— rollshade src/runtime/statuses.ts:406-467、prims.ts:436-469：椭球半径 rx = max(半径 × 1.35, 身高 × 0.42)、ry = 身高 × 0.62；
//           出场 0.3 s outBack（0.85 → 1）、0.35 s 从下往上显形；受击缓冲 vec4(方向, 年龄)，波纹 = 沿球面的测地角 − 年龄 × 速度 的高斯带；
//           收场碎成 70 片（寿命 0.4–0.7 s、速度 2–4、重力 6、阻尼 1.5）+ 一圈朝相机的环（× 1.3，0.35 s）。
//           rollshade 是 4 个槽、同一个波形；这里按设计书 §3.2 D4 行改成 6 个槽（M03 受击环形缓冲），波前先快后慢，两档宽度 / 亮度不同。
//   两档格挡 —— XSXB-Slash examples/parry_fable/recipe.json（普通 / 精防）：顿帧 65 / 85 ms、震屏、星芒与闪光圈的包络、火花 70 / 105、
//           精防另有拖尾丝 12 根、墨烟 10 团 + 暗火花 32、碎屑 26 片（落地弹 0.32）、折射环。数值按本引擎的尺度和画面重新定过（见 PARRY 注释）。
// 这里只放数和公式；画法在 M03-shield.js（护盾）与 C07-parry.js（格挡命中）。

const clamp01 = ( x ) => Math.min( 1, Math.max( 0, x ) );
const sstep = ( a, b, x ) => {

	const t = clamp01( ( x - a ) / ( b - a ) );
	return t * t * ( 3 - 2 * t );

};

/**
 * 护盾参数（秒 / 米 / 弧度）：
 *   slots      受击环形缓冲的槽数（设计书 D4 行：6）；empty 空槽的年龄哨兵（> 任何波纹寿命）
 *   pop        出场缩放 outBack 时长、popFrom 起始缩放；reveal 从下往上显形的时长
 *   fit        包住角色的椭球：rx = max(半径 × radius, 身高 × width)、ry = 身高 × height（rollshade）
 *   ripple     波纹：life 寿命、reach 波前最远走到的测地角、rate 先快后慢的速率（波前 = reach × (1 − e^(−rate × 年龄))）、
 *              width 波带宽（测地角，普通 / 精防取 PARRY.grades 的 rippleWidth）
 *   overload   破碎前的过载闪烁时长；crumble 球面按格子碎掉的时长
 *   shards     碎片：count 片数、life / speed / size / aspect / thick / spin 区间、gravity 重力、drag 线性阻尼（1/s）、
 *              bias 最后一次受击那一侧的偏重（那边飞得快、片更大）、lift 往上的初速分量
 *   ring       碎裂环：life 时长、scale 终点半径倍数
 *   motes      碎裂后留在空中的细碎光点：count、life、speed
 */
export const SHIELD = Object.freeze( {
	slots: 6,
	empty: 9,
	pop: 0.3,
	popFrom: 0.85,
	reveal: 0.35,
	fit: Object.freeze( { radius: 1.35, width: 0.42, height: 0.62 } ),
	ripple: Object.freeze( { life: 1.0, reach: 1.65, rate: 3.0 } ),
	overload: 0.22,
	crumble: 0.12,
	shards: Object.freeze( {
		count: 70, life: Object.freeze( [ 0.45, 0.8 ] ), speed: Object.freeze( [ 1.4, 3.9 ] ), gravity: 6, drag: 1.5,
		size: Object.freeze( [ 0.045, 0.15 ] ), aspect: Object.freeze( [ 0.4, 1 ] ), thick: Object.freeze( [ 0.16, 0.34 ] ),
		spin: Object.freeze( [ 3, 13 ] ), bias: 0.65, lift: 0.9
	} ),
	ring: Object.freeze( { life: 0.35, scale: 1.3 } ),
	motes: Object.freeze( { count: 34, life: Object.freeze( [ 0.5, 0.9 ] ), speed: Object.freeze( [ 0.3, 1.1 ] ) } )
} );

/**
 * 格挡两档（N11：格挡 1.0–1.1 s、两档）。duration = 一次格挡从接触到回收的时长（core 时钟）。
 *   hitStop / shake / power   hit 事件里的建议值（只发事件，顿帧和震屏由游戏执行；XSXB 0.065 / 0.085 s）。震屏按本引擎 hitfeel 的
 *                             单位（D2 终结击 0.3）换算：XSXB 0.8 / 1.2 → 0.16 / 0.24
 *   sparks / speed / life / damp   火花颗数（XSXB 70 / 105）、初速（XSXB 3–19 / 3.4–21.3 m/s 配阻尼 6.5–15.8，飞出约 1–1.5 m；
 *                             这里护盾直径不到 2 m，飞出控制在 0.6–1 m）、寿命、真阻尼（1/s）
 *   star                      星芒：size 芒尖离中心（米）、life、hdr（XSXB 0.85 / 1.12 m、0.11 / 0.135 s；hdr 22 / 26 是它的整屏曝光口径，
 *                             这里按本仓 bloom 阈值 0.8 定到 4.4 / 5.6，再高星芒中心糊成一个亮球）
 *   ring                      闪光圈：size 终点半径、life、opacity（XSXB 0.92 / 1.28 m、0.12 / 0.155 s、0.55 / 0.74；半径按护盾缩到 0.45 / 0.6）
 *   light                     瞬时光：intensity、distance、release（XSXB 光强 14 / 22、6 / 7.5 m 是它的场景单位；这里贴着盾面、离盾里的角色不到 0.6 m，定到 1.0 / 1.6，再亮角色会被照成一块粉）
 *   ripple / rippleWidth / dent   护盾上的波纹亮度倍数、波带宽（测地角）、受击凹陷（护盾半径的比例）
 *   arcs                      沿盾面滑开的电弧碎光（两档都有，撑住 0.3–1.0 s 这一段）
 *   strands                   精防：拖尾丝（XSXB ribbon 12 根、宽 0.0076、带长 0.26 s、48° 锥）
 *   ink / inkSparks           精防：墨烟团数（XSXB 10 团、不透明度 0.78）与暗火花（32）
 *   debris                    精防：碎屑（XSXB 26 片 0.004–0.011 m、1.2–4.8 m/s、落地弹 0.32；尺寸放大到看得见）
 *   haze                      精防：热浪折射环（XSXB 30 px @720p、1.45 m、0.33 s）
 */
export const PARRY = Object.freeze( {
	duration: 1.05,
	grades: Object.freeze( {
		normal: Object.freeze( {
			hitStop: 0.065, shake: 0.16, power: 1,
			sparks: 70, speed: Object.freeze( [ 2.4, 8.5 ] ), life: Object.freeze( [ 0.08, 0.25 ] ), damp: 7.5,
			star: Object.freeze( { size: 0.34, life: 0.11, hdr: 4.4 } ),
			ring: Object.freeze( { size: 0.45, life: 0.12, opacity: 0.55 } ),
			light: Object.freeze( { intensity: 1.0, distance: 2.6, release: 0.12 } ),
			ripple: 1, rippleWidth: 0.1, dent: 0.035,
			arcs: 14,
			strands: 0, ink: 0, inkSparks: 0, debris: 0, haze: false
		} ),
		perfect: Object.freeze( {
			hitStop: 0.085, shake: 0.24, power: 1.3,
			sparks: 105, speed: Object.freeze( [ 2.8, 10.5 ] ), life: Object.freeze( [ 0.08, 0.25 ] ), damp: 7.5,
			star: Object.freeze( { size: 0.44, life: 0.135, hdr: 5.6 } ),
			ring: Object.freeze( { size: 0.6, life: 0.155, opacity: 0.74 } ),
			light: Object.freeze( { intensity: 1.6, distance: 3.0, release: 0.16 } ),
			ripple: 1.45, rippleWidth: 0.065, dent: 0.05,
			arcs: 20,
			strands: 12, ink: 10, inkSparks: 32, debris: 26, haze: true
		} )
	} ),
	// 哪一档出哪些精防层（设计书 D4 行：热浪只 high；拖尾丝、碎屑 med 及以上）。墨烟三档都出（low 按 Director 发射乘子 × 0.3）
	tiers: Object.freeze( { strands: Object.freeze( [ 'high', 'med' ] ), debris: Object.freeze( [ 'high', 'med' ] ), haze: Object.freeze( [ 'high' ] ) } )
} );

/** 档位 → 格挡档（未知的按 normal）。 */
export function parryGrade( name ) {

	return PARRY.grades[ name ] ? name : 'normal';

}

/** 精防层在这一档出不出：layer = 'strands' | 'debris' | 'haze'。 */
export function parryLayerOn( layer, tier ) {

	const list = PARRY.tiers[ layer ];
	return ! list || list.includes( tier );

}

/** outBack（s = 1.70158）：0 → 1，中途冲过头约 10%。 */
export function outBack( x, s = 1.70158 ) {

	const t = clamp01( x ) - 1;
	return 1 + ( s + 1 ) * t * t * t + s * t * t;

}

/** 出场缩放：popFrom + (1 − popFrom) × outBack(年龄 / pop)。 */
export function shieldPopScale( age, S = SHIELD ) {

	return S.popFrom + ( 1 - S.popFrom ) * outBack( age / S.pop );

}

/** 包住角色的椭球半径：{ rx, ry }（rz = rx）。radius = 角色水平半径、height = 身高（米）。 */
export function shieldRadii( { radius, height }, S = SHIELD ) {

	return { rx: Math.max( radius * S.fit.radius, height * S.fit.width ), ry: height * S.fit.height };

}

/** 波前的测地角（弧度）：reach × (1 − e^(−rate × 年龄))，先快后慢。 */
export function rippleFront( age, S = SHIELD ) {

	return S.ripple.reach * ( 1 - Math.exp( - S.ripple.rate * Math.max( 0, age ) ) );

}

/** 波纹亮度包络：起手 0.02 s 升满，之后 (1 − 年龄 / life)^2.2 衰减到 0。 */
export function rippleGain( age, S = SHIELD ) {

	if ( age < 0 || age >= S.ripple.life ) return 0;
	return sstep( 0, 0.02, age ) * Math.pow( 1 - age / S.ripple.life, 2.2 );

}

/**
 * 受击环形缓冲（M03）：slots 个槽，每槽 { dir（护盾参数空间的单位向量）, age, grade（0 普通 / 1 精防） }。
 * 新的一击放进「最老的那个槽」（空槽年龄是哨兵 SHIELD.empty，最老）：按顺序来的受击等于轮转，6 个槽各自独立播完，
 * 在场的波纹不会被下一击覆盖（除非 6 个都还在播，那时覆盖最老的）。step(dt) 让所有槽变老。
 */
export class HitRing {

	constructor( slots = SHIELD.slots, empty = SHIELD.empty ) {

		this.n = slots;
		this.emptyAge = empty;
		this.dirs = new Float64Array( slots * 3 );
		this.ages = new Float64Array( slots );
		this.grades = new Float64Array( slots );
		this.count = 0; // 累计放进来的次数
		this.reset();

	}

	reset() {

		this.dirs.fill( 0 );
		for ( let i = 0; i < this.n; i ++ ) this.dirs[ i * 3 + 1 ] = 1;
		this.ages.fill( this.emptyAge );
		this.grades.fill( 0 );
		this.count = 0;
		return this;

	}

	/** 放一击：返回用到的槽号。dir 不必是单位向量（内部归一）。 */
	add( dir, grade = 0 ) {

		let slot = 0;
		for ( let i = 1; i < this.n; i ++ ) if ( this.ages[ i ] > this.ages[ slot ] ) slot = i;
		const l = Math.hypot( dir[ 0 ], dir[ 1 ], dir[ 2 ] ) || 1;
		this.dirs[ slot * 3 ] = dir[ 0 ] / l;
		this.dirs[ slot * 3 + 1 ] = dir[ 1 ] / l;
		this.dirs[ slot * 3 + 2 ] = dir[ 2 ] / l;
		this.ages[ slot ] = 0;
		this.grades[ slot ] = grade;
		this.count ++;
		return slot;

	}

	step( dt ) {

		for ( let i = 0; i < this.n; i ++ ) this.ages[ i ] = Math.min( this.emptyAge, this.ages[ i ] + dt );

	}

	/** 还在播的槽数（年龄 < life）。 */
	live( life = SHIELD.ripple.life ) {

		let n = 0;
		for ( let i = 0; i < this.n; i ++ ) if ( this.ages[ i ] < life ) n ++;
		return n;

	}

}

/** 参数空间方向 → 椭球表面点（center + radii ∘ dir）。radii = { rx, ry }。 */
export function ellipsoidPoint( center, radii, dir, out = [ 0, 0, 0 ] ) {

	out[ 0 ] = center[ 0 ] + radii.rx * dir[ 0 ];
	out[ 1 ] = center[ 1 ] + radii.ry * dir[ 1 ];
	out[ 2 ] = center[ 2 ] + radii.rx * dir[ 2 ];
	return out;

}

/** 椭球在参数方向 dir 处的外法线（单位向量）。 */
export function ellipsoidNormal( radii, dir, out = [ 0, 0, 0 ] ) {

	const x = dir[ 0 ] / radii.rx, y = dir[ 1 ] / radii.ry, z = dir[ 2 ] / radii.rx;
	const l = Math.hypot( x, y, z ) || 1;
	out[ 0 ] = x / l;
	out[ 1 ] = y / l;
	out[ 2 ] = z / l;
	return out;

}

/** 世界点 → 参数空间方向（点相对中心除以半径再归一）。 */
export function ellipsoidDir( center, radii, point, out = [ 0, 0, 0 ] ) {

	const x = ( point[ 0 ] - center[ 0 ] ) / radii.rx, y = ( point[ 1 ] - center[ 1 ] ) / radii.ry, z = ( point[ 2 ] - center[ 2 ] ) / radii.rx;
	const l = Math.hypot( x, y, z ) || 1;
	out[ 0 ] = x / l;
	out[ 1 ] = y / l;
	out[ 2 ] = z / l;
	return out;

}

/** 两个单位向量的夹角（弧度）。 */
export function angleBetween( a, b ) {

	return Math.acos( Math.max( - 1, Math.min( 1, a[ 0 ] * b[ 0 ] + a[ 1 ] * b[ 1 ] + a[ 2 ] * b[ 2 ] ) ) );

}

/**
 * 挑一个受击方向（参数空间单位向量）：水平方位在 toward（[x, z]，攻击者那一侧，可带往相机偏的量）左右 spread 弧度内，
 * 仰角在 elev = [lo, hi]（弧度）内；和 avoid 里的方向至少隔 minSep 弧度（试 tries 次，取最远的那个）。随机数只来自 rng.next()。
 */
export function pickHitDir( rng, { toward = [ - 1, 0 ], spread = 1.0, elev = [ - 0.15, 0.75 ], avoid = [], minSep = 0.6, tries = 32 } = {} ) {

	const base = Math.atan2( toward[ 1 ], toward[ 0 ] );
	let best = null, bestSep = - 1;
	for ( let k = 0; k < tries; k ++ ) {

		const az = base + ( rng.next() * 2 - 1 ) * spread;
		const el = elev[ 0 ] + ( elev[ 1 ] - elev[ 0 ] ) * rng.next();
		const d = [ Math.cos( el ) * Math.cos( az ), Math.sin( el ), Math.cos( el ) * Math.sin( az ) ];
		let sep = Math.PI;
		for ( const a of avoid ) sep = Math.min( sep, angleBetween( d, a ) );
		if ( sep > bestSep ) {

			best = d;
			bestSep = sep;

		}

		if ( sep >= minSep ) break;

	}

	return best;

}

/**
 * 70 片碎片的布局（护盾破碎那一刻定下）：每片 { dir（参数空间出生方向）, speed, life, size: [长, 宽, 厚]（米，未乘实例尺度）,
 * axis（自转轴，单位向量）, spin（rad/s）, phase（初始转角）, heat（0..1 刚碎时边缘多亮）, delay（出生晚几秒，碎裂从受击处往外传） }。
 * 不对称：靠最后一次受击方向 lastHit 的一侧更多、更快、更大（bias），整体往上抛一点；尺寸、长宽比、厚度、速度、寿命各自独立取，
 * 不是一样大小的一把（不会读成花瓣或雪花）。随机数只来自 rng.next()。
 */
export function shardLayout( rng, count = SHIELD.shards.count, { lastHit = null, S = SHIELD } = {} ) {

	const P = S.shards, out = [];
	const r = () => rng.next();
	const lerp = ( a, b, t ) => a + ( b - a ) * t;
	for ( let i = 0; i < count; i ++ ) {

		// 球面上大致均匀撒点（斐波那契螺旋 + 抖动）：不会挤成一团，也不是整齐的网格
		const k = ( i + 0.5 + ( r() - 0.5 ) * 0.8 ) / count;
		const y = 1 - 2 * k;
		const rr = Math.sqrt( Math.max( 0, 1 - y * y ) );
		const az = i * 2.39996323 + ( r() - 0.5 ) * 0.5;
		const dir = [ rr * Math.cos( az ), y, rr * Math.sin( az ) ];
		const side = lastHit ? 0.5 + 0.5 * ( dir[ 0 ] * lastHit[ 0 ] + dir[ 1 ] * lastHit[ 1 ] + dir[ 2 ] * lastHit[ 2 ] ) : 0.5;
		const w = Math.pow( side, 1.5 ) * P.bias; // 0 背面 … bias 受击那一侧
		const speed = lerp( P.speed[ 0 ], P.speed[ 1 ], Math.min( 1, Math.pow( r(), 1.4 ) * ( 1 - P.bias * 0.5 ) + w ) );
		const size = lerp( P.size[ 0 ], P.size[ 1 ], Math.min( 1, Math.pow( r(), 1.8 ) + w * 0.35 ) );
		const aspect = lerp( P.aspect[ 0 ], P.aspect[ 1 ], r() );
		const thick = lerp( P.thick[ 0 ], P.thick[ 1 ], r() );
		const life = lerp( P.life[ 0 ], P.life[ 1 ], r() );
		const ax = [ r() * 2 - 1, r() * 2 - 1, r() * 2 - 1 ];
		const al = Math.hypot( ax[ 0 ], ax[ 1 ], ax[ 2 ] ) || 1;
		const spin = lerp( P.spin[ 0 ], P.spin[ 1 ], r() ) * ( r() < 0.5 ? - 1 : 1 );
		out.push( {
			dir, speed, life,
			size: [ size, size * aspect, size * thick ],
			axis: [ ax[ 0 ] / al, ax[ 1 ] / al, ax[ 2 ] / al ],
			spin, phase: r() * Math.PI * 2,
			heat: 0.55 + 0.45 * r(),
			delay: lastHit ? ( 1 - side ) * 0.05 : 0
		} );

	}

	return out;

}

/**
 * 一片碎片在出生后 t 秒的位移（闭式：线性阻尼 drag + 重力 gravity），写进 out = [dx, dy, dz]，返回 out。
 * v0 = 初速度向量。x(t) = v0 (1 − e^(−kt)) / k + g (t / k − (1 − e^(−kt)) / k²)，g 朝下。
 */
export function shardOffset( v0, t, { gravity = SHIELD.shards.gravity, drag = SHIELD.shards.drag } = {}, out = [ 0, 0, 0 ] ) {

	const k = drag, e = Math.exp( - k * t );
	const a = ( 1 - e ) / k;
	const g = gravity * ( t / k - ( 1 - e ) / ( k * k ) );
	out[ 0 ] = v0[ 0 ] * a;
	out[ 1 ] = v0[ 1 ] * a - g;
	out[ 2 ] = v0[ 2 ] * a;
	return out;

}

/** 碎片的尺寸包络（寿命比例 x）：出生 0.04 内从 0.6 长到 1，最后 35% 缩到 0（缩没，不是透明度淡出：碎片是实体）。 */
export function shardScale( x ) {

	if ( x <= 0 || x >= 1 ) return 0;
	return ( 0.6 + 0.4 * sstep( 0, 0.04, x ) ) * ( 1 - sstep( 0.65, 1, x ) );

}

/** 星芒亮度（XSXB：hdr × smoothstep(0, 0.012, t) × e^(−t / (life × 0.38))）。 */
export function flashGain( t, life, hdr ) {

	if ( t < 0 ) return 0;
	return hdr * sstep( 0, 0.012, t ) * Math.exp( - t / ( life * 0.38 ) );

}

/** 闪光圈不透明度（XSXB：smoothstep(0, 0.008, t) × (1 − t / (1.75 life))^1.35）。 */
export function flashRingFade( t, life ) {

	if ( t < 0 ) return 0;
	const k = 1 - t / ( 1.75 * life );
	return k <= 0 ? 0 : sstep( 0, 0.008, t ) * Math.pow( k, 1.35 );

}

/** 闪光圈半径（终点 size 的比例）：outCubic 张开。 */
export function flashRingRadius( t, life ) {

	const x = clamp01( t / ( 1.75 * life ) );
	return 1 - Math.pow( 1 - x, 3 );

}

/** 护盾一轮的状态（示范和单测用）：age 出场后秒数、breakAt 破碎时刻（null = 还没收）→ 'pop' | 'idle' | 'overload' | 'shatter' | 'gone'。 */
export function shieldPhase( age, breakAt = null, S = SHIELD ) {

	if ( breakAt !== null && age >= breakAt ) {

		const x = age - breakAt;
		if ( x < S.overload ) return 'overload';
		if ( x < S.overload + S.shards.life[ 1 ] + 0.06 ) return 'shatter';
		return 'gone';

	}

	return age < Math.max( S.pop, S.reveal ) ? 'pop' : 'idle';

}
