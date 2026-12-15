// 气团运动学标定（FLUID-DESIGN §12.1 #27 v1.6 跑法 ②；第 4 次返修方案 B 加侧向扩散 spread，并把贵的两步并行）：只由本脚本搜参，单测只复核常数。
// 跑法（仓库根）：node source-notes/smoke/fluid/plume-fit.mjs [--write] [--workers N]
//   1. 每个 (种类, 火龄) 用 visibleAgeCpu 二分 decay.cool 得到目标可见火龄（静止无风，carry 不影响，三个 carry 共用一次）；
//   2. 每格（含前伸锁要的 carry 0 / 1 横扫）用 plumeTrace 模拟一次 CpuFluid，记下逐步 io 与热区两端；
//   3. 在 mix × spread × rise 网格上只回放 PlumeTracker（plumeSearch），取全网格最差 p90 最小的一组（不过 0.1 m 时按 v1.6 ⑤ 退路分火把 / 火盆两组）；
//   4. 量前伸锁：急停后 0.4 s 热包络前端最大前伸 ≥ 0.2 m（CpuFluid 与 PlumeTracker 各自）、相对判据扣同窗静止半宽，净前伸 carry 0 不到 0.5 档一半，三档严格递增；
//   5. 全部过且带 --write 时，把 PLUME_FIT 常数写回 code/threejs/fluid/fluid-cpu.js（注明实测定与日期）；
//      不过就不写，结果落 source-notes/smoke/fluid/plume-fit-result.json，退出码 1（设计：标定不过就停下回执，不放宽误差）。
// 1、2 两步用 worker_threads 并行（每个任务独立建场景，结果与串行逐位相同）；第 3 步在主线程。
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { availableParallelism } from 'node:os';

const here = dirname( fileURLToPath( import.meta.url ) );
const root = resolve( here, '../../..' );
const cpuPath = resolve( root, 'code/threejs/fluid/fluid-cpu.js' );
const F = await import( pathToFileURL( cpuPath ).href );

