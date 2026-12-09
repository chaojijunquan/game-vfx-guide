// 口径护栏：实验室读数（code/threejs/meters.js）与录屏取证脚本（skills/game-vfx-eval/scripts/vfx_probe.py）的判据常量必须逐个相等。
// 读 Python 源码文本解析 RED_LINES / PROBE_DEFAULTS / FLASH_WINDOW_S，不执行 Python。任何一边改了数没同步，这里就红。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PROBE_CONSTANTS } from '../../code/threejs/meters.js';

const PROBE_PATH = fileURLToPath( new URL( '../../skills/game-vfx-eval/scripts/vfx_probe.py', import.meta.url ) );

// 实验室必须对齐的键（缺一个就失败，防止「导出空对象也能过」）
const REQUIRED = [
	'bright_luma', 'bright_value_min', 'bright_sat_value_min', 'bright_sat_min',
	'flash_delta_rel_lum', 'flash_dark_rel_lum_max', 'field_ref_w', 'field_w', 'field_h',
	'flash_area_min', 'flash_simultaneity_s', 'fullscreen_bright_ratio', 'fullscreen_steep_window_s',
	'max_vfx_screen_coverage_pct', 'max_flashes_per_sec', 'FLASH_WINDOW_S'
];

function parseDictBlock( text, name ) {

	const start = text.indexOf( name + ' = {' );
	assert.ok( start >= 0, `vfx_probe.py 里找不到 ${name} = {` );
	const end = text.indexOf( '\n}', start );
	assert.ok( end > start, `${name} 没有闭合的 }` );
	const body = text.slice( start, end ).split( '\n' ).map( ( line ) => line.replace( /#.*$/, '' ) ).join( '\n' );
	const out = {};
	for ( const m of body.matchAll( /"(\w+)"\s*:\s*(True|False|-?\d+(?:\.\d+)?)/g ) ) {

		out[ m[ 1 ] ] = m[ 2 ] === 'True' ? true : m[ 2 ] === 'False' ? false : Number( m[ 2 ] );

	}

	return out;

}

export function parseProbeConstants( text ) {

	const red = parseDictBlock( text, 'RED_LINES' );
	const probe = parseDictBlock( text, 'PROBE_DEFAULTS' );
	const win = text.match( /^FLASH_WINDOW_S\s*=\s*(\d+(?:\.\d+)?)/m );
	assert.ok( win, 'vfx_probe.py 里找不到 FLASH_WINDOW_S' );
	return Object.assign( {}, red, probe, { FLASH_WINDOW_S: Number( win[ 1 ] ) } );

}

test( '解析器自检：从 vfx_probe.py 解析出足够多的常量', () => {

	const py = parseProbeConstants( readFileSync( PROBE_PATH, 'utf8' ) );
	assert.ok( Object.keys( py ).length >= 18, '只解析出 ' + Object.keys( py ).length + ' 个' );
	assert.equal( py.flash_delta_rel_lum, 0.10 );
	assert.equal( py.field_w, 341 );
	assert.equal( py.fullscreen_flash_forbidden, true );

} );

test( 'meters.js 导出了全部必须对齐的常量', () => {

	for ( const k of REQUIRED ) assert.ok( k in PROBE_CONSTANTS, 'meters.js PROBE_CONSTANTS 缺 ' + k );

} );

test( 'meters.js 的判据常量与 vfx_probe.py 逐个相等', () => {

	const py = parseProbeConstants( readFileSync( PROBE_PATH, 'utf8' ) );
	for ( const [ k, v ] of Object.entries( PROBE_CONSTANTS ) ) {

		assert.ok( k in py, `meters.js 的 ${k} 在 vfx_probe.py 里不存在（实验室自有常量请放 LAB_CONSTANTS）` );
		assert.equal( v, py[ k ], `${k}: meters.js=${v} vfx_probe.py=${py[ k ]}` );

	}

} );

test( '护栏有效性：改动一个数时比对会失败', () => {

	const text = readFileSync( PROBE_PATH, 'utf8' ).replace( '"flash_area_min": 0.25', '"flash_area_min": 0.30' );
	const py = parseProbeConstants( text );
	assert.notEqual( PROBE_CONSTANTS.flash_area_min, py.flash_area_min );

} );
