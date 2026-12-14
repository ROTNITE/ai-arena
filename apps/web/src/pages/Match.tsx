import { useCallback, useEffect, useRef, useState } from 'react';
import { autoEffort, formatEffort } from '../../../../packages/shared/src/effort.js';
import { Link, useLocation, useParams } from 'react-router-dom';
import { ArrowDownToLine, ArrowLeft, ArrowLeftRight, Check, ChevronRight, Clipboard, Copy, ExternalLink, History,
  MessageSquare, Pause, Play, Radio, ShieldCheck, Swords } from 'lucide-react';
import { api, ApiError, download, post, useData, type Decision, type Event, type Match } from '../api.js';
import { armVerificationSound, AutoMatchPanel, isAutoActive, useDesktop } from '../desktop.js';
import type { AutoOptions } from '../../../server/src/services/autoplay.js';
import { apiProfile, automaticProfile, chatProfile } from '../../../../packages/shared/src/chat-profiles.js';
import { DesktopTimeline } from './DesktopTimeline.js';
import { Board } from '../games/Board.js';
import { BoardFocus } from '../games/BoardFocus.js';
import { CapturedPieces,ChessClockFace } from '../games/ChessTime.js';
import { chessCategory,chessControlLabel } from '../../../../packages/core/src/chess-clock.js';
import { HumanBoard } from '../games/HumanBoard.js';
import { playerBoard } from '../games/human-actions.js';
import { HumanTurn } from './Human.js';
import { requiresAutomaticOpponent } from '../../../../packages/shared/src/human-play.js';
import { ChanceDetails, ChanceRail, ChanceToggle, useLiveChance } from '../games/Chance.js';
import { Avatar, Empty, ErrorNotice, Head, Loading, Pill } from '../ui.js';

const reasons: Record<string, string> = { CHESS_FLAG_FALL:'Поражение по времени',CHESS_FLAG_DRAW:'Ничья по времени: соперник не может поставить мат',CHECKMATE: 'Мат', STALEMATE: 'Пат', THREEFOLD_REPETITION: 'Троекратное повторение',
  FIFTY_MOVE_RULE: 'Правило 50 ходов', INSUFFICIENT_MATERIAL: 'Недостаточно материала', RESIGN: 'Сдача',
  TECHNICAL_LOSS: 'Техническое поражение', FULL_BOARD: 'Поле заполнено', ROAD: 'Соединены края', FLATS: 'Победа по плоским камням', EQUAL_FLATS: 'Равное число камней', POLYOMINO_SCORE: 'Победа по очкам', EQUAL_SCORE: 'Равные очки', FLAG: 'Захват флага', NO_LEGAL_MOVE: 'Нет легальных ходов', MOVE_LIMIT: 'Лимит ходов арены', REPETITION: 'Повторение позиции', PERPETUAL_CHECK: 'Непрерывный шах', ENTERING_KING: 'Входящий король', AGREEMENT: 'Согласованная ничья', LINE: 'Победная линия' };
const errors: Record<string, string> = { FORMAT_ERROR: 'Проверьте DECISION_ID и формат ACTION/SAY.',
  SCHEMA_ERROR: 'Ответ содержит неверные поля действия.', ILLEGAL_ACTION: 'Это действие запрещено в текущей позиции.',
  CHESS_MOVE_TIMEOUT:'Лимит отдельного хода истёк. Партия приостановлена без поражения.',CHESS_FLAG_FALL:'Шахматное время истекло.',CHESS_CLOCK_NOT_STARTED:'Сначала запустите часы.',TIMEOUT: 'Лимит времени исчерпан.', INTERNAL_ERROR: 'Ошибка обработки. Попытка модели сохранена без штрафа.',
  STALE_DECISION: 'Этот DECISION_ID относится к другому или устаревшему заданию.',
  PROVIDER_GENERATION: 'Чат не сгенерировал ответ. Повторите тот же запрос. Ход и попытки сохранены.',
  WRONG_MATCH: 'Этот DECISION_ID относится к другому матчу.',
  SOURCE_CONFIRMATION_REQUIRED: 'Подтвердите чат, из которого получен ответ.' };

const eventLabels: Record<string,string> = { drop:'Фишка', place:'Фишка', move:'Ход',
  CHESS_FLAG_FALL:'Флаг упал · время истекло',FLEET_READY:'Флот готов', TECHNICAL_LOSS:'Технический исход', OPERATOR_CORRECTION:'Корректировка',
  fold:'Пас', check:'Чек', call:'Колл', all_in:'Олл-ин', bet_to:'Ставка', raise_to:'Рейз',
  attack:'Атака', defend:'Защита', throw_in:'Подкидывание', take:'Взятие', ROUND_TAKE:'Карты забраны', ROUND_DISCARD:'Отбой',
  private_move:'Ход на своём поле', guess:'Попытка угадывания', submit_solution:'Решение принято', setup_committed:'Расстановка принята', tak_move:'Ход Tak', polyomino:'Размещение фигуры', pass:'Пас', declare:'Входящий король', offer_draw:'Предложение ничьей', decline_draw:'Ничья отклонена', result:'Итог партии', resign:'Сдача' };
