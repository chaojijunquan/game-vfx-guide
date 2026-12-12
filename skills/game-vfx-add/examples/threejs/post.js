// post.js —— 开关式后处理工厂 buildPipeline（WebGPURenderer + TSL 的 RenderPipeline）
//
// 场景 pass 用 MRT 输出三路：
//   output   —— 正常颜色
//   emissive —— 只有特效材质写入（vfxMrtNode），选择性 bloom（P01S）的输入；阈值 >= 0.6（设计书 §1.2 第 3 步 ④）
//   vfxMask  —— 特效材质写 1、其余写 0，实验室读数用来只统计特效像素（冒烟 S12：按材质写 MRT 可行，quarks 批也接得上）
// 附件的混合：emissive 跟随材质混合（加法火焰累加、预乘烟会遮住背后的辉光）；vfxMask 一律加法（> 0 即特效像素）。
//
// 三种接法（p2-notes §6 有最小示例，tests/browser/engine_check.py 两种后端都验）：
//   a 游戏直接 renderer.render(scene, camera)，没有后处理 —— 特效材质不挂 MRT（Director 默认），完整可见，只是没有选择性 bloom
//   b 游戏自己的后处理链（不认识本引擎的 MRT）—— 同 a，特效材质不挂 MRT
//   c 用本文件的 buildPipeline —— 之后调 director.usePipeline(pipe)，Director 才给特效材质挂 vfxMrtNode
// 材质挂了 mrtNode 却画到没有 MRT 的目标（画布）上会出错：WebGPU 报 WGSL「struct OutputType has no members」，
// WebGL2 报 GL_INVALID_OPERATION（draw buffers 缺输出），特效整个不见。所以 MRT 只在接法 c 打开。
//
// 开关编号对应设计书 §3.1：bloom = P01S、shockwave = P04、ca = P02、pixel = P06、retro = P13、outline = P05、afterImage = P09。
// 已做实：bloom、vfxMask、distortion（= shockwave，P2C-ENG-1 E3：第四路 distortion 附件，扰动网格写采样偏移，合成时偏移采样并夹到
// 720p 30 px，见 distortion.js）、ca（P02 色差脉冲，ART-D2：场景色的 R / B 两路沿径向各偏移采样一次，不加全屏 pass；强度由 Director 持有
// —— director.requestChroma(强度, 秒)，管线渲染时读；不开 ca 时节点图与原来逐节点相同）。
// screenWave（P04 屏幕冲击波，ART-D5）：pmndrs ShockWaveEffect 的 UV 推开算法自写成 TSL，并进输出 shader（不加全屏 pass、不要 MRT 附件，
// 三档都能开）；最多 SCREEN_WAVE_SLOTS 道波，参数每次 render() 从绑定的读值函数取（recipes/P04-screen-wave.js 的 bindScreenWave）。
// 偏移总长夹到 SCREEN_WAVE_MAX（屏高单位）。不开时一个节点都不多建（D1–D4 的节点图与金标不变）。
// 其余开关接口已留好，打开会直接抛错并写明「P2c 实现」，不会静默忽略。
//
// 只用裸模块名 import（three/webgpu、three/tsl、three/addons/…），由 importmap 或打包器解析。
import { RenderPipeline, BlendMode, MaterialBlending, AdditiveBlending, Vector2, Vector3, Vector4 } from 'three/webgpu';
import { pass, mrt, output, float, vec2, vec3, vec4, max, min, select, luminance, step, smoothstep, screenUV, screenSize, uniform, cos, dot } from 'three/tsl';
import { bloom as bloomNodeFn } from 'three/addons/tsl/display/BloomNode.js';
import { distortionMrtOf, DISTORTION_MAX, distortionGain } from './distortion.js';
import { DIM_MAX, CHROMA_MAX, isDimReader, markCanvasRender } from './director-core.js';

export { markCanvasRender };

