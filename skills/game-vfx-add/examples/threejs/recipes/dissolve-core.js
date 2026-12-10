// dissolve-core.js —— M01 溶解（D3「溶解消失」）的画法参数与纯函数（不依赖 three，可在 Node 里测：tests/engine/d3.test.mjs）
//
// 配方本体在 M01-dissolve.js（从这里再导出同名的量）。思路出自 rollshade src/runtime/statuses.ts dissolveField（MIT，G2 §1.1）：
//   溶解键 key = 高度项 + 噪声项（物体空间三向投影采样同一张四方连续噪声），阈值 thr 随进度扫过 key 的范围；
//   d = key − thr，d <= 0 的片元丢掉（maskNode，S10：阴影跟着同步），0 < d < edge 是边缘发光带，再往前一段是烧焦区。
//   粒子从「当前在边缘带里」的表面点出生：预先在表面按面积撒一批点、在 CPU 上用同一张噪声的字节算出每个点的 key、按 key 排好，
//   每步二分查出落在带里的那一段，发射器（BandEmitter）只从这一段里挑点。GPU 端多加的一层细颗粒（detail）CPU 不算，带子的容差盖得住。

const clamp01 = ( x ) => Math.min( 1, Math.max( 0, x ) );
const sstep = ( a, b, x ) => {

	const t = clamp01( ( x - a ) / ( b - a ) );
	return t * t * ( 3 - 2 * t );

};

/**
 * 画法参数（看图定，暂定；出处写在各项后面）。key 是无量纲的（0 = 最先烧到、1 = 最后烧到）。
 *   duration  主体溶解时长（秒）：G2 §1.1 rollshade dissolve 1.6 s；设计书 §3.2 D3「1.6 s 从头往下溶解」
 *   edge      边缘自发光宽（key 单位）：设计书 §3.2 D3「边缘自发光宽 0.06」（rollshade smoothstep(0.07, 0, d)）
 *   char      烧焦区宽（key 单位，边缘带再往前）：发暗、裂纹里透出暗紫光 —— 前沿还没到就先「烤」一下，不是一条线直接切过去
 *   height / noise   key 的两项权重：高度项让它从头往下走，噪声项让前沿起伏（rollshade 是 0.25 / 0.75 的随机方向溶解；
 *             这里要「从头往下」，高度占大头：噪声 0.25 → 前沿上下起伏约 0.25 / 0.75 × 身高 ≈ 0.6 m，不是一条水平扫描线；
 *             噪声的空间梯度约是高度梯度的 2 倍，前沿前方会先烧出几个洞，但不碎成满身小岛（第 1 版 0.38 / 0.85 看到的「电网」）
 *   freq      噪声频率（每米几个周期，三向投影）；offsets 三个投影面各自的偏移（错开，不让三面图案对齐）
 *   detail    GPU 端细颗粒（贴图 B 通道，freq 每米周期、amp 振幅）：前沿的毛刺
 *   spatial   边缘带 / 烧焦区在表面上最宽多少米（GPU 端）：key 的空间梯度小的地方（噪声和高度项方向相反、互相抵掉的「平台」），
 *             同样 0.06 的 key 宽度在表面上会摊成一大片（第 8 版近景 1.17 s，下摆那一块整片发紫）。着色器用屏幕空间导数估出 |∇key|（只算平滑的那部分，
 *             不含细颗粒），把带宽收成 min(edge, |∇key| × spatial.edge)：正常处仍是 0.06（纯高度梯度 0.42 / m 时约 0.14 m），平台处收窄成一条线
 *   margin    起止留白：起点 thr = kMin − edge − margin（第一帧前沿还没进表面），终点 thr = kMax + detail.amp + margin（全部吃掉，不留残片）
 *   ease      进度曲线 p(u) = lin·u + (1 − lin)·smoothstep(u)：起步斜率 lin（起势慢一点），中段最快，收尾放慢（最后几块残片是被边缘慢慢吃掉的）
 *   tail      主体溶解完之后粒子还要多久散完（秒，上限；N9 模板 1.6–3.6 s：1.6 + 1.4 ≈ 3.0 s）
 *   samples   表面撒点数（按档位：粒子从这些点出生）
 */
