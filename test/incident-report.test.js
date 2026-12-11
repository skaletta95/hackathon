import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { decodeCsv, importAppeals, readRecords } from '../public/appeals.js';
import { createIncidentReport, exportIncidents } from '../public/incident-report.js';
import { findIncidents, readDepartments } from '../public/incidents.js';

const directoryCsv = await readFile(new URL('../data/departments.csv', import.meta.url), 'utf8');
const directory = readDepartments(directoryCsv);
const importHeader = 'id,date,text,building,room';
const exportHeader = ['hypothesis', 'appeal_count', 'appeal_ids', 'evidence', 'department', 'next_step'];

function parseExport(csv) {
  return [...readRecords(csv.replace(/^\uFEFF/u, ''))].map(({ fields }) => fields);
}

test('рабочий файл проходит обработчик импорта и даёт согласованные обзор, карточки и CSV', async (t) => {
  const file = await readFile(new URL('../data/appeals.csv', import.meta.url));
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
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.pathname.endsWith('/api/appeal-classification')) return Response.json({ enabled: false });
    assert.ok(url.pathname.endsWith('/departments.csv'));
    return new Response(directoryCsv);
  });
  await import('../public/import-worker.js');
  await importFile({ data: new File([file], 'appeals.csv', { type: 'text/csv' }) });
  assert.deepEqual(updates.map(({ type }) => type), ['validating', 'analyzing', 'complete']);
  const { appeals, rejected, analysis, summary } = updates.at(-1);
  assert.equal(summary.processed, 336);
  assert.equal(rejected.length, 0);
  assert.deepEqual(appeals, importAppeals(decodeCsv(file)).appeals);
  const { groups, outsideGroups } = createIncidentReport(analysis);
  const [header, ...rows] = parseExport(exportIncidents(groups));

  assert.equal(appeals.length, 336);
  assert.equal(outsideGroups + groups.reduce((total, { size }) => total + size, 0), appeals.length);
  assert.equal(rows.length, groups.length);
  assert.ok(groups.length > 0);
  assert.deepEqual(header, exportHeader);
  const openedGroup = groups.find(({ appealIds }) => appealIds.includes('D0001'));
  assert.equal(openedGroup.placeLabel, 'Корпус 1 · Ауд. 208');
  assert.equal(openedGroup.route.departmentId, 'telecom');
  const originalAppeal = appeals.find(({ id }) => id === 'D0001');
  assert.match(originalAppeal.text, /На планшете сеть вуза перестала появляться/u);

  const sourceIds = new Set(appeals.map(({ id }) => id));
  for (const [index, group] of groups.entries()) {
    const [hypothesis, count, ids, evidence, department, nextStep] = rows[index];
    assert.equal(hypothesis, group.hypothesis);
    assert.equal(Number(count), group.size);
    assert.deepEqual(JSON.parse(ids), group.appealIds);
    assert.equal(evidence, group.reasons.join(' '));
    assert.equal(department, group.departmentLabel);
    assert.equal(nextStep, group.route.nextStep);
    assert.ok(group.appealIds.every((id) => sourceIds.has(id)));
    assert.ok(group.reviews.every(({ id, reason }) => sourceIds.has(id) && reason && !group.appealIds.includes(id)));
    assert.ok(group.placeLabel && group.periodLabel);
  }
});

test('выгрузка группы сохраняет исходные ID, а спорное обращение остаётся вне её масштаба', () => {
  const source = [
    importHeader,
    '0001,2026-12-10T09:10+03:00,"Wi-Fi пропал, сеть не видна. student@example.test",2,410',
    '"ID, ""A""",2026-12-10T09:25+03:00,Подключено без доступа к интернету,2,410',
    '0003,2026-12-10T09:15+03:00,Wi-Fi пропал и сеть не видна.,,410',
  ].join('\n');
  const { appeals } = importAppeals(source);
  const { groups, outsideGroups } = createIncidentReport(findIncidents(appeals, directory));
  assert.equal(groups.length, 1);
  assert.equal(outsideGroups, 1);
  const [group] = groups;
  assert.equal(group.size, 2);
  assert.deepEqual(group.reviews.map(({ id }) => id), ['0003']);
  assert.equal(group.periodLabel, '10.12.2026 · 09:10–09:25');
  assert.equal(group.placeLabel, 'Корпус 2 · Ауд. 410');
  const csv = exportIncidents([group]);
  assert.ok(!csv.includes('student@example.test'));
  assert.deepEqual(JSON.parse(parseExport(csv)[1][2]), ['0001', 'ID, "A"']);
});

test('файл без групп даёт пустой список и сохраняет число обращений вне групп', () => {
  const { appeals } = importAppeals(`${importHeader}\n001,2026-12-10,Снова ничего не получается.,,`);
  const { groups, outsideGroups } = createIncidentReport(findIncidents(appeals, directory));
  assert.equal(outsideGroups, 1);
  assert.deepEqual(groups, []);
  assert.deepEqual(parseExport(exportIncidents(groups)), [exportHeader]);
});
