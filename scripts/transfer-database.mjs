import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { columns } from '../public/appeals.js';
import { hashPassword, validLogin, verifyPassword } from '../server/accounts.mjs';
import { openPostgresStorage } from '../server/postgres.mjs';

function readSqlite(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec('BEGIN');
    return {
      state: JSON.parse(db.prepare('SELECT state FROM workflow WHERE id = 1').get().state),
      users: db.prepare('SELECT login, role, department_id AS departmentId, credential FROM users ORDER BY login').all(),
    };
  } finally {
    db.close();
  }
}

function mergeSource(target, source) {
  for (const user of source.users) {
    if (target.users.some(({ login }) => login === user.login)) throw new Error('В исходных базах совпадают логины. Проверьте владельцев перед переносом.');
    target.users.push(user);
  }
  const { state } = target;
  const studentIds = new Map(source.state.appeals.map(({ id }, index) => [id, `UP-${String(state.appeals.length + index + 1).padStart(3, '0')}`]));
  const taskIds = new Map(source.state.tasks.map(({ id }, index) => [id, `T-${String(state.tasks.length + index + 1).padStart(3, '0')}`]));
  const importedIds = new Map();
  const imported = new Map(state.importedAppeals.map((appeal) => [appeal.id, appeal]));
  const originalImports = new Map(source.state.importedAppeals.map((appeal) => [appeal.id, appeal]));
  const updateReview = (text) => text?.replace(/\bT-\d+\b/gu, (id) => taskIds.get(id) ?? id);

  for (const appeal of source.state.importedAppeals) {
    let id = appeal.id;
    for (let suffix = 2; imported.has(id); suffix++) id = `${appeal.id}-${suffix}`;
    const record = { ...appeal, id, ...(appeal.incidentReview && { incidentReview: updateReview(appeal.incidentReview) }) };
    imported.set(id, record);
    importedIds.set(appeal.id, id);
    state.importedAppeals.push(record);
  }

  function studentId(id) {
    if (!studentIds.has(id)) throw new Error('В исходной задаче отсутствует связанное обращение студента.');
    return studentIds.get(id);
  }

  state.appeals.push(...source.state.appeals.map((appeal) => ({
    ...appeal, id: studentId(appeal.id), ...(appeal.incidentReview && { incidentReview: updateReview(appeal.incidentReview) }),
  })));
  for (const task of source.state.tasks) {
    const sources = task.sources.map((appeal) => {
      const importedAppeal = originalImports.get(appeal.id);
      if (appeal.origin === 'csv' || (importedAppeal && !appeal.ownerId
        && columns.every((column) => appeal[column] === importedAppeal[column]))) {
        return { ...appeal, id: importedIds.get(appeal.id) ?? appeal.id };
      }
      if (task.appealIds.includes(appeal.id) && appeal.ownerId) return { ...appeal, id: studentId(appeal.id) };
      return appeal;
    });
    state.tasks.push({
      ...task, id: taskIds.get(task.id), appealIds: task.appealIds.map(studentId), sources,
      ...(task.importedAppealIds && { importedAppealIds: task.importedAppealIds.map((id) => importedIds.get(id) ?? id) }),
      ...(task.reviewReason && { reviewReason: updateReview(task.reviewReason) }),
    });
  }
  if (source.state.legacyImports?.length) {
    state.legacyImports = [...new Set([...(state.legacyImports ?? []), ...source.state.legacyImports])];
  }
}

function validate({ users, state, version }) {
  if (version !== 1 || !Array.isArray(users) || !Array.isArray(state?.appeals)
    || !Array.isArray(state?.importedAppeals) || !Array.isArray(state?.tasks)) throw new Error('Неверный формат снимка UniPulse.');
  const accounts = new Map(users.map((user) => [user.login, user]));
  if (!users.length || accounts.size !== users.length || users.some(({ login, role, credential }) => !validLogin.test(login)
    || !['student', 'dispatcher', 'service'].includes(role) || !/^[a-f0-9]{32}:[a-f0-9]{128}$/u.test(credential))
    || state.appeals.some(({ ownerId }) => accounts.get(ownerId)?.role !== 'student')) {
    throw new Error('В снимке есть неверные учётные записи или ссылки на владельцев.');
  }
}

const counts = ({ users, state }) => ({
  users: users.length, appeals: state.appeals.length, imported: state.importedAppeals.length, tasks: state.tasks.length,
});
const [action, snapshotPath, ...sources] = process.argv.slice(2);
try {
  if (action === 'export' && snapshotPath && sources.length) {
    const snapshot = { version: 1, users: [], state: { appeals: [], tasks: [], importedAppeals: [] } };
    for (const path of sources) mergeSource(snapshot, readSqlite(path));
    validate(snapshot);
    const rotated = [];
    for (const user of snapshot.users) {
      if (!await verifyPassword('unipulse-demo-2026', user.credential)) continue;
      const password = randomBytes(18).toString('base64url');
      rotated.push({ login: user.login, role: user.role, password });
      user.credential = hashPassword(password);
    }
    await writeFile(snapshotPath, JSON.stringify(snapshot), { flag: 'wx', mode: 0o600 });
    if (rotated.length) {
      await writeFile(`${snapshotPath}.accounts.json`, JSON.stringify(rotated, null, 2), { flag: 'wx', mode: 0o600 });
    }
    console.log(JSON.stringify({ ...counts(snapshot), changedDemoPasswords: rotated.length }));
  } else if (action === 'restore' && snapshotPath && !sources.length && process.env.DATABASE_URL) {
    const snapshot = JSON.parse(await readFile(snapshotPath, 'utf8'));
    validate(snapshot);
    const storage = await openPostgresStorage(process.env.DATABASE_URL);
    try {
      const transferred = await storage.restore(snapshot);
      console.log(JSON.stringify({ transferred, ...counts(snapshot) }));
    } finally { await storage.close(); }
  } else {
    throw new Error('Укажите export <снимок.json> <база.sqlite>… или restore <снимок.json> с заданной DATABASE_URL.');
  }
} catch (error) {
  console.error(error.code ? `Перенос прерван (${error.code}).` : error.message);
  process.exitCode = 1;
}
