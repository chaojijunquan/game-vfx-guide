// 冒烟页公用模块：建渲染器、固定种子、读回像素、统计、上报。只依赖 importmap 里的 'three/webgpu'。
import { WebGPURenderer, RenderTarget, UnsignedByteType, DataTexture, RGBAFormat, LinearFilter, SRGBColorSpace,
	Scene, Color, OrthographicCamera, Mesh, PlaneGeometry, MeshBasicNodeMaterial } from 'three/webgpu';

export const params = new URLSearchParams( location.search );

// `?forceWebGL=1` 是主开关；`?backend=webgl` 是 ADR §5 写的别名。
export const forceWebGL = params.get( 'forceWebGL' ) === '1' || params.get( 'backend' ) === 'webgl';

export function backendName( renderer ) {

	if ( ! renderer || ! renderer.backend ) return 'unknown';
	if ( renderer.backend.isWebGPUBackend ) return 'WebGPU';
	if ( renderer.backend.isWebGLBackend ) return 'WebGL2';
	return 'unknown';

}

export async function envInfo() {

	const env = { userAgent: navigator.userAgent, hasNavigatorGpu: !! navigator.gpu, adapter: null, adapterError: null, forceWebGL };
	if ( navigator.gpu ) {

		try {

			const adapter = await navigator.gpu.requestAdapter();
			if ( adapter ) {

				const info = adapter.info || {};
				env.adapter = { vendor: info.vendor, architecture: info.architecture, device: info.device, description: info.description,
					hasTimestampQuery: adapter.features.has( 'timestamp-query' ) };

			} else {

				env.adapterError = 'requestAdapter() returned null';

			}

		} catch ( e ) {

			env.adapterError = String( e && e.message || e );

		}

	}

	return env;

}

export async function createRenderer( { width = 512, height = 288, options = {}, container = 'view' } = {} ) {

	const renderer = new WebGPURenderer( Object.assign( { antialias: false, forceWebGL }, options ) );
	renderer.setPixelRatio( 1 );
	renderer.setSize( width, height );
	const host = typeof container === 'string' ? document.getElementById( container ) : container;
	if ( host ) host.appendChild( renderer.domElement );
	await renderer.init();
	return renderer;

}

// 读回用的离屏目标：RGBA8，带深度。宽度取 64 的倍数，避免 WebGPU 每行 256 字节对齐带来的行填充。
export function makeTarget( width = 256, height = 144, options = {} ) {

	return new RenderTarget( width, height, Object.assign( { type: UnsignedByteType, depthBuffer: true }, options ) );

}

export async function readTarget( renderer, target, x = 0, y = 0, w = target.width, h = target.height, textureIndex = 0 ) {

	const t0 = performance.now();
	const px = await renderer.readRenderTargetPixelsAsync( target, x, y, w, h, textureIndex );
	return { px, ms: +( performance.now() - t0 ).toFixed( 2 ), type: px && px.constructor && px.constructor.name, length: px ? px.length : 0, expectedLength: w * h * 4 };

}

// 读回的行序在两种后端上不同（见 S7）：先用一张「上半屏红」的小图测出来，再统一翻成「第 0 行 = 画面顶部」。
const rowOrderCache = new WeakMap();
export async function rowOrder( renderer ) {

	if ( rowOrderCache.has( renderer ) ) return rowOrderCache.get( renderer );
	const scene = new Scene();
	scene.background = new Color( 0x000000 );
	const cam = new OrthographicCamera( - 1, 1, 1, - 1, 0.1, 10 );
	cam.position.z = 5;
	const top = new Mesh( new PlaneGeometry( 2, 1 ), new MeshBasicNodeMaterial( { color: 0xff0000 } ) );
	top.position.y = 0.5;
	scene.add( top );
	const rt = makeTarget( 64, 64 );
	const prev = renderer.getRenderTarget();
	renderer.setRenderTarget( rt );
	renderer.render( scene, cam );
	const px = await renderer.readRenderTargetPixelsAsync( rt, 0, 0, 64, 64 );
	renderer.setRenderTarget( prev );
	rt.dispose();
	const firstRowRed = px[ 32 * 4 ] > 200;
	const lastRowRed = px[ ( 63 * 64 + 32 ) * 4 ] > 200;
	const order = firstRowRed && ! lastRowRed ? 'top-first' : lastRowRed && ! firstRowRed ? 'bottom-first' : 'unknown';
	rowOrderCache.set( renderer, order );
	return order;

}

export function flipRows( px, w, h ) {

	const out = new px.constructor( w * h * 4 );
	for ( let y = 0; y < h; y ++ ) out.set( px.subarray( ( h - 1 - y ) * w * 4, ( h - y ) * w * 4 ), y * w * 4 );
	return out;

}

