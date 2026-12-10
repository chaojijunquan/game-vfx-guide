// ribbon.js —— 刀光带 BladeRibbon：环形缓冲 + Catmull-Rom 细分的条带网格（P2C-ENG-3；纯逻辑在 strip-core.js，node 单测 tests/engine/eng3.test.mjs）
//
// 用法（配方构造函数里建好，update 里每个固定步喂一次采样点）：
//   this.blade = new BladeRibbon( { capacity: 32, life: 0.22, color: [ 1, 0.85, 0.5 ], intensity: 2, width: [ [ 0, 1 ], [ 1, 0.2 ] ] } );
//   this.addMesh( this.blade.mesh, 1 );                       // 和其他网格一样登记：进池、出场清空、回收时释放几何体与材质
//   const s = this.swing.sample( this.t, inner, outer, a, b ); // swingSampler（strip-core.js）：起手 → 挥砍 sweep 角 → 收尾
//   this.blade.update( dt.sparks, s.sampling ? a : null, s.sampling ? b : null ); // 挥砍时间 this.t 也按 dt.sparks 走
// update(dt, root, tip)：时钟走 dt，给了 root / tip（{x, y, z}）就在当前时刻写一个采样，再按寿命裁掉老采样、重新细分。
//   采样点一律是世界坐标（space: 'local' 时是实例组的局部坐标）；尺寸由配方乘 this.scale。
// 顿帧：dt = 0 时什么都不做 —— 不写点、不裁尾、不重建，淡出也停住（同一出生时刻的点会挤占缓冲、覆盖更早的刀路、让切线退化，ENG-3-FIX 第 1 条）；
//   顿帧结束后从下一步接着采样，不补插顿帧那几步。Director 的分层时钟（director.js 头注释、§0.2）：setHitStop 期间 dt.core 照走整步、
//   dt.sparks 是 0、dt.ambient × 0.05 —— 刀光带与驱动它的挥砍时间都要传 dt.sparks 才会在顿帧时冻结（传 dt.core 会继续画）。
// 每个顶点带出生时刻（attribute aBirth），着色器按年龄比例 a = (now − birth) / life 算：
//   透明度 = alpha(a)、宽度 = width(a)（向刀根 0 … 刀尖 1 之间 narrowTo 处收窄）、颜色 = mix(color, tailColor, a) × intensity、
//   边缘高亮（刀尖一侧 edge.width 宽的一条乘 1 + edge.boost）、贴图 UV u = a × uvRepeat + uvScroll × now、v = 刀根 0 → 刀尖 1。
// alpha / width 是 [[t, v], …] 折线（或常数），着色器与 strip-core.js evalKeys 同一个式子。两个后端同一份 TSL。
// 细分段数随档位降（subdivisions：数或 { high, med, low }；Director 切档时调 setTier）。
// 可见性归它自己管：少于两列（没有采样、或全过了寿命）时 mesh.visible = false（不画、不算 draw call、不进 overdraw 诊断），
//   有两列以上才 true —— 配方不要自己改 visible；不想画就不喂采样。
// 资源：一个 BufferGeometry（容量固定，不随挥砍长度分配）+ 一个 MeshBasicNodeMaterial；贴图归调用方。
// 释放走 Director（实例 dispose 时 geometry.dispose() / material.dispose()），ribbonCount() 是还没释放的刀光带数。
import { Mesh, BufferGeometry, BufferAttribute, MeshBasicNodeMaterial, AdditiveBlending, CustomBlending, OneFactor, OneMinusSrcAlphaFactor, AddEquation,
	DoubleSide, DynamicDrawUsage, Color } from 'three/webgpu';
import { attribute, uniform, float, vec2, vec3, mix, smoothstep, positionGeometry, texture, select, clamp } from 'three/tsl';
import { RibbonRing, subdivideRibbon, ribbonColumns, subdivisionsFor, normKeys, RIBBON_SUBDIVISIONS, turnAngles } from './strip-core.js';
import { RENDER_ORDER } from './shade-core.js';

export { swingSampler, EASES, STRIP_STEP_HZ, RIBBON_SUBDIVISIONS } from './strip-core.js';

let live = 0;

/** 已建、还没释放（几何体没 dispose）的刀光带数。 */
export function ribbonCount() {

	return live;

}

/** 分段线性曲线的节点版：v0 + Σ Δv × clamp((x − t0) / (t1 − t0))，与 evalKeys 同式。 */
function keysNode( keys, x ) {

	let v = float( keys[ 0 ][ 1 ] );
	for ( let i = 0; i < keys.length - 1; i ++ ) {

		const [ t0, v0 ] = keys[ i ], [ t1, v1 ] = keys[ i + 1 ];
		if ( v1 === v0 ) continue;
		v = v.add( float( v1 - v0 ).mul( clamp( x.sub( t0 ).div( t1 - t0 ), 0, 1 ) ) );

	}

	return v;

}

