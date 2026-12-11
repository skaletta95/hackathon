import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import test from 'node:test';
import { decodeCsv, importAppeals, readRecords } from '../public/appeals.js';
import { exportClassifiedAppeals } from '../public/incident-report.js';
import { findIncidents, readDepartments } from '../public/incidents.js';
import { describeAppeal } from '../public/language.js';
import { createUniPulseServer } from '../server.mjs';
import { openStorage } from '../server/storage.mjs';
import { createZukkoHandler } from '../zukko.mjs';

test('сервер отправляет все принятые строки в Zukko и повторяет только ошибки', async (t) => {
  const csv = decodeCsv(await readFile(new URL('../data/holdout/appeals.csv', import.meta.url)));
  const expected = importAppeals(csv);
  const known = new Map(expected.appeals.map((appeal) => [appeal.text, appeal]));
  const failingText = expected.appeals.find(({ id }) => id === 'H043').text;
  const texts = [];
  let online = false;
  const storage = openStorage(':memory:');
  const server = await createUniPulseServer({ demo: true, storage, zukko: {
    apiKey: 'fixture-key',
    async send(url, options) {
      assert.equal(url, 'https://api.zukko.pro/v1/chat/completions');
      assert.equal(options.headers.Authorization, 'Bearer fixture-key');
      const { messages } = JSON.parse(options.body);
      const { appeal, appeals } = JSON.parse(messages[1].content);
      function classify(text) {
        texts.push(text);
        const { category, symptom } = describeAppeal(known.get(text));
        return { category, symptomId: symptom?.id ?? null, evidence: text.slice(0, 120), needsReview: !symptom };
      }
      if (!online && appeal === failingText) {
        texts.push(appeal);
        return new Response(null, { status: 429 });
      }
      const result = appeals ? {
        results: appeals.map(({ index, appeal: text }) => ({
          index, ...classify(text), ...(!online && text === failingText && { category: 'invalid' }),
        })),
      } : classify(appeal);
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(result) } }] });
    },
  } });
  server.listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    storage.close();
  });
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const headers = { 'Content-Type': 'application/json', Origin: origin };
  const post = (path, body) => fetch(origin + '/api/' + path, { method: 'POST', headers, body: JSON.stringify(body) });
  const session = await post('login', { login: 'dispatcher', password: 'unipulse-demo-2026' });
  assert.equal(session.status, 200);
  headers.Cookie = session.headers.get('set-cookie').split(';')[0];
  const uploaded = await post('actions', { action: 'import', csv });
  assert.equal(uploaded.status, 200);
  assert.equal((await uploaded.json()).result.ready.length, expected.appeals.length);
  assert.equal(expected.rejected.length, 5);
  async function settled() {
    for (let attempt = 0; attempt < 150; attempt++) {
      const current = storage.read();
      if (current.importedAppeals.every(({ zukko }) => zukko?.status !== 'pending')) return current;
      await delay(10);
    }
    assert.fail('Импорт остался в очереди.');
  }
  const first = await settled();
  const failed = first.importedAppeals.filter(({ zukko }) => zukko.status === 'unavailable');
  assert.deepEqual(failed.map(({ id }) => id), ['H043']);
  assert.deepEqual([...new Set(texts)].toSorted(), [...known.keys()].toSorted());
  const previousCalls = texts.length;
  online = true;
  const retried = await post('actions', { action: 'retryImportAnalysis' });
  assert.equal((await retried.json()).result.queued, 1);
  const ready = await settled();
  assert.ok(ready.importedAppeals.every(({ zukko }) => zukko.status !== 'unavailable'));
  assert.deepEqual(texts.slice(previousCalls), [failingText]);
  const analysis = findIncidents(ready.importedAppeals, readDepartments(await readFile(new URL('../data/departments.csv', import.meta.url), 'utf8')));
  const byId = new Map(analysis.assessments.map((assessment) => [assessment.id, assessment]));
  const [header, ...rows] = [...readRecords(exportClassifiedAppeals(ready.importedAppeals, byId).replace(/^\uFEFF/u, ''))].map(({ fields }) => fields);
  assert.ok(header.includes('group_id'));
  assert.deepEqual(rows.map(([id]) => id), ready.importedAppeals.map(({ id }) => id));
});

