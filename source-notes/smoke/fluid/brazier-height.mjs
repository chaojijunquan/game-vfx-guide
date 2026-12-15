// 火盆静止火高扫描（FLUID-DESIGN §14.1 升级顺序第 0 步、v1.6 复审 P1「先定场景火高再标定」）：
// 每组 jet × 浮力用 visibleAgeCpu 二分 decay.cool 到可见火龄 0.30 s，记静止火高（目标 0.65–0.90 m）。
// 跑法（仓库根）：node source-notes/smoke/fluid/brazier-height.mjs --jet 0.6,0.9 --buoy 3.2,4,5,6 --out <json>
import { writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname( fileURLToPath( import.meta.url ) );
const F = await import( pathToFileURL( resolve( here, '../../../code/threejs/fluid/fluid-cpu.js' ) ).href );
const arg = ( k, d ) => {

	const i = process.argv.indexOf( k );
	return i > 0 ? process.argv[ i + 1 ] : d;

};

const jets = arg( '--jet', '0.6,0.9,1.2,1.6' ).split( ',' ).map( Number );
const buoys = arg( '--buoy', '3.2,4,5,6' ).split( ',' ).map( Number );
const out = arg( '--out', resolve( here, 'brazier-height.json' ) );
const age = Number( arg( '--age', '0.30' ) );
const rows = [];
const t0 = performance.now();
for ( const jet of jets ) for ( const buoyancy of buoys ) {

	const f = F.fitCool( 'brazier', age, { jet, buoyancy } );
	const row = { jet, buoyancy, cool: f.cool, age: f.age, height: f.height, wallS: ( performance.now() - t0 ) / 1000 };
	rows.push( row );
	console.log( JSON.stringify( row ) );
	writeFileSync( out, JSON.stringify( rows, null, '\t' ) + '\n' );

}
