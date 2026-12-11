import assert from 'node:assert/strict';
import { test } from 'node:test';
import { importAppeals, exportAppeals } from '../public/appeals.js';
import { campusSiteForAddress, locateAppeal, outsideMap } from '../public/campus.js';

test('карта сопоставляет адреса, сохраняя различие между площадками', () => {
  assert.equal(campusSiteForAddress('Грозный, ул. А. Шерипова, д. 32'), 'sheripova');
  assert.equal(campusSiteForAddress('бул. Султана Дудаева, 17Ак3'), 'dudaev');
  assert.equal(campusSiteForAddress('проспект Мухаммеда Али, 47'), 'ali');
  assert.equal(campusSiteForAddress('ул. Льва Яшина, 31А'), 'yashina');
  assert.equal(campusSiteForAddress('ул. Шерипова, 320'), null);
  assert.equal(campusSiteForAddress('Шерипова, 32 или Дудаева, 17'), null);
});

test('условный номер корпуса используется только во встроенном демо', () => {
  assert.equal(locateAppeal(null, '2', true), 'sheripova');
  assert.equal(locateAppeal(null, '2', false), outsideMap);
  assert.equal(locateAppeal(null, null, true), outsideMap);
  assert.equal(locateAppeal(null, 'общежитие 1', true), outsideMap);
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
