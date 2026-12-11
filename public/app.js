import { exportAppeals } from './appeals.js';
import { createIncidentReport, exportClassifiedAppeals, exportIncidents } from './incident-report.js';
import { allSites, campusLocationName, campusPoint, createCampusView, indexCampusAppeals, needsLocation } from './campus.js';
import { placeOf } from './context.js';
import { initCsvImport, runCsvJob } from './csv-import.js';
import { addImportedIncident, canCreateDemoTask, classificationStatusLabels, subscribeToImportedAppeals, subscribeToStudentAppeals } from './workspaces.js';

const byId = (id) => document.getElementById(id);
const demo = byId('demo');
const demoExample = byId('demo-example');
const status = byId('status');
const results = byId('results');
const overview = byId('overview');
const groupDetail = byId('group-detail');
const campusResults = byId('campus-results');
const studentMapResults = byId('student-map-results');
const studentMapAppeals = byId('student-map-appeals');
const studentMapMore = byId('student-map-more');
const downloadStudent = byId('download-student');
const incidentRows = byId('incident-rows');
const appealsList = byId('appeals');
const download = byId('download');
const downloadClassified = byId('download-classified');
const downloadIncidents = byId('download-incidents');
const downloadGroup = byId('download-group');
const reportSource = byId('report-source');
const reportGroup = byId('report-group');
const more = byId('more');
const number = new Intl.NumberFormat('ru-RU');
const pageSize = 25;

let appeals = [];
let visibleAppeals = [];
let appealsById = new Map();
let csvCampus = null;
let renderedCsv;
let savedAppeals = [];
let savedSnapshot;
let savedResult;
let savedAnalysis;
let savedAnalysisError = '';
let demoResult;
let assessments = new Map();
let groups = new Map();
let selectedGroup = null;
let groupButton = null;
let selectedSite = allSites;
let studentSite = allSites;
let mapSource = 'student';
let studentAppeals = [];
let visibleStudentAppeals = [];
let studentPlaces = new Map();
let studentCampus = indexCampusAppeals(studentAppeals, studentPlaces);
let studentAppealsSnapshot;

const renderCampusView = createCampusView(byId('map-world'), byId('campus-list'), selectSite);

function renderCampus() {
  const showCsv = mapSource !== 'student';
  const { counts } = showCsv ? csvCampus : studentCampus;
  const unplaced = counts.get(needsLocation.id) ?? 0;
  const total = counts.get(allSites);
  const mappedCount = total - unplaced;
  renderCampusView(counts, showCsv ? selectedSite : studentSite);
  byId('campus-total').textContent = total || showCsv
    ? `На карте ${number.format(mappedCount)} из ${number.format(total)} обращений`
    : 'Обращений с сайта пока нет.';
  byId('campus-note').textContent = unplaced ? (showCsv
    ? 'Для записей с неясным местом укажите корпус, его номер или адрес в столбце building.'
    : 'Обращения без известного корпуса собраны в разделе «Уточнить место».') : '';
  campusResults.hidden = !total && !showCsv;
  campusResults.href = showCsv ? (groupDetail.hidden ? '#results-title' : '#group-hypothesis') : '#student-map-title';
  byId('campus-results-label').textContent = showCsv ? 'К результатам анализа' : 'К обращениям';
}

function renderCampusSources() {
  const hasCsv = Boolean(savedAppeals.length || demoResult);
  byId('map-source').hidden = hasCsv;
  byId('map-sources').hidden = !hasCsv;
  byId('map-show-csv').hidden = !savedAppeals.length;
  byId('map-show-csv').disabled = !savedResult;
  byId('map-show-demo').hidden = !demoResult;
  byId('map-show-student').setAttribute('aria-pressed', String(mapSource === 'student'));
  byId('map-show-csv').setAttribute('aria-pressed', String(mapSource === 'imports'));
  byId('map-show-demo').setAttribute('aria-pressed', String(mapSource === 'demo'));
}

function switchCampusSource(source) {
  const next = source === 'demo' ? demoResult : savedResult;
  const showCsv = source !== 'student' && Boolean(next);
  mapSource = showCsv ? source : 'student';
  if (showCsv && next !== renderedCsv) renderResults(next, source === 'demo');
  studentMapResults.hidden = showCsv;
  results.hidden = !showCsv;
  renderCampusSources();
  renderCampus();
}

