import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { ArenaError } from '../services/arena.js';
import { json, timestamp, type Store } from '../db/store.js';
import { convertMp4, hasFfmpeg, videoLimit } from './video.js';

export const exportOptions = z.object({
  sessionId: z.uuid(),
  kind: z.enum(['webm', 'mp4']),
  profile: z.enum(['stream_16_9', 'shorts_9_16', 'clean_board', 'commentary']),
  from: z.coerce.number().int().nonnegative(),
  to: z.coerce.number().int().nonnegative(),
  speed: z.coerce.number().positive().max(4),
  titleCard: z.enum(['true', 'false']).default('false'),
});
type Options = z.output<typeof exportOptions>;
type Job = { id: string; status: 'PROCESSING' | 'COMPLETED' | 'FAILED' | 'CANCELLED'; progress: number; message?: string };
export const mediaName = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.(webm|mp4)$/;
export const mediaFolder = (store: Store) => join(dirname(store.path), 'media');

export function videoType(bytes: Buffer) {
  if (bytes.length > videoLimit || bytes.length < 12) return;
  if (bytes.readUInt32BE(0) === 0x1a45dfa3) return 'webm';
  if (bytes.toString('ascii', 4, 8) === 'ftyp') return 'mp4';
}
type Artifact = { id: string; kind: string; path: string };
export class ExportJobs {
  private current?: { job: Job; controller: AbortController; promise?: Promise<void> };
  private readonly failures = new Map<string, Job>();
  constructor(private readonly store: Store) {}
  enqueue(bytes: Buffer, options: Options) {
    if (this.store.path === ':memory:') throw new ArenaError(409, 'MEDIA_UNAVAILABLE', 'Для экспорта требуется файловая БД.');
    if (this.current) throw new ArenaError(429, 'EXPORT_BUSY', 'Дождитесь окончания текущего экспорта.');
    if (options.kind === 'mp4' && !hasFfmpeg()) throw new ArenaError(503, 'FFMPEG_MISSING', 'Для MP4 установите FFmpeg через winget install Gyan.FFmpeg.');
    const row = this.store.get<{ revision: number }>('SELECT revision FROM game_sessions WHERE id=?', options.sessionId);
    if (!row) throw new ArenaError(404, 'NOT_FOUND', 'Партия для экспорта не найдена.');
    if (options.from > options.to || options.to > row.revision || videoType(bytes) !== 'webm') {
      throw new ArenaError(422, 'INVALID_EXPORT', 'Проверьте диапазон и исходный WebM.');
    }
    const controller = new AbortController();
    const job: Job = { id: randomUUID(), status: 'PROCESSING', progress: 5 };
    this.current = { job, controller };
    this.current.promise = this.run(job, options, bytes, controller.signal);
    return { ...job };
  }
  private async run(job: Job, options: Options, bytes: Buffer, signal: AbortSignal) {
    const folder = mediaFolder(this.store);
    const name = job.id + '.' + options.kind;
    const path = join(folder, name);
    const temporary = path + '.tmp';
    let written = false;
    try {
      const output = options.kind === 'mp4' ? await convertMp4(bytes, signal) : bytes;
      signal.throwIfAborted();
      job.progress = 85;
      await mkdir(folder, { recursive: true });
      await writeFile(temporary, output, { flag: 'wx' });
      signal.throwIfAborted();
      await rename(temporary, path);
      written = true;
      signal.throwIfAborted();
      this.store.run('INSERT INTO media_artifacts VALUES (?,?,?,?,?,?)', job.id, options.sessionId, options.kind,
        name, json({ ...options, size: output.length }), timestamp());
      job.status = 'COMPLETED';
      job.progress = 100;
    } catch (error) {
      if (written) await rm(path, { force: true }).catch(() => undefined);
      job.status = signal.aborted ? 'CANCELLED' : 'FAILED';
      job.message = error instanceof ArenaError ? error.message : signal.aborted ? 'Экспорт отменён.' : 'Не удалось сохранить видео.';
      this.failures.set(job.id, job);
      if (this.failures.size > 32) this.failures.delete(this.failures.keys().next().value!);
    } finally {
      await rm(temporary, { force: true }).catch(() => undefined);
      this.current = undefined;
    }
  }
  async close() {
    const active = this.current;
    active?.controller.abort();
    await active?.promise;
  }
  async removeArtifacts(artifacts: Artifact[]) {
    let failed = 0;
    for (const { id, kind, path } of artifacts) {
      if (!mediaName.test(path) || path !== id + '.' + kind) { failed++; continue; }
      try { await rm(join(mediaFolder(this.store), path), { force: true }); }
      catch { failed++; }
    }
    return failed;
  }
  cancel(key: string) {
    if (this.current?.job.id === key) this.current.controller.abort();
    return this.status(key);
  }
  private artifact(id: string) {
    const row = this.store.get<Artifact>('SELECT id,kind,path,metadata FROM media_artifacts WHERE id=?', id);
    if (!row || !mediaName.test(row.path) || row.path !== id + '.' + row.kind) throw new ArenaError(404, 'NOT_FOUND', 'Экспорт не найден.');
    return row;
  }
  status(key: string) {
    if (this.current?.job.id === key) return this.current.job;
    const failure = this.failures.get(key);
    if (failure) return failure;
    this.artifact(key);
    return { id: key, status: 'COMPLETED', progress: 100 };
  }
  async file(key: string) {
    const artifact = this.artifact(key);
    try { return { kind: artifact.kind, bytes: await readFile(join(mediaFolder(this.store), artifact.path)) }; }
    catch { throw new ArenaError(404, 'MEDIA_MISSING', 'Локальный файл экспорта отсутствует. Можно записать клип заново.'); }
  }
}
