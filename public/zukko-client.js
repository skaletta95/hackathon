import { apiOrigin } from './analysis-config.js';
import { ImportError } from './appeals.js';

const endpoint = apiOrigin
  ? new URL('/api/appeal-classification', apiOrigin)
  : new URL('./api/appeal-classification', import.meta.url);
const parallelRequests = 6;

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

async function classify(text) {
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(50_000),
    });
    const result = await response.json();
    return response.ok ? { classification: result } : { error: result.error || 'Ошибка обработки Zukko.' };
  } catch {
    return { error: 'Не удалось связаться с сервером классификации UniPulse.' };
  }
}

export async function classifyAppeals(appeals, results, onProgress) {
  const pending = appeals.filter(({ id }) => !results.get(id)?.classification);
  let completed = 0;
  let next = 0;
  onProgress(completed, pending.length);
  await Promise.all(Array.from({ length: Math.min(parallelRequests, pending.length) }, async () => {
    while (next < pending.length) {
      const { id, text } = pending[next++];
      results.set(id, await classify(text));
      onProgress(++completed, pending.length);
    }
  }));
}
