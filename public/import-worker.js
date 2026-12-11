import { analyzeAppeals, decodeCsv, importAppeals, ImportError } from './appeals.js';
import { findIncidents, readDepartments } from './incidents.js';
import { classifyAppeals, zukkoEnabled } from './zukko-client.js';
import { apiOrigin } from './analysis-config.js';

let cloudImport;

async function loadDepartments() {
  try {
    const result = await fetch(new URL('../data/departments.csv', import.meta.url));
    if (!result.ok) throw new Error('Department directory unavailable');
    return readDepartments(await result.text());
  } catch {
    throw new ImportError('Не удалось загрузить справочник подразделений. Обновите страницу и повторите анализ.');
  }
}

async function analyze(imported, directory, classifications) {
  let zukko;
  if (classifications) {
    await classifyAppeals(imported.appeals, classifications, (completed, total) => {
      self.postMessage({ type: 'classifying', completed, total });
    });
    const classified = [...classifications.values()].filter(({ classification }) => classification).length;
    zukko = { classified, failed: imported.appeals.length - classified };
  }
  const analysis = findIncidents(imported.appeals, directory, classifications);
  self.postMessage({ type: 'complete', ...imported, analysis, summary: analyzeAppeals(imported.appeals), zukko });
}

self.addEventListener('message', async ({ data }) => {
  try {
    if (data === 'retry-zukko' && cloudImport) {
      await analyze(cloudImport.imported, cloudImport.directory, cloudImport.classifications);
      return;
    }
    cloudImport = null;
    const source = decodeCsv(await data.arrayBuffer());
    self.postMessage({ type: 'validating' });
    const imported = importAppeals(source);
    self.postMessage({ type: 'analyzing' });
    const directory = imported.appeals.length ? await loadDepartments() : new Map();
    if (apiOrigin && imported.appeals.length) self.postMessage({ type: 'connecting' });
    const classifications = imported.appeals.length && await zukkoEnabled() ? new Map() : null;
    if (classifications) cloudImport = { imported, directory, classifications };
    await analyze(imported, directory, classifications);
  } catch (error) {
    const message = error instanceof ImportError
      ? error.message
      : 'Не удалось обработать файл. Выберите его заново и повторите попытку.';
    self.postMessage({ type: 'failed', message });
  }
});
