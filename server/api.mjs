import { randomBytes } from 'node:crypto';
import { ImportError, previewAppeals } from '../public/appeals.js';
import { createIncidentReport } from '../public/incident-report.js';
import { assessAppeal, findIncidents } from '../public/incidents.js';
import {
  addAppeal, assignTask, attachAppeal, prepareImportedTask, queueSuggestions, replyToClarification,
  requestClarification, routePendingTasks, saveImportedRows, updateTask,
} from '../public/workflow.js';
import { publicUser, validLogin, verifyPassword } from './accounts.mjs';
import { migrateLegacy } from './legacy.mjs';

const sessionAge = 8 * 60 * 60 * 1000;
const attemptWindow = 15 * 60 * 1000;
const limit = 5 * 1024 * 1024;

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function send(response, status, data, headers = {}) {
  const body = JSON.stringify(data);
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff', ...headers });
  response.end(body);
}

async function jsonBody(request) {
  if (!/^application\/json(?:;|$)/iu.test(request.headers['content-type'] ?? '')) {
    throw new ApiError(415, 'Ожидается запрос в формате JSON.');
  }
  if (Number(request.headers['content-length']) > limit) throw new ApiError(413, 'Данные превышают 5 МБ.');
  let bytes = 0;
  const chunks = [];
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes <= limit) chunks.push(chunk);
  }
  if (bytes > limit) throw new ApiError(413, 'Данные превышают 5 МБ.');
  try {
    const body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
    if (!body || Array.isArray(body) || typeof body !== 'object') throw new Error();
    return body;
  } catch {
    throw new ApiError(400, 'Не удалось прочитать данные запроса.');
  }
}

function field(body, name, maximum, optional = false) {
  const value = body[name] ?? (optional ? '' : undefined);
  if (typeof value !== 'string' || value.length > maximum || (!optional && !value.trim())) {
    throw new ApiError(400, 'Проверьте значения полей.');
  }
  return value;
}

function sameIds(left, right) {
  return Array.isArray(right) && left.length === right.length && left.every((id) => right.includes(id));
}

function workspace(state, user, queues, directory, students, demo, importAnalysis) {
  const base = { user: publicUser(user), queues: [...queues], demo };
  const present = (appeal, incidentId) => {
    const { categoryName, symptom, zukkoStatus, excerpt } = assessAppeal(appeal, directory);
    return {
      ...appeal, ...(incidentId && { incidentId }),
      classification: { categoryName: zukkoStatus === 'pending' ? 'Определяется' : categoryName,
        symptom: symptom?.label, status: zukkoStatus ?? 'local',
        ...(appeal.zukko?.evidence && { evidence: excerpt }) },
    };
  };
  const presentTask = (task, hideOwner = false) => ({
    ...task, sources: task.sources.map(({ ownerId, ...source }) => present(
      hideOwner || !ownerId ? source : { ...source, ownerId }, task.id,
    )),
  });
  const studentLinks = new Map(state.tasks.flatMap((task) => task.appealIds.map((id) => [id, task.id])));
  const importedLinks = new Map(state.tasks.flatMap((task) => (task.importedAppealIds ?? []).map((id) => [id, task.id])));
  if (user.role === 'dispatcher') return {
    ...base, appeals: state.appeals.map((appeal) => present(appeal, studentLinks.get(appeal.id))),
    tasks: state.tasks.map((task) => presentTask(task)),
    importedAppeals: state.importedAppeals.map((appeal) => present(appeal, importedLinks.get(appeal.id))),
    suggestions: queueSuggestions(state, directory).map((task) => presentTask(task)), students,
    importAnalysis: {
      enabled: importAnalysis.enabled,
      pending: state.importedAppeals.filter(({ zukko }) => zukko?.status === 'pending').length,
      unavailable: state.importedAppeals.filter(({ zukko }) => zukko?.status === 'unavailable').length,
      completed: state.importedAppeals.filter(({ zukko }) => ['classified', 'review'].includes(zukko?.status)).length,
    },
  };
  if (user.role === 'service') return { ...base, appeals: [], tasks: state.tasks
    .filter(({ departmentId }) => departmentId === user.departmentId)
    .map((task) => presentTask(task, true)) };
  const appeals = state.appeals.filter(({ ownerId }) => ownerId === user.login);
  const ids = new Set(appeals.map(({ id }) => id));
  const tasks = state.tasks.flatMap(({ id, status, departmentId, result, appealIds }) => {
    const owned = appealIds.filter((appealId) => ids.has(appealId));
    return owned.length ? [{ id, status, departmentId, result, appealIds: owned }] : [];
  });
  return { ...base, appeals: appeals.map((appeal) => present(appeal, studentLinks.get(appeal.id))), tasks };
}

