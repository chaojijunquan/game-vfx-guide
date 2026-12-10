// overdraw.js —— overdraw 诊断模式（实验室 ?meter=overdraw）：GPU 数每个像素叠了几层特效片元
//
// 量法（设计书 source-notes/skill-content-plan.md §3.4「overdraw（诊断模式）」行，照 sparcoon）：
//   把特效材质的输出临时换成常量 1/255、混合换成 One + One（加法），只画特效（Director.renderUnits：这一帧真会画的网格与 quarks 批），
//   渲到 1/4 分辨率（宽高各 1/2）的 RGBA8 离屏目标，读回 R 通道 = 每像素层数，求 covered / (w·h)、fragments / covered、max，
//   以及预算口径的层数读数 layers = max(覆盖区逐像素 p95, 层数 >= 2 的像素的 p95)（§5.1，ENG-2b-FIX 修订：只取覆盖区 p95 会被一层大而薄的
//   面片稀释；层数 >= 2 的像素太少时只取前者），另报 hotPct（层数超过 3 / 4 / 5 层的像素占屏比，参考）。统计在 meters.js overdrawStats。
//   两种计数：
//     rasterized —— 光栅化出来的全部片元（填充成本），不管透明度；预算 JSON 的 overdraw_layers 用它
//     surviving  —— 走完材质原着色（含 discard / alphaTest）后输出看得见的片元：按材质原来的混合方式比（meters.js survivingRule，ENG-2b）：
//                  普通混合看 a、加法（SrcAlpha + One）看 max(rgb) × a、纯加法看 max(rgb)、预乘看 max(a, rgb)，> 0.02 算看得见
//                  （sparcoon 的 surviving 只扣 discard；本仓的特效材质都不 discard，只扣 discard 的话两种计数一样，所以加了可见判据。
//                  原来一律 max(a, rgb)：加法混合 alpha = 0 的片元对画面没有贡献，也被算进去）。一个单元的几种材质判据不同时按 max(a, rgb)
//   离屏目标没有深度缓冲：特效彼此之间、特效和场景之间都不做深度剔除（sparcoon 也是把特效单独渲到离屏目标）。
//
// 怎么换输出（不改材质的节点，不重编译正常画面的着色器）：
//   - 颜色输出：渲这几次时把 renderer.contextNode 换成带 getOutput 的 context（three r187 NodeMaterial.setup 在 fragmentNode 为空时
//     对最终输出调 builder.context.getOutput），渲完换回。渲染对象的缓存键含 contextNode 的 id，所以诊断用的着色器单独编译一份，
//     正常画面的那份不受影响。quarks 批也是 NodeMaterial，同一条路径就能换掉，不用覆写 createBatch（设计书写的是冒烟期的办法）。
//   - 混合状态：不是节点，只能临时改材质的 blending / blendSrc / blendDst / blendEquation（及 alpha 三项），在同一个同步段里改、渲、
//     改回（try / finally，中间没有 await），正常画面那一帧之前一定已经还原；离屏目标是另一个渲染上下文，渲染对象与管线缓存各是各的。
//   - 设了 fragmentNode 的材质不走 getOutput，换不了输出：不画，计入 unsupported；有 discard 的材质（maskNode / alphaTest / alphaTestNode）
//     计入 discard（rasterized 对它们只数没被丢掉的片元）。本仓的特效材质两类都没有。
// 读回行序（冒烟 S7：WebGPU 第 0 行在顶部、WebGL2 在底部）对统计没有影响；要出图时用 rowOrder 翻。读回是异步的，
// 结果按发起那一刻的模拟步号（step）与时刻记，不按读回到达的帧记。
// 初始化时自测：已知 2 / 1 / 40 层的几块方片（加两块 alpha = 0 的加法方片：SrcAlpha + One 看不见、One + One 看得见），两种计数都要数对，
// 否则 available = false（HUD 显示 N/A，不显示 0）。
import { RenderTarget, UnsignedByteType, CustomBlending, OneFactor, AddEquation, Vector2, Color, Mesh, PlaneGeometry, MeshBasicNodeMaterial, OrthographicCamera } from 'three/webgpu';
import * as THREE from 'three/webgpu';
import { context, vec4, max, select, float } from 'three/tsl';
import { OVERDRAW_CONSTANTS, overdrawStats, detectRowOrder, survivingRule, SURVIVING_RULES } from './meters.js';

