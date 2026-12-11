import { campusBuildingNames, campusLocationName } from './campus.js';
import { placeOf } from './context.js';
import { appealServices } from './language.js';
import { appealReference, canAttachAppeal, pendingClarification, readWorkflow } from './workflow.js';

const byId = (id) => document.getElementById(id);
const deskButtons = [...document.querySelectorAll('[data-desk]')];
const feedback = byId('workflow-status');
const studentForm = byId('student-form');
const loginForm = byId('login-form');
const labels = {
  pending: 'На рассмотрении', clarification: 'Нужно уточнение', assigned: 'Передано в службу',
  inProgress: 'В работе', resolved: 'Выполнено',
};
export const classificationStatusLabels = {
  classified: 'Разобрано ЗУККО', pending: 'Ожидает разбора ЗУККО', review: 'ЗУККО предлагает уточнить',
  unavailable: 'ЗУККО недоступен', local: 'Локальный разбор',
};
const dateLabel = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeZone: 'Europe/Moscow' });
let state = { appeals: [], tasks: [] };
let user;
let workspaceVersion = 0;
let snapshot;
let localLegacy;
let transferFinished = false;
let departments = new Map();
const studentAppealListeners = new Set();
const importedAppealListeners = new Set();

for (const name of campusBuildingNames()) byId('student-campus-options').append(new Option(name, name));

export function subscribeToStudentAppeals(listener) {
  studentAppealListeners.add(listener);
  listener(state.appeals);
}

export function subscribeToImportedAppeals(listener) {
  importedAppealListeners.add(listener);
  listener(state.importedAppeals ?? []);
}

export function confirmCsvImport(csv) {
  return postAction('import', { csv });
}

function showFeedback(message, error = false) {
  feedback.textContent = message;
  feedback.classList.toggle('is-error', error);
}

function selectView(buttons, selected) {
  for (const button of buttons) {
    button.setAttribute('aria-pressed', String(button === selected));
    byId(button.getAttribute('aria-controls')).hidden = button !== selected;
  }
}

for (const button of deskButtons) {
  button.addEventListener('click', () => {
    selectView(deskButtons, button);
    showFeedback('');
  });
}

function element(tag, className, content = '') {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = content;
  return node;
}

function renderList(id, items, renderItem, emptyMessage) {
  byId(id).replaceChildren(...(items.length
    ? items.map(renderItem)
    : [element('p', 'panel workspace-empty', emptyMessage)]));
}

function card(title, metadata, status) {
  const article = element('article', 'panel workflow-card');
  const heading = element('div', 'workflow-card-heading');
  heading.append(element('h3', '', title));
  if (status) heading.append(element('span', `workflow-state is-${status}`, labels[status]));
  article.append(heading);
  if (metadata) article.append(element('p', 'workflow-meta', metadata));
  return article;
}

function resultText(article, task) {
  if (task?.result) article.append(element('p', 'workflow-text workflow-result', task.result));
}

function renderClassification(container, { classification, incidentId }) {
  if (!classification) return;
  const { categoryName, symptom, status } = classification;
  const category = element('p', 'workflow-classification');
  category.append(element('strong', '', 'Категория'), ` · ${categoryName}`);
  const detail = [symptom, classificationStatusLabels[status], incidentId && `Инцидент ${incidentId}`].filter(Boolean).join(' · ');
  container.append(category, element('p', 'workflow-meta', detail));
}

function renderClarifications(container, appeal) {
  for (const { question, answer } of appeal.clarifications ?? []) {
    const exchange = element('div', 'workflow-exchange');
    exchange.append(element('p', 'workflow-meta', 'Вопрос диспетчера'), element('p', 'workflow-text', question));
    if (answer) exchange.append(element('p', 'workflow-meta', 'Ответ студента'), element('p', 'workflow-text', answer));
    container.append(exchange);
  }
}

