import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { checkImportedRows, previewAppeals } from '../public/appeals.js';
import { createIncidentReport } from '../public/incident-report.js';
import { departmentQueues, findIncidents, readDepartments } from '../public/incidents.js';
import {
  addAppeal, assignTask, attachAppeal, pendingClarification, prepareImportedTask, queueSuggestions,
  replyToClarification, requestClarification, routePendingTasks, saveImportedRows, updateTask,
} from '../public/workflow.js';

const directory = readDepartments(readFileSync(new URL('../data/departments.csv', import.meta.url), 'utf8'));
const departments = departmentQueues(directory);
const date = '2026-12-10T09:10+03:00';

test('предпросмотр указывает физические строки ошибок и дублей, оставляя первую корректную запись', () => {
  const { rows, issues } = previewAppeals([
    'id,date,text,building,room',
    'A,2026-02-31,Неверная дата,3,305',
    'A,2026-12-10,"Связь исчезла',
    'у всей группы",3,305',
    'A,2026-12-10,Пропал Wi-Fi,3,305',
    'B,2026-12-10,Пропал Wi-Fi,3,305',
  ].join('\n'));
  assert.deepEqual(rows.map(({ line, appeal }) => [line, appeal.id]), [[3, 'A'], [6, 'B']]);
  assert.deepEqual(issues.map(({ line, kind }) => [line, kind]), [[2, 'error'], [5, 'duplicate']]);
  assert.match(issues[1].reason, /строке 3/u);
});

test('повторный импорт и конфликт ID не изменяют архив, новые ID сохраняются вместе', () => {
  const state = { appeals: [], tasks: [] };
  const student = addAppeal(state, { description: 'Обращение из формы' }, date);
  const file = (lines) => previewAppeals(['id,date,text,building,room', ...lines].join('\n')).rows;
  const initial = file([`${student.id},2026-12-10,Пропал Wi-Fi,3,305`]);
  assert.equal(saveImportedRows(state, initial).ready.length, 1);
  assert.equal(saveImportedRows(state, initial).duplicates.length, 1);

  const later = file([`${student.id},2026-12-11,Не горит свет,4,311`, 'B,2026-12-10,Пропал Wi-Fi,3,305']);
  const check = checkImportedRows(later, state.importedAppeals);
  assert.match(check.duplicates[0].reason, /с другими данными/u);
  assert.equal(saveImportedRows(state, later).ready.length, 1);
  assert.deepEqual(state.importedAppeals.map(({ id, text }) => [id, text]), [[student.id, 'Пропал Wi-Fi'], ['B', 'Пропал Wi-Fi']]);
  assert.equal(state.appeals.length, 1);
  assert.equal(state.tasks.length, 0);
});

test('четыре очереди принимают профильные обращения, тему без получателя разбирает диспетчер', () => {
  assert.deepEqual([...departments.values()], ['Техподдержка', 'Деканат', 'Библиотека', 'Хозслужба']);
  const state = { appeals: [], tasks: [] };
  for (const [description, building] of [
    ['Пропал Wi-Fi', '3'], ['Не открывается UComplex, другие сайты работают', ''],
    ['В расписании у пары указана аудитория 305, а в объявлении о переносе аудитория 306.', '3'],
    ['В электронном каталоге библиотеки не открываются карточки изданий.', ''],
    ['В аудитории 305 сломался кондиционер', '3'], ['Не горит свет в аудитории 305', '3'],
    ['В общежитии стиральная машина зависла на отжиме с водой в барабане.', ''],
  ]) {
    addAppeal(state, { description, building }, date);
    routePendingTasks(state, directory, departments);
  }
  assert.deepEqual(state.tasks.map(({ departmentId }) => departmentId), [
    'telecom', 'telecom', 'academic_office', 'library', 'facilities', 'facilities',
  ]);
  assert.notEqual(state.tasks[4].title, state.tasks[5].title);
  const [unrouted] = queueSuggestions(state, directory);
  assert.deepEqual(unrouted.appealIds, ['UP-007']);
  assert.match(unrouted.reviewReason, /получателя выбирает диспетчер/u);
});

