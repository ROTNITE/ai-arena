import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Store } from '../db/store.js';
import { ArenaError } from '../services/arena.js';

export const avatarLimit = 2 * 1024 * 1024;
export const avatarName = /^[a-f0-9]{64}\.(png|jpg|webp|svg)$/;
const types = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', svg: 'image/svg+xml' } as const;
type Kind = keyof typeof types;

export function avatarKind(bytes: Buffer): Kind | undefined {
  if (bytes.length < 12 || bytes.length > avatarLimit) return;
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) && bytes.toString('ascii', 12, 16) === 'IHDR') return 'png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff && bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9) return 'jpg';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  const source = bytes.toString('utf8').trimStart();
  if (/^(?:<\?xml[^?]*\?>\s*)?<svg(?:\s|>)/i.test(source) && !/<!DOCTYPE|<!ENTITY/i.test(source)) return 'svg';
}
export function avatarFolder(store: Store) { return join(dirname(store.path), 'avatars'); }
export async function storeAvatar(store: Store, bytes: Buffer, filename?: string) {
  if (store.path === ':memory:') throw new ArenaError(409, 'AVATAR_UNAVAILABLE', 'Для аватара требуется файловая БД.');
  const kind = avatarKind(bytes);
  if (!kind) throw new ArenaError(422, 'AVATAR_FORMAT', 'Нужен PNG, JPEG, WebP или SVG до 2 МиБ.');
  const name = createHash('sha256').update(bytes).digest('hex') + '.' + kind;
  if (filename && filename !== name) throw new ArenaError(422, 'AVATAR_HASH', 'Контрольная сумма аватара не совпадает.');
  const folder = avatarFolder(store);
  await mkdir(folder, { recursive: true });
  try { await writeFile(join(folder, name), bytes, { flag: 'wx' }); }
  catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST') throw error;
    const existing = await readFile(join(folder, name));
    if (!existing.equals(bytes)) throw new ArenaError(409, 'AVATAR_HASH', 'Локальный файл аватара повреждён.');
  }
  return name;
}
export async function loadAvatar(store: Store, name: string) {
  if (!avatarName.test(name) || store.path === ':memory:') throw new ArenaError(404, 'NOT_FOUND', 'Аватар не найден.');
  try {
    const bytes = await readFile(join(avatarFolder(store), name));
    const kind = avatarKind(bytes);
    if (!kind || !name.endsWith('.' + kind)) throw new Error('invalid avatar');
    return { bytes, mime: types[kind] };
  } catch { throw new ArenaError(404, 'NOT_FOUND', 'Аватар не найден.'); }
}