const OPTION_KEYS = new Set( [ 'capacity', 'life', 'subdivisions', 'color', 'tailColor', 'intensity', 'alpha', 'width', 'narrowTo', 'edge', 'map', 'uvRepeat', 'uvScroll',
	'blending', 'occlusion', 'space', 'renderOrder', 'name' ] );

export class BladeRibbon {

	/**
	 * @param {object} o
	 *   capacity = 32       环形缓冲的采样数（60 Hz 一步一个；寿命 × 60 + 2 够用，多的不画）
	 *   life = 0.25         每个顶点从出生到淡没的秒数
	 *   subdivisions        相邻采样之间插几段：数（med / low 按比例降）或 { high, med, low }；缺省 RIBBON_SUBDIVISIONS
	 *   color = [1, 1, 1]   头部颜色（线性 rgb），tailColor = null（尾部颜色，缺省同头部），intensity = 1（HDR 倍数）
	 *   alpha = [[0, 1], [1, 0]]  按年龄比例的透明度；width = 1  按年龄比例的宽度倍率；narrowTo = 0.5  收窄的锚点（0 刀根、1 刀尖）
	 *   edge = null         { width = 0.15, boost = 1 }：刀尖一侧的高亮条
	 *   map = null          贴图（rgb 乘颜色、a 乘透明度），uvRepeat = 1、uvScroll = 0（u 每秒滚多少）
	 *   blending = 'additive' | 'premult'（预乘：rgb = 颜色 × 透明度，a = 透明度 × occlusion，occlusion = 0 时等于加法）
	 *   space = 'world' | 'local'（world：网格的世界矩阵固定为单位阵，实例组移动不带走已画的带子）
	 *   renderOrder = RENDER_ORDER.body，name = 'ribbon'
	 */
	constructor( o = {} ) {

		for ( const k of Object.keys( o ) ) if ( ! OPTION_KEYS.has( k ) ) throw new Error( `BladeRibbon：不认识的选项 ${k}` );
		const { capacity = 32, life = 0.25, subdivisions = RIBBON_SUBDIVISIONS, color = [ 1, 1, 1 ], tailColor = null, intensity = 1,
			alpha = [ [ 0, 1 ], [ 1, 0 ] ], width = 1, narrowTo = 0.5, edge = null, map = null, uvRepeat = 1, uvScroll = 0,
			blending = 'additive', occlusion = 0, space = 'world', renderOrder = RENDER_ORDER.body, name = 'ribbon' } = o;
		if ( ! ( life > 0 ) ) throw new Error( 'BladeRibbon：life 要 > 0' );
		if ( blending !== 'additive' && blending !== 'premult' ) throw new Error( 'BladeRibbon：blending 只能是 additive / premult' );
		if ( space !== 'world' && space !== 'local' ) throw new Error( 'BladeRibbon：space 只能是 world / local' );
		if ( ! ( narrowTo >= 0 && narrowTo <= 1 ) ) throw new Error( 'BladeRibbon：narrowTo 要在 0..1' );
		this.isBladeRibbon = true;
		this.name = name;
		this.life = life;
		this.spec = subdivisions;
		this.tier = 'high';
		this.S = subdivisionsFor( subdivisions, 'high' );
		this.sMax = Math.max( this.S, subdivisionsFor( subdivisions, 'med' ), subdivisionsFor( subdivisions, 'low' ) );
		this.ring = new RibbonRing( capacity );
		this.now = 0;
		this.columns = 0;
		this.alphaKeys = normKeys( alpha, 'BladeRibbon alpha' );
		this.widthKeys = normKeys( width, 'BladeRibbon width' );

		// 几何体：每列两个顶点（刀根、刀尖），容量按最高档的细分段数算
		const maxCols = ribbonColumns( this.ring.capacity, this.sMax );
		this.maxColumns = maxCols;
		this._cols = { root: new Float64Array( maxCols * 3 ), tip: new Float64Array( maxCols * 3 ), birth: new Float64Array( maxCols ) };
		const g = new BufferGeometry();
		const dyn = ( n, size ) => {

			const a = new BufferAttribute( new Float32Array( n * size ), size );
			a.setUsage( DynamicDrawUsage );
			return a;

		};

		this._pos = dyn( maxCols * 2, 3 );
		this._pair = dyn( maxCols * 2, 3 );
		this._birth = dyn( maxCols * 2, 1 );
		const side = new Float32Array( maxCols * 2 );
		for ( let c = 0; c < maxCols; c ++ ) side[ c * 2 + 1 ] = 1;
		const IndexArray = maxCols * 2 > 65535 ? Uint32Array : Uint16Array;
		const index = new IndexArray( Math.max( 0, maxCols - 1 ) * 6 );
		for ( let c = 0; c < maxCols - 1; c ++ ) {

			const a = c * 2, k = c * 6;
			index[ k ] = a; index[ k + 1 ] = a + 2; index[ k + 2 ] = a + 1;
			index[ k + 3 ] = a + 1; index[ k + 4 ] = a + 2; index[ k + 5 ] = a + 3;

		}

		g.setAttribute( 'position', this._pos );
		g.setAttribute( 'aPair', this._pair );
		g.setAttribute( 'aBirth', this._birth );
		g.setAttribute( 'aSide', new BufferAttribute( side, 1 ) );
		g.setIndex( new BufferAttribute( index, 1 ) );
		g.setDrawRange( 0, 0 );
		this.geometry = g;

		// 材质：一份 TSL，两个后端共用
		this.uNow = uniform( 0 );
		this.uInvLife = uniform( 1 / life );
		this.uIntensity = uniform( intensity );
		this.uColor = uniform( new Color( color[ 0 ], color[ 1 ], color[ 2 ] ) );
		const tc = tailColor || color;
		this.uTail = uniform( new Color( tc[ 0 ], tc[ 1 ], tc[ 2 ] ) );
		this.uScroll = uniform( uvScroll );
		this.uRepeat = uniform( uvRepeat );
		this.uOcclusion = uniform( occlusion );
		const sideN = attribute( 'aSide', 'float' );
		const age = clamp( this.uNow.sub( attribute( 'aBirth', 'float' ) ).mul( this.uInvLife ), 0, 1 );
		const self = positionGeometry;
		const pair = attribute( 'aPair', 'vec3' );
		const root = select( sideN.lessThan( 0.5 ), self, pair );
		const tip = select( sideN.lessThan( 0.5 ), pair, self );
		const anchor = mix( root, tip, float( narrowTo ) );
		const m = new MeshBasicNodeMaterial( { transparent: true, depthWrite: false, side: DoubleSide } );
		m.positionNode = anchor.add( self.sub( anchor ).mul( keysNode( this.widthKeys, age ) ) );
		let rgb = mix( vec3( this.uColor ), vec3( this.uTail ), age ).mul( this.uIntensity );
		if ( edge ) {

			const ew = edge.width ?? 0.15, eb = edge.boost ?? 1;
			rgb = rgb.mul( float( 1 ).add( smoothstep( float( 1 - ew ), float( 1 ), sideN ).mul( eb ) ) );

		}

		let a = keysNode( this.alphaKeys, age );
		if ( map ) {

			const tex = texture( map, vec2( age.mul( this.uRepeat ).add( this.uScroll.mul( this.uNow ) ), sideN ) );
			rgb = rgb.mul( tex.rgb );
			a = a.mul( tex.a );

		}

		if ( blending === 'additive' ) {

			m.blending = AdditiveBlending;
			m.colorNode = rgb;
			m.opacityNode = a;

		} else {

			m.blending = CustomBlending;
			m.blendEquation = AddEquation;
			m.blendSrc = OneFactor;
			m.blendDst = OneMinusSrcAlphaFactor;
			m.colorNode = rgb.mul( a );
			m.opacityNode = a.mul( this.uOcclusion );

		}

		m.name = 'vfx:ribbon:' + name;
		this.material = m;

		const mesh = new Mesh( g, m );
		mesh.name = name;
		mesh.renderOrder = renderOrder;
		mesh.frustumCulled = false;
		if ( space === 'world' ) mesh.matrixWorldAutoUpdate = false; // 世界矩阵保持单位阵：顶点就是世界坐标
		mesh.userData.vfxRibbon = this;
		this.mesh = mesh;
		this._disposed = false;
		live ++;
		g.addEventListener( 'dispose', () => {

			if ( this._disposed ) return;
			this._disposed = true;
			live --;

		} );

	}

