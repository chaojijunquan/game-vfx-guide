// bolt.js —— D12 闪电 / 电弧 / 焦痕共用单几何体条带。主干与分叉一次绘制。
// 主通道使用蓝白核 / 电紫蓝中层 / 深紫外晕的连续高斯剖面；分叉保根并沿线收尖。
import {
	Mesh, BufferGeometry, BufferAttribute, MeshBasicNodeMaterial, AdditiveBlending, CustomBlending,
	OneFactor, OneMinusSrcAlphaFactor, DoubleSide, Vector3
} from 'three/webgpu';
import { attribute, vec3, vec4, abs, smoothstep, float, clamp, max, exp } from 'three/tsl';
import { RENDER_ORDER } from '../shade-core.js';
import { D12_WIDTHS, foldLinePx } from './bolt-core.js';

const MAX_VERTS = 65536;
const LAYER_BRIGHT = [ 0.16, 0.42, 1.0 ];
const _dir = new Vector3(), _dir2 = new Vector3(), _side = new Vector3(), _side2 = new Vector3(), _miter = new Vector3(), _view = new Vector3(), _mid = new Vector3(), _a = new Vector3(), _b = new Vector3();

export function createBoltMesh( { name = 'bolt-ribbons', hdr = 2.4, profile = false } = {} ) {

	const g = new BufferGeometry();
	const pos = new Float32Array( MAX_VERTS * 3 );
	const col = new Float32Array( MAX_VERTS * 4 );
	const data = new Float32Array( MAX_VERTS * 4 );
	const pa = new BufferAttribute( pos, 3 ), ca = new BufferAttribute( col, 4 ), da = new BufferAttribute( data, 4 );
	pa.setUsage( 35048 ); ca.setUsage( 35048 ); da.setUsage( 35048 );
	g.setAttribute( 'position', pa ); g.setAttribute( 'color', ca ); g.setAttribute( 'boltData', da );
	g.setDrawRange( 0, 6 );
	const m = new MeshBasicNodeMaterial();
	m.name = name;
	m.transparent = true;
	m.depthWrite = false;
	m.blending = AdditiveBlending;
	m.side = DoubleSide;
	m.toneMapped = true;
	m.fog = false;
	const c = attribute( 'color', 'vec4' );
	if ( profile ) {

		m.blending = CustomBlending;
		m.blendSrc = OneFactor;
		m.blendDst = OneMinusSrcAlphaFactor;
		const d = attribute( 'boltData', 'vec4' );
		const x = abs( d.x ), midR = max( d.y, 1e-4 ), coreR = max( d.z, 1e-4 );
		const mq = x.div( midR ), cq = x.div( coreR );
		const outer = exp( x.mul( x ).mul( -4.5 ) ).mul( float( 1 ).sub( smoothstep( 0.85, 1.0, x ) ) );
		const mid = exp( mq.mul( mq ).mul( -2.2 ) );
		const core = exp( cq.mul( cq ).mul( -3.0 ) );
		const rgb = vec3( 0.227, 0.169, 0.847 ).mul( outer.mul( 0.32 ) )
			.add( vec3( 0.561, 0.482, 1.0 ).mul( mid.mul( 0.52 ) ) )
			.add( vec3( 0.965, 0.957, 1.0 ).mul( core.mul( d.w ) ) );
		m.colorNode = vec4( rgb.mul( c.xyz ).mul( hdr ), c.w );
		m.opacityNode = c.w.mul( clamp( outer.mul( 0.38 ).add( mid.mul( 0.12 ) ).add( core.mul( 0.20 ) ), 0, 0.65 ) );

	} else {

		m.colorNode = vec4( c.xyz.mul( hdr ), c.w );
		m.opacityNode = c.w;

	}
	const mesh = new Mesh( g, m );
	mesh.name = name;
	mesh.renderOrder = RENDER_ORDER.body;
	mesh.frustumCulled = false;
	mesh.visible = false;
	mesh.userData.verts = 0;
	mesh.userData.profile = profile;
	mesh.userData.lineMetrics = { minPx: 0, rawMinPx: 0, foldGain: 0 };
	return mesh;

}

