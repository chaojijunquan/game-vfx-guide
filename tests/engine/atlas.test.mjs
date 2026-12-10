// 贴图特效的纯逻辑（ART-TEX 阶段 2）：png-data.js（自己解 PNG，两种后端拿到的字节相同）、atlas-core.js（清单取文件、
// 序列帧播放、单帧动画的时间曲线）；以及仓里那套运行时贴图 demo/assets/vfx-tex/ 和清单对得上、各档显存落在预算内。
import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync, crc32 } from 'node:zlib';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { parsePng, unfilter, decodePng, inflate } from '../../code/threejs/png-data.js';
import {
	ATLAS_TIERS, atlasFiles, atlasKB, flipbookFrame, sampleTrack, burstFrame, burstDuration, burstCurves, spriteBurstCurves, dustCurves,
	dissolveParams, sstep, BURST_PLAY, SPRITE_BURST
} from '../../code/threejs/atlas-core.js';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..', '..' );
const TEX = join( ROOT, 'demo', 'assets', 'vfx-tex' );
const manifest = JSON.parse( readFileSync( join( TEX, 'manifest.json' ), 'utf8' ) );

// ---- 造一张 PNG（逐行指定滤波类型），和解码器各写各的 ----
function chunk( type, data ) {

	const head = Buffer.alloc( 8 ), tail = Buffer.alloc( 4 );
	head.writeUInt32BE( data.length, 0 );
	head.write( type, 4, 'latin1' );
	tail.writeUInt32BE( crc32( Buffer.concat( [ head.subarray( 4 ), data ] ) ) >>> 0, 0 );
	return Buffer.concat( [ head, data, tail ] );

}

function paeth( a, b, c ) {

	const p = a + b - c, pa = Math.abs( p - a ), pb = Math.abs( p - b ), pc = Math.abs( p - c );
	return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;

}

/** pixels：height × width × bpp 的原始字节；filters[y] 是那一行用的滤波类型。idatSplit > 0 时把 IDAT 拆成几块。 */
function makePng( width, height, colorType, pixels, filters, { depth = 8, interlace = 0, idatSplit = 0 } = {} ) {

	const bpp = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ colorType ], stride = width * bpp; // 3 = 调色板（只为测报错）
	const raw = Buffer.alloc( ( stride + 1 ) * height );
	for ( let y = 0; y < height; y ++ ) {

		const f = filters[ y % filters.length ];
		raw[ y * ( stride + 1 ) ] = f;
		for ( let x = 0; x < stride; x ++ ) {

			const cur = pixels[ y * stride + x ];
			const a = x >= bpp ? pixels[ y * stride + x - bpp ] : 0, b = y > 0 ? pixels[ ( y - 1 ) * stride + x ] : 0, c = x >= bpp && y > 0 ? pixels[ ( y - 1 ) * stride + x - bpp ] : 0;
			const pred = f === 0 ? 0 : f === 1 ? a : f === 2 ? b : f === 3 ? ( a + b ) >> 1 : paeth( a, b, c );
			raw[ y * ( stride + 1 ) + 1 + x ] = ( cur - pred ) & 255;

		}

	}

	const ihdr = Buffer.alloc( 13 );
	ihdr.writeUInt32BE( width, 0 );
	ihdr.writeUInt32BE( height, 4 );
	ihdr[ 8 ] = depth;
	ihdr[ 9 ] = colorType;
	ihdr[ 12 ] = interlace;
	const z = deflateSync( raw );
	const idats = idatSplit > 0
		? Array.from( { length: idatSplit }, ( _, i ) => chunk( 'IDAT', z.subarray( Math.floor( z.length * i / idatSplit ), Math.floor( z.length * ( i + 1 ) / idatSplit ) ) ) )
		: [ chunk( 'IDAT', z ) ];
	return new Uint8Array( Buffer.concat( [ Buffer.from( [ 137, 80, 78, 71, 13, 10, 26, 10 ] ), chunk( 'IHDR', ihdr ), chunk( 'tEXt', Buffer.from( 'k\0v' ) ), ...idats, chunk( 'IEND', Buffer.alloc( 0 ) ) ] ) );

}

