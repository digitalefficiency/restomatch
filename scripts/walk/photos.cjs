// A stand-in for the photo storage, on this machine only: keeps what is uploaded in out/photos and gives it back.
const http = require('http'),
  fs = require('fs'),
  path = require('path');
const D = path.join(require('./lib.cjs').S, 'photos');
fs.mkdirSync(D, { recursive: true });
const safe = (p) => path.join(D, encodeURIComponent(decodeURIComponent(p)));
let delay = 0;
const h = (req, res) => {
  const u = new URL(req.url, 'https://x');
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () =>
    setTimeout(() => {
      const body = Buffer.concat(chunks);
      const json = (s, o) => {
        res.writeHead(s, {
          'content-type': 'application/json',
          'access-control-allow-origin': '*',
        });
        res.end(JSON.stringify(o));
      };
      console.log(req.method, u.pathname.slice(0, 140), body.length);
      let m;
      if (u.pathname === '/delay') {
        delay = Number(u.searchParams.get('ms') || 0);
        return json(200, { delay });
      }
      if (u.pathname.startsWith('/rest/')) return json(201, []);
      if ((m = /^\/storage\/v1\/object\/sign\/([^?]+)$/.exec(u.pathname)) && req.method === 'POST')
        return fs.existsSync(safe(m[1]))
          ? json(200, { signedURL: `/object/sign/${m[1]}?token=local` })
          : json(404, { statusCode: '404', error: 'not_found', message: 'Object not found' });
      if (
        (m = /^\/storage\/v1\/object\/(?:sign\/|authenticated\/|public\/|info\/)?(.+)$/.exec(
          u.pathname,
        )) &&
        req.method === 'GET'
      ) {
        const f = safe(m[1]);
        if (!fs.existsSync(f))
          return json(404, { statusCode: '404', error: 'not_found', message: 'Object not found' });
        res.writeHead(200, {
          'content-type': fs.existsSync(f + '.type')
            ? fs.readFileSync(f + '.type', 'utf8')
            : 'application/octet-stream',
        });
        return fs.createReadStream(f).pipe(res);
      }
      if (
        (m = /^\/storage\/v1\/object\/(.+)$/.exec(u.pathname)) &&
        (req.method === 'POST' || req.method === 'PUT')
      ) {
        const f = safe(m[1]);
        if (fs.existsSync(f) && req.headers['x-upsert'] !== 'true')
          return json(409, {
            statusCode: '409',
            error: 'Duplicate',
            message: 'The resource already exists',
          });
        let b = body,
          type = req.headers['content-type'] || '';
        if (type.startsWith('multipart/')) {
          const bd = Buffer.from('--' + /boundary=(.+)$/.exec(type)[1]);
          let i = body.indexOf(bd),
            best = null;
          while (i >= 0) {
            const j = body.indexOf(bd, i + bd.length);
            if (j < 0) break;
            const part = body.subarray(i + bd.length + 2, j - 2);
            const k = part.indexOf('\r\n\r\n');
            const head = part.subarray(0, k).toString();
            const data = part.subarray(k + 4);
            if (!best || data.length > best.data.length) best = { head, data };
            i = j;
          }
          b = best.data;
          type = /content-type:\s*(.+)/i.exec(best.head)?.[1]?.trim() || 'image/jpeg';
        }
        fs.writeFileSync(f, b);
        fs.writeFileSync(f + '.type', type);
        return json(200, { Id: 'local', Key: m[1] });
      }
      if (req.method === 'DELETE') return json(200, []);
      json(404, { message: 'nope' });
    }, delay),
  );
};
http.createServer(h).listen(3399, '127.0.0.1', () => console.log('photo storage on 3399'));
