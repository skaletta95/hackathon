import { checkImportedRows } from './appeals.js';
import { campusLocation } from './campus.js';
import { closeInTime } from './context.js';
import { createIncidentReport } from './incident-report.js';
import { assessAppeal, findIncidents } from './incidents.js';
import { redactPersonalData, redacted } from './redact.js';

export const workflowKey = 'unipulse-workflow-v1';

export function readWorkflow(storage) {
  const saved = storage.getItem(workflowKey);
  if (saved === null) return { appeals: [], tasks: [] };
  const state = JSON.parse(saved);
  if (!Array.isArray(state.appeals) || !Array.isArray(state.tasks)) throw new Error('Invalid workflow data');
  return state;
}

export function saveImportedRows(state, rows) {
  const saved = state.importedAppeals ?? [];
  const result = checkImportedRows(rows, saved);
  if (result.ready.length) state.importedAppeals = [...saved, ...result.ready.map(({ appeal }) => appeal)];
  return result;
}

export function addAppeal(state, { description, building = '', room = '' }, date) {
  const text = redactPersonalData(description.trim());
  if (!text || text === redacted) return null;
  const preparedBuilding = redactPersonalData(building.trim());
  const preparedRoom = redactPersonalData(room.trim());
  const appeal = {
    id: `UP-${String(state.appeals.length + 1).padStart(3, '0')}`,
    date, text,
    building: preparedBuilding === redacted ? '' : preparedBuilding,
    room: preparedRoom === redacted ? '' : preparedRoom,
    campusSite: campusLocation(building),
  };
  state.appeals.push(appeal);
  return appeal;
}

export function pendingClarification(appeal) {
  const latest = appeal.clarifications?.at(-1);
  return latest && !latest.answer ? latest : null;
}

export function appealReference(appeal) {
  return appeal.origin === 'csv' ? `csv:${appeal.id}` : appeal.id;
}

function workflowAppeals(state) {
  const imported = (state.importedAppeals ?? []).filter(({ zukko }) => zukko && zukko.status !== 'pending');
  return [...state.appeals, ...imported];
}

function taskReferences(task) {
  return [...task.appealIds, ...(task.importedAppealIds ?? []).map((id) => `csv:${id}`)];
}

function unassignedAppeals(state, ids) {
  const byId = new Map(workflowAppeals(state).map((appeal) => [appealReference(appeal), appeal]));
  const appeals = ids.map((id) => byId.get(id));
  if (!ids.length || new Set(ids).size !== ids.length || appeals.some((appeal) => !appeal || pendingClarification(appeal))
    || state.tasks.some((task) => taskReferences(task).some((id) => ids.includes(id)))) return null;
  return appeals;
}

export function requestClarification(state, appealId, question) {
  const appeal = unassignedAppeals(state, [appealId])?.[0];
  const text = redactPersonalData(question.trim());
  if (!appeal || appeal.origin === 'csv' || !text || text === redacted) return null;
  appeal.clarifications ??= [];
  appeal.clarifications.push({ question: text });
  return appeal;
}

export function replyToClarification(state, appealId, questionNumber, answer) {
  const appeal = state.appeals.find(({ id }) => id === appealId);
  const text = redactPersonalData(answer.trim());
  if (!appeal || !text || text === redacted || appeal.clarifications?.length !== questionNumber) return null;
  const clarification = pendingClarification(appeal);
  if (!clarification) return null;
  clarification.answer = text;
  return appeal;
}

export function canAttachAppeal(task) {
  return task.status === 'assigned' || task.status === 'inProgress';
}

export function attachAppeal(state, appealId, taskId) {
  const task = state.tasks.find(({ id }) => id === taskId);
  const appeal = unassignedAppeals(state, [appealId])?.[0];
  if (!task || !canAttachAppeal(task) || !appeal) return null;
  appendSources(task, [appeal]);
  return task;
}

function appendSources(task, sources) {
  if (!task.appealIds.length && !task.importedAppealIds?.length) task.importedSourceCount ??= task.sources.length;
  for (const appeal of sources) {
    if (appeal.origin === 'csv') (task.importedAppealIds ??= []).push(appeal.id);
    else task.appealIds.push(appeal.id);
  }
  task.sources.push(...sources);
}

function fromGroup(group, sources) {
  return {
    title: group.symptom.label,
    place: group.placeLabel,
    suggestedDepartment: group.route.departmentId,
    nextStep: group.route.manual ? '' : group.route.nextStep,
    reasons: group.reasons,
    sources: [...sources],
  };
}

function reviewReason(report) {
  if (report.zukkoStatus === 'unavailable') return 'Разбор через Zukko недоступен. Проверьте тему и место обращения.';
  if (report.zukkoStatus === 'review') return 'Zukko не определил тему или симптом однозначно. Проверьте исходное обращение.';
  if (report.networkReview) return report.networkReview;
  const departmentIds = [report.route.departmentId, ...report.explicitDepartments];
  if (new Set(departmentIds.filter(Boolean)).size > 1) {
    return 'В обращении есть признаки проблем разных служб. Уточните, куда его направить.';
  }
  if (report.alternatives.length) return 'Подходят несколько тем. Уточните, что произошло.';
  if (report.place.conflict) return 'Место в описании расходится с указанным корпусом или аудиторией.';
  if (report.route.manual) return report.route.reviewReason ?? 'По описанию не удалось определить ответственное подразделение.';
  if (!report.symptom) return 'Тема распознана, но требуется уточнить, что именно произошло.';
  return '';
}

