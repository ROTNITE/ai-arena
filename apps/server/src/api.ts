import Fastify from 'fastify';
import staticFiles from '@fastify/static';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { games } from '../../../packages/core/src/registry.js';
import { protocolVersion } from '../../../packages/protocol/src/index.js';
import { openStore, schemaVersion, type Store } from './db/store.js';
import { backupLimit, createBackup, saveBackup, stageRestore, validateBackup } from './jobs/backup.js';
import { hasFfmpeg, videoLimit } from './jobs/video.js';
import { avatarLimit, loadAvatar, storeAvatar } from './jobs/avatar.js';
import { ExportJobs, exportOptions } from './jobs/exports.js';
import { Arena, ArenaError } from './services/arena.js';
import { EvaluationController } from './analysis/controller.js';
import { stockfishLimits } from './analysis/stockfish.js';
import type { PositionEvaluation } from '../../../packages/shared/src/evaluation.js';
import { Autoplay } from './services/autoplay.js';
import { CubeRaces } from './services/cube-races.js';
import { DesktopTraces } from './services/desktop-trace.js';
import { ChatApis } from './transport/chat-api.js';
import { chatProfiles } from '../../../packages/shared/src/chat-profiles.js';
import { ArenaDesktop, DesktopError } from './transport/desktop.js';