if ( ! isMainThread ) {

	parentPort.on( 'message', ( job ) => {

		if ( job.type === 'cool' ) parentPort.postMessage( { id: job.id, r: F.fitCool( job.kind, job.age, { carry: job.carry } ) } );
		else parentPort.postMessage( { id: job.id, r: F.plumeTrace( job.opts, job.script, { stationary: job.stationary } ) } );

	} );

} else {

	const write = process.argv.includes( '--write' );
	const wi = process.argv.indexOf( '--workers' );
	const nWorkers = wi > 0 ? + process.argv[ wi + 1 ] : Math.max( 1, Math.min( 22, availableParallelism() - 2 ) );
	const t0 = performance.now();
	const log = ( s ) => console.log( `[${ ( ( performance.now() - t0 ) / 1000 ).toFixed( 1 ) } s] ${s}` );
	const P90_MAX = 0.1, REACH_MIN = 0.2;

	// 简单任务池
	const workers = Array.from( { length: nWorkers }, () => new Worker( fileURLToPath( import.meta.url ) ) );
	const runAll = ( jobs ) => new Promise( ( done ) => {

		const out = new Array( jobs.length );
		let next = 0, left = jobs.length;
		const feed = ( w ) => {

			if ( next >= jobs.length ) return;
			const id = next ++;
			w.once( 'message', ( m ) => {

				out[ m.id ] = m.r;
				if ( -- left === 0 ) done( out );
				else feed( w );

			} );
			w.postMessage( Object.assign( { id }, jobs[ id ] ) );

		};

		if ( left === 0 ) done( out );
		for ( const w of workers ) feed( w );

	} );

	log( `worker ${nWorkers} 个` );
	const keys = [ ...new Set( F.PLUME_GRID.map( ( c ) => `${c.kind}|${c.age}` ) ) ];
	const coolJobs = keys.map( ( k ) => {

		const [ kind, age ] = k.split( '|' );
		return { type: 'cool', kind, age: + age, carry: 0.5 };

	} );
	const fits = await runAll( coolJobs );
	const fitOf = new Map( keys.map( ( k, i ) => [ k, fits[ i ] ] ) );
	keys.forEach( ( k, i ) => log( `cool ${k} → ${fits[ i ].cool.toFixed( 4 )}（火龄 ${fits[ i ].age.toFixed( 3 )}，火高 ${fits[ i ].height.toFixed( 3 )}）` ) );

	const cells = F.PLUME_GRID.map( ( c ) => {

		const f = fitOf.get( `${c.kind}|${c.age}` );
		return Object.assign( {}, c, { cool: f.cool, ageMeasured: f.age, height: f.height } );

	} );
	const torch25 = cells.find( ( c ) => c.kind === 'torch' && c.age === 0.25 && c.carry === 0.5 && c.script === 'sweep' );
	const traceJobs = cells.map( ( c ) => ( { type: 'trace', opts: { cool: c.cool, carry: c.carry }, script: c.script } ) )
		.concat( [ 0, 1 ].map( ( carry ) => ( { type: 'trace', opts: { cool: torch25.cool, carry }, script: 'sweep' } ) ) );
	traceJobs.push( { type: 'trace', opts: { cool: torch25.cool, carry: 0.5 }, script: 'sweep', stationary: true } );
	const traces = await runAll( traceJobs );
	for ( const w of workers ) w.terminate();
	cells.forEach( ( c, i ) => {

		c.trace = traces[ i ];

	} );
	const [ trace0, trace1, still ] = traces.slice( cells.length );
	log( `trace ${traces.length} 段` );

	const fitAll = F.plumeSearch( cells, { log } );
	let byKind = null;
	if ( fitAll.p90 > P90_MAX ) {

		byKind = {};
		for ( const kind of [ 'torch', 'brazier' ] ) byKind[ kind ] = F.plumeSearch( cells.filter( ( c ) => c.kind === kind ), { log } );

	}

	const torchPlume = byKind ? byKind.torch : fitAll;
	const plume = { mix: torchPlume.mix, rise: torchPlume.rise, spread: torchPlume.spread };
	// 2026-12-13 主会话裁定：同场景、同采样窗分别扣除静止热区半宽。保留有符号差，不截零。
	const ref = F.trackerError( still, { ...plume, hot: 0.25 } );
	const half = { cpu: ref.halfCpu, tracker: ref.halfTracker };
	const reach = {}, net = {};
	for ( const [ carry, tr ] of [ [ 0, trace0 ], [ 0.5, torch25.trace ], [ 1, trace1 ] ] ) {

		const e = F.trackerError( tr, Object.assign( { hot: 0.25 }, plume ) );
		reach[ carry ] = { cpu: e.reachCpu, tracker: e.reachTracker };
		net[ carry ] = { cpu: e.reachCpu - half.cpu, tracker: e.reachTracker - half.tracker };
		log( `毛前伸 carry ${carry}：CpuFluid ${e.reachCpu.toFixed( 4 )} m，PlumeTracker ${e.reachTracker.toFixed( 4 )} m` );

	}

	const p90ok = byKind ? byKind.torch.p90 <= P90_MAX && byKind.brazier.p90 <= P90_MAX : fitAll.p90 <= P90_MAX;
	const reachLock = {
		cpuMin: reach[ 0.5 ].cpu >= REACH_MIN, trackerMin: reach[ 0.5 ].tracker >= REACH_MIN,
		cpuHalf: net[ 0 ].cpu < 0.5 * net[ 0.5 ].cpu, trackerHalf: net[ 0 ].tracker < 0.5 * net[ 0.5 ].tracker,
		cpuIncreasing: net[ 0 ].cpu < net[ 0.5 ].cpu && net[ 0.5 ].cpu < net[ 1 ].cpu,
		trackerIncreasing: net[ 0 ].tracker < net[ 0.5 ].tracker && net[ 0.5 ].tracker < net[ 1 ].tracker
	};
	const reachOk = Object.values( reachLock ).every( Boolean );
	const date = new Date().toISOString().slice( 0, 10 );
	const strip = ( r ) => r && Object.assign( {}, r, { cells: r.cells } );
	const result = { date, p90ok, reachOk, reachLock, half, net, fitAll: strip( fitAll ), byKind, reach, wallS: ( performance.now() - t0 ) / 1000 };
	writeFileSync( resolve( here, 'plume-fit-result.json' ), JSON.stringify( result, null, '\t' ) + '\n' );
	log( `p90 ${p90ok ? '过' : '不过'}（全网格一组最差 ${fitAll.p90.toFixed( 4 )}）；前伸 ${reachOk ? '过' : '不过'} ${JSON.stringify( reachLock )}` );

	if ( p90ok && reachOk && write ) {

		const src = byKind ? null : fitAll;
		const per = ( c ) => {

			const k = byKind ? byKind[ c.kind ].cells.find( ( q ) => q.age === c.age && q.carry === c.carry && q.script === c.script ) : src.cells.find( ( q ) => q.kind === c.kind && q.age === c.age && q.carry === c.carry && q.script === c.script );
			return k.p90;

		};

		const cellsTxt = cells.map( ( c ) => `\t\t{ kind: '${c.kind}', age: ${c.age}, carry: ${c.carry}, script: '${c.script}', cool: ${+ c.cool.toFixed( 6 )}, p90: ${+ per( c ).toFixed( 5 )} }` ).join( ',\n' );
		const kinds = byKind ? `{ torch: { mix: ${byKind.torch.mix}, rise: ${byKind.torch.rise}, spread: ${byKind.torch.spread} }, brazier: { mix: ${byKind.brazier.mix}, rise: ${byKind.brazier.rise}, spread: ${byKind.brazier.spread} } }` : 'null';
		const worst = byKind ? Math.max( byKind.torch.p90, byKind.brazier.p90 ) : fitAll.p90;
		const block = `export const PLUME_FIT = Object.freeze( {\n\t// 实测定（${date}，node source-notes/smoke/fluid/plume-fit.mjs --write；最差 p90 ${worst.toFixed( 4 )} m${byKind ? '，按种类各一组' : ''}）\n\tdate: '${date}', mix: ${plume.mix}, rise: ${plume.rise}, spread: ${plume.spread}, byKind: ${kinds},\n\tcells: Object.freeze( [\n${cellsTxt}\n\t] )\n} );`;
		const s = readFileSync( cpuPath, 'utf8' );
		const a = s.indexOf( 'export const PLUME_FIT = Object.freeze( {' );
		const b = s.indexOf( '} );', s.indexOf( 'cells: Object.freeze( [', a ) ) + 4;
		writeFileSync( cpuPath, s.slice( 0, a ) + block + s.slice( b ) );
		log( '已写回 PLUME_FIT' );

	}

	process.exit( p90ok && reachOk ? 0 : 1 );

}
