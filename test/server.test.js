import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createUniPulseServer } from '../server.mjs';
import { hashPassword } from '../server/accounts.mjs';
import { openStorage } from '../server/storage.mjs';

const password = 'integration-example-password';

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'unipulse-test-'));
  const path = join(directory, 'workflow.sqlite');
  const storage = openStorage(path);
  const credential = hashPassword(password);
  for (const [login, role, departmentId] of [['anna', 'student'], ['boris', 'student'], ['desk', 'dispatcher'],
    ['tech', 'service', 'telecom'], ['facilities', 'service', 'facilities']]) {
    storage.insertUser({ login, role, departmentId, credential });
  }
  const server = await createUniPulseServer({ storage });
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