byId('map-show-student').addEventListener('click', () => switchCampusSource('student'));
byId('map-show-csv').addEventListener('click', () => switchCampusSource('imports'));
byId('map-show-demo').addEventListener('click', () => switchCampusSource('demo'));

function showStatus(message, isError = false) {
  status.classList.toggle('is-error', isError);
  status.textContent = message;
}

function renderAssessment(card, assessment, appeal) {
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

  addFact('Категория', appeal.classification?.categoryName ?? assessment.categoryName);
  const classificationStatus = classificationStatusLabels[appeal.classification?.status ?? 'local'];
  if (classificationStatus) addFact('Разбор', classificationStatus);
  if (appeal.incidentId) addFact('Задача службы', appeal.incidentId);
  if (assessment.excerpt !== appeal.text) addFact('Суть обращения', assessment.excerpt);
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

function createAppealCard(appeal, assessment, campus = csvCampus, place = assessments.get(appeal.id)?.place) {
  const card = byId('appeal-template').content.cloneNode(true);
  card.querySelector('.appeal-id').textContent = appeal.id;
  const date = card.querySelector('.appeal-date');
  date.dateTime = appeal.date;
  date.textContent = appeal.date.replace('T', ' ');
  const location = campus.locations.get(appeal.id);
  const knownBuilding = location === needsLocation.id ? null : campusLocationName(location);
  const buildingFromText = place?.buildingFromText;
  const sourceBuilding = /^\d+$/u.test(appeal.building ?? '') ? `Корпус ${appeal.building}` : appeal.building;
  const building = knownBuilding ? `${knownBuilding}${buildingFromText ? ' (по тексту)' : ''}` : sourceBuilding ?? 'Корпус не указан';
  const sourceRoom = place?.roomLabel || appeal.room;
  const room = sourceRoom ? (/^\d/u.test(sourceRoom) ? `Ауд. ${sourceRoom}` : sourceRoom) : 'Аудитория не указана';
  card.querySelector('.appeal-place').textContent = `${building} · ${room}`;
  const category = card.querySelector('.appeal-category');
  category.textContent = appeal.classification?.categoryName ?? assessment?.categoryName ?? '';
  category.hidden = !category.textContent;
  card.querySelector('.appeal-text').textContent = appeal.text;
  if (assessment) {
    renderAssessment(card, assessment, appeal);
  } else if (appeal.classification) {
    const facts = card.querySelector('.appeal-analysis');
    for (const [label, value] of [
      ['Категория', appeal.classification.categoryName], ['Симптом', appeal.classification.symptom],
      ['Разбор', classificationStatusLabels[appeal.classification.status]], ['Задача службы', appeal.incidentId],
    ]) {
      if (!value) continue;
      const term = document.createElement('dt');
      const description = document.createElement('dd');
      term.textContent = label;
      description.textContent = value;
      facts.append(term, description);
    }
  } else {
    card.querySelector('.appeal-analysis').remove();
  }
  return card;
}

function renderAppealsPage(list, items, button, renderCard) {
  const start = list.children.length;
  const page = document.createDocumentFragment();

  for (const appeal of items.slice(start, start + pageSize)) {
    page.append(renderCard(appeal));
  }

  list.append(page);
  button.hidden = list.children.length >= items.length;
  return list.children[start];
}

function renderCsvPage() {
  return renderAppealsPage(appealsList, visibleAppeals, more, (appeal) => createAppealCard(appeal, assessments.get(appeal.id)));
}

function renderStudentPage() {
  return renderAppealsPage(studentMapAppeals, visibleStudentAppeals, studentMapMore,
    (appeal) => createAppealCard(appeal, undefined, studentCampus, studentPlaces.get(appeal.id)));
}

more.addEventListener('click', () => renderCsvPage()?.querySelector('summary').focus());
studentMapMore.addEventListener('click', () => renderStudentPage()?.querySelector('summary').focus());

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
  byId('prepare-group').hidden = mapSource === 'demo' && !canCreateDemoTask();
  campusResults.href = '#group-hypothesis';
  reportSource.value = mapSource;
  renderReports(group.id);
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

function matchesSite(site, location) {
  return site === allSites || site === location || site === campusPoint(location);
}

function matchesSelectedSite(id) {
  return matchesSite(selectedSite, csvCampus.locations.get(id));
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
}

function renderResultScope() {
  const filtered = selectedSite !== allSites;
  const label = campusLocationName(selectedSite) ?? '';
  byId('incidents-scope').hidden = !filtered;
  byId('incidents-scope').textContent = label;
  visibleAppeals = filtered ? appeals.filter(({ id }) => matchesSelectedSite(id)) : appeals;
  byId('appeals-description').textContent = visibleAppeals.length
    ? 'Откройте обращение по исходному ID, чтобы сверить выводы анализа с текстом.'
    : 'В этой выборке нет принятых обращений.';
  appealsList.replaceChildren();
  renderIncidentRows();
  renderCsvPage();
}

function renderStudentMapAppeals() {
  visibleStudentAppeals = studentAppeals.filter(({ id }) => matchesSite(studentSite, studentCampus.locations.get(id)));
  const label = campusLocationName(studentSite);
  const count = visibleStudentAppeals.length;
  byId('student-map-description').textContent = count
    ? [label, `Найдено: ${number.format(count)}`].filter(Boolean).join(' · ')
    : [label, 'В этой выборке пока нет обращений.'].filter(Boolean).join(' · ');
  studentMapAppeals.replaceChildren();
  downloadStudent.disabled = !count;
  byId('report-student-scope').textContent = `${label ?? 'Все площадки'} · ${number.format(count)} записей. Фильтр задаётся на карте.`;
  renderStudentPage();
}

function selectSite(site) {
  if (mapSource === 'student') {
    studentSite = studentSite === site ? allSites : site;
    renderCampus();
    renderStudentMapAppeals();
    return;
  }
  selectedSite = selectedSite === site ? allSites : site;
  if (!groupDetail.hidden) showOverview();
  renderCampus();
  renderResultScope();
}

function renderResults(result, isDemo) {
  renderedCsv = result;
  selectedSite = allSites;
  showOverview();
  appeals = result.appeals;
  appealsById = new Map(appeals.map((appeal) => [appeal.id, appeal]));
  assessments = new Map(result.analysis.assessments.map((assessment) => [assessment.id, assessment]));
  const { report } = result;
  groups = new Map(report.groups.map((group) => [group.id, group]));
  csvCampus = indexCampusAppeals(appeals, new Map(result.analysis.assessments.map(({ id, place }) => [id, place])));
  const example = isDemo && report.groups.find(({ appealIds }) => appealIds.includes('H001'));
  demoExample.hidden = !example;
  demoExample.onclick = example ? () => showGroup(example, demoExample) : null;
  byId('processed').textContent = number.format(result.summary.processed);
  byId('group-count').textContent = number.format(groups.size);
  byId('outside-groups').textContent = number.format(report.outsideGroups);
  byId('incomplete').textContent = number.format(result.summary.incompleteLocation);
  renderResultScope();
}

function renderMapStatus() {
  if (savedAnalysisError) showStatus(savedAnalysisError, true);
  else showStatus(savedAppeals.length && !savedResult ? 'Анализируем импортированные обращения…' : '');
}

function openMap() {
  document.querySelector('[data-desk="analysis"]').click();
  byId('map-title').focus();
}

const showImportStatus = initCsvImport(async () => {
  openMap();
  await savedAnalysis;
  if (savedResult && !byId('dispatcher-analysis').closest('[hidden]')) switchCampusSource('imports');
});

demo.addEventListener('click', async () => {
  demo.disabled = true;
  showImportStatus('Загружаем демонстрационные обращения…');
  try {
    const response = await fetch(new URL('../data/holdout/appeals.csv', import.meta.url));
    if (!response.ok) throw new Error('Demo CSV unavailable');
    const data = await runCsvJob(await response.blob());
    demoResult = { ...data, report: createIncidentReport(data.analysis) };
    if (!savedAppeals.length) reportSource.value = 'demo';
    renderReports();
    renderCampusSources();
    showImportStatus('Демонстрационный набор открыт в разделе «Карта и анализ».');
    if (!byId('dispatcher-import').closest('[hidden]')) {
      switchCampusSource('demo');
      openMap();
    }
  } catch {
    showImportStatus('Не удалось загрузить демо. Повторите попытку.', true);
  } finally {
    demo.disabled = false;
  }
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

function reportCsvAppeals() {
  return reportSource.value === 'demo' ? demoResult?.appeals ?? [] : savedAppeals;
}

function reportCsvGroups() {
  return reportCsvResult()?.report.groups ?? [];
}

function reportCsvResult() {
  return reportSource.value === 'demo' ? demoResult : savedResult;
}

function renderReports(groupId = reportGroup.value) {
  const demoOption = reportSource.querySelector('option[value="demo"]');
  demoOption.disabled = demoOption.hidden = !demoResult;
  const rows = reportCsvAppeals();
  const incidentGroups = reportCsvGroups();
  const sourceStatus = reportSource.value === 'imports' && (savedAnalysisError || (rows.length && !savedResult && 'Анализируем импорт…'));
  byId('report-csv-status').textContent = sourceStatus || (rows.length
    ? `Обращений: ${number.format(rows.length)} · Групп: ${number.format(incidentGroups.length)}`
    : 'Импортируйте файл, чтобы собрать отчёт.');
  reportGroup.replaceChildren(new Option('Выберите группу', ''));
  for (const group of incidentGroups) {
    reportGroup.add(new Option(`${group.symptom.label} · ${group.placeLabel} · ${group.periodLabel}`, group.id));
  }
  if (incidentGroups.some(({ id }) => id === groupId)) reportGroup.value = groupId;
  download.disabled = !rows.length;
  downloadClassified.disabled = !rows.length || !reportCsvResult();
  reportGroup.disabled = downloadIncidents.disabled = !incidentGroups.length;
  downloadGroup.disabled = !reportGroup.value;
}

reportSource.addEventListener('change', () => renderReports(''));
reportGroup.addEventListener('change', () => { downloadGroup.disabled = !reportGroup.value; });
download.addEventListener('click', () => downloadCsv(exportAppeals(reportCsvAppeals()), 'appeals-prepared.csv'));
downloadClassified.addEventListener('click', () => {
  const result = reportCsvResult();
  if (!result) return;
  const byId = new Map(result.analysis.assessments.map((assessment) => [assessment.id, assessment]));
  downloadCsv(exportClassifiedAppeals(result.appeals, byId), 'unipulse-classified-appeals.csv');
});
downloadStudent.addEventListener('click', () => {
  const rows = visibleStudentAppeals.map((appeal) => {
    const place = studentPlaces.get(appeal.id);
    return { ...appeal, building: place.buildingLabel, room: place.roomLabel };
  });
  downloadCsv(exportAppeals(rows), 'unipulse-student-appeals.csv');
});
downloadIncidents.addEventListener('click', () => downloadCsv(exportIncidents(reportCsvGroups()), 'unipulse-incidents.csv'));
downloadGroup.addEventListener('click', () => {
  const group = reportCsvGroups().find(({ id }) => id === reportGroup.value);
  if (group) downloadCsv(exportIncidents([group]), `unipulse-${group.id}.csv`);
});
byId('prepare-group').addEventListener('click', () => {
  if (!selectedGroup) return;
  const button = byId('prepare-group');
  button.disabled = true;
  addImportedIncident(mapSource, selectedGroup.appealIds)
    .finally(() => { button.disabled = false; });
});

subscribeToStudentAppeals((next) => {
  const snapshot = JSON.stringify(next);
  if (snapshot === studentAppealsSnapshot) return;
  studentAppealsSnapshot = snapshot;
  studentAppeals = next.toReversed();
  studentPlaces = new Map(next.map((appeal) => [appeal.id, placeOf(appeal)]));
  studentCampus = indexCampusAppeals(studentAppeals, studentPlaces);
  if (studentSite === needsLocation.id && !studentCampus.counts.has(needsLocation.id)) studentSite = allSites;
  if (mapSource === 'student') renderCampus();
  renderStudentMapAppeals();
});

subscribeToImportedAppeals((next) => {
  const snapshot = JSON.stringify(next);
  if (snapshot === savedSnapshot) return;
  savedSnapshot = snapshot;
  savedAppeals = next;
  savedResult = undefined;
  savedAnalysisError = '';
  if (!next.length && mapSource === 'imports') switchCampusSource('student');
  renderCampusSources();
  renderReports();
  renderMapStatus();
  if (!next.length) return;

  savedAnalysis = runCsvJob({ mode: 'saved', appeals: next }).then((data) => {
    if (savedAppeals !== next) return;
    savedResult = { ...data, report: createIncidentReport(data.analysis) };
    if (mapSource === 'imports') switchCampusSource('imports');
  }).catch((error) => {
    if (savedAppeals !== next) return;
    savedAnalysisError = error.message;
    if (mapSource === 'imports') switchCampusSource('student');
  }).finally(() => {
    if (savedAppeals !== next) return;
    renderCampusSources();
    renderReports();
    renderMapStatus();
  });
});