function compatibleContext(report, source) {
  const { building, room } = report.place;
  const other = source.place;
  return closeInTime(report.time, source.time)
    && (!building || !other.building || building === other.building)
    && (!room || !other.room || room === other.room);
}

function confirmedContext(report, source) {
  const { building, room, conflict } = source.place;
  return !conflict && source.zukkoStatus !== 'review' && source.zukkoStatus !== 'unavailable'
    && Boolean(building && room && building === report.place.building && room === report.place.room)
    && Number.isFinite(report.time.exact) && Number.isFinite(source.time.exact) && closeInTime(report.time, source.time);
}

function findOpenIncident(report, tasks, assessSource) {
  const candidates = [];
  for (const task of tasks) {
    if (task.status !== 'pending' && !canAttachAppeal(task)) continue;
    const sameSymptom = task.sources.map(assessSource).filter((source) => source.symptom?.id === report.symptom?.id);
    if (sameSymptom.some((source) => compatibleContext(report, source))) candidates.push({ task, sameSymptom });
  }
  if (candidates.length > 1) return { reviewReason: 'При разборе найдено несколько похожих открытых задач. Уточните, к какой относится обращение.' };
  if (!candidates.length) return {};
  const [{ task, sameSymptom }] = candidates;
  if (!canAttachAppeal(task) || task.departmentId !== report.route.departmentId || !sameSymptom.every((source) => confirmedContext(report, source))) {
    return { reviewReason: `Возможна связь с задачей ${task.id}. Уточните совпадение места, времени и исполнителя.` };
  }
  return { existingTaskId: task.id, reasons: ['Совпадают симптом, корпус и аудитория. Время обращений укладывается в два часа.'] };
}

export function queueSuggestions(state, directory) {
  const taskByAppeal = new Map(state.tasks.flatMap((task) => taskReferences(task).map((id) => [id, task])));
  const appeals = workflowAppeals(state);
  if (appeals.every((appeal) => taskByAppeal.has(appealReference(appeal)) || pendingClarification(appeal))) return [];
  const open = appeals.filter((appeal) => taskByAppeal.get(appealReference(appeal))?.status !== 'resolved' && !pendingClarification(appeal));
  const byId = new Map(open.map((appeal) => [appealReference(appeal), appeal]));
  const analysis = findIncidents([...byId].map(([id, appeal]) => id === appeal.id ? appeal : { ...appeal, id }), directory);
  const { groups } = createIncidentReport(analysis);
  const reviews = new Map(analysis.assessments.map((report) => {
    const appeal = byId.get(report.id);
    return [report.id, appeal.clarifications?.length
      ? 'Студент ответил на запрос. Проверьте уточнение и выберите действие.' : appeal.incidentReview ?? reviewReason(report)];
  }));
  const grouped = new Set();
  const suggestions = [];
  for (const group of groups) {
    const confirmedIds = group.appealIds.filter((id) => taskByAppeal.has(id) || (!byId.get(id).zukko && !reviews.get(id)));
    const appealIds = confirmedIds.filter((id) => !taskByAppeal.has(id));
    if (confirmedIds.length < 2 || !appealIds.length) continue;
    const existing = new Set(confirmedIds.map((id) => taskByAppeal.get(id)).filter(Boolean));
    const [activeTask] = existing;
    const disputedTask = activeTask && (existing.size > 1 || activeTask.departmentId !== group.route.departmentId
      || !activeTask.appealIds.every((id) => confirmedIds.includes(id)));
    for (const id of appealIds) grouped.add(id);
    suggestions.push({
      ...fromGroup(group, appealIds.map((id) => byId.get(id))), appealIds,
      reviewReason: disputedTask ? 'Обращение пересекается с уже назначенной задачей. Проверьте связь и исполнителя.' : '',
      existingTaskId: activeTask?.id,
    });
  }
  for (const report of analysis.assessments) {
    const { id, symptom, place, route } = report;
    if (grouped.has(id) || taskByAppeal.has(id)) continue;
    const appeal = byId.get(id);
    suggestions.push({
      title: symptom?.label ?? (report.category === 'unknown' ? `Обращение ${id}` : report.categoryName),
      place: [place.buildingLabel, place.roomLabel].filter(Boolean).join(' · '),
      suggestedDepartment: route.departmentId,
      nextStep: route.manual ? '' : route.nextStep,
      sources: [appeal],
      appealIds: [id],
      reviewReason: reviews.get(id),
    });
  }
  return suggestions;
}

function createTask(state, details, status) {
  const task = { ...details, id: `T-${String(state.tasks.length + 1).padStart(3, '0')}`, status };
  state.tasks.push(task);
  return task;
}

