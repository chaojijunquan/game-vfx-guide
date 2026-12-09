// textures.js —— 程序生成的粒子贴图（不用任何外部图片素材）
//
// 全部是 DataTexture、线性数据（NoColorSpace），由 rng_vfx 的 mulberry32 生成噪声，同一参数每次结果相同。
// 预乘版本（premultiplied）：rgb = alpha = 衰减，配合 One / OneMinusSrcAlpha 混合，一套材质同时能做加法发光
// （alpha≈0、rgb>0）和吸收遮挡（rgb≈0、alpha>0），火转烟（C12）就靠它在一个系统里完成。
import { DataTexture, RGBAFormat, LinearFilter, LinearMipmapLinearFilter, NoColorSpace, ClampToEdgeWrapping } from 'three/webgpu';
import { mulberry32 } from './rng.js';
import { crackPattern } from './crack-pattern.js';

const cache = new Map();

// key：缓存键，同时写进 texture.name —— Director.textures(id) 按它去重、预算 JSON 的贴图清单按它列名字
function finish( data, size, key ) {

	const tex = new DataTexture( data, size, size, RGBAFormat );
	tex.name = key;
	tex.magFilter = LinearFilter;
	tex.minFilter = LinearMipmapLinearFilter;
	tex.generateMipmaps = true;
	tex.wrapS = tex.wrapT = ClampToEdgeWrapping;
	tex.colorSpace = NoColorSpace;
	tex.needsUpdate = true;
	return tex;

}

/** 径向衰减：a = (1 - r)^power；premultiplied 时 rgb = a，否则 rgb = 255。 */
export function radialTexture( { size = 64, power = 2, premultiplied = false } = {} ) {

	const key = `radial:${size}:${power}:${premultiplied}`;
	if ( cache.has( key ) ) return cache.get( key );
	const data = new Uint8Array( size * size * 4 );
	for ( let y = 0; y < size; y ++ ) for ( let x = 0; x < size; x ++ ) {

		const dx = ( x + 0.5 ) / size * 2 - 1, dy = ( y + 0.5 ) / size * 2 - 1;
		const a = Math.pow( Math.max( 0, 1 - Math.sqrt( dx * dx + dy * dy ) ), power );
		const i = ( y * size + x ) * 4;
		const v = Math.round( a * 255 );
		data[ i ] = data[ i + 1 ] = data[ i + 2 ] = premultiplied ? v : 255;
		data[ i + 3 ] = v;

	}

	const tex = finish( data, size, key );
	cache.set( key, tex );
	return tex;

}

// 可平铺的值噪声（周期 = cells），双线性插值 + smoothstep
function valueNoise( rng, cells ) {

	const g = new Float32Array( cells * cells );
	for ( let i = 0; i < g.length; i ++ ) g[ i ] = rng();
	return ( u, v ) => {

		const x = u * cells, y = v * cells;
		const x0 = Math.floor( x ), y0 = Math.floor( y );
		const fx = x - x0, fy = y - y0;
		const sx = fx * fx * ( 3 - 2 * fx ), sy = fy * fy * ( 3 - 2 * fy );
		const at = ( i, j ) => g[ ( ( ( j % cells ) + cells ) % cells ) * cells + ( ( ( i % cells ) + cells ) % cells ) ];
		const a = at( x0, y0 ), b = at( x0 + 1, y0 ), c = at( x0, y0 + 1 ), d = at( x0 + 1, y0 + 1 );
		return a + ( b - a ) * sx + ( c - a ) * sy + ( a - b - c + d ) * sx * sy;

	};

}

/** 烟团 / 火团：径向衰减乘两层值噪声，边缘破碎；预乘。seed 不同得到不同形状。 */
export function puffTexture( { size = 64, seed = 1, power = 1.6, roughness = 0.55 } = {} ) {

	const key = `puff:${size}:${seed}:${power}:${roughness}`;
	if ( cache.has( key ) ) return cache.get( key );
	const rng = mulberry32( seed );
	const n1 = valueNoise( rng, 4 ), n2 = valueNoise( rng, 9 );
	const data = new Uint8Array( size * size * 4 );
	for ( let y = 0; y < size; y ++ ) for ( let x = 0; x < size; x ++ ) {

		const u = ( x + 0.5 ) / size, v = ( y + 0.5 ) / size;
		const dx = u * 2 - 1, dy = v * 2 - 1;
		const r = Math.sqrt( dx * dx + dy * dy );
		const n = n1( u, v ) * 0.65 + n2( u, v ) * 0.35;
		const edge = Math.max( 0, 1 - r * ( 1 + roughness * ( n - 0.35 ) ) );
		const a = Math.pow( edge, power ) * ( 0.75 + 0.25 * n );
		const i = ( y * size + x ) * 4;
		const val = Math.round( Math.min( 1, a ) * 255 );
		data[ i ] = data[ i + 1 ] = data[ i + 2 ] = val;
		data[ i + 3 ] = val;

	}

	const tex = finish( data, size, key );
	cache.set( key, tex );
	return tex;

}

/** 四芒星芒（命中核心的 star 层）：两条细长高斯十字 + 中心亮点；预乘。 */
export function starTexture( { size = 64, rays = 4, sharpness = 22 } = {} ) {

	const key = `star:${size}:${rays}:${sharpness}`;
	if ( cache.has( key ) ) return cache.get( key );
	const data = new Uint8Array( size * size * 4 );
	for ( let y = 0; y < size; y ++ ) for ( let x = 0; x < size; x ++ ) {

		const dx = ( x + 0.5 ) / size * 2 - 1, dy = ( y + 0.5 ) / size * 2 - 1;
		const r = Math.sqrt( dx * dx + dy * dy );
		const ang = Math.atan2( dy, dx );
		const ray = Math.pow( Math.abs( Math.cos( ang * rays / 2 ) ), sharpness ) * Math.max( 0, 1 - r );
		const core = Math.pow( Math.max( 0, 1 - r * 2.2 ), 2 );
		const a = Math.min( 1, ray * 0.9 + core );
		const i = ( y * size + x ) * 4;
		const val = Math.round( a * 255 );
		data[ i ] = data[ i + 1 ] = data[ i + 2 ] = val;
		data[ i + 3 ] = val;

	}

	const tex = finish( data, size, key );
	cache.set( key, tex );
	return tex;

}

/** 粗估显存（KB），供预算 JSON 的 texture_kb：RGBA8 加 mipmap 约 × 4/3。 */
/**
 * 地面裂纹图案（E7 三层贴花共用）：R 宽裂纹 · G 窄裂纹芯 · B 碎屑。参数见 crack-pattern.js CRACK_DEFAULTS。
 * 线性数据（NoColorSpace），同参数共用一张。
 */
export function crackTexture( { size = 256, ...opts } = {} ) {

	const key = 'crack:' + size + ':' + JSON.stringify( opts );
	let tex = cache.get( key );
	if ( ! tex ) {

		tex = finish( crackPattern( size, opts ), size, key );
		cache.set( key, tex );

	}

	return tex;

}

export function textureKB( tex ) {

	const img = tex.image;
	return Math.ceil( img.width * img.height * 4 * ( tex.generateMipmaps ? 4 / 3 : 1 ) / 1024 );

}
