import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { decodeCsv, exportAppeals, importAppeals, readRecords } from '../public/appeals.js';
import { createIncidentReport, exportIncidents } from '../public/incident-report.js';
import { findIncidents, readDepartments } from '../public/incidents.js';

const read = async (path) => decodeCsv(await readFile(new URL(`../data/${path}`, import.meta.url)));
const directory = readDepartments(await read('departments.csv'));

test('отложенный файл совпадает с разметкой групп и спорных связей', async () => {
  const { appeals, rejected } = importAppeals(await read('holdout/appeals.csv'));
  const [, ...labels] = [...readRecords(await read('holdout/labels.csv'))].map(({ fields }) => fields);
  const analysis = findIncidents(appeals, directory);
  const { groups, outsideGroups } = createIncidentReport(analysis);
  const byId = new Map(analysis.assessments.map((assessment) => [assessment.id, assessment]));
  const groupById = new Map(groups.map((group) => [group.id, group]));
  const groupsByLabel = new Map();
  const orderedLabels = labels.filter(([, , , status]) => status !== 'review')
    .concat(labels.filter(([, , , status]) => status === 'review'));

  assert.equal(appeals.length, 48);
  assert.equal(groups.length, 13);
  assert.equal(outsideGroups, 9);
  assert.deepEqual(rejected.map(({ line }) => line), [50, 51, 52, 53, 54]);

  for (const [id, category, label, status, candidates] of orderedLabels) {
    const actual = byId.get(id);
    assert.equal(actual.category, category, id);
    if (status === 'linked') {
      assert.ok(actual.groupId, id);
      if (!groupsByLabel.has(label)) groupsByLabel.set(label, actual.groupId);
      assert.equal(actual.groupId, groupsByLabel.get(label), id);
      const members = labels.filter(([, , incident]) => incident === label).map(([member]) => member).sort();
      assert.deepEqual([...groupById.get(actual.groupId).appealIds].sort(), members, label);
    } else {
      assert.equal(actual.groupId, null, id);
      const expected = candidates ? candidates.split('|').map((candidate) => groupsByLabel.get(candidate)).sort() : [];
      assert.deepEqual(actual.candidates.map(({ groupId }) => groupId).sort(), expected, id);
    }
  }

  const wifi = groupById.get(groupsByLabel.get('wifi_a'));
  assert.equal(wifi.placeLabel, 'Корпус 1 · Ауд. 305');
  assert.equal(wifi.route.departmentId, 'telecom');
  assert.equal(wifi.size, 4);
  assert.deepEqual(wifi.reviews.map(({ id }) => id).sort(), ['H040', 'H041']);
  assert.match(wifi.reviews.find(({ id }) => id === 'H041').reason, /каким подключением/u);
  assert.equal(byId.get('H041').route.manual, true);
  assert.equal(byId.get('H045').route.manual, true);
  assert.equal(byId.get('H004').place.buildingFromText, true);
  assert.equal(byId.get('H011').place.building, null);
  assert.equal(byId.get('H020').place.room, null);
  assert.match(groupById.get(groupsByLabel.get('water_a')).reasons.join(' '), /совпали этаж и ориентир/u);

  const [, ...rows] = [...readRecords(exportIncidents(groups).slice(1))].map(({ fields }) => fields);
  for (const [index, group] of groups.entries()) {
    assert.deepEqual(rows[index], [group.hypothesis, String(group.size), JSON.stringify(group.appealIds),
      group.reasons.join(' '), group.departmentLabel, group.route.nextStep]);
  }
});

test('сообщение без помещения остаётся спорным при двух совпадениях на этаже', () => {
  const { appeals } = importAppeals(`id,date,text,building,room
A1,2026-12-10T09:10+03:00,У лестницы пропала вода в кранах,7,санузел 12 этажа север
A2,2026-12-10T09:15+03:00,Пропала вода во всех раковинах,7,санузел 12 этажа север
B1,2026-12-10T09:12+03:00,Пропала вода в раковинах,7,санузел 12 этажа юг
B2,2026-12-10T09:17+03:00,В раковинах пропала вода,7,санузел 12 этажа юг
C1,2026-12-10T09:20+03:00,На 12-м этаже рядом с лестницей пропала вода,7,`);
  const singleIncident = findIncidents(appeals.filter(({ id }) => !id.startsWith('B')), directory);
  assert.equal(singleIncident.groups[0].size, 3);

  const { groups, assessments } = findIncidents(appeals, directory);
  assert.deepEqual(groups.map(({ size }) => size), [2, 2]);
  const review = assessments.find(({ id }) => id === 'C1');
  assert.equal(review.place.floor, '12');
  assert.equal(review.place.room, null);
  assert.equal(review.groupId, null);
  assert.equal(review.candidates.length, 2);
});

test('синтетические контакты отсутствуют в данных связанных карточек и двух CSV', () => {
  const { appeals } = importAppeals(`id,date,text,building,room
P01,2026-12-10T09:10+03:00,"Wi-Fi пропал, сеть не видна. Ирина Петрова, +7 (999) 555-23-54, report@example.test",2,410
P02,2026-12-10T09:25+03:00,Подключено без доступа к интернету,2,410`);
  const { groups } = createIncidentReport(findIncidents(appeals, directory));
  assert.equal(groups[0].size, 2);
  const cardMessages = groups[0].appealIds.map((id) => appeals.find((appeal) => appeal.id === id));
  assert.match(cardMessages.find(({ id }) => id === 'P01').text, /\[скрыто\]/u);
  const outputs = [JSON.stringify(cardMessages), JSON.stringify(groups), exportAppeals(appeals), exportIncidents(groups)];
  for (const output of outputs) {
    for (const privateValue of ['Ирина Петрова', '+7 (999) 555-23-54', 'report@example.test']) {
      assert.ok(!output.includes(privateValue));
    }
    assert.ok(output.includes('P01'));
  }
});
