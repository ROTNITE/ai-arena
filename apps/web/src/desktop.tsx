import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { BellRing, Bot, Download, Square } from 'lucide-react';
import { Link } from 'react-router-dom';
import { api, post } from './api.js';
import { ErrorNotice } from './ui.js';
import type { ChatProvider } from '../../../packages/shared/src/chat-profiles.js';
import { DesktopStage } from './pages/DesktopTimeline.js';
import type { AutoOptions, DesktopRun } from '../../server/src/services/autoplay.js';

type Status = { enabled:boolean; desktopEnabled:boolean; apiProviders:ChatProvider[]; run:DesktopRun|null; runs:DesktopRun[]; maxConcurrent:number };
const empty:Status={enabled:false,desktopEnabled:false,apiProviders:[],run:null,runs:[],maxConcurrent:2};
const DesktopContext = createContext<Status>(empty);
export const useDesktop = () => useContext(DesktopContext);
export const isAutoActive = (run: DesktopRun | null | undefined) =>
  Boolean(run && ['connecting', 'human_turn', 'thinking', 'retrying', 'challenge', 'stopping'].includes(run.phase));

let audio: AudioContext | undefined;
export function armVerificationSound() {
  try {
    audio ??= new AudioContext();
    void audio.resume().catch(() => undefined);
  } catch { /* The visual alert does not depend on Web Audio. */ }
}
function playAlert() {
  if (audio?.state !== 'running') return;
  const now = audio.currentTime;
  for (const [frequency, offset] of [[698, 0], [932, 0.26], [698, 0.52]]) {
    const tone = audio.createOscillator();
    const volume = audio.createGain();
    tone.frequency.value = frequency;
    volume.gain.setValueAtTime(0.10, now + offset);
    volume.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.21);
    tone.connect(volume).connect(audio.destination);
    tone.start(now + offset);
    tone.stop(now + offset + 0.22);
  }
}

export function DesktopProvider({ children }: { children: ReactNode }) {
  const [value, setValue] = useState<Status>(empty);
  useEffect(() => {
    // Keep a single event stream, even when the operator leaves the board.
    let cancelled = false;
    let events: EventSource | undefined;
    void api<Status>('/desktop').then(status => {
      if (cancelled) return;
      setValue(status);
      if (!status.enabled) return;
      events = new EventSource('/api/v1/desktop/events');
      events.onmessage = message => {
        try { setValue(JSON.parse(message.data) as Status); }
        catch { /* A subsequent update will restore the current view. */ }
      };
    }).catch(() => undefined);
    return () => { cancelled = true; events?.close(); };
  }, []);
  return <DesktopContext.Provider value={value}>{children}</DesktopContext.Provider>;
}

