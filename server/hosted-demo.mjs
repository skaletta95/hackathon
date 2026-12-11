import { createServer } from 'node:http';
import { createZukkoHandler } from '../zukko.mjs';

// Keep the existing GitHub Pages demo available until the hosted database is configured.
export function createHostedDemoServer(directory) {
  const apiKey = process.env.ZUKKO_API_KEY?.trim();
  const publicOrigin = process.env.UNIPULSE_WEB_ORIGIN || 'https://skaletta95.github.io';
  const classify = createZukkoHandler({ apiKey, publicOrigin, directory });
  return createServer(async (request, response) => {
    const path = request.url.split('?', 1)[0];
    if (path === '/healthz' && request.method === 'GET') {
      const body = JSON.stringify({ app: 'unipulse', mode: 'demo' });
      response.writeHead(apiKey ? 200 : 503, {
        'Cache-Control': 'no-store', 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body),
      }).end(body);
    } else if (path === '/api/appeal-classification') {
      await classify(request, response);
    } else {
      response.writeHead(404, { 'Content-Length': 0 }).end();
    }
  });
}