export const OVERDRAW_MODES = Object.freeze( [ 'rasterized', 'surviving' ] );
const BLEND_KEYS = [ 'blending', 'blendSrc', 'blendDst', 'blendEquation', 'blendSrcAlpha', 'blendDstAlpha', 'blendEquationAlpha' ];
const ONE = 1 / 255;

function emptyPeaks() {

	const p = {};
	// saturated：峰值那一帧读数封顶（有像素 >= 255 层，8 位通道数不上去，p95 可能偏低）；saturatedSeen：采过的样本里出现过封顶
	// 峰值帧按 layers（预算口径的层数读数，meters.js overdrawStats）挑，layers 相同取单像素最大值更大的
	for ( const m of OVERDRAW_MODES ) p[ m ] = { layers: 0, p95: 0, max: 0, fragmentsPerCovered: 0, coveredPct: 0, step: null, t: null, saturated: false, saturatedSeen: false };
	p.samples = 0;
	return p;

}

/** 材质换不了输出（fragmentNode 接管了整个片元阶段）。 */
export function overdrawUnsupported( m ) {

	return !! ( m && m.fragmentNode );

}

/** 材质会 discard（rasterized 只数得到没被丢掉的片元）。 */
export function overdrawDiscards( m ) {

	return !! ( m && ( m.maskNode || m.alphaTestNode || m.alphaTest > 0 ) );

}

export class OverdrawMeter {

	/**
	 * @param {import('three/webgpu').WebGPURenderer} renderer
	 * @param {{ scale?: number }} opts scale：离屏目标边长 / 画布逻辑尺寸（缺省 0.5 = 像素数 1/4）
	 */
	constructor( renderer, { scale = OVERDRAW_CONSTANTS.scale } = {} ) {

		this.renderer = renderer;
		this.scale = scale;
		this.available = false;
		this.error = null;
		this.rowOrder = 'unknown';
		this.busy = false;
		this.targets = new Map();
		this.w = 0;
		this.h = 0;
		this.readings = null;
		this.selfTestResult = null;
		this._ctxBase = null;
		this._chain = Promise.resolve();
		this.resetPeaks();

	}

	resetPeaks() {

		this.peaks = emptyPeaks();

	}

	async init() {

		try {

			this.rowOrder = await detectRowOrder( this.renderer, THREE );
			const st = await this.selfTest();
			this.selfTestResult = st;
			this.available = st.ok;
			this.error = st.ok ? null : st.error;

		} catch ( e ) {

			this.available = false;
			this.error = String( e && e.message || e );

		}

		return this;

	}

	/** 两种计数各一个 context（随渲染器当前的 contextNode 重建：游戏自己换了 contextNode 时，它的流数据也带上）。 */
	_contexts() {

		const base = this.renderer.contextNode;
		if ( this._ctxBase === base && this._ctx ) return this._ctx;
		const flow = base && typeof base.getFlowContextData === 'function' ? base.getFlowContextData() : {};
		const lit = vec4( ONE, ONE, ONE, ONE );
		const vis = float( OVERDRAW_CONSTANTS.visible_min );
		const rgbMax = ( o ) => max( o.r, max( o.g, o.b ) );
		const amount = { alpha: ( o ) => o.a, rgbTimesAlpha: ( o ) => rgbMax( o ).mul( o.a ), rgb: rgbMax,
			premultiplied: ( o ) => max( o.a, rgbMax( o ) ), any: ( o ) => max( o.a, rgbMax( o ) ) };
		const surviving = {};
		for ( const rule of Object.keys( SURVIVING_RULES ) ) {

			surviving[ rule ] = context( Object.assign( {}, flow, { getOutput: ( out ) => select( amount[ rule ]( out ).greaterThan( vis ), lit, vec4( 0, 0, 0, 0 ) ) } ) );

		}

		this._ctx = { rasterized: context( Object.assign( {}, flow, { getOutput: () => lit } ) ), surviving };
		this._ctxBase = base;
		return this._ctx;

	}