export const BLOOM_MIN_THRESHOLD = 0.6;
/** bloom 输入预夹上限（emissive 每通道先 min 到这个值再进 bloom）：HDR 40 的核心不会炸出比 HDR 9 大得多的辉光。出处 G6 §4.3。 */
export const BLOOM_PRECLAMP = 9;
/** 默认 bloom（G6 §4.3 起步值；P2C-ENG-1 E4 由 0.6 / 0.3 / 0.7 改来）。preClamp: Infinity = 不预夹。 */
export const BLOOM_DEFAULTS = Object.freeze( { strength: 0.35, radius: 0.25, threshold: 0.8, resolutionScale: 1, preClamp: BLOOM_PRECLAMP } );
// 辉光贡献超过这个亮度的像素也算特效像素（bloom 光晕在 vfxMask 之外，自定；与 meters.js LAB_CONSTANTS.bloom_mask_lum 一致）
export const BLOOM_MASK_LUM = 0.05;
/** 色差脉冲的偏移系数：偏移（uv）= 离屏幕中心的 uv 距离 × 强度 × CHROMA_UV。强度上限见 director-core.js CHROMA_MAX。自定。 */
export const CHROMA_UV = 0.06;
/**
 * 暗角（P12）：亮度 × (1 − 强度 × smoothstep(inner, outer, r))，r = 离屏幕中心的距离 × 2（边的中点 1、角 √2）。
 * 强度 0.4 时角上压到 0.6、边的中点约 0.78，中间 r < inner 的一圈不动。inner / outer 自定（three CRT.js vignette 的同类写法，改成两端可调）。
 */
export const VIGNETTE_INNER = 0.5;
export const VIGNETTE_OUTER = 1.45;
/** P04 屏幕冲击波（screenWave）同时在场的波数上限（每道一组 uniform；G4 R9b 建议 <= 4）。 */
export const SCREEN_WAVE_SLOTS = 2;
/** P04 偏移总长上限（屏高单位；设计书 §3.2 D5 行：扭曲幅度 <= 0.06）。 */
export const SCREEN_WAVE_MAX = 0.06;
/**
 * P04 防折叠系数（ART-D5-FIX）：每道波推开量 F 沿屏幕径向的斜率 |dF/dr| 与 F / r 都限在它以内。采样映射 s = p − F·r̂ 在极坐标下的雅可比是
 * (1 − dF/dr)(1 − F/r)，两项都 > 0 就不会前后颠倒（审查看到的左右对称花纹就是 dF/dr > 1）。两道波叠加也 < 0.9。自定。
 */
export const SCREEN_WAVE_FOLD = 0.45;

const TODO_P2C = {
	pixel: 'P06 像素化管线（D7）',
	retro: 'P13 retroPass（S9 对照，?retro=1）',
	outline: 'P05 后处理描边（D8）',
	afterImage: 'P09 残影'
};

/**
 * @param {import('three/webgpu').WebGPURenderer} renderer
 * @param {import('three/webgpu').Scene} scene
 * @param {import('three/webgpu').Camera} camera
 * @param {{ bloom?: false|{strength?:number,radius?:number,threshold?:number,resolutionScale?:number},
 *           vfxMask?: boolean, distortion?: boolean, shockwave?: boolean（= distortion）, ca?: boolean（P02 色差脉冲）,
 *           screenWave?: boolean（P04 屏幕冲击波，并进输出 shader）,
 *           vignette?: false|number（P12 常驻暗角强度 0..1，true = 0.4）, pixel?: boolean, retro?: boolean,
 *           outline?: boolean, afterImage?: boolean }} options
 * @returns {{ pipeline: RenderPipeline, scenePass: any, bloomNode: any, colorNode: any, maskNode: any,
 *             passCount: number, mrt: boolean, options: object, render: () => void, dispose: () => void }}
 */
