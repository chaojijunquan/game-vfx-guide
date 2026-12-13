// M06 / M17 / P05 —— 可交互高亮（N15 · S2 卡通 · light）：反向外壳描边（恒定 2 px）+ 菲涅尔轮廓光（p = 3，<= 1 Hz 呼吸）；对照：后处理 outline()
//
// 出处（都是自己重写成 TSL，没有照搬代码）：
//   M06 反向外壳描边：drei Outlines（MIT，G4 R6）的 screenspace 写法 —— 只画背面、顶点在裁剪空间里沿「法线投到屏幕上的方向」挪
//       px × 2 / 屏幕尺寸 × w，所以离多远都是同样的像素宽（world 外扩的外壳越远越细、贴脸时又粗得吓人）。法线用合并顶点后的平滑法线
//       （盒子的面法线在棱上分开，外壳会在角上裂开）。
//   M17 菲涅尔轮廓光：pow(1 − |n · v|, p)，p = 3，写进被选中物体自己材质的 emissiveNode（场景材质，不挂特效 MRT → 不进 bloom）
//   P05 后处理描边：three 自带 OutlineNode（outline()，edgeGlow 0）。本仓 post.js 的 outline 开关还没做实（抛「P2c 实现」）；这里不改管线，
//       让 outline() 节点在一个只放被选中物体代理的私有场景上算（它自己的几趟离屏渲染：遮罩 → 降采样 → 边缘检测 → 模糊 → 合成），
//       合成结果渲进实例自己的离屏目标，再用一张贴在被选中物体屏幕包围框上的四边形叠到画面上。只做对照（按 O 键切），不当主力：
//       描边在半分辨率上算再模糊，宽度随物体在屏幕上的大小变、边是软的；反向外壳在近中远三个距离都是 2 px 硬边。
// 两半：
//   hoverMaterial(opts)  游戏给「可交互物体」用的材质（卡通两档光照 MeshToonNodeMaterial）：平时和普通材质一样；userData.hover.rim（uniform）> 0 时边缘亮起暖色轮廓光
//   hoverDef(opts)       特效预设：spawn( id, { target, state } )，target 是用 hoverMaterial 的网格，state = { on, mode: 'hull' | 'post' }（游戏 / 演示每步改）。
//                        实例按 state 淡入淡出（0.15 s）、呼吸（0.8 Hz），画反向外壳（或 P05 对照）、写轮廓光强度。
// 描边不进 bloom：外壳与 P05 叠加层的特效 MRT 倍率都是 0（Director.addMesh(mesh, 0)：emissive 附件写 0），轮廓光在场景材质上；
//   lab_check 读回 emissive 附件核对宝箱包围框里是 0。
// low 档：只留反向外壳描边（轮廓光关、P05 对照也退回外壳）。
// GPU 资源：外壳几何（合并顶点的克隆）、材质、uniform、P05 的离屏目标与私有场景都按实例建，dispose 只释放自己的；被选中物体的几何与材质归游戏。
import { Mesh, Scene, MeshBasicNodeMaterial, MeshToonNodeMaterial, NodeMaterial, QuadMesh, RenderTarget, BackSide, PlaneGeometry, BufferGeometry, Float32BufferAttribute,
	CustomBlending, AddEquation, OneFactor, OneMinusSrcAlphaFactor, Vector2, Vector3, Vector4, Box3, Color, DataTexture, RGBAFormat, UnsignedByteType } from 'three/webgpu';
import {
	uniform, vec2, vec3, vec4, float, color, mix, pow, abs, dot, normalize, normalView, positionViewDirection, positionGeometry, normalGeometry, cameraProjectionMatrix,
	modelViewMatrix, screenSize, screenUV, texture, clamp, vertexColor, smoothstep, max
} from 'three/tsl';
import { outline } from 'three/addons/tsl/display/OutlineNode.js';
import { VFXInstance, PRIORITY } from '../director.js';
import { RENDER_ORDER } from '../shade-core.js';
import { HOVER, breath, hoverStep, autoHover, hullClipOffset, rimFresnel } from './world-core.js';

export { HOVER, breath, hoverStep, autoHover, hullClipOffset, rimFresnel };

