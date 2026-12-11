import { exportAppeals } from './appeals.js';
import { createIncidentReport, exportClassifiedAppeals, exportIncidents } from './incident-report.js';
import { allSites, campusLocationName, campusPoint, createCampusView, locateAppeal, needsLocation } from './campus.js';
import { apiOrigin } from './analysis-config.js';

const byId = (id) => document.getElementById(id);
byId('external-analysis-note').hidden = !apiOrigin;
const form = byId('upload-form');
const fileInput = byId('file');
const dropZone = byId('drop-zone');
const chooseFile = byId('choose-file');
const run = byId('run');
const demo = byId('demo');
const uploadButton = byId('toggle-upload');
const uploadPanel = byId('import-layout');
const demoExample = byId('demo-example');
const status = byId('status');
const results = byId('results');
const overview = byId('overview');
const groupDetail = byId('group-detail');
const campusResults = byId('campus-results');
const incidentRows = byId('incident-rows');
const appealsList = byId('appeals');
const rejectionRows = byId('rejected-rows');
const download = byId('download');
const downloadClassified = byId('download-classified');
const downloadIncidents = byId('download-incidents');
const categoryFilter = byId('category-filter');
const categorySelect = byId('category');
const retryZukko = byId('retry-zukko');
const more = byId('more');
const number = new Intl.NumberFormat('ru-RU');
const pageSize = 25;

let file;
let worker;
let isDemoRun = false;
let busy = false;
let appeals = [];
let visibleAppeals = [];
let appealsById = new Map();
let appealSites = new Map();
let assessments = new Map();
let groups = new Map();
let selectedGroup = null;
let groupButton = null;
let selectedSite = allSites;
let campusCounts = null;

const renderCampusView = createCampusView(byId('map-world'), byId('campus-list'), selectSite);
renderCampusView(campusCounts, selectedSite);

function showUpload(open) {
  uploadPanel.hidden = !open;
  uploadButton.setAttribute('aria-expanded', String(open));
  uploadButton.textContent = open ? 'Скрыть импорт' : 'Загрузить CSV';
}

uploadButton.addEventListener('click', () => {
  showUpload(uploadPanel.hidden);
  if (!uploadPanel.hidden) fileInput.focus();
});

function showStatus(message, isError = false) {
  status.classList.toggle('is-error', isError);
  status.textContent = message;
}

function setBusy(next) {
  busy = next;
  run.disabled = busy || !file;
  demo.disabled = busy;
  uploadButton.disabled = busy;
  fileInput.disabled = busy;
  retryZukko.disabled = busy;
  if (busy) chooseFile.setAttribute('aria-disabled', 'true');
  else chooseFile.removeAttribute('aria-disabled');
}

function clearResults() {
  results.hidden = true;
  overview.hidden = false;
  groupDetail.hidden = true;
  selectedGroup = null;
  groupButton = null;
  appeals = [];
  visibleAppeals = [];
  appealsById.clear();
  appealSites.clear();
  assessments.clear();
  groups.clear();
  incidentRows.replaceChildren();
  byId('group-appeals').replaceChildren();
  byId('group-reviews').replaceChildren();
  appealsList.replaceChildren();
  rejectionRows.replaceChildren();
  categorySelect.replaceChildren();
  selectedSite = allSites;
  campusCounts = null;
  renderCampusView(campusCounts, selectedSite);
  byId('map-source').textContent = 'Данные не загружены';
  byId('campus-total').textContent = 'Загрузите CSV или откройте демо.';
  byId('campus-note').textContent = '';
  campusResults.hidden = true;
}

function selectFile(nextFile) {
  worker?.terminate();
  worker = null;
  file = nextFile;
  clearResults();
  byId('file-label').textContent = file?.name ?? 'Перетащите CSV сюда';
  chooseFile.textContent = file ? 'Заменить файл' : 'Выбрать CSV';
  run.disabled = !file;
  showStatus(file ? 'Файл выбран.' : '');
}

