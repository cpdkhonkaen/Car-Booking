import { api, legacy } from './api.mjs';
import { meter } from './usage.mjs';
import { config } from './accounts.mjs';
import { officeMail } from './mail.mjs';

const table = '(?:bookings|vehicles|drivers)';
const column = '"[\\p{L}\\p{M}\\p{N} _]+"';
const bound = '(?:\\?|NULL|CAST\\(\\? AS (?:INTEGER|REAL)\\))';
const sourceRow = ' WHERE source_row = CAST\\(\\? AS INTEGER\\)';
const reads = [
  new RegExp('^PRAGMA table_info\\(' + table + '\\)$'),
  new RegExp('^SELECT \\* FROM ' + table + ' ORDER BY source_row$')
];
const writes = [
  new RegExp('^UPDATE ' + table + ' SET ' + column + ' = ' + bound +
    '(?:, ' + column + ' = ' + bound + ')*' + sourceRow + '$', 'u'),
  new RegExp('^DELETE FROM ' + table + sourceRow + '$'),
  new RegExp('^INSERT INTO (' + table + ') \\(source_row, ' + column + '(?:, ' + column + ')*\\)' +
    ' SELECT COALESCE\\(MAX\\(source_row\\), 1\\) \\+ 1, ' + bound + '(?:, ' + bound + ')* FROM \\1$', 'u')
];

function json(body, status) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

async function matchesSecret(header, secret) {
  if (typeof secret !== 'string' || secret.length < 32 || !/^Bearer [\x21-\x7e]{32,128}$/.test(header)) return false;
  const encoder = new TextEncoder();
  const [left, right] = await Promise.all([header.slice(7), secret].map(value =>
    crypto.subtle.digest('SHA-256', encoder.encode(value))
  ));
  const leftBytes = new Uint8Array(left);
  const rightBytes = new Uint8Array(right);
  let difference = 0;
  for (let i = 0; i < leftBytes.length; i++) difference |= leftBytes[i] ^ rightBytes[i];
  return difference === 0;
}

export default {
  async scheduled(event, env) {
    if (env.ENABLE_EXPIRY !== '1' || event.cron !== '0 1 * * *') return;
    await env.DB.batch(['app_sessions','login_limits','mail_jobs'].map(t=>env.DB.prepare('DELETE FROM '+t+' WHERE expires<?').bind(Date.now())));
    const status = await legacy(env, {action:'scheduledExpiry',options:(await config(env.DB)).notifications});
    if (!status.ok) throw Error('Expiry notification failed');
  },
  async fetch(request, env,ctx) {
    const stats=ctx&&meter(env.DB,ctx);
    try{return await handle(request,stats?{...env,DB:stats.DB}:env,ctx)}
    finally{stats?.flush()}
  }
};
async function handle(request,env,ctx){
    const path=new URL(request.url).pathname;
    if(request.method==='POST'&&env.MAIL_URL&&(path==='/mail'||path==='/mail/claim')){
      if(path==='/mail'&&!await matchesSecret(request.headers.get('Authorization')||'',env.STAGING_BRIDGE_KEY))return json({ok:false},403);
      return officeMail(request,env,path);
    }
    if (new URL(request.url).pathname === '/api') return api(request, env,ctx);
    if (request.method !== 'POST' || new URL(request.url).pathname !== '/query') {
      return json({ success: false }, 404);
    }
    if (!await matchesSecret(request.headers.get('Authorization') || '', env.STAGING_BRIDGE_KEY)) {
      return json({ success: false }, 401);
    }
    try {
      const text = await request.text();
      if (text.length > 100000) return json({ success: false }, 413);
      const payload = JSON.parse(text);
      const statements = payload?.batch || [payload];
      if (!Array.isArray(statements) || !statements.length || statements.length > 100) {
        return json({ success: false }, 400);
      }
      const patterns = env.BRIDGE_READ_ONLY === '1' ? reads : [...reads, ...writes];
      const prepared = statements.map(({ sql, params = [] }) => {
        if (typeof sql !== 'string' || sql.length > 4096 ||
            !patterns.some(pattern => pattern.test(sql)) ||
            !Array.isArray(params) || params.length > 100 ||
            params.some(value => typeof value !== 'string') ||
            (sql.match(/\?/g) || []).length !== params.length) {
          throw new TypeError('Unsupported statement');
        }
        return env.DB.prepare(sql).bind(...params);
      });
      const result = await env.DB.batch(prepared);
      return json({ success: true, result }, 200);
    } catch (error) {
      return json({ success: false }, error instanceof TypeError || error instanceof SyntaxError ? 400 : 500);
    }
}
