// S-F9（CPU 版）：状态平流线性 vs 单调三次，D9 火盆场景（核心缺省燃烧 / 冷却 / 浮力），150 步后按显示公式出图（不含假细节抖动与边缘淡出）。
// 另报：发光像素里色带坐标 u ≥ 0.90（奶白档）与 T ≥ FIRE_TMAX 的占比（P2：缺省值与色带不配套）。
// 用法（仓库根）：node source-notes/smoke/fluid/sf9.mjs <仓库外输出目录>；出 <name>.rgb / <name>-clean.rgb（原始 RGB 字节）与 sf9.json，转 PNG 与读数见 smoke-report S-F9 行。
import { writeFileSync } from 'node:fs';
import * as F from '../../../code/threejs/fluid/fluid-cpu.js';
import * as C from '../../../code/threejs/fluid/fluid-core.js';
const [ outDir ] = process.argv.slice( 2 );
const H = 1 / 60;
const bgLin = [ 0x0b, 0x0d, 0x12 ].map( ( c ) => { const v = c / 255; return v <= 0.04045 ? v / 12.92 : ( ( v + 0.055 ) / 1.055 ) ** 2.4; } );
const sm = ( a, b, x ) => { const t = Math.min( 1, Math.max( 0, ( x - a ) / ( b - a ) ) ); return t * t * ( 3 - 2 * t ); };
const report = {};
for ( const [ name, tier, advect, extra ] of [ [ 'high-cubic', 'high', 'cubic', {} ], [ 'high-linear', 'high', 'linear', {} ], [ 'med-cubic', 'med', 'cubic', {} ], [ 'high-cubic-hot', 'high', 'cubic', { combustion: { heatPerFuel: 0.7 } } ] ] ) {
	const s = new F.CpuSimCore( Object.assign( { size: [ 2.0, 2.3 ], tier, channels: 'fire', cellsPerM: { high: 54, med: 36, low: 24 }[ tier ], advect,
		statics: [ { kind: 'cup', at: [ 0, 0, 0 ], R: 0.36, height: 0.5, wall: 0.04 } ] }, extra ) );
	s.reset( 7 );
	for ( let k = 0; k < 150; k ++ ) { s.setSources( [ { at: [ 0, 0.42 ], r: [ 0.24, 0.07 ], fuel: 3, heat: 1.6, velocity: [ 0, 1.6 ], noise: 0.45 } ] ); s.step( H ); }
	const f = s.fluid, g = f.g, st = f.stateCur;
	const front = C.FLUID_TIERS[ tier ].frontWidth;
	const img = Buffer.alloc( g.sx * g.sy * 3 ), clean = Buffer.alloc( g.sx * g.sy * 3 );
	let glow = 0, cream = 0, over = 0, Tsum = 0;
	for ( let J = 0; J < g.sy; J ++ ) for ( let I = 0; I < g.sx; I ++ ) {
		const T = st[ ( J * g.sx + I ) * 4 ];
		const u = Math.min( 1, Math.max( 0, ( T - C.FIRE_GLOW ) / ( C.FIRE_TMAX - C.FIRE_GLOW ) ) );
		let e = C.fireRampCpu( u ).map( ( c ) => c * Math.max( T, 0 ) ** 1.5 );
		const pk = Math.max( ...e ); if ( pk > 3 ) e = e.map( ( c ) => c * 3 / pk );
		const w = sm( C.FIRE_GLOW, C.FIRE_GLOW + front, T );
		const lin = [ 0, 1, 2 ].map( ( c ) => bgLin[ c ] + e[ c ] * w );
		const o = ( ( g.sy - 1 - J ) * g.sx + I ) * 3;
		const srgb = C.acesFilmicSRGB( lin ), cs = C.acesFilmicSRGB( bgLin );
		for ( let c = 0; c < 3; c ++ ) { img[ o + c ] = Math.round( Math.min( 255, Math.max( 0, srgb[ c ] ) ) ); clean[ o + c ] = Math.round( cs[ c ] ); }
		if ( T > C.FIRE_GLOW ) { glow ++; Tsum += T; if ( u >= 0.9 ) cream ++; if ( T >= C.FIRE_TMAX ) over ++; }
	}
	writeFileSync( `${outDir}/${name}.rgb`, img ); writeFileSync( `${outDir}/${name}-clean.rgb`, clean );
	report[ name ] = { w: g.sx, h: g.sy, glowPx: glow, creamFrac: +( cream / Math.max( glow, 1 ) ).toFixed( 3 ), overTmaxFrac: +( over / Math.max( glow, 1 ) ).toFixed( 3 ), meanT: +( Tsum / Math.max( glow, 1 ) ).toFixed( 3 ) };
	console.log( name, JSON.stringify( report[ name ] ) );
}
writeFileSync( `${outDir}/sf9.json`, JSON.stringify( report, null, 1 ) );
