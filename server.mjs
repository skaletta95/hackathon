import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { importAppeals } from './public/appeals.js';
import { departmentQueues, readDepartments } from './public/incidents.js';
import { routePendingTasks } from './public/workflow.js';
import { seedDemoUsers } from './server/accounts.mjs';
import { createApi } from './server/api.mjs';
import { createImportAnalysis } from './server/import-analysis.mjs';
import { openStorage } from './server/storage.mjs';
import { createZukkoAnalyzer } from './server/zukko.mjs';

const departments = ['./data/departments.csv', 'text/csv'];
const assets = new Map([
  ['/', ['./public/index.html', 'text/html']],
  ['/styles.css', ['./public/styles.css', 'text/css']],
  ['/grozny-map.svg', ['./public/grozny-map.svg', 'image/svg+xml']],
  ['/departments.csv', departments],
  ['/data/departments.csv', departments],
  ['/data/holdout/appeals.csv', ['./data/holdout/appeals.csv', 'text/csv']],
  ...['app.js', 'campus.js', 'import-worker.js', 'appeals.js', 'redact.js', 'incidents.js', 'language.js', 'context.js', 'symptoms.js', 'incident-report.js',
    'motion.js', 'workflow.js', 'workspaces.js', 'csv-import.js', 'vendor/gsap.min.js', 'vendor/ScrollTrigger.min.js'].map((file) => [
    `/${file}`, [`./public/${file}`, 'text/javascript'],
  ]),
]);

export async function createUniPulseServer({ demo = false, storage: suppliedStorage, allowedOrigin = process.env.UNIPULSE_ORIGIN, zukko } = {}) {
  const demoPath = process.env.UNIPULSE_DEMO_DB || '.unipulse/demo.sqlite';
  if (demo && (allowedOrigin || (!suppliedStorage && resolve(demoPath) === resolve(process.env.UNIPULSE_DB || '.unipulse/live.sqlite')))) {
    throw new Error('Для демонстрации используйте локальный адрес и отдельную базу.');
  }
  const directory = readDepartments(await readFile(new URL(departments[0], import.meta.url), 'utf8'));
  const queues = departmentQueues(directory);
  const demoAppeals = demo ? importAppeals(await readFile(new URL('./data/holdout/appeals.csv', import.meta.url), 'utf8')).appeals : null;
  const storage = suppliedStorage ?? openStorage(demo ? demoPath : undefined);
  if (demo) seedDemoUsers(storage, queues);
  const analyzer = createZukkoAnalyzer(directory, zukko);
  const importAnalysis = createImportAnalysis(storage, analyzer, directory, queues);
  storage.update((state) => {
    const queued = importAnalysis.enqueue(state);
    return routePendingTasks(state, directory, queues) || queued ? true : null;
  });
  const api = createApi({ storage, directory, queues, demoAppeals, allowedOrigin, analyzer, importAnalysis });
  const server = createServer(async (request, response) => {
    const path = request.url.split('?', 1)[0];
    if (path.startsWith('/api/')) return api(request, response, path);
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { Allow: 'GET, HEAD', 'Content-Length': 0 }).end();
      return;
    }
    const asset = assets.get(path);
    if (!asset) {
      response.writeHead(404, { 'Content-Length': 0 }).end();
      return;
    }
    const [file, type] = asset;
    try {
      const body = await readFile(new URL(file, import.meta.url));
      response.writeHead(200, {
        'Content-Type': `${type}; charset=utf-8`,
        'Content-Length': body.length,
        'Cache-Control': 'no-cache',
        'Content-Security-Policy': "default-src 'self'; base-uri 'none'; object-src 'none'; form-action 'none'; frame-ancestors 'none'",
        'X-Content-Type-Options': 'nosniff',
      });
      response.end(request.method === 'HEAD' ? undefined : body);
    } catch {
      response.writeHead(500, { 'Content-Length': 0 }).end();
    }
  });
  server.once('listening', importAnalysis.kick);
  server.on('close', () => {
    importAnalysis.stop();
    if (!suppliedStorage) storage.close();
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const demo = process.argv.includes('--demo');
  const host = process.env.UNIPULSE_HOST || '127.0.0.1';
  if (!['127.0.0.1', '::1'].includes(host) && (demo || !process.env.UNIPULSE_ORIGIN)) {
    throw new Error('Для сетевого доступа запустите UniPulse с рабочими учётными записями и задайте UNIPULSE_ORIGIN.');
  }
  const server = await createUniPulseServer({ demo });
  server.listen(Number(process.env.PORT ?? 3000), host, () => {
    console.log(`UniPulse: ${process.env.UNIPULSE_ORIGIN || `http://${host === '::1' ? '[::1]' : host}:${server.address().port}`}`);
    if (demo) console.log('Деморежим. Логины: student, student-2, dispatcher, service-telecom, service-academic_office, service-library, service-facilities. Пароль: unipulse-demo-2026.');
  });
}
