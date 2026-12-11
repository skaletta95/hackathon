import { checkImportedRows } from './appeals.js';
import { campusLocation } from './campus.js';
import { createIncidentReport } from './incident-report.js';
import { findIncidents } from './incidents.js';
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

function unassignedAppeals(state, ids) {
  const appeals = ids.map((id) => state.appeals.find((appeal) => appeal.id === id));
  if (!ids.length || new Set(ids).size !== ids.length || appeals.some((appeal) => !appeal || pendingClarification(appeal))
    || state.tasks.some((task) => task.appealIds.some((id) => ids.includes(id)))) return null;
  return appeals;
}

export function requestClarification(state, appealId, question) {
  const appeal = unassignedAppeals(state, [appealId])?.[0];
  const text = redactPersonalData(question.trim());
  if (!appeal || !text || text === redacted) return null;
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
  if (!task.appealIds.length) task.importedSourceCount ??= task.sources.length;
  task.appealIds.push(appeal.id);
  task.sources.push(appeal);
  return task;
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

export function queueSuggestions(state, directory) {
  const taskByAppeal = new Map(state.tasks.flatMap((task) => task.appealIds.map((id) => [id, task])));
  if (state.appeals.every((appeal) => taskByAppeal.has(appeal.id) || pendingClarification(appeal))) return [];
  const open = state.appeals.filter((appeal) => taskByAppeal.get(appeal.id)?.status !== 'resolved' && !pendingClarification(appeal));
  const byId = new Map(open.map((appeal) => [appeal.id, appeal]));
  const analysis = findIncidents(open, directory);
  const { groups } = createIncidentReport(analysis);
  const reviews = new Map(analysis.assessments.map((report) => [report.id, byId.get(report.id).clarifications?.length
    ? 'Студент ответил на запрос. Проверьте уточнение и выберите действие.' : reviewReason(report)]));
  const grouped = new Set();
  const suggestions = [];
  for (const group of groups) {
    const confirmedIds = group.appealIds.filter((id) => taskByAppeal.has(id) || !reviews.get(id));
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
    suggestions.push({
      title: symptom?.label ?? `Обращение ${id}`,
      place: [place.buildingLabel, place.roomLabel].filter(Boolean).join(' · '),
      suggestedDepartment: route.departmentId,
      nextStep: route.manual ? '' : route.nextStep,
      sources: [byId.get(id)],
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

export function prepareImportedTask(state, group, sources, assessments, departments) {
  const details = fromGroup(group, sources);
  const serializedSources = JSON.stringify(sources);
  const existing = state.tasks.find((task) => {
    const size = task.importedSourceCount ?? (task.appealIds.length ? 0 : task.sources.length);
    return size === sources.length && JSON.stringify(task.sources.slice(0, size)) === serializedSources;
  });
  if (existing) return existing;
  const review = assessments.map(reviewReason).find(Boolean);
  const task = createTask(state, { ...details, appealIds: [], importedSourceCount: sources.length, reviewReason: review ?? '' }, 'pending');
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
  return createTask(state, { ...details, sources, departmentId }, 'assigned');
}

function autoAssign(state, suggestion, departments) {
  const { reviewReason, suggestedDepartment, existingTaskId, appealIds, sources, reasons } = suggestion;
  if (reviewReason || !departments.has(suggestedDepartment)) return false;
  if (existingTaskId) {
    const activeTask = state.tasks.find(({ id }) => id === existingTaskId);
    activeTask.appealIds.push(...appealIds);
    activeTask.sources.push(...sources);
    activeTask.reasons = reasons;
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
  for (const suggestion of queueSuggestions(state, directory)) {
    if (autoAssign(state, suggestion, departments)) changed = true;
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