const ZERO_DT = Object.freeze( { h: 0, core: 0, sparks: 0, ambient: 0 } );

/**
 * 可交互物体的材质（场景材质，卡通两档光照）：opts = { color（十六进制）, vertexColors, rimColor = HOVER.rimColor, rimPower = HOVER.rimPower }。
 * 返回材质；material.userData.hover = { rim }（uniform，0 = 不亮）。
 */
export function hoverMaterial( { color: hex = 0xffffff, vertexColors = false, rimColor = HOVER.rimColor, rimPower = HOVER.rimPower } = {} ) {

	const U = { rim: uniform( 0 ) };
	const m = new MeshToonNodeMaterial();
	m.colorNode = vertexColors ? vertexColor().mul( color( hex ) ) : color( hex );
	const v = normalize( positionViewDirection );
	const fres = pow( float( 1 ).sub( abs( dot( normalize( normalView ), v ) ) ), rimPower );
	m.emissiveNode = color( rimColor ).mul( fres ).mul( U.rim );
	m.userData.hover = U;
	m.name = 'hover:body';
	return m;

}

/**
 * 外壳用的几何：只留位置、按位置合并重合顶点（量化到 0.1 mm）、算平滑法线（棱角处不裂开）。返回新的索引几何（调用方负责释放）。
 * keepNormals = true：几何自己带了外推方向（normal 属性，例如按圆角盒场给的），只拷位置与法线、不合并不重算 ——
 * 几块拼起来的物体（箱子 + 包边）合并顶点后按面积平均的法线会偏（正面大、侧面小 → 竖棱的法线偏向正面，推出去不到 2 px）。
 */
export function hullGeometry( geometry, { keepNormals = false } = {} ) {

	if ( keepNormals && geometry.attributes.normal ) {

		const g = new BufferGeometry();
		g.setAttribute( 'position', geometry.attributes.position.clone() );
		g.setAttribute( 'normal', geometry.attributes.normal.clone() );
		if ( geometry.index ) g.setIndex( geometry.index.clone() );
		return g;

	}

	const src = geometry.attributes.position, idx = geometry.index;
	const n = idx ? idx.count : src.count;
	const map = new Map(), pos = [], index = new Uint32Array( n );
	for ( let i = 0; i < n; i ++ ) {

		const v = idx ? idx.getX( i ) : i;
		const x = src.getX( v ), y = src.getY( v ), z = src.getZ( v );
		const key = `${Math.round( x * 1e4 )},${Math.round( y * 1e4 )},${Math.round( z * 1e4 )}`;
		let k = map.get( key );
		if ( k === undefined ) {

			k = pos.length / 3;
			map.set( key, k );
			pos.push( x, y, z );

		}

		index[ i ] = k;

	}

	const g = new BufferGeometry();
	g.setAttribute( 'position', new Float32BufferAttribute( pos, 3 ) );
	g.setIndex( Array.from( index ) );
	g.computeVertexNormals();
	return g;

}

/**
 * 反向外壳描边材质（只画背面、不透明）。U：px（像素宽）、k（亮度：淡入 × 呼吸）、col（颜色）。
 * 顶点：clip.xy += normalize(n_clip.xy) × px × 2 / screenSize × clip.w（world-core.js hullClipOffset 同一个式子）。
 */
function hullMaterial( U ) {

	// 不做深度测试、不写深度：外壳排在地面等场景物体之后、被选中物体之前画（HoverInstance.start 调 renderOrder），
	// 物体本身再把里面盖掉 —— 露出来的就是一圈恒定宽度的边，贴地那一边也不会被地面挡掉
	const m = new MeshBasicNodeMaterial( { side: BackSide, depthTest: false, depthWrite: false } );
	const clip = cameraProjectionMatrix.mul( modelViewMatrix ).mul( vec4( positionGeometry, 1 ) );
	const nv = modelViewMatrix.mul( vec4( normalGeometry, 0 ) ).xyz;
	const nc = cameraProjectionMatrix.mul( vec4( nv, 0 ) ).xy;
	const dir = nc.div( nc.length().max( 1e-6 ) );
	const off = dir.mul( U.px.mul( 2 ) ).div( screenSize ).mul( clip.w );
	m.vertexNode = vec4( clip.xy.add( off ), clip.z, clip.w );
	m.colorNode = U.col.mul( U.k );
	m.name = 'vfx:hover:hull';
	return m;

}

