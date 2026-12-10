import { analyzeAppeals, decodeCsv, importAppeals, ImportError } from './appeals.js';

self.addEventListener('message', async ({ data: file }) => {
  try {
    const source = decodeCsv(await file.arrayBuffer());
    self.postMessage({ type: 'validating' });
    const imported = importAppeals(source);
    self.postMessage({ type: 'analyzing' });
    self.postMessage({ type: 'complete', ...imported, summary: analyzeAppeals(imported.appeals) });
  } catch (error) {
    const message = error instanceof ImportError
      ? error.message
      : 'Не удалось обработать файл. Выберите его заново и повторите попытку.';
    self.postMessage({ type: 'failed', message });
  }
});