/** polylines = [{ points, widthScale, brightScale, taper }]; 分叉 taper=true 时末端归零。 */
export function updateRibbons( mesh, polylines, opts ) {

	const g = mesh.geometry;
	const pos = g.getAttribute( 'position' ).array;
	const col = g.getAttribute( 'color' ).array;
	const data = g.getAttribute( 'boltData' ).array;
	const {
		camera, intensity = 1, widthScale = 1, color = [ 0.9, 0.9, 1.0 ],
		ppm = 200, leaderFrac = null, beads = false, layers = 3, alpha = 1
	} = opts;
	let v = 0, rawMin = Infinity, minPx = Infinity, foldGain = Infinity;
	const push = ( p, c, a, across, pd ) => {

		if ( v >= MAX_VERTS ) return;
		pos[ v * 3 ] = p[ 0 ]; pos[ v * 3 + 1 ] = p[ 1 ]; pos[ v * 3 + 2 ] = p[ 2 ];
		col[ v * 4 ] = c[ 0 ]; col[ v * 4 + 1 ] = c[ 1 ]; col[ v * 4 + 2 ] = c[ 2 ]; col[ v * 4 + 3 ] = a;
		data[ v * 4 ] = across; data[ v * 4 + 1 ] = pd[ 0 ]; data[ v * 4 + 2 ] = pd[ 1 ]; data[ v * 4 + 3 ] = pd[ 2 ];
		v ++;

	};
	for ( const pl of polylines ) {

		let pts = pl.points;
		if ( pl.startFrac !== undefined && leaderFrac !== null ) {

			if ( leaderFrac <= pl.startFrac ) continue;
			const local = ( leaderFrac - pl.startFrac ) / Math.max( 1e-6, 1 - pl.startFrac );
			pts = pts.slice( 0, Math.max( 2, Math.floor( pts.length * local ) ) );

		} else if ( leaderFrac !== null && leaderFrac < 1 ) pts = pts.slice( 0, Math.max( 2, Math.floor( pts.length * leaderFrac ) ) );
		if ( pts.length < 2 ) continue;
		const profile = mesh.userData.profile === true && layers === 3;
		for ( let L = 0; L < ( profile ? 1 : layers ); L ++ ) {

			const plw = ( pl.widthScale ?? 1 ) * widthScale;
			const w0 = D12_WIDTHS[ L ] * plw;
			let bright = LAYER_BRIGHT[ L ] * ( pl.brightScale ?? 1 ) * intensity;
			let w = w0;
			if ( profile ) bright = ( pl.brightScale ?? 1 ) * intensity;
			else if ( L === layers - 1 ) {

				const f = foldLinePx( w0 * ppm, bright );
				w = f.px / Math.max( ppm, 1e-6 ); bright = f.gain;

			}
			if ( bright <= 1e-4 ) continue;
			const c = [ color[ 0 ] * bright, color[ 1 ] * bright, color[ 2 ] * bright ];
			const a = Math.min( 1, alpha * ( 0.35 + 0.65 * Math.min( 1, bright ) ) );
			const left = [], right = [], pds = [];
			let prior = null;
			for ( let j = 0; j < pts.length; j ++ ) {

				const u = j / ( pts.length - 1 );
				const taper = pl.taper ? Math.max( 0.002, Math.pow( 1 - u, 0.72 ) ) : 1;
				const localW = w * taper;
				let midRatio = 0, coreRatio = 0, coreGain = 0;
				if ( profile ) {

					const rawCorePx = D12_WIDTHS[ 2 ] * plw * taper * ppm;
					const f = foldLinePx( rawCorePx, bright );
					midRatio = D12_WIDTHS[ 1 ] / D12_WIDTHS[ 0 ];
					coreRatio = Math.min( 1, ( f.px / Math.max( ppm, 1e-6 ) ) / Math.max( localW, 1e-6 ) );
					coreGain = f.gain;
					if ( taper > 0.12 ) {

						rawMin = Math.min( rawMin, rawCorePx );
						minPx = Math.min( minPx, f.px );
						foldGain = Math.min( foldGain, f.gain / Math.max( bright, 1e-6 ) );

					}

				}
				_mid.set( pts[ j ][ 0 ], pts[ j ][ 1 ], pts[ j ][ 2 ] );
				const k0 = Math.max( 0, j - 1 ), k1 = Math.min( pts.length - 1, j + 1 );
				_a.set( pts[ k0 ][ 0 ], pts[ k0 ][ 1 ], pts[ k0 ][ 2 ] );
				_b.set( pts[ j ][ 0 ], pts[ j ][ 1 ], pts[ j ][ 2 ] );
				_dir.subVectors( _b, _a ).normalize();
				_a.set( pts[ k1 ][ 0 ], pts[ k1 ][ 1 ], pts[ k1 ][ 2 ] );
				_dir2.subVectors( _a, _b ).normalize();
				_view.subVectors( camera.position, _mid ).normalize();
				_side.crossVectors( _dir, _view ).normalize();
				_side2.crossVectors( _dir2, _view ).normalize();
				_miter.addVectors( _side, _side2 ).normalize();
				const miterScale = j === 0 || j === pts.length - 1 ? 1 : Math.min( 4, 1 / Math.max( 0.25, Math.abs( _miter.dot( _side ) ) ) );
				_side.copy( _miter ).multiplyScalar( localW * 0.5 * miterScale );
				if ( prior && _side.x * prior[ 0 ] + _side.y * prior[ 1 ] + _side.z * prior[ 2 ] < 0 ) _side.negate();
				left.push( [ _mid.x - _side.x, _mid.y - _side.y, _mid.z - _side.z ] );
				right.push( [ _mid.x + _side.x, _mid.y + _side.y, _mid.z + _side.z ] );
				pds.push( [ midRatio, coreRatio, coreGain ] );
				prior = [ _side.x, _side.y, _side.z ];

			}
			for ( let i = 0; i < pts.length - 1; i ++ ) {

				if ( beads && ( i % 7 ) >= 2 ) continue;
				const p0 = left[ i ], p1 = right[ i ], p2 = right[ i + 1 ], p3 = left[ i + 1 ];
				push( p0, c, a, -1, pds[ i ] ); push( p1, c, a, 1, pds[ i ] ); push( p2, c, a, 1, pds[ i + 1 ] );
				push( p0, c, a, -1, pds[ i ] ); push( p2, c, a, 1, pds[ i + 1 ] ); push( p3, c, a, -1, pds[ i + 1 ] );

			}

		}

	}
	if ( v === 0 ) {

		pos.fill( 0, 0, 18 ); col.fill( 0, 0, 24 ); data.fill( 0, 0, 24 ); g.setDrawRange( 0, 6 );

	} else g.setDrawRange( 0, v );
	g.getAttribute( 'position' ).needsUpdate = true;
	g.getAttribute( 'color' ).needsUpdate = true;
	g.getAttribute( 'boltData' ).needsUpdate = true;
	mesh.userData.verts = v;
	mesh.userData.lineMetrics = {
		minPx: Number.isFinite( minPx ) ? minPx : 0,
		rawMinPx: Number.isFinite( rawMin ) ? rawMin : 0,
		foldGain: Number.isFinite( foldGain ) ? foldGain : 0
	};
	mesh.visible = v > 0 && intensity > 1e-4 && alpha > 1e-4;
	return v;

}
