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

function showStatus(message, isError = false) {
  status.classList.toggle('is-error', isError);
  status.textContent = message;
}

function clearResults() {
  results.hidden = true;
  appeals = [];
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
    const building = appeal.building ? `Корпус ${appeal.building}` : 'Корпус не указан';
    const room = appeal.room ? `Ауд. ${appeal.room}` : 'Аудитория не указана';
    card.querySelector('.appeal-place').textContent = `${building} · ${room}`;
    card.querySelector('.appeal-text').textContent = appeal.text;
    page.append(card);
  }

  appealsList.append(page);
  more.hidden = appealsList.children.length >= appeals.length;
  return appealsList.children[start];
}

more.addEventListener('click', () => renderAppealsPage()?.querySelector('summary').focus());

function renderResults(result) {
  appeals = result.appeals;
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
    ? 'Откройте обращение по исходному ID, чтобы прочитать обезличенный текст.'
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