function applyAction(state, user, body, directory, queues, demoAppeals, importAnalysis, submission) {
  if (user.role === 'student') {
    if (body.action === 'submit') {
      const { fields, date, zukko } = submission;
      const appeal = addAppeal(state, fields, date);
      if (!appeal) return null;
      appeal.ownerId = user.login;
      if (zukko) appeal.zukko = zukko;
      routePendingTasks(state, directory, queues);
      return { id: appeal.id, assigned: state.tasks.some(({ appealIds }) => appealIds.includes(appeal.id)) };
    }
    if (body.action === 'reply') {
      const id = field(body, 'id', 48);
      if (!state.appeals.some((appeal) => appeal.id === id && appeal.ownerId === user.login)) return null;
      return replyToClarification(state, id, body.questionNumber, field(body, 'answer', 1000));
    }
  }
  if (user.role === 'service' && body.action === 'updateTask') {
    if (state.tasks.some((task) => task.id === body.id && task.status === 'pending')) return null;
    const task = updateTask(state, field(body, 'id', 48), user.departmentId, body.status, field(body, 'result', 1000, true));
    return task && { id: task.id, status: task.status };
  }
  if (user.role === 'dispatcher') {
    if (body.action === 'ask') return requestClarification(state, field(body, 'id', 48), field(body, 'question', 1000));
    if (body.action === 'attach') return attachAppeal(state, field(body, 'id', limit), field(body, 'taskId', 48));
    if (body.action === 'assign') {
      const suggestion = body.taskId ? state.tasks.find(({ id, status }) => id === body.taskId && status === 'pending')
        : queueSuggestions(state, directory).find(({ appealIds }) => sameIds(appealIds, body.appealIds));
      return suggestion ? assignTask(state, suggestion, field(body, 'departmentId', 48), queues) : null;
    }
    if (body.action === 'import') {
      const result = saveImportedRows(state, previewAppeals(field(body, 'csv', limit)).rows);
      importAnalysis.enqueue(state);
      return result;
    }
    if (body.action === 'retryImportAnalysis') {
      if (!importAnalysis.enabled) throw new ApiError(409, 'Подключите Zukko на сервере.');
      return { queued: importAnalysis.enqueue(state, true) };
    }
    if (body.action === 'createIncidentTask') {
      const appeals = body.source === 'demo' ? demoAppeals : body.source === 'imports' ? state.importedAppeals : null;
      if (!appeals) throw new ApiError(403, 'Этот источник доступен только для анализа.');
      if (body.source === 'imports' && Array.isArray(body.appealIds) && body.appealIds.length) {
        const linked = state.tasks.filter(({ importedAppealIds }) => importedAppealIds?.some((id) => body.appealIds.includes(id)));
        if (linked.length === 1 && body.appealIds.every((id) => linked[0].importedAppealIds.includes(id))) return linked[0];
        if (linked.length) throw new ApiError(409, 'Часть обращений уже связана с задачами. Проверьте очередь диспетчера.');
      }
      const analysis = findIncidents(appeals, directory);
      const group = createIncidentReport(analysis).groups.find(({ appealIds }) => sameIds(appealIds, body.appealIds));
      if (!group) return null;
      return prepareImportedTask(state, group, group.appealIds.map((id) => appeals.find((appeal) => appeal.id === id)),
        analysis.assessments.filter(({ id }) => group.appealIds.includes(id)), queues, body.source === 'imports');
    }
  }
  throw new ApiError(403, 'Это действие недоступно для вашей роли.');
}