function noise( n, seed = 1 ) {

	const out = new Uint8Array( n );
	let s = seed >>> 0;
	for ( let i = 0; i < n; i ++ ) {

		s = ( Math.imul( s, 1664525 ) + 1013904223 ) >>> 0;
		out[ i ] = s >>> 24;

	}

	return out;

}

test( 'png-data：RGBA 五种滤波各一行以上，解出来和原始字节逐字节相同；IDAT 拆成几块也一样', async () => {

	const w = 13, h = 10, px = noise( w * h * 4, 7 );
	for ( const split of [ 0, 3 ] ) {

		const img = await decodePng( makePng( w, h, 6, px, [ 0, 1, 2, 3, 4 ], { idatSplit: split } ) );
		assert.equal( img.width, w );
		assert.equal( img.height, h );
		assert.deepEqual( [ ...img.data ], [ ...px ] );

	}

} );

test( 'png-data：flipY 把行序倒成自下而上（第 0 行 = 图的最下面一行）', async () => {

	const w = 5, h = 4, px = noise( w * h * 4, 3 );
	const img = await decodePng( makePng( w, h, 6, px, [ 4 ] ), { flipY: true } );
	for ( let y = 0; y < h; y ++ ) assert.deepEqual( [ ...img.data.subarray( y * w * 4, ( y + 1 ) * w * 4 ) ], [ ...px.subarray( ( h - 1 - y ) * w * 4, ( h - y ) * w * 4 ) ] );

} );

test( 'png-data：灰度 / RGB / 灰度 + alpha 展开成 RGBA（没有 alpha 的补 255）', async () => {

	const w = 6, h = 3;
	const g = noise( w * h, 5 ), rgb = noise( w * h * 3, 6 ), ga = noise( w * h * 2, 8 );
	const a = await decodePng( makePng( w, h, 0, g, [ 1, 3 ] ) );
	const b = await decodePng( makePng( w, h, 2, rgb, [ 4, 2 ] ) );
	const c = await decodePng( makePng( w, h, 4, ga, [ 3, 4 ] ) );
	for ( let i = 0; i < w * h; i ++ ) {

		assert.deepEqual( [ ...a.data.subarray( i * 4, i * 4 + 4 ) ], [ g[ i ], g[ i ], g[ i ], 255 ] );
		assert.deepEqual( [ ...b.data.subarray( i * 4, i * 4 + 4 ) ], [ rgb[ i * 3 ], rgb[ i * 3 + 1 ], rgb[ i * 3 + 2 ], 255 ] );
		assert.deepEqual( [ ...c.data.subarray( i * 4, i * 4 + 4 ) ], [ ga[ i * 2 ], ga[ i * 2 ], ga[ i * 2 ], ga[ i * 2 + 1 ] ] );

	}

} );

test( 'png-data：不支持的格式当场报错并写明是哪一项（16 位、隔行、调色板、不是 PNG、滤波类型不合法）', async () => {

	const px = noise( 4 * 4 * 4 );
	assert.throws( () => parsePng( makePng( 4, 4, 6, px, [ 0 ], { depth: 16 } ) ), /只支持 8 位/ );
	assert.throws( () => parsePng( makePng( 4, 4, 6, px, [ 0 ], { interlace: 1 } ) ), /隔行/ );
	assert.throws( () => parsePng( makePng( 4, 4, 3, px, [ 0 ] ) ), /颜色类型 3/ );
	assert.throws( () => parsePng( new Uint8Array( 32 ) ), /不是 PNG/ );
	assert.throws( () => unfilter( new Uint8Array( [ 9, 1, 2, 3, 4 ] ), 1, 1, 4 ), /滤波类型 9/ );
	assert.deepEqual( [ ...await inflate( deflateSync( Buffer.from( [ 1, 2, 3 ] ) ) ) ], [ 1, 2, 3 ] );

} );

