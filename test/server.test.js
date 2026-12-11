import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { createUniPulseServer } from '../server.mjs';
import { hashPassword } from '../server/accounts.mjs';
import { openStorage } from '../server/storage.mjs';

const password = 'integration-example-password';

async function fixture(t, zukko = { apiKey: '' }) {
  const directory = await mkdtemp(join(tmpdir(), 'unipulse-test-'));
  const path = join(directory, 'workflow.sqlite');
  const storage = openStorage(path);
  const credential = hashPassword(password);
  for (const [login, role, departmentId] of [['anna', 'student'], ['boris', 'student'], ['desk', 'dispatcher'],
    ['tech', 'service', 'telecom'], ['facilities', 'service', 'facilities']]) {
    storage.insertUser({ login, role, departmentId, credential });
  }
  const server = await createUniPulseServer({ storage, zukko });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    storage.close();
    await rm(directory, { recursive: true, force: true });
  });

  function client() {
    let cookie;
    return async (path, body, requestOrigin = origin) => {
      const request = body === undefined ? { headers: {} } : {
        method: 'POST', headers: { 'Content-Type': 'application/json', Origin: requestOrigin }, body: JSON.stringify(body),
      };
      if (cookie) request.headers.Cookie = cookie;
      const response = await fetch(`${origin}/api/${path}`, request);
      const setCookie = response.headers.get('set-cookie');
      if (setCookie) cookie = setCookie.split(';')[0];
      return { status: response.status, data: await response.json(), setCookie };
    };
  }

  async function login(name) {
    const request = client();
    const response = await request('login', { login: name, password });
    assert.equal(response.status, 200);
    assert.match(response.setCookie, /HttpOnly; SameSite=Strict/u);
    assert.ok(!JSON.stringify(response.data).includes('credential'));
    return request;
  }
  return { client, login, path };
}

test('сервер изолирует студенческие обращения и задачи отделов между сеансами', async (t) => {
  const { client, login } = await fixture(t);
  assert.equal((await client()('workspace')).status, 401);
  assert.equal((await client()('login', { login: 'desk', password: 'wrong-password' })).status, 401);
  assert.equal((await client()('login', { login: 'desk', password }, 'https://other.example')).status, 403);
  const [anna, boris, dispatcher, tech, facilities] = await Promise.all(['anna', 'boris', 'desk', 'tech', 'facilities'].map(login));
  const submit = (description) => ({ action: 'submit', description, building: '3' });
  const first = (await anna('actions', submit('В аудитории 305 пропал Wi-Fi. Сеть не видна.'))).data.result;
  const second = (await boris('actions', submit('В аудитории 305 подключено без доступа к интернету.'))).data.result;
  assert.equal(first.assigned, true);
  assert.equal(second.assigned, true);
  const a = (await anna('workspace')).data;
  assert.deepEqual(a.appeals.map(({ id }) => id), [first.id]);
  assert.equal(a.tasks.length, 1);
  assert.deepEqual(a.tasks[0].appealIds, [first.id]);
  assert.equal(a.tasks[0].sources, undefined);
  const service = (await tech('workspace')).data;
  assert.equal(service.tasks.length, 1);
  assert.deepEqual(service.tasks[0].appealIds, [first.id, second.id]);
  assert.equal(service.tasks[0].sources[0].ownerId, undefined);
  assert.deepEqual((await facilities('workspace')).data.tasks, []);
  assert.equal((await facilities('actions', { action: 'updateTask', id: service.tasks[0].id, departmentId: 'telecom', status: 'resolved' })).status, 409);
  assert.equal((await tech('actions', { action: 'updateTask', id: service.tasks[0].id, status: 'resolved', result: 'Работу сети восстановили.' })).status, 200);
  assert.equal((await boris('workspace')).data.tasks[0].result, 'Работу сети восстановили.');

  const uncertain = (await anna('actions', submit('Помогите'))).data.result;
  const ask = { action: 'ask', id: uncertain.id, question: 'Уточните, что произошло.' };
  assert.equal((await anna('actions', { ...ask, role: 'dispatcher' })).status, 403);
  assert.ok((await dispatcher('workspace')).data.suggestions.some(({ appealIds }) => appealIds.includes(uncertain.id)));
  assert.equal((await dispatcher('actions', ask)).status, 200);
  const reply = { action: 'reply', id: uncertain.id, questionNumber: 1, answer: 'Не работает проектор.' };
  assert.equal((await boris('actions', reply)).status, 409);
  assert.equal((await anna('actions', reply)).status, 200);
  assert.equal((await anna('logout', {})).status, 200);
  assert.equal((await anna('workspace')).status, 401);
});