const PLACEHOLDER = ( () => {

	const t = new DataTexture( new Uint8Array( [ 0, 0, 0, 0 ] ), 1, 1, RGBAFormat, UnsignedByteType );
	t.needsUpdate = true;
	return t;

} )();

/**
 * P05 对照：three 的 outline() 节点在私有场景（只有被选中物体的代理）上算描边，合成进自己的离屏目标；叠加层四边形只盖在屏幕包围框上。
 * render(renderer) 在每次画主画面之前调（演示的 demo.sync）。dispose() 释放离屏目标、私有场景的材质、节点。
 */
export class PostOutline {

	constructor( camera, target, { color: hex = HOVER.color, strength = 3 } = {} ) {

		this.camera = camera;
		this.target = target;
		this.scene = new Scene();
		this.proxyMat = new MeshBasicNodeMaterial();
		this.proxy = new Mesh( target.geometry, this.proxyMat );
		this.proxy.matrixAutoUpdate = false;
		this.scene.add( this.proxy );
		this.node = outline( this.scene, camera, { selectedObjects: [ this.proxy ], edgeThickness: float( 1 ), edgeGlow: float( 0 ) } );
		this.k = uniform( 0 );
		this.col = uniform( new Color( hex ) );
		const e = clamp( this.node.visibleEdge.mul( strength ), 0, 1 ).mul( this.k );
		this.mat = new NodeMaterial();
		this.mat.fragmentNode = vec4( vec3( this.col ).mul( e ), e );
		this.quad = new QuadMesh( this.mat );
		this.rt = new RenderTarget( 1, 1, { depthBuffer: false } );
		this._size = new Vector2();

	}

	render( renderer ) {

		this.target.updateMatrixWorld( true );
		this.proxy.matrix.copy( this.target.matrixWorld );
		this.proxy.matrixWorld.copy( this.target.matrixWorld );
		const s = renderer.getDrawingBufferSize( this._size );
		if ( this.rt.width !== s.x || this.rt.height !== s.y ) this.rt.setSize( s.x, s.y );
		const prev = renderer.getRenderTarget();
		// WebGL2 后端：outline() 节点在这趟四边形渲染里（updateBefore）又嵌套渲染几趟（遮罩、降采样、模糊……），外层的计时查询还没结束又 beginQuery，
		// 浏览器报「beginQuery: a query is already active for target」（和 post.js bloom 的那条共享警告同一个机理，p2-notes §17）。对照模式这一趟不计时
		const be = renderer.backend, gl = !! ( be && be.isWebGLBackend ), tt = gl ? be.trackTimestamp : false;
		if ( gl ) be.trackTimestamp = false;
		try {

			renderer.setRenderTarget( this.rt );
			this.quad.render( renderer );

		} finally {

			renderer.setRenderTarget( prev );
			if ( gl ) be.trackTimestamp = tt;

		}

	}

	dispose() {

		this.rt.dispose();
		this.mat.dispose();
		this.proxyMat.dispose();
		if ( this.node.dispose ) this.node.dispose();

	}

}

/** P05 叠加层材质：采样 PostOutline 的离屏目标（screenUV），四边形顶点直接给 NDC 包围框（U.rect = (x0, y0, x1, y1)）。 */
function overlayMaterial( U, texNode ) {

	const m = new MeshBasicNodeMaterial( { transparent: true, depthWrite: false, depthTest: false } );
	m.blending = CustomBlending;
	m.blendEquation = AddEquation;
	m.blendSrc = OneFactor;
	m.blendDst = OneMinusSrcAlphaFactor;
	const p = positionGeometry.xy.add( 0.5 ); // PlaneGeometry(1, 1)：−0.5..0.5 → 0..1
	m.vertexNode = vec4( mix( U.rect.xy, U.rect.zw, p ), 0, 1 );
	// 往里、往外各扩 1.5 px（5 个采样取最大）：outline() 在半分辨率上算、再模糊，描边内沿和物体轮廓之间常空出一个像素，
	// 暗地面从缝里透出来，读成一条断续的黑线（宝箱底边最明显）
	const o = vec2( 1.5 ).div( screenSize );
	const tap = ( dx, dy ) => texNode.sample( screenUV.add( o.mul( vec2( dx, dy ) ) ) );
	const s = max( max( max( tap( 0, 0 ), tap( 1, 0 ) ), max( tap( - 1, 0 ), tap( 0, 1 ) ) ), tap( 0, - 1 ) );
	m.colorNode = s.rgb;
	m.opacityNode = s.a;
	m.name = 'vfx:hover:post-outline';
	return m;

}