test( '清单：每档列出的文件都在仓里，尺寸是 2 的幂的正方形（刀光带贴图 kind = ribbon 是长条，两边各自是 2 的幂），图集能被格数整除；仓里没有清单之外的 PNG', () => {

	const used = new Set();
	for ( const tier of ATLAS_TIERS ) {

		for ( const { name, file, info } of atlasFiles( manifest, tier ) ) {

			used.add( file );
			const h = parsePng( readFileSync( join( TEX, file ) ) );
			if ( info.kind === 'ribbon' ) assert.ok( h.width > h.height && ! info.grid, `${ file }：刀光带贴图是横向长条（u = 年龄），不分格` );
			else assert.equal( h.width, h.height, `${ file } 不是正方形` );
			assert.equal( h.width & ( h.width - 1 ), 0, `${ file } 宽不是 2 的幂` );
			assert.equal( h.height & ( h.height - 1 ), 0, `${ file } 高不是 2 的幂` );
			assert.equal( h.colorType, 6, `${ file } 不是 RGBA` );
			if ( info.grid ) {

				assert.equal( h.width % info.grid[ 0 ], 0, `${ name } 的格子除不尽` );
				assert.equal( info.frames, info.grid[ 0 ] * info.grid[ 1 ] );

			}

		}

	}

	const onDisk = readdirSync( TEX ).filter( ( f ) => f.endsWith( '.png' ) ).sort();
	assert.deepEqual( onDisk, [ ...used ].sort() );
	assert.throws( () => atlasFiles( manifest, 'ultra' ), /档位/ );

} );

test( '清单：low 档不加载烘焙爆炸和尘团（纯单帧），改用烟团单帧；high / med 相反', () => {

	const names = ( tier ) => atlasFiles( manifest, tier ).map( ( e ) => e.name ).sort();
	assert.deepEqual( names( 'high' ), [ 'ash_flakes', 'decal', 'dissolve_noise', 'dust_burst', 'ember', 'explosion', 'fire_ball', 'fire_burst', 'fire_loop', 'ink_puff', 'slash_body', 'slash_edge', 'slash_glow', 'tiles', 'toon_dust' ] );
	assert.deepEqual( names( 'med' ), names( 'high' ) );
	// low：刀光只留刀身一张（不画柔光层和金线，T1-blade-slash.js）
	// D3 溶解的噪声与灰烬图集三档都有（low 取 128 小图）；D4 格挡的墨烟图集同样三档都有（low 取 128 小图）
	// D5 落地的卡通尘团图集三档都在清单里（low 取 128 小图；low 档不画尘团，只预载不画）
	assert.deepEqual( names( 'low' ), [ 'ash_flakes', 'decal', 'dissolve_noise', 'ember', 'fire_ball', 'fire_burst', 'fire_loop', 'ink_puff', 'slash_body', 'smoke_puff', 'tiles', 'toon_dust' ] );
	assert.equal( manifest.textures.explosion.track.length, 64 );
	assert.ok( manifest.textures.fire_burst.rms_radius > 0.1 && manifest.textures.dust_burst.base > 0.5 );

} );

