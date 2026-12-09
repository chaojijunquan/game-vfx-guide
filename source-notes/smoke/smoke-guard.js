// 冒烟页公用的错误捕获与结果输出（经典脚本，放在 importmap 之前加载，模块加载失败也能记下来）。
// 每页 <html data-smoke-id="Sxx">；结果写进 <pre id="result">，并打一行 console.log('[SMOKE Sxx] ' + JSON)。
// 页面里可设 window.__smoke.phase = '<标签>'：之后捕获的错误都带上这个标签，供「预期报错」的用例自己区分。
( function () {

	const id = document.documentElement.dataset.smokeId || 'S??';
	const errors = [];
	const warnings = [];
	const state = { id, errors, warnings, phase: '', done: false, t0: performance.now() };
	window.__smoke = state;

	const fmt = ( v ) => {

		if ( v instanceof Error ) return ( v.stack || v.message || String( v ) ).slice( 0, 600 );
		if ( typeof v === 'object' ) {

			try { return JSON.stringify( v ).slice( 0, 300 ); } catch ( e ) { return String( v ); }

		}

		return String( v );

	};

	const push = ( list, text ) => list.push( ( state.phase ? '[' + state.phase + '] ' : '' ) + text );

	window.addEventListener( 'error', ( e ) => {

		if ( e.target && e.target !== window && ( e.target.src || e.target.href ) ) {

			push( errors, 'resource error: ' + ( e.target.src || e.target.href ) );

		} else {

			push( errors, 'onerror: ' + ( e.error ? fmt( e.error ) : e.message ) );

		}

	}, true );

	window.addEventListener( 'unhandledrejection', ( e ) => push( errors, 'unhandledrejection: ' + fmt( e.reason ) ) );

	const origError = console.error.bind( console );
	const origWarn = console.warn.bind( console );
	console.error = ( ...a ) => { push( errors, 'console.error: ' + a.map( fmt ).join( ' ' ).slice( 0, 800 ) ); origError( ...a ); };
	console.warn = ( ...a ) => { push( warnings, a.map( fmt ).join( ' ' ).slice( 0, 300 ) ); origWarn( ...a ); };

	window.__smokeReport = function ( r ) {

		if ( state.done ) return;
		state.done = true;
		const result = {
			id,
			backend: r.backend || 'unknown',
			pass: r.pass === true ? true : ( r.pass === null ? null : false ),
			details: Object.assign( { elapsedMs: Math.round( performance.now() - state.t0 ), warnings: warnings.slice( 0, 20 ) }, r.details || {} ),
			errors: errors.slice()
		};
		const text = JSON.stringify( result );
		const pre = document.getElementById( 'result' );
		if ( pre ) pre.textContent = JSON.stringify( result, null, 2 );
		document.title = '[' + ( result.pass === true ? 'PASS' : result.pass === null ? 'INFO' : 'FAIL' ) + '] ' + document.title;
		console.log( '[SMOKE ' + id + '] ' + text );

	};

	const timeoutMs = Number( new URLSearchParams( location.search ).get( 'timeout' ) || 45000 );
	setTimeout( () => {

		if ( ! state.done ) window.__smokeReport( { backend: 'unknown', pass: false, details: { reason: 'watchdog: module did not report within ' + timeoutMs + ' ms' } } );

	}, timeoutMs );

} )();
