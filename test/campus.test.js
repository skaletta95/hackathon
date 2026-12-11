import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { importAppeals, exportAppeals } from '../public/appeals.js';
import { campusLocation, campusPoint, locateAppeal, needsLocation } from '../public/campus.js';
import { findIncidents, readDepartments } from '../public/incidents.js';

test('карта сопоставляет адреса, сохраняя различие между площадками', () => {
  assert.equal(campusLocation('Грозный, ул. А. Шерипова, д. 32'), 'sheripova');
  assert.equal(campusLocation('ул. Шерипова, 32, корпус №2'), 'old-main');
  assert.equal(campusLocation('бул. Султана Дудаева, 17Ак3'), 'dudaev');
  assert.equal(campusLocation('проспект Мухаммеда Али, 47'), 'ali');
  assert.equal(campusLocation('ул. Льва Яшина, 31А'), 'yashina');
  assert.equal(campusLocation('ул. Шерипова, 320'), null);
  assert.equal(campusLocation('Шерипова, 32 или Дудаева, 17'), null);
  assert.equal(campusLocation('Главный корпус, Дудаева, 17'), null);
});

test('карта распознаёт номера и названия и сохраняет разбивку главных корпусов', () => {
  assert.equal(campusLocation('1'), 'main');
  assert.equal(campusLocation('02'), 'old-main');
  assert.equal(campusLocation('Корпус № 3'), 'dudaev');
  assert.equal(campusLocation('4-й корпус'), 'ali');
  assert.equal(campusLocation('Старый главный корпус ЧГУ'), 'old-main');
  assert.equal(campusLocation('Четвёртый корпус'), 'ali');
  assert.equal(campusLocation('Кампус ЧГУ'), 'yashina');
  assert.equal(campusLocation('Общежитие 2'), null);
  assert.equal(campusLocation('Корпус № 8'), null);
  assert.equal(campusPoint(campusLocation('Главный корпус')), 'sheripova');
  assert.equal(campusPoint(campusLocation('Старый главный корпус')), 'sheripova');
});

test('при импорте площадка сохраняется, даже когда название улицы обезличивается', () => {
  const { appeals } = importAppeals([
    'id,date,text,building,room',
    'G1,2026-12-07,Не работает сеть,"бульвар Султана Дудаева, 17Ак3",305',
    'G2,2026-12-07,Не работает свет,"ул. Льва Яшина, 31А",312',
  ].join('\n'));

  assert.deepEqual(appeals.map(({ campusSite }) => campusSite), ['dudaev', 'yashina']);
  assert.ok(appeals.every(({ building }) => building.includes('[скрыто]')));
  assert.doesNotMatch(exportAppeals(appeals), /(?:dudaev|yashina)/u);
});

test('при загрузке рабочего CSV номера корпусов дают счётчики на карте', async () => {
  const [csv, departments] = await Promise.all(['appeals.csv', 'departments.csv'].map((file) =>
    readFile(new URL(`../data/${file}`, import.meta.url), 'utf8')));
  const { appeals } = importAppeals(csv);
  const { assessments } = findIncidents(appeals, readDepartments(departments));
  const places = new Map(assessments.map(({ id, place }) => [id, place]));
  const counts = {};
  for (const appeal of appeals) {
    const location = locateAppeal(appeal, places.get(appeal.id));
    counts[location] = (counts[location] ?? 0) + 1;
  }

  assert.deepEqual(counts, { main: 81, 'old-main': 48, dudaev: 49, ali: 64, [needsLocation.id]: 94 });
});

test('название и номер одного корпуса дают один инцидент, а соседний корпус остаётся отдельным', async () => {
  const departments = await readFile(new URL('../data/departments.csv', import.meta.url), 'utf8');
  const { appeals } = importAppeals([
    'id,date,text,building,room',
    'G1,2026-12-07T09:06:00+03:00,В 305-й первого корпуса после начала пары ноутбук остался без интернета. К университетской сети он подключён.,1,305',
    'G2,2026-12-07T09:11:00+03:00,"Телефоны показывают, что Wi-Fi есть, но у всей нашей группы перестали открываться даже обычные сайты.",Главный корпус,305',
    'G3,2026-12-07T09:07:00+03:00,"Во втором корпусе, аудитория 305, Wi-Fi раздаёт сигнал, но трафик не идёт.",Старый главный корпус,305',
  ].join('\n'));

  const { groups } = findIncidents(appeals, readDepartments(departments));
  assert.deepEqual(groups.map(({ appealIds }) => [...appealIds].sort()), [['G1', 'G2']]);
});