test( '显存估算（RGBA8 带 mipmap，和 textures.js textureKB 同一口径）：两个特效各档合计都在预算内', () => {

	assert.equal( atlasKB( 256, 256 ), 342 );
	assert.equal( atlasKB( 512, 512 ), 1366 );
	assert.equal( atlasKB( 64, 64, false ), 16 );
	// 配方实际用到的贴图（C02b / C01b 的构造函数）；上限照 skills/game-vfx-budget/scripts/vfx_budget_check.py：
	// pc high 4096 / med 3072 KB；low 档同时对手机 high 档的 1024 KB
	const USE = {
		fireball: [ 'fire_loop', 'fire_ball', 'ember', 'tiles' ],
		impact: { high: [ 'explosion', 'fire_burst', 'dust_burst', 'ember', 'tiles', 'decal' ], low: [ 'fire_burst', 'smoke_puff', 'ember', 'tiles', 'decal' ] }
	};
	const LIMIT = { high: 4096, med: 3072, low: 1024 };
	const kb = ( tier, list ) => list.reduce( ( s, name ) => {

		const h = parsePng( readFileSync( join( TEX, manifest.textures[ name ].files[ tier ] ) ) );
		return s + atlasKB( h.width, h.height );

	}, 0 );
	const got = {};
	for ( const tier of ATLAS_TIERS ) {

		got[ tier ] = { fireball: kb( tier, USE.fireball ), impact: kb( tier, tier === 'low' ? USE.impact.low : USE.impact.high ) };
		assert.ok( got[ tier ].fireball <= LIMIT[ tier ], `${ tier } 火球 ${ got[ tier ].fireball } KB` );
		assert.ok( got[ tier ].impact <= LIMIT[ tier ], `${ tier } 冲击 ${ got[ tier ].impact } KB` );

	}

	assert.deepEqual( got, { high: { fireball: 2136, impact: 2820 }, med: { fireball: 2136, impact: 2820 }, low: { fireball: 792, impact: 878 } } );

} );

test( 'flipbookFrame：循环的取模、一次性的停在最后一帧；sampleTrack 线性插值、越界取端点', () => {

	assert.equal( flipbookFrame( 0.5, { fps: 30, frames: 64, loop: true } ), 15 );
	assert.ok( Math.abs( flipbookFrame( 64 / 30 + 0.1, { fps: 30, frames: 64, loop: true } ) - 3 ) < 1e-9 );
	assert.equal( flipbookFrame( 9, { fps: 48, frames: 64, loop: false } ), 63 );
	assert.equal( flipbookFrame( - 1, { fps: 48, frames: 64, loop: false } ), 0 );
	const tr = [ [ 0, 0, 1 ], [ 1, 2, 3 ], [ 3, 2, 5 ] ];
	assert.deepEqual( sampleTrack( tr, 0.5 ), [ 0.5, 1, 2 ] );
	assert.deepEqual( sampleTrack( tr, 2 ), [ 3, 2, 5 ] );
	assert.deepEqual( sampleTrack( tr, 99 ), [ 3, 2, 5 ] );
	assert.deepEqual( sampleTrack( tr, - 3 ), [ 0, 0, 1 ] );

} );

test( 'burstFrame：前段原速、之后平滑放慢（帧号与速度都连续、单调不减）、停在最后一帧；burstDuration 正好放完', () => {

	const P = BURST_PLAY, t1 = P.holdUntil / P.fps;
	assert.ok( Math.abs( burstFrame( 0.25 ) - 12 ) < 1e-9 );
	assert.ok( Math.abs( burstFrame( t1 ) - P.holdUntil ) < 1e-9 );
	const h = 1 / 600;
	let prev = 0, prevV = P.fps;
	for ( let t = 0; t < 2.2; t += h ) {

		const f = burstFrame( t ), v = ( f - prev ) / h;
		assert.ok( f >= prev - 1e-12, `t = ${ t } 帧号倒退` );
		if ( t > h && f < P.frames - 1 - 1e-6 ) assert.ok( Math.abs( v - prevV ) < 0.4, `t = ${ t.toFixed( 3 ) } 播放速度跳了 ${ ( v - prevV ).toFixed( 2 ) } 帧 / 秒` );
		prev = f;
		prevV = v;

	}

	const D = burstDuration();
	assert.ok( Math.abs( burstFrame( D ) - ( P.frames - 1 ) ) < 1e-6 );
	assert.ok( burstFrame( D - 0.05 ) < P.frames - 1 );
	assert.equal( burstFrame( D + 3 ), P.frames - 1 );
	assert.ok( D > 1.5 && D < 2.0 );

} );

