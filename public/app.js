import { exportAppeals } from './appeals.js';

const byId = (id) => document.getElementById(id);
const form = byId('upload-form');
const fileInput = byId('file');
const dropZone = byId('drop-zone');
const chooseFile = byId('choose-file');
const run = byId('run');
const status = byId('status');
const results = byId('results');
const appealsList = byId('appeals');
const rejectionRows = byId('rejected-rows');
const download = byId('download');
const more = byId('more');
const number = new Intl.NumberFormat('ru-RU');
const pageSize = 25;

let file;
let busy = false;
let appeals = [];
let assessments = new Map();
let groups = new Map();

function showStatus(message, isError = false) {
  status.classList.toggle('is-error', isError);
  status.textContent = message;
}

function clearResults() {
  results.hidden = true;
  appeals = [];
  assessments.clear();
  groups.clear();
  appealsList.replaceChildren();
  rejectionRows.replaceChildren();
}

function selectFile(nextFile) {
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

function renderAppealsPage() {
  const template = byId('appeal-template');
  const start = appealsList.children.length;
  const page = document.createDocumentFragment();

  for (const appeal of appeals.slice(start, start + pageSize)) {
    const card = template.content.cloneNode(true);
    card.querySelector('.appeal-id').textContent = appeal.id;
    const date = card.querySelector('.appeal-date');
    date.dateTime = appeal.date;
    date.textContent = appeal.date.replace('T', ' ');
    const building = appeal.building ? (/^\d+$/u.test(appeal.building) ? `Корпус ${appeal.building}` : appeal.building) : 'Корпус не указан';
    const room = appeal.room ? (/^\d/u.test(appeal.room) ? `Ауд. ${appeal.room}` : appeal.room) : 'Аудитория не указана';
    card.querySelector('.appeal-place').textContent = `${building} · ${room}`;
    card.querySelector('.appeal-text').textContent = appeal.text;
    renderAssessment(card, assessments.get(appeal.id), appeal.text);
    page.append(card);
  }

  appealsList.append(page);
  more.hidden = appealsList.children.length >= appeals.length;
  return appealsList.children[start];
}

more.addEventListener('click', () => renderAppealsPage()?.querySelector('summary').focus());

function renderResults(result) {
  appeals = result.appeals;
  assessments = new Map(result.analysis.assessments.map((assessment) => [assessment.id, assessment]));
  groups = new Map(result.analysis.groups.map((group) => [group.id, group]));
  byId('processed').textContent = number.format(result.summary.processed);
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
  byId('appeals-description').textContent = appeals.length
    ? 'Откройте обращение по исходному ID, чтобы сверить выводы анализа с текстом.'
    : 'В файле нет записей, которые можно принять. Проверьте содержимое CSV.';
  download.disabled = !appeals.length;
  renderAppealsPage();
  results.hidden = false;
}

const progress = {
  validating: 'Проверяем строки и скрываем персональные данные…',
  analyzing: 'Анализируем принятые записи…',
};

form.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!file || busy) return;

  clearResults();
  busy = true;
  run.disabled = true;
  fileInput.disabled = true;
  chooseFile.setAttribute('aria-disabled', 'true');
  showStatus('Читаем CSV…');

  let worker;
  function finish() {
    worker?.terminate();
    busy = false;
    run.disabled = false;
    fileInput.disabled = false;
    chooseFile.removeAttribute('aria-disabled');
  }

  function showFailure() {
    finish();
    showStatus('Не удалось запустить обработку. Обновите страницу и попробуйте снова.', true);
  }

  try {
    worker = new Worker(new URL('./import-worker.js', import.meta.url), { type: 'module' });
    worker.addEventListener('message', ({ data }) => {
      if (data.type in progress) {
        showStatus(progress[data.type]);
        return;
      }

      finish();
      if (data.type === 'failed') {
        showStatus(data.message, true);
      } else {
        renderResults(data);
        showStatus(appeals.length ? 'Обработка завершена.' : 'Нет принятых обращений.', !appeals.length);
      }
    });
    worker.addEventListener('error', showFailure);
    worker.addEventListener('messageerror', showFailure);
    worker.postMessage(file);
  } catch {
    showFailure();
  }
});

download.addEventListener('click', () => {
  const blob = new Blob([exportAppeals(appeals)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'appeals-prepared.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
