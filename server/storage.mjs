import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function openStorage(path = process.env.UNIPULSE_DB || '.unipulse/live.sqlite') {
  if (path !== ':memory:') mkdirSync(dirname(resolve(path)), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS users (login TEXT PRIMARY KEY, role TEXT NOT NULL, department_id TEXT, credential TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS workflow (id INTEGER PRIMARY KEY CHECK(id = 1), state TEXT NOT NULL);
    INSERT OR IGNORE INTO workflow (id, state) VALUES (1, '{"appeals":[],"tasks":[],"importedAppeals":[]}');`);
  const load = db.prepare('SELECT state FROM workflow WHERE id = 1');
  const write = db.prepare('UPDATE workflow SET state = ? WHERE id = 1');
  const findUser = db.prepare('SELECT login, role, department_id AS departmentId, credential FROM users WHERE login = ?');
  const findStudents = db.prepare("SELECT login FROM users WHERE role = 'student' ORDER BY login");
  const insertUser = db.prepare('INSERT INTO users (login, role, department_id, credential) VALUES (?, ?, ?, ?)');
  const read = () => JSON.parse(load.get().state);
  return {
    kind: 'sqlite',
    read,
    update(change) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const state = read();
        const result = change(state);
        if (result !== null) write.run(JSON.stringify(state));
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    findUser: (login) => findUser.get(login),
    students: () => findStudents.all().map(({ login }) => login),
    insertUser: ({ login, role, departmentId, credential }) => insertUser.run(login, role, departmentId ?? null, credential),
    close: () => db.close(),
  };
}

export async function openConfiguredStorage({ sqlitePath, databaseUrl = process.env.DATABASE_URL } = {}) {
  if (sqlitePath || !databaseUrl) return openStorage(sqlitePath);
  const { openPostgresStorage } = await import('./postgres.mjs');
  return openPostgresStorage(databaseUrl);
}
