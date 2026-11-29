// Helyi tesztszerver: kiszolgálja a web/ mappát, és utánozza a Supabase azon két végpontját,
// amit az app használ (/auth/v1/token, /rest/v1/rpc/:fn). Csak teszthez!
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { rpc } from './helpers.mjs';

const webRoot = fileURLToPath(new URL('../web/', import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.txt': 'text/plain' };

export function startServer({ pool, port, users }) {
  // users: { 'email': { password, uid } }
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://localhost:${port}`);
    const send = (code, body, type = 'application/json') => {
      res.writeHead(code, { 'Content-Type': type });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    };
    try {
      if (req.method === 'POST' && url.pathname.startsWith('/auth/v1/')) {
        const body = JSON.parse(await readBody(req) || '{}');
        if (url.pathname === '/auth/v1/logout') return send(204, '');
        const grant = url.searchParams.get('grant_type');
        let uid, email;
        if (grant === 'password') {
          const u = users[body.email];
          if (!u || u.password !== body.password) return send(400, { error: 'invalid_grant', error_description: 'Invalid login credentials' });
          uid = u.uid; email = body.email;
        } else if (grant === 'refresh_token' && String(body.refresh_token).startsWith('r:')) {
          uid = body.refresh_token.slice(2);
          email = Object.keys(users).find((k) => users[k].uid === uid);
        } else return send(400, { error: 'invalid_grant' });
        return send(200, { access_token: `t:${uid}`, refresh_token: `r:${uid}`, expires_in: 3600, user: { email } });
      }
      if (req.method === 'POST' && url.pathname.startsWith('/rest/v1/rpc/')) {
        if (!req.headers.apikey) return send(401, { message: 'No API key found in request' });
        const fn = url.pathname.slice('/rest/v1/rpc/'.length);
        const args = JSON.parse(await readBody(req) || '{}');
        const auth = req.headers.authorization || '';
        const who = auth.startsWith('Bearer t:') ? { role: 'authenticated', uid: auth.slice(9) } : { role: 'anon' };
        try {
          const r = await rpc(pool, who, fn, args);
          return send(200, JSON.stringify(r));
        } catch (e) {
          const code = /permission denied/.test(e.message) ? 401 : 400;
          return send(code, { message: e.message, code: e.code });
        }
      }
      // statikus fájlok; a config.js a tesztszerverre mutat
      if (url.pathname === '/config.js') {
        return send(200, `window.TK_CONFIG={SUPABASE_URL:'http://localhost:${port}',SUPABASE_KEY:'test-key',OWNER_NAME:'Panni'};`, TYPES['.js']);
      }
      const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      const file = path.join(webRoot, path.normalize(rel));
      if (!file.startsWith(webRoot)) return send(403, 'no', 'text/plain');
      const data = await readFile(file);
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
      res.end(data);
    } catch (e) {
      send(e.code === 'ENOENT' ? 404 : 500, String(e.message), 'text/plain');
    }
  });
  return new Promise((ok) => server.listen(port, () => ok(server)));
}

function readBody(req) {
  return new Promise((ok, fail) => {
    let s = '';
    req.on('data', (c) => { s += c; });
    req.on('end', () => ok(s));
    req.on('error', fail);
  });
}
