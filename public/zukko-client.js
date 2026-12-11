import { apiOrigin } from './analysis-config.js';
import { ImportError } from './appeals.js';

const endpoint = apiOrigin
  ? new URL('/api/appeal-classification', apiOrigin)
  : new URL('./api/appeal-classification', import.meta.url);
const parallelRequests = 6;
const batchSize = apiOrigin ? 4 : 1;

export async function zukkoEnabled() {
  try {
    const response = await fetch(endpoint, { signal: AbortSignal.timeout(apiOrigin ? 100_000 : 5_000) });
    if (!apiOrigin && response.status === 404) return false;
    if (!response.ok) throw new Error('Zukko configuration unavailable');
    const { enabled } = await response.json();
    if (enabled === true || !apiOrigin) return enabled === true;
  } catch {
    throw new ImportError('Не удалось подключиться к серверу классификации. Повторите анализ.');
  }
  throw new ImportError('Сервер классификации запущен, но ключ Zukko ещё не настроен.');
}

async function classify(appeals) {
  const batched = appeals.length > 1;
  const payload = batched ? { texts: appeals.map(({ text }) => text) } : { text: appeals[0].text };
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(batched ? 75_000 : 50_000),
    });
    const result = await response.json();
    if (response.ok && !batched) return [{ classification: result }];
    if (response.ok && Array.isArray(result.results) && result.results.length === appeals.length) {
      return result.results.map((item) => item?.classification ? item : { retryIndividually: true });
    }
    return appeals.map(() => ({
      error: result.error || 'Ошибка обработки Zukko.',
      retryIndividually: batched && (response.ok || response.status === 400 || result.code === 'invalid_classification'),
    }));
  } catch {
    return appeals.map(() => ({ error: 'Не удалось связаться с сервером классификации UniPulse.' }));
  }
}

export async function classifyAppeals(appeals, results, onProgress) {
  const pending = appeals.filter(({ id }) => !results.get(id)?.classification);
  let completed = 0;
  let next = 0;
  onProgress(completed, pending.length);
  const workerCount = Math.min(parallelRequests, Math.ceil(pending.length / batchSize));
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (next < pending.length) {
      const batch = pending.slice(next, next + batchSize);
      next += batch.length;
      const classified = await classify(batch);
      for (const [index, appeal] of batch.entries()) {
        const result = classified[index];
        results.set(appeal.id, result.retryIndividually ? (await classify([appeal]))[0] : result);
        onProgress(++completed, pending.length);
      }
    }
  }));
}