export const DISSOLVE = Object.freeze( {
	duration: 1.6,
	edge: 0.06,
	char: 0.15,
	height: 0.78,
	noise: 0.22,
	freq: 0.5,
	offsets: Object.freeze( [ [ 0.13, 0.71 ], [ 0.37, 0.29 ], [ 0.53, 0.11 ] ] ),
	detail: Object.freeze( { freq: 2.2, amp: 0.012 } ),
	spatial: Object.freeze( { edge: 0.14, char: 0.3 } ),
	margin: 0.02,
	ease: Object.freeze( { lin: 0.5 } ),
	tail: 1.4,
	samples: Object.freeze( { high: 1600, med: 1200, low: 800 } )
} );

/** 进度曲线：u = t / duration（夹到 0..1）→ p。 */
export function dissolveProgress( u, { lin = DISSOLVE.ease.lin } = {} ) {

	const x = clamp01( u );
	return lin * x + ( 1 - lin ) * x * x * ( 3 - 2 * x );

}

/** 进度曲线的斜率（dp/du），发射率按它走（前沿走得快的时候掉的灰多）。 */
export function dissolveSpeed( u, { lin = DISSOLVE.ease.lin } = {} ) {

	if ( u < 0 || u > 1 ) return 0;
	return lin + ( 1 - lin ) * 6 * u * ( 1 - u );

}

/** 阈值的起止（key 范围 → [thr0, thr1]）。 */
export function thresholdRange( kMin, kMax, { edge = DISSOLVE.edge, margin = DISSOLVE.margin, detail = DISSOLVE.detail.amp } = {} ) {

	return [ kMin - detail - edge - margin, kMax + detail + margin ];

}

/** t 秒（溶解开始后）时的阈值。 */
export function thresholdAt( t, range, duration = DISSOLVE.duration ) {

	const p = dissolveProgress( t / duration );
	return range[ 0 ] + ( range[ 1 ] - range[ 0 ] ) * p;

}

/**
 * 噪声贴图的双线性采样器（四方连续，repeat）。data：RGBA8（行优先，第 0 行 = v 0，和 DataTexture 上传后的 uv 一致）；
 * 返回 (u, v, ch) → 0..1。纹素中心在 (i + 0.5) / w。
 */
export function noiseSampler( data, w, h ) {

	return ( u, v, ch = 0 ) => {

		const x = u * w - 0.5, y = v * h - 0.5;
		const x0 = Math.floor( x ), y0 = Math.floor( y );
		const fx = x - x0, fy = y - y0;
		const xa = ( ( x0 % w ) + w ) % w, xb = ( xa + 1 ) % w;
		const ya = ( ( y0 % h ) + h ) % h, yb = ( ya + 1 ) % h;
		const at = ( xi, yi ) => data[ ( yi * w + xi ) * 4 + ch ];
		const top = at( xa, ya ) + ( at( xb, ya ) - at( xa, ya ) ) * fx;
		const bot = at( xa, yb ) + ( at( xb, yb ) - at( xa, yb ) ) * fx;
		return ( top + ( bot - top ) * fy ) / 255;

	};

}

/** 三向投影权重：|n|^4 归一化（和着色器同一个式子）。 */
export function triplanarWeights( nx, ny, nz ) {

	const ax = nx * nx * nx * nx, ay = ny * ny * ny * ny, az = nz * nz * nz * nz;
	const s = ax + ay + az || 1;
	return [ ax / s, ay / s, az / s ];

}

/**
 * CPU 端的溶解键（不含 GPU 细颗粒）。p、n：物体空间位置与法线；bounds：{ yMin, yMax }；sample：noiseSampler 的返回值。
 * 着色器（M01-dissolve.js dissolveKeyNode）用同一套常数：key = height·(1 − hN) + noise·tri(R)。
 */
export function dissolveKey( px, py, pz, nx, ny, nz, bounds, sample, P = DISSOLVE ) {

	const [ wx, wy, wz ] = triplanarWeights( nx, ny, nz );
	const f = P.freq, o = P.offsets;
	const r = wx * sample( pz * f + o[ 0 ][ 0 ], py * f + o[ 0 ][ 1 ], 0 )
		+ wy * sample( px * f + o[ 1 ][ 0 ], pz * f + o[ 1 ][ 1 ], 0 )
		+ wz * sample( px * f + o[ 2 ][ 0 ], py * f + o[ 2 ][ 1 ], 0 );
	const hN = clamp01( ( py - bounds.yMin ) / Math.max( 1e-6, bounds.yMax - bounds.yMin ) );
	return P.height * ( 1 - hN ) + P.noise * r;

}