export function VerificationAlert({ hidden }: { hidden: boolean }) {
  const { runs } = useDesktop();
  const run = runs.find(x=>x.phase==='challenge'&&x.challenge)??runs.find(x=>x.challenge);
  const box = useRef<HTMLDialogElement>(null);
  const heard = useRef(new Set<string>());
  const [dismissed, setDismissed] = useState<string>();
  const [error, setError] = useState('');
  const id = run?.challengeId;
  const challenge = run?.challenge;
  const open = !!id && !!challenge && id !== dismissed && !hidden;
  useEffect(() => {
    const dialog = box.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);
  useEffect(() => {
    if (!id || heard.current.has(id)) return;
    if (heard.current.size>=64) heard.current.delete(heard.current.values().next().value!);
    heard.current.add(id);
    playAlert();
  }, [id]);
  if (!run) return null;
  return <dialog ref={box} className="panel verification-dialog" aria-labelledby="verification-title"
    onCancel={() => { setDismissed(id); setError(''); }}>
    <div className="eyebrow"><BellRing size={17}/> Arena Desktop</div>
    <h2 id="verification-title">Нужна проверка человека</h2>
    <p>Пройдите {challenge === 'cloudflare' ? 'проверку Cloudflare' : 'reCAPTCHA'} в окне Arena Desktop.</p>
    <p>{run.phase === 'challenge' ? 'Игра ждёт. После проверки тот же запрос продолжится, если клиент ещё ожидает ответ.'
      : 'Запрос остановлен. После проверки откройте матч и продолжите автоигру.'}</p>
    <ErrorNotice>{error}</ErrorNotice>
    <div className="button-row">
      <button className="button primary" onClick={async () => {
        setError('');
        try { await post('/desktop/show-verification'); }
        catch (err) { setError((err as Error).message); }
      }}>Показать окно Arena Desktop</button>
      <button className="button secondary" onClick={() => { setDismissed(id); setError(''); }}>Скрыть</button>
    </div>
  </dialog>;
}

export function DesktopRunningLink() {
  const { runs } = useDesktop();
  const active=runs.filter(isAutoActive);
  const run=active.find(row=>row.phase==='challenge')??active[0];
  return run ? <Link className="button secondary desktop-running" to={'/matches/'+run.matchId}><Bot size={16}/>
    {run.phase==='challenge' ? 'Нужна проверка' : 'Автоигра'+(active.length>1?' · '+active.length:'')}</Link> : null;
}

export function DesktopCatalogue({ onImport }: { onImport: () => void }) {
  const { desktopEnabled:enabled, runs } = useDesktop();
  const syncBlocked=runs.some(isAutoActive);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [issue, setIssue] = useState('');
  return <section className="panel form desktop-catalogue">
    <div><h2><Bot size={18}/> Модели Arena Desktop</h2>
      <p>Импортируйте все модели, доступные вашему клиенту в Direct / Text. Сопоставление по точному ID.</p>
      {!enabled && <small>Для подключения запустите арену через scripts/windows-desktop.ps1 или задайте AI_ARENA_DESKTOP_PORT.</small>}</div>
    {syncBlocked&&<small>Синхронизация доступна после остановки активных автоигр.</small>}
    <div className="button-row"><button className="button secondary" disabled={!enabled || busy || syncBlocked} onClick={async () => {
      setBusy(true); setIssue(''); setNotice('');
      try {
        const result = await post<{ total: number; created: number; updated: number }>('/desktop/catalogue');
        setNotice('В каталоге клиента: ' + result.total + '. Добавлено: ' + result.created + '. Обновлено: ' + result.updated + '.');
        onImport();
      } catch (err) { setIssue((err as Error).message); }
      finally { setBusy(false); }
    }}><Download size={16}/>{busy ? 'Синхронизация…' : 'Синхронизировать модели'}</button>
    {!!notice && <small role="status">{notice}</small>}</div>
    <ErrorNotice>{issue}</ErrorNotice>
  </section>;
}

const phases: Record<DesktopRun['phase'], string> = {
  human_turn: 'Ваш ход', connecting: 'Подключение к модели', thinking: 'Ожидание ответа модели', challenge: 'Нужна проверка человека',
  retrying: 'Повторяем запрос', stopping: 'Останавливаем автоигру', paused: 'Автоигра приостановлена', completed: 'Автоигра завершена',
};
export function AutoMatchPanel({ run, available, connectionReady, requiresApi, usesDesktop, matchStarted, onStart, onStop, busy, human=false }: {
  run: DesktopRun | null; available: boolean; connectionReady:boolean; requiresApi:boolean; usesDesktop:boolean; matchStarted:boolean; onStart: (options:AutoOptions) => void; onStop: () => void; busy: boolean; human?:boolean;
}) {
  const { enabled, runs, maxConcurrent } = useDesktop();
  const [error, setError] = useState('');
  const [fast,setFast]=useState(run?.profile==='fast');
  const [parallel,setParallel]=useState(false);
  const [apiConsent,setApiConsent]=useState(false);
  const active=runs.filter(isAutoActive).length;
  const resuming=run?.phase==='paused'||matchStarted;
  return <section className="panel form desktop-match">
    <h2><Bot size={18}/> {requiresApi?'Автоигра через API и подключённые профили':'Автоигра через Arena Desktop'}</h2>
    {run ? <p role="status">{phases[run.phase]}{run.model && ' · ' + run.model}{run.message && '. ' + run.message}</p> :
      <p>{human?'Модель автоматически получает свой игровой пакет и отвечает только за соперника. Вы управляете своей стороной на доске.':'Отправляет каждому участнику его игровой пакет через зарегистрированное подключение.'}</p>}
    {run && <DesktopStage run={run}/>}
    {enabled && <div className="desktop-others"><small>Активные автоигры {active} / {maxConcurrent}</small>
      {runs.filter(row=>isAutoActive(row)&&row.matchId!==run?.matchId).map(row=>
        <Link className="text-button" to={'/matches/'+row.matchId} key={row.matchId}>
          Другой матч{row.model ? ' · '+row.model : ''}</Link>)}</div>}
    {!isAutoActive(run) && available && enabled && <div className="desktop-start-options">
      <label className="check-label"><input type="checkbox" checked={fast} onChange={e=>setFast(e.target.checked)}/>
        Оптимизированные пакеты · меняют формат, но не позицию и доступные ходы</label>
      {!fast && <small>Отправляется полный текст как при ручном копировании. После ошибки формата отправляется пакет исправления.</small>}
      <label className="check-label"><input type="checkbox" checked={parallel} onChange={e=>setParallel(e.target.checked)}/>
        Запустить рядом с другой автоигрой</label>
      {requiresApi && <label className="check-label"><input type="checkbox" checked={apiConsent} onChange={e=>setApiConsent(e.target.checked)}/>
        Разрешаю запросы по API с отдельным биллингом</label>}
      {active>=maxConcurrent && <small>Оба слота заняты. Дождитесь завершения или остановите один матч.</small>}
    </div>}
    {!connectionReady && <small>Подключите Arena Desktop или настройте ключи выбранных API-провайдеров.</small>}
    {!isAutoActive(run) && available && resuming && usesDesktop && <small>После возобновления Arena Desktop откроет новый чат и получит полный пакет незавершённого хода. Принятые ходы останутся на доске.</small>}
    <ErrorNotice>{error}</ErrorNotice>
    <div className="button-row">
      {isAutoActive(run) ? <button className="button secondary" disabled={busy || run?.phase === 'stopping'} onClick={onStop}><Square size={16}/>Остановить автоигру</button>
        : available && <button className="button primary" disabled={busy || !connectionReady || (requiresApi&&!apiConsent) || active>=maxConcurrent || (active>0 && !parallel)} onClick={() => onStart({profile:fast?'fast':'classic',parallel,apiConsent:requiresApi&&apiConsent?true:undefined})}><Bot size={16}/>{resuming ? (usesDesktop?'Продолжить автоигру в новом чате':'Продолжить автоигру') : 'Начать автоигру'}</button>}
      {run?.challenge && <button className="button secondary" onClick={async () => {
        setError('');
        try { await post('/desktop/show-verification'); }
        catch (err) { setError((err as Error).message); }
      }}>Показать проверку</button>}
    </div>
  </section>;
}
