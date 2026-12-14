import { randomUUID } from 'node:crypto';
import { DatabaseSync, backup } from 'node:sqlite';
import { link, mkdtemp, readFile, rm, writeFile, mkdir, rename, stat, readdir, unlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { z } from 'zod';
import { openStore, timestamp, type Store } from '../db/store.js';
import { ArenaError } from '../services/arena.js';
import { createHash } from 'node:crypto';
import { avatarFolder, avatarKind, avatarLimit, avatarName, storeAvatar } from './avatar.js';
import { mediaFolder, mediaName, videoType } from './exports.js';

export const backupLimit = 128 * 1024 * 1024;
const manifestSchema = z.strictObject({
  schemaVersion: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5), z.literal(6), z.literal(7)]), appVersion: z.string(), createdAt: z.iso.datetime(),
  files: z.record(z.string(), z.strictObject({ size: z.number().int().positive().max(backupLimit), sha256: z.string().regex(/^[a-f0-9]{64}$/) })),
});
const avatarPath = (path: string) => path.startsWith('avatars/') && avatarName.test(path.slice(8));
const mediaPath = (path: string) => path.startsWith('media/') && mediaName.test(path.slice(6));
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const pending = (path: string) => path + '.restore-pending';
const badBackup = () => new ArenaError(422, 'INVALID_BACKUP', 'Архив повреждён, превышает лимит или создан несовместимой версией.');