const routeId = z.object({ id: z.uuid() });
const filter = z.object({ game: z.string().max(30).optional(), mode: z.string().max(100).optional(),
  format: z.enum(['single_elimination', 'round_robin', 'swiss']).optional(), provider: z.string().max(80).optional(),
  participant: z.string().max(80).optional(), ruleset: z.string().max(80).optional(),
  since: z.iso.date().optional(), until: z.iso.date().optional(),
});
const responseSchema = z.strictObject({
  clientRequestId: z.uuid(), rawResponse: z.string().refine(value => Buffer.byteLength(value) <= 131072),
  expectedRevision: z.number().int().nonnegative(), actor: z.uuid().optional(), matchId: z.uuid().optional(),
  sourceConfirmed: z.boolean().optional(), chatUsed: z.string().trim().min(1).max(500).optional(),
});
const prefix = '/api/v1';
const csvValue = (value: unknown) => {
  const text = String(value ?? '');
  return '"' + (/^[=+\-@\t\r]/.test(text) ? "'" : '') + text.replaceAll('"', '""') + '"';
};
export function createServer(options: { store?: Store; logging?: boolean; staticRoot?: string; desktop?: ArenaDesktop; chatApis?:ChatApis; clockNow?:()=>number } = {}) {
  const store = options.store ?? openStore();
  const arena = new Arena(store,options.clockNow);
  if (!options.store) arena.seedCatalog();
  const exports = new ExportJobs(store);
  const evaluation = new EvaluationController();
  const app = Fastify({ logger: options.logging ?? false, bodyLimit: 768 * 1024 });
  const rate = new Map<string, number>();
  const desktop = options.desktop ?? (process.env.AI_ARENA_DESKTOP_PORT ? new ArenaDesktop(Number(process.env.AI_ARENA_DESKTOP_PORT)) : undefined);
  let lastTraceWarning=0;
  const desktopTraces=new DesktopTraces(store,()=>{
    if(Date.now()-lastTraceWarning>60000) {
      lastTraceWarning=Date.now();
      app.log.warn('Desktop diagnostic checkpoint could not be saved');
    }
  });
  const chatApis=options.chatApis??new ChatApis();
  const autoplay = new Autoplay(arena, desktop, decision => { void autoBackup(decision).catch(err => {
    app.log.warn({ name: err instanceof Error ? err.name : 'unknown' }, 'Automatic backup failed');
  }); },desktopTraces.save,chatApis,(account,sentAt)=>{cubeRaces.noteDesktopSuccess(account,sentAt)});
  const cubeRaces:CubeRaces=new CubeRaces(store,arena,desktop,chatApis,()=>autoplay.reserveExternal());
  const streamClosers = new Set<() => void>();
  app.addHook('preClose', async () => { for (const close of streamClosers) close(); await evaluation.close(); });
  const chessWatch=setInterval(()=>{try{arena.tickChessClocks();}catch(err){app.log.error({name:err instanceof Error?err.name:'unknown'},'Chess clock watchdog failed');}},250);
  chessWatch.unref();
  app.addHook('onClose', async () => { clearInterval(chessWatch); await cubeRaces.close(); await autoplay.close(); arena.freezeChessClocks(); await exports.close(); store.db.close(); });
  app.addHook('onRequest', async (request, reply) => {
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(request.host || 'localhost')) throw new ArenaError(403, 'HOST', 'Запрос разрешён только с локального адреса.');
    const origin = request.headers.origin;
    if (origin && origin !== 'http://' + request.host &&
      !(origin === 'http://127.0.0.1:5173' && request.host === '127.0.0.1:4173')) {
      throw new ArenaError(403, 'ORIGIN', 'Источник запроса запрещён.');
    }
    const operation = request.url.split('?')[0];
    if (request.method === 'POST' && ['/backup', '/restore/validate', '/restore/confirm', '/exports']
      .some(path => operation === prefix + path)) {
      const now = Date.now();
      if (now - (rate.get(operation) ?? 0) < 500) throw new ArenaError(429, 'RATE_LIMIT', 'Подождите перед повтором операции.');
      rate.set(operation, now);
    }
    reply.header('X-Content-Type-Options', 'nosniff').header('Referrer-Policy', 'no-referrer');
    if (request.url.startsWith(prefix)) reply.header('Cache-Control', 'no-store');
  });
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ArenaError) return reply.code(error.status).send({ code: error.code, message: error.message, requestId: request.id });
    if (error instanceof DesktopError) return reply.code(503).send({ code: error.code, message: error.message, requestId: request.id });
    if (error instanceof z.ZodError) return reply.code(422).send({ code: 'SCHEMA_ERROR',
      message: 'Проверьте поля запроса.', details: error.issues.map(issue => ({ path: issue.path, message: issue.message })), requestId: request.id });
    if (error && typeof error === 'object' && 'statusCode' in error && typeof error.statusCode === 'number' && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ code: 'BAD_REQUEST', message: 'Некорректный запрос.', requestId: request.id });
    }
    request.log.error({ name: error instanceof Error ? error.name : 'unknown' }, 'Request failed');
    return reply.code(500).send({ code: 'INTERNAL_ERROR', message: 'Внутренняя ошибка арены. Данные хода не изменены.', requestId: request.id });
  });
  app.addHook('onSend', async (_request, reply) => {
    if (String(reply.getHeader('Content-Type')).startsWith('text/html')) {
      reply.header('Content-Security-Policy',
        "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; media-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    }
  });
  const key = (request: { params: unknown }) => routeId.parse(request.params).id;
  app.get('/health', () => ({ ok: store.get<{ ok: number }>('SELECT 1 as ok')?.ok === 1,
    appVersion: '1.0.0', protocolVersion, schemaVersion, node: process.version, os: process.platform,
    ffmpeg: hasFfmpeg(), storage: store.path, analysis: stockfishLimits }));
  app.get(prefix + '/games', () => Object.values(games).map(game =>
    ({ id: game.id, title: game.title, rulesetVersion: game.rulesetVersion, configSchema: game.configSchema, sides: game.sides })));
  app.get(prefix + '/dashboard', () => arena.dashboard());
  app.get(prefix + '/participants', () => arena.participants());
  const desktopState = () => ({ enabled:autoplay.enabled,desktopEnabled:autoplay.desktopEnabled,apiProviders:autoplay.apiProviders(),run:autoplay.status(),runs:autoplay.list(),maxConcurrent:autoplay.maxConcurrent });
  app.get(prefix + '/desktop', desktopState);
  app.get(prefix + '/chat-profiles', () => ({profiles:chatProfiles.map(({id,provider,channel,model,effort,platform,chatUrl})=>({id,provider,channel,model,effort,platform,chatUrl})),
    configuredApi:autoplay.apiProviders()}));
  app.post(prefix+'/participants/engines',request=>{
    const {ids}=z.strictObject({ids:z.array(z.string().max(80)).min(1).max(16)}).parse(request.body);return arena.importEngines(ids);
  });
  app.post(prefix + '/participants/chat-profiles',request=>{
    const {ids}=z.strictObject({ids:z.array(z.string().min(1).max(160)).min(1).max(32)}).parse(request.body);
    return arena.importChatProfiles(ids);
  });
  app.post(prefix + '/desktop/catalogue', () => autoplay.sync());
  app.post(prefix + '/desktop/show-verification', async () => { await autoplay.showVerification(); return { ok: true }; });
  app.get(prefix + '/desktop/events', (_request, reply) => {
    reply.hijack();
    const stream = reply.raw;
    stream.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    const write = (value: string) => {
      if (!stream.writableEnded && !stream.destroyed && !stream.write(value)) stream.end();
    };
    const unsubscribe = autoplay.subscribe(() => write('data: ' + JSON.stringify(desktopState()) + '\n\n'));
    const keep = setInterval(() => write(': heartbeat\n\n'), 20000);
    keep.unref();
    const close = () => {
      clearInterval(keep);
      unsubscribe();
      streamClosers.delete(close);
      if (!stream.writableEnded) stream.end();
    };
    streamClosers.add(close);
    stream.on('close', close);
  });
  app.post(prefix + '/participants', (request, reply) => reply.code(201).send(arena.saveParticipant(request.body)));
  app.get(prefix + '/participants/:id', request => arena.participant(key(request)));
  app.patch(prefix + '/participants/:id', request => arena.saveParticipant(request.body, key(request)));
  app.delete(prefix + '/participants/:id', request => arena.deleteParticipant(key(request)));
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: avatarLimit }, (_request, body, done) => done(null, body));
  app.post(prefix + '/avatars', { bodyLimit: avatarLimit }, async request => {
    if (!Buffer.isBuffer(request.body)) throw new ArenaError(415, 'AVATAR_REQUIRED', 'Выберите файл аватара.');
    return { avatar: await storeAvatar(store, request.body) };
  });
  app.get(prefix + '/avatars/:name', async (request, reply) => {
    const { name } = z.object({ name: z.string() }).parse(request.params);
    const image = await loadAvatar(store, name);
    return reply.type(image.mime)
      .header('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:")
      .header('Cross-Origin-Resource-Policy', 'same-origin')
      .send(image.bytes);
  });
  app.get(prefix + '/tournaments', () => arena.tournaments());
  app.post(prefix + '/tournaments/preview', request => arena.preview(request.body));
  app.post(prefix + '/tournaments', (request, reply) => reply.code(201).send(arena.createTournament(request.body)));
  app.get(prefix + '/tournaments/:id', request => arena.tournament(key(request)));
  app.patch(prefix + '/tournaments/:id', request => arena.updateTournament(key(request), request.body));
  app.patch(prefix + '/tournaments/:id/roster', request => arena.updateRoster(key(request), request.body));
  app.delete(prefix + '/tournaments/:id', async request => {
    const id = key(request);
    const { confirmation } = z.strictObject({ confirmation: z.uuid() }).parse(request.body);
    if (confirmation !== id) throw new ArenaError(422, 'DELETE_CONFIRM', 'Подтвердите удаление этого турнира.');
    for (const round of arena.tournament(id).rounds) for (const match of round.matches) autoplay.assertManual(match.id);
    const files = arena.deleteTournament(id);
    const mediaCleanupFailed = await exports.removeArtifacts(files);
    if (mediaCleanupFailed) request.log.warn({ tournamentId: id, count: mediaCleanupFailed }, 'Tournament media cleanup failed');
    return { ok: true, mediaCleanupFailed };
  });
  app.get(prefix + '/tournaments/:id/journal', request => arena.tournamentJournal(key(request)));
  app.get(prefix + '/tournaments/:id/bracket', request => arena.tournament(key(request)).rounds);
  app.get(prefix + '/tournaments/:id/export', request => arena.tournamentExport(key(request), request.headers['x-arena-judge'] === 'confirmed'));
  app.post(prefix + '/tournaments/:id/start', request => arena.startTournament(key(request)));
  app.post(prefix + '/tournaments/:id/prepare', request => arena.prepareTournament(key(request)));
  app.post(prefix + '/tournaments/:id/pause', request => {
    const tournament = arena.tournamentStatus(key(request), false);
    for (const round of tournament.rounds) for (const match of round.matches) if (autoplay.owns(match.id)) autoplay.stop(match.id);
    return tournament;
  });
  app.post(prefix + '/tournaments/:id/resume', request => arena.tournamentStatus(key(request), true));
  app.get(prefix + '/tournaments/:id/csv', (request, reply) => {
    const tour = arena.tournament(key(request));
    const rows = [['Раунд', 'Участник A', 'Участник B', 'Счёт A', 'Счёт B', 'Исход'], ...tour.rounds.flatMap(round =>
      round.matches.map(match => [round.number, ...match.players.map(id => tour.players.find(p => p.entrantId === id)?.displayName ?? 'BYE'),
        ...match.score, match.result?.method ?? match.status]))];
    return reply.type('text/csv; charset=utf-8').send('\uFEFF' + rows.map(row => row.map(csvValue).join(',')).join('\r\n'));
  });
  app.post(prefix + '/matches/custom', (request, reply) => reply.code(201).send(arena.createCustomMatch(request.body)));
  app.post(prefix + '/matches/human', (request, reply) => reply.code(201).send(arena.createHumanMatch(request.body)));
  app.get(prefix + '/matches', () => arena.matchList());
  app.get(prefix + '/matches/:id', (request, reply) => {
    const spectator = (request.query as { view?: string }).view === 'spectator';
    reply.header('Cache-Control', 'no-store');
    return arena.match(key(request), true, spectator);
  });
  app.post(prefix + '/matches/:id/auto/start', (request, reply) => {
    const options=z.strictObject({profile:z.enum(['classic','fast']).optional(),parallel:z.boolean().optional(),apiConsent:z.literal(true).optional()}).parse(request.body??{});
    return reply.code(202).send(autoplay.start(key(request),options));
  });
  app.get(prefix + '/matches/:id/diagnostics', (request, reply) => {
    const id=key(request);
    if(!store.get('SELECT id FROM matches WHERE id=?',id)) throw new ArenaError(404,'NOT_FOUND','Матч не найден.');
    const query=z.object({download:z.literal('1').optional()}).parse(request.query);
    if(query.download) reply.header('Content-Disposition','attachment; filename="ai-arena-diagnostics-'+id.slice(0,8)+'.json"');
    return desktopTraces.report(id,!!query.download);
  });
  app.post(prefix + '/matches/:id/auto/stop', request => autoplay.stop(key(request)));
  app.post(prefix+'/matches/:id/engine/turn',request=>autoplay.engineStep(key(request)));
  app.get(prefix+'/cube-races',()=>cubeRaces.list());
  app.post(prefix+'/cube-races',(request,reply)=>reply.code(201).send(cubeRaces.create(request.body)));
  app.get(prefix+'/cube-races/:id',request=>cubeRaces.get(key(request)));
  app.post(prefix+'/cube-races/:id/check-limits',request=>cubeRaces.refreshLimits(key(request)));
  app.post(prefix+'/cube-races/:id/start',async(request,reply)=>{const body=z.strictObject({apiConsent:z.boolean().optional()}).parse(request.body??{});await cubeRaces.refreshLimits(key(request));return reply.code(202).send(cubeRaces.start(key(request),body.apiConsent))});
  app.post(prefix+'/cube-races/:id/stop',request=>cubeRaces.stop(key(request)));
  const manualMatch = (request: { params: unknown }) => {
    const id = key(request);
    autoplay.assertManual(id);
    return id;
  };
  const manualDecision = (request: { params: unknown }) => {
    const id = key(request);
    const row = store.get<{ match_id: string }>('SELECT s.match_id FROM decisions d JOIN game_sessions s ON s.id=d.session_id WHERE d.id=?', id);
    if (row) autoplay.assertManual(row.match_id);
    return id;
  };
  app.post(prefix + '/matches/:id/start', request => arena.startMatch(manualMatch(request)));
  app.post(prefix + '/matches/:id/pause', request => arena.matchStatus(manualMatch(request), false));
  app.post(prefix + '/matches/:id/resume', request => {
    const body = z.strictObject({ reason: z.string().trim().min(1).max(500).optional() }).parse(request.body ?? {});
    return arena.matchStatus(manualMatch(request), true, body.reason);
  });
  app.post(prefix + '/matches/:id/abort', request => {
    const { reason } = z.strictObject({ reason: z.string().trim().min(1).max(500) }).parse(request.body);
    return arena.abortMatch(manualMatch(request), reason);
  });
  app.post(prefix + '/matches/:id/recovery-mode', request => arena.switchContext(manualMatch(request)));
  app.post(prefix + '/matches/:id/chess-clock/start', request => arena.startChessClock(manualMatch(request)));
  app.post(prefix + '/matches/:id/timer-start', request => arena.timer(manualMatch(request), 'start'));
  app.post(prefix + '/matches/:id/timer-received', request => arena.timer(manualMatch(request), 'received'));
  app.post(prefix + '/matches/:id/correct', request => {
    const { reason } = z.strictObject({ reason: z.string().trim().min(1).max(500) }).parse(request.body);
    return arena.correct(manualMatch(request), reason);
  });
  app.get(prefix + '/matches/:id/current-decision', (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const decision=arena.visibleDecision(key(request));
    return decision ?? reply.type('application/json').send('null');
  });
  app.post(prefix + '/decisions/:id/human-action', (request, reply) => {
    const body = z.strictObject({ clientRequestId: z.uuid(), expectedRevision: z.number().int().nonnegative(),
      matchId: z.uuid(), action: z.record(z.string(), z.unknown()) }).parse(request.body);
    const outcome = arena.submitHuman(key(request), body);
    return reply.code(outcome.accepted ? 200 : outcome.code === 'INTERNAL_ERROR' ? 500 : 422).send(outcome);
  });
  app.post(prefix + '/decisions/:id/copy-mark', request => {
    const body = z.strictObject({ recovery: z.boolean().default(false) }).parse(request.body ?? {});
    return arena.copyMark(manualDecision(request), body.recovery);
  });
  app.post(prefix + '/decisions/:id/submit', (request, reply) => {
    const outcome = arena.submit(manualDecision(request), responseSchema.parse(request.body));
    const ignored = ['STALE_DECISION', 'WRONG_MATCH', 'SOURCE_CONFIRMATION_REQUIRED', 'PROVIDER_GENERATION'].includes(outcome.code);
    return reply.code(outcome.accepted ? 200 : outcome.code === 'INTERNAL_ERROR' ? 500 : ignored ? 409 : 422).send(outcome);
  });
  app.get(prefix + '/gamesessions/:id/public', request => arena.game(key(request)));
  app.get(prefix + '/gamesessions/:id/evaluation', async (request, reply): Promise<PositionEvaluation> => {
    const sessionId = key(request);
    const { revision } = z.object({ revision: z.coerce.number().int().min(0).max(1024) }).parse(request.query);
    const input = arena.analysisPosition(sessionId, revision);
    if (!input) throw new ArenaError(409, 'STALE_POSITION', 'Эта позиция уже не актуальна.');
    reply.header('Cache-Control', 'no-store');
    return { sessionId, revision, evaluation: await evaluation.get(input) };
  });
  app.get(prefix + '/gamesessions/:id/operator', request => {
    if (request.headers['x-arena-judge'] !== 'confirmed') throw new ArenaError(403, 'JUDGE_CONFIRM', 'Подтвердите открытие закрытых данных.');
    return arena.operator(key(request));
  });
  app.get(prefix + '/gamesessions/:id/events', request => { const id = key(request); arena.game(id); return arena.events(id); });
  app.get(prefix + '/gamesessions/:id/audit', request => arena.auditGame(key(request)));
  app.get(prefix + '/gamesessions/:id/private-audit', request => {
    if (request.headers['x-arena-judge'] !== 'confirmed') throw new ArenaError(403, 'JUDGE_CONFIRM', 'Подтвердите открытие закрытых данных.');
    return arena.privateAudit(key(request));
  });
  app.get(prefix + '/rankings', request => {
    const { game, mode, ...filters } = filter.parse(request.query);
    return arena.rankings(game, mode, filters);
  });
  app.get(prefix + '/replays', () => arena.replayList());
  app.get(prefix + '/replays/:id', (request, reply) => {
    const spectator = (request.query as { view?: string }).view === 'spectator';
    if (spectator) reply.header('Cache-Control', 'no-store');
    return arena.replay(key(request), spectator);
  });
  app.get(prefix + '/replays/:id/pgn', (request, reply) => reply.type('application/x-chess-pgn; charset=utf-8').send(arena.pgn(key(request))));
  app.post(prefix + '/replays/:id/markers', request => {
    const body = z.strictObject({ sequence: z.number().int().nonnegative(), label: z.string().trim().min(1).max(100) }).parse(request.body);
    return arena.marker(key(request), body.sequence, body.label);
  });
  const preferences = z.strictObject({ theme: z.enum(['dark', 'light']).default('dark'), motion: z.boolean().default(true),
    motionScale: z.number().min(0.5).max(2).default(1),
    sounds: z.boolean().default(false), defaultPreset: z.enum(['STRICT', 'SHOWCASE', 'BLITZ']).default('SHOWCASE'),
    sayMaxChars: z.number().int().min(1).max(100).default(100),
    maxAttemptsPerDecision: z.number().int().min(1).max(2).default(2),
    autoBackup: z.boolean().default(false) });
  const settings = () => preferences.parse(JSON.parse(store.get<{ value: string }>("SELECT value FROM settings WHERE key='preferences'")?.value ?? '{}'));
  app.get(prefix + '/settings', settings);
  app.patch(prefix + '/settings', request => {
    const patch = z.record(z.string(), z.unknown()).parse(request.body);
    const next = preferences.parse({ ...settings(), ...patch });
    store.run("INSERT INTO settings VALUES ('preferences',?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at", JSON.stringify(next), new Date().toISOString());
    return next;
  });
  async function autoBackup(decision: string) {
    if (store.path === ':memory:' || !settings().autoBackup) return;
    const pending = store.get<{ id: string }>(`
      SELECT t.id FROM decisions d JOIN game_sessions g ON g.id=d.session_id JOIN matches m ON m.id=g.match_id
      JOIN tournaments t ON t.id=m.tournament_id
      WHERE d.id=? AND t.status='COMPLETED'
      AND NOT EXISTS (SELECT 1 FROM settings b WHERE b.key='auto-backup/' || t.id)
    `, decision);
    if (!pending) return;
    const marker = 'auto-backup/' + pending.id;
    store.run('INSERT INTO settings VALUES (?,?,?)', marker, 'true', new Date().toISOString());
    try { await saveBackup(store, true); }
    catch (error) {
      store.run('DELETE FROM settings WHERE key=?', marker);
      app.log.warn({ error: error instanceof Error ? error.name : 'unknown' }, 'Automatic backup failed');
    }
  }
  app.addHook('onResponse', async request => {
    if (!/^\/api\/v1\/decisions\/[a-f0-9-]+\/(submit|human-action)$/.test(request.url)) return;
    const parsed = routeId.safeParse(request.params);
    if (parsed.success) await autoBackup(parsed.data.id);
  });
  app.addContentTypeParser('application/zip', { parseAs: 'buffer', bodyLimit: backupLimit }, (_request, body, done) => done(null, body));
  app.addContentTypeParser('video/webm', { parseAs: 'buffer', bodyLimit: videoLimit }, (_request, body, done) => done(null, body));
  app.post(prefix + '/exports', { bodyLimit: videoLimit }, (request, reply) => {
    if (!Buffer.isBuffer(request.body)) throw new ArenaError(415, 'WEBM_REQUIRED', 'Передайте клип WebM.');
    return reply.code(202).send(exports.enqueue(request.body, exportOptions.parse(request.query)));
  });
  app.get(prefix + '/exports/:id', request => exports.status(key(request)));
  app.delete(prefix + '/exports/:id', request => exports.cancel(key(request)));
  app.get(prefix + '/exports/:id/file', async (request, reply) => {
    const id = key(request);
    const file = await exports.file(id);
    return reply.type('video/' + file.kind)
      .header('Content-Disposition', 'attachment; filename=ai-arena-' + id.slice(0, 8) + '.' + file.kind).send(file.bytes);
  });
  app.post(prefix + '/backup', async (_request, reply) => reply.type('application/zip')
    .header('Content-Disposition', 'attachment; filename=ai-arena-backup.zip').send(await createBackup(store)));
  app.post(prefix + '/restore/validate', { bodyLimit: backupLimit }, async request => {
    if (!Buffer.isBuffer(request.body)) throw new ArenaError(415, 'ZIP_REQUIRED', 'Выберите ZIP-архив AI Arena.');
    return (await validateBackup(request.body)).manifest;
  });
  app.post(prefix + '/restore/confirm', { bodyLimit: backupLimit }, async request => {
    if (request.headers['x-arena-restore'] !== 'confirmed' || !Buffer.isBuffer(request.body)) throw new ArenaError(422, 'RESTORE_CONFIRM', 'Подтвердите восстановление.');
    return stageRestore(store, request.body);
  });
  const root = options.staticRoot ?? resolve('dist/web');
  if (existsSync(root)) {
    app.register(staticFiles, { root });
    app.setNotFoundHandler((request, reply) => {
      if (request.method === 'GET' && !request.url.startsWith('/api/') && !request.url.startsWith('/assets/') &&
        request.headers.accept?.includes('text/html')) return reply.sendFile('index.html');
      return reply.code(404).send({ code: 'NOT_FOUND', message: 'Маршрут не найден.', requestId: request.id });
    });
  }
  return { app, arena, autoplay, cubeRaces };
}