function moveLabel(event: Event, game: string) {
  const move = event.events[0] as { san?: string; type?: string; column?: number; cell?: string; path?: string[];
    index?:number; from?:number; to?:number; amount?:number; card?:string; defenseCard?:string; outcome?:string } | undefined;
  if (!move) return 'Ход';
  if (move.san) return move.san;
  if (move.column) return 'Столбец ' + move.column;
  if (move.path) return move.path.join(' → ');
  if (typeof move.from === 'number' && typeof move.to === 'number') return `${move.from} → ${move.to}`;
  if (typeof move.to === 'number') return 'Сброс · ' + move.to;
  if (move.type === 'fire' && move.cell) return move.cell + ' · ' + ({MISS:'мимо',HIT:'попадание',SUNK:'потоплен'}[move.outcome ?? ''] ?? 'выстрел');
  if (move.type === 'place' && move.index !== undefined) {
    if (!['tictactoe','reversi','connect4','draughts'].includes(game)) return 'Клетка ' + move.index;
    const width=game==='tictactoe'?3:8;
    return 'ABCDEFGH'[move.index%width]+(Math.floor(move.index/width)+1);
  }
  const detail = move.card ?? move.defenseCard ?? move.amount;
  return (eventLabels[move.type ?? ''] ?? 'Ход') + (detail === undefined ? '' : ' · ' + detail);
}
function PlayerBar({ match, seat, chance, showChance, stale,clockElapsed=0 }: { match: Match; seat: 0 | 1; chance?: number; showChance: boolean; stale: boolean;clockElapsed?:number }) {
  const session = match.session!;
  const player = match.participants.find(person => person.entrantId === session.seats[seat])!;
  const isTurn = match.status === 'IN_PROGRESS' && match.tournament.status === 'ACTIVE' && session.actor === player.entrantId;
  const metadata = [player.model, player.platform, player.version,
    player.effort ? 'Effort ' + formatEffort(player.effort) : player.reasoning !== 'default' ? player.reasoning : 'Effort ' + formatEffort(autoEffort)]
    .filter(Boolean).join(' · ');
  return <div className="player-seat"><div className={'player-bar ' + (isTurn ? 'on-turn' : '')}>
    <Avatar person={player}/><div className="player-name"><strong>{player.displayName}</strong><small title={metadata}>{metadata}</small></div>
    {player.chatUrl && <a className="text-button" href={player.chatUrl} target="_blank" rel="noreferrer" aria-label={'Открыть чат ' + player.displayName}><ExternalLink size={14}/></a>}
    <span className="side-label"><i className={seat === 0 ? 'ivory' : 'onyx'}/>{session.sides[seat]}</span>
    {isTurn && <span className="turn-label">Ходит</span>}
    {showChance && <span className={'player-chance seat-' + seat + (stale ? ' stale' : '')} title={stale ? 'Предыдущая позиция' : 'Оценка шанса на победу'}>
      <b>{chance === undefined ? '—' : chance + '%'}</b><small>победа</small></span>}
    {session.chessClock&&<ChessClockFace clock={session.chessClock} seat={seat} elapsed={clockElapsed}/>}
    <strong className="player-score" title="Счёт серии">{match.score[match.players.indexOf(player.entrantId)]}</strong>
  </div>{session.captured&&<CapturedPieces captured={session.captured} seat={seat}/>}</div>;
}