const _box = new Box3(), _v = new Vector3();

export class HoverInstance extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		if ( ! def.geometry ) throw new Error( 'hoverDef：要给 geometry（被选中物体的几何）' );
		this.U = { px: uniform( HOVER.px ), k: uniform( 0 ), col: uniform( new Color( HOVER.color ) ), rect: uniform( new Vector4( - 1, - 1, 1, 1 ) ) };
		this.hull = this.addMesh( new Mesh( hullGeometry( def.geometry, { keepNormals: def.hullNormals === 'given' } ), hullMaterial( this.U ) ), 0 );
		this.hull.matrixAutoUpdate = false;
		this.texNode = texture( PLACEHOLDER );
		const og = new PlaneGeometry( 1, 1 );
		this.overlay = this.addMesh( new Mesh( og, overlayMaterial( this.U, this.texNode ) ), 0 );
		this.overlay.renderOrder = RENDER_ORDER.flash + 1;
		this.post = null; // P05：第一次切到 post 时建
		this.level = 0;

	}

	/** params：{ target（用 hoverMaterial 的网格）, state = { on: false, mode: 'hull' }（每步读） } */
	start( p ) {

		const tgt = p.target;
		if ( ! tgt || ! tgt.material || ! tgt.material.userData.hover ) throw new Error( 'hoverDef spawn：target 要是用 hoverMaterial 的网格' );
		this.target = tgt;
		this.TU = tgt.material.userData.hover;
		this.state = p.state || { on: false, mode: 'hull' };
		// 画的顺序：场景物体（renderOrder 0）→ 外壳 → 被选中物体。被选中物体至少排到 1，外壳排在它前面半格；隐藏时还原
		this._order = tgt.renderOrder;
		tgt.renderOrder = Math.max( tgt.renderOrder, 1 );
		this.hull.renderOrder = tgt.renderOrder - 0.5;
		this.t = 0;
		this.level = this.state.on ? 1 : 0;
		this.update( ZERO_DT );

	}

	onHide() {

		if ( this.target ) {

			if ( this._order !== undefined ) this.target.renderOrder = this._order;
			if ( this.TU ) this.TU.rim.value = 0;

		}

	}

	/** 当前实际用的描边方式：low 档一律反向外壳。 */
	get mode() {

		return this.director.tier === 'low' ? 'hull' : ( this.state.mode === 'post' ? 'post' : 'hull' );

	}

	update( dt ) {

		this.t += dt.ambient;
		this.level = hoverStep( this.level, !! this.state.on, dt.ambient );
		// 呼吸按周期折回、对齐到 2^-20 周期的格子：t 是一步步加出来的，t 与 t + 整数个周期差 1e-15 量级，对齐后写进 uniform 的值完全相同（循环首尾帧逐像素相同）
		const per = 1 / HOVER.breathHz, x = this.t / per;
		const b = breath( Math.round( ( x - Math.floor( x ) ) * 1048576 ) / 1048576 * per );
		const lv = this.level;
		const low = this.director.tier === 'low';
		this.TU.rim.value = low ? 0 : lv * ( HOVER.rim[ 0 ] + ( HOVER.rim[ 1 ] - HOVER.rim[ 0 ] ) * b );
		this.U.k.value = lv * ( HOVER.hull[ 0 ] + ( HOVER.hull[ 1 ] - HOVER.hull[ 0 ] ) * b );
		this.target.updateMatrixWorld( true );
		this.hull.matrix.copy( this.target.matrixWorld );
		this.hull.matrixWorldNeedsUpdate = true;
		const mode = this.mode;
		this.hull.visible = lv > 0 && mode === 'hull';
		this.overlay.visible = lv > 0 && mode === 'post' && !! this.post;
		if ( this.post ) this.post.k.value = lv;
		return true;

	}

	/**
	 * 画主画面之前调（演示 demo.sync）：P05 模式下让 outline() 节点算这一帧的描边、把叠加层四边形摆到被选中物体的屏幕包围框上（外扩 6 px）。
	 * 不是 P05 模式时什么都不做。
	 */
	prerender( renderer ) {

		if ( this.level <= 0 || this.mode !== 'post' ) return;
		if ( ! this.post ) {

			this.post = new PostOutline( this.director.camera, this.target );
			this.texNode.value = this.post.rt.texture;

		}

		this.post.k.value = this.level;
		this.post.render( renderer );
		this.texNode.value = this.post.rt.texture;
		// 屏幕包围框（NDC），外扩几个像素给模糊的边
		const cam = this.director.camera;
		const g = this.target.geometry;
		if ( ! g.boundingBox ) g.computeBoundingBox();
		_box.copy( g.boundingBox ).applyMatrix4( this.target.matrixWorld );
		let x0 = 1, y0 = 1, x1 = - 1, y1 = - 1;
		for ( let i = 0; i < 8; i ++ ) {

			_v.set( i & 1 ? _box.max.x : _box.min.x, i & 2 ? _box.max.y : _box.min.y, i & 4 ? _box.max.z : _box.min.z ).project( cam );
			x0 = Math.min( x0, _v.x );
			y0 = Math.min( y0, _v.y );
			x1 = Math.max( x1, _v.x );
			y1 = Math.max( y1, _v.y );

		}

		const s = this.post._size, px = 6;
		this.U.rect.value.set( x0 - px * 2 / s.x, y0 - px * 2 / s.y, x1 + px * 2 / s.x, y1 + px * 2 / s.y );
		this.overlay.visible = true;

	}

	/** 检查用：开度、呼吸、描边方式、轮廓光强度。 */
	inspect() {

		return { level: +this.level.toFixed( 4 ), breath: +breath( this.t ).toFixed( 4 ), mode: this.mode, rim: +this.TU.rim.value.toFixed( 4 ), hull: this.hull.visible,
			overlay: this.overlay.visible, px: this.U.px.value, hullEmissive: this.hull.material.userData.vfxEmissive, overlayEmissive: this.overlay.material.userData.vfxEmissive };

	}

	dispose() {

		if ( this.post ) this.post.dispose();
		super.dispose();

	}

}

