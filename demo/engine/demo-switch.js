// demo-switch.js —— 实验室示范列表换页时的查询串。纯函数，不碰 DOM / three。
// 只保留跨示范通用的开关；时刻、机位、种子和上一则示范的专属参数一律丢掉。

const KEEP = [ 'forceWebGL', 'backend', 'tier', 'reduced', 'hitfeel', 'bg', 'meter', 'hud' ];

export function buildDemoSwitchSearch( currentSearch, fxId ) {

	const raw = currentSearch == null ? '' : String( currentSearch );
	const params = new URLSearchParams( raw.startsWith( '?' ) ? raw.slice( 1 ) : raw );
	const out = new URLSearchParams();
	out.set( 'fx', String( fxId ).trim().toUpperCase() );
	for ( const key of KEEP ) {

		const value = params.get( key );
		if ( value != null && value !== '' ) out.set( key, value );

	}

	return '?' + out.toString();

}