	_size() {

		const v = this.renderer.getSize( new Vector2() );
		this.w = Math.max( 1, Math.round( v.x * this.scale ) );
		this.h = Math.max( 1, Math.round( v.y * this.scale ) );
		return this;

	}

	_target( key, w = this.w, h = this.h ) {

		let rt = this.targets.get( key );
		if ( ! rt ) {

			rt = new RenderTarget( w, h, { type: UnsignedByteType, depthBuffer: false } );
			rt.texture.name = 'VFX.overdraw.' + key;
			this.targets.set( key, rt );

		} else if ( rt.width !== w || rt.height !== h ) rt.setSize( w, h );

		return rt;

	}

	/**
	 * 同步段：改混合 → 各目标清零、逐个单元画进去 → 全部还原。jobs：[{ mode, rt, units }]。
	 * 单元各自作为根对象渲染（renderer.render(单元, camera)），不改场景结构、不改可见性。
	 */
	_drawPass( jobs, camera ) {

		const r = this.renderer;
		const ctx = this._contexts();
		const saved = {
			rt: r.getRenderTarget(), ctx: r.contextNode, mrt: r.getMRT(), autoClear: r.autoClear,
			clearColor: r.getClearColor( new Color() ), clearAlpha: r.getClearAlpha()
		};
		const mats = new Map();
		// surviving 的判据按单元原来的混合方式（改混合之前取）；几种材质判据不同按 'any'
		const rules = new Map();
		for ( const j of jobs ) if ( j.mode === 'surviving' ) for ( const u of j.units ) {

			if ( rules.has( u ) ) continue;
			const rs = new Set( u.materials.map( survivingRule ) );
			rules.set( u, rs.size === 1 ? [ ...rs ][ 0 ] : 'any' );

		}

		for ( const j of jobs ) for ( const u of j.units ) for ( const m of u.materials ) {

			if ( mats.has( m ) ) continue;
			mats.set( m, BLEND_KEYS.map( ( k ) => m[ k ] ) );
			m.blending = CustomBlending;
			m.blendSrc = m.blendSrcAlpha = OneFactor;
			m.blendDst = m.blendDstAlpha = OneFactor;
			m.blendEquation = m.blendEquationAlpha = AddEquation;

		}

		try {

			r.setMRT( null );
			r.autoClear = false;
			r.setClearColor( 0x000000, 0 );
			for ( const j of jobs ) {

				r.contextNode = ctx.rasterized;
				r.setRenderTarget( j.rt );
				r.clear( true, false, false );
				for ( const u of j.units ) {

					if ( j.mode === 'surviving' ) r.contextNode = ctx.surviving[ rules.get( u ) ];
					r.render( u.object, camera );

				}

			}

		} finally {

			for ( const [ m, vals ] of mats ) for ( let i = 0; i < BLEND_KEYS.length; i ++ ) m[ BLEND_KEYS[ i ] ] = vals[ i ];
			r.contextNode = saved.ctx;
			r.setRenderTarget( saved.rt );
			r.setMRT( saved.mrt );
			r.autoClear = saved.autoClear;
			r.setClearColor( saved.clearColor, saved.clearAlpha );

		}

	}

	async _read( rt ) {

		return this.renderer.readRenderTargetPixelsAsync( rt, 0, 0, rt.width, rt.height );

	}

	/** 用到离屏目标的操作排队一个一个做（实时采样还没读回时，手动调的 measure / breakdown 等它做完再量，不返回空）。 */
	_serial( fn ) {

		const run = async () => {

			this.busy = true;
			try {

				return await fn();

			} finally {

				this.busy = false;

			}

		};
		const p = this._chain.then( run, run );
		this._chain = p.catch( () => {} );
		return p;

	}

	/** 把单元按能不能换输出分开。 */
	static split( units ) {

		const ok = [], unsupported = [];
		let discard = 0;
		for ( const u of units ) {

			if ( u.materials.some( overdrawUnsupported ) ) unsupported.push( u.name );
			else {

				ok.push( u );
				if ( u.materials.some( overdrawDiscards ) ) discard ++;

			}

		}

		return { ok, unsupported, discard };

	}