export function buildPipeline( renderer, scene, camera, options = {} ) {

	const opts = Object.assign( { bloom: false, vfxMask: true, distortion: false, shockwave: false, ca: false, vignette: false, pixel: false, retro: false, outline: false, afterImage: false }, options );
	if ( ! opts.screenWave ) delete opts.screenWave; // 不开时 options 与原来逐项相同
	if ( opts.shockwave ) opts.distortion = true; // P04 屏幕冲击波 = 扰动通道（distortion.js）
	for ( const key of Object.keys( TODO_P2C ) ) {

		if ( opts[ key ] ) throw new Error( `post.js: ${key}（${TODO_P2C[ key ]}）还没实现，P2c 实现` );

	}

	if ( opts.pixel && opts.retro ) throw new Error( 'post.js: pixel 与 retro 互斥' );

	const bloomOpts = opts.bloom ? Object.assign( {}, BLOOM_DEFAULTS, opts.bloom === true ? {} : opts.bloom ) : null;
	if ( bloomOpts && ! ( bloomOpts.threshold >= BLOOM_MIN_THRESHOLD ) ) {

		throw new RangeError( `post.js: 选择性 bloom 阈值必须 >= ${BLOOM_MIN_THRESHOLD}（收到 ${bloomOpts.threshold}），低阈值等于全屏 bloom（反例 P01）` );

	}

	const scenePass = pass( scene, camera );
	let passCount = 0;
	const outputs = { output };
	if ( bloomOpts ) outputs.emissive = vec4( 0, 0, 0, 1 );
	if ( opts.vfxMask ) outputs.vfxMask = float( 0 );
	if ( opts.distortion ) outputs.distortion = vec4( 0, 0, 0, 0 );
	if ( Object.keys( outputs ).length > 1 ) {

		const sceneMrt = mrt( outputs );
		if ( bloomOpts ) sceneMrt.setBlendMode( 'emissive', new BlendMode( MaterialBlending ) ).setClearColor( 'emissive', 0x000000, 1 );
		if ( opts.vfxMask ) sceneMrt.setBlendMode( 'vfxMask', new BlendMode( AdditiveBlending ) ).setClearColor( 'vfxMask', 0x000000, 0 );
		if ( opts.distortion ) sceneMrt.setBlendMode( 'distortion', new BlendMode( AdditiveBlending ) ).setClearColor( 'distortion', 0x000000, 0 );
		scenePass.setMRT( sceneMrt );

	}

	let color = scenePass.getTextureNode( 'output' );
	let sceneUV = screenUV; // 场景色的采样坐标（开了扰动时是偏移过的）
	if ( opts.distortion ) {

		// 扰动：按 distortion 附件偏移采样（屏高单位，x 向右、y 向上），长度夹到 DISTORTION_MAX × distortionGain（720p 30 px；
		// 减动 × 0.35、low 档 0）。上限也乘倍率：只乘在偏移上时，大振幅或几块叠加仍会顶到满上限（返修 2）
		const d = scenePass.getTextureNode( 'distortion' ).xy;
		const lim = float( DISTORTION_MAX ).mul( distortionGain );
		const off = d.mul( min( float( 1 ), lim.div( max( d.length(), 1e-6 ) ) ) );
		sceneUV = screenUV.add( vec2( off.x.mul( screenSize.y.div( screenSize.x ) ), off.y.negate() ) );
		color = color.sample( sceneUV );
		passCount += 1;

	}

	// P04 屏幕冲击波（screenWave，ART-D5）：移植 pmndrs ShockWaveEffect（shock-wave.frag，Zlib）的思路 —— 波带 [radius, radius + waveSize] 里
	// 按 (1 − cos θ) / 2 把采样点往波心拉（画面往外推），再乘 decay = max(extent − d², 0) / extent。和 pmndrs 不同的是距离 d 不用屏幕距离：
	// 每道波带一个 3 × 3 单应矩阵 h（三行 h0 / h1 / h2：把相对波心的屏幕偏移 q，屏高单位、x 已乘纵横比，精确反投到地面，得到地面坐标 ÷ 归一化半径，
	// ART-D5-FIX 由原来的 2 × 2 线性近似改来：近景透视强时线性近似的波带离环前沿差到 0.5 m），所以波贴着地面、和地面环同心同半径，
	// 只落在地面环附近，不会一路扩到整屏。推开方向沿屏幕上的径向。几道波的偏移相加后总长夹到 SCREEN_WAVE_MAX。地平线以上（单应分母变号）不推。
	// 防折叠（ART-D5-FIX）：地面上 0.5 m 宽的波带投到屏幕上只有十几个像素（斜视时纵向更窄），名义幅度 0.05 屏高推过去，斜率远大于 1，
	// 采样点前后颠倒、画面折出左右对称的花纹。所以逐像素按「这条径向上波带在屏幕上有多宽」限幅：sq = 沿屏幕径向走 1 个屏高单位、地面距离 d 变多少
	// （单应的方向导数，解析求），F 的径向斜率 <= amp · sq · (π / waveSize + 2 / √extent)，把它压到 SCREEN_WAVE_FOLD 以内；
	// 另把 F 夹到 SCREEN_WAVE_FOLD · |q|（波心附近不越过波心）。环的左右两侧波带在屏幕上宽、推得多，透视压扁的前后两侧推得少。
	// 并进输出 shader：只是改场景色的采样坐标（多一次采样），不加全屏 pass、不要 MRT 附件，low 档也能开。
	let waveSlots = null, waveRead = null;
	if ( opts.screenWave ) {

		waveSlots = [];
		const aspect = screenSize.x.div( screenSize.y );
		let woff = vec2( 0, 0 );
		for ( let i = 0; i < SCREEN_WAVE_SLOTS; i ++ ) {

			// c：波心（screenUV，y 向下）；h0 / h1 / h2：单应矩阵三行，(h0 · q̃, h1 · q̃) / (h2 · q̃) = 地面坐标（q̃ = (q, 1)）；
			// p：(radius, waveSize, amp, extent)，amp = 0 时这一槽不起作用
			const c = uniform( new Vector2( 0.5, 0.5 ) ), p = uniform( new Vector4( - 1, 0.2, 0, 1.2 ) );
			const h0 = uniform( new Vector3( 1, 0, 0 ) ), h1 = uniform( new Vector3( 0, 1, 0 ) ), h2 = uniform( new Vector3( 0, 0, 1 ) );
			const q = screenUV.sub( c ).mul( vec2( aspect, 1 ) );
			const ql = max( q.length(), 1e-5 );
			const qn = q.div( ql );
			const qh = vec3( q, 1 );
			const vw = dot( h2, qh );
			const front = step( 1e-6, vw.mul( h2.z ) ); // 和波心在地平线同一侧
			const vz = select( vw.abs().lessThan( 1e-6 ), float( 1e-6 ), vw );
			const g = vec2( dot( h0, qh ), dot( h1, qh ) ).div( vz );
			const dist = g.length();
			// 沿屏幕径向 qn 的方向导数：∂g/∂r = (dv.xy − g · dv.z) / vw，dv = (h0.xy · qn, h1.xy · qn, h2.xy · qn)
			const dv = vec3( dot( h0.xy, qn ), dot( h1.xy, qn ), dot( h2.xy, qn ) );
			const dg = dv.xy.sub( g.mul( dv.z ) ).div( vz );
			const sq = dot( g, dg ).div( max( dist, 1e-5 ) ).abs();
			const x = dist.sub( p.x );
			const band = step( 0, x ).mul( step( x, p.y ) ).mul( front );
			const cs = float( 1 ).sub( cos( x.mul( Math.PI * 2 ).div( max( p.y, 1e-4 ) ) ) ).mul( 0.5 );
			const decay = max( p.w.sub( dist.mul( dist ) ), 0 ).div( max( p.w, 1e-4 ) );
			const slope = sq.mul( float( Math.PI ).div( max( p.y, 1e-4 ) ).add( float( 2 ).div( max( p.w, 1e-4 ).sqrt() ) ) );
			const amp = min( p.z, float( SCREEN_WAVE_FOLD ).div( max( slope, 1e-4 ) ) );
			const push = min( band.mul( cs ).mul( decay ).mul( amp ), ql.mul( SCREEN_WAVE_FOLD ) );
			woff = woff.add( qn.mul( push ) );
			waveSlots.push( { c, h0, h1, h2, p } );

		}

		woff = woff.mul( min( float( 1 ), float( SCREEN_WAVE_MAX ).div( max( woff.length(), 1e-6 ) ) ) );
		sceneUV = sceneUV.sub( vec2( woff.x.div( aspect ), woff.y ) ).clamp( 0, 1 );
		color = scenePass.getTextureNode( 'output' ).sample( sceneUV );

	}

	// 色差脉冲（P02）：R / B 两路沿「离屏幕中心的方向」各偏移采样一次（R 往外、B 往里），G 不动；偏移 = 离中心的 uv 距离 × 强度 × CHROMA_UV。
	// 强度 0.4 时屏幕角上约 1.2% 屏宽（720p 约 15 px），中心为 0。只动场景色这一路：辉光加在后面、不偏移；压暗照旧按中心像素的 vfxMask。
	// 强度为 0 时三路取同一点，画面与不开 ca 相同。不加全屏 pass（多两次贴图采样），不计入 passCount。
	let chromaU = null, chromaRead = null; // 不开 ca 时一个节点都不多建
	if ( opts.ca ) {

		chromaU = uniform( 0 );
		const base = color; // 场景色（开了扰动时已经是偏移过的采样）
		const off = screenUV.sub( 0.5 ).mul( chromaU.mul( CHROMA_UV ) );
		const src = scenePass.getTextureNode( 'output' );
		color = vec4( src.sample( sceneUV.add( off ) ).r, base.g, src.sample( sceneUV.sub( off ) ).b, base.a );

	}

	let bloomNode = null;
	let finalColor = color;
	if ( bloomOpts ) {

		const em = scenePass.getTextureNode( 'emissive' );
		const bloomIn = Number.isFinite( bloomOpts.preClamp ) ? vec4( em.rgb.min( bloomOpts.preClamp ), em.a ) : em;
		bloomNode = bloomNodeFn( bloomIn, bloomOpts.strength, bloomOpts.radius, bloomOpts.threshold );
		bloomNode.setResolutionScale( bloomOpts.resolutionScale );
		finalColor = vec4( color.rgb.add( bloomNode.rgb ), 1 );
		passCount += 1; // bloom 按 1 项计（内部多次全屏绘制不拆开算，设计书 §5.1）

	}

	let maskNode = opts.vfxMask ? scenePass.getTextureNode( 'vfxMask' ).r.min( 1 ) : float( 0 );
	// 场景压暗（E9）：管线自己不存暗度。「显示中的压暗值」全局一份，由 Director 持有并限速；Director.usePipeline 经 _bindDim 把读值函数交进来，
	// 每次 render() 读一次写进 uniform（夹到 0..DIM_MAX）。没绑 Director 的管线不压暗。切换、切回任何管线都显示同一个值。
	// 只作用在场景上：特效像素（vfxMask）保持原样，辉光加在压暗之后；没开 vfxMask 时整屏压暗
	const dimU = uniform( 0 );
	let dimRead = null;
	const keep = float( 1 ).sub( dimU.clamp( 0, DIM_MAX ).mul( float( 1 ).sub( maskNode ) ) );
	finalColor = bloomNode ? vec4( color.rgb.mul( keep ).add( bloomNode.rgb ), 1 ) : vec4( color.rgb.mul( keep ), color.a );
	if ( bloomNode ) maskNode = max( maskNode, step( BLOOM_MASK_LUM, luminance( bloomNode.rgb ) ) );
	// 暗角（P12，D3 的常驻暗角）：压在最后的颜色上（场景 + 辉光一起），不另开全屏 pass；读数的 vfxMask 不受影响。
	// 不开时一个节点都不多建（D1 / D2 的节点图与原来相同）
	let vignetteU = null;
	if ( opts.vignette ) {

		const amount = opts.vignette === true ? 0.4 : opts.vignette;
		if ( ! ( amount > 0 && amount <= 1 ) ) throw new RangeError( `post.js: vignette 强度要在 (0, 1]（收到 ${opts.vignette}）` );
		vignetteU = uniform( amount );
		const r = screenUV.sub( 0.5 ).length().mul( 2 );
		const k = float( 1 ).sub( vignetteU.mul( smoothstep( VIGNETTE_INNER, VIGNETTE_OUTER, r ) ) );
		finalColor = vec4( finalColor.rgb.mul( k ), finalColor.a );

	}

	const pipeline = new RenderPipeline( renderer );
	pipeline.outputNode = finalColor;
	const hasMrt = Object.keys( outputs ).length > 1;

	return {
		pipeline, scenePass, bloomNode, colorNode: finalColor, maskNode, passCount,
		mrt: hasMrt, // director.usePipeline(pipe) 据此决定特效材质要不要挂 MRT
		distortion: !! opts.distortion, // 有扰动通道时 Director 才画扰动网格
		vignette: vignetteU, // 暗角强度 uniform（没开时 null；游戏可以在运行中改 .value）
		screenWave: !! waveSlots, // 开了 P04 屏幕冲击波（输出 shader 里的 UV 推开）
		options: Object.freeze( { ...opts, bloom: bloomOpts } ),
		/** 上一次 render() 用的压暗量（只读；值来自绑定的 Director）。 */
		get sceneDim() {

			return dimU.value;

		},
		/** 内部：Director.usePipeline 专用，交进读压暗显示值的函数（管线没有写暗度的入口）。只认 DimRamp 发的读值函数，别的（含 null）抛错。 */
		_bindDim( fn ) {

			if ( ! isDimReader( fn ) ) throw new TypeError( '_bindDim 只接受 Director 的压暗读值函数（DimRamp.issueReader 发的）' );
			dimRead = fn;

		},
		/**
		 * P04：交进读冲击波参数的函数 fn(camera) → [{ cx, cy, h: [9 个数，单应矩阵按行], radius, waveSize, amp, extent }, …]（最多 SCREEN_WAVE_SLOTS 道，
		 * 每次 render() 读一次；recipes/P04-screen-wave.js 的 bindScreenWave 交的是它的读值函数）。没开 screenWave 的管线读了也不用。
		 */
		_bindScreenWave( fn ) {

			if ( typeof fn !== 'function' ) throw new TypeError( '_bindScreenWave 要一个返回冲击波参数列表的函数' );
			waveRead = fn;

		},
		/** 上一次 render() 写进去的各槽冲击波幅度（屏高单位；没开 screenWave 时空数组）。 */
		get screenWaveAmps() {

			return waveSlots ? waveSlots.map( ( s ) => s.p.value.z ) : [];

		},
		/** 上一次 render() 用的色差强度（只读；值来自绑定的 Director，没开 ca 时恒为 0）。 */
		get chroma() {

			return chromaU ? chromaU.value : 0;

		},
		/** 内部：Director.usePipeline 专用，交进读色差强度的函数。没开 ca 的管线没有这个入口的效果（读了也不用）。 */
		_bindChroma( fn ) {

			if ( typeof fn !== 'function' ) throw new TypeError( '_bindChroma 要一个返回当前色差强度的函数' );
			chromaRead = fn;

		},
		render: () => {

			dimU.value = dimRead ? Math.min( DIM_MAX, Math.max( 0, Number( dimRead() ) || 0 ) ) : 0;
			if ( chromaU ) chromaU.value = chromaRead ? Math.min( CHROMA_MAX, Math.max( 0, Number( chromaRead() ) || 0 ) ) : 0;
			if ( waveSlots ) {

				const list = waveRead ? waveRead( camera ) : null;
				for ( let i = 0; i < waveSlots.length; i ++ ) {

					const w = list && list[ i ], s = waveSlots[ i ];
					if ( w && w.amp > 0 ) {

						s.c.value.set( w.cx, w.cy );
						s.h0.value.set( w.h[ 0 ], w.h[ 1 ], w.h[ 2 ] );
						s.h1.value.set( w.h[ 3 ], w.h[ 4 ], w.h[ 5 ] );
						s.h2.value.set( w.h[ 6 ], w.h[ 7 ], w.h[ 8 ] );
						s.p.value.set( w.radius, w.waveSize, Math.min( SCREEN_WAVE_MAX, w.amp ), w.extent );

					} else s.p.value.z = 0;

				}

			}

			return pipeline.render();

		},
		dispose: () => {

			pipeline.dispose();
			if ( bloomNode && bloomNode.dispose ) bloomNode.dispose();
			if ( scenePass.dispose ) scenePass.dispose();

		}
	};

}

