import { analyzeAppeals, decodeCsv, importAppeals, ImportError, previewAppeals } from './appeals.js';
import { findIncidents, readDepartments } from './incidents.js';

async function loadDepartments() {
  try {
    const result = await fetch(new URL('../data/departments.csv', import.meta.url));
    if (!result.ok) throw new Error('Department directory unavailable');
    return readDepartments(await result.text());
  } catch {
    throw new ImportError('Не удалось загрузить справочник подразделений. Обновите страницу и повторите анализ.');
  }
}

self.addEventListener('message', async ({ data }) => {
  try {
    if (data.mode === 'preview') {
      const source = decodeCsv(await data.file.arrayBuffer());
      self.postMessage({ type: 'complete', ...previewAppeals(source) });
      return;
    }
    let imported;
    if (data.mode === 'saved') {
      imported = { appeals: data.appeals, rejected: [] };
    } else {
      const source = decodeCsv(await data.arrayBuffer());
      self.postMessage({ type: 'validating' });
      imported = importAppeals(source);
    }
    self.postMessage({ type: 'analyzing' });
    const directory = imported.appeals.length ? await loadDepartments() : new Map();
    const analysis = findIncidents(imported.appeals, directory);
    self.postMessage({ type: 'complete', ...imported, analysis, summary: analyzeAppeals(imported.appeals) });
  } catch (error) {
    const message = error instanceof ImportError
      ? error.message
      : 'Не удалось обработать файл. Выберите его заново и повторите попытку.';
    self.postMessage({ type: 'failed', message });
  }
});
