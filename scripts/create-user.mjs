import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { departmentQueues, readDepartments } from '../public/incidents.js';
import { hashPassword, validLogin } from '../server/accounts.mjs';
import { openConfiguredStorage } from '../server/storage.mjs';

const [login, role, departmentId] = process.argv.slice(2);
const queues = departmentQueues(readDepartments(await readFile(new URL('../data/departments.csv', import.meta.url), 'utf8')));
if (!validLogin.test(login ?? '') || !['student', 'dispatcher', 'service'].includes(role)
  || (role === 'service' ? !queues.has(departmentId) : Boolean(departmentId))) {
  console.error('Укажите логин и роль student, dispatcher или service. Для service добавьте код очереди:', [...queues.keys()].join(', '));
  process.exitCode = 1;
} else {
  const generated = !process.env.UNIPULSE_PASSWORD;
  const password = generated ? randomBytes(18).toString('base64url') : process.env.UNIPULSE_PASSWORD;
  const storage = await openConfiguredStorage();
  try {
    if (await storage.findUser(login)) throw new Error('Пользователь с таким логином уже есть.');
    await storage.insertUser({ login, role, departmentId, credential: hashPassword(password) });
    console.log(`Создан пользователь ${login}.`);
    if (generated) console.log(`Сгенерированный пароль: ${password}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    await storage.close();
  }
}
