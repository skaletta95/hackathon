import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/styles.css', ['styles.css', 'text/css']],
  ...['app.js', 'import-worker.js', 'appeals.js', 'redact.js'].map((file) => [
    `/${file}`, [file, 'text/javascript'],
  ]),
]);

const server = createServer(async (request, response) => {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }

  const asset = assets.get(request.url.split('?', 1)[0]);
  if (!asset) {
    response.writeHead(404).end();
    return;
  }

  const [file, type] = asset;
  try {
    const body = await readFile(new URL(`./public/${file}`, import.meta.url));
    response.writeHead(200, {
      'Content-Type': `${type}; charset=utf-8`,
      'Content-Length': body.length,
      'Content-Security-Policy': "default-src 'self'; base-uri 'none'; object-src 'none'; form-action 'none'",
      'X-Content-Type-Options': 'nosniff',
    });
    response.end(request.method === 'HEAD' ? undefined : body);
  } catch {
    response.writeHead(500).end();
  }
});

const port = Number(process.env.PORT ?? 3000);
server.listen(port, '127.0.0.1', () => {
  console.log(`UniPulse: http://127.0.0.1:${server.address().port}`);
});