	/** 推进时钟 dt 秒；给了 root / tip 就在当前时刻写一个采样；按寿命裁尾、重新细分。 */
	update( dt, root = null, tip = null ) {

		if ( ! ( dt >= 0 ) ) throw new Error( 'BladeRibbon.update：dt 要 >= 0' );
		if ( dt === 0 ) return this; // 顿帧：冻结（见头注释）
		this.now += dt;
		let changed = false;
		if ( root && tip ) {

			this.ring.push( root, tip, this.now );
			changed = true;

		}

		if ( this.ring.trim( this.now, this.life ) > 0 ) changed = true;
		if ( changed ) this._rebuild();
		this.uNow.value = this.now;
		return this;

	}

	/** 清空（出场、回池时 Director 调）：采样、时钟、几何体都归零。 */
	reset() {

		this.ring.clear();
		this.now = 0;
		this.uNow.value = 0;
		this.columns = 0;
		this.geometry.setDrawRange( 0, 0 );
		this.mesh.visible = false;

	}

	/** 预热：写一个极小的四边形（两列），让着色器在预热那一帧编译；之后 reset。 */
	warm() {

		this.reset();
		const p = this._pos.array, q = this._pair.array, b = this._birth.array;
		const pts = [ [ 0, 0, 0 ], [ 0, 1e-3, 0 ], [ 1e-3, 0, 0 ], [ 1e-3, 1e-3, 0 ] ];
		for ( let v = 0; v < 4; v ++ ) {

			p.set( pts[ v ], v * 3 );
			q.set( pts[ v ^ 1 ], v * 3 );
			b[ v ] = 0;

		}

		this._flag( 2 );
		this.geometry.setDrawRange( 0, 6 );
		this.mesh.visible = true;

	}