test('публичный API обслуживает только настроенный браузерный origin и оставляет ключ на сервере', async (t) => {
  const publicOrigin = 'https://skaletta95.github.io';
  const apiKey = 'fixture-server-secret';
  let upstreamCalls = 0;
  const handler = createZukkoHandler({
    apiKey,
    publicOrigin,
    directory: new Map([['network', { categoryName: 'Интернет и Wi-Fi' }]]),
    async fetcher(_url, { headers }) {
      upstreamCalls += 1;
      assert.equal(headers.Authorization, `Bearer ${apiKey}`);
      return Response.json({ choices: [{ message: { content: JSON.stringify({
        category: 'network', symptomId: 'network:access', excerpt: 'Пропал Wi-Fi.', serviceNamed: false, otherServicesWork: false,
      }) } }] });
    },
  });
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, 'listening');
  const endpoint = `http://127.0.0.1:${server.address().port}/api/appeal-classification`;
  const preflight = await fetch(endpoint, { method: 'OPTIONS', headers: {
    Origin: publicOrigin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type',
  } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), publicOrigin);
  assert.equal(preflight.headers.get('access-control-allow-headers'), 'Content-Type');

  const status = await fetch(endpoint, { headers: { Origin: publicOrigin } });
  assert.deepEqual(await status.json(), { enabled: true });
  const body = JSON.stringify({ text: 'Пропал Wi-Fi.' });
  const headers = { 'Content-Type': 'application/json' };
  for (const origin of [undefined, 'https://example.test']) {
    const response = await fetch(endpoint, { method: 'POST', headers: origin ? { ...headers, Origin: origin } : headers, body });
    assert.equal(response.status, 403);
    assert.equal(response.headers.get('access-control-allow-origin'), null);
    await response.body.cancel();
  }
  assert.equal(upstreamCalls, 0);

  const classified = await fetch(endpoint, { method: 'POST', headers: { ...headers, Origin: publicOrigin }, body });
  assert.equal(classified.status, 200);
  assert.equal(classified.headers.get('access-control-allow-origin'), publicOrigin);
  const classification = await classified.text();
  assert.equal(JSON.parse(classification).category, 'network');
  assert.ok(!classification.includes(apiKey));
  assert.equal(upstreamCalls, 1);
});

test('пакет отправляет каждое обращение в Zukko и сопоставляет ответы по индексу', async (t) => {
  const texts = ['Пропал Wi-Fi.', 'Не работает расписание.', 'Телефон +7 900 123-45-67.'];
  let upstreamCalls = 0;
  const handler = createZukkoHandler({
    apiKey: 'fixture-key',
    directory: new Map([['network', { categoryName: 'Интернет и Wi-Fi' }]]),
    async fetcher(_url, { body }) {
      upstreamCalls += 1;
      if (upstreamCalls === 2) return Response.json({ choices: [{ finish_reason: 'length' }] });
      const { messages, response_format } = JSON.parse(body);
      assert.deepEqual(JSON.parse(messages[1].content), [
        { index: 0, text: texts[0] },
        { index: 1, text: texts[1] },
        { index: 2, text: 'Телефон [скрыто].' },
      ]);
      assert.equal(response_format.json_schema.schema.properties.results.type, 'array');
      return Response.json({ choices: [{ message: { content: JSON.stringify({ results: [
        { index: 2, category: 'unknown', symptomId: null, excerpt: 'Телефон [скрыто].', serviceNamed: false, otherServicesWork: false },
        { index: 1, category: 'unsupported', symptomId: null, excerpt: texts[1], serviceNamed: false, otherServicesWork: false },
        { index: 0, category: 'network', symptomId: 'network:access', excerpt: texts[0], serviceNamed: false, otherServicesWork: false },
      ] }) } }] });
    },
  });
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, 'listening');
  const endpoint = `http://127.0.0.1:${server.address().port}/api/appeal-classification`;
  const request = {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ texts }),
  };
  const response = await fetch(endpoint, request);
  assert.equal(response.status, 200);
  const { results } = await response.json();
  assert.equal(upstreamCalls, 1);
  assert.equal(results.length, texts.length);
  assert.equal(results[0].classification.category, 'network');
  assert.match(results[1].error, /корректный ответ/u);
  assert.equal(results[2].classification.category, 'unknown');
  const truncated = await fetch(endpoint, request);
  assert.equal(truncated.status, 502);
  assert.equal((await truncated.json()).code, 'invalid_classification');
});
