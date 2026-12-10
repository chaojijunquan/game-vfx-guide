// png-data.js —— 最小 PNG 解码：字节进、RGBA8 出（纯函数，不依赖 three，浏览器与 Node 通用；tests/engine/atlas.test.mjs）
//
// 为什么不用 <img> / ImageBitmap：浏览器解码会按各自的规则做预乘再除回、色彩管理，低 alpha 处的颜色会差一两级，
// WebGPU 与 WebGL2 两条上传路径也不一样。贴图里存的是「sRGB 编码的线性预乘色」，自己解出原始字节交给 DataTexture，
// 两种后端拿到的数据逐字节相同，同一个种子的画面才谈得上确定。
// 只支持本仓 pack.py / bake.py 写出来的那一类：8 位、非隔行，颜色类型 0（灰度）/ 2（RGB）/ 4（灰度 + alpha）/ 6（RGBA）。

const SIGNATURE = [ 137, 80, 78, 71, 13, 10, 26, 10 ];
const CHANNELS = { 0: 1, 2: 3, 4: 2, 6: 4 };

/** zlib 流解压（PNG 的 IDAT）。用平台自带的 DecompressionStream('deflate')，Chrome / Node 18+ 都有。 */
export async function inflate( bytes ) {

	if ( typeof DecompressionStream !== 'function' ) throw new Error( 'png-data：这个环境没有 DecompressionStream，解不了 PNG' );
	const stream = new Blob( [ bytes ] ).stream().pipeThrough( new DecompressionStream( 'deflate' ) );
	return new Uint8Array( await new Response( stream ).arrayBuffer() );

}

/** 读 PNG 头与数据块：{ width, height, colorType, channels, idat（拼好的压缩数据） }。格式不支持时抛错（写明是哪一项）。 */
export function parsePng( buffer ) {

	const b = buffer instanceof Uint8Array ? buffer : new Uint8Array( buffer );
	for ( let i = 0; i < 8; i ++ ) if ( b[ i ] !== SIGNATURE[ i ] ) throw new Error( 'png-data：不是 PNG 文件' );
	const view = new DataView( b.buffer, b.byteOffset, b.byteLength );
	let p = 8, head = null;
	const parts = [];
	while ( p + 8 <= b.length ) {

		const len = view.getUint32( p ), type = String.fromCharCode( b[ p + 4 ], b[ p + 5 ], b[ p + 6 ], b[ p + 7 ] );
		const at = p + 8;
		if ( type === 'IHDR' ) {

			head = { width: view.getUint32( at ), height: view.getUint32( at + 4 ), depth: b[ at + 8 ], colorType: b[ at + 9 ], interlace: b[ at + 12 ] };

		} else if ( type === 'IDAT' ) parts.push( b.subarray( at, at + len ) );
		else if ( type === 'IEND' ) break;
		p = at + len + 4;

	}

	if ( ! head ) throw new Error( 'png-data：缺 IHDR' );
	if ( head.depth !== 8 ) throw new Error( `png-data：只支持 8 位，这张是 ${ head.depth } 位` );
	if ( head.interlace ) throw new Error( 'png-data：不支持隔行 PNG' );
	const channels = CHANNELS[ head.colorType ];
	if ( ! channels ) throw new Error( `png-data：不支持颜色类型 ${ head.colorType }（调色板图请先转成 RGBA）` );
	let total = 0;
	for ( const s of parts ) total += s.length;
	const idat = new Uint8Array( total );
	let o = 0;
	for ( const s of parts ) {

		idat.set( s, o );
		o += s.length;

	}

	return { width: head.width, height: head.height, colorType: head.colorType, channels, idat };

}

/** 逐行去滤波（PNG 规范 §9：0 无 / 1 左 / 2 上 / 3 平均 / 4 Paeth），原地还原成像素字节。 */
export function unfilter( raw, width, height, bpp ) {

	const stride = width * bpp, out = new Uint8Array( stride * height );
	for ( let y = 0; y < height; y ++ ) {

		const f = raw[ y * ( stride + 1 ) ], src = y * ( stride + 1 ) + 1, dst = y * stride, up = dst - stride;
		for ( let x = 0; x < stride; x ++ ) {

			const a = x >= bpp ? out[ dst + x - bpp ] : 0, b = y > 0 ? out[ up + x ] : 0, c = x >= bpp && y > 0 ? out[ up + x - bpp ] : 0;
			let v = raw[ src + x ];
			if ( f === 1 ) v += a;
			else if ( f === 2 ) v += b;
			else if ( f === 3 ) v += ( a + b ) >> 1;
			else if ( f === 4 ) {

				const pa = Math.abs( b - c ), pb = Math.abs( a - c ), pc = Math.abs( a + b - 2 * c );
				v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;

			} else if ( f !== 0 ) throw new Error( `png-data：第 ${ y } 行的滤波类型 ${ f } 不合法` );
			out[ dst + x ] = v & 255;

		}

	}

	return out;

}

/**
 * 解码成 RGBA8。返回 { width, height, data }，data 行序自上而下（PNG 第 0 行在前）。
 * flipY = true 时倒成自下而上（DataTexture 的第 0 行对应 v = 0，倒过来后 v = 1 是图的上边）。
 */
export async function decodePng( buffer, { flipY = false } = {} ) {

	const h = parsePng( buffer );
	const px = unfilter( await inflate( h.idat ), h.width, h.height, h.channels );
	const n = h.width * h.height, data = new Uint8Array( n * 4 );
	for ( let i = 0; i < n; i ++ ) {

		const y = ( i / h.width ) | 0, x = i - y * h.width;
		const o = ( ( flipY ? h.height - 1 - y : y ) * h.width + x ) * 4, s = i * h.channels;
		if ( h.channels === 4 ) {

			data[ o ] = px[ s ]; data[ o + 1 ] = px[ s + 1 ]; data[ o + 2 ] = px[ s + 2 ]; data[ o + 3 ] = px[ s + 3 ];

		} else if ( h.channels === 3 ) {

			data[ o ] = px[ s ]; data[ o + 1 ] = px[ s + 1 ]; data[ o + 2 ] = px[ s + 2 ]; data[ o + 3 ] = 255;

		} else {

			data[ o ] = data[ o + 1 ] = data[ o + 2 ] = px[ s ];
			data[ o + 3 ] = h.channels === 2 ? px[ s + 1 ] : 255;

		}

	}

	return { width: h.width, height: h.height, data };

}
