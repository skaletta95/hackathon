import { randomBytes, scrypt, scryptSync, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
export const validLogin = /^[\p{L}\p{N}._-]{1,48}$/u;
const dummyCredential = `${randomBytes(16).toString('hex')}:${randomBytes(64).toString('hex')}`;

export function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 200) {
    throw new Error('Пароль должен содержать от 12 до 200 символов.');
  }
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${scryptSync(password, salt, 64).toString('hex')}`;
}

export async function verifyPassword(password, credential) {
  const [salt, hash] = (credential ?? dummyCredential).split(':');
  const actual = await derive(password, salt, 64);
  return timingSafeEqual(actual, Buffer.from(hash, 'hex')) && Boolean(credential);
}

export function publicUser({ login, role, departmentId }) {
  return { login, role, departmentId };
}

export async function seedDemoUsers(storage, queues) {
  const accounts = [['student', 'student'], ['student-2', 'student'], ['dispatcher', 'dispatcher'],
    ...[...queues.keys()].map((id) => [`service-${id}`, 'service', id])];
  for (const [login, role, departmentId] of accounts) {
    if (!await storage.findUser(login)) {
      await storage.insertUser({ login, role, departmentId, credential: hashPassword('unipulse-demo-2026') });
    }
  }
}