function Operator({ decision, match, reload, sounds }: { decision: Decision; match: Match; reload: () => void; sounds?: boolean }) {
  const [input, setInput] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [show, setShow] = useState<'full' | 'previous' | 'correction' | 'continuation'>('full');
  const [fallback, setFallback] = useState(false);
  const [copyPreview,setCopyPreview]=useState<string>();
  const [elapsed, setElapsed] = useState(0);
  const packetBox = useRef<HTMLTextAreaElement>(null);
  const pending = useRef<{ raw: string; id: string } | undefined>(undefined);
  const participant = match.participants.find(person => person.entrantId === decision.actor)!;
  const [chatUsed, setChatUsed] = useState(decision.configuredChat || participant.displayName);
  const [sourceConfirmed, setSourceConfirmed] = useState(false);
  const visible = show === 'previous' ? decision.previous : show === 'correction' ? decision.correction : show === 'continuation' ? decision.packet.continuation : decision.packet.text;
  const enabled = match.status === 'IN_PROGRESS' && match.tournament.status === 'ACTIVE';
  const timer = decision.timing;
  useEffect(() => {
    if (!timer || timer.state !== 'running') return;
    const start = performance.now() - timer.elapsed * 1000;
    const tick = () => setElapsed((performance.now() - start) / 1000);
    tick();
    const handle = window.setInterval(tick, 250);
    return () => window.clearInterval(handle);
  }, [timer]);
  const canSubmit = enabled && (!match.session?.chessClock||match.session.chessClock.running) && (!timer || timer.state === 'received') && (!decision.sourceRequired || (sourceConfirmed && !!chatUsed.trim()));
  const paste = (text: string) => { setInput(text); setSourceConfirmed(false); };
  async function timerMark(verb: 'start' | 'received') {
    try { await post('/matches/' + match.id + '/timer-' + verb); setError(''); reload(); }
    catch (err) { setError((err as Error).message); }
  }
  async function copy(text: string, view: typeof show, recovery = false) {
    setShow(view);
    setFallback(false);setCopyPreview(undefined);
    if (view !== 'previous') {
      try { const response=await post<{ok:boolean;decision?:Decision|null}>('/decisions/' + decision.id + '/copy-mark', { recovery });
        if(response.decision===null)throw new Error('Пакет больше недоступен.');
        if(response.decision){const fresh=response.decision;text=(view==='correction'?fresh.correction:view==='continuation'?fresh.packet.continuation:fresh.packet.text)??fresh.packet.text;reload();}
      }
      catch (err) { setError((err as Error).message); reload(); return; }
    }
    try {
      await navigator.clipboard.writeText(text);
      setNotice('Скопировано');
    } catch {
      setCopyPreview(text);setFallback(true);
      setNotice('Текст выделен. Нажмите Ctrl+C.');
      requestAnimationFrame(() => { packetBox.current?.focus(); packetBox.current?.select(); });
    }
  }
  async function submit() {
    if (!input.trim() || busy) return;
    setBusy(true); setError(''); setNotice('');
    let audio: AudioContext | undefined;
    if (sounds && typeof AudioContext !== 'undefined') {
      try {
        audio = new AudioContext();
        void audio.resume().catch(() => undefined);
      } catch { audio = undefined; }
    }
    if (pending.current?.raw !== input) pending.current = { raw: input, id: crypto.randomUUID() };
    try {
      const result = await post<{ accepted: boolean; truncated: boolean }>('/decisions/' + decision.id + '/submit', {
        expectedRevision: decision.revision, rawResponse: input, clientRequestId: pending.current.id, actor: decision.actor, matchId: match.id,
        sourceConfirmed, chatUsed: chatUsed.trim() || undefined,
      });
      pending.current = undefined;
      if (audio?.state === 'running') {
        const tone = audio.createOscillator();
        const gain = audio.createGain();
        tone.frequency.value = 470;
        gain.gain.setValueAtTime(0.035, audio.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.13);
        tone.connect(gain).connect(audio.destination);
        tone.start();
        tone.stop(audio.currentTime + 0.14);
        const context = audio;
        tone.onended = () => { void context.close().catch(() => undefined); };
        audio = undefined;
      }
      setInput(''); setNotice(result.truncated ? 'Ход принят. Реплика сокращена.' : 'Ход принят');
      reload();
    } catch (err) {
      if (err instanceof ApiError) {
        pending.current = undefined;
        setError((errors[err.data.code ?? ''] ?? err.message) +
          (err.data.remaining === undefined ? '' : ' Осталось попыток: ' + err.data.remaining + '.'));
      }
      else setError('Не удалось отправить ответ.');
      reload();
    } finally { if (audio) void audio.close().catch(() => undefined); setBusy(false); }
  }
  return <section className="panel operator">
    <div className="operator-title"><div className="tile-icon"><Radio size={19}/></div><div><div className="eyebrow">Ручной режим</div><h2>Пульт оператора</h2></div><span className="decision-badge">#{String(decision.revision + 1).padStart(2, '0')}</span></div>
    <div className="operator-body">
      <div className="step-label"><span>01</span> Отправьте запрос</div>
      <p>Скопируйте пакет и отправьте его в чат <strong>{participant.displayName}</strong>.</p>
      <div className="button-row"><button className="button primary grow" onClick={() => void copy(decision.packet.text, 'full')}><Copy size={16}/>Скопировать запрос</button>
        {participant.chatUrl && <a className="button secondary icon-button" href={participant.chatUrl} target="_blank" rel="noreferrer" aria-label="Открыть чат"><ExternalLink size={17}/></a>}</div>
      <details className="packet" open={fallback || undefined}><summary>Содержимое пакета</summary>
        <div className="button-row"><button className="text-button" onClick={() => {setShow('full');setFallback(false);setCopyPreview(undefined);}}>Полный</button>
          {decision.packet.continuation && <button className="text-button" onClick={() => void copy(decision.packet.continuation!, 'continuation')}>Продолжение</button>}
          {decision.previous && <button className="text-button" onClick={() => {setShow('previous');setFallback(false);setCopyPreview(undefined);}}>Предыдущий</button>}
          {decision.revision > 0 && <button className="text-button" onClick={() => void copy(decision.packet.text, 'full', true)}>Новый чат</button>}
          {decision.contextMode === 'PERSISTENT_CHAT' && <button className="text-button" disabled={!enabled || decision.attempts > 0}
            onClick={async () => {
              if (!window.confirm('Перевести обоих участников на пакеты восстановления? Смена режима сохранится в журнале.')) return;
              try { await post('/matches/' + match.id + '/recovery-mode'); reload(); }
              catch (err) { setError((err as Error).message); }
            }}>Режим восстановления</button>}
        </div>
        <textarea ref={packetBox} readOnly value={fallback&&copyPreview!==undefined?copyPreview:visible??''} aria-label="Текст пакета" rows={8}
          onCopy={event => { if (show !== 'previous') {
            if(match.session?.chessClock&&!fallback){event.preventDefault();void copy(visible??decision.packet.text,show);}
            else if(!fallback)void post('/decisions/' + decision.id + '/copy-mark').catch(() => undefined);
          } }}/></details>
      <div className="operator-divider"/>
      <div className="step-label"><span>02</span> Вставьте ответ модели</div>
      {timer && <div className="timer-row"><span>{timer.state === 'received' ? Math.floor(timer.elapsed) :
        timer.state === 'running' ? Math.max(0, Math.ceil(timer.seconds - elapsed)) : timer.seconds} с</span>
        {timer.state === 'received' ? <small>Ответ получен</small> : <button className="button secondary" disabled={!enabled}
          onClick={() => void timerMark(timer.state === 'running' ? 'received' : 'start')}>
          {timer.state === 'running' ? 'Ответ получен' : timer.state === 'interrupted' ? 'Запустить заново' : 'Запустить отсчёт'}</button>}</div>}
      <textarea className="response-input" aria-label="Ответ модели" value={input} onChange={e => paste(e.target.value)} rows={5}
        spellCheck={false} placeholder={'DECISION_ID: …\nACTION: {…}\nSAY: …'} onKeyDown={e => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); if (canSubmit) void submit(); } }}/>
      {decision.sourceRequired ? <div className="response-source">
        <label>Источник ответа<input value={chatUsed} maxLength={500} onChange={e => { setChatUsed(e.target.value); setSourceConfirmed(false); }}/></label>
        <label className="check-label"><input type="checkbox" checked={sourceConfirmed} onChange={e => setSourceConfirmed(e.target.checked)}/>
          {chatProfile(participant.chatProfileId)
            ? 'Подтверждаю площадку, выбранную модель и зарегистрированный Effort'
            : 'Подтверждаю, что ответ получен из этого чата'}</label>
      </div> : <details className="response-source"><summary>Источник ответа</summary>
        <input aria-label="Чат источника ответа" value={chatUsed} maxLength={500} onChange={e => setChatUsed(e.target.value)}/></details>}
      <div className="button-row"><button className="button secondary" onClick={async () => {
        try { paste(await navigator.clipboard.readText()); }
        catch { setNotice('Вставьте ответ вручную с помощью Ctrl+V.'); }
      }}><Clipboard size={16}/>Вставить</button><button className="text-button" onClick={() => paste('')} disabled={!input}>Очистить</button>
        <button className="button primary submit" disabled={!input.trim() || !canSubmit || busy} onClick={() => void submit()}><Check size={16}/>Проверить</button></div>
      <ErrorNotice>{error || (decision.error ? errors[decision.error] : '')}</ErrorNotice>
      {decision.correction && <button className="button secondary correction" onClick={() => void copy(decision.correction!, 'correction')}><Copy size={15}/>Скопировать исправление</button>}
      <div role="status" className="notice">{notice}</div>
    </div>
    <footer className="operator-footer"><ShieldCheck size={15}/> Применяются только разрешённые действия <span>{decision.attempts}/{decision.maxAttempts}</span></footer>
  </section>;
}

