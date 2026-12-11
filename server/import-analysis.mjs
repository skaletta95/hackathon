import { columns } from '../public/appeals.js';
import { routePendingTasks } from '../public/workflow.js';
import { batchSize } from './zukko.mjs';

function refreshImportedSources(state) {
  const saved = new Map(state.importedAppeals.map((appeal) => [appeal.id, appeal]));
  for (const task of state.tasks) {
    const linked = new Set(task.importedAppealIds);
    const legacyCount = task.importedSourceCount ?? 0;
    task.sources = task.sources.map((source, index) => {
      const current = saved.get(source.id);
      if (!current) return source;
      if (source.origin !== 'csv'
        && (index >= legacyCount || !columns.every((column) => current[column] === source[column]))) return source;
      linked.add(current.id);
      return current;
    });
    if (linked.size) task.importedAppealIds = [...linked];
  }
}

export function createImportAnalysis(storage, analyzer, directory, queues) {
  let running = false;
  let stopped = false;

  function enqueue(state, retry = false) {
    if (!analyzer) return 0;
    let queued = 0;
    for (const appeal of state.importedAppeals) {
      if (!appeal.zukko || (retry && appeal.zukko.status === 'unavailable')) {
        appeal.zukko = { status: 'pending' };
        appeal.origin = 'csv';
        queued++;
      }
    }
    if (queued) refreshImportedSources(state);
    return queued;
  }

  async function run() {
    try {
      while (!stopped) {
        const state = await storage.read();
        const batch = state.importedAppeals.filter(({ zukko }) => zukko?.status === 'pending').slice(0, batchSize);
        if (!batch.length) return;
        const results = await analyzer.batch(batch.map(({ text }) => text));
        if (stopped) return;
        const byId = new Map(batch.map(({ id }, index) => [id, results[index] ?? { status: 'unavailable' }]));
        await storage.update((state) => {
          for (const appeal of state.importedAppeals) {
            if (appeal.zukko?.status === 'pending' && byId.has(appeal.id)) appeal.zukko = byId.get(appeal.id);
          }
          refreshImportedSources(state);
          routePendingTasks(state, directory, queues);
          return true;
        });
      }
    } catch (error) {
      console.error('Ошибка фонового разбора CSV', error.name);
      if (!stopped) setTimeout(kick, 5_000).unref();
    } finally {
      running = false;
    }
  }

  function kick() {
    if (!analyzer || stopped || running) return;
    running = true;
    setImmediate(run);
  }

  return {
    enabled: Boolean(analyzer), enqueue, kick,
    stop() { stopped = true; },
  };
}
