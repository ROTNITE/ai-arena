import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ArenaError } from '../services/arena.js';

export const videoLimit = 128 * 1024 * 1024;
let available: boolean | undefined;
let busy = false;
export function hasFfmpeg() {
  available ??= spawnSync('ffmpeg', ['-version'], { stdio: 'ignore', timeout: 3000, windowsHide: true }).status === 0;
  return available;
}
export async function convertMp4(webm: Buffer, signal: AbortSignal) {
  if (!hasFfmpeg()) throw new ArenaError(503, 'FFMPEG_MISSING', 'Установите FFmpeg: winget install Gyan.FFmpeg. Затем перезапустите арену.');
  if (busy) throw new ArenaError(429, 'EXPORT_BUSY', 'Дождитесь окончания текущего MP4-экспорта.');
  if (webm.length < 8 || webm.readUInt32BE(0) !== 0x1a45dfa3) throw new ArenaError(422, 'INVALID_WEBM', 'Некорректный WebM.');
  busy = true;
  let folder: string | undefined;
  try {
    folder = await mkdtemp(join(tmpdir(), 'arena-video-'));
    const input = join(folder, 'input.webm'), output = join(folder, 'output.mp4');
    await writeFile(input, webm);
    await new Promise<void>((resolve, reject) => {
      const child = spawn('ffmpeg', ['-nostdin', '-v', 'error', '-protocol_whitelist', 'file',
        '-f', 'matroska', '-i', input, '-map', '0:v:0', '-an', '-sn', '-dn', '-vf', 'fps=30',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '4', '-preset', 'fast',
        '-movflags', '+faststart', '-fs', String(videoLimit), output],
      { signal, windowsHide: true, stdio: 'ignore', timeout: 180_000 });
      child.on('error', reject);
      child.on('close', code => code === 0 ? resolve() : reject(new ArenaError(422, 'TRANSCODE_FAILED', 'FFmpeg не смог обработать клип.')));
    });
    const size = (await stat(output)).size;
    if (size <= 0 || size >= videoLimit) throw new ArenaError(422, 'EXPORT_SIZE', 'Попробуйте экспортировать меньший диапазон.');
    return await readFile(output);
  } finally {
    busy = false;
    if (folder) await rm(folder, { recursive: true, force: true });
  }
}