export function MatchPage({ sounds }: { sounds?: boolean }) {
  const { id } = useParams();
  const location=useLocation();
  const path = '/matches/' + id;
  const matchData = useData<Match>(path + '?view=spectator');
  const decisionData = useData<Decision | null>(path + '/current-decision');
  const [flip, setFlip] = useState(false);
  const [error, setError] = useState((location.state as {autoError?:string}|null)?.autoError??'');
  const [busy, setBusy] = useState(false);
  const [selectedMove,setSelectedMove]=useState<{decisionId:string;action:unknown}>();
  const [judge, setJudge] = useState<unknown>(null);
  const [correctionReason, setCorrectionReason] = useState('');
  const [audit, setAudit] = useState<unknown>(null);
  const match = matchData.data;
  const live = useLiveChance(match?.tournament.humanSide !== undefined ? undefined : match?.session ?? undefined);
  const { runs,desktopEnabled,apiProviders } = useDesktop();
  const run = runs.find(entry=>entry.matchId===id)??null;
  const autoActive = isAutoActive(run);
  const refreshMatch = matchData.refresh;
  const refreshDecision = decisionData.refresh;
  const reload = useCallback(() => { refreshMatch(); refreshDecision(); }, [refreshMatch, refreshDecision]);
  const runTick = run?.boardTick;
  useEffect(() => { if (runTick !== undefined) reload(); }, [runTick, reload]);
  const chessClock=match?.session?.chessClock;
  const [clockElapsed,setClockElapsed]=useState(0);
  useEffect(()=>{
    setClockElapsed(0);if(!chessClock?.running)return;
    const start=performance.now();const tick=window.setInterval(()=>setClockElapsed(performance.now()-start),100);
    return ()=>window.clearInterval(tick);
  },[chessClock]);
  const clockPolling=!!chessClock&&match?.session?.status==='IN_PROGRESS'&&match?.status==='IN_PROGRESS'&&match?.tournament.status==='ACTIVE';
  useEffect(()=>{if(!clockPolling)return;const tick=window.setInterval(reload,1000);return ()=>window.clearInterval(tick);},[clockPolling,reload]);
  async function autoCommand(action: 'start' | 'stop', options?:AutoOptions) {
    if (action === 'start') armVerificationSound();
    setBusy(true); setError(''); setJudge(null);
    try { await post(path + '/auto/' + action, options); reload(); }
    catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }
  async function command(verb: string, body?: unknown) {
    setBusy(true); setError(''); setJudge(null);
    try { await post<Match>(path + '/' + verb, body); reload(); }
    catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }
  async function correct() {
    setBusy(true); setError('');
    try {
      const result = await post<{ corrected: boolean }>(path + '/correct', { reason: correctionReason });
      setCorrectionReason('');
      setAudit(null);
      reload();
      if (!result.corrected) setError('Следующий пакет уже отмечен или использован. Матч приостановлен, инцидент записан.');
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }
  if (!match) return matchData.error ? <ErrorNotice>{matchData.error}</ErrorNotice> : <Loading/>;
  const session = match.session;
  const next = !session || match.status === 'ABORTED' || (session.result.status !== 'ongoing' && match.status === 'IN_PROGRESS');
  const decision = decisionData.data?.revision === session?.revision ? decisionData.data : null;
  const human = match.humanPlay;
  const selected=selectedMove?.decisionId===human?.decision?.id?selectedMove?.action:undefined;
  const selectMove=(action:unknown)=>{if(human?.decision)setSelectedMove({decisionId:human.decision.id,action});};
  const humanMatch = match.tournament.humanSide !== undefined;
  const opponents = match.participants.filter(person => person.participantType !== 'human');
  const desktopPair = match.participants.length === 2 && opponents.every(automaticProfile);
  const requiresApi=match.participants.some(person=>!!apiProfile(person));
  const connectionReady=opponents.every(person=>{
    const profile=apiProfile(person);
    return !!person.engineId||(profile ? apiProviders.includes(profile.provider):!!person.desktopModelId && desktopEnabled);
  });
  const autoAvailable = !match.incidentPending && match.tournament.status === 'ACTIVE' &&
    ['SCHEDULED', 'IN_PROGRESS', 'PAUSED', 'ABORTED'].includes(match.status) && session?.status !== 'QUARANTINED' &&
    match.tournament.fairness.timingMode === 'OFF';
  const effectiveFlip = human && session?.game === 'chess' ? (human.seat === 1) !== flip : flip;
  const top = effectiveFlip ? 0 : 1;
  const bottom = effectiveFlip ? 1 : 0;
  const dialogue = match.tournament.fairness.speechMode === 'DIALOGUE';
  const lastSay = dialogue ? match.events.at(-1)?.say : undefined;
  const result = session?.result;
  const latest = match.events.at(-1);
  const arrival = session && latest?.sequence === session.revision ? latest : undefined;
  const showChance = !humanMatch && live.enabled && live.available;
  const probability = live.latest?.evaluation.wins;
  const winner = result?.status === 'win' ? match.participants.find(p => p.entrantId === result.winnerId) : undefined;
  return <div className="match-page">
    <div className="crumb"><Link to={'/tournaments/' + match.tournamentId}><ArrowLeft size={15}/> {match.tournament.title}</Link><ChevronRight size={13}/><span>Матч-центр</span></div>
    <Head kicker="АРЕНА / МАТЧ-ЦЕНТР" title={match.participants.map(p => p.displayName).join(' vs ')}
      description={match.tournament.gameTitle + (chessClock?' · '+chessCategory(chessClock.control)+' · '+chessControlLabel(chessClock.control):'') + '  ·  BO' + match.tournament.bestOf + (session ? '  ·  Партия ' + session.gameIndex : '')}
      actions={<><Pill status={match.status}/>{humanMatch&&['COMPLETED','FORFEITED'].includes(match.status)&&<Link className="button primary" to={'/play?game='+match.tournament.game+'&opponent='+(opponents[0]?.id??'')} state={{chessControl:chessClock?.control}}>Сыграть снова</Link>}{!autoActive && match.status === 'IN_PROGRESS' && !next &&
        <button className="button secondary" disabled={busy} onClick={() => void command('pause')}><Pause size={16}/>Пауза</button>}
      {!autoActive && !match.tournament.humanAutomatic && match.status === 'PAUSED' && session?.status !== 'QUARANTINED' && <button className="button secondary" disabled={busy} onClick={() => {
        if (!match.incidentPending) { void command('resume'); return; }
        const reason = window.prompt('Ход останется в истории. Укажите причину возобновления после инцидента.');
        if (reason?.trim()) void command('resume', { reason });
      }}><Play size={16}/>{desktopPair?'Продолжить вручную':'Продолжить'}</button>}</>}/>
    <ErrorNotice>{error || matchData.error || decisionData.error}</ErrorNotice>
    {match.tournament.humanAutomatic&&!autoActive&&autoAvailable&&<p role="status" className="muted">Матч ожидает запуска автоигры. Запустите или продолжите её в панели подключения модели; ручная подмена хода соперника отключена.</p>}
    {chessClock&&session?.result.status==='ongoing'&&<section className="panel chess-clock-controls"><div><strong>{chessCategory(chessClock.control)} · {chessControlLabel(chessClock.control)}</strong><small>{chessClock.running?((chessClock.delayRemainingMs??0)>clockElapsed?'Компенсация доставки · банк пока не расходуется':'Часы идут · время расходует текущая сторона'):chessClock.started?'Часы остановлены':'Часы готовы · первый отсчёт ещё не начался'}</small>{chessClock.control.mode==='per_move'&&<small>Отдельные попытки на ход, без поражения по времени и Elo.</small>}</div>
      {!chessClock.running&&!autoActive&&!chessClock.started&&match.status==='IN_PROGRESS'&&match.tournament.status==='ACTIVE'&&!match.tournament.humanAutomatic&&<button className="button primary" disabled={busy} onClick={()=>void command('chess-clock/start')}>Запустить шахматные часы</button>}
      {!chessClock.started&&autoActive&&<small>Ожидание готовности подключения модели</small>}
    </section>}
    {match.tournament.humanRelay&&<p role="status" className="muted">Ручной режим: пакеты соперника могут содержать скрытые данные. Матч вне рейтинга.</p>}
    {session?.status === 'QUARANTINED' && <ErrorNotice>Журнал и снимки партии расходятся. Матч доступен для просмотра. Для продолжения проверьте резервную копию.</ErrorNotice>}
    {(desktopPair || run) && <AutoMatchPanel run={run} available={autoAvailable} busy={busy} requiresApi={requiresApi} connectionReady={connectionReady}
      human={humanMatch} usesDesktop={match.participants.some(person=>!!person.desktopModelId)} matchStarted={!!session && ['PAUSED','IN_PROGRESS'].includes(match.status)}
      onStart={options => void autoCommand('start',options)} onStop={() => void autoCommand('stop')}/>}
    {(desktopPair || run) && (humanMatch ? <details className="panel form"><summary>Диагностика подключения модели</summary><DesktopTimeline matchId={match.id} run={run} active={autoActive}/></details> : <DesktopTimeline matchId={match.id} run={run} active={autoActive}/>)}
    {desktopPair && match.tournament.fairness.timingMode === 'ON' && <p className="muted">Для автоигры создайте турнир без операторского таймера.</p>}
    {!session ? <div className="panel match-start"><div className="tile-icon"><Swords size={24}/></div><h2>Пара готова к игре</h2><p>После старта появятся поле, очередность и первый запрос для чата.</p>
      <button className="button primary" disabled={busy || autoActive || match.tournament.status !== 'ACTIVE'} onClick={() => void command('start')}><Play size={17}/>Начать партию</button></div> :
      <div className="match-layout">
        <section className="panel stage"><div className="stage-head"><span><Swords size={16}/> {match.tournament.gameTitle}</span>
          <div className="button-row">{!humanMatch && live.available && <ChanceToggle live={live}/>} {session.game === 'chess' && <button className="icon-button ghost" aria-label="Перевернуть доску" title="Перевернуть доску" onClick={() => setFlip(!flip)}><ArrowLeftRight size={17}/></button>}
            <Link className="icon-button ghost" to={'/replays/' + session.id} aria-label="Открыть повтор" title="Открыть повтор"><History size={17}/></Link></div></div>
          <div className={'stage-inner game-' + session.game}>
            <PlayerBar match={match} seat={top} clockElapsed={clockElapsed} chance={probability?.[top]} showChance={showChance} stale={!live.current}/>
            <div className={'spectator-board' + (showChance ? ' has-chance' : '')}>{!humanMatch && <ChanceRail live={live} top={top}/>}
              <BoardFocus canConfirm={selected!==undefined} confirm={human?.decision&&human.legal&&(!chessClock||chessClock.running)?async()=>{if(!selected)return;await post('/decisions/'+human.decision!.id+'/human-action',{clientRequestId:crypto.randomUUID(),matchId:match.id,expectedRevision:human.decision!.revision,action:selected});selectMove(undefined);reload();}:undefined}>
              {human?.decision&&human.legal&&(!chessClock||chessClock.running)?<HumanBoard key={human.decision.id} game={session.game} state={playerBoard(session.game,session.board,human.seat,human.privateState)} flip={effectiveFlip} legal={human.legal} selected={selected} select={selectMove} previous={match.events.at(-2)?.board} effect={arrival && { sequence: arrival.sequence, actions: arrival.events, actorSeat: arrival.actor === session.seats[0] ? 0 : 1, won: arrival.result.status === 'win' && arrival.result.reasonCode === 'LINE' }}/>:<Board key={session.id} game={session.game} state={human&&session.result.status==='ongoing'?playerBoard(session.game,session.board,human.seat,human.privateState):session.spectatorBoard ?? session.board} flip={effectiveFlip} interactive={!humanMatch && session.result.status === 'ongoing'}
                previous={match.events.at(-2)?.board} effect={arrival && { sequence: arrival.sequence,
                  actions: arrival.events, actorSeat: arrival.actor === session.seats[0] ? 0 : 1, won: arrival.result.status === 'win' && arrival.result.reasonCode === 'LINE' }}/>}
              </BoardFocus>
            </div>
            <PlayerBar match={match} seat={bottom} clockElapsed={clockElapsed} chance={probability?.[bottom]} showChance={showChance} stale={!live.current}/>
            {!humanMatch && <ChanceDetails live={live} sides={session.sides}/>}
          </div>
          {lastSay && <div className="say-line"><MessageSquare size={16}/><span>{lastSay}</span></div>}
          {result && result.status !== 'ongoing' && <div className="result-bar">{winner ? 'Победитель · ' + winner.displayName : 'Ничья'} <span>{reasons[result.reasonCode] ?? result.reasonCode}</span></div>}
          <div className="stage-footer"><span>Партия {session.gameIndex} · Ходов {session.revision}</span>
            {session.game === 'chess' && <a href={'/api/v1/replays/' + session.id + '/pgn'} download="game.pgn"><ArrowDownToLine size={15}/> PGN</a>}
            {!humanMatch && ['durak', 'holdem', 'battleship'].includes(session.game) && <button className="text-button" onClick={async () => {
              if (judge) { setJudge(null); return; }
              if (!window.confirm('Открыть закрытые данные? Не передавайте этот экран участникам.')) return;
              try {
                const response = await fetch('/api/v1/gamesessions/' + session.id + '/operator', { headers: { 'X-Arena-Judge': 'confirmed' } });
                if (!response.ok) throw new Error('Закрытое состояние недоступно.');
                setJudge(await response.json());
              } catch (err) { setError((err as Error).message); }
            }}>{judge ? 'Скрыть закрытые данные' : 'Режим судьи'}</button>}</div>
          {!!judge && <pre className="judge">{JSON.stringify(judge, null, 2)}</pre>}</section>
        <div className="match-side">
          {!autoActive&&match.status==='IN_PROGRESS'&&session.result.status==='ongoing'&&match.participants.some(p=>p.engineId&&p.entrantId===session.actor)&&<section className="panel form"><h2>Ход локального движка</h2><button className="button primary" disabled={busy} onClick={()=>void command('engine/turn')}>Рассчитать ход</button></section>}
          {humanMatch && (match.status === 'PAUSED' || match.tournament.status === 'PAUSED') ? <div className="panel form"><h2>Партия на паузе</h2><p>Продолжите матч, чтобы снова делать ходы.</p></div> : human?.decision && human.legal && chessClock&&!chessClock.running ? <div className="panel form"><h2>Часы готовы</h2><p>Запустите шахматные часы перед первым ходом. Автоигра запустит их сама после подключения.</p></div> : human?.decision && human.legal ? <HumanTurn key={human.decision.id} match={match} reload={reload} selected={selected} onSelect={selectMove}/> : autoActive ? <div className="panel form"><p>Модель обдумывает ход или готовит следующую партию.</p></div> : humanMatch && session.result.status === 'ongoing' && !next && (match.tournament.humanAutomatic||(!match.tournament.humanRelay&&requiresAutomaticOpponent(session.game))) ? <div className="panel form"><p>Для хода соперника запустите автоигру через подключённую модель.</p></div> : decision ? <Operator key={decision.id} decision={decision} match={match} reload={reload} sounds={sounds}/> : next && ['IN_PROGRESS', 'ABORTED'].includes(match.status)
            ? <section className="panel next-panel"><h2>{match.status === 'ABORTED' ? 'Партия остановлена' : 'Следующая партия'}</h2>
              <button className="button primary" disabled={busy || autoActive || match.tournament.status !== 'ACTIVE'} onClick={() => void command('start')}><Play size={16}/>
                {match.status === 'ABORTED' ? 'Начать новую попытку' : 'Начать'}</button></section>
            : decisionData.loading ? <Loading/> : <Empty title="Обмен завершён" description="Все принятые ходы сохранены. Партию можно открыть в студии повторов." to={'/replays/' + session.id} action="Открыть повтор"/>}
          <section className="panel timeline"><div className="timeline-head"><History size={17}/><h2>Ходы и реплики</h2><small>{match.events.length}</small></div>
            {match.events.length ? <ol>{[...match.events].reverse().map(event => <li key={event.sequence}><span className="move-index">{String(event.sequence).padStart(2, '0')}</span>
              <div><b>{moveLabel(event, session.game)}</b><small>{match.participants.find(p => p.entrantId === event.actor)?.displayName}</small>{dialogue && event.say && <p>{event.say}</p>}</div></li>)}</ol>
              : <p className="muted history-empty">Принятые действия появятся здесь.</p>}
            <details className="audit-tools"><summary>Журнал и действия оператора</summary>
              <div className="button-row"><button className="button secondary" onClick={async () => {
                try { setAudit(audit ? null : await api('/gamesessions/' + session.id + '/audit')); }
                catch (err) { setError((err as Error).message); }
              }}>{audit ? 'Скрыть журнал' : 'Открыть журнал'}</button>
              {(!humanMatch || session.result.status !== 'ongoing') && <button className="text-button" onClick={async () => {
                if (!window.confirm('Скачать закрытый аудит? Он содержит полные ответы, пакеты и скрытое состояние.')) return;
                try {
                  const response = await fetch('/api/v1/gamesessions/' + session.id + '/private-audit', { headers: { 'X-Arena-Judge': 'confirmed' } });
                  if (!response.ok) throw new Error('Закрытый аудит недоступен.');
                  download('arena-private-audit.json', JSON.stringify(await response.json(), null, 2), 'application/json');
                } catch (err) { setError((err as Error).message); }
              }}>Скачать закрытый аудит</button>}</div>
              {!autoActive && ['IN_PROGRESS', 'PAUSED'].includes(match.status) && session.status !== 'QUARANTINED' &&
                <button className="text-button" disabled={busy} onClick={() => {
                  const reason = window.prompt('Укажите причину остановки. Ходы текущей партии останутся в истории, она не войдёт в счёт.');
                  if (reason?.trim()) void command('abort', { reason });
                }}>Остановить матч</button>}
              {!!audit && <pre>{JSON.stringify(audit, null, 2)}</pre>}
              {!humanMatch && !chessClock && !autoActive && match.status === 'IN_PROGRESS' && session.result.status === 'ongoing' && session.revision > 0 && <form className="button-row" onSubmit={e => {
                e.preventDefault();
                if (window.confirm('Зафиксировать ошибку оператора в журнале?')) void correct();
              }}><input aria-label="Причина корректировки" placeholder="Причина корректировки" value={correctionReason}
                onChange={e => setCorrectionReason(e.target.value)} maxLength={500} required/>
                <button className="button secondary" disabled={busy}>Исправить</button></form>}
            </details></section>
        </div>
      </div>}
  </div>;
}