test('задачи из прежнего справочника переходят в техподдержку или к диспетчеру без смены ID', () => {
  const state = { appeals: [], tasks: [] };
  const oldDepartments = new Map([['digital_services', 'Центр информационных разработок'], ['dormitory_admin', 'Администрация общежития']]);
  for (const departmentId of oldDepartments.keys()) {
    const appeal = addAppeal(state, { description: 'Нужна помощь' }, date);
    assignTask(state, { appealIds: [appeal.id], suggestedDepartment: departmentId }, departmentId, oldDepartments);
  }
  updateTask(state, 'T-001', 'digital_services', 'inProgress');
  assert.equal(routePendingTasks(state, directory, departments), true);
  const [tech, pending] = state.tasks;
  assert.deepEqual([tech.id, tech.departmentId, tech.status], ['T-001', 'telecom', 'inProgress']);
  assert.deepEqual([pending.id, pending.departmentId, pending.status], ['T-002', undefined, 'pending']);
  assert.deepEqual(pending.appealIds, ['UP-002']);
  assert.equal(routePendingTasks(state, directory, departments), false);
  assert.equal(assignTask(state, pending, 'facilities', departments).id, 'T-002');
});

test('связанная задача назначается один раз и закрывается только выбранным отделом', () => {
  const state = { appeals: [], tasks: [] };
  const texts = ['В аудитории 305 пропал Wi-Fi. Сеть не видна.', 'Wi-Fi не ловит, беспроводная сеть исчезла.'];
  for (const description of texts) {
    addAppeal(state, { description, building: '3', room: '305' }, '2026-12-10T09:10+03:00');
  }
  const [suggestion] = queueSuggestions(state, directory);
  assert.deepEqual(suggestion.appealIds, ['UP-001', 'UP-002']);
  assert.equal(suggestion.suggestedDepartment, 'telecom');
  assert.equal(assignTask(state, suggestion, '', departments), null);

  const task = assignTask(state, suggestion, 'telecom', departments);
  assert.equal(task.status, 'assigned');
  assert.equal(assignTask(state, suggestion, 'telecom', departments), null);
  assert.deepEqual(queueSuggestions(state, directory), []);
  assert.equal(updateTask(state, task.id, 'facilities', 'resolved'), null);
  assert.equal(updateTask(state, task.id, 'telecom', 'inProgress').status, 'inProgress');
  assert.equal(updateTask(state, task.id, 'telecom', 'resolved', 'Точку доступа восстановили.').result, 'Точку доступа восстановили.');
  assert.equal(updateTask(state, task.id, 'telecom', 'inProgress'), null);
  assert.equal(task.status, 'resolved');
});

test('однозначные обращения назначаются сразу, повтор дополняет открытую задачу', () => {
  const state = { appeals: [], tasks: [] };
  for (const description of ['Пропал Wi-Fi', 'Wi-Fi не ловит, беспроводная сеть исчезла.']) {
    addAppeal(state, { description, building: '3', room: '305' }, date);
    assert.equal(routePendingTasks(state, directory, departments), true);
  }
  assert.equal(state.tasks.length, 1);
  assert.deepEqual(state.tasks[0].appealIds, ['UP-001', 'UP-002']);
  assert.equal(state.tasks[0].departmentId, 'telecom');
  assert.equal(state.tasks[0].automatic, true);
  assert.equal(routePendingTasks(state, directory, departments), false);

  updateTask(state, state.tasks[0].id, 'telecom', 'resolved');
  addAppeal(state, { description: 'Пропал Wi-Fi', building: '3', room: '305' }, date);
  routePendingTasks(state, directory, departments);
  assert.deepEqual(state.tasks.map(({ status, appealIds }) => [status, appealIds]), [
    ['resolved', ['UP-001', 'UP-002']], ['assigned', ['UP-003']],
  ]);
});

test('сбой UComplex рядом со сбоем сети остаётся на разборе, независимый сбой направляется в службу', () => {
  const state = { appeals: [], tasks: [] };
  for (const description of [
    'Пропал Wi-Fi', 'Не открывается UComplex', 'Не открывается UComplex, другие сайты работают',
    'Ничего не работает, помогите', 'В корпусе 4 пропал Wi-Fi', 'Не горит свет в аудитории 305',
  ]) {
    addAppeal(state, { description, building: '3', room: '305' }, date);
    routePendingTasks(state, directory, departments);
  }
  assert.deepEqual(state.tasks.map(({ departmentId, appealIds }) => [departmentId, appealIds]), [
    ['telecom', ['UP-001']], ['telecom', ['UP-003']], ['facilities', ['UP-006']],
  ]);
  const pending = queueSuggestions(state, directory);
  assert.deepEqual(pending.map(({ appealIds }) => appealIds), [['UP-002'], ['UP-004'], ['UP-005']]);
  assert.match(pending[0].reviewReason, /другие сайты/u);
  assert.match(pending[1].reviewReason, /ответственное подразделение/u);
  assert.match(pending[2].reviewReason, /расходится/u);
  assert.equal(assignTask(state, pending[0], 'telecom', departments).automatic, undefined);
});