fileInput.addEventListener('change', () => selectFile(fileInput.files[0]));

dropZone.addEventListener('dragover', (event) => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = busy ? 'none' : 'copy';
  dropZone.classList.toggle('is-dragging', !busy);
});

dropZone.addEventListener('dragleave', (event) => {
  if (!dropZone.contains(event.relatedTarget)) dropZone.classList.remove('is-dragging');
});

dropZone.addEventListener('drop', (event) => {
  event.preventDefault();
  dropZone.classList.remove('is-dragging');
  if (busy) return;

  const files = event.dataTransfer.files;
  if (files.length === 1) {
    fileInput.value = '';
    selectFile(files[0]);
  } else if (files.length > 1) {
    showStatus('Выберите один CSV для обработки.', true);
  }
});

function renderAssessment(card, assessment, sourceText) {
  const facts = card.querySelector('.appeal-analysis');
  const group = groups.get(assessment.groupId);
  const route = group?.route ?? assessment.route;
  const addFact = (label, value) => {
    const term = document.createElement('dt');
    const description = document.createElement('dd');
    term.textContent = label;
    description.textContent = value;
    facts.append(term, description);
  };

  addFact('Тема', assessment.categoryName);
  if (assessment.classificationError) addFact('Ошибка разбора', assessment.classificationError);
  if (assessment.excerpt !== sourceText) addFact('Суть обращения', assessment.excerpt);
  addFact('Симптом', assessment.symptom?.label ?? 'Требует уточнения');
  if (assessment.place.buildingFromText || assessment.place.roomFromText) {
    const place = [assessment.place.buildingLabel, assessment.place.roomLabel].filter(Boolean).join(' · ');
    addFact('Место по тексту', place);
  }
  if (assessment.place.conflict) addFact('Место', 'В сообщении есть расхождение. Уточните место события.');
  if (assessment.time.fromText) addFact('Время по тексту', assessment.time.exact === null
    ? assessment.time.day
    : new Date(assessment.time.exact).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' }));

  if (group) {
    addFact('Гипотеза', group.hypothesis);
    addFact('Связанные обращения', `${number.format(group.size)} · ${group.appealIds.join(', ')}`);
    addFact('Основания связи', group.reasons.join(' '));
    const examples = group.evidence.filter(({ id }) => id !== assessment.id).slice(0, 2);
    addFact('Примеры', examples.map(({ id, excerpt }) => `${id} — «${excerpt}»`).join('\n'));
    addFact('Что уточнить', group.verification);
  } else if (assessment.candidates.length) {
    const explanations = assessment.candidates.map(({ groupId, reason }) => {
      const candidate = groups.get(groupId);
      return `${candidate.appealIds.join(', ')} · ${candidate.symptom.label}. ${reason}`;
    });
    addFact('Спорные связи', explanations.join('\n'));
  } else {
    addFact('Группировка', 'Вне группы');
  }

  addFact('Подразделение', route.departmentName ?? 'Уточнить вручную');
  addFact('Следующий шаг', route.nextStep);
}

function createAppealCard(appeal, assessment) {
  const card = byId('appeal-template').content.cloneNode(true);
  card.querySelector('.appeal-id').textContent = appeal.id;
  const date = card.querySelector('.appeal-date');
  date.dateTime = appeal.date;
  date.textContent = appeal.date.replace('T', ' ');
  const location = appealSites.get(appeal.id);
  const knownBuilding = location === needsLocation.id ? null : campusLocationName(location);
  const buildingFromText = assessments.get(appeal.id)?.place.buildingFromText;
  const sourceBuilding = /^\d+$/u.test(appeal.building ?? '') ? `Корпус ${appeal.building}` : appeal.building;
  const building = knownBuilding ? `${knownBuilding}${buildingFromText ? ' (по тексту)' : ''}` : sourceBuilding ?? 'Корпус не указан';
  const room = appeal.room ? (/^\d/u.test(appeal.room) ? `Ауд. ${appeal.room}` : appeal.room) : 'Аудитория не указана';
  card.querySelector('.appeal-place').textContent = `${building} · ${room}`;
  card.querySelector('.appeal-text').textContent = appeal.text;
  if (assessment) {
    renderAssessment(card, assessment, appeal.text);
  } else {
    card.querySelector('.appeal-analysis').remove();
  }
  return card;
}

function renderAppealsPage() {
  const start = appealsList.children.length;
  const page = document.createDocumentFragment();

  for (const appeal of visibleAppeals.slice(start, start + pageSize)) {
    page.append(createAppealCard(appeal, assessments.get(appeal.id)));
  }

  appealsList.append(page);
  more.hidden = appealsList.children.length >= visibleAppeals.length;
  return appealsList.children[start];
}

more.addEventListener('click', () => renderAppealsPage()?.querySelector('summary').focus());

function showGroup(group, opener) {
  selectedGroup = group;
  groupButton = opener;
  const fields = {
    'group-hypothesis': group.hypothesis,
    'group-category': group.categoryName,
    'group-place': group.placeLabel,
    'group-period': group.periodLabel,
    'group-size': number.format(group.size),
    'group-verification': group.verification,
    'group-department': group.departmentLabel,
    'group-next-step': group.route.nextStep,
  };
  for (const [id, value] of Object.entries(fields)) byId(id).textContent = value;

  const reasons = document.createDocumentFragment();
  for (const reason of group.reasons) {
    const item = document.createElement('li');
    item.textContent = reason;
    reasons.append(item);
  }
  byId('group-reasons').replaceChildren(reasons);

  const linked = group.appealIds.map((id) => createAppealCard(appealsById.get(id)));
  byId('group-appeals').replaceChildren(...linked);

  const disputed = group.reviews.map(({ id, reason }) => {
    const card = createAppealCard(appealsById.get(id));
    const note = document.createElement('span');
    note.className = 'review-reason';
    note.textContent = assessments.get(id)?.route.manual
      ? `${reason} Уточните подразделение для этого обращения вручную.`
      : reason;
    card.querySelector('summary').append(note);
    return card;
  });
  byId('group-reviews').replaceChildren(...disputed);
  byId('no-reviews').hidden = disputed.length > 0;

  overview.hidden = true;
  groupDetail.hidden = false;
  campusResults.href = '#group-hypothesis';
  byId('group-hypothesis').focus();
}

function showOverview() {
  groupDetail.hidden = true;
  overview.hidden = false;
  selectedGroup = null;
  campusResults.href = '#results-title';
  const opener = groupButton;
  groupButton = null;
  return opener;
}

byId('back-to-overview').addEventListener('click', () => showOverview()?.focus());

function matchesSelectedSite(id) {
  const location = appealSites.get(id);
  return selectedSite === allSites || selectedSite === location || selectedSite === campusPoint(location);
}

function renderIncidentRows() {
  const rows = document.createDocumentFragment();
  for (const group of groups.values()) {
    if (!group.appealIds.some(matchesSelectedSite)) continue;
    const row = rows.appendChild(document.createElement('tr'));
    const title = row.insertCell();
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'incident-link';
    button.textContent = group.symptom.label;
    button.addEventListener('click', () => showGroup(group, button));
    const category = document.createElement('span');
    category.className = 'incident-category';
    category.textContent = group.categoryName;
    title.append(button, category);
    row.insertCell().textContent = group.placeLabel;
    row.insertCell().textContent = group.periodLabel;
    row.insertCell().textContent = number.format(group.size);
    row.insertCell().textContent = group.departmentLabel;
  }
  const hasRows = rows.childElementCount > 0;
  incidentRows.replaceChildren(rows);
  byId('incident-list').hidden = !hasRows;
  byId('no-incidents').hidden = hasRows;
  byId('no-incidents').textContent = selectedSite === allSites
    ? 'По загруженным обращениям не выявлено групп.'
    : 'В этой выборке групп инцидентов нет.';
  downloadIncidents.disabled = !groups.size;
}

function renderResultScope() {
  const filtered = selectedSite !== allSites;
  const label = campusLocationName(selectedSite) ?? '';
  byId('incidents-scope').hidden = !filtered;
  byId('incidents-scope').textContent = label;
  const scopedAppeals = filtered ? appeals.filter(({ id }) => matchesSelectedSite(id)) : appeals;
  const categories = new Map();
  for (const { id } of scopedAppeals) {
    const { category, categoryName } = assessments.get(id);
    if (!categories.has(category)) categories.set(category, { name: categoryName, count: 0 });
    categories.get(category).count += 1;
  }
  const selectedCategory = categorySelect.value;
  const options = [...categories].sort(([, left], [, right]) => left.name.localeCompare(right.name, 'ru'));
  categorySelect.replaceChildren(
    new Option(`Все категории · ${number.format(scopedAppeals.length)}`, ''),
    ...options.map(([category, { name, count }]) => new Option(`${name} · ${number.format(count)}`, category)),
  );
  if (categories.has(selectedCategory)) categorySelect.value = selectedCategory;
  categoryFilter.hidden = !scopedAppeals.length;
  visibleAppeals = categorySelect.value
    ? scopedAppeals.filter(({ id }) => assessments.get(id).category === categorySelect.value)
    : scopedAppeals;
  byId('appeals-description').textContent = visibleAppeals.length
    ? 'Откройте обращение по исходному ID, чтобы сверить выводы анализа с текстом.'
    : 'В этой выборке нет принятых обращений.';
  appealsList.replaceChildren();
  renderIncidentRows();
  renderAppealsPage();
}

categorySelect.addEventListener('change', renderResultScope);

function selectSite(site) {
  selectedSite = selectedSite === site ? allSites : site;
  renderCampusView(campusCounts, selectedSite);
  if (results.hidden) return;
  if (!groupDetail.hidden) showOverview();
  renderResultScope();
}

function renderResults(result, isDemo) {
  appeals = result.appeals;
  appealsById = new Map(appeals.map((appeal) => [appeal.id, appeal]));
  assessments = new Map(result.analysis.assessments.map((assessment) => [assessment.id, assessment]));
  const report = createIncidentReport(result.analysis);
  groups = new Map(report.groups.map((group) => [group.id, group]));
  campusCounts = new Map([[allSites, appeals.length]]);
  for (const appeal of appeals) {
    const location = locateAppeal(appeal, assessments.get(appeal.id)?.place);
    const point = campusPoint(location);
    appealSites.set(appeal.id, location);
    campusCounts.set(location, (campusCounts.get(location) ?? 0) + 1);
    if (point !== location) campusCounts.set(point, (campusCounts.get(point) ?? 0) + 1);
  }
  const unplaced = campusCounts.get(needsLocation.id) ?? 0;
  const mappedCount = appeals.length - unplaced;
  byId('map-source').textContent = isDemo ? 'Демонстрационные данные' : 'Загруженный CSV';
  byId('campus-total').textContent = `На карте ${number.format(mappedCount)} из ${number.format(appeals.length)} обращений`;
  byId('campus-note').textContent = unplaced
    ? 'Для записей с неясным местом укажите корпус, его номер или адрес в столбце building.'
    : '';
  renderCampusView(campusCounts, selectedSite);
  const example = isDemo && report.groups.find(({ appealIds }) => appealIds.includes('H001'));
  demoExample.hidden = !example;
  demoExample.onclick = example ? () => showGroup(example, demoExample) : null;
  byId('processed').textContent = number.format(result.summary.processed);
  byId('group-count').textContent = number.format(groups.size);
  byId('outside-groups').textContent = number.format(report.outsideGroups);
  byId('incomplete').textContent = number.format(result.summary.incompleteLocation);
  byId('rejected-count').textContent = number.format(result.rejected.length);

  const rows = document.createDocumentFragment();
  for (const rejection of result.rejected) {
    const row = rows.appendChild(document.createElement('tr'));
    row.insertCell().textContent = rejection.line;
    row.insertCell().textContent = rejection.reason;
  }
  rejectionRows.replaceChildren(rows);
  byId('rejections').hidden = !result.rejected.length;
  download.disabled = !appeals.length;
  downloadClassified.hidden = !result.zukko;
  retryZukko.hidden = !result.zukko?.failed;
  byId('zukko-results').hidden = !appeals.length;
  if (result.zukko) {
    const { classified, failed } = result.zukko;
    byId('zukko-results').textContent = `Zukko обработал ${number.format(classified)} из ${number.format(appeals.length)}. Ошибок: ${number.format(failed)}.`;
  } else byId('zukko-results').textContent = 'Локальный разбор.';
  renderResultScope();
  results.hidden = false;
  campusResults.href = '#results-title';
  campusResults.hidden = false;
  showUpload(false);
  byId('map-title').focus();
}

const progress = {
  validating: 'Проверяем строки и скрываем персональные данные…',
  analyzing: 'Анализируем принятые записи…',
  connecting: 'Подключаемся к серверу классификации…',
};

function analyzeFile(isDemo = false) {
  if (!file || busy) return;

  clearResults();
  setBusy(true);
  showStatus('Читаем CSV…');

  worker?.terminate();
  isDemoRun = isDemo;

  function showFailure() {
    worker?.terminate();
    worker = null;
    setBusy(false);
    showStatus('Не удалось запустить обработку. Обновите страницу и попробуйте снова.', true);
  }

  try {
    worker = new Worker(new URL('./import-worker.js', import.meta.url), { type: 'module' });
    worker.addEventListener('message', ({ data }) => {
      if (data.type in progress) {
        showStatus(progress[data.type]);
        return;
      }
      if (data.type === 'classifying') {
        const message = `Zukko: обработано ${number.format(data.completed)} из ${number.format(data.total)}.`;
        showStatus(message);
        if (!results.hidden) byId('zukko-results').textContent = message;
        return;
      }

      setBusy(false);
      if (data.type === 'failed') {
        showStatus(data.message, true);
      } else {
        renderResults(data, isDemoRun);
        showStatus(appeals.length ? 'Обработка завершена.' : 'Нет принятых обращений.', !appeals.length);
      }
    });
    worker.addEventListener('error', showFailure);
    worker.addEventListener('messageerror', showFailure);
    worker.postMessage(file);
  } catch {
    showFailure();
  }
}

retryZukko.addEventListener('click', () => {
  if (busy || !worker) return;
  setBusy(true);
  worker.postMessage('retry-zukko');
});

form.addEventListener('submit', (event) => {
  event.preventDefault();
  analyzeFile();
});

demo.addEventListener('click', async () => {
  if (busy) return;
  setBusy(true);
  showStatus('Загружаем демонстрационные обращения…');

  let demoFile;
  try {
    const response = await fetch(new URL('../data/holdout/appeals.csv', import.meta.url));
    if (!response.ok) throw new Error('Demo CSV unavailable');
    demoFile = new File([await response.blob()], 'Демонстрационные обращения.csv', { type: 'text/csv' });
  } catch {
    showStatus('Не удалось загрузить демо. Попробуйте ещё раз или загрузите свой CSV.', true);
    return;
  } finally {
    setBusy(false);
  }

  fileInput.value = '';
  selectFile(demoFile);
  analyzeFile(true);
});

function downloadCsv(csv, filename) {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

download.addEventListener('click', () => downloadCsv(exportAppeals(appeals), 'appeals-prepared.csv'));
downloadClassified.addEventListener('click', () => downloadCsv(exportClassifiedAppeals(appeals, assessments), 'unipulse-classified-appeals.csv'));
downloadIncidents.addEventListener('click', () => downloadCsv(exportIncidents([...groups.values()]), 'unipulse-incidents.csv'));
byId('download-group').addEventListener('click', () => {
  if (selectedGroup) downloadCsv(exportIncidents([selectedGroup]), `unipulse-${selectedGroup.id}.csv`);
});