test('импорт и перенос принадлежат диспетчеру, база сохраняется при повторном открытии', async (t) => {
  const { login, path } = await fixture(t);
  const desk = await login('desk');
  const student = await login('boris');
  const csv = 'id,date,text,building,room\nC1,2026-12-10,Пропал Wi-Fi,3,305\nC2,2026-12-10,"Wi-Fi не ловит, беспроводная сеть исчезла.",3,305';
  assert.equal((await student('actions', { action: 'import', csv })).status, 403);
  assert.equal((await desk('actions', { action: 'import', csv })).data.result.ready.length, 2);
  assert.equal((await desk('actions', { action: 'import', csv })).data.result.duplicates.length, 2);
  assert.equal((await desk('actions', { action: 'createIncidentTask', source: 'imports', appealIds: ['C1', 'fake'] })).status, 409);
  assert.equal((await desk('actions', { action: 'createIncidentTask', source: 'imports', appealIds: ['C1', 'C2'] })).status, 200);

  const previous = { id: 'UP-001', text: 'Не открывается UComplex', building: '', room: '', date: '2026-12-10' };
  const legacy = { appeals: [previous], tasks: [{ id: 'T-001', status: 'assigned', departmentId: 'digital_services',
    title: 'Не открывается UComplex', appealIds: [previous.id], sources: [previous] }] };
  assert.equal((await desk('actions', { action: 'migrate', owner: 'desk', legacy })).status, 400);
  assert.equal((await desk('actions', { action: 'migrate', owner: 'boris', legacy })).status, 200);
  assert.equal((await desk('actions', { action: 'migrate', owner: 'boris', legacy })).status, 400);
  const studentView = (await student('workspace')).data;
  assert.equal(studentView.appeals.length, 1);
  assert.equal(studentView.tasks[0].departmentId, 'telecom');
  assert.equal(studentView.importedAppeals, undefined);
  const reopened = openStorage(path);
  try {
    const data = reopened.read();
    assert.equal(data.importedAppeals.length, 2);
    assert.equal(data.tasks.length, 2);
    assert.equal(data.appeals[0].ownerId, 'boris');
    assert.notEqual(reopened.findUser('boris').credential, password);
  } finally { reopened.close(); }
});

