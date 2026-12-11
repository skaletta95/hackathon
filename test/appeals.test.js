import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { analyzeAppeals, decodeCsv, exportAppeals, importAppeals, ImportError } from '../public/appeals.js';

const header = 'id,date,text,building,room';

test('рабочий и отложенный CSV совпадают с ожидаемыми результатами импорта', async () => {
  const [working, holdout] = await Promise.all(
    ['../data/appeals.csv', '../data/holdout/appeals.csv'].map(async (path) => {
      const bytes = await readFile(new URL(path, import.meta.url));
      return importAppeals(decodeCsv(bytes));
    }),
  );

  assert.deepEqual(analyzeAppeals(working.appeals), { processed: 336, incompleteLocation: 104 });
  assert.deepEqual(working.rejected, []);
  assert.deepEqual(analyzeAppeals(holdout.appeals), { processed: 48, incompleteLocation: 19 });
  assert.deepEqual(holdout.rejected.map(({ line }) => line), [50, 51, 52, 53, 54]);
  const reasons = [/Повторный ID/u, /Некорректная дата/u, /Пустой текст/u, /4.*5/u, /Отсутствует ID/u];
  holdout.rejected.forEach(({ reason }, index) => assert.match(reason, reasons[index]));
  assert.equal(holdout.appeals.find(({ id }) => id === 'H006').date, '2026-12-07T09:14:00+03:00');
  assert.deepEqual(holdout.appeals.find(({ id }) => id === 'H011').building, null);
});

test('BOM, CRLF, кавычки и многострочный текст сохраняются корректно', () => {
  const rows = [
    `\uFEFF${header}`,
    '0001,2024-02-29T09:15:00+03:00,"Первая строка, ""Цитата""',
    'Вторая строка",,0305',
    'A,2026-12-10,Нет света,3,',
    'a,2026-12-10,Нет света,,',
    'B,2026-12-10,Четыре поля,3',
  ];
  const result = importAppeals(decodeCsv(new TextEncoder().encode(rows.join('\r\n') + '\r\n')));
  assert.deepEqual(result.appeals.map(({ id }) => id), ['0001', 'A', 'a']);
  assert.deepEqual(result.appeals[0], {
    id: '0001', date: '2024-02-29T09:15:00+03:00',
    text: 'Первая строка, "Цитата"\r\nВторая строка', building: null, room: '0305',
  });
  assert.equal(result.rejected[0].line, 6);
  assert.deepEqual(importAppeals(exportAppeals(result.appeals)).appeals, result.appeals);
});

test('записи с ошибками не занимают исходный ID', () => {
  const source = [
    header,
    '0007,2025-02-29,Несуществующая дата,,',
    '0007,2026-12-10T09:30:01,Нет смещения,,',
    '0007,2026-12-10T24:00:00+03:00,Некорректное время,,',
    '0007,2026-12-10T09:30:00+03:70,Некорректное смещение,,',
    '0007,,Пустая дата,,',
    '0007,2026-12-10,  ,,',
    '0007,2026-12-10T09:30Z,Валидная запись,,',
    '0007,2026-12-10,Повторный ID,,',
  ].join('\n');
  const result = importAppeals(source);
  assert.deepEqual(result.appeals.map(({ id, text }) => [id, text]), [['0007', 'Валидная запись']]);
  assert.equal(result.rejected.length, 7);
  assert.match(result.rejected.at(-1).reason, /Повторный ID/u);
});

test('неверная структура и кодировка останавливают импорт файла', () => {
  assert.throws(() => decodeCsv(Uint8Array.from([0xd0, 0x20])), { name: 'Error', message: /UTF-8/u });
  assert.throws(() => importAppeals('id;date;text;building;room'), /заголовок/u);
  assert.throws(() => importAppeals(''), /заголовок/u);
  assert.throws(() => importAppeals(`${header}\n001,2026-12-10,Принятая запись,,\n002,2026-12-10,"Текст,,`), ImportError);
  assert.throws(() => importAppeals(`${header}\n001,2026-12-10,"Текст" ещё текст,,`), /строки 2/u);
  assert.throws(() => importAppeals(`${header}\n001,2026-12-10,Некавычечная "цитата",,`), /строки 2/u);
  assert.deepEqual(importAppeals(`${header}\n`), { appeals: [], rejected: [] });
});

test('данные для карточки и CSV обезличены, исходный ID и симптом сохранены', () => {
  const privateValues = [
    'Иванов Иван Олегович', 'Иван Иванов', 'П. А. Сидорова', 'Мария Ивановна',
    '+7 (999) 123-45-67', '8 999 555 04 32', 'student@example.test', '@my_private_handle',
    'https://t.me/secret_profile', '123-456-789 00', '45 01 123456', 'ул. Садовая, д. 4, кв. 8',
  ];
  const description = `В корпусе 2 не работает Wi-Fi. ${privateValues.slice(0, 9).join('; ')}; СНИЛС ${privateValues[9]}; паспорт ${privateValues[10]}; домашний адрес ${privateValues[11]}.`;
  const source = [
    header,
    `0009,2026-12-10,"${description}",2,${privateValues[6]}`,
    `${privateValues[6]},2026-12-10,Приватный идентификатор,,`,
  ].join('\n');
  const { appeals, rejected } = importAppeals(source);
  assert.equal(appeals[0].id, '0009');
  assert.equal(appeals[0].building, '2');
  assert.equal(appeals[0].room, null);
  assert.match(appeals[0].text, /^В корпусе 2 не работает Wi-Fi\. \[скрыто\]/u);
  assert.match(rejected[0].reason, /технический идентификатор/u);

  const serializedPresentation = JSON.stringify({ appeals, rejected });
  const exported = exportAppeals(appeals);
  for (const value of privateValues) {
    assert.ok(!serializedPresentation.includes(value), `Карточка раскрывает ${value}`);
    assert.ok(!exported.includes(value), `CSV раскрывает ${value}`);
  }
  assert.equal(importAppeals(exported).appeals[0].id, '0009');
});

test('выгрузка экранирует формулы и кавычки', () => {
  const { appeals } = importAppeals(`${header}\n=MATCH,2026-12-10,"=A1 & ""B1""",,`);
  assert.equal(appeals[0].id, '=MATCH');
  assert.match(exportAppeals(appeals), /"'=MATCH","2026-12-10","'=A1 & ""B1""","",""/u);
});