/** 小的确定性随机数（mulberry32）：撒点只依赖 seed，和特效随机流无关（同一个网格的表格所有实例共用）。 */
export function seededRandom( seed ) {

	let a = seed >>> 0;
	return () => {

		a = ( a + 0x6D2B79F5 ) >>> 0;
		let t = a;
		t = Math.imul( t ^ ( t >>> 15 ), t | 1 );
		t ^= t + Math.imul( t ^ ( t >>> 7 ), t | 61 );
		return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296;

	};

}

/**
 * 表面撒点表：按三角形面积分层抽样 count 个点（重心坐标随机），法线按顶点法线插值。
 * geo：{ position: Float32Array(xyz), normal: Float32Array(xyz), index?: 整数数组 }。
 * 返回 { count, pos, nrm, key, bounds, kMin, kMax }：pos / nrm 是 Float32Array(3n)，key 是 Float32Array(n)，全部按 key 从小到大排好。
 */
export function surfaceTable( geo, count, sample, { seed = 7, P = DISSOLVE } = {} ) {

	const pos = geo.position, nrm = geo.normal, idx = geo.index || null;
	const tri = idx ? idx.length / 3 : pos.length / 9;
	const vi = ( t, k ) => ( idx ? idx[ t * 3 + k ] : t * 3 + k );
	let yMin = Infinity, yMax = - Infinity;
	for ( let i = 1; i < pos.length; i += 3 ) {

		if ( pos[ i ] < yMin ) yMin = pos[ i ];
		if ( pos[ i ] > yMax ) yMax = pos[ i ];

	}

	const bounds = { yMin, yMax };
	const cum = new Float64Array( tri );
	let total = 0;
	for ( let t = 0; t < tri; t ++ ) {

		const a = vi( t, 0 ) * 3, b = vi( t, 1 ) * 3, c = vi( t, 2 ) * 3;
		const ux = pos[ b ] - pos[ a ], uy = pos[ b + 1 ] - pos[ a + 1 ], uz = pos[ b + 2 ] - pos[ a + 2 ];
		const wx = pos[ c ] - pos[ a ], wy = pos[ c + 1 ] - pos[ a + 1 ], wz = pos[ c + 2 ] - pos[ a + 2 ];
		const cx = uy * wz - uz * wy, cy = uz * wx - ux * wz, cz = ux * wy - uy * wx;
		total += 0.5 * Math.hypot( cx, cy, cz );
		cum[ t ] = total;

	}

	const rnd = seededRandom( seed );
	const rows = [];
	let t = 0;
	for ( let i = 0; i < count; i ++ ) {

		const target = ( i + rnd() ) / count * total;
		while ( t < tri - 1 && cum[ t ] < target ) t ++;
		let r1 = rnd(), r2 = rnd();
		if ( r1 + r2 > 1 ) {

			r1 = 1 - r1;
			r2 = 1 - r2;

		}

		const w0 = 1 - r1 - r2;
		const a = vi( t, 0 ) * 3, b = vi( t, 1 ) * 3, c = vi( t, 2 ) * 3;
		const p = [ 0, 1, 2 ].map( ( k ) => w0 * pos[ a + k ] + r1 * pos[ b + k ] + r2 * pos[ c + k ] );
		const n = [ 0, 1, 2 ].map( ( k ) => w0 * nrm[ a + k ] + r1 * nrm[ b + k ] + r2 * nrm[ c + k ] );
		const nl = Math.hypot( n[ 0 ], n[ 1 ], n[ 2 ] ) || 1;
		n[ 0 ] /= nl;
		n[ 1 ] /= nl;
		n[ 2 ] /= nl;
		rows.push( { p, n, k: dissolveKey( p[ 0 ], p[ 1 ], p[ 2 ], n[ 0 ], n[ 1 ], n[ 2 ], bounds, sample, P ) } );

	}

	rows.sort( ( x, y ) => x.k - y.k );
	const out = { count, pos: new Float32Array( count * 3 ), nrm: new Float32Array( count * 3 ), key: new Float32Array( count ), bounds, kMin: 0, kMax: 0 };
	rows.forEach( ( r, i ) => {

		out.pos.set( r.p, i * 3 );
		out.nrm.set( r.n, i * 3 );
		out.key[ i ] = r.k;

	} );
	out.kMin = count ? out.key[ 0 ] : 0;
	out.kMax = count ? out.key[ count - 1 ] : 0;
	return out;

}