export async function createBackup(store: Store) {
  const folder = await mkdtemp(join(tmpdir(), 'arena-backup-'));
  try {
    const target = join(folder, 'arena.sqlite');
    await backup(store.db, target);
    if ((await stat(target)).size > backupLimit) throw new ArenaError(413, 'BACKUP_TOO_LARGE', 'База превышает лимит архива.');
    const bytes = await readFile(target);
    const files: Record<string, Uint8Array> = { 'arena.sqlite': bytes };
    let size = bytes.length;
    if (store.path !== ':memory:') {
      const names = store.all<{ avatar: string }>(`
        SELECT json_extract(data,'$.avatar') AS avatar FROM participants
        UNION SELECT json_extract(snapshot,'$.avatar') FROM tournament_entrants
      `).map(row => row.avatar).filter(name => typeof name === 'string' && avatarName.test(name));
      for (const name of names) {
        const path = join(avatarFolder(store), name);
        if (!existsSync(path) || (await stat(path)).size > avatarLimit) continue;
        const image = await readFile(path);
        if (digest(image) !== name.split('.')[0] || avatarKind(image) !== name.split('.')[1]) continue;
        size += image.length;
        if (size > backupLimit) throw new ArenaError(413, 'BACKUP_TOO_LARGE', 'База и аватары превышают лимит архива.');
        files['avatars/' + name] = image;
      }
      const videos = store.all<{ path: string; kind: string }>('SELECT path,kind FROM media_artifacts ORDER BY rowid');
      for (const video of videos) {
        if (!mediaName.test(video.path)) continue;
        const path = join(mediaFolder(store), video.path);
        if (!existsSync(path)) continue;
        size += (await stat(path)).size;
        if (size > backupLimit) throw new ArenaError(413, 'BACKUP_TOO_LARGE', 'База, аватары и клипы превышают лимит архива.');
        const bytes = await readFile(path);
        if (videoType(bytes) === video.kind) files['media/' + video.path] = bytes;
      }
    }
    const manifest = { schemaVersion: Number(store.db.prepare('PRAGMA user_version').get()?.user_version), appVersion: '1.0.0', createdAt: timestamp(),
      files: Object.fromEntries(Object.entries(files).map(([name, data]) => [name, { size: data.length, sha256: digest(data) }])) };
    return Buffer.from(zipSync({ 'manifest.json': strToU8(JSON.stringify(manifest)), ...files }, { level: 3 }));
  } finally { await rm(folder, { recursive: true, force: true }); }
}
export async function saveBackup(store: Store, automatic = false) {
  const dir = join(dirname(store.path), 'backups');
  await mkdir(dir, { recursive: true });
  const path = join(dir, (automatic ? 'auto-' : 'arena-') + timestamp().replaceAll(':', '-') + '-' + randomUUID().slice(0, 8) + '.zip');
  await writeFile(path, await createBackup(store), { flag: 'wx' });
  if (automatic) {
    const files = (await readdir(dir)).filter(name => /^auto-[\dTZ.\-]+-[a-f0-9]{8}\.zip$/.test(name)).sort();
    for (const name of files.slice(0, Math.max(0, files.length - 10))) await unlink(join(dir, name));
  }
  return path;
}
export async function validateBackup(archive: Uint8Array) {
  if (archive.length > backupLimit) throw badBackup();
  let data: Uint8Array;
  let manifest: z.infer<typeof manifestSchema>;
  const avatars: [string, Buffer][] = [];
  const media: [string, Buffer][] = [];
  try {
    const seen = new Set<string>();
    let total = 0;
    const files = unzipSync(archive, { filter: entry => {
      const limit = entry.name === 'manifest.json' ? 1024 * 1024 :
        entry.name === 'arena.sqlite' || mediaPath(entry.name) ? backupLimit : avatarPath(entry.name) ? avatarLimit : 0;
      if (!limit || seen.has(entry.name) || entry.originalSize < 1 || entry.originalSize > limit || entry.size > archive.length) throw badBackup();
      total += entry.originalSize;
      if (total > backupLimit + 1024 * 1024 || seen.size >= 4096) throw badBackup();
      seen.add(entry.name);
      return true;
    } });
    manifest = manifestSchema.parse(JSON.parse(strFromU8(files['manifest.json'])));
    data = files['arena.sqlite'];
    if (!data || Object.keys(manifest.files).length !== seen.size - 1) throw badBackup();
    for (const [name, expected] of Object.entries(manifest.files)) {
      const value = files[name];
      if (!value || value.length !== expected.size || digest(value) !== expected.sha256) throw badBackup();
      if (name === 'arena.sqlite') continue;
      if (mediaPath(name)) {
        const bytes = Buffer.from(value);
        if (videoType(bytes) !== name.split('.').at(-1)) throw badBackup();
        media.push([name.slice(6), bytes]);
        continue;
      }
      if (!avatarPath(name)) throw badBackup();
      const bytes = Buffer.from(value);
      const filename = name.slice(8);
      if (avatarKind(bytes) !== filename.split('.')[1] || expected.sha256 !== filename.split('.')[0]) throw badBackup();
      avatars.push([filename, bytes]);
    }
    if (!manifest.files['arena.sqlite']) throw badBackup();
  } catch { throw badBackup(); }
  const folder = await mkdtemp(join(tmpdir(), 'arena-validate-'));
  try {
    const path = join(folder, 'arena.sqlite');
    await writeFile(path, data);
    const db = new DatabaseSync(path, { readOnly: true });
    const expected = openStore(':memory:', manifest.schemaVersion);
    try {
      db.exec('PRAGMA trusted_schema=OFF;');
      const schema = "SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name";
      if (JSON.stringify(db.prepare(schema).all()) !== JSON.stringify(expected.db.prepare(schema).all()) ||
        JSON.stringify(db.prepare('SELECT version,checksum FROM schema_migrations ORDER BY version').all()) !==
          JSON.stringify(expected.db.prepare('SELECT version,checksum FROM schema_migrations ORDER BY version').all()) ||
        Number(db.prepare('PRAGMA user_version').get()?.user_version) !== manifest.schemaVersion ||
        db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok' ||
        db.prepare('PRAGMA foreign_key_check').get() !== undefined) throw badBackup();
    } finally { db.close(); expected.db.close(); }
    return { data, manifest, avatars, media };
  } catch { throw badBackup(); }
  finally { await rm(folder, { recursive: true, force: true }); }
}
export async function stageRestore(store: Store, archive: Uint8Array) {
  if (store.path === ':memory:') throw new ArenaError(409, 'RESTORE_UNAVAILABLE', 'Восстановление доступно для файловой БД.');
  if (existsSync(pending(store.path))) throw new ArenaError(409, 'RESTORE_PENDING', 'Восстановление уже ожидает перезапуска.');
  const { data, manifest, avatars, media } = await validateBackup(archive);
  await saveBackup(store);
  for (const [name, bytes] of avatars) await storeAvatar(store, bytes, name);
  if (media.length) {
    const folder = mediaFolder(store);
    await mkdir(folder, { recursive: true });
    for (const [name, bytes] of media) {
      const path = join(folder, name);
      if (existsSync(path)) {
        if (!(await readFile(path)).equals(bytes)) throw new ArenaError(409, 'MEDIA_CONFLICT', 'Локальный медиафайл отличается от архивного.');
      } else {
        const temporary = path + '-restore-' + randomUUID();
        try {
          await writeFile(temporary, bytes, { flag: 'wx' });
          await link(temporary, path);
        } finally { await rm(temporary, { force: true }); }
      }
    }
  }
  const temporary = pending(store.path) + '-' + randomUUID();
  try {
    await writeFile(temporary, data, { flag: 'wx' });
    await link(temporary, pending(store.path));
  } finally { await rm(temporary, { force: true }); }
  return { restartRequired: true, manifest };
}
export async function applyStagedRestore(path: string) {
  const replacement = pending(path);
  if (!existsSync(replacement)) return false;
  const existing = openStore(path);
  try {
    const checkpoint = existing.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
    if (Number(checkpoint?.busy) !== 0) throw new Error('Закройте другой экземпляр AI Arena для восстановления.');
    await saveBackup(existing);
  } finally { existing.db.close(); }
  await rename(replacement, path);
  return true;
}