test('Zukko определяет категорию, а сервер присоединяет к открытой задаче только по полному совпадению', async (t) => {
  const calls = [];
  let releaseBatch;
  const firstBatch = new Promise((resolve) => { releaseBatch = resolve; });
  const { login } = await fixture(t, { apiKey: 'example-test-key', model: 'deepseek-v4.1-flash', send: async (url, options) => {
    const request = JSON.parse(options.body);
    const { appeal, appeals } = JSON.parse(request.messages[1].content);
    assert.equal(url, 'https://api.zukko.pro/v1/chat/completions');
    assert.equal(options.headers.Authorization, 'Bearer example-test-key');
    assert.deepEqual(request.thinking, { type: 'disabled' });
    assert.equal(request.response_format.json_schema.strict, true);
    const classify = (text, evidence) => {
      const unclear = text.includes('Помогите');
      return {
        category: unclear ? 'unknown' : 'network', symptomId: unclear ? null : 'network:access',
        evidence: unclear ? 'Помогите' : evidence, needsReview: unclear,
      };
    };
    if (appeal?.includes('Ошибка шлюза')) return new Response(null, { status: 503 });
    if (appeals) await firstBatch;
    else calls.push(appeal);
    const content = JSON.stringify(appeals
      ? { results: appeals.toReversed().map(({ index, appeal: text }) => ({ index, ...classify(text, text) })) }
      : classify(appeal, appeal.startsWith('Подключено') ? appeal : 'Страницы висят'));
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] });
  } });
  const student = await login('anna');
  const desk = await login('desk');
  const tech = await login('tech');
  const date = new Date().toISOString();
  const csv = `id,date,text,building,room\nUP-001,${date},Пропал Wi-Fi,3,305\nC2,${date},Подключено без доступа к интернету,3,305\nC3,${date},Помогите,3,305`;
  assert.equal((await desk('actions', { action: 'import', csv })).status, 200);
  const { data: queued } = await desk('workspace');
  assert.equal(queued.importAnalysis.pending, 3);
  assert.ok(queued.importedAppeals.every(({ classification }) => classification.status === 'pending'));
  releaseBatch();
  let imported;
  for (let attempt = 0; attempt < 30; attempt++) {
    ({ data: imported } = await desk('workspace'));
    if (!imported.importAnalysis.pending) break;
    await delay(10);
  }
  assert.equal(imported.importAnalysis.pending, 0);
  const [original] = imported.tasks;
  assert.deepEqual(original.importedAppealIds.toSorted(), ['C2', 'UP-001']);
  assert.equal(original.sources[0].classification.categoryName, 'Интернет и Wi-Fi');
  assert.equal(imported.suggestions.find(({ appealIds }) => appealIds.includes('csv:C3')).sources[0].classification.status, 'review');
  const { data: { result: sameTask } } = await desk('actions', { action: 'createIncidentTask', source: 'imports', appealIds: ['UP-001', 'C2'] });
  assert.equal(sameTask.id, original.id);

  const submit = async (description, building = '3') => {
    const { status, data } = await student('actions', { action: 'submit', description, building });
    assert.equal(status, 200);
    return data.result;
  };
  const linked = await submit('В аудитории 305 Страницы висят. Мой контакт student@example.test.');
  assert.equal(linked.assigned, true);
  assert.doesNotMatch(calls[0], /student@example/u);
  assert.match(calls[0], /\[скрыто\]/u);
  const incomplete = await submit('Страницы висят');
  assert.equal(incomplete.assigned, false);
  const separate = await submit('В аудитории 306 Страницы висят');
  assert.equal(separate.assigned, true);
  const secondCsv = `id,date,text,building,room\nC4,${date},Подключено без доступа к интернету,3,305`;
  assert.equal((await desk('actions', { action: 'import', csv: secondCsv })).status, 200);
  for (let attempt = 0; attempt < 30; attempt++) {
    const { data } = await desk('workspace');
    if (!data.importAnalysis.pending) break;
    await delay(10);
  }
  const partial = await submit('Страницы висят');
  const unclear = await submit('Помогите, опять то же самое');
  const ungrounded = await submit('Утром ничего не получилось');
  const offline = await submit('Ошибка шлюза');
  assert.deepEqual([partial.assigned, unclear.assigned, ungrounded.assigned, offline.assigned], [false, false, false, false]);

  const { data: staff } = await tech('workspace');
  assert.equal(staff.tasks.length, 2);
  assert.deepEqual(staff.tasks.find(({ id }) => id === original.id).appealIds, [linked.id]);
  const mixed = staff.tasks.find(({ id }) => id === original.id).sources;
  assert.equal(mixed.length, 4);
  assert.ok(mixed.every(({ classification }) => classification.status === 'classified'));
  assert.match(mixed.find((source) => source.id === linked.id && source.origin !== 'csv').text, /Страницы висят/u);
  const { data: studentView } = await student('workspace');
  assert.equal(studentView.appeals.find(({ id }) => id === linked.id).incidentId, original.id);
  const old = await submit('Вчера в 10:00 в аудитории 305 Страницы висят');
  assert.equal(old.assigned, true);
  for (const task of staff.tasks) {
    assert.equal((await tech('actions', { action: 'updateTask', id: task.id, status: 'resolved' })).status, 200);
  }
  await submit('В аудитории 307 Страницы висят');

  const { data: dispatcher } = await desk('workspace');
  assert.deepEqual(dispatcher.tasks.find(({ appealIds }) => appealIds.includes(old.id)).appealIds, [old.id]);
  const pending = new Map(dispatcher.suggestions.map((item) => [item.appealIds[0], item]));
  assert.match(pending.get(incomplete.id).reviewReason, /Возможна связь/u);
  assert.match(pending.get(partial.id).reviewReason, /несколько похожих/u);
  assert.match(pending.get(unclear.id).reviewReason, /не определил/u);
  assert.match(pending.get(ungrounded.id).reviewReason, /не определил/u);
  assert.match(pending.get(offline.id).reviewReason, /недоступен/u);
  const { status: attached } = await desk('actions', { action: 'attach', id: 'csv:C3', taskId: dispatcher.tasks.at(-1).id });
  assert.equal(attached, 200);
});

test('после сбоя архива только диспетчер может повторить разбор Zukko', async (t) => {
  let online = false;
  const { login } = await fixture(t, { apiKey: 'example-test-key', send: async () => {
    if (!online) return new Response(null, { status: 503 });
    const content = JSON.stringify({
      category: 'network', symptomId: 'network:access', evidence: 'Пропал Wi-Fi', needsReview: false,
    });
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] });
  } });
  const desk = await login('desk');
  const student = await login('anna');
  const csv = `id,date,text,building,room\nC1,${new Date().toISOString()},Пропал Wi-Fi,3,305`;
  assert.equal((await desk('actions', { action: 'import', csv })).status, 200);
  async function settled() {
    for (let attempt = 0; attempt < 30; attempt++) {
      const { data } = await desk('workspace');
      if (!data.importAnalysis.pending) return data;
      await delay(10);
    }
    assert.fail('Импорт остался в очереди.');
  }
  const failed = await settled();
  assert.equal(failed.importAnalysis.unavailable, 1);
  assert.equal(failed.suggestions[0].sources[0].classification.status, 'unavailable');
  assert.equal((await student('actions', { action: 'retryImportAnalysis' })).status, 403);
  online = true;
  const retried = await desk('actions', { action: 'retryImportAnalysis' });
  assert.equal(retried.data.result.queued, 1);
  const ready = await settled();
  assert.equal(ready.importAnalysis.completed, 1);
  assert.equal(ready.suggestions.length, 0);
  assert.deepEqual(ready.tasks[0].importedAppealIds, ['C1']);
});