/** 有序数组里第一个 >= x 的下标（二分）。 */
export function lowerBound( arr, x ) {

	let lo = 0, hi = arr.length;
	while ( lo < hi ) {

		const mid = ( lo + hi ) >> 1;
		if ( arr[ mid ] < x ) lo = mid + 1;
		else hi = mid;

	}

	return lo;

}

/** 当前阈值下 key 落在 [thr + lo, thr + hi) 里的那一段表格下标 [i0, i1)。 */
export function bandRange( table, thr, lo, hi ) {

	return [ lowerBound( table.key, thr + lo ), lowerBound( table.key, thr + hi ) ];

}

/**
 * 粒子发射率倍数（乘在 baseRate 上）：带里的点占全表的比例 / ref（前沿扫过的表面越宽、掉的灰越多）× 前沿速度（dissolveSpeed），夹到 cap。
 * 头顶那一小块刚烧起来时少，躯干最宽处最多，脚下最后几块又少 —— 节奏是表面形状自己给的。
 */
export function bandRate( n, count, u, { ref = 0.07, cap = 1.6 } = {} ) {

	if ( ! count || n <= 0 ) return 0;
	return Math.min( cap, ( n / count ) / ref ) * dissolveSpeed( u );

}

/**
 * quarks 的发射形状（鸭子类型：type / initialize / update / toJSON / clone）：从表格当前那一段 [i0, i1) 里随机挑一个点出生，
 * 位置沿法线外推 out 米，速度 = 法线 × push + 上 × lift + 水平随机 × spread（各取区间内随机，再乘 startSpeed）。
 * 坐标是网格的物体空间：配方把发射器摆在网格的世界变换上（worldSpace 粒子出生时乘发射器矩阵，速度乘法线矩阵）。
 * 带是空的时候退回全表随机（只有预热编译时会这样）。随机数用 Math.random（Director 在粒子更新时换成实例自己的随机流）。
 */
export class BandEmitter {

	constructor( table = null, { push = [ 0.05, 0.3 ], lift = [ 0.2, 0.6 ], spread = 0.12, out = 0.01 } = {} ) {

		this.type = 'dissolve-band';
		this.table = table;
		this.o = { push, lift, spread, out };
		this.i0 = 0;
		this.i1 = 0;

	}

	setTable( table ) {

		this.table = table;
		this.i0 = this.i1 = 0;

	}

	setBand( i0, i1 ) {

		this.i0 = i0;
		this.i1 = Math.max( i0, i1 );

	}

	initialize( p ) {

		const T = this.table, o = this.o;
		const rnd = ( r ) => r[ 0 ] + ( r[ 1 ] - r[ 0 ] ) * Math.random();
		if ( ! T || ! T.count ) {

			p.position.set( 0, 0, 0 );
			p.velocity.set( 0, rnd( o.lift ), 0 ).multiplyScalar( p.startSpeed );
			return;

		}

		const n = this.i1 - this.i0;
		const i = n > 0 ? this.i0 + Math.min( n - 1, Math.floor( Math.random() * n ) ) : Math.min( T.count - 1, Math.floor( Math.random() * T.count ) );
		const j = i * 3, P = T.pos, N = T.nrm;
		p.position.set( P[ j ] + N[ j ] * o.out, P[ j + 1 ] + N[ j + 1 ] * o.out, P[ j + 2 ] + N[ j + 2 ] * o.out );
		const push = rnd( o.push ), lift = rnd( o.lift ), a = Math.random() * Math.PI * 2, s = o.spread * Math.random();
		p.velocity.set( N[ j ] * push + Math.cos( a ) * s, N[ j + 1 ] * push + lift, N[ j + 2 ] * push + Math.sin( a ) * s ).multiplyScalar( p.startSpeed );

	}

	update() {}

	toJSON() {

		return { type: this.type };

	}

	clone() {

		const c = new BandEmitter( this.table, this.o );
		c.setBand( this.i0, this.i1 );
		return c;

	}

}

/** 带里的点的平均高度（物体空间 y；最多看 maxN 个，均匀跳着取）。光源跟着前沿往下走用。 */
export function bandHeight( table, i0, i1, maxN = 48 ) {

	const n = i1 - i0;
	if ( n <= 0 ) return null;
	const step = Math.max( 1, Math.floor( n / maxN ) );
	let s = 0, c = 0;
	for ( let i = i0; i < i1; i += step ) {

		s += table.pos[ i * 3 + 1 ];
		c ++;

	}

	return s / c;

}

export { sstep as dissolveSmoothstep };