function formAction(form, caption, action, payload, success) {
  const submit = element('button', 'button primary', caption);
  submit.type = 'submit';
  form.append(submit);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    submit.disabled = true;
    const fields = Object.fromEntries(new FormData(form));
    commit(action, payload(fields), success).finally(() => { submit.disabled = false; });
  });
}

function messageField(name, caption) {
  const label = element('label', '', caption);
  const message = element('textarea', '');
  message.name = name;
  message.rows = 2;
  message.maxLength = 1000;
  message.required = true;
  label.append(message);
  return label;
}

function renderStudent() {
  const taskByAppeal = new Map(state.tasks.flatMap((task) => task.appealIds.map((id) => [id, task])));
  renderList('student-appeals', state.appeals.toReversed(), (appeal) => {
    const task = taskByAppeal.get(appeal.id);
    const place = placeOf(appeal);
    const building = campusLocationName(appeal.campusSite) ?? place.buildingLabel;
    const room = /^\d/u.test(place.roomLabel ?? '') ? `Ауд. ${place.roomLabel}` : place.roomLabel;
    const metadata = [dateLabel.format(new Date(appeal.date)), building, room, appealServices.get(appeal.service),
      departments.get(task?.departmentId)];
    const awaiting = pendingClarification(appeal);
    const article = card(appeal.id, metadata.filter(Boolean).join(' · '), awaiting ? 'clarification' : task?.status ?? 'pending');
    renderClassification(article, appeal);
    article.append(element('p', 'workflow-text', appeal.text));
    renderClarifications(article, appeal);
    if (awaiting) {
      const form = element('form', 'workspace-form clarification-form');
      const questionNumber = appeal.clarifications.length;
      form.append(messageField('answer', 'Ответ диспетчеру'));
      formAction(form, 'Отправить уточнение', 'reply', ({ answer }) => ({ id: appeal.id, questionNumber, answer }),
        ({ id }) => `Уточнение по обращению ${id} передано диспетчеру.`);
      article.append(form);
    }
    resultText(article, task);
    return article;
  }, 'Здесь появятся ваши обращения и результат работы службы.');
}

function taskCard(task, { showDepartment = false } = {}) {
  const metadata = [task.id, task.place, showDepartment && departments.get(task.departmentId),
    showDepartment && task.automatic && 'Направлено автоматически'];
  const article = card(task.title, metadata.filter(Boolean).join(' · '), task.status);
  if (task.nextStep && (task.departmentId || !task.reviewReason)) article.append(element('p', 'workflow-text', task.nextStep));
  const grouped = task.sources.length > 1 || task.reasons?.length;
  const sources = grouped ? element('details', 'workflow-sources') : article;
  if (grouped) {
    const categories = [...new Set(task.sources.map(({ classification }) => classification?.categoryName).filter(Boolean))];
    if (categories.length) {
      const category = element('p', 'workflow-classification');
      category.append(element('strong', '', categories.length === 1 ? 'Категория' : 'Категории'), ` · ${categories.join(', ')}`);
      article.append(category);
    }
    sources.append(element('summary', '', `Исходные обращения (${task.sources.length})`));
    if (task.reasons?.length) sources.append(element('p', 'workflow-meta', task.reasons.join(' ')));
    article.append(sources);
  }
  for (const source of task.sources) {
    const description = element('p', 'workflow-text');
    if (grouped) description.append(element('strong', '', source.id), ' · ');
    description.append(source.text);
    renderClassification(sources, { classification: source.classification });
    sources.append(description);
    const service = appealServices.get(source.service);
    if (service) sources.append(element('p', 'workflow-meta', service));
    renderClarifications(sources, source);
  }
  resultText(article, task);
  return article;
}

function departmentOptions(select, selected) {
  for (const [id, name] of departments) select.add(new Option(name, id));
  if (departments.has(selected)) select.value = selected;
}

