import http from 'node:http';
import fs from 'node:fs';
import { makeD1 } from './d1shim.mjs';
import { handleOx } from './ox.js';
const env = { DB: makeD1(new URL('./schema.sql', import.meta.url).pathname), BOT_TOKEN: '123456:TESTTOKEN', ALLOWED_ORIGINS: 'null,http://127.0.0.1:8787' };
http.createServer(async (q, s) => {
  const chunks = []; for await (const c of q) chunks.push(c);
  if (q.method === 'GET' && q.url === '/game.html') { s.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return s.end(fs.readFileSync(new URL('./avtonomer-ua-online.html', import.meta.url))); }
  const body = Buffer.concat(chunks);
  const r = await handleOx(new Request('http://127.0.0.1:8787' + q.url, { method: q.method, headers: q.headers, body: ['GET', 'HEAD'].includes(q.method) ? undefined : body }), env);
  if (!r) { s.writeHead(404); return s.end(); }
  s.writeHead(r.status, Object.fromEntries(r.headers)); s.end(Buffer.from(await r.arrayBuffer()));
}).listen(8787, () => console.log('up'));
