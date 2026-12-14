import { randomUUID as id } from 'node:crypto';
import { z } from 'zod';
import { ActionError, draw, win, type GameId, type GameResult, type GameState, type Pair } from '../../../../packages/core/src/game.js';
import { games } from '../../../../packages/core/src/registry.js';
import { chessPgn, chessCaptures, chessCaptureTimeline, chessFlagResult, chessMovesMade } from '../../../../packages/core/src/games/chess.js';
import { attachChessClock, chessRatingKey, compactTimedChessPacket, getChessControl, type ChessClockView } from '../../../../packages/core/src/chess-clock.js';
import { ChessClocks } from './chess-clocks.js';
import { bracket, roundRobin, standings, swiss, type Slots } from '../../../../packages/core/src/tournament.js';
import { shuffle } from '../../../../packages/core/src/random.js';
import { measurementMode, parseResponse, protocolVersion, readDecisionId, renderPrompt } from '../../../../packages/protocol/src/index.js';
import { autoEffort, effortSchema, participantSchema, tournamentSchema, humanMatchSchema, type Effort, type Participant, type TournamentConfig } from '../../../../packages/shared/src/index.js';
import { predefinedCatalog } from './catalog.js';
import type { PacketKind, TraceInput } from '../../../../packages/shared/src/desktop-trace.js';
import { requiresAutomaticOpponent } from '../../../../packages/shared/src/human-play.js';
import { apiProfile, automaticProfile, chatProfile, chatProviders, effortKey, fixedEffort } from '../../../../packages/shared/src/chat-profiles.js';
import { engineProfiles,engineProfile,engineSupports } from '../../../../packages/shared/src/engine-profiles.js';
import { cleanModelProfile, modelIdentity } from '../../../../packages/shared/src/model.js';
import { hash, json, timestamp, type Store } from '../db/store.js';
import { ManualClipboardTransport } from '../transport/index.js';
import { isGenerationError, type DesktopModel } from '../transport/desktop.js';
import type { AnalysisInput } from '../../../../packages/shared/src/evaluation.js';

export class ArenaError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}
const missing = () => new ArenaError(404, 'NOT_FOUND', 'Запись не найдена.');
const conflict = (message: string, code = 'CONFLICT') => new ArenaError(409, code, message);
const need = <T>(value: T | undefined): T => { if (value === undefined) throw missing(); return value; };
const fromJson = <T>(value: string): T => JSON.parse(value) as T;

type TRow = { id: string; status: string; config: string; config_hash: string; created_at: string; finished_at: string | null };
type ERow = { id: string; participant_id: string; snapshot: string; seed_rank: number };
type MRow = { id: string; tournament_id: string; round_id: string; slot: number; a: string | null; b: string | null;
  status: string; score_a: number; score_b: number; result: string | null; completed_at: string | null };
type SRow = { id: string; match_id: string; game_index: number; game_id: GameId; ruleset_version: string; adapter_version: string;
  seed: string; status: string; revision: number; initial_state: string; state: string; result: string | null; created_at: string };
type DRow = { id: string; session_id: string; revision: number; actor: string; packet: string; attempts: number; status: string; copied_at: string | null };
type Event = { sequence: number; actor: string; events: unknown[]; say: string; board: Record<string, unknown>; result: GameResult; at: string; chessClock?:ChessClockView };
type MatchResult = { winnerId: string | null; method: 'normal' | 'technical' | 'bye' | 'seed_tiebreak'; draw: boolean };
type Packet = { text: string; continuation?: string; hash: string; stateHash: string; viewHash: string; rulesHash: string;
  protocolVersion: string; templateVersion: string; adapterVersion: string };
type Round = { id: string; number: number; label: string | null };
const finished = (status: string) => ['COMPLETED', 'FORFEITED', 'BYE'].includes(status);
const isActive = (status: string) => status === 'ACTIVE';
const ratingMode=(config:TournamentConfig)=>{const control=config.game==='chess'?getChessControl(config.gameConfig):undefined;return measurementMode(config.fairness)+(control?'/CHESS_CLOCK/'+chessRatingKey(control):'');};
const eloDelta = (left: number, right: number, score: number) => 32 * (score - 1 / (1 + 10 ** ((right - left) / 400)));
type RatingGroup = { game_id: string; ruleset: string; mode: string };
type EntrantSnapshot = Participant & { effort?: Effort };
const publicPlayer = (player: EntrantSnapshot) => ({
  id: player.id, displayName: player.displayName,
  model: player.model, version: player.version, reasoning: player.reasoning, avatar: player.avatar, color: player.color,
  participantType: player.participantType, effort: player.effort, platform: player.platform,engineId:player.engineId,
});
const labels: Record<string, string> = {
  FORMAT_ERROR: 'Верните DECISION_ID из пакета, одну строку ACTION с JSON-объектом и при необходимости SAY.',
  SCHEMA_ERROR: 'Поля действия не соответствуют схеме игры.',
  ILLEGAL_ACTION: 'Действие запрещено в текущей позиции.',
  TIMEOUT: 'Время ответа истекло.',
};