function sendForm(task) {
  const form = element('form', 'route-form');
  const label = element('label', '', 'Куда направить');
  const select = element('select', '');
  select.required = true;
  select.add(new Option('Выберите подразделение', ''));
  departmentOptions(select, task.reviewReason ? null : task.suggestedDepartment);
  label.append(select);
  const send = element('button', 'button primary', 'Отправить в службу');
  send.type = 'submit';
  select.disabled = send.disabled = !departments.size;
  form.append(label, send);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const departmentId = select.value;
    send.disabled = true;
    commit('assign', { taskId: task.id, appealIds: task.appealIds, departmentId },
      ({ id }) => `Задача ${id} передана в службу.`).finally(() => { send.disabled = false; });
  });
  return form;
}

function addAppealPicker(form, sources) {
  if (sources.length === 1) return;
  const label = element('label', '', 'Обращение');
  const select = element('select', '');
  select.name = 'appealId';
  select.required = true;
  select.add(new Option('Выберите обращение', ''));
  for (const appeal of sources) select.add(new Option(appeal.id, appealReference(appeal)));
  label.append(select);
  form.append(label);
}

function dispatcherFollowups(task, activeTasks) {
  const actions = element('div', 'workflow-followups');
  const students = task.sources.filter(({ origin }) => origin !== 'csv');
  if (students.length) {
    const clarification = element('details', '');
    clarification.append(element('summary', '', 'Запросить уточнение'));
    const questionForm = element('form', 'workspace-form');
    addAppealPicker(questionForm, students);
    questionForm.append(messageField('question', 'Вопрос студенту'));
    formAction(questionForm, 'Отправить вопрос', 'ask', ({ appealId = students[0].id, question }) => ({ id: appealId, question }),
      ({ id }) => `Студенту отправлен вопрос по обращению ${id}.`);
    clarification.append(questionForm);
    actions.append(clarification);
  }

  const attachment = element('details', '');
  attachment.append(element('summary', '', 'Привязать к существующей задаче'));
  if (activeTasks.length) {
    const form = element('form', 'workspace-form');
    addAppealPicker(form, task.sources);
    const label = element('label', '', 'Открытая задача');
    const select = element('select', '');
    select.name = 'taskId';
    select.required = true;
    select.add(new Option('Выберите задачу', ''));
    for (const active of activeTasks) {
      const option = [active.id, active.title, active.place, departments.get(active.departmentId)].filter(Boolean).join(' · ');
      select.add(new Option(option, active.id));
    }
    label.append(select);
    form.append(label);
    formAction(form, 'Привязать обращение', 'attach', ({ appealId = task.appealIds[0], taskId }) => ({ id: appealId, taskId }),
      ({ id }) => `Обращение добавлено к задаче ${id}.`);
    attachment.append(form);
  } else {
    attachment.append(element('p', 'field-note', 'Сейчас нет открытых задач для привязки.'));
  }
  actions.append(attachment);
  return actions;
}

function renderDispatcher() {
  const { enabled, pending: awaitingAnalysis, unavailable, completed } = state.importAnalysis;
  const importStatus = byId('import-analysis-status');
  importStatus.textContent = [
    !enabled && 'Сервер работает с локальным разбором CSV.',
    completed > 0 && `Строк архива с результатом ЗУККО: ${completed}.`,
    awaitingAnalysis > 0 && `Ожидают разбора ЗУККО: ${awaitingAnalysis}.`,
    unavailable > 0 && `ЗУККО недоступен для строк: ${unavailable}. Они доступны в очереди диспетчера.`,
  ].filter(Boolean).join(' ');
  importStatus.hidden = !importStatus.textContent;
  byId('retry-import-analysis').hidden = !enabled || !unavailable;
  const pendingTasks = state.tasks.filter(({ status }) => status === 'pending');
  const pending = [...state.suggestions, ...pendingTasks];
  const sent = state.tasks.filter(({ status }) => status !== 'pending').reverse();
  const active = sent.filter(canAttachAppeal);
  const waiting = state.appeals.filter(pendingClarification);
  renderList('dispatcher-pending', pending, (task) => {
    const article = taskCard(task);
    if (task.reviewReason) article.append(element('p', 'workflow-text', task.reviewReason));
    article.append(sendForm(task));
    if (!task.id && task.appealIds.length) article.append(dispatcherFollowups(task, active));
    return article;
  }, 'Сейчас нет задач, для которых нужно выбрать подразделение.');
  byId('dispatcher-waiting').hidden = !waiting.length;
  renderList('dispatcher-waiting-appeals', waiting, (appeal) => taskCard({
    title: `Обращение ${appeal.id}`, place: [appeal.building, appeal.room].filter(Boolean).join(' · '),
    status: 'clarification', sources: [appeal],
  }), '');
  renderList('dispatcher-sent', sent, (task) => taskCard(task, { showDepartment: true }), 'Задач в службах пока нет.');
}

