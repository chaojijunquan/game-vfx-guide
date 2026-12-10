// atlas.js —— 运行时贴图加载：清单 → 取文件 → 自己解 PNG → DataTexture（带名字，预算按它去重、计显存）
//
// 用法：
//   await loadAtlasSet( '../demo/assets/vfx-tex/', { tier: 'high' } );   // 在 director.register / warmup 之前
//   const tex = atlasTexture( 'explosion' );                             // 配方里取；这一档没有时 hasAtlas 返回 false
// 贴图不随技能包分发（体积）：真源在本仓 demo/assets/vfx-tex/，来源登记见 source-notes/asset-sources.md；接到自己的游戏里时
// 把那个目录拷过去，把地址传给 loadAtlasSet。没加载就用到贴图的配方（C01b / C02b）会当场报错并写明怎么加载。
// 档位在加载时定：high / med 用大图，low 用小图且不加载烘焙爆炸（纯单帧）。运行中 director.setTier 不换贴图。
// 颜色贴图是 sRGB 编码的线性预乘色（SRGBColorSpace，采样得到线性预乘值）；数据贴图是线性数据（NoColorSpace）。
// 行序：PNG 第 0 行在上，解码时倒成自下而上，所以 v = 1 是图的上边（和精灵面片的 uv 一致）。
import {
	DataTexture, RGBAFormat, UnsignedByteType, LinearFilter, LinearMipmapLinearFilter, SRGBColorSpace, NoColorSpace,
	ClampToEdgeWrapping, RepeatWrapping
} from 'three/webgpu';
import { decodePng } from './png-data.js';
import { atlasFiles } from './atlas-core.js';

const sets = new Map(); // base|tier → Promise<set>
let current = null;

function makeTexture( img, file, info ) {

	const tex = new DataTexture( img.data, img.width, img.height, RGBAFormat, UnsignedByteType );
	tex.name = 'atlas:' + file; // Director.textures(id) 按名字去重，预算 JSON 的贴图清单按它列
	tex.magFilter = LinearFilter;
	tex.minFilter = LinearMipmapLinearFilter;
	tex.generateMipmaps = true;
	tex.wrapS = tex.wrapT = info.wrap === 'repeat' ? RepeatWrapping : ClampToEdgeWrapping;
	tex.colorSpace = info.color === 'srgb' ? SRGBColorSpace : NoColorSpace;
	tex.needsUpdate = true;
	return tex;

}

/**
 * 加载一档贴图并设为当前。base：贴图目录的地址（以 / 结尾，或给 URL 对象）；tier：'high' | 'med' | 'low'。
 * 同一地址同一档只加载一次（多个 Director、重复调用共用一套）。fetch 可换（测试 / Node）。
 * 返回 { base, tier, manifest, get(name), info(name), has(name), list() }。
 */
export function loadAtlasSet( base, { tier = 'high', fetch: fetchFn = globalThis.fetch.bind( globalThis ) } = {} ) {

	const root = String( base ).replace( /\/?$/, '/' ), key = root + '|' + tier;
	let p = sets.get( key );
	if ( ! p ) {

		p = ( async () => {

			const res = await fetchFn( root + 'manifest.json' );
			if ( ! res.ok ) throw new Error( `atlas：取不到 ${ root }manifest.json（${ res.status }）` );
			const manifest = await res.json();
			const textures = new Map();
			await Promise.all( atlasFiles( manifest, tier ).map( async ( { name, file, info } ) => {

				const r = await fetchFn( root + file );
				if ( ! r.ok ) throw new Error( `atlas：取不到 ${ root }${ file }（${ r.status }）` );
				const img = await decodePng( await r.arrayBuffer(), { flipY: true } );
				textures.set( name, { texture: makeTexture( img, file, info ), info, file, width: img.width, height: img.height } );

			} ) );
			const need = ( name ) => {

				const e = textures.get( name );
				if ( ! e ) throw new Error( `atlas：${ tier } 档没有贴图「${ name }」（清单里这一档没配，或名字写错）` );
				return e;

			};
			return {
				base: root, tier, manifest,
				get: ( name ) => need( name ).texture,
				info: ( name ) => need( name ).info,
				has: ( name ) => textures.has( name ),
				list: () => [ ...textures.entries() ].map( ( [ name, e ] ) => ( { name, file: e.file, width: e.width, height: e.height } ) )
			};

		} )();
		sets.set( key, p );
		p.catch( () => sets.delete( key ) );

	}

	return p.then( ( set ) => {

		current = set;
		return set;

	} );

}

function active() {

	if ( ! current ) throw new Error( 'atlas：贴图还没加载。在注册预设之前先 await loadAtlasSet( 贴图目录地址, { tier } )（贴图在本仓 demo/assets/vfx-tex/）' );
	return current;

}

/** 当前这套里的贴图（DataTexture）。 */
export function atlasTexture( name ) {

	return active().get( name );

}

/** 清单里这张贴图的说明（grid / frames / fps / loop / track / base / rms_radius……）。 */
export function atlasInfo( name ) {

	return active().info( name );

}

/** 当前这套有没有这张（low 档没有烘焙爆炸图集）。 */
export function hasAtlas( name ) {

	return active().has( name );

}

/** 当前这套的档位与清单（读数、测试用）；没加载时 null。 */
export function atlasSet() {

	return current;

}