export async function readTopDown( renderer, target, x = 0, y = 0, w = target.width, h = target.height ) {

	const order = await rowOrder( renderer );
	const r = await readTarget( renderer, target, x, y, w, h );
	if ( order === 'bottom-first' ) r.px = flipRows( r.px, w, h );
	r.rowOrder = order;
	return r;

}

// 判据与 skills/game-vfx-eval/scripts/vfx_probe.py PROBE_DEFAULTS 一致：Rec.601 >= 200，或 max >= 240，或 max >= 200 且饱和度 > 0.65。
export function pixelStats( px, w, h, emptyThreshold = 8 ) {

	const n = w * h;
	let nonEmpty = 0, lumaSum = 0, bright = 0;
	for ( let i = 0; i < n; i ++ ) {

		const r = px[ i * 4 ], g = px[ i * 4 + 1 ], b = px[ i * 4 + 2 ];
		const y = 0.299 * r + 0.587 * g + 0.114 * b;
		const mx = Math.max( r, g, b ), mn = Math.min( r, g, b );
		const sat = mx > 0 ? ( mx - mn ) / mx : 0;
		lumaSum += y;
		if ( mx > emptyThreshold ) nonEmpty ++;
		if ( y >= 200 || mx >= 240 || ( mx >= 200 && sat > 0.65 ) ) bright ++;

	}

	return { nonEmptyRatio: +( nonEmpty / n ).toFixed( 5 ), nonEmptyPixels: nonEmpty, meanLuma: +( lumaSum / n ).toFixed( 3 ), brightRatio: +( bright / n ).toFixed( 5 ) };

}

export function meanAbsDiff( a, b, w, h ) {

	let sum = 0, maxd = 0, changed = 0;
	for ( let i = 0; i < w * h; i ++ ) {

		let pixelChanged = false;
		for ( let c = 0; c < 3; c ++ ) {

			const d = Math.abs( a[ i * 4 + c ] - b[ i * 4 + c ] );
			sum += d;
			if ( d > maxd ) maxd = d;
			if ( d > 0 ) pixelChanged = true;

		}

		if ( pixelChanged ) changed ++;

	}

	return { meanAbsDiff: +( sum / ( w * h * 3 ) ).toFixed( 4 ), maxAbsDiff: maxd, changedPixels: changed };

}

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

// quarks 内部直接调用 Math.random()（G3 §0 第 3 条），只能在构造与 update 期间临时替换。
export function withRandom( rng, fn ) {

	const saved = Math.random;
	Math.random = rng;
	try { return fn(); } finally { Math.random = saved; }

}

// 64×64 径向渐变贴图（程序生成，不用 three.quarks 示例贴图）。
export function radialTexture( size = 64 ) {

	const data = new Uint8Array( size * size * 4 );
	for ( let y = 0; y < size; y ++ ) for ( let x = 0; x < size; x ++ ) {

		const dx = ( x + 0.5 ) / size * 2 - 1, dy = ( y + 0.5 ) / size * 2 - 1;
		const a = Math.max( 0, 1 - Math.sqrt( dx * dx + dy * dy ) );
		const i = ( y * size + x ) * 4;
		data[ i ] = data[ i + 1 ] = data[ i + 2 ] = 255;
		data[ i + 3 ] = Math.round( a * a * 255 );

	}

	const tex = new DataTexture( data, size, size, RGBAFormat );
	tex.magFilter = tex.minFilter = LinearFilter;
	tex.colorSpace = SRGBColorSpace;
	tex.needsUpdate = true;
	return tex;

}

export function setPhase( label ) {

	window.__smoke.phase = label;

}

export function capturedErrors( { excludePhases = [] } = {} ) {

	return window.__smoke.errors.filter( ( e ) => ! excludePhases.some( ( p ) => e.startsWith( '[' + p + ']' ) ) );

}

export function report( { backend, pass, details } ) {

	window.__smokeReport( { backend, pass, details } );

}

// 包一层：抛出的异常记进 errors，并按失败上报。
export async function run( fn ) {

	let backend = 'unknown';
	try {

		await fn( ( b ) => { backend = b; } );

	} catch ( e ) {

		window.__smoke.errors.push( 'uncaught in smoke body: ' + ( e && ( e.stack || e.message ) || String( e ) ) );
		report( { backend, pass: false, details: { reason: 'exception in smoke body' } } );

	}

}

export const nextFrame = () => new Promise( ( r ) => requestAnimationFrame( () => r() ) );