/**
 * 接法 a 的直绘画布场景 pass：渲染入口用宿主钩子 markCanvasRender 标明「这次画到画布」，Director 的 setMainTarget( MAIN_CANVAS )
 * 先认这个标记（不靠 three 内部字段）。游戏自己的渲染循环也可以直接用 markCanvasRender( renderer, () => renderer.render( scene, camera ) )。
 */
export function canvasScenePass( renderer, scene, camera ) {

	return { render: () => markCanvasRender( renderer, () => renderer.render( scene, camera ) ), dispose() {} };

}

const mrtCache = new Map();

/**
 * 特效材质的 MRT：emissive = 输出颜色 × weight（进选择性 bloom），vfxMask = 1（输出有可见贡献的片元）。
 * 同一个 weight 共用一个节点。pass 带 MRT 时，pass 里没有的附件会被忽略（例如 low 档没有 emissive）。
 * 只能用在带 MRT 的 pass 里：画到画布（直接 renderer.render）时会出错，见文件头「三种接法」。挂不挂由 applyVfxMrt 决定。
 */
export function vfxMrtNode( weight = 1 ) {

	const key = Math.round( weight * 1000 );
	let node = mrtCache.get( key );
	if ( ! node ) {

		const visible = max( output.a, max( output.r, max( output.g, output.b ) ) ).greaterThan( 0.02 );
		node = mrt( {
			output,
			emissive: vec4( output.rgb.mul( weight ), output.a ),
			vfxMask: select( visible, float( 1 ), float( 0 ) )
		} );
		mrtCache.set( key, node );

	}

	return node;

}