test( 'burstCurves：火团跟着烘焙云团走（位置取轨迹、大小按半径比并夹住）、降温红慢蓝快、熄灭阈值 0 → 1.5、乘色淡回 1；相邻帧没有突跳', () => {

	const track = manifest.textures.explosion.track, fireRadius = manifest.textures.fire_burst.rms_radius;
	const at = ( frame ) => burstCurves( frame / 63, { track, frame, fireRadius } );
	const c0 = at( 0 ), c20 = at( 20 ), c63 = at( 63 );
	assert.deepEqual( [ c0.cx, c0.cy ], [ track[ 0 ][ 0 ], track[ 0 ][ 1 ] ] );
	assert.ok( c0.scale >= 0.12 && c0.scale < c20.scale && c20.scale <= 1 );
	assert.equal( c0.threshold, 0 );
	assert.ok( Math.abs( c63.threshold - 1.5 ) < 1e-9 );
	assert.ok( c0.hot > 1.5 && c63.hot < 1.001 );
	assert.ok( c20.cool[ 0 ] > c20.cool[ 1 ] && c20.cool[ 1 ] > c20.cool[ 2 ] );
	assert.deepEqual( c63.baseTint, [ 1, 1, 1 ] );
	assert.ok( c0.baseTint[ 0 ] > 1 && c0.baseTint[ 2 ] < 1 );
	let prev = at( 0 );
	for ( let f = 0.25; f <= 63; f += 0.25 ) {

		const c = at( f );
		assert.ok( Math.abs( c.scale - prev.scale ) < 0.04, `帧 ${ f } 火团大小跳了 ${ ( c.scale - prev.scale ).toFixed( 3 ) }` );
		assert.ok( Math.hypot( c.cx - prev.cx, c.cy - prev.cy ) < 0.01, `帧 ${ f } 火团位置跳了` );
		assert.ok( Math.abs( c.threshold - prev.threshold ) < 0.02 );
		prev = c;

	}

} );

test( 'spriteBurstCurves / dustCurves / dissolveParams：膨胀单调、溶解从 0 到 1、烟比火晚出现，结果只取决于时间', () => {

	let ps = 0, pf = 0, pd = 0;
	for ( let u = 0; u <= 1.0001; u += 0.05 ) {

		const c = spriteBurstCurves( u ), d = dustCurves( u );
		assert.ok( c.fire.scale >= pf && c.smoke.scale >= ps && d.sx >= pd );
		pf = c.fire.scale; ps = c.smoke.scale; pd = d.sx;
		assert.ok( c.smoke.dissolve >= 0 && c.smoke.dissolve <= 1 && d.dissolve >= 0 && d.dissolve <= 1 );
		assert.ok( c.smoke.lift >= 0.55 && c.smoke.lift <= 1 && c.smoke.glow >= 0 );

	}

	assert.equal( spriteBurstCurves( 0 ).smoke.appear, 0 );
	assert.equal( spriteBurstCurves( 1 ).smoke.dissolve, 1 );
	assert.ok( spriteBurstCurves( 1 ).smoke.glow < 1e-6 );
	assert.deepEqual( spriteBurstCurves( 0.37 ), spriteBurstCurves( 0.37 ) );
	assert.ok( SPRITE_BURST.duration > 1 );
	assert.deepEqual( dissolveParams( 0 ), { threshold: 0, fade: 1 } );
	assert.deepEqual( dissolveParams( 2 ), { threshold: 1.2, fade: 0 } );
	assert.equal( sstep( 0, 1, 0.5 ), 0.5 );
	assert.equal( sstep( 2, 4, 9 ), 1 );

} );