	/** 预热：把诊断用的两种着色器先编译一遍（不读回）。 */
	prewarm( director, camera ) {

		if ( ! this.available ) return;
		this._size();
		const { ok } = OverdrawMeter.split( director.renderUnits( { idle: true } ) );
		this._drawPass( OVERDRAW_MODES.map( ( mode ) => ( { mode, rt: this._target( mode + ':*' ), units: ok } ) ), camera );

	}

	/**
	 * 量当前这一帧。groups：{ 组名: [预设 id…] }（给了就另按组各量一份；一个批里有几个组的系统时，这个批算进每个组，记进 sharedBatches）。
	 * 返回 { step, t, backend, tier, w, h, units, unsupported, discard, sharedBatches, total: { rasterized, surviving }, groups: { 组名: {…} } }；
	 * 不可用时返回 null。读回失败时 available 置 false（HUD 显示 N/A）。
	 */
	measure( { director, camera, groups = null } = {} ) {

		if ( ! this.available ) return Promise.resolve( null );
		return this._serial( () => this._measure( director, camera, groups ) );

	}

	async _measure( director, camera, groups ) {

		if ( ! this.available ) return null;
		this._size();
		const units = director.renderUnits();
		const { ok, unsupported, discard } = OverdrawMeter.split( units );
		const jobs = [];
		for ( const mode of OVERDRAW_MODES ) jobs.push( { mode, key: '*', rt: this._target( mode + ':*' ), units: ok } );
		const shared = new Set();
		if ( groups ) {

			for ( const [ name, ids ] of Object.entries( groups ) ) {

				const gu = ok.filter( ( u ) => u.defs.some( ( id ) => ids.includes( id ) ) );
				for ( const u of gu ) if ( u.kind === 'batch' && u.defs.some( ( id ) => ! ids.includes( id ) ) ) shared.add( u.name );
				for ( const mode of OVERDRAW_MODES ) jobs.push( { mode, key: name, rt: this._target( mode + ':' + name ), units: gu } );

			}

		}

		const info = { step: director.steps, t: +director.time.toFixed( 4 ), backend: director.backend, tier: director.tier, w: this.w, h: this.h,
			units: ok.length, unsupported, discard, sharedBatches: [ ...shared ] };
		this._drawPass( jobs, camera );
		let pxs;
		try {

			pxs = await Promise.all( jobs.map( ( j ) => this._read( j.rt ) ) );

		} catch ( e ) {

			this.available = false;
			this.error = '读回失败：' + String( e && e.message || e );
			return null;

		}

		const out = Object.assign( info, { total: {}, groups: groups ? {} : null } );
		jobs.forEach( ( j, i ) => {

			const st = overdrawStats( pxs[ i ], this.w, this.h, { stride: 4 } );
			if ( j.key === '*' ) out.total[ j.mode ] = st;
			else ( out.groups[ j.key ] || ( out.groups[ j.key ] = {} ) )[ j.mode ] = st;

		} );
		this._notePeaks( out );
		this.readings = out;
		return out;

	}

	_notePeaks( out ) {

		const pk = this.peaks;
		pk.samples ++;
		for ( const mode of OVERDRAW_MODES ) {

			const s = out.total[ mode ], p = pk[ mode ];
			if ( s.layers > p.layers || ( s.layers === p.layers && s.max > p.max ) ) Object.assign( p, { layers: s.layers, p95: s.p95, max: s.max, fragmentsPerCovered: s.fragmentsPerCovered, coveredPct: s.coveredPct, step: out.step, t: out.t, saturated: !! s.saturated } );
			if ( s.saturated ) p.saturatedSeen = true;

		}

	}