/** 记下特效材质进 bloom 的倍率（userData.vfxEmissive）；不挂 MRT，挂不挂由 applyVfxMrt 按接法决定。返回材质本身。 */
export function markVfxMaterial( material, weight = 1 ) {

	material.userData.vfxEmissive = weight;
	return material;

}

// 每个特效材质的 MRT 状态：{ on, renderer, own }。不放 userData（three 的 Material.copy / toJSON 会把 userData 序列化）。
const mrtState = new WeakMap();

/**
 * 把材质的 mrtNode 换成按渲染上下文取值的访问器（不可枚举，不进材质缓存键）：
 * 打开（接法 c）且「当前这次渲染带 MRT」时才返回 vfxMrtNode，画到不带 MRT 的目标（游戏同一帧多渲的小地图、反射）时返回 null。
 * three 按渲染上下文分别编译（上下文的 stateKey 含 MRT），所以同一个材质在 pass 里写 emissive / vfxMask、在别的视图里只写颜色，
 * 不会再报 WGSL「struct OutputType has no members」/ GL_INVALID_OPERATION（P2C-ENG-1 E0）。
 */
function mrtAccessor( material ) {

	let st = mrtState.get( material );
	if ( st ) return st;
	st = { on: false, renderer: null, own: material.mrtNode ?? null };
	mrtState.set( material, st );
	Object.defineProperty( material, 'mrtNode', {
		configurable: true,
		enumerable: false,
		get() {

			if ( ! st.on ) return st.own;
			if ( st.renderer && st.renderer.getMRT() === null ) return st.own;
			const dm = distortionMrtOf( this );
			if ( dm ) return dm; // 扰动材质只写 distortion（pass 没有这一路时被忽略）
			const w = this.userData.vfxEmissive !== undefined ? this.userData.vfxEmissive : 1;
			return vfxMrtNode( w );

		},
		set( v ) {

			st.own = v;

		}
	} );
	return st;

}

/**
 * on = true 挂 vfxMrtNode（接法 c），false 摘掉（接法 a / b）。有变化才标 needsUpdate（会重编译该材质）。
 * renderer 给了时，只在该渲染器当前这次渲染带 MRT 时才真的写 MRT（见 mrtAccessor）。
 */
export function applyVfxMrt( material, on, renderer = null ) {

	const st = mrtAccessor( material );
	if ( renderer ) st.renderer = renderer;
	if ( st.on !== !! on ) {

		st.on = !! on;
		material.needsUpdate = true;

	}

	return material;

}

/** 材质当前是否打开了特效 MRT（测试与读数用）。 */
export function vfxMrtOn( material ) {

	const st = mrtState.get( material );
	return !! ( st && st.on );

}
