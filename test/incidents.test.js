import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { decodeCsv, importAppeals } from '../public/appeals.js';
import { findIncidents, readDepartments } from '../public/incidents.js';

const directory = readDepartments(await readFile(new URL('../data/departments.csv', import.meta.url), 'utf8'));
const wifiFailure = 'Wi-Fi пропал, сеть не видна с нескольких устройств.';

function report(id, text, { building = '2', room = '410', date = '2026-12-10', at = '09:10:00' } = {}) {
  return { id, text, building, room, date: at ? `${date}T${at}+03:00` : date };
}

test('перефразированные жалобы образуют гипотезу с основаниями, исходными ID и маршрутом', () => {
  const first = report('0001', wifiFailure);
  const second = report('0002', 'Во втором корпусе кабинет 410. Подключено, но без доступа к интернету.', {
    building: null, room: null, at: '09:27:00',
  });
  const { groups, assessments } = findIncidents([second, first, first], directory);
  assert.equal(assessments.length, 2);
  assert.equal(groups.length, 1);
  const [group] = groups;
  assert.deepEqual(group.appealIds, ['0001', '0002']);
  assert.equal(group.size, 2);
  assert.equal(group.category, 'network');
  assert.equal(group.route.departmentId, 'telecom');
  assert.equal(group.route.departmentName, directory.get('network').departmentName);
  assert.match(group.route.nextStep, /точку доступа/u);
  assert.match(group.hypothesis, /Возможный общий инцидент/u);
  assert.ok(group.reasons.some((reason) => /Совпадает место/u.test(reason)));
  assert.ok(group.reasons.some((reason) => /два часа/u.test(reason)));
  assert.ok(group.verification);
  assert.deepEqual(group.evidence.map(({ id }) => id), group.appealIds);
  const detail = assessments.find(({ id }) => id === '0002');
  assert.equal(detail.place.building, '4');
  assert.equal(detail.place.room, '410');
  assert.equal(detail.place.buildingFromText, true);
  assert.equal(detail.place.roomFromText, true);
});

test('одинаковый текст расходится по корпусу, аудитории, дню или симптому', () => {
  const reports = [report('A1', wifiFailure), report('A2', wifiFailure)];
  for (const [prefix, context] of [
    ['B', { building: '3' }], ['C', { room: '411' }], ['D', { date: '2026-12-11' }],
  ]) {
    reports.push(report(`${prefix}1`, wifiFailure, context), report(`${prefix}2`, wifiFailure, context));
  }
  reports.push(report('E', 'Портал подключения снова просит войти в сеть.'));
  const { groups, assessments } = findIncidents(reports, directory);
  assert.deepEqual(groups.map(({ appealIds }) => appealIds), [['A1', 'A2'], ['B1', 'B2'], ['C1', 'C2'], ['D1', 'D2']]);
  assert.equal(assessments.at(-1).symptom.id, 'network:portal');
  assert.equal(assessments.at(-1).groupId, null);
});

test('поздняя жалоба не присоединяется через промежуточный отчёт', () => {
  const reports = ['08:00:00', '09:50:00', '11:40:00'].map((at, index) => report(`T${index}`, wifiFailure, { at }));
  const { groups } = findIncidents(reports, directory);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].size, 2);
  assert.ok(!groups[0].appealIds.includes('T0') || !groups[0].appealIds.includes('T2'));
});

test('время из UTC и местное время сравниваются по дню кампуса', () => {
  const first = { ...report('UTC', wifiFailure), date: '2026-12-09T22:10:00Z' };
  const second = report('Local', wifiFailure, { at: '01:30:00' });
  const { groups } = findIncidents([first, second], directory);
  assert.deepEqual(groups.map(({ appealIds }) => appealIds), [['Local', 'UTC']]);
});

test('неизвестный корпус оставляет несколько кандидатов, независимый сервис остаётся отдельным', () => {
  const reports = [
    report('A1', wifiFailure), report('A2', wifiFailure),
    report('B1', wifiFailure, { building: '3' }), report('B2', wifiFailure, { building: '3' }),
    report('C1', wifiFailure, { building: null }),
    report('C2', 'В аудитории не открывается UComplex.'),
    report('C3', 'UComplex не открывается. Другие сайты открываются.'),
    report('C4', 'Пока повторилось то же самое. Кто-нибудь может посмотреть?'),
  ];
  const { groups, assessments } = findIncidents(reports, directory);
  const [unknownBuilding, possibleDependency, separateService, unknownTopic] = assessments.slice(-4);
  assert.deepEqual(groups.filter(({ category }) => category === 'network').map(({ size }) => size), [2, 2]);
  assert.equal(unknownBuilding.groupId, null);
  assert.equal(unknownBuilding.candidates.length, 2);
  assert.match(unknownBuilding.candidates[0].reason, /корпус/u);
  const serviceGroup = groups.find(({ category }) => category === 'ucomplex');
  assert.equal(possibleDependency.groupId, serviceGroup.id);
  assert.equal(separateService.groupId, serviceGroup.id);
  assert.equal(separateService.candidates.length, 0);
  assert.equal(unknownTopic.category, 'unknown');
  assert.equal(unknownTopic.route.manual, true);
});

test('возможная зависимость от Wi-Fi указывает группу и оставляет маршрут на ручную проверку', () => {
  const { groups, assessments } = findIncidents([
    report('W1', wifiFailure), report('W2', wifiFailure), report('S1', 'В аудитории не открывается UComplex.'),
  ], directory);
  assert.equal(groups[0].size, 2);
  const service = assessments.at(-1);
  assert.equal(service.groupId, null);
  assert.equal(service.candidates[0].groupId, groups[0].id);
  assert.match(service.candidates[0].reason, /другие сайты/u);
  assert.equal(service.route.manual, true);
});

test('одно расхождение в расписании может быть описано со стороны разных аудиторий', () => {
  const { groups } = findIncidents([
    report('X1', 'Расписание указывает аудиторию 410, но занятие перенесли в кабинет 411.'),
    report('X2', 'Занятие оказалось в кабинете 411. В расписании осталась аудитория 410.', { room: '411', at: null }),
  ], directory);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].route.departmentId, 'academic_office');
  assert.match(groups[0].reasons.join(' '), /одними и теми же аудиториями/u);
});

test('рабочий набор проходит импорт, анализ, сериализацию и сверку источников', async () => {
  const file = await readFile(new URL('../data/appeals.csv', import.meta.url));
  const { appeals } = importAppeals(decodeCsv(file));
  const { groups, assessments } = structuredClone(findIncidents(appeals, directory));
  assert.equal(assessments.length, 336);
  assert.ok(groups.length > 0);
  const sourceIds = new Set(appeals.map(({ id }) => id));
  const groupedIds = groups.flatMap(({ appealIds }) => appealIds);
  assert.equal(groupedIds.length, new Set(groupedIds).size);
  assert.ok(groupedIds.every((id) => sourceIds.has(id)));
  assert.ok(groups.every(({ category, size, appealIds, route }) => size === appealIds.length
    && route.departmentId === (directory.get(category).departmentId || null)));
});