export function createApi({ storage, directory, queues, demoAppeals, allowedOrigin, analyzer, importAnalysis }) {
  const sessions = new Map();
  const attempts = new Map();
  const demo = Boolean(demoAppeals);
  const cookie = (value, age) => `unipulse_session=${value}; Path=/; Max-Age=${age}; HttpOnly; SameSite=Strict${allowedOrigin?.startsWith('https:') ? '; Secure' : ''}`;

  async function readSession(request) {
    const token = /(?:^|;\s*)unipulse_session=([\da-f]{64})(?:;|$)/u.exec(request.headers.cookie ?? '')?.[1];
    const session = sessions.get(token);
    if (!session || session.expires <= Date.now()) {
      if (token) sessions.delete(token);
      return null;
    }
    return { token, user: await storage.findUser(session.login) };
  }

  return async function api(request, response, path) {
    try {
      if (request.method === 'POST') {
        const port = request.socket.localPort;
        const origins = allowedOrigin ? [allowedOrigin] : [`http://127.0.0.1:${port}`, `http://localhost:${port}`];
        if (!origins.includes(request.headers.origin)) throw new ApiError(403, 'Запрос должен исходить из UniPulse.');
      }
      const session = await readSession(request);
      if (path === '/api/login' && request.method === 'POST') {
        const now = Date.now();
        for (const [token, active] of sessions) if (active.expires <= now) sessions.delete(token);
        for (const [address, entry] of attempts) if (entry.expires <= now) attempts.delete(address);
        const address = request.socket.remoteAddress;
        const entry = attempts.get(address) ?? { count: 0, expires: now + attemptWindow };
        if (entry.count >= 20) throw new ApiError(429, 'Слишком много попыток. Повторите вход позже.');
        const body = await jsonBody(request);
        const login = field(body, 'login', 48);
        const password = field(body, 'password', 200);
        const account = validLogin.test(login) ? await storage.findUser(login) : undefined;
        entry.count++;
        attempts.set(address, entry);
        if (!await verifyPassword(password, account?.credential)) throw new ApiError(401, 'Неверный логин или пароль.');
        attempts.delete(address);
        if (session) sessions.delete(session.token);
        const token = randomBytes(32).toString('hex');
        sessions.set(token, { login, expires: now + sessionAge });
        return send(response, 200, { user: publicUser(account) }, { 'Set-Cookie': cookie(token, sessionAge / 1000) });
      }
      if (path === '/api/logout' && request.method === 'POST') {
        if (session) sessions.delete(session.token);
        return send(response, 200, {}, { 'Set-Cookie': cookie('', 0) });
      }
      if (!session?.user) throw new ApiError(401, 'Войдите в UniPulse.');
      const { user } = session;
      if (path === '/api/workspace' && request.method === 'GET') {
        const [state, students] = await Promise.all([storage.read(), user.role === 'dispatcher' ? storage.students() : []]);
        return send(response, 200, workspace(state, user, queues, directory, students, demo, importAnalysis));
      }
      if (path !== '/api/actions' || request.method !== 'POST') throw new ApiError(404, 'Запрос не найден.');

      const body = await jsonBody(request);
      let result;
      if (body.action === 'migrate') {
        if (user.role !== 'dispatcher') throw new ApiError(403, 'Перенос доступен диспетчеру.');
        const owner = await storage.findUser(field(body, 'owner', 48, true));
        if (body.legacy?.appeals?.length && owner?.role !== 'student') throw new ApiError(400, 'Выберите учётную запись студента.');
        try {
          result = await storage.update((state) => {
            const migrated = migrateLegacy(state, body.legacy, owner?.login, queues);
            importAnalysis.enqueue(state);
            return migrated;
          });
        } catch (error) {
          if (error.code) throw error;
          throw new ApiError(400, error.message);
        }
      } else {
        let submission;
        if (user.role === 'student' && body.action === 'submit') {
          const date = new Date().toISOString();
          const fields = { description: field(body, 'description', 1500), building: field(body, 'building', 100, true) };
          submission = { fields, date, zukko: await analyzer?.appeal(fields.description) };
        }
        result = await storage.update((state) => applyAction(state, user, body, directory, queues, demoAppeals, importAnalysis, submission));
      }
      if (result === null) throw new ApiError(409, 'Данные изменились или действие недоступно. Обновите список.');
      if (['import', 'migrate', 'retryImportAnalysis'].includes(body.action)) importAnalysis.kick();
      send(response, 200, { result });
    } catch (error) {
      const status = error instanceof ApiError ? error.status : error instanceof ImportError ? 400 : 500;
      if (status === 500) console.error(error);
      send(response, status, { error: status === 500 ? 'Не удалось обработать запрос.' : error.message });
    }
  };
}