	/**
	 * 逐单元拆开量当前这一帧（rasterized）：每个网格 / 批单独画一张层数图。离屏目标没有深度缓冲、混合是加法，
	 * 所以各单元的层数图逐像素相加正好等于整组一起画的结果（sumCheck 核对这一点）。
	 * 每组返回 { layers, p95, p95Multi, max, sumCheck: { maxAbsDiff }, units: [{ name, kind, fragments, coveredPct, max, hotMean, layersWithout, p95Without }] }，
	 * hotMean = 这个单元在本组「层数 >= layers」的热点像素上平均贡献几层；layersWithout / p95Without = 去掉它之后本组的层数读数 / 覆盖区 p95。
	 * 按 hotMean 从大到小排。
	 */
	breakdown( { director, camera, groups } ) {

		if ( ! this.available ) return Promise.resolve( null );
		return this._serial( () => this._breakdown( director, camera, groups ) );

	}

	async _breakdown( director, camera, groups ) {

		this._size();
		const n = this.w * this.h;
		const { ok, unsupported } = OverdrawMeter.split( director.renderUnits() );
		const maps = [];
		const rt = this._target( 'unit' );
		for ( const u of ok ) {

			this._drawPass( [ { mode: 'rasterized', rt, units: [ u ] } ], camera );
			const px = await this._read( rt );
			const m = new Uint8Array( n );
			for ( let i = 0, j = 0; i < n; i ++, j += 4 ) m[ i ] = px[ j ];
			maps.push( m );

		}

		const out = { step: director.steps, t: +director.time.toFixed( 4 ), backend: director.backend, tier: director.tier, w: this.w, h: this.h, unsupported, groups: {} };
		for ( const [ name, ids ] of Object.entries( groups ) ) {

			const idx = ok.map( ( u, i ) => ( u.defs.some( ( id ) => ids.includes( id ) ) ? i : - 1 ) ).filter( ( i ) => i >= 0 );
			const sum = new Uint8Array( n );
			for ( const i of idx ) {

				const m = maps[ i ];
				for ( let p = 0; p < n; p ++ ) sum[ p ] = Math.min( 255, sum[ p ] + m[ p ] );

			}

			// 整组一起画一次，和逐单元相加对照
			const grt = this._target( 'unitsum' );
			this._drawPass( [ { mode: 'rasterized', rt: grt, units: idx.map( ( i ) => ok[ i ] ) } ], camera );
			const gpx = await this._read( grt );
			let maxAbsDiff = 0;
			for ( let p = 0, j = 0; p < n; p ++, j += 4 ) maxAbsDiff = Math.max( maxAbsDiff, Math.abs( gpx[ j ] - sum[ p ] ) );
			const st = overdrawStats( sum, this.w, this.h );
			const hot = [];
			if ( st.layers > 0 ) for ( let p = 0; p < n; p ++ ) if ( sum[ p ] >= st.layers ) hot.push( p );
			const without = new Uint8Array( n );
			const rows = idx.map( ( i ) => {

				const m = maps[ i ];
				let hs = 0;
				for ( const p of hot ) hs += m[ p ];
				for ( let p = 0; p < n; p ++ ) without[ p ] = sum[ p ] - Math.min( sum[ p ], m[ p ] );
				const own = overdrawStats( m, this.w, this.h ), rest = overdrawStats( without, this.w, this.h );
				return {
					name: ok[ i ].name, kind: ok[ i ].kind, fragments: own.fragments, coveredPct: +own.coveredPct.toFixed( 3 ), max: own.max,
					hotMean: hot.length ? +( hs / hot.length ).toFixed( 3 ) : 0, layersWithout: rest.layers, p95Without: rest.p95
				};

			} ).sort( ( a, b ) => b.hotMean - a.hotMean || b.fragments - a.fragments );
			out.groups[ name ] = { layers: st.layers, p95: st.p95, p95Multi: st.p95Multi, max: st.max, fragmentsPerCovered: +st.fragmentsPerCovered.toFixed( 3 ), coveredPct: +st.coveredPct.toFixed( 3 ),
				hotPixels: hot.length, sumCheck: { maxAbsDiff }, units: rows };

		}

		return out;

	}