export class Arena {
  readonly transport = new ManualClipboardTransport();
  private readonly clocks = new Map<string, bigint>();
  private readonly chessClocks:ChessClocks;
  constructor(readonly store: Store,clockNow:()=>number=()=>performance.now()) {
    this.chessClocks=new ChessClocks(store,clockNow);
    if(this.chessClocks.supported)store.transaction(()=>this.chessClocks.recover());
    if (Number(store.get<{user_version:number}>('PRAGMA user_version')?.user_version)>=4 &&
      !store.get("SELECT 1 FROM settings WHERE key='elo-by-effort-v4'")) {
      store.transaction(()=>{
        for (const group of store.all<RatingGroup>('SELECT DISTINCT game_id,ruleset,mode FROM rating_events')) this.rebuildRatings(group);
        store.run('INSERT INTO settings VALUES(?,?,?)','elo-by-effort-v4','true',timestamp());
      });
    }
    for (const session of store.all<SRow>("SELECT * FROM game_sessions WHERE status='IN_PROGRESS'")) {
      const game = games[session.game_id];
      const chain = store.all<{ state: string; hash: string; before_hash: string | null; after_hash: string | null; revision: number; payload: string | null }>(
        'SELECT s.state,s.hash,s.revision,e.before_hash,e.after_hash,e.payload FROM state_snapshots s LEFT JOIN game_events e ON e.session_id=s.session_id AND e.sequence=s.revision WHERE s.session_id=? ORDER BY s.revision', session.id);
      const invalid = !game || game.adapterVersion !== session.adapter_version || game.rulesetVersion !== session.ruleset_version ||
        chain.length !== session.revision + 1 || chain.some((row, index) => {
          if (row.revision !== index || hash(row.state) !== row.hash) return true;
          if (index === 0) return false;
          if (row.before_hash !== chain[index - 1].hash || row.after_hash !== row.hash || !row.payload) return true;
          try {
            const event = fromJson<Event>(row.payload);
            const state = game.deserialize(fromJson(row.state));
            return event.sequence !== index || !state.players.includes(event.actor) ||
              json(event.board) !== json(game.getPublicState(state)) || json(event.result) !== json(state.result);
          } catch { return true; }
        }) ||
        chain.at(-1)?.state !== session.state || chain[0]?.state !== session.initial_state;
      if (invalid) store.transaction(() => {
        store.run("UPDATE game_sessions SET status='QUARANTINED' WHERE id=?", session.id);
        store.run("UPDATE matches SET status='PAUSED' WHERE id=?", session.match_id);
        this.audit('game', session.id, 'QUARANTINED', { revision: session.revision });
      });
      else {
        const current = this.decision(session.id);
        if (current && fromJson<Packet>(current.packet).protocolVersion !== protocolVersion) store.transaction(() => {
          store.run("UPDATE decisions SET status='SUPERSEDED' WHERE id=?", current.id);
          this.openDecision(session, this.matchConfig(this.trow(this.mrow(session.match_id).tournament_id), session.match_id), current.attempts);
          this.audit('game', session.id, 'PROTOCOL_UPGRADED', { revision: session.revision, fromDecision: current.id, protocolVersion });
        });
      }
    }
  }
  private audit(entity: string, key: string, action: string, data: unknown) {
    this.store.run('INSERT INTO audit_log VALUES (?,?,?,?,?,?)', id(), entity, key, action, json(data), timestamp());
  }
  private matchEvent(key: string, type: string, data: unknown = {}) {
    this.store.run('INSERT INTO match_events VALUES (?,?,?,?,?)', id(), key, type, json(data), timestamp());
  }
  private allParticipants() {
    return this.store.all<{ id: string; data: string; demo: number; created_at: string; updated_at: string; seeded: number }>(`
      SELECT p.*,EXISTS(SELECT 1 FROM participant_seeds s WHERE s.participant_id=p.id) AS seeded
      FROM participants p ORDER BY p.created_at,p.id
    `).map(row => ({ ...participantSchema.parse(fromJson(row.data)), id: row.id, demo: !!row.demo,
      predefined: !!row.seeded, createdAt: row.created_at, updatedAt: row.updated_at }));
  }
  participants() {
    const representatives = new Map<string, Participant>();
    const priority = (row: Participant) => (row.predefined ? 0 : 4) + Number(cleanModelProfile(row).model === row.model) * 2 + Number(!!row.chatUrl);
    for (const row of this.allParticipants()) {
      if (row.participantType === 'human') continue;
      const key = modelIdentity(row);
      const previous = representatives.get(key);
      if (!previous || priority(row) > priority(previous)) representatives.set(key, row);
    }
    return [...representatives.values()].map(cleanModelProfile);
  }
  participant(key: string) { return cleanModelProfile(need(this.allParticipants().find(participant => participant.id === key))); }
  saveParticipant(raw: unknown, key?: string, demo = false) {
    return this.store.transaction(() => {
      const previous = key ? this.participant(key) : undefined;
      const base = previous ? fromJson<object>(need(this.store.get<{ data: string }>('SELECT data FROM participants WHERE id=?', key!)).data) : {};
      const patch = z.record(z.string(), z.unknown()).parse(raw);
      if(Object.hasOwn(patch,'engineId')||(previous?.engineId&&Object.keys(patch).some(k=>k!=='active')))throw new ArenaError(422,'ENGINE_BINDING','Уровень движка фиксирован. Выберите другой профиль.');
      if (patch.participantType === 'human' || previous?.participantType === 'human') throw new ArenaError(422, 'HUMAN_PROFILE', 'Профиль человека создаётся только при игре против ИИ.');
      if (Object.hasOwn(patch, 'chatProfileId') || Object.hasOwn(patch, 'desktopModelId') || Object.hasOwn(patch, 'desktopEffort')) throw new ArenaError(422, 'DESKTOP_BINDING', 'Связь с моделью задаётся импортом Arena Desktop.');
      const binding=chatProfile(previous?.chatProfileId);
      const data = cleanModelProfile(participantSchema.parse({ ...base, ...patch,
        ...(binding ? {model:binding.model,provider:chatProviders[binding.provider].name,
          participantType:'fixed_model',chatUrl:binding.chatUrl,platform:binding.platform}:{}),
      }));
      const identity = modelIdentity({ ...data, demo: previous?.demo ?? demo });
      const duplicate = (!previous || modelIdentity(previous) !== identity) &&
        this.participants().find(row => row.id !== key && modelIdentity(row) === identity);
      if (duplicate) {
        if (key) throw conflict('Такая модель уже есть в каталоге.', 'DUPLICATE_PARTICIPANT');
        return duplicate;
      }
      const keyId = this.writeParticipant(data, key, demo);
      this.audit('participant', keyId, previous ? 'EDITED' : 'CREATED', { before: previous, after: data });
      return this.participant(keyId);
    });
  }
  importDesktopModels(models: DesktopModel[]) {
    return this.store.transaction(() => {
      const existing = new Map(this.allParticipants().filter(person => person.desktopModelId)
        .map(person => [person.desktopModelId, person]));
      let created = 0;
      let updated = 0;
      const ids: string[] = [];
      for (const model of models) {
        const previous = existing.get(model.id);
        const name = model.name || model.id;
        const profile = cleanModelProfile({ model: name, displayName: name, desktopModelId: model.id,
          participantType: model.is_router ? 'router' : 'fixed_model' });
        const metadata = { provider: (model.org_display || model.org || 'Arena Desktop').slice(0, 80),
          model: profile.model.slice(0, 120), platform: 'Arena Desktop', desktopModelId: model.id,
          desktopEffort: profile.desktopEffort, participantType: profile.participantType };
        const stored = previous && fromJson<object>(
          need(this.store.get<{ data: string }>('SELECT data FROM participants WHERE id=?', previous.id)).data);
        const displayName = (previous ? cleanModelProfile(previous).displayName : profile.displayName).slice(0, 80);
        const data = participantSchema.parse({ color: model.color, ...stored, ...metadata, displayName });
        if (previous && json(data) === json(stored)) ids.push(previous.id);
        else {
          const key = this.writeParticipant(data, previous?.id);
          ids.push(key);
          this.audit('participant', key, previous ? 'DESKTOP_CATALOG_UPDATED' : 'DESKTOP_CATALOG_IMPORTED', { modelId: model.id });
          if (previous) updated++;
          else created++;
        }
      }
      return { total: ids.length, created, updated, ids };
    });
  }
  importEngines(profileIds:string[]) {
    return this.store.transaction(()=>{
      const known=new Map(this.allParticipants().filter(p=>p.engineId).map(p=>[p.engineId,p]));let created=0;
      const ids=[...new Set(profileIds)].map(engineId=>{
        const profile=engineProfiles.find(p=>p.id===engineId);if(!profile)throw new ArenaError(422,'ENGINE_PROFILE','Неизвестный движок.');
        const old=known.get(engineId);if(old){if(!old.active){const stored=fromJson<object>(need(this.store.get<{data:string}>('SELECT data FROM participants WHERE id=?',old.id)).data);this.writeParticipant(participantSchema.parse({...stored,active:true}),old.id);}return old.id;}
        const key=this.writeParticipant(participantSchema.parse({displayName:profile.title,model:profile.engine+' L'+profile.level,provider:'Local engine',platform:'Локальный движок',engineId,version:'arena-v1',notes:'Уровень сложности, не калиброванный Elo.'}));
        this.audit('participant',key,'ENGINE_IMPORTED',{engineId});created++;return key;
      });return {total:ids.length,created,ids};
    });
  }
  importChatProfiles(profileIds: string[]) {
    return this.store.transaction(() => {
      const known = new Map(this.allParticipants().filter(p => p.chatProfileId).map(p => [p.chatProfileId,p]));
      let created=0;
      const ids=[...new Set(profileIds)].map(profileId => {
        const profile=chatProfile(profileId);
        if(!profile) throw new ArenaError(422,'CHAT_PROFILE','Неизвестный профиль модели.');
        const existing=known.get(profile.id);
        if(existing) return existing.id;
        const data=participantSchema.parse({ displayName:profile.model,model:profile.model,provider:chatProviders[profile.provider].name,
          platform:profile.platform,chatUrl:profile.chatUrl,chatProfileId:profile.id });
        const key=this.writeParticipant(data);
        this.audit('participant',key,'CHAT_PROFILE_IMPORTED',{profileId});
        created++;
        return key;
      });
      return {total:ids.length,created,ids};
    });
  }
  private writeParticipant(data: z.output<typeof participantSchema>, key: string = id(), demo = false) {
    const now = timestamp();
    const provider = this.store.get<{ id: string }>('SELECT id FROM providers WHERE name=?', data.provider)?.id ?? id();
    this.store.run('INSERT OR IGNORE INTO providers VALUES (?,?,?)', provider, data.provider, now);
    this.store.run('INSERT INTO participants VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET provider_id=excluded.provider_id,data=excluded.data,updated_at=excluded.updated_at',
      key, provider, json(data), Number(demo), now, now);
    return key;
  }
  seedCatalog() {
    return this.store.transaction(() => {
      const known = new Map(this.participants().filter(row => !row.demo).map(row => [modelIdentity(row), row.id]));
      const seeds = predefinedCatalog.map(({ key, ...raw }) => ({ key, data: cleanModelProfile(participantSchema.parse(raw)) }));
      const preferred = new Map<string, typeof seeds[number]['data']>();
      for (const { data } of seeds) {
        const identity = modelIdentity(data);
        const current = preferred.get(identity);
        if (!current || (!current.chatUrl && data.chatUrl)) preferred.set(identity, data);
      }
      let added = 0;
      for (const { key, data } of seeds) {
        if (this.store.get('SELECT 1 FROM participant_seeds WHERE seed_key=?', key)) continue;
        const identity = modelIdentity(data);
        const existing = known.get(identity);
        const participant = existing ?? this.writeParticipant(preferred.get(identity)!);
        this.store.run('INSERT INTO participant_seeds VALUES (?,?)', key, participant);
        known.set(identity, participant);
        if (!existing) added++;
      }
      return added;
    });
  }
  deleteParticipant(key: string) {
    return this.store.transaction(() => {
      const identity = modelIdentity(this.participant(key));
      const aliases = this.allParticipants().filter(person => modelIdentity(person) === identity);
      for (const { id } of aliases) {
        const used = this.store.get('SELECT 1 FROM tournament_entrants WHERE participant_id=? LIMIT 1', id) ||
          this.store.get("SELECT 1 FROM tournaments t,json_each(t.config,'$.entrants') e WHERE e.value=? LIMIT 1", id);
        if (used) throw conflict('Модель зарегистрирована в турнире. Её можно архивировать.', 'PARTICIPANT_IN_USE');
      }
      for (const { id } of aliases) {
        this.store.run('DELETE FROM participants WHERE id=?', id);
        this.audit('participant', id, 'DELETED', {});
      }
      return { ok: true };
    });
  }
  private trow(key: string) { return need(this.store.get<TRow>('SELECT * FROM tournaments WHERE id=?', key)); }
  private config(row: TRow) {
    let raw: z.input<typeof tournamentSchema>;
    try{raw=fromJson<z.input<typeof tournamentSchema>>(row.config);if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new Error('Invalid stored config');}
    catch{throw new ArenaError(409,'STORED_CONFIG','Сохранённый регламент '+row.id+' не является объектом JSON. Данные не изменены.');}
    // A false optional marker is semantically identical to its absence. Some
    // older exports used false/null explicitly; normalize only those sentinels.
    const stored=raw as Record<string,unknown>;
    for(const key of ['customMatch','humanAutomatic','humanRelay'])if(stored[key]===false||stored[key]===null)delete stored[key];
    if(stored.humanSide===null)delete stored.humanSide;
    if(stored.seed===null)delete stored.seed;
    const fairness = raw.fairness ?? {};
    // Old SAY tournaments shared text. Do not silently change an ongoing series
    // or fold its historical rating into the new video-only group.
    const legacyComments = fairness.commentsEnabled ?? (fairness.speechMode !== undefined || fairness.preset !== 'STRICT');
    const parsed=tournamentSchema.safeParse({ ...raw, fairness: {
      ...fairness, commentsEnabled: legacyComments,
      speechMode: fairness.speechMode ?? (legacyComments ? 'DIALOGUE' : 'REPLAY_ONLY'),
    } });
    if(!parsed.success)throw new ArenaError(409,'STORED_CONFIG','Сохранённый регламент '+row.id+' несовместим: '+parsed.error.issues.map(issue=>(issue.path.join('.')||'config')+' ('+issue.code+(issue.code==='unrecognized_keys'?': '+issue.keys.join(', '):'')+')').join('; ')+'. Данные не изменены.');
    return parsed.data;
  }
  private matchConfig(row: TRow, matchId: string) {
    const config = this.config(row);
    const recovery = this.store.get<{ found: number }>(
      "SELECT 1 AS found FROM match_events WHERE match_id=? AND type='CONTEXT_MODE_CHANGED' LIMIT 1", matchId);
    return recovery ? { ...config, fairness: { ...config.fairness, contextMode: 'RESUME_SNAPSHOT' as const } } : config;
  }
  private entrants(key: string) {
    return this.store.all<ERow>('SELECT * FROM tournament_entrants WHERE tournament_id=? ORDER BY seed_rank', key)
      .map(row => ({ ...cleanModelProfile(fromJson<EntrantSnapshot>(row.snapshot)), entrantId: row.id, seedRank: row.seed_rank }));
  }
  private listedParticipants(key:string,match:MRow){
    try{return {participants:this.entrants(key).filter(p=>p.entrantId===match.a||p.entrantId===match.b),issue:undefined as string|undefined};}
    catch{
      const participants=this.store.all<ERow>('SELECT * FROM tournament_entrants WHERE tournament_id=? ORDER BY seed_rank',key).filter(p=>p.id===match.a||p.id===match.b).map(row=>{
        let name='Участник '+row.participant_id.slice(0,8);
        try{const snapshot=JSON.parse(row.snapshot);if(typeof snapshot?.displayName==='string'&&snapshot.displayName.trim())name=snapshot.displayName.slice(0,80);}catch{/* fallback name */}
        return {id:row.participant_id,entrantId:row.id,displayName:name};
      });
      return {participants,issue:'Не удалось прочитать один из сохранённых профилей участников.'};
    }
  }
  private rounds(key: string) { return this.store.all<Round>('SELECT id,number,label FROM rounds WHERE tournament_id=? ORDER BY number', key); }
  private matches(key: string) { return this.store.all<MRow>('SELECT * FROM matches WHERE tournament_id=? ORDER BY round_id,slot', key); }
  private mrow(key: string) { return need(this.store.get<MRow>('SELECT * FROM matches WHERE id=?', key)); }
  private srow(key: string) { return need(this.store.get<SRow>('SELECT * FROM game_sessions WHERE id=?', key)); }
  private latest(key: string) { return this.store.get<SRow>('SELECT * FROM game_sessions WHERE match_id=? ORDER BY game_index DESC LIMIT 1', key); }
  private decision(key: string) { return this.store.get<DRow>("SELECT * FROM decisions WHERE session_id=? AND status='OPEN'", key); }
  private records(matches: MRow[]) {
    return matches.map(match => ({ players: [match.a, match.b] as Slots, done: finished(match.status),
      winnerId: match.result ? fromJson<MatchResult>(match.result).winnerId : null }));
  }
  private tourSummary(row: TRow) {
    const config = this.config(row);
    // The series seed determines private decks, codes and puzzle generation.
    const seed = config.humanSide !== undefined && !['COMPLETED', 'ARCHIVED'].includes(row.status) ? undefined : config.seed;
    return { id: row.id, ...config, seed, status: row.status, createdAt: row.created_at, finishedAt: row.finished_at,
      ruleset: games[config.game].rulesetVersion, gameTitle: games[config.game].title };
  }
  // Browsing historical data must not depend on every stored ruleset passing
  // the current strict input schema. Never use a fallback to execute a game.
  private listedTour(row:TRow) {
    try{return {...this.tourSummary(row),listIssue:undefined as string|undefined};}
    catch(error){
      let raw:Record<string,unknown>={};
      try{const parsed=JSON.parse(row.config);if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))raw=parsed;}catch{/* show the record ID even with unreadable JSON */}
      const game=typeof raw.game==='string'&&Object.hasOwn(games,raw.game)?raw.game as GameId:undefined;
      const format=raw.format==='round_robin'||raw.format==='swiss'||raw.format==='single_elimination'?raw.format:undefined;
      const entrants=this.store.all<{participant_id:string}>('SELECT participant_id FROM tournament_entrants WHERE tournament_id=? ORDER BY seed_rank',row.id).map(e=>e.participant_id);
      return {id:row.id,title:typeof raw.title==='string'&&raw.title.trim()?raw.title.slice(0,120):'Сохранённый турнир '+row.id.slice(0,8),game,
        gameTitle:game?games[game].title:'Неизвестная игра',status:row.status,createdAt:row.created_at,finishedAt:row.finished_at,
        customMatch:raw.customMatch===true?true as const:undefined,humanSide:raw.humanSide===0||raw.humanSide===1||raw.humanSide==='random'?raw.humanSide:undefined,
        format,bestOf:raw.bestOf===1||raw.bestOf===3||raw.bestOf===5?raw.bestOf:undefined,entrants,
        listIssue:error instanceof ArenaError&&error.code==='STORED_CONFIG'?error.message:'Не удалось прочитать сохранённый регламент '+row.id+'. Данные не изменены.'};
    }
  }
  tournaments() {
    return this.store.all<TRow>('SELECT * FROM tournaments ORDER BY created_at DESC,id').map(row => this.listedTour(row));
  }
  dashboard() {
    const counts = this.store.get<{ activeTournaments: number; activeMatches: number; sessions: number }>(`
      SELECT (SELECT COUNT(*) FROM tournaments WHERE status='ACTIVE') AS activeTournaments,
        (SELECT COUNT(*) FROM matches WHERE status='IN_PROGRESS') AS activeMatches,
        (SELECT COUNT(*) FROM game_sessions) AS sessions
    `)!;
    const current = this.store.get<{ id: string }>("SELECT id FROM matches WHERE status IN ('IN_PROGRESS','PAUSED') ORDER BY rowid DESC LIMIT 1");
    const recent = this.store.all<TRow>("SELECT * FROM tournaments WHERE status<>'ARCHIVED' ORDER BY created_at DESC,id LIMIT 5").map(row => this.listedTour(row));
    return { ...counts, participants: this.participants().filter(person => person.active).length, current: current?.id, recent };
  }
  tournament(key: string) {
    const row = this.trow(key);
    const config = this.config(row);
    const entrants = this.entrants(key);
    const matches = this.matches(key);
    const final = this.rounds(key).filter(round => round.label !== '3-е место').at(-1);
    const winnerId = row.finished_at && config.format === 'single_elimination'
      ? matches.filter(match => match.round_id === final?.id && match.result).map(match => fromJson<MatchResult>(match.result!).winnerId)[0] : undefined;
    const places = new Map<string, number>();
    if (winnerId) {
      places.set(winnerId, 1);
      const runner = matches.find(match => match.round_id === final?.id && (match.a === winnerId || match.b === winnerId));
      const loser = runner?.a === winnerId ? runner.b : runner?.a;
      if (loser) places.set(loser, 2);
      const bronzeRound = this.rounds(key).find(round => round.label === '3-е место');
      const bronze = matches.find(match => match.round_id === bronzeRound?.id);
      const third = bronze?.result && fromJson<MatchResult>(bronze.result).winnerId;
      if (third) places.set(third, 3);
    }
    return { ...this.tourSummary(row), players: entrants, rounds: this.rounds(key).map(round => ({
      ...round, matches: matches.filter(match => match.round_id === round.id).map(match => this.matchSummary(match)),
    })), standings: standings(entrants.map(player => player.entrantId), this.records(matches), config.format, this.swissRounds(config))
      .map(row => ({ ...row, place: places.get(row.id) ?? row.place }))
      .sort((a, b) => (a.place || Number.MAX_SAFE_INTEGER) - (b.place || Number.MAX_SAFE_INTEGER)),
    winnerId, configHash: row.config_hash };
  }
  tournamentExport(key: string, includePrivate = false) {
    const tournament = this.tournament(key);
    if (includePrivate && !tournament.finishedAt) throw conflict('Закрытый экспорт доступен после завершения турнира.');
    const { seed, players, ...details } = tournament;
    const seedHash = this.config(this.trow(key)).seed;
    const sessions = this.store.all<{ id: string }>(
      'SELECT g.id FROM game_sessions g JOIN matches m ON m.id=g.match_id WHERE m.tournament_id=? ORDER BY g.rowid', key);
    return { schemaVersion: 1, ...details, seedHash: seedHash ? hash(seedHash) : undefined,
      players: players.map(player => ({ ...publicPlayer(player), entrantId: player.entrantId, seedRank: player.seedRank })),
      games: sessions.map(session => this.replay(session.id)),
      ...(includePrivate ? { private: true, seed, audits: sessions.map(session => this.privateAudit(session.id)) } : {}) };
  }
  private swissRounds(config: TournamentConfig) { return config.swissRounds ?? Math.max(3, Math.ceil(Math.log2(config.entrants.length)) + 1); }
  private resolvedConfig(raw: unknown, previous: EntrantSnapshot[] = []) {
    const config = tournamentSchema.parse(raw);
    games[config.game].parseConfig(config.gameConfig);
    const timeControl=config.game==='chess'?getChessControl(config.gameConfig):undefined;
    if(timeControl&&config.fairness.timingMode==='ON')throw new ArenaError(422,'CHESS_CLOCK_CONFLICT','Шахматные часы несовместимы с отдельным ручным таймером ответа.');
    if(timeControl?.mode==='per_move'&&config.fairness.contextMode==='PERSISTENT_CHAT')throw new ArenaError(422,'CHESS_QUALITY_CONTEXT','Режим качества требует снимка восстановления или независимого хода: повтор может открыть новый чат.');
    const people = config.entrants.map(key => this.participant(key));
    if(people.some(p=>!engineSupports(p,config.game)))throw new ArenaError(422,'ENGINE_GAME','Движок не поддерживает выбранную игру.');
    if(people.some(p=>p.engineId)&&config.fairness.timingMode==='ON')throw new ArenaError(422,'ENGINE_TIMER','Для локальных движков используйте обычные шахматные часы или отключите операторский таймер.');
    const humans = people.filter(person => person.participantType === 'human');
    if (config.humanSide === undefined ? humans.length !== 0 : humans.length !== 1) {
      throw conflict('Человек может участвовать только в отдельной дуэли против модели.', 'HUMAN_PROFILE');
    }
    if (config.humanAutomatic && !people.some(automaticProfile)) throw new ArenaError(422, 'AUTO_MODELS', 'Для автоматической дуэли выберите синхронизированную модель Arena Desktop или профиль API.');
    if (humans.length && requiresAutomaticOpponent(config.game) && !config.humanRelay && !people.some(automaticProfile)) {
      throw new ArenaError(422, 'HUMAN_PRIVATE_GAME', 'Для этой игры требуется API или Arena Desktop: ручной пакет раскрыл бы данные соперника.');
    }
    if (new Set(people.map(modelIdentity)).size !== people.length) throw conflict('Одну модель можно зарегистрировать только один раз.', 'DUPLICATE_PARTICIPANT');
    if (config.thirdPlace && (config.format !== 'single_elimination' || people.length < 4)) {
      throw new ArenaError(422, 'THIRD_PLACE_UNAVAILABLE', 'Для матча за третье место нужны как минимум четыре участника олимпийской сетки.');
    }
    if (people.some(p => !p.active)) throw conflict('Архивных участников нельзя добавить в новый турнир.');
    if (config.fairness.preset !== 'SHOWCASE' && !config.allowExperimental && people.some(person =>
      (previous.find(player => player.id === person.id)?.participantType ?? person.participantType) !== 'fixed_model')) {
      throw conflict('Для маршрутизаторов и динамических режимов требуется явное разрешение.', 'EXPERIMENTAL_PARTICIPANT');
    }
    if (people.some(p => p.demo) && people.some(p => !p.demo)) throw conflict('Демонстрационные и реальные участники играют в отдельных турнирах.');
    const efforts = { ...config.efforts };
    for (const person of people) {
      const imported = fixedEffort(previous.find(player => player.id === person.id) ?? person);
      if (imported) efforts[person.id] = imported;
    }
    return { ...config, efforts, seed: config.seed || id() };
  }
  private ordered(config: TournamentConfig, players: string[]) {
    if (config.seeding === 'random') return shuffle(players, config.seed!);
    if (config.seeding === 'rating') {
      const values = new Map(this.rankings(config.game, ratingMode(config)).map(row => [row.variantKey, row.elo]));
      const eloFor=(key:string)=>values.get(key+'|'+effortKey(config.efforts[key]??autoEffort))??1500;
      return [...players].sort((a, b) => eloFor(b)-eloFor(a) || a.localeCompare(b));
    }
    return players;
  }
  private schedule(config: TournamentConfig, players: string[]): Slots[][] {
    return config.format === 'round_robin' ? roundRobin(players) : config.format === 'swiss'
      ? [swiss(players, [], this.swissRounds(config))] : [bracket(players)];
  }
  preview(raw: unknown) {
    const config = this.resolvedConfig(raw);
    if(config.humanSide!==undefined)throw conflict('Используйте создание личного матча.', 'HUMAN_PROFILE');
    return { config, rounds: this.schedule(config, this.ordered(config, config.entrants)) };
  }
  createTournament(raw: unknown) {
    const key = id();
    this.store.transaction(() => {
      const config = this.resolvedConfig(raw);
      if (config.humanSide !== undefined) throw conflict('Используйте создание личного матча.', 'HUMAN_PROFILE');
      this.insertTournament(key, config);
    });
    return this.tournament(key);
  }
  private insertTournament(key: string, config: TournamentConfig) {
    this.store.run('INSERT INTO tournaments VALUES (?,?,?,?,?,NULL)', key, 'DRAFT', json(config), hash(json(config)), timestamp());
    this.saveRoster(key, config);
    this.audit('tournament', key, 'CREATED', config);
  }
  private createDuel(raw: unknown) {
    const key = id();
    const config = this.resolvedConfig(raw);
    this.insertTournament(key, config);
    this.prepare(key, this.trow(key));
    this.store.run("UPDATE tournaments SET status='ACTIVE' WHERE id=?", key);
    this.audit('tournament', key, 'STARTED', { seed: config.seed });
    const matches = this.matches(key);
    if (matches.length !== 1) throw new Error('Custom match must have exactly one pairing');
    this.startMatchInTransaction(matches[0].id);
    return matches[0].id;
  }
  createCustomMatch(raw: unknown) {
    const input = tournamentSchema.parse(raw);
    if (input.humanSide !== undefined) throw conflict('Используйте создание личного матча.', 'HUMAN_PROFILE');
    const matchId = this.store.transaction(() => this.createDuel({ ...input, customMatch: true, format: 'round_robin', thirdPlace: false }));
    return this.match(matchId);
  }
  createHumanMatch(raw: unknown) {
    const input = humanMatchSchema.parse(raw);
    const matchId = this.store.transaction(() => {
      const opponent = this.participant(input.opponentId);
      if (!opponent.active || opponent.demo || opponent.participantType === 'human') {
        throw new ArenaError(422, 'HUMAN_OPPONENT', 'Выберите активную реальную модель.');
      }
      const existing = this.allParticipants().find(person => person.participantType === 'human' && person.displayName === input.name);
      const humanId = existing?.id ?? this.writeParticipant(participantSchema.parse({
        displayName: input.name, provider: 'Human', participantType: 'human', color: '#38bdf8',
      }));
      return this.createDuel({
        title: (input.name + ' vs ' + opponent.displayName).slice(0, 120), game: input.game,
        customMatch: true, humanSide: input.side, ...(input.automatic||opponent.engineId?{humanAutomatic:true}:{}), ...(input.manualRelay&&requiresAutomaticOpponent(input.game)?{humanRelay:true}:{}), format: 'round_robin', bestOf: input.bestOf,
        entrants: [humanId, opponent.id], gameConfig: input.gameConfig, allowExperimental: true,
        efforts: input.effort ? { [opponent.id]: input.effort } : {},
        fairness: { preset: 'SHOWCASE', timingMode: 'OFF', contextMode: 'RESUME_SNAPSHOT', sideSwap: true },
      });
    });
    return this.match(matchId);
  }
  updateRoster(key: string, raw: unknown) {
    const patch = z.strictObject({
      entrants: z.array(z.uuid()), efforts: z.record(z.uuid(), effortSchema),
      allowExperimental: z.boolean(), seeding: z.enum(['manual', 'random', 'rating']),
    }).parse(raw);
    this.store.transaction(() => {
      const row = this.trow(key);
      if (!['DRAFT', 'READY'].includes(row.status)) throw conflict('После запуска состав и Effort зафиксированы.');
      const config = this.resolvedConfig({ ...this.config(row), ...patch }, this.entrants(key));
      if (row.status === 'READY') {
        this.store.run('DELETE FROM matches WHERE tournament_id=?', key);
        this.store.run('DELETE FROM rounds WHERE tournament_id=?', key);
      }
      this.store.run("UPDATE tournaments SET config=?,config_hash=?,status='DRAFT' WHERE id=?", json(config), hash(json(config)), key);
      this.saveRoster(key, config);
      this.audit('tournament', key, 'ROSTER_EDITED', patch);
      if (row.status === 'READY') this.prepare(key, this.trow(key));
    });
    return this.tournament(key);
  }
  private saveRoster(key: string, config: TournamentConfig) {
    const previous = new Map(this.entrants(key).map(player => [player.id, player]));
    this.store.run('DELETE FROM tournament_entrants WHERE tournament_id=?', key);
    config.entrants.forEach((participantId, index) => {
      const old = previous.get(participantId);
      const participant = this.participant(participantId);
      const snapshot: Partial<typeof old> & EntrantSnapshot = old ? { ...old } : { ...participant };
      delete snapshot.entrantId;
      delete snapshot.seedRank;
      const entrantId = old?.entrantId ?? id();
      this.store.run('INSERT INTO tournament_entrants VALUES (?,?,?,?,?)', entrantId, key, participantId,
        json({ ...snapshot, effort: config.efforts[participantId] ?? autoEffort }), index + 1);
    });
  }
  updateTournament(key: string, raw: unknown) {
    const patch = z.strictObject({ title: z.string().trim().min(1).max(120).optional(), description: z.string().max(2000).optional(),
      archive: z.literal(true).optional() }).parse(raw);
    const row = this.trow(key);
    const { archive, ...changes } = patch;
    if (archive && !['DRAFT', 'READY', 'COMPLETED', 'ARCHIVED'].includes(row.status)) throw conflict('Сначала завершите турнир.');
    const config = { ...this.config(row), ...changes };
    this.store.transaction(() => {
      this.store.run('UPDATE tournaments SET config=?,status=? WHERE id=?', json(config), archive ? 'ARCHIVED' : row.status, key);
      this.audit('tournament', key, archive ? 'ARCHIVED' : 'EDITED', changes);
    });
    return this.tournament(key);
  }
  tournamentJournal(key: string) {
    this.trow(key);
    const events = this.store.all<{ action: string; created_at: string }>(
      "SELECT action,created_at FROM audit_log WHERE entity_type='tournament' AND entity_id=? ORDER BY rowid DESC", key);
    const matches = this.store.all<{ match_id: string; type: string; created_at: string }>(
      'SELECT e.match_id,e.type,e.created_at FROM match_events e JOIN matches m ON m.id=e.match_id WHERE m.tournament_id=? ORDER BY e.rowid DESC', key);
    return { events, matches };
  }
  deleteTournament(key: string) {
    const removed = this.store.transaction(() => {
      this.trow(key);
      const matches = 'SELECT id FROM matches WHERE tournament_id=?';
      const sessions = 'SELECT id FROM game_sessions WHERE match_id IN (' + matches + ')';
      const decisions = 'SELECT id FROM decisions WHERE session_id IN (' + sessions + ')';
      const media = this.store.all<{ id: string; path: string; kind: string }>(
        'SELECT id,path,kind FROM media_artifacts WHERE session_id IN (' + sessions + ')', key);
      const decisionIds = this.store.all<{ id: string }>(decisions, key);
      const groups = this.store.all<RatingGroup>(
        'SELECT DISTINCT game_id,ruleset,mode FROM rating_events WHERE match_id IN (' + matches + ')', key);
      this.store.run("DELETE FROM audit_log WHERE entity_type='response' AND entity_id IN (" + decisions + ')', key);
      this.store.run("DELETE FROM audit_log WHERE entity_type='game' AND entity_id IN (" + sessions + ')', key);
      this.store.run("DELETE FROM audit_log WHERE entity_type='match' AND entity_id IN (" + matches + ')', key);
      this.store.run("DELETE FROM audit_log WHERE entity_type='tournament' AND entity_id=?", key);
      this.store.run('DELETE FROM response_attempts WHERE decision_id IN (' + decisions + ')', key);
      this.store.run('DELETE FROM decisions WHERE session_id IN (' + sessions + ')', key);
      this.store.run('DELETE FROM game_events WHERE session_id IN (' + sessions + ')', key);
      this.store.run('DELETE FROM state_snapshots WHERE session_id IN (' + sessions + ')', key);
      this.store.run('DELETE FROM replay_markers WHERE session_id IN (' + sessions + ')', key);
      this.store.run('DELETE FROM media_artifacts WHERE session_id IN (' + sessions + ')', key);
      this.store.run('DELETE FROM game_sessions WHERE match_id IN (' + matches + ')', key);
      this.store.run('DELETE FROM rating_events WHERE match_id IN (' + matches + ')', key);
      this.store.run('DELETE FROM match_events WHERE match_id IN (' + matches + ')', key);
      this.store.run('DELETE FROM matches WHERE tournament_id=?', key);
      this.store.run('DELETE FROM rounds WHERE tournament_id=?', key);
      this.store.run('DELETE FROM tournament_entrants WHERE tournament_id=?', key);
      this.store.run('DELETE FROM tournaments WHERE id=?', key);
      this.store.run('DELETE FROM settings WHERE key=?', 'auto-backup/' + key);
      for (const group of groups) this.rebuildRatings(group);
      return { media, decisionIds };
    });
    for (const decision of removed.decisionIds) this.clocks.delete(decision.id);
    return removed.media;
  }
  private rebuildRatings(group: RatingGroup) {
    type RatingEvent = { id: string; match_id: string; participant_id: string; effort_key:string; score: number };
    const events = this.store.all<RatingEvent>(
      'SELECT id,match_id,participant_id,effort_key,score FROM rating_events WHERE game_id=? AND ruleset=? AND mode=? ORDER BY rowid',
      group.game_id, group.ruleset, group.mode);
    const matches = new Map<string, RatingEvent[]>();
    for (const event of events) {
      const pair = matches.get(event.match_id);
      if (pair) pair.push(event);
      else matches.set(event.match_id, [event]);
    }
    const ratings = new Map<string, number>();
    for (const pair of matches.values()) {
      if (pair.length !== 2) throw new Error('Expected two Elo events for a rated match');
      const [left, right] = pair;
      const variant=(row:RatingEvent)=>row.participant_id+'|'+row.effort_key;
      const a = ratings.get(variant(left)) ?? 1500;
      const b = ratings.get(variant(right)) ?? 1500;
      const delta = eloDelta(a, b, left.score);
      for (const [event, before, after] of [[left, a, a + delta], [right, b, b - delta]] as const) {
        ratings.set(variant(event), after);
        this.store.run('UPDATE rating_events SET before_rating=?,after_rating=? WHERE id=?', before, after, event.id);
      }
    }
  }
  private addRound(key: string, number: number, slots: Slots[], label?: string) {
    const round = id();
    this.store.run('INSERT INTO rounds VALUES (?,?,?,?)', round, key, number, label ?? null);
    slots.forEach(([a, b], i) => {
      const bye = !a || !b;
      this.store.run('INSERT INTO matches VALUES (?,?,?,?,?,?,?,0,0,?,?)', id(), key, round, i, a, b, bye ? 'BYE' : 'SCHEDULED',
        bye ? json({ winnerId: a ?? b, draw: false, method: 'bye' }) : null, bye ? timestamp() : null);
    });
  }
  startTournament(key: string) {
    this.store.transaction(() => {
      const row = this.trow(key);
      if (!['DRAFT', 'READY'].includes(row.status)) throw conflict('Турнир уже запущен.');
      if (row.status === 'DRAFT') this.prepare(key, row);
      const config = this.config(row);
      this.store.run("UPDATE tournaments SET status='ACTIVE' WHERE id=?", key);
      this.audit('tournament', key, 'STARTED', { seed: config.seed });
    });
    return this.tournament(key);
  }
  prepareTournament(key: string) {
    this.store.transaction(() => this.prepare(key, this.trow(key)));
    return this.tournament(key);
  }
  private prepare(key: string, row: TRow) {
    if (row.status !== 'DRAFT') throw conflict('Сетка уже подготовлена.');
    const config = this.config(row);
    if (!this.entrants(key).length) this.saveRoster(key, this.resolvedConfig(config));
    const players = new Map(this.entrants(key).map(player => [player.id, player.entrantId]));
    const entrantIds = this.ordered(config, config.entrants).map((participant, index) => {
      const entrant = players.get(participant)!;
      this.store.run('UPDATE tournament_entrants SET seed_rank=? WHERE id=?', index + 1, entrant);
      return entrant;
    });
    this.schedule(config, entrantIds).forEach((slots, index) => this.addRound(key, index + 1, slots));
    this.store.run("UPDATE tournaments SET status='READY' WHERE id=?", key);
    this.audit('tournament', key, 'READY', { configHash: row.config_hash });
  }
  tournamentStatus(key: string, resume: boolean) {
    const row = this.trow(key);
    if (row.status !== (resume ? 'PAUSED' : 'ACTIVE')) throw conflict('Этот переход недоступен.');
    this.store.transaction(() => {
      if(!resume)for(const match of this.matches(key)){
        const session=this.latest(match.id);
        if(match.status==='IN_PROGRESS'&&session?.status==='IN_PROGRESS'&&this.flagChess(session,match,this.matchConfig(row,match.id)))continue;
        this.interruptTimer(match.id);
      }
      if(this.trow(key).status==='COMPLETED')return;
      this.store.run('UPDATE tournaments SET status=? WHERE id=?', resume ? 'ACTIVE' : 'PAUSED', key);
      if(resume)for(const match of this.matches(key))if(match.status==='IN_PROGRESS'){
        const session=this.latest(match.id);if(session&&this.chessClocks.read(session.id)?.started)this.resumeChessClock(match.id);
      }
      this.audit('tournament', key, resume ? 'RESUMED' : 'PAUSED', {});
    });
    return this.tournament(key);
  }
  private matchSummary(match: MRow) {
    return { id: match.id, tournamentId: match.tournament_id, roundId: match.round_id, slot: match.slot,
      players: [match.a, match.b] as Slots, status: match.status, score: [match.score_a, match.score_b] as Pair<number>,
      result: match.result ? fromJson<MatchResult>(match.result) : null };
  }
  private state(row: SRow) {
    const game = games[row.game_id];
    if (!game) throw conflict('Для этой партии нужен совместимый игровой адаптер.', 'ADAPTER_VERSION');
    if (row.status !== 'QUARANTINED') return game.deserialize(fromJson(row.state));
    const snapshots = this.store.all<{ state: string; hash: string }>(
      'SELECT state,hash FROM state_snapshots WHERE session_id=? ORDER BY revision DESC', row.id);
    for (const snapshot of snapshots) {
      if (hash(snapshot.state) !== snapshot.hash) continue;
      try {
        const state = game.deserialize(fromJson(snapshot.state));
        game.getPublicState(state);
        return state;
      } catch { continue; }
    }
    throw conflict('В партии не найден читаемый снимок. Восстановите резервную копию.', 'QUARANTINED');
  }
  private publicSession(row: SRow, spectator = false) {
    const game = games[row.game_id];
    const state = this.state(row);
    return { id: row.id, game: row.game_id, gameIndex: row.game_index, revision: row.revision, status: row.status,
      seats: state.players, sides: game.sides, actor: row.status === 'IN_PROGRESS' ? game.getCurrentActor(state) : null,
      result: state.result, board: game.getPublicState(state),
      ...(row.game_id==='chess'?{captured:chessCaptures(state),chessClock:this.chessClocks.read(row.id)}:{}),
      spectatorBoard: spectator ? game.getSpectatorState(state) : undefined };
  }
  match(key: string, includeEvents = true, spectator = false) {
    const match = this.mrow(key);
    const tournament = this.tourSummary(this.trow(match.tournament_id));
    const session = this.latest(key);
    const last = this.store.get<{ type: string }>('SELECT type FROM match_events WHERE match_id=? ORDER BY rowid DESC LIMIT 1', key);
    const participants = this.entrants(match.tournament_id).filter(p => p.entrantId === match.a || p.entrantId === match.b);
    const human = participants.find(person => person.participantType === 'human');
    const humanPlay = human && session && includeEvents ? this.humanView(session, human.entrantId, match.status === 'IN_PROGRESS' && tournament.status === 'ACTIVE') : undefined;
    return { ...this.matchSummary(match), tournament, incidentPending: last?.type === 'OPERATOR_INCIDENT',
      participants, humanPlay,
      session: session ? this.publicSession(session, spectator && !human) : null, events: session && includeEvents ? this.events(session.id) : [] };
  }
  private humanView(session: SRow, actor: string, active: boolean) {
    const state = this.state(session);
    const game = games[session.game_id];
    const view = game.getPlayerView(state, actor);
    const decision = active && session.status === 'IN_PROGRESS' ? this.decision(session.id) : undefined;
    const turn = decision?.actor === actor ? decision : undefined;
    const match = this.mrow(session.match_id);
    const config = this.config(this.trow(match.tournament_id));
    return {
      actor, seat: state.players.indexOf(actor) as 0 | 1, privateState: view.privateStateForActor,
      rules: game.formatPromptRules(config.gameConfig),
      ...(turn ? { decision: { id: turn.id, revision: turn.revision }, legal: game.getHumanLegalActions(state, actor) } : {}),
    };
  }
  private hiddenHumanSession(row: SRow) {
    if(['COMPLETED','ABORTED'].includes(row.status))return false;
    try{return this.config(this.trow(this.mrow(row.match_id).tournament_id)).humanSide!==undefined;}
    catch{return true;} // Unknown historical rules: never reveal private spectator state.
  }
  matchList() {
    return this.store.all<MRow>("SELECT * FROM matches WHERE status<>'BYE' ORDER BY rowid DESC").map(row => {
      const tournament = this.listedTour(this.trow(row.tournament_id));
      const people=this.listedParticipants(row.tournament_id,row);
      let summary:ReturnType<Arena['matchSummary']>,resultIssue:string|undefined;
      try{summary=this.matchSummary(row);}catch{
        summary={id:row.id,tournamentId:row.tournament_id,roundId:row.round_id,slot:row.slot,players:[row.a,row.b],status:row.status,score:[row.score_a,row.score_b],result:null};
        resultIssue='Не удалось прочитать сохранённый результат матча.';
      }
      return { ...summary, title: tournament.title, game: tournament.game, gameTitle: tournament.gameTitle, customMatch: tournament.customMatch, humanSide: tournament.humanSide,
        listIssue:[tournament.listIssue,people.issue,resultIssue].filter(Boolean).join(' ')||undefined,participants:people.participants };
    });
  }
  startMatch(key: string) {
    this.store.transaction(() => this.startMatchInTransaction(key));
    return this.match(key);
  }
  private startMatchInTransaction(key: string) {
      const match = this.mrow(key);
      const tour = this.trow(match.tournament_id);
      const previous = this.latest(key);
      if (!isActive(tour.status) || !match.a || !match.b || !['SCHEDULED', 'IN_PROGRESS', 'ABORTED'].includes(match.status) ||
        (previous && !['COMPLETED', 'ABORTED'].includes(previous.status))) throw conflict('Нельзя начать новую партию в текущем состоянии.');
      const config = this.matchConfig(tour, key);
      const game = games[config.game];
      const index = (previous?.game_index ?? 0) + 1;
      const seed = hash(json([config.seed, key, index]));
      const human = this.entrants(match.tournament_id).find(person => person.participantType === 'human');
      const initialSwap = human && typeof config.humanSide === 'number'
        ? Number((match.a === human.entrantId) !== (config.humanSide === 0))
        : Number.parseInt(hash(json([config.seed, key])).slice(0, 2), 16) % 2;
      const scored = this.store.get<{ count: number }>("SELECT COUNT(*) AS count FROM game_sessions WHERE match_id=? AND status='COMPLETED'", key)!.count;
      const swap = config.fairness.sideSwap || scored >= config.bestOf
        ? (initialSwap + scored) % 2 : initialSwap;
      const playerIds: Pair<string> = swap ? [match.b, match.a] : [match.a, match.b];
      const state = game.createInitialState({ playerIds, seed, config: config.gameConfig });
      const session = id();
      const stateText = json(game.serialize(state));
      this.store.run('INSERT INTO game_sessions VALUES (?,?,?,?,?,?,?,?,0,?,?,NULL,?)',
        session, key, index, game.id, game.rulesetVersion, game.adapterVersion, seed, 'IN_PROGRESS', stateText, stateText, timestamp());
      this.store.run('INSERT INTO state_snapshots VALUES (?,?,?,?,?,?)', id(), session, 0, stateText, hash(stateText), timestamp());
      this.store.run("UPDATE matches SET status='IN_PROGRESS' WHERE id=?", key);
      this.matchEvent(key, 'GAME_STARTED', { index, session });
      this.openDecision(this.srow(session), config);
      const control=config.game==='chess'?getChessControl(config.gameConfig):undefined;
      if(control)this.chessClocks.create(session,control,state.turn);
  }
  matchStatus(key: string, resume: boolean, reason?: string) {
    this.store.transaction(() => {
      const match = this.mrow(key);
      const session = this.latest(key);
      if (match.status !== (resume ? 'PAUSED' : 'IN_PROGRESS') || session?.status === 'QUARANTINED') throw conflict('Этот переход недоступен.');
      const last = this.store.get<{ type: string }>('SELECT type FROM match_events WHERE match_id=? ORDER BY rowid DESC LIMIT 1', key);
      if (resume && last?.type === 'OPERATOR_INCIDENT') {
        if (!reason) throw conflict('Укажите причину возобновления после инцидента.', 'INCIDENT_PENDING');
        this.matchEvent(key, 'INCIDENT_RESOLVED', { reason, resolution: 'KEEP_ACCEPTED_ACTION' });
      }
      if(!resume&&session?.status==='IN_PROGRESS'&&this.flagChess(session,match,this.matchConfig(this.trow(match.tournament_id),key)))return;
      if (!resume) this.interruptTimer(key);
      this.store.run('UPDATE matches SET status=? WHERE id=?', resume ? 'IN_PROGRESS' : 'PAUSED', key);
      if(resume&&session&&this.chessClocks.read(session.id)?.started&&isActive(this.trow(match.tournament_id).status))this.resumeChessClock(key);
      this.matchEvent(key, resume ? 'RESUMED' : 'PAUSED');
    });
    return this.match(key);
  }
  abortMatch(key: string, reason: string) {
    this.store.transaction(() => {
      const match = this.mrow(key);
      const session = this.latest(key);
      if (!['IN_PROGRESS', 'PAUSED'].includes(match.status) || session?.status === 'QUARANTINED') {
        throw conflict('Остановить можно только незавершённый матч.');
      }
      this.interruptTimer(key);
      if (session?.status === 'IN_PROGRESS') {
        this.store.run("UPDATE game_sessions SET status='ABORTED' WHERE id=?", session.id);
        this.store.run("UPDATE decisions SET status='SUPERSEDED' WHERE session_id=? AND status='OPEN'", session.id);
      }
      this.store.run("UPDATE matches SET status='ABORTED' WHERE id=?", key);
      this.matchEvent(key, 'ABORTED', { reason, session: session?.id });
      this.audit('match', key, 'ABORTED', { reason });
    });
    return this.match(key);
  }
  switchContext(key: string) {
    this.store.transaction(() => {
      const match = this.mrow(key);
      const tour = this.trow(match.tournament_id);
      const session = this.latest(key);
      const decision = session && this.decision(session.id);
      const config = this.matchConfig(tour, key);
      if (!decision || !session || !isActive(tour.status) || match.status !== 'IN_PROGRESS' ||
        config.fairness.contextMode !== 'PERSISTENT_CHAT' || decision.attempts || this.timerState(decision).state !== 'ready') {
        throw conflict('Режим можно сменить между решениями, до попытки и запуска таймера.');
      }
      this.store.run("UPDATE decisions SET status='SUPERSEDED' WHERE id=?", decision.id);
      this.matchEvent(key, 'CONTEXT_MODE_CHANGED', { from: 'PERSISTENT_CHAT', to: 'RESUME_SNAPSHOT', revision: decision.revision, bothParticipants: true });
      this.openDecision(session, this.matchConfig(tour, key));
    });
    return this.visibleDecision(key);
  }
  private openDecision(session: SRow, config: TournamentConfig, attempts = 0) {
    const game = games[session.game_id];
    const state = this.state(session);
    const actor = game.getCurrentActor(state);
    if (!actor) throw new Error('Missing game actor');
    const participants = this.entrants(this.mrow(session.match_id).tournament_id);
    const seat = state.players[0] === actor ? 0 : 1;
    const self = participants.find(p => p.entrantId === actor)!;
    const opponent = participants.find(p => p.entrantId === state.players[seat === 0 ? 1 : 0])!;
    const recent = this.events(session.id, 32);
    const corrections = new Set(recent.flatMap(event => event.events
      .filter((item): item is { type: 'OPERATOR_CORRECTION'; reverses: number } =>
        typeof item === 'object' && item !== null && 'type' in item && item.type === 'OPERATOR_CORRECTION' && 'reverses' in item)
      .map(item => item.reverses)));
    const history = recent.filter(event => !corrections.has(event.sequence) && !event.events.some(
      item => typeof item === 'object' && item !== null && 'type' in item && item.type === 'OPERATOR_CORRECTION'));
    const decisionId = id();
    const view = game.getPlayerView(state, actor);
    const rules = game.formatPromptRules(config.gameConfig);
    const input = { matchId: session.match_id, gameId: session.id, decisionId, turn: session.revision + 1,
      revision: session.revision, ruleset: game.rulesetVersion, name: self.displayName, side: game.sides[seat],
      opponent: opponent.displayName, fairness: config.fairness, rules, view,
      legal: game.getLegalActions(state, actor), history: history.flatMap(event => event.events).slice(-8),
      ...(config.fairness.speechMode === 'DIALOGUE' ? { say: history.findLast(event => event.actor !== actor)?.say } : {}) };
    const text = renderPrompt(input);
    const packet: Packet = { text, hash: hash(text), stateHash: hash(session.state), viewHash: hash(json(view)),
      rulesHash: hash(json([rules, config.gameConfig, config.fairness])), protocolVersion, templateVersion: protocolVersion, adapterVersion: game.adapterVersion,
      ...(session.revision > 0 && config.fairness.contextMode !== 'STATELESS_TURN' ? { continuation: renderPrompt(input, true) } : {}) };
    this.store.run('INSERT INTO decisions VALUES (?,?,?,?,?,?,?,NULL,?)', decisionId, session.id, session.revision, actor, json(packet), attempts, 'OPEN', timestamp());
  }
  private resumeChessClock(matchId:string){const session=this.latest(matchId);if(session?.status==='IN_PROGRESS')this.chessClocks.resume(session.id,this.state(session).turn);}
  startChessClock(matchId:string){
    this.store.transaction(()=>{
      const match=this.mrow(matchId),session=this.latest(matchId);
      if(!session||session.status!=='IN_PROGRESS'||match.status!=='IN_PROGRESS'||!isActive(this.trow(match.tournament_id).status))throw conflict('Часы недоступны в текущем состоянии.');
      const clock=this.chessClocks.read(session.id);
      if(!clock)return;
      if(!clock.running){this.resumeChessClock(matchId);this.matchEvent(matchId,'CHESS_CLOCK_STARTED',{sessionId:session.id,remainingMs:clock.remainingMs});}
    });
    return this.match(matchId,false);
  }
  chessClockSnapshot(sessionId:string){return this.chessClocks.read(sessionId);}
  chessVerification(matchId:string,waiting:boolean){
    this.store.transaction(()=>{
      const match=this.mrow(matchId),session=this.latest(matchId);
      if(!session||session.status!=='IN_PROGRESS'||match.status!=='IN_PROGRESS'||!isActive(this.trow(match.tournament_id).status))return;
      const clock=this.chessClocks.read(session.id);if(!clock?.started)return;
      if(waiting&&clock.running){
        if(this.flagChess(session,match,this.matchConfig(this.trow(match.tournament_id),matchId),clock))return;
        this.chessClocks.pause(session.id);this.matchEvent(matchId,'CHESS_CLOCK_VERIFICATION_PAUSE',{sessionId:session.id});
      }else if(!waiting&&!clock.running){this.resumeChessClock(matchId);this.matchEvent(matchId,'CHESS_CLOCK_VERIFICATION_RESUME',{sessionId:session.id});}
    });
  }
  qualityRetryUsed(sessionId:string,revision:number){
    return !!this.store.get("SELECT 1 FROM match_events WHERE type='CHESS_QUALITY_RETRY' AND json_extract(payload,'$.sessionId')=? AND json_extract(payload,'$.revision')=? LIMIT 1",sessionId,revision);
  }
  retryQualityClock(matchId:string,sessionId:string,revision:number){
    return this.store.transaction(()=>{
      const match=this.mrow(matchId),session=this.latest(matchId);
      if(!session||session.id!==sessionId||session.revision!==revision||session.status!=='IN_PROGRESS'||match.status!=='PAUSED'||!isActive(this.trow(match.tournament_id).status))return false;
      const clock=this.chessClocks.read(sessionId);
      if(clock?.control.mode!=='per_move'||clock.running||clock.remainingMs[clock.activeSeat]!==0||!this.decision(sessionId)||this.qualityRetryUsed(sessionId,revision))return false;
      this.matchEvent(matchId,'CHESS_QUALITY_RETRY',{sessionId,revision});
      this.store.run("UPDATE matches SET status='IN_PROGRESS' WHERE id=?",matchId);
      this.chessClocks.resume(sessionId,this.state(session).turn);
      return true;
    });
  }
  freshClockPacket(decisionId:string,text:string,automatic=false){
    const decision=need(this.store.get<DRow>('SELECT * FROM decisions WHERE id=?',decisionId));
    const session=this.srow(decision.session_id),clock=this.chessClocks.read(session.id);
    if(!clock)return text;
    const state=this.state(session),seat=state.players.indexOf(decision.actor) as 0|1;
    const quality=clock.control.mode==='per_move';
    return attachChessClock(quality||clock.control.delaySeconds?compactTimedChessPacket(text):text,clock,seat,chessMovesMade(state,seat),automatic,quality&&automatic&&this.qualityRetryUsed(session.id,decision.revision));
  }
  // Called in a transaction. The exact same check is used on submission and
  // by the independent watchdog: no late response can beat a flag fall.
  private flagChess(session:SRow,match:MRow,config: TournamentConfig,clock=this.chessClocks.read(session.id)){
    if(!clock||session.status!=='IN_PROGRESS'||clock.remainingMs[clock.activeSeat]>0)return false;
    const decision=this.decision(session.id);if(!decision)return false;
    if(clock.control.mode==='per_move'){
      this.chessClocks.write(session.id,{...clock,running:false,delayRemainingMs:0});
      this.store.run("UPDATE matches SET status='PAUSED' WHERE id=?",match.id);
      this.matchEvent(match.id,'CHESS_MOVE_TIMEOUT',{sessionId:session.id,revision:session.revision,seat:clock.activeSeat});
      return true;
    }
    const previous=this.state(session),result=chessFlagResult(previous,clock.activeSeat);
    if(result.status==='ongoing')throw new Error('Invalid chess flag result');
    this.chessClocks.write(session.id,{...clock,running:false});
    this.store.run("UPDATE decisions SET status='CLOSED' WHERE id=?",decision.id);
    this.recordMove(session,decision,{...previous,result},[{type:'CHESS_FLAG_FALL',seat:clock.activeSeat,remainingMs:clock.remainingMs,reasonCode:result.reasonCode}],'',timestamp());
    this.finishGame(match,session,config,result,false);
    return true;
  }
  expireChessClock(matchId:string){
    return this.store.transaction(()=>{const match=this.mrow(matchId),session=this.latest(matchId);
      return !!session&&match.status==='IN_PROGRESS'&&isActive(this.trow(match.tournament_id).status)&&this.flagChess(session,match,this.matchConfig(this.trow(match.tournament_id),matchId));});
  }
  tickChessClocks(){
    for(const key of this.chessClocks.runningIds()){
      const session=this.srow(key);
      if(session.status!=='IN_PROGRESS'){this.chessClocks.pause(key);continue;}
      if(!this.expireChessClock(session.match_id))this.chessClocks.checkpoint(key);
    }
  }
  freezeChessClocks(){
    this.tickChessClocks();
    this.store.transaction(()=>{for(const key of this.chessClocks.runningIds()){
      const session=this.srow(key);this.chessClocks.pause(key);
      this.store.run("UPDATE matches SET status='PAUSED' WHERE id=? AND status='IN_PROGRESS'",session.match_id);
      this.matchEvent(session.match_id,'CHESS_CLOCK_SHUTDOWN',{sessionId:key});
    }});
  }
  currentDecision(matchId: string) {
    const match = this.mrow(matchId);
    const session = this.latest(matchId);
    const decision = session?.status === 'IN_PROGRESS' ? this.decision(session.id) : undefined;
    if (!decision) return null;
    const latestError = this.store.get<{ code: string }>(
      `SELECT a.code FROM response_attempts a JOIN decisions d ON d.id=a.decision_id
        WHERE d.session_id=? AND d.revision=? AND d.actor=? AND a.code IN ('FORMAT_ERROR','SCHEMA_ERROR','ILLEGAL_ACTION')
        ORDER BY a.rowid DESC LIMIT 1`, decision.session_id, decision.revision, decision.actor);
    const stored = fromJson<Packet>(decision.packet);
    const text=this.freshClockPacket(decision.id,stored.text);
    const packet={...stored,text,hash:hash(text),...(stored.continuation?{continuation:this.freshClockPacket(decision.id,stored.continuation)}:{})};
    const previous = this.store.get<{ packet: string }>(
      'SELECT packet FROM decisions WHERE session_id=? AND revision<? AND actor=? ORDER BY revision DESC LIMIT 1', session!.id, decision.revision, decision.actor);
    const config = this.matchConfig(this.trow(match.tournament_id), matchId);
    const timing = config.fairness.timingMode === 'ON' ? { ...this.timerState(decision), seconds: config.fairness.seconds } : null;
    const participant = this.entrants(match.tournament_id).find(player => player.entrantId === decision.actor)!;
    return { id: decision.id, actor: decision.actor, revision: decision.revision, attempts: decision.attempts, timing, contextMode: config.fairness.contextMode,
      sourceRequired: config.fairness.sourceConfirmationRequired||!!chatProfile(participant.chatProfileId), configuredChat: participant.chatUrl,
      maxAttempts: config.fairness.maxAttemptsPerDecision, copiedAt: decision.copied_at, packet,
      previous: previous ? fromJson<Packet>(previous.packet).text : undefined,
      error: latestError?.code, correction: latestError ? 'Код ошибки ' + latestError.code + '. ' + labels[latestError.code] + '\n\n' + packet.text : undefined };
  }
  // Internal autoplay reads the full decision. The HTTP operator must not
  // receive the other player's private packet during a human match.
  visibleDecision(matchId: string) {
    const decision = this.currentDecision(matchId);
    if (!decision) return null;
    const match = this.mrow(matchId);
    const config = this.config(this.trow(match.tournament_id));
    const actor = this.entrants(match.tournament_id).find(person => person.entrantId === decision.actor);
    if(actor?.engineId)return null;
    if (config.humanSide !== undefined) {
      if (actor?.participantType === 'human' || config.humanAutomatic || (requiresAutomaticOpponent(config.game)&&!config.humanRelay)) return null;
    }
    return decision;
  }
  copyMark(key: string, recovery = false) {
    const decision = need(this.store.get<DRow>('SELECT * FROM decisions WHERE id=?', key));
    if (decision.status !== 'OPEN') throw conflict('Пакет устарел.', 'STALE_DECISION');
    this.store.transaction(() => {
      this.store.run('UPDATE decisions SET copied_at=COALESCE(copied_at,?) WHERE id=?', timestamp(), key);
      if (recovery) this.matchEvent(this.srow(decision.session_id).match_id, 'RECOVERY_PACKET', { decision: key, actor: decision.actor });
    });
    const session=this.srow(decision.session_id),clock=this.chessClocks.read(session.id);
    if(!clock)return {ok:true};
    const visible=this.visibleDecision(session.match_id);
    if(!visible||visible.id!==key)return {ok:true,decision:null};
    if(!clock.running)this.startChessClock(session.match_id);
    const current=this.visibleDecision(session.match_id);
    if(current)this.matchEvent(session.match_id,'CHESS_CLOCK_PACKET_COPIED',{decision:key,remainingMs:this.chessClocks.read(session.id)?.remainingMs,packetHash:current.packet.hash});
    return {ok:true,decision:current};
  }
  correct(matchId: string, reason: string) {
    return this.store.transaction(() => {
      const match = this.mrow(matchId);
      const session = this.latest(matchId);
      const decision = session && this.decision(session.id);
      if (match.status !== 'IN_PROGRESS' || session?.status !== 'IN_PROGRESS' || !decision || session.revision === 0) {
        throw conflict('Корректировка доступна для незавершённой партии с принятым ходом.');
      }
      const config = this.matchConfig(this.trow(match.tournament_id), matchId);
      if (config.humanSide !== undefined) throw conflict('Корректировка хода недоступна в дуэли человека и модели.');
      if(this.chessClocks.read(session.id))throw conflict('Корректировка хода недоступна при шахматных часах. При необходимости остановите партию.');
      const last = this.events(session.id, 1)[0];
      if (last.events.some(event => typeof event === 'object' && event !== null && 'type' in event && event.type === 'OPERATOR_CORRECTION')) {
        throw conflict('Последнее событие уже является корректировкой.');
      }
      const timer = this.timerState(decision);
      if (decision.copied_at || decision.attempts > 0 || timer.state !== 'ready') {
        this.interruptTimer(matchId);
        this.store.run("UPDATE matches SET status='PAUSED' WHERE id=?", matchId);
        this.audit('game', session.id, 'OPERATOR_INCIDENT', { revision: session.revision, reason });
        this.matchEvent(matchId, 'OPERATOR_INCIDENT', { session: session.id, revision: session.revision });
        return { corrected: false, incident: true };
      }
      const snapshot = need(this.store.get<{ state: string; hash: string }>(
        'SELECT state,hash FROM state_snapshots WHERE session_id=? AND revision=?', session.id, session.revision - 1));
      if (hash(snapshot.state) !== snapshot.hash) throw conflict('Повреждён предыдущий снимок.');
      const previous = games[session.game_id].deserialize(fromJson(snapshot.state));
      this.store.run("UPDATE decisions SET status='SUPERSEDED' WHERE id=?", decision.id);
      this.recordMove(session, { ...decision, actor: last.actor }, previous,
        [{ type: 'OPERATOR_CORRECTION', reverses: session.revision }], '', timestamp());
      this.audit('game', session.id, 'OPERATOR_CORRECTION', { reverses: session.revision, reason, stateHash: snapshot.hash });
      this.openDecision(this.srow(session.id), config);
      return { corrected: true, incident: false };
    });
  }
  auditGame(key: string) {
    const session = this.srow(key);
    const decisions = this.store.all<{ id: string; actor: string; revision: number; status: string; copied_at: string | null; packet: string }>(
      'SELECT id,actor,revision,status,copied_at,packet FROM decisions WHERE session_id=? ORDER BY rowid', key);
    const attempts = this.store.all<{ request_id: string; decision_id: string; code: string; created_at: string }>(
      'SELECT a.request_id,a.decision_id,a.code,a.created_at FROM response_attempts a JOIN decisions d ON d.id=a.decision_id WHERE d.session_id=? ORDER BY a.rowid', key);
    const incidents = this.store.all<{ action: string; created_at: string }>(
      "SELECT action,created_at FROM audit_log WHERE entity_type='game' AND entity_id=? ORDER BY rowid", key);
    const chain = this.store.all<{ sequence: number; before_hash: string; after_hash: string }>(
      'SELECT sequence,before_hash,after_hash FROM game_events WHERE session_id=? ORDER BY sequence', key);
    const summary = { ruleset: session.ruleset_version, adapter: session.adapter_version, seedHash: hash(session.seed),
      revision: session.revision, decisions: decisions.map(({ packet, ...decision }) => ({ ...decision, hash: fromJson<Packet>(packet).hash })),
      attempts, incidents, chain };
    return { ...summary, journalHash: hash(json(summary)) };
  }
  privateAudit(key: string) {
    const session = this.srow(key);
    if (this.hiddenHumanSession(session)) throw new ArenaError(403, 'HUMAN_PRIVATE_GAME', 'Закрытый аудит доступен после завершения партии.');
    const summary = this.auditGame(key);
    const attempts = this.store.all(
      'SELECT a.* FROM response_attempts a JOIN decisions d ON d.id=a.decision_id WHERE d.session_id=? ORDER BY a.rowid', key);
    const packets = this.store.all('SELECT * FROM decisions WHERE session_id=? ORDER BY rowid', key);
    const snapshots = this.store.all('SELECT revision,state,hash FROM state_snapshots WHERE session_id=? ORDER BY revision', key);
    const incidents = this.store.all("SELECT * FROM audit_log WHERE entity_type='game' AND entity_id=? ORDER BY rowid", key);
    const verifications = this.store.all<{ action: string; payload: string; created_at: string }>(`
      SELECT a.action,a.payload,a.created_at FROM audit_log a JOIN decisions d ON d.id=a.entity_id
      WHERE a.entity_type='response' AND d.session_id=? ORDER BY a.rowid
    `, key);
    return { summary, seed: session.seed, attempts, packets, snapshots, incidents, verifications, events: this.events(key) };
  }
  private timerState(decision: DRow) {
    const event = this.store.get<{ type: string; payload: string }>(
      "SELECT type,payload FROM match_events WHERE type LIKE 'TIMER_%' AND json_extract(payload,'$.decision')=? ORDER BY rowid DESC LIMIT 1", decision.id);
    if (event?.type === 'TIMER_RECEIVED') {
      return { state: 'received' as const, elapsed: fromJson<{ elapsed: number }>(event.payload).elapsed };
    }
    const start = this.clocks.get(decision.id);
    if (event?.type === 'TIMER_STARTED' && start !== undefined) {
      return { state: 'running' as const, elapsed: Number(process.hrtime.bigint() - start) / 1e9 };
    }
    return { state: event?.type === 'TIMER_STARTED' || event?.type === 'TIMER_INTERRUPTED' ? 'interrupted' as const : 'ready' as const, elapsed: 0 };
  }
  private interruptTimer(matchId: string) {
    const session = this.latest(matchId);
    if(session)this.chessClocks.pause(session.id);
    const decision = session && this.decision(session.id);
    if (decision && this.timerState(decision).state === 'running') {
      this.matchEvent(matchId, 'TIMER_INTERRUPTED', { decision: decision.id, reason: 'OPERATOR_PAUSE' });
      this.clocks.delete(decision.id);
    }
  }
  timer(matchId: string, verb: 'start' | 'received') {
    this.store.transaction(() => {
      const match = this.mrow(matchId);
      const tour = this.trow(match.tournament_id);
      const config = this.matchConfig(tour, match.id);
      const session = this.latest(matchId);
      const decision = session && this.decision(session.id);
      if (!decision || config.fairness.timingMode !== 'ON' || !isActive(tour.status) || match.status !== 'IN_PROGRESS') {
        throw conflict('Таймер недоступен.');
      }
      const timer = this.timerState(decision);
      if (verb === 'start') {
        if (timer.state !== 'ready' && timer.state !== 'interrupted') throw conflict('Таймер уже был запущен.');
        this.clocks.set(decision.id, process.hrtime.bigint());
        this.matchEvent(matchId, 'TIMER_STARTED', { decision: decision.id, operatorTimed: true });
      } else {
        if (timer.state !== 'running') throw conflict('Сначала запустите таймер.');
        this.matchEvent(matchId, 'TIMER_RECEIVED', { decision: decision.id, elapsed: timer.elapsed, operatorTimed: true });
        this.clocks.delete(decision.id);
      }
    });
    return this.currentDecision(matchId);
  }
  apiHistory(sessionId:string, actor:string, profileId:string) {
    // Scope is the frozen profile and entrant in one game. Never expose this via HTTP.
    return this.store.all<{prompt:string;answer:string}>(
      'SELECT prompt,answer FROM api_turns WHERE session_id=? AND actor_id=? AND profile_id=? ORDER BY id',
      sessionId,actor,profileId);
  }
  engineTurn(matchId:string){
    const match=this.mrow(matchId),session=need(this.latest(matchId)),decision=need(this.decision(session.id));
    if(match.status!=='IN_PROGRESS'||session.status!=='IN_PROGRESS'||!isActive(this.trow(match.tournament_id).status))throw conflict('Матч не активен.');
    const actor=this.entrants(match.tournament_id).find(p=>p.entrantId===decision.actor),profile=engineProfile(actor);
    if(!profile||profile.game!==session.game_id)throw conflict('Сейчас ход другого участника.','ENGINE_TURN');
    const state=this.state(session);
    return {profile,state,decisionId:decision.id,revision:decision.revision,actor:decision.actor,sessionId:session.id,clock:this.chessClocks.read(session.id)};
  }
  submitHuman(key: string, input: { clientRequestId: string; expectedRevision: number; matchId: string; action: Record<string, unknown> }) {
    const rawResponse = 'DECISION_ID: ' + key + '\n' + 'ACTION: ' + JSON.stringify(input.action);
    if (Buffer.byteLength(rawResponse) > 131072) throw new ArenaError(422, 'SCHEMA_ERROR', 'Слишком большое действие.');
    return this.submit(key, { clientRequestId: input.clientRequestId, expectedRevision: input.expectedRevision, matchId: input.matchId, rawResponse }, { human: true });
  }
  submit(key: string, input: { clientRequestId: string; rawResponse: string; expectedRevision: number; actor?: string; matchId?: string;
    sourceConfirmed?: boolean; chatUsed?: string }, origin?: ({ modelId: string; chatId: string } | { profileId:string; apiModel:string; prompt:string } | { human: true } | { engineId:string }) &
      { sentKind?: PacketKind; sentHash?: string; onTiming?: (event: TraceInput)=>void }) {
    const desktop=origin && 'modelId' in origin ? origin : undefined;
    const external=origin && 'profileId' in origin ? origin : undefined;
    const human = origin && 'human' in origin;
    const local=origin&&'engineId' in origin?origin:undefined;
    return this.store.transaction(() => {
      const decision = need(this.store.get<DRow>('SELECT * FROM decisions WHERE id=?', key));
      const session = this.srow(decision.session_id);
      const match = this.mrow(session.match_id);
      const tour = this.trow(match.tournament_id);
      if (input.matchId && input.matchId !== match.id) throw conflict('Ответ привязан к другому матчу.', 'STALE_DECISION');
      if (input.actor && input.actor !== decision.actor) throw conflict('Ответ привязан к другой стороне.', 'WRONG_ACTOR');
      const actor = this.entrants(match.tournament_id).find(player => player.entrantId === decision.actor)!;
      if(actor.engineId!==local?.engineId)throw conflict('Ходы локального движка принимаются только от самого движка.','ENGINE_BINDING');
      if ((actor.participantType === 'human') !== Boolean(human)) throw conflict('Действие отправлено не за своего игрока.', 'WRONG_ACTOR');
      const prior = this.store.get<{ decision_id: string; outcome: string; raw: string }>(
        'SELECT decision_id,outcome,raw FROM response_attempts WHERE request_id=?', input.clientRequestId);
      if (prior) {
        if (prior.decision_id !== key || decision.revision !== input.expectedRevision || prior.raw !== input.rawResponse) {
          throw conflict('Идентификатор запроса уже использован для другой отправки.', 'IDEMPOTENCY_CONFLICT');
        }
        return fromJson<{ accepted: boolean; code: string; remaining: number; truncated?: boolean }>(prior.outcome);
      }
      if (decision.status !== 'OPEN' || decision.revision !== input.expectedRevision || session.revision !== input.expectedRevision) throw conflict('Решение устарело.', 'STALE_DECISION');
      if (!isActive(tour.status) || match.status !== 'IN_PROGRESS' || session.status !== 'IN_PROGRESS') throw conflict('Матч приостановлен или завершён.');
      const config = this.matchConfig(tour, match.id);
      const game = games[session.game_id];
      const previous = this.state(session);
      const at = timestamp();
      const echoedId = readDecisionId(input.rawResponse);
      if (!origin && config.humanAutomatic) throw new ArenaError(403, 'AUTO_MODELS', 'Этот матч создан для автоматической игры. Ход соперника должен поступить через подключённую модель.');
      if (!origin && config.humanSide !== undefined && !config.humanRelay && requiresAutomaticOpponent(session.game_id)) {
        throw new ArenaError(403, 'HUMAN_PRIVATE_GAME', 'Ход соперника должен поступить через подключённую модель.');
      }
      if (desktop && actor.desktopModelId !== desktop.modelId) throw conflict('Модель Arena Desktop не соответствует участнику этого хода.', 'DESKTOP_BINDING');
      if(external && (actor.chatProfileId!==external.profileId || apiProfile(actor)?.apiModel!==external.apiModel)) {
        throw conflict('Профиль API не соответствует зарегистрированному участнику.', 'API_BINDING');
      }
      const chatUsed = desktop ? 'Arena Desktop / ' + desktop.chatId : external ? actor.platform : input.chatUsed?.trim() || actor.chatUrl || null;
      const sourceConfirmed = !origin && input.sourceConfirmed === true;
      const source = { decisionId: decision.id, echoedId, assignedEntrantId: decision.actor, assignedParticipantId: actor.id,
        chatUsed, sourceConfirmed, protocolVersion, transport: human ? 'human' : local?'local_engine':desktop ? 'arena_desktop' : external ? 'official_chat_api' : 'manual',
        ...(local?{engineId:local.engineId}:{}),
        ...(desktop ? { desktopModelId: desktop.modelId, desktopChatId: desktop.chatId, sentPacket: desktop.sentKind, sentPacketSha256: desktop.sentHash } : {}),
        ...(external ? { chatProfileId:external.profileId,apiModel:external.apiModel,effort:actor.effort,sentPacket:external.sentKind,sentPacketSha256:external.sentHash } : {}) };
      const ignore = (code: string) => {
        const outcome = { accepted: false, code, remaining: config.fairness.maxAttemptsPerDecision - decision.attempts };
        this.store.run('INSERT INTO response_attempts VALUES (?,?,?,?,?,?,?,?,?)',
          id(), key, input.clientRequestId, input.rawResponse, null, '', code, json(outcome), at);
        this.audit('response', key, code, { ...source, requestId: input.clientRequestId });
        return outcome;
      };
      if (!echoedId && isGenerationError(input.rawResponse)) {
        if (config.fairness.timingMode === 'ON') this.matchEvent(match.id, 'TIMER_RETRY', { decision: key });
        return ignore('PROVIDER_GENERATION');
      }
      if (echoedId && echoedId !== key) {
        const referenced = this.store.get<{ match_id: string }>(
          'SELECT s.match_id FROM decisions d JOIN game_sessions s ON s.id=d.session_id WHERE d.id=?', echoedId);
        return ignore(referenced && referenced.match_id !== match.id ? 'WRONG_MATCH' : 'STALE_DECISION');
      }
      if ((config.fairness.sourceConfirmationRequired||!!chatProfile(actor.chatProfileId)) && !origin && (!sourceConfirmed || !chatUsed)) return ignore('SOURCE_CONFIRMATION_REQUIRED');
      const chessClock=this.chessClocks.read(session.id);
      if(chessClock&&this.flagChess(session,match,config,chessClock))return {accepted:false,code:chessClock.control.mode==='per_move'?'CHESS_MOVE_TIMEOUT':'CHESS_FLAG_FALL',remaining:chessClock.control.mode==='per_move'?config.fairness.maxAttemptsPerDecision-decision.attempts:0};
      if(chessClock&&!chessClock.running)throw conflict('Сначала запустите шахматные часы.','CHESS_CLOCK_NOT_STARTED');
      const timer = config.fairness.timingMode === 'ON' ? this.timerState(decision) : null;
      if (timer && timer.state !== 'received') throw conflict('Сначала отметьте получение ответа.', 'TIMER_REQUIRED');
      const timedOut = echoedId !== null && timer !== null && timer.elapsed > config.fairness.seconds;
      const response = origin ? { rawText: input.rawResponse, receivedAt: at } : this.transport.submit(key, input.rawResponse, at);
      let measurement=origin?.onTiming ? performance.now() : 0;
      const parsed = parseResponse(response.rawText, config.fairness);
      if (external && config.fairness.contextMode!=='STATELESS_TURN') {
        this.store.run('INSERT INTO api_turns(session_id,actor_id,profile_id,prompt,answer) VALUES (?,?,?,?,?)',
          session.id,decision.actor,external.profileId,external.prompt,response.rawText);
      }
      origin?.onTiming?.({kind:'judge_parse',durationMs:Math.round(performance.now()-measurement)});
      let code = timedOut ? 'TIMEOUT' : parsed.ok ? 'OK' : parsed.code;
      let state: GameState | undefined;
      let action: unknown;
      if (parsed.ok && !timedOut) {
        try {
          if(origin?.onTiming) measurement=performance.now();
          ({ action, state } = game.transition(previous, decision.actor, parsed.action));
          origin?.onTiming?.({kind:'judge_apply',durationMs:Math.round(performance.now()-measurement)});
        }
        catch (error) {
          if (error instanceof ActionError) code = error.code;
          else {
            const outcome = { accepted: false, code: 'INTERNAL_ERROR', remaining: config.fairness.maxAttemptsPerDecision - decision.attempts };
            this.store.run('INSERT INTO response_attempts VALUES (?,?,?,?,?,?,?,?,?)',
              id(), key, input.clientRequestId, response.rawText, json(parsed.action), '', outcome.code, json(outcome), at);
            this.audit('game', session.id, 'INTERNAL_ERROR', { decision: key, name: error instanceof Error ? error.name : 'unknown' });
            this.audit('response', key, outcome.code, { ...source, requestId: input.clientRequestId });
            return outcome;
          }
        }
      }
      // A misclick or invalid form submission must not cause a technical loss for a human.
      if (human && !state) return ignore(code);
      const remaining = timedOut ? 0 : config.fairness.maxAttemptsPerDecision - decision.attempts - 1;
      const outcome = { accepted: code === 'OK', code, remaining: code === 'OK' ? 0 : remaining, truncated: parsed.ok && parsed.truncated };
      this.store.run('INSERT INTO response_attempts VALUES (?,?,?,?,?,?,?,?,?)',
        id(), key, input.clientRequestId, response.rawText, parsed.ok ? json(action ?? parsed.action) : null,
        parsed.ok && state ? parsed.say : '', code, json(outcome), at);
      this.audit('response', key, code, { ...source, requestId: input.clientRequestId });
      this.store.run('UPDATE decisions SET attempts=attempts+1,status=? WHERE id=?', state || !remaining ? 'CLOSED' : 'OPEN', key);
      if (!state && remaining) {
        if (timer) this.matchEvent(match.id, 'TIMER_RETRY', { decision: decision.id });
        return outcome;
      }
      const technical = !state;
      const next: GameState = state ?? { ...previous, result: win(previous.players.find(p => p !== decision.actor)!, 'TECHNICAL_LOSS') };
      if (next.result.status === 'ongoing' && session.revision + 1 >= 1024) next.result = draw('SAFETY_LIMIT');
      if(origin?.onTiming) measurement=performance.now();
      if(chessClock){
        const moved=!!state&&chessMovesMade(next,chessClock.activeSeat)>chessMovesMade(previous,chessClock.activeSeat);
        this.chessClocks.settle(session.id,chessClock,next.turn,moved,chessMovesMade(next,chessClock.activeSeat),next.result.status==='ongoing');
      }
      this.recordMove(session, decision, next, technical ? [{ type: 'TECHNICAL_LOSS', code }] : game.getPublicEvents(previous, next),
        parsed.ok && !technical ? parsed.say : '', at);
      origin?.onTiming?.({kind:'judge_persist',durationMs:Math.round(performance.now()-measurement)});
      if (next.result.status === 'ongoing') {
        if(origin?.onTiming) measurement=performance.now();
        this.openDecision(this.srow(session.id), config);
        origin?.onTiming?.({kind:'next_packet_ready',durationMs:Math.round(performance.now()-measurement)});
      } else this.finishGame(match, session, config, next.result, technical);
      return outcome;
    });
  }
  private recordMove(session: SRow, decision: DRow, next: GameState, events: unknown[], say: string, at: string) {
    const sequence = session.revision + 1;
    const game = games[session.game_id];
    const state = json(game.serialize(next));
    const after = hash(state);
    const chessClock=this.chessClocks.read(session.id);
    const event: Event = { sequence, actor: decision.actor, events, say, board: game.getPublicState(next), result: next.result, at,...(chessClock?{chessClock}:{}) };
    this.store.run('INSERT INTO game_events VALUES (?,?,?,?,?,?,?,?)', id(), session.id, sequence, decision.actor, json(event), hash(session.state), after, at);
    this.store.run('INSERT INTO state_snapshots VALUES (?,?,?,?,?,?)', id(), session.id, sequence, state, after, at);
    this.store.run('UPDATE game_sessions SET state=?,revision=?,status=?,result=? WHERE id=?', state, sequence,
      next.result.status === 'ongoing' ? 'IN_PROGRESS' : 'COMPLETED', json(next.result), session.id);
  }
  private finishGame(match: MRow, session: SRow, config: TournamentConfig, result: Exclude<GameResult, { status: 'ongoing' }>, technical: boolean) {
    const a = match.score_a + (result.status === 'draw' ? 0.5 : Number(result.winnerId === match.a));
    const b = match.score_b + (result.status === 'draw' ? 0.5 : Number(result.winnerId === match.b));
    const played = this.store.get<{ count: number }>("SELECT COUNT(*) AS count FROM game_sessions WHERE match_id=? AND status='COMPLETED'", match.id)!.count;
    const extra = Math.max(0, played - config.bestOf);
    const tieBreak = extra > 0;
    const decided = tieBreak ? extra % 2 === 0 && a !== b : Math.abs(a - b) > config.bestOf - played;
    const forced = technical && config.game === 'holdem';
    let outcome: MatchResult | null = null;
    if (forced) outcome = { winnerId: result.status === 'win' ? result.winnerId : null, draw: false, method: 'technical' };
    else if (decided || (played >= config.bestOf && config.format !== 'single_elimination')) {
      const winnerId = a > b ? match.a : b > a ? match.b : null;
      const wasTechnical = technical || this.store.all<{ result: string }>(
        "SELECT result FROM game_sessions WHERE match_id=? AND status='COMPLETED'", match.id)
        .some(row => { const r = fromJson<GameResult>(row.result); return r.status === 'win' && r.reasonCode === 'TECHNICAL_LOSS' && r.winnerId === winnerId; });
      outcome = { winnerId, draw: winnerId === null, method: wasTechnical && winnerId ? 'technical' : 'normal' };
    } else if (extra >= 10) {
      const winner = this.entrants(match.tournament_id).find(p => p.entrantId === match.a || p.entrantId === match.b)!;
      outcome = { winnerId: winner.entrantId, draw: false, method: 'seed_tiebreak' };
    }
    this.store.run('UPDATE matches SET score_a=?,score_b=?,status=?,result=?,completed_at=? WHERE id=?',
      a, b, outcome ? outcome.method === 'technical' ? 'FORFEITED' : 'COMPLETED' : 'IN_PROGRESS', outcome ? json(outcome) : null,
      outcome ? timestamp() : null, match.id);
    this.matchEvent(match.id, 'GAME_FINISHED', { sessionId: session.id, result });
    if (outcome) {
      this.rate(match, config, outcome);
      this.advance(match.tournament_id, config);
    }
  }
  private rate(match: MRow, config: TournamentConfig, outcome: MatchResult) {
    if (config.humanSide !== undefined || (config.game==='chess'&&getChessControl(config.gameConfig)?.mode==='per_move')) return;
    const players = this.entrants(match.tournament_id);
    const left = players.find(p => p.entrantId === match.a)!;
    const right = players.find(p => p.entrantId === match.b)!;
    if (left.demo || right.demo || left.engineId || right.engineId || [left, right].some(player => player.participantType && player.participantType !== 'fixed_model')) return;
    const mode = ratingMode(config);
    const ruleset = games[config.game].rulesetVersion;
    const variant=(player:EntrantSnapshot)=>effortKey(player.effort??fixedEffort(player)??autoEffort);
    const rating = (player:EntrantSnapshot) => this.store.get<{ after_rating: number }>(
      'SELECT after_rating FROM rating_events WHERE participant_id=? AND game_id=? AND ruleset=? AND mode=? AND effort_key=? ORDER BY rowid DESC LIMIT 1',
      player.id,config.game,ruleset,mode,variant(player))?.after_rating ?? 1500;
    const a = rating(left), b = rating(right);
    const score = outcome.draw || outcome.method === 'seed_tiebreak' ? 0.5 : Number(outcome.winnerId === match.a);
    const delta = eloDelta(a, b, score);
    const now = timestamp();
    for (const [player, before, after, value] of [[left, a, a + delta, score], [right, b, b - delta, 1 - score]] as const) {
      this.store.run('INSERT INTO rating_events(id,match_id,participant_id,game_id,ruleset,mode,score,before_rating,after_rating,created_at,effort_key) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
        id(), match.id, player.id, config.game, ruleset, mode, value, before, after, now,variant(player));
    }
  }
  private advance(key: string, config: TournamentConfig) {
    const rounds = this.rounds(key);
    const matches = this.matches(key);
    if (matches.some(match => !finished(match.status))) return;
    const last = rounds.at(-1)!;
    const seeds = this.entrants(key).map(p => p.entrantId);
    if (config.format === 'swiss' && last.number < this.swissRounds(config)) {
      this.addRound(key, last.number + 1, swiss(seeds, this.records(matches), this.swissRounds(config)));
      return;
    }
    if (config.format === 'single_elimination' && last.label !== '3-е место') {
      const previous = matches.filter(match => match.round_id === last.id).sort((a, b) => a.slot - b.slot);
      if (previous.length > 1) {
        const winners = previous.map(match => fromJson<MatchResult>(match.result!).winnerId);
        const pairs: Slots[] = [];
        for (let i = 0; i < winners.length; i += 2) pairs.push([winners[i], winners[i + 1]]);
        this.addRound(key, last.number + 1, pairs, pairs.length === 1 ? 'Финал' : undefined);
        if (config.thirdPlace && previous.length === 2) {
          const losers = previous.map((match, index) => match.a === winners[index] ? match.b : match.a);
          if (losers[0] && losers[1]) this.addRound(key, last.number + 2, [[losers[0], losers[1]]], '3-е место');
        }
        return;
      }
    }
    this.store.run("UPDATE tournaments SET status='COMPLETED',finished_at=? WHERE id=?", timestamp(), key);
    this.audit('tournament', key, 'COMPLETED', {});
  }
  events(key: string, limit = 1025) {
    return this.store.all<{ payload: string }>('SELECT payload FROM game_events WHERE session_id=? ORDER BY sequence DESC LIMIT ?', key, limit)
      .reverse().flatMap(row => {
        try { return [fromJson<Event>(row.payload)]; }
        catch { return []; }
      });
  }
  analysisPosition(key: string, revision: number): AnalysisInput | null {
    const row = this.srow(key);
    if (revision !== row.revision || row.status === 'QUARANTINED' || row.status === 'ABORTED' || this.hiddenHumanSession(row)) return null;
    const state = this.state(row);
    const board = games[row.game_id].getPublicState(state);
    const input: AnalysisInput = { game: row.game_id, seats: state.players, board, result: state.result };
    if (row.game_id === 'chess') {
      const chess = state as GameState & { initialFen: string; moves: { from: string; to: string; promotion?: string }[] };
      input.chessHistory = { start: chess.initialFen, moves: chess.moves.map(m => m.from + m.to + (m.promotion ?? '')) };
    } else if (row.game_id === 'draughts') {
      const draughts = state as GameState & { quiet: number; repetitions: Record<string, number> };
      input.draughtsHistory = { quiet: draughts.quiet, repetitions: draughts.repetitions };
    } else if (row.game_id === 'durak') {
      // The current round begins after the latest public round resolution.
      const actions = this.events(key, 18).flatMap(event => event.events.map(a => (a as { type?: string }).type));
      const boundary = actions.findLastIndex(type => type === 'ROUND_TAKE' || type === 'ROUND_DISCARD');
      const defender = board.attacker === 0 ? 1 : 0;
      input.durakRound = { taking: actions.slice(boundary + 1).includes('take'),
        limit: Math.min(6, (board.handSizes as number[])[defender] + (board.table as { defense?: string }[]).filter(pair => pair.defense).length) };
    }
    return input;
  }
  game(key: string) { return this.publicSession(this.srow(key)); }
  operator(key: string) {
    const session = this.srow(key);
    if (this.hiddenHumanSession(session)) throw new ArenaError(403, 'HUMAN_PRIVATE_GAME', 'Закрытое состояние доступно после завершения партии.');
    return { warning: 'Закрытые данные. Никогда не передавайте в чат.', state: this.state(session) };
  }
  replayList() {
    const exported = new Set(this.store.all<{ session_id: string }>('SELECT DISTINCT session_id FROM media_artifacts').map(row => row.session_id));
    return this.store.all<SRow>('SELECT * FROM game_sessions ORDER BY rowid DESC').map(session => {
      const match = this.mrow(session.match_id);
      const tour = this.listedTour(this.trow(match.tournament_id));
      const people=this.listedParticipants(match.tournament_id,match);
      return { id: session.id, title: tour.title, game: session.game_id, gameTitle: games[session.game_id]?.title??tour.gameTitle, revision: session.revision,listIssue:[tour.listIssue,people.issue].filter(Boolean).join(' ')||undefined,
        createdAt: session.created_at, exported: exported.has(session.id),names:people.participants.map(p=>p.displayName) };
    });
  }
  replay(key: string, spectator = false) {
    const row = this.srow(key);
    const match = this.mrow(row.match_id);
    const game = games[row.game_id];
    const session = this.publicSession(row);
    const players = this.entrants(match.tournament_id);
    const initial = game.getPublicState(game.deserialize(fromJson(row.initial_state)));
    let chessCaptureFrames:Record<number,[string[],string[]]>|undefined;
    if(row.game_id==='chess'){
      const snapshots=this.store.all<{revision:number;state:string;hash:string}>('SELECT revision,state,hash FROM state_snapshots WHERE session_id=? ORDER BY revision',key).flatMap(snapshot=>{
        if(hash(snapshot.state)!==snapshot.hash)return [];
        try{return [{revision:snapshot.revision,state:game.deserialize(fromJson(snapshot.state))}];}catch{return [];}
      });
      try{chessCaptureFrames=chessCaptureTimeline(snapshots);}catch{/* keep readable public replay */}
    }
    // Reconstruct viewer frames from the corresponding historical snapshot, not the final state.
    // The public replay and stored event hashes remain unchanged.
    let spectatorFrames: Record<number, Record<string, unknown>> | undefined;
    if (spectator && !this.hiddenHumanSession(row) && row.status !== 'QUARANTINED' && game.getSpectatorState(this.state(row))) {
      spectatorFrames = {};
      for (const snapshot of this.store.all<{ revision: number; state: string; hash: string }>(
        'SELECT revision,state,hash FROM state_snapshots WHERE session_id=? AND revision<=? ORDER BY revision', key, row.revision)) {
        if (hash(snapshot.state) !== snapshot.hash) continue;
        try {
          const board = game.getSpectatorState(game.deserialize(fromJson(snapshot.state)));
          if (board) spectatorFrames[snapshot.revision] = board;
        } catch { /* Keep the original public frame if a snapshot cannot be read. */ }
      }
    }
    const markers = this.store.all<{ id: string; sequence: number; label: string }>(
      'SELECT id,sequence,label FROM replay_markers WHERE session_id=? ORDER BY sequence', key);
    const events = this.events(key);
    for (const event of events) {
      const actions = event.events as { type?: string; san?: string; pot?: number; outcome?: string }[];
      const label = event.result.status !== 'ongoing' ? ({
        CHECKMATE: 'Мат', TECHNICAL_LOSS: 'Технический исход', STALEMATE: 'Пат',
      }[event.result.reasonCode] ?? 'Результат партии')
        : actions.some(action => action.type === 'AWARD' && Number(action.pot) >= 300) ? 'Крупный банк'
        : actions.some(action => action.type === 'ROUND_TAKE') ? 'Взятие карт'
        : actions.some(action => action.type === 'ROUND_DISCARD') ? 'Отбой'
        : actions.some(action => action.outcome === 'SUNK') ? 'Корабль потоплен'
        : actions.some(action => action.san?.includes('x')) ? 'Взятие фигуры' : undefined;
      if (label) markers.push({ id: 'auto-' + event.sequence, sequence: event.sequence, label });
    }
    const assets = this.store.all<{ id: string; kind: string; created_at: string }>(
      'SELECT id,kind,created_at FROM media_artifacts WHERE session_id=? ORDER BY rowid DESC', key);
    return { schemaVersion: 1, ...session, initial, events, spectatorFrames, chessCaptureFrames, markers: markers.sort((a, b) => a.sequence - b.sequence), assets,
      players: session.seats.map(seat => ({ ...publicPlayer(players.find(player => player.entrantId === seat)!), entrantId: seat })),
      title: this.listedTour(this.trow(match.tournament_id)).title };
  }
  marker(key: string, sequence: number, label: string) {
    const session = this.srow(key);
    if (sequence > session.revision) throw conflict('Этого кадра ещё нет.');
    this.store.run('INSERT INTO replay_markers VALUES (?,?,?,?,?)', id(), key, sequence, label, timestamp());
    return this.replay(key);
  }
  pgn(key: string) {
    const row = this.srow(key);
    if (row.game_id !== 'chess') throw conflict('PGN доступен только для шахмат.');
    const state = this.state(row);
    const players = this.entrants(this.mrow(row.match_id).tournament_id);
    return chessPgn(state, state.players.map(seat => players.find(player => player.entrantId === seat)!.displayName) as Pair<string>,this.chessClocks.read(row.id)?.control);
  }
  rankings(game?: string, mode?: string, filters: { format?: string; provider?: string; participant?: string; ruleset?: string; since?: string; until?: string } = {}) {
    type Row = { participant_id: string; game_id: string; ruleset: string; mode: string; score: number; after_rating: number; result: string;
      match_id: string; format: string; completed_at: string; effort_key:string; snapshot:string };
    const rows = this.store.all<Row>(
      `SELECT r.*,m.result,m.completed_at,e.snapshot,json_extract(t.config,'$.format') AS format FROM rating_events r
        JOIN matches m ON m.id=r.match_id JOIN tournaments t ON t.id=m.tournament_id
        JOIN tournament_entrants e ON e.tournament_id=t.id AND e.participant_id=r.participant_id
        WHERE (? IS NULL OR r.game_id=?) AND (? IS NULL OR r.mode=?) ORDER BY r.rowid`,
      game ?? null, game ?? null, mode ?? null, mode ?? null);
    const participants = new Map(this.allParticipants().map(p => [p.id, cleanModelProfile(p)]));
    const groups = new Map<string, { id: string; variantKey:string; name: string; provider: string; platform:string; game: string; ruleset: string; mode: string; effort:Effort; desktopEffort?: Effort;
      elo: number; wins: number; draws: number; losses: number; technicalLosses: number; matches: number;
      games: number; decisions: number; errors: number; winPercent: number; errorsPer100: number; pokerHands: number; pokerWins: number; chipDelta: number }>();
    for (const row of rows) {
      const key = json([row.participant_id, row.effort_key, row.game_id, row.ruleset, row.mode]);
      const snapshot=fromJson<EntrantSnapshot>(row.snapshot);
      const person = participants.get(row.participant_id)??snapshot;
      const effort=snapshot.effort??fixedEffort(snapshot)??autoEffort;
      if ((filters.format && filters.format !== row.format) || (filters.provider && !snapshot.provider.toLowerCase().includes(filters.provider.toLowerCase())) ||
        (filters.participant && !person.displayName.toLowerCase().includes(filters.participant.toLowerCase())) ||
        (filters.ruleset && row.ruleset !== filters.ruleset) || (filters.since && row.completed_at.slice(0, 10) < filters.since) ||
        (filters.until && row.completed_at.slice(0, 10) > filters.until)) continue;
      const entry = groups.get(key) ?? { id: row.participant_id, variantKey: row.participant_id+'|'+row.effort_key, name: person.displayName, provider: snapshot.provider,
        platform:snapshot.platform??'', effort, game: row.game_id, desktopEffort: person.desktopEffort,
        ruleset: row.ruleset, mode: row.mode, elo: 1500, wins: 0, draws: 0, losses: 0, technicalLosses: 0, matches: 0,
        games: 0, decisions: 0, errors: 0, winPercent: 0, errorsPer100: 0, pokerHands: 0, pokerWins: 0, chipDelta: 0 };
      entry.elo = row.after_rating;
      entry.matches++;
      if (row.score === 1) entry.wins++;
      else if (row.score === 0.5) entry.draws++;
      else {
        entry.losses++;
        if (fromJson<MatchResult>(row.result).method === 'technical') entry.technicalLosses++;
      }
      const measure = this.store.get<{ decisions: number; errors: number; games: number }>(`
        SELECT COUNT(DISTINCT d.id) AS decisions,
          COUNT(CASE WHEN a.code IN ('FORMAT_ERROR','SCHEMA_ERROR','ILLEGAL_ACTION') THEN 1 END) AS errors,
          (SELECT COUNT(*) FROM game_sessions g WHERE g.match_id=? AND g.status='COMPLETED') AS games
        FROM decisions d JOIN game_sessions g ON g.id=d.session_id JOIN tournament_entrants e ON e.id=d.actor
        LEFT JOIN response_attempts a ON a.decision_id=d.id
        WHERE g.match_id=? AND g.status='COMPLETED' AND e.participant_id=?
          AND a.code IN ('OK','FORMAT_ERROR','SCHEMA_ERROR','ILLEGAL_ACTION','TIMEOUT')
      `, row.match_id, row.match_id, person.id)!;
      entry.games += measure.games;
      entry.decisions += measure.decisions;
      entry.errors += measure.errors;
      if (row.game_id === 'holdem') {
        const sessions = this.store.all<SRow>("SELECT * FROM game_sessions WHERE match_id=? AND status='COMPLETED'", row.match_id);
        for (const session of sessions) {
          const state = this.state(session);
          const publicBoard = games.holdem.getPublicState(state);
          const hand = (publicBoard.lastHand as { hand: number } | undefined)?.hand ?? 0;
          if (!hand) continue;
          const entrants = this.entrants(this.mrow(row.match_id).tournament_id);
          const seat = state.players.findIndex(key => entrants.some(entrant => entrant.entrantId === key && entrant.id === person.id));
          if (seat < 0) continue;
          const resolved = this.events(session.id).find(event => (event.board.lastHand as { hand: number } | undefined)?.hand === hand)?.board ?? publicBoard;
          entry.pokerHands += hand;
          entry.pokerWins += (resolved.handWins as number[])[seat];
          entry.chipDelta += (resolved.stacks as number[])[seat] + (resolved.wagers as number[])[seat] - 2000;
        }
      }
      entry.winPercent = entry.wins / entry.matches * 100;
      entry.errorsPer100 = entry.decisions ? entry.errors / entry.decisions * 100 : 0;
      groups.set(key, entry);
    }
    return [...groups.values()].sort((a, b) => b.elo - a.elo || a.id.localeCompare(b.id));
  }
}