/** 层清单（悬停开 = 0）。外壳与 P05 叠加层 hdr 1（不进 bloom）；轮廓光在物体自己的材质上（场景材质）。只是交互反馈的一部分（fragment）。 */
export const HOVER_LAYER_LIST = Object.freeze( [
	{ id: 'hull', role: 'core', start: 0, life: 1 / HOVER.breathHz, blend: 'normal', hdr: 1, parts: 'hull' },
	{ id: 'post', role: 'core', start: 0, life: 1 / HOVER.breathHz, blend: 'premult', hdr: 1, parts: 'overlay' }
] );

/**
 * 高亮预设（N15）：geometry = 被选中物体的几何（外壳按它建）；hullNormals = 'smooth'（缺省：合并顶点算平滑法线）| 'given'（用几何自带的外推方向）。
 * priority status；不申请闪光（常亮 + <= 1 Hz 呼吸，不是闪）。
 */
export function hoverDef( { id = 'hover', geometry, hullNormals = 'smooth', maxPool = 2, preload = 1 } = {} ) {

	return {
		id, priority: PRIORITY.status, maxPool, preload, geometry, hullNormals,
		layerList: HOVER_LAYER_LIST,
		layerLint: { fragment: true },
		budget: { maxParticles: 0 },
		timeline: { first: 0, last: 1 / HOVER.breathHz, end: 1 / HOVER.breathHz },
		flashes: [],
		hitstop: { core: 'realtime', sparks: 'realtime', ambient: 0.05 },
		factory: ( director, def ) => new HoverInstance( director, def )
	};

}