function serviceForm(task) {
  const form = element('form', 'workspace-form service-form');
  const label = element('label', '', task.appealIds.length ? 'Результат для студента (по желанию)' : 'Комментарий к выполнению (по желанию)');
  const result = element('textarea', '');
  result.rows = 2;
  result.maxLength = 1000;
  label.append(result);
  const actions = element('div', 'overview-actions');
  if (task.status === 'assigned') {
    const start = element('button', 'button secondary', 'Взять в работу');
    start.value = 'inProgress';
    actions.append(start);
  }
  const close = element('button', 'button primary', 'Отметить выполненной');
  close.value = 'resolved';
  actions.append(close);
  form.append(label, actions);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const status = event.submitter?.value ?? 'resolved';
    const buttons = [...actions.children];
    for (const button of buttons) button.disabled = true;
    commit('updateTask', { id: task.id, status, result: result.value },
      ({ id }) => status === 'resolved' ? `Задача ${id} выполнена.` : `Задача ${id} взята в работу.`)
      .finally(() => { for (const button of buttons) button.disabled = false; });
  });
  return form;
}

function renderService() {
  const tasks = state.tasks.toReversed();
  byId('service-department').textContent = departments.get(user.departmentId) ?? '';
  renderList('service-active', tasks.filter(({ status }) => status !== 'resolved'), (task) => {
    const article = taskCard(task);
    article.append(serviceForm(task));
    return article;
  }, 'У вашего подразделения нет активных задач.');
  renderList('service-completed', tasks.filter(({ status }) => status === 'resolved'), taskCard, 'Выполненных задач пока нет.');
}

function render() {
  if (user.role === 'student') renderStudent();
  if (user.role === 'dispatcher') {
    renderDispatcher();
    renderLegacyTransfer();
  }
  if (user.role === 'service') renderService();
  for (const listener of studentAppealListeners) listener(state.appeals);
  for (const listener of importedAppealListeners) listener(state.importedAppeals ?? []);
}

async function request(path, body) {
  const response = await fetch(new URL(`../api/${path}`, import.meta.url), body === undefined ? undefined : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!response.headers.get('Content-Type')?.includes('application/json')) {
    throw new Error('Для входа нужен сервер UniPulse. Откройте приложение, запущенное через Node.js.');
  }
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error), { status: response.status });
  return data;
}

async function postAction(action, payload) {
  const { result } = await request('actions', { ...payload, action });
  await sync();
  return result;
}

async function commit(action, payload, success, afterSave) {
  try {
    const record = await postAction(action, payload);
    afterSave?.(record);
    showFeedback(success(record));
  } catch (error) {
    showFeedback(error.message, true);
    if (error.status === 401 || error.status === 409) await sync();
  }
}

studentForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const fields = Object.fromEntries(new FormData(studentForm));
  const description = studentForm.elements.description;
  if (!fields.description.trim()) {
    description.setCustomValidity('Опишите, что произошло.');
    description.reportValidity();
    return;
  }
  const send = studentForm.querySelector('button');
  send.disabled = true;
  showFeedback('Разбираем обращение…');
  commit('submit', fields, ({ id, assigned }) => assigned
    ? `Обращение ${id} передано в службу.`
    : `Обращение ${id} принято.`, () => studentForm.reset())
    .finally(() => { send.disabled = false; });
});
studentForm.elements.description.addEventListener('input', ({ target }) => target.setCustomValidity(''));

