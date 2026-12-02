import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { unzipSync, zipSync, strToU8 } from 'fflate';
import { expect, test } from 'vitest';
import { openStore } from '../../apps/server/src/db/store.js';
import { Arena } from '../../apps/server/src/services/arena.js';
import { applyStagedRestore, createBackup, stageRestore, validateBackup } from '../../apps/server/src/jobs/backup.js';
import { loadAvatar, storeAvatar } from '../../apps/server/src/jobs/avatar.js';

test('validate and atomically restore a ZIP with SQLite and avatar, reject corruption and path traversal', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'arena-backup-test-'));
  const path = join(directory, 'arena.sqlite');
  let store = openStore(path);
  try {
    const image = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><circle r="5"/></svg>');
    const avatar = await storeAvatar(store, image);
    const arena = new Arena(store);
    const person = arena.saveParticipant({ displayName: 'Before backup', model: 'v1', provider: 'Local', avatar });
    const archive = await createBackup(store);
    const valid = await validateBackup(archive);
    expect(valid.manifest.schemaVersion).toBe(5);
    expect(valid.avatars).toEqual([[avatar, image]]);
    const zip = unzipSync(archive);
    await expect(validateBackup(zipSync({ ...zip, '../escape': strToU8('not allowed') }))).rejects.toMatchObject({ code: 'INVALID_BACKUP' });
    await expect(validateBackup(zipSync({ ...zip, 'manifest.json': strToU8('{}') }))).rejects.toMatchObject({ code: 'INVALID_BACKUP' });
    arena.saveParticipant({ displayName: 'After backup' }, person.id);
    await expect(stageRestore(store, archive)).resolves.toMatchObject({ restartRequired: true });
    expect(arena.participant(person.id).displayName).toBe('After backup');
    store.db.close();
    expect(await applyStagedRestore(path)).toBe(true);
    store = openStore(path);
    expect(new Arena(store).participant(person.id).displayName).toBe('Before backup');
    expect(await loadAvatar(store, avatar)).toEqual({ bytes: image, mime: 'image/svg+xml' });
    expect(await applyStagedRestore(path)).toBe(false);
  } finally {
    if (store.db.isOpen) store.db.close();
    await rm(directory, { recursive: true, force: true });
  }
});