	/**
	 * 自测：64×32 目标、正交相机，左半屏一块不透明方片 A、左四分之一叠一块全透明（rgba 0）方片 B、右上四分之一叠 40 块方片，
	 * 右下四分之一叠两块白色、alpha = 0 的加法方片：D 是 AdditiveBlending（SrcAlpha + One，对画面没有贡献）、E 是 One + One（照样加 rgb）。
	 * rasterized 应是 左 1/4 = 2 层、次 1/4 = 1 层、右上 1/4 = 40 层、右下 1/4 = 2 层；surviving 里 B、D 看不见：左半 = 1 层、右上 = 40 层、右下 = 1 层。
	 */
	async selfTest() {

		const W = 64, H = 32;
		const cam = new OrthographicCamera( - 1, 1, 1, - 1, 0.1, 10 );
		cam.position.z = 5;
		cam.updateMatrixWorld( true );
		const geoA = new PlaneGeometry( 1, 2 ), geoB = new PlaneGeometry( 0.5, 2 ), geoC = new PlaneGeometry( 1, 1 );
		const matA = new MeshBasicNodeMaterial( { color: 0xffffff, transparent: true, depthWrite: false } );
		const matB = new MeshBasicNodeMaterial( { color: 0x000000, transparent: true, opacity: 0, depthWrite: false } );
		const matC = new MeshBasicNodeMaterial( { color: 0xff8800, transparent: true, depthWrite: false } );
		const matD = new MeshBasicNodeMaterial( { color: 0xffffff, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending } );
		const matE = new MeshBasicNodeMaterial( { color: 0xffffff, transparent: true, opacity: 0, depthWrite: false, blending: CustomBlending,
			blendSrc: OneFactor, blendDst: OneFactor, blendEquation: AddEquation } );
		const a = new Mesh( geoA, matA );
		a.position.x = - 0.5;
		const b = new Mesh( geoB, matB );
		b.position.x = - 0.75;
		const d = new Mesh( geoC, matD ), e = new Mesh( geoC, matE );
		d.position.set( 0.5, - 0.5, 0 );
		e.position.set( 0.5, - 0.5, 0 );
		const units = [ { object: a, materials: [ matA ] }, { object: b, materials: [ matB ] }, { object: d, materials: [ matD ] }, { object: e, materials: [ matE ] } ];
		for ( let i = 0; i < 40; i ++ ) {

			const c = new Mesh( geoC, matC );
			c.position.set( 0.5, 0.5, 0 );
			units.push( { object: c, materials: [ matC ] } );

		}

		const rts = OVERDRAW_MODES.map( ( mode ) => ( { mode, rt: this._target( 'selftest:' + mode, W, H ), units } ) );
		try {

			this._drawPass( rts, cam );
			const [ pr, ps ] = await Promise.all( rts.map( ( j ) => this._read( j.rt ) ) );
			const r = overdrawStats( pr, W, H, { stride: 4 } ), s = overdrawStats( ps, W, H, { stride: 4 } );
			const q = W * H / 4;
			const want = { rasterized: { covered: 4 * q, fragments: q * 2 + q + q * 40 + q * 2, max: 40 }, surviving: { covered: 4 * q, fragments: 2 * q + q * 40 + q, max: 40 } };
			const got = { rasterized: { covered: r.covered, fragments: r.fragments, max: r.max }, surviving: { covered: s.covered, fragments: s.fragments, max: s.max } };
			const ok = JSON.stringify( want ) === JSON.stringify( got );
			return { ok, want, got, error: ok ? null : `overdraw 自测不符：要 ${JSON.stringify( want )}，读回 ${JSON.stringify( got )}` };

		} finally {

			for ( const j of rts ) {

				j.rt.dispose();
				this.targets.delete( 'selftest:' + j.mode );

			}

			for ( const g of [ geoA, geoB, geoC ] ) g.dispose();
			for ( const m of [ matA, matB, matC, matD, matE ] ) m.dispose();

		}

	}

	/** 当前所有特效材质（或给定材质）的混合状态快照：退出诊断模式后核对是否完全还原用。 */
	static blendSnapshot( materials ) {

		return materials.map( ( m ) => BLEND_KEYS.map( ( k ) => m[ k ] ) );

	}

	dispose() {

		for ( const rt of this.targets.values() ) rt.dispose();
		this.targets.clear();

	}

}
