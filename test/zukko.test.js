import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import test from 'node:test';
import { decodeCsv, importAppeals, readRecords } from '../public/appeals.js';
import { exportClassifiedAppeals } from '../public/incident-report.js';
import { readDepartments } from '../public/incidents.js';
import { describeAppeal } from '../public/language.js';
import { createZukkoHandler } from '../zukko.mjs';

test('Zukko получает каждую принятую строку, а повтор отправляет только ошибки', async (t) => {
  const [csv, directoryCsv] = await Promise.all([
    readFile(new URL('../data/holdout/appeals.csv', import.meta.url)),
    readFile(new URL('../data/departments.csv', import.meta.url), 'utf8'),
  ]);
  const expected = importAppeals(decodeCsv(csv));
  const knownTexts = new Map(expected.appeals.map((appeal) => [appeal.text, appeal]));
  const failingText = expected.appeals.find(({ id }) => id === 'H043').text;
  const indirectText = 'В 305-м с телефона всё летает, а через универскую сеть даже простая страничка висит.';
  const texts = [];
  const requests = [];
  const handler = createZukkoHandler({
    apiKey: 'fixture-key',
    directory: readDepartments(directoryCsv),
    async fetcher(url, options) {
      requests.push({ url, options });
      const { messages } = JSON.parse(options.body);
      const text = messages[1].content;
      texts.push(text);
      if (text === failingText && texts.filter((value) => value === text).length === 1) {
        return new Response(null, { status: 429 });
      }
      const { category, symptom, excerpt, serviceNamed = false, otherServicesWork = false } = knownTexts.has(text)
        ? describeAppeal(knownTexts.get(text))
        : { category: 'network', symptom: { id: 'network:access' }, excerpt: indirectText };
      return Response.json({
        choices: [{ message: { content: JSON.stringify({ category, symptomId: symptom?.id ?? null, excerpt, serviceNamed, otherServicesWork }) } }],
      });
    },
  });
  const server = createServer((request, response) => {
    if (request.url === '/api/appeal-classification') return handler(request, response);
    response.writeHead(200).end(directoryCsv);
  });
  server.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url, options) =>
    realFetch(new URL(url.pathname.endsWith('/departments.csv') ? '/departments.csv' : '/api/appeal-classification', base), options));

  const updates = [];
  let importFile;
  globalThis.self = {
    addEventListener(event, callback) {
      assert.equal(event, 'message');
      importFile = callback;
    },
    postMessage(update) {
      updates.push(structuredClone(update));
    },
  };
  t.after(() => { delete globalThis.self; });
  await import('../public/import-worker.js');
  await importFile({ data: new File([csv], 'holdout.csv') });
  const first = updates.at(-1);
  assert.equal(first.type, 'complete');
  assert.deepEqual(first.zukko, { classified: 47, failed: 1 });
  assert.equal(first.rejected.length, 5);
  assert.deepEqual(texts.toSorted(), expected.appeals.map(({ text }) => text).toSorted());
  assert.equal(updates.filter(({ type }) => type === 'classifying').at(-1).completed, 48);
  assert.ok(requests.every(({ url, options }) => url === 'https://api.zukko.pro/v1/chat/completions'
    && options.headers.Authorization === 'Bearer fixture-key'));
  const failed = first.analysis.assessments.find(({ id }) => id === 'H043');
  assert.equal(failed.category, 'classification_error');
  assert.equal(failed.groupId, null);
  assert.match(failed.classificationError, /ограничил/u);

  await importFile({ data: 'retry-zukko' });
  const { appeals, analysis, zukko } = updates.at(-1);
  assert.deepEqual(zukko, { classified: 48, failed: 0 });
  assert.equal(texts.length, 49);
  assert.equal(texts.at(-1), failingText);
  const assessments = new Map(analysis.assessments.map((assessment) => [assessment.id, assessment]));
  assert.equal(analysis.groups.length, 13);
  assert.equal(assessments.get('H001').groupId, assessments.get('H003').groupId);
  assert.notEqual(assessments.get('H003').groupId, assessments.get('H006').groupId);
  assert.equal(assessments.get('H040').candidates.length, 2);
  assert.equal(assessments.get('H045').category, 'unknown');
  const [header, ...rows] = [...readRecords(exportClassifiedAppeals(appeals, assessments).replace(/^\uFEFF/u, ''))].map(({ fields }) => fields);
  assert.ok(header.includes('group_id'));
  assert.deepEqual(rows.map(([id]) => id), appeals.map(({ id }) => id));

  assert.equal(describeAppeal({ text: indirectText }).category, 'unknown');
  const sample = `id,date,text,building,room\nS1,2026-12-07,"${indirectText} Contact: test@example.test",1,305`;
  await importFile({ data: new File([sample], 'indirect.csv') });
  const indirect = updates.at(-1);
  assert.deepEqual(indirect.zukko, { classified: 1, failed: 0 });
  assert.equal(indirect.analysis.assessments[0].category, 'network');
  assert.equal(indirect.analysis.assessments[0].excerpt, indirectText);
  assert.ok(!texts.at(-1).includes('test@example.test'));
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