export function prepareImportedTask(state, group, sources, assessments, departments, imported = false) {
  const details = fromGroup(group, sources);
  const serializedSources = JSON.stringify(sources);
  const existing = state.tasks.find((task) => {
    const size = task.importedSourceCount ?? (task.appealIds.length ? 0 : task.sources.length);
    return size === sources.length && JSON.stringify(task.sources.slice(0, size)) === serializedSources;
  });
  if (existing) return existing;
  const review = sources.find(({ incidentReview }) => incidentReview)?.incidentReview ?? assessments.map(reviewReason).find(Boolean);
  const task = createTask(state, {
    ...details, appealIds: [], importedSourceCount: sources.length, reviewReason: review ?? '',
    ...(imported && { importedAppealIds: sources.map(({ id }) => id) }),
  }, 'pending');
  autoAssign(state, task, departments);
  return task;
}

export function assignTask(state, suggestion, departmentId, departments) {
  if (!departments.has(departmentId)) return null;
  if (suggestion.id) {
    const task = state.tasks.find(({ id }) => id === suggestion.id);
    if (task?.status !== 'pending') return null;
    if (departmentId !== task.suggestedDepartment) task.nextStep = '';
    Object.assign(task, { departmentId, status: 'assigned' });
    return task;
  }

  const sources = unassignedAppeals(state, suggestion.appealIds);
  if (!sources) return null;
  const { existingTaskId, ...details } = suggestion;
  if (departmentId !== details.suggestedDepartment) details.nextStep = '';
  const appealIds = sources.filter(({ origin }) => origin !== 'csv').map(({ id }) => id);
  const importedAppealIds = sources.filter(({ origin }) => origin === 'csv').map(({ id }) => id);
  return createTask(state, {
    ...details, appealIds, sources, departmentId, ...(importedAppealIds.length && { importedAppealIds }),
  }, 'assigned');
}

function autoAssign(state, suggestion, departments) {
  const { reviewReason, suggestedDepartment, existingTaskId, sources, reasons } = suggestion;
  if (reviewReason || !departments.has(suggestedDepartment)) return false;
  if (existingTaskId) {
    const activeTask = state.tasks.find(({ id }) => id === existingTaskId);
    appendSources(activeTask, sources);
    if (reasons?.length) activeTask.reasons = [...new Set([...(activeTask.reasons ?? []), ...reasons])];
    return true;
  }
  const task = assignTask(state, suggestion, suggestedDepartment, departments);
  if (!task) return false;
  task.automatic = true;
  return true;
}

function updateStoredQueue(task, departments) {
  let changed = false;
  for (const field of ['departmentId', 'suggestedDepartment']) {
    if (task[field] === 'digital_services' && departments.has('telecom')) {
      task[field] = 'telecom';
      changed = true;
    }
  }
  if (canAttachAppeal(task) && !departments.has(task.departmentId)) {
    task.status = 'pending';
    task.suggestedDepartment = null;
    task.reviewReason = 'Прежний получатель отсутствует в новом списке. Выберите очередь для этой задачи.';
    delete task.departmentId;
    delete task.automatic;
    return true;
  }
  if (task.status === 'pending' && task.suggestedDepartment && !departments.has(task.suggestedDepartment)) {
    task.suggestedDepartment = null;
    task.reviewReason ||= 'Для этой темы получателя выбирает диспетчер.';
    return true;
  }
  return changed;
}

export function routePendingTasks(state, directory, departments) {
  if (!departments.size) return false;
  let changed = false;
  for (const task of state.tasks) {
    if (updateStoredQueue(task, departments)) changed = true;
    if (task.status !== 'pending') continue;
    if (task.reviewReason === undefined) {
      const { assessments } = findIncidents(task.sources, directory);
      task.reviewReason = assessments.map(reviewReason).find(Boolean) ?? '';
      changed = true;
    }
    if (autoAssign(state, task, departments)) changed = true;
  }
  const assessments = new Map();
  const assessSource = (source) => {
    if (!assessments.has(source)) assessments.set(source, assessAppeal(source, directory));
    return assessments.get(source);
  };
  for (const suggestion of queueSuggestions(state, directory)) {
    const [appeal] = suggestion.sources;
    const match = appeal.zukko?.status === 'classified' && !suggestion.reviewReason
      ? findOpenIncident(assessSource(appeal), state.tasks, assessSource) : {};
    if (match.reviewReason) {
      appeal.incidentReview = match.reviewReason;
      changed = true;
    } else if (autoAssign(state, { ...suggestion, ...match }, departments)) changed = true;
  }
  return changed;
}

export function updateTask(state, id, departmentId, status, result = '') {
  const task = state.tasks.find((item) => item.id === id && item.departmentId === departmentId);
  if (!task || (status === 'inProgress' && task.status !== 'assigned')
    || (status === 'resolved' && !['assigned', 'inProgress'].includes(task.status))
    || !['inProgress', 'resolved'].includes(status)) return null;
  task.status = status;
  if (status === 'resolved') task.result = redactPersonalData(result.trim());
  return task;
}
