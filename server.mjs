import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { readDepartments } from './public/incidents.js';
import { createZukkoHandler } from './zukko.mjs';

const departments = ['./data/departments.csv', 'text/csv'];
const classifyAppeal = createZukkoHandler({
  apiKey: process.env.ZUKKO_API_KEY?.trim(),
  directory: readDepartments(await readFile(new URL(departments[0], import.meta.url), 'utf8')),
});
const assets = new Map([
  ['/', ['./public/index.html', 'text/html']],
  ['/styles.css', ['./public/styles.css', 'text/css']],
  ['/grozny-map.svg', ['./public/grozny-map.svg', 'image/svg+xml']],
  ['/departments.csv', departments],
  ['/data/departments.csv', departments],
  ['/data/holdout/appeals.csv', ['./data/holdout/appeals.csv', 'text/csv']],
  ...['app.js', 'campus.js', 'import-worker.js', 'appeals.js', 'redact.js', 'incidents.js', 'language.js', 'context.js', 'symptoms.js', 'incident-report.js', 'zukko-client.js',
    'motion.js', 'vendor/gsap.min.js', 'vendor/ScrollTrigger.min.js'].map((file) => [
    `/${file}`, [`./public/${file}`, 'text/javascript'],
  ]),
]);

const server = createServer(async (request, response) => {
  const path = request.url.split('?', 1)[0];
  if (path === '/api/appeal-classification') {
    await classifyAppeal(request, response);
    return;
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }

  const asset = assets.get(path);
  if (!asset) {
    response.writeHead(404).end();
    return;
  }

  const [file, type] = asset;
  try {
    const body = await readFile(new URL(file, import.meta.url));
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
