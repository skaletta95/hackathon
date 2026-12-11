import { checkImportedRows, decodeCsv } from './appeals.js';
import { confirmCsvImport, subscribeToImportedAppeals } from './workspaces.js';

export function runCsvJob(payload, onProgress) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./import-worker.js', import.meta.url), { type: 'module' });
    const fail = () => {
      worker.terminate();
      reject(new Error('Не удалось запустить обработку CSV. Повторите попытку.'));
    };
    worker.addEventListener('message', ({ data }) => {
      if (data.type === 'validating' || data.type === 'analyzing') {
        onProgress?.(data.type);
        return;
      }
      worker.terminate();
      if (data.type === 'complete') resolve(data);
      else reject(new Error(data.message));
    });
    worker.addEventListener('error', fail);
    worker.addEventListener('messageerror', fail);
    try { worker.postMessage(payload); } catch { fail(); }
  });
}

export function initCsvImport(openSavedMap) {
  const byId = (id) => document.getElementById(id);
  const fileInput = byId('file');
  const dropZone = byId('drop-zone');
  const chooseFile = byId('choose-file');
  const confirm = byId('confirm-import');
  const validRows = byId('import-valid-rows');
  const more = byId('import-more');
  const status = byId('import-status');
  const pageSize = 25;
  const number = new Intl.NumberFormat('ru-RU');
  let saved = [];
  let selectedFile;
  let preview;
  let ready = [];
  let busy = false;
  let confirmed = false;

  function showStatus(message, error = false) {
    status.textContent = message;
    status.classList.toggle('is-error', error);
  }

  function setBusy(next) {
    busy = next;
    fileInput.disabled = busy;
    if (busy) chooseFile.setAttribute('aria-disabled', 'true');
    else chooseFile.removeAttribute('aria-disabled');
    confirm.disabled = busy || confirmed || !ready.length;
  }

  function appendRows(body, entries) {
    const fragment = document.createDocumentFragment();
    for (const cells of entries) {
      const row = fragment.appendChild(document.createElement('tr'));
      row.tabIndex = -1;
      for (const cell of cells) row.insertCell().textContent = cell;
    }
    body.append(fragment);
  }

  function appendValidPage() {
    const start = validRows.rows.length;
    appendRows(validRows, ready.slice(start, start + pageSize).map(({ line, appeal }) => [
      line, appeal.id, appeal.date, appeal.text, [appeal.building, appeal.room].filter(Boolean).join(' · ') || '—',
    ]));
    more.hidden = validRows.rows.length >= ready.length;
    return validRows.rows[start];
  }

  function renderPreview(check) {
    ready = check.ready;
    const issues = [...preview.issues, ...check.duplicates].sort((a, b) => a.line - b.line);
    const errors = issues.filter(({ kind }) => kind === 'error').length;
    byId('import-preview-title').textContent = confirmed ? 'Результат импорта' : 'Предпросмотр импорта';
    byId('import-ready-label').textContent = confirmed ? 'Добавлено' : 'Готовы к импорту';
    byId('import-ready-count').textContent = number.format(ready.length);
    byId('import-duplicate-count').textContent = number.format(issues.length - errors);
    byId('import-error-count').textContent = number.format(errors);
    const issueRows = byId('import-issue-rows');
    issueRows.replaceChildren();
    appendRows(issueRows, issues.map(({ line, kind, reason }) => [line, kind === 'duplicate' ? 'Дубль' : 'Ошибка', reason]));
    byId('import-issues').hidden = !issues.length;
    byId('import-rows-title').textContent = confirmed ? 'Импортированные записи' : 'Записи к импорту';
    byId('import-valid').hidden = !ready.length;
    validRows.replaceChildren();
    appendValidPage();
    confirm.hidden = confirmed;
    confirm.disabled = busy || confirmed || !ready.length;
    byId('import-open-map').hidden = !confirmed || !ready.length;
    byId('import-preview').hidden = false;
  }

  async function selectFile(file) {
    if (!file || busy) return;
    selectedFile = file;
    preview = undefined;
    confirmed = false;
    ready = [];
    byId('import-preview').hidden = true;
    byId('file-label').textContent = file.name;
    chooseFile.textContent = 'Заменить файл';
    setBusy(true);
    showStatus('Проверяем строки файла…');
    try {
      preview = await runCsvJob({ mode: 'preview', file });
      const check = checkImportedRows(preview.rows, saved);
      renderPreview(check);
      showStatus(check.ready.length ? 'Проверьте записи перед импортом.' : 'В файле нет новых записей для импорта.');
    } catch (error) {
      showStatus(error.message, true);
    } finally {
      fileInput.value = '';
      setBusy(false);
    }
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
    const { files } = event.dataTransfer;
    if (files.length === 1) selectFile(files[0]);
    else if (files.length > 1) showStatus('Выберите один CSV для обработки.', true);
  });
  more.addEventListener('click', () => appendValidPage()?.focus());
  byId('import-open-map').addEventListener('click', openSavedMap);
  confirm.addEventListener('click', async () => {
    if (!preview || !ready.length || busy || confirmed) return;
    setBusy(true);
    try {
      const result = await confirmCsvImport(decodeCsv(await selectedFile.arrayBuffer()));
      confirmed = true;
      renderPreview(result);
      showStatus(result.ready.length ? 'Импорт завершён. Обращения доступны на карте и в отчётах.' : 'Все записи уже импортированы.');
      if (!byId('dispatcher-import').closest('[hidden]')) byId('import-preview-title').focus();
    } catch (error) {
      showStatus(error.message, true);
    } finally {
      setBusy(false);
    }
  });

  subscribeToImportedAppeals((next) => {
    const changed = next.length !== saved.length;
    saved = next;
    if (changed && preview && !confirmed && !busy) {
      const check = checkImportedRows(preview.rows, saved);
      renderPreview(check);
      if (!check.ready.length) showStatus('В файле нет новых записей для импорта.');
    }
  });
  return showStatus;
}