	/** 切档：细分段数跟着换，几何体立即按新段数重写。 */
	setTier( tier ) {

		this.tier = tier;
		this.S = subdivisionsFor( this.spec, tier );
		this._rebuild();

	}

	_rebuild() {

		const m = subdivideRibbon( this.ring, this.S, this._cols );
		this.columns = m;
		const { root, tip, birth } = this._cols;
		const p = this._pos.array, q = this._pair.array, b = this._birth.array;
		for ( let c = 0; c < m; c ++ ) {

			const o = c * 6, i = c * 3;
			p[ o ] = root[ i ]; p[ o + 1 ] = root[ i + 1 ]; p[ o + 2 ] = root[ i + 2 ];
			p[ o + 3 ] = tip[ i ]; p[ o + 4 ] = tip[ i + 1 ]; p[ o + 5 ] = tip[ i + 2 ];
			q[ o ] = tip[ i ]; q[ o + 1 ] = tip[ i + 1 ]; q[ o + 2 ] = tip[ i + 2 ];
			q[ o + 3 ] = root[ i ]; q[ o + 4 ] = root[ i + 1 ]; q[ o + 5 ] = root[ i + 2 ];
			b[ c * 2 ] = birth[ c ];
			b[ c * 2 + 1 ] = birth[ c ];

		}

		this._flag( m );
		this.geometry.setDrawRange( 0, m >= 2 ? ( m - 1 ) * 6 : 0 );
		this.mesh.visible = m >= 2;

	}

	_flag( m ) {

		for ( const a of [ this._pos, this._pair, this._birth ] ) {

			a.clearUpdateRanges();
			if ( m > 0 ) a.addUpdateRange( 0, m * 2 * a.itemSize );
			a.needsUpdate = true;

		}

	}

	/** 读数：采样数、容量、环形缓冲统计、当前列数 / 顶点 / 三角形、细分段数、时钟。 */
	stats() {

		const r = this.ring, m = this.columns;
		return {
			samples: r.count, capacity: r.capacity, head: r.head, wraps: r.wraps, dropped: r.dropped, pushes: r.pushes,
			columns: m, vertices: m * 2, triangles: m >= 2 ? ( m - 1 ) * 2 : 0, subdivisions: this.S, tier: this.tier, now: this.now
		};

	}

	/** 刀尖（edge = 1）或刀根（0）一侧细分后折线的相邻段夹角（度）：{ max, mean, count }。 */
	turn( edge = 1 ) {

		return turnAngles( edge ? this._cols.tip : this._cols.root, this.columns );

	}

	/** 当前列（位置 1e-5 m、出生时刻 1e-6 s 取整）的 FNV-1a 摘要：重放一致、两个后端一致用。 */
	digest() {

		let h = 0x811c9dc5;
		const mix32 = ( v ) => {

			const q = Math.round( v ) | 0;
			for ( let k = 0; k < 4; k ++ ) h = Math.imul( h ^ ( ( q >>> ( k * 8 ) ) & 255 ), 0x01000193 ) >>> 0;

		};

		const { root, tip, birth } = this._cols;
		for ( let c = 0; c < this.columns; c ++ ) {

			for ( let a = 0; a < 3; a ++ ) {

				mix32( root[ c * 3 + a ] * 1e5 );
				mix32( tip[ c * 3 + a ] * 1e5 );

			}

			mix32( birth[ c ] * 1e6 );

		}

		return h.toString( 16 ).padStart( 8, '0' );

	}

	/** 单独用（不经 Director）时自己释放；经 Director 登记的由实例 dispose 释放。 */
	dispose() {

		this.geometry.dispose();
		this.material.dispose();

	}

}
