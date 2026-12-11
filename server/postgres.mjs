import { createHash } from 'node:crypto';
import pg from 'pg';

const emptyState = () => ({ appeals: [], tasks: [], importedAppeals: [] });

export async function openPostgresStorage(connectionString) {
  let url;
  try { url = new URL(connectionString); } catch { throw new Error('Некорректная DATABASE_URL.'); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('DATABASE_URL должна указывать на PostgreSQL.');
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) url.searchParams.set('sslmode', 'verify-full');
  const pool = new pg.Pool({ connectionString: url.toString(), max: 4, connectionTimeoutMillis: 15_000, idleTimeoutMillis: 15_000 });
  pool.on('error', (error) => console.error('Фоновая ошибка PostgreSQL', error.code ?? error.name));

  async function transaction(change) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await change(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  try {
    await transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(7901371)');
      await client.query(`CREATE SCHEMA IF NOT EXISTS unipulse;
        CREATE TABLE IF NOT EXISTS unipulse.users (login text PRIMARY KEY, role text NOT NULL, department_id text, credential text NOT NULL);
        CREATE TABLE IF NOT EXISTS unipulse.workflow (id integer PRIMARY KEY CHECK(id = 1), state jsonb NOT NULL);`);
      await client.query('INSERT INTO unipulse.workflow (id, state) VALUES (1, $1) ON CONFLICT DO NOTHING', [emptyState()]);
    });
  } catch (error) {
    await pool.end();
    throw error;
  }

  const fetchState = async (client, lock = false) => (await client.query(
    `SELECT state FROM unipulse.workflow WHERE id = 1${lock ? ' FOR UPDATE' : ''}`,
  )).rows[0].state;
  const writeState = (client, state) => client.query('UPDATE unipulse.workflow SET state = $1 WHERE id = 1', [state]);
  const insertUser = (client, { login, role, departmentId, credential }) => client.query(
    'INSERT INTO unipulse.users (login, role, department_id, credential) VALUES ($1, $2, $3, $4)', [login, role, departmentId, credential],
  );
  return {
    kind: 'postgres',
    read: () => fetchState(pool),
    update: (change) => transaction(async (client) => {
      const state = await fetchState(client, true);
      const result = change(state);
      if (result !== null) await writeState(client, state);
      return result;
    }),
    async findUser(login) {
      const { rows } = await pool.query('SELECT login, role, department_id AS "departmentId", credential FROM unipulse.users WHERE login = $1', [login]);
      return rows[0];
    },
    async students() {
      const { rows } = await pool.query("SELECT login FROM unipulse.users WHERE role = 'student' ORDER BY login");
      return rows.map(({ login }) => login);
    },
    insertUser: (user) => insertUser(pool, user),
    restore: ({ users, state }) => transaction(async (client) => {
      const current = await fetchState(client, true);
      const id = createHash('sha256').update(JSON.stringify({ users, state })).digest('hex');
      if (current.initialTransfer === id) return false;
      const { rows: [{ occupied }] } = await client.query('SELECT EXISTS (SELECT 1 FROM unipulse.users) AS occupied');
      if (occupied || current.appeals.length || current.tasks.length || current.importedAppeals.length) {
        throw new Error('В PostgreSQL уже есть данные. Перенос в заполненную базу отменён.');
      }
      for (const user of users) await insertUser(client, user);
      await writeState(client, { ...state, initialTransfer: id });
      return true;
    }),
    close: () => pool.end(),
  };
}
