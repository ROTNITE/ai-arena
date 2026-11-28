import { spawnSync } from 'node:child_process';
import { expect, test } from 'vitest';

test('MP4 reports FFmpeg missing when it is absent from PATH', () => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== 'path'));
  const program = [
    "import { convertMp4, hasFfmpeg } from './apps/server/src/jobs/video.ts';",
    "if (hasFfmpeg()) throw new Error('FFmpeg unexpectedly on PATH');",
    "try { await convertMp4(Buffer.alloc(20), new AbortController().signal); process.exitCode = 2; }",
    "catch (error) { if (error.code !== 'FFMPEG_MISSING') throw error; }",
  ].join('\n');
  const child = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', program], {
    env: { ...env, PATH: '' }, encoding: 'utf8', windowsHide: true, timeout: 8_000,
  });
  expect(child.error).toBeUndefined();
  expect(child.status, child.stderr).toBe(0);
});
