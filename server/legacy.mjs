import { createHash } from 'node:crypto';
import { campusLocation } from '../public/campus.js';
import { redactPersonalData } from '../public/redact.js';
import { saveImportedRows } from '../public/workflow.js';

const clean = (value, limit) => typeof value === 'string' ? redactPersonalData(value.trim().slice(0, limit)) : '';
const statuses = new Set(['pending', 'assigned', 'inProgress', 'resolved']);

function legacyAppeal(value) {
  if (!value || typeof value.id !== 'string' || !value.id.trim() || value.id.length > 200
    || redactPersonalData(value.id) !== value.id || typeof value.date !== 'string' || !Number.isFinite(Date.parse(value.date))
    || !clean(value.text, 20000)) throw new Error('В старых данных есть некорректное обращение.');
  const { id, date } = value;
  const building = clean(value.building, 200);
  const room = clean(value.room, 120);
  const campusSite = campusLocation(typeof value.building === 'string' ? value.building : '')
    ?? (['main', 'medical', 'sheripova', 'dudaev', 'ali', 'yashina'].includes(value.campusSite) ? value.campusSite : null)
    ?? (value.campusSite === 'old-main' ? 'ali' : null);
  return {
    id, date, text: clean(value.text, 20000), building, room, ...(campusSite && { campusSite }),
    ...(Array.isArray(value.clarifications) && { clarifications: value.clarifications.slice(0, 100).map((entry) => ({
      question: clean(entry?.question, 1000), ...(entry?.answer && { answer: clean(entry.answer, 1000) }),
    })) }),
    ...(['network', 'ucomplex', 'library'].includes(value.service) && { service: value.service }),
  };
}

export function migrateLegacy(state, legacy, ownerId, queues) {
  if (!legacy || !Array.isArray(legacy.appeals) || !Array.isArray(legacy.tasks)
    || (legacy.importedAppeals !== undefined && !Array.isArray(legacy.importedAppeals))) {
    throw new Error('Формат данных браузера не распознан.');
  }
  const { appeals, tasks, importedAppeals = [] } = legacy;
  const fingerprint = createHash('sha256').update(JSON.stringify([appeals, tasks, importedAppeals])).digest('hex');
  if (state.legacyImports?.includes(fingerprint)) throw new Error('Эти данные браузера уже перенесены.');
  const localAppeals = new Map();
  for (const raw of appeals) {
    const appeal = legacyAppeal(raw);
    if (localAppeals.has(appeal.id)) throw new Error('В старых данных повторяется ID обращения.');
    localAppeals.set(appeal.id, { ...appeal, id: `UP-${String(state.appeals.length + localAppeals.size + 1).padStart(3, '0')}`, ownerId });
  }
  const used = new Set();
  for (const task of tasks) {
    if (!task || !Array.isArray(task.appealIds) || !Array.isArray(task.sources) || !statuses.has(task.status)
      || task.appealIds.some((id) => !localAppeals.has(id) || used.has(id)) || new Set(task.appealIds).size !== task.appealIds.length) {
      throw new Error('В старых данных есть некорректная связь задачи с обращением.');
    }
    for (const id of task.appealIds) used.add(id);
    const sourceCount = task.importedSourceCount ?? (task.appealIds.length ? 0 : task.sources.length);
    if (!Number.isInteger(sourceCount) || sourceCount < 0 || sourceCount > task.sources.length) throw new Error('В старой задаче есть некорректные исходные записи.');
    const studentSources = task.appealIds.map((id) => localAppeals.get(id));
    const sources = [...task.sources.slice(0, sourceCount).map(legacyAppeal), ...studentSources];
    if (!sources.length) throw new Error('В старой задаче отсутствуют исходные обращения.');
    const originalDepartment = task.departmentId === 'digital_services' ? 'telecom' : task.departmentId;
    const departmentId = queues.has(originalDepartment) ? originalDepartment : undefined;
    const status = task.status === 'resolved' || departmentId ? task.status : 'pending';
    state.tasks.push({
      id: `T-${String(state.tasks.length + 1).padStart(3, '0')}`, status, departmentId,
      title: clean(task.title, 250) || 'Перенесённая задача', place: clean(task.place, 250),
      appealIds: studentSources.map(({ id }) => id), sources,
      ...(sourceCount && { importedSourceCount: sourceCount }),
      ...(status === 'resolved' && { result: clean(task.result, 1000) }),
      ...(status === 'pending' && { reviewReason: 'Задача перенесена из браузера. Выберите получателя.' }),
    });
  }
  state.appeals.push(...localAppeals.values());
  const { ready } = saveImportedRows(state, importedAppeals.map((value, index) => ({ line: index + 1, appeal: legacyAppeal(value) })));
  state.legacyImports ??= [];
  state.legacyImports.push(fingerprint);
  return { appeals: localAppeals.size, tasks: tasks.length, imports: ready.length };
}