export function canCreateDemoTask() {
  return Boolean(state.demo);
}

export function addImportedIncident(source, appealIds) {
  return commit('createIncidentTask', { source, appealIds },
    ({ id, status }) => status === 'pending' ? `Задача ${id} в очереди диспетчера.` : `Задача ${id} направлена в службу.`,
    () => {
      const queue = deskButtons.find(({ dataset }) => dataset.desk === 'queue');
      selectView(deskButtons, queue);
      queue.focus();
    });
}

async function sync({ background = false } = {}) {
  const isEditing = () => document.activeElement?.matches('form textarea, form input, form select');
  if (background && isEditing()) return;
  const version = ++workspaceVersion;
  try {
    const next = await request('workspace');
    if (version !== workspaceVersion) return;
    if (user && user.login !== next.user.login) { window.location.reload(); return; }
    if (background && isEditing()) return;
    const nextSnapshot = JSON.stringify(next);
    if (snapshot === nextSnapshot) return;
    snapshot = nextSnapshot;
    state = next;
    user = state.user;
    departments = new Map(state.queues);
    byId('sign-in').hidden = true;
    byId('session-account').hidden = false;
    for (const role of ['student', 'dispatcher', 'service']) byId(`${role}-cabinet`).hidden = user.role !== role;
    const roleLabel = { student: 'Студент', dispatcher: 'Диспетчер', service: departments.get(user.departmentId) }[user.role];
    byId('session-label').textContent = `${roleLabel} · ${user.login}`;
    render();
  } catch (error) {
    if (version !== workspaceVersion) return;
    if (error.status === 401) {
      if (user) window.location.reload();
      return;
    }
    showFeedback(error.message, true);
  }
}

loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = loginForm.querySelector('button');
  button.disabled = true;
  try {
    await request('login', Object.fromEntries(new FormData(loginForm)));
    loginForm.reset();
    showFeedback('');
    await sync();
  } catch (error) {
    showFeedback(error.message, true);
  } finally {
    button.disabled = false;
  }
});

byId('logout').addEventListener('click', async () => {
  try {
    await request('logout', {});
    window.location.reload();
  } catch (error) {
    showFeedback(error.message, true);
  }
});

function renderLegacyTransfer() {
  if (transferFinished) return;
  try {
    localLegacy ??= readWorkflow(localStorage);
  } catch {
    return;
  }
  const { appeals, tasks, importedAppeals = [] } = localLegacy;
  if (!appeals.length && !tasks.length && !importedAppeals.length) return;
  byId('legacy-transfer').hidden = false;
  byId('legacy-counts').textContent = `Обращений: ${appeals.length} · Задач: ${tasks.length} · Строк CSV: ${importedAppeals.length}`;
  const select = byId('legacy-owner');
  const selected = select.value;
  select.replaceChildren(new Option('Выберите студента', ''), ...state.students.map((login) => new Option(login, login)));
  if (state.students.includes(selected)) select.value = selected;
  select.required = Boolean(appeals.length);
  byId('legacy-owner-label').hidden = !appeals.length;
}

formAction(byId('legacy-form'), 'Перенести на сервер', 'migrate', ({ owner }) => ({ owner, legacy: localLegacy }), (result) => {
  transferFinished = true;
  byId('legacy-transfer').hidden = true;
  return `Перенос завершён. Обращений: ${result.appeals} · Задач: ${result.tasks} · Строк CSV: ${result.imports}`;
});

sync();
byId('retry-import-analysis').addEventListener('click', (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  commit('retryImportAnalysis', {}, ({ queued }) => `Отправлено на повторный разбор: ${queued}.`)
    .finally(() => { button.disabled = false; });
});
setInterval(() => { if (user && !document.hidden) sync({ background: true }); }, 4000);
document.addEventListener('visibilitychange', () => { if (user && !document.hidden) sync(); });