test('CSV-группа направляется после создания задачи и сохраняет один номер при повторном создании', () => {
  const state = { appeals: [], tasks: [] };
  const reports = ['Пропал Wi-Fi', 'Wi-Fi не ловит, беспроводная сеть исчезла.'].map((text, index) => ({
    id: `C${index + 1}`, text, date, building: '3', room: '305',
  }));
  const result = findIncidents(reports, directory);
  const [group] = createIncidentReport(result).groups;
  assert.equal(state.tasks.length, 0);
  const task = prepareImportedTask(state, group, reports, result.assessments, departments);
  assert.equal(task.departmentId, 'telecom');
  assert.equal(task.status, 'assigned');
  assert.equal(task.automatic, true);
  const student = addAppeal(state, { description: 'У меня та же проблема' }, date);
  assert.equal(attachAppeal(state, student.id, task.id), task);
  assert.equal(prepareImportedTask(state, group, reports, result.assessments, departments), task);
  assert.equal(state.tasks.length, 1);
});

test('кириллическое и латинское названия UComplex распознаются по свободному тексту', () => {
  const state = { appeals: [], tasks: [] };
  const original = 'Не могу зайти в юкомплекс';
  addAppeal(state, { description: original }, date);
  addAppeal(state, { description: 'Не могу войти в UComplex' }, date);
  const disputed = addAppeal(state, { description: 'Пропал Wi-Fi, не могу зайти в юкомплекс' }, date);
  routePendingTasks(state, directory, departments);
  assert.equal(state.tasks.length, 1);
  assert.equal(state.tasks[0].departmentId, 'telecom');
  assert.deepEqual(state.tasks[0].appealIds, ['UP-001', 'UP-002']);
  assert.equal(state.tasks[0].sources[0].text, original);
  assert.deepEqual(queueSuggestions(state, directory).map(({ appealIds }) => appealIds), [[disputed.id]]);
});

test('ответ на конкретный запрос возвращает обращение диспетчеру, ручная привязка наследует статус', () => {
  const state = { appeals: [], tasks: [] };
  addAppeal(state, { description: 'Пропал Wi-Fi', building: '3', room: '305' }, date);
  routePendingTasks(state, directory, departments);
  const [task] = state.tasks;
  updateTask(state, task.id, 'telecom', 'inProgress');
  const appeal = addAppeal(state, { description: 'Помогите, ничего не открывается' }, date);
  const [suggestion] = queueSuggestions(state, directory);

  assert.equal(requestClarification(state, appeal.id, 'Какой корпус и сервис?'), appeal);
  assert.equal(requestClarification(state, appeal.id, 'Дублирующий вопрос'), null);
  assert.equal(pendingClarification(appeal).question, 'Какой корпус и сервис?');
  assert.equal(assignTask(state, suggestion, 'telecom', departments), null);
  assert.equal(attachAppeal(state, appeal.id, task.id), null);
  assert.deepEqual(queueSuggestions(state, directory), []);
  assert.equal(replyToClarification(state, appeal.id, 2, 'Пропал Wi-Fi в корпусе 3'), null);
  assert.equal(replyToClarification(state, appeal.id, 1, 'Пропал Wi-Fi в корпусе 3'), appeal);
  assert.equal(pendingClarification(appeal), null);
  assert.equal(routePendingTasks(state, directory, departments), false);
  assert.match(queueSuggestions(state, directory)[0].reviewReason, /Студент ответил/u);

  assert.equal(attachAppeal(state, appeal.id, task.id), task);
  assert.equal(attachAppeal(state, appeal.id, task.id), null);
  assert.equal(task.sources[1].clarifications[0].answer, 'Пропал Wi-Fi в корпусе 3');
  assert.deepEqual(task.appealIds, ['UP-001', 'UP-002']);
  assert.equal(task.status, 'inProgress');
  assert.equal(requestClarification(state, appeal.id, 'Ещё вопрос'), null);
  assert.equal(updateTask(state, task.id, 'telecom', 'resolved', 'Готово').result, 'Готово');
  const later = addAppeal(state, { description: 'Проблема повторилась' }, date);
  assert.equal(attachAppeal(state, later.id, task.id), null);
});
