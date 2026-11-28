import { useState, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { post, useData, type Match, type GameInfo } from '../api.js';
import { Head, ErrorNotice, Loading } from '../ui.js';
import type { Participant, HumanMatchInput } from '../../../../packages/shared/src/index.js';
import { requiresAutomaticOpponent } from '../../../../packages/shared/src/human-play.js';
import { automaticProfile, fixedEffort } from '../../../../packages/shared/src/chat-profiles.js';
import { formatEffort } from '../../../../packages/shared/src/effort.js';
import { Card } from '../games/Board.js';
import { HumanForms } from '../games/HumanForms.js';
import { useDesktop } from '../desktop.js';
import { apiProfile } from '../../../../packages/shared/src/chat-profiles.js';
import { autoEffort, effortLabels, type Effort } from '../../../../packages/shared/src/effort.js';
import { gameIds } from '../../../../packages/core/src/registry.js';

export function HumanSetup() {
  const games = useData<GameInfo[]>('/games');
  const people = useData<Participant[]>('/participants');
  const [params] = useSearchParams();
  const requested = params.get('game') as HumanMatchInput['game'];
  const [game, setGame] = useState<HumanMatchInput['game']>(gameIds.includes(requested) ? requested : 'chess');
  const [opponentId, setOpponent] = useState(params.get('opponent') ?? '');
  const [effort,setEffort]=useState<Effort>(autoEffort);
  const [autoStart,setAutoStart]=useState(true);
  const [consent,setConsent]=useState(false);
  const [agreedDraw,setAgreedDraw]=useState(false);
  const [manualRelay,setManualRelay]=useState(false);
  const {desktopEnabled,apiProviders,runs,maxConcurrent}=useDesktop();
  const [query, setQuery] = useState('');
  const [name, setName] = useState('Вы');
  const [side, setSide] = useState<'0'|'1'|'random'>('random');
  const [bestOf, setBestOf] = useState<1|3|5>(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const navigate = useNavigate();
  const available = (people.data ?? []).filter(p => p.active && !p.demo && p.participantType !== 'human');
  const selected = available.find(p => p.id === opponentId);
  const privateGame = requiresAutomaticOpponent(game);
  const filtered = available.filter(p => p.id === opponentId || [p.displayName,p.model,p.platform].join(' ').toLowerCase().includes(query.toLowerCase()));
  const info = games.data?.find(g => g.id === game);
  const profile=apiProfile(selected);
  const connected=!!selected&&(profile?apiProviders.includes(profile.provider):!!selected.desktopModelId&&desktopEnabled);
  const activeRuns=runs.filter(r=>!['paused','completed'].includes(r.phase)).length;
  const startAuto=autoStart&&connected&&activeRuns<maxConcurrent;
  const relayRequired=privateGame&&!!selected&&!automaticProfile(selected);
  const allowRelay=relayRequired&&manualRelay;
  const selectedEffort=fixedEffort(selected)??effort;
  return <>
    <Head kicker="ЛИЧНАЯ ДУЭЛЬ" title="Играть против ИИ" description="Выберите любую зарегистрированную модель, игру и сторону. Личные матчи не влияют на Elo моделей."/>
    <ErrorNotice>{error || games.error || people.error}</ErrorNotice>
    <form className="panel form" onSubmit={async e => {
      e.preventDefault(); if (!selected || !info || busy || (relayRequired&&!allowRelay) || (startAuto&&profile&&!consent)) return;
      setBusy(true); setError('');
      try {
        const match = await post<Match>('/matches/human', {game, opponentId, name, side: side === 'random' ? side : Number(side), bestOf, effort:selectedEffort, manualRelay:allowRelay, gameConfig:game==='chess'?{agreedDraw}:{}});
        let autoError='';
        if(startAuto) { try{await post('/matches/'+match.id+'/auto/start',{parallel:activeRuns>0,apiConsent:profile?true:undefined});}catch(err){autoError=(err as Error).message;} }
        navigate('/matches/' + match.id,{state:{autoError}});
      } catch (err) { setError((err as Error).message); } finally {setBusy(false);}
    }}>
      <div className="form-grid">
        <label>Ваше имя<input required maxLength={80} value={name} onChange={e=>setName(e.target.value)}/></label>
        <label>Игра<select value={game} onChange={e=>{setGame(e.target.value as HumanMatchInput['game']);setManualRelay(false);}}>{games.data?.map(g=><option key={g.id} value={g.id}>{g.title}</option>)}</select></label>
        <label>Сторона<select value={side} onChange={e=>setSide(e.target.value as typeof side)}><option value="random">Случайная</option><option value="0">{info?.sides[0] ?? 'Первая'}</option><option value="1">{info?.sides[1] ?? 'Вторая'}</option></select></label>
        <label>Серия<select value={bestOf} onChange={e=>setBestOf(Number(e.target.value) as typeof bestOf)}>{[1,3,5].map(n=><option key={n} value={n}>BO{n}</option>)}</select></label>
        <label>Поиск модели<input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Название модели"/></label>
        <label>Соперник<select required value={opponentId} onChange={e=>{setOpponent(e.target.value);setManualRelay(false);}}><option value="">Выберите модель</option>{filtered.map(p=><option key={p.id} value={p.id}>{p.displayName} · {p.platform || p.provider}{fixedEffort(p) ? ' · '+formatEffort(fixedEffort(p)!) : ''}</option>)}</select></label>
        {selected && <label>Effort<select value={selectedEffort.level} disabled={!!fixedEffort(selected)} onChange={e=>setEffort({level:e.target.value as Effort['level']})}>{Object.entries(effortLabels).filter(([level])=>level!=='custom'||selectedEffort.level==='custom').map(([level,label])=><option key={level} value={level}>{label}</option>)}</select></label>}
        {game==='chess' && <label className="check-label"><input type="checkbox" checked={agreedDraw} onChange={e=>setAgreedDraw(e.target.checked)}/>Разрешить предложение ничьей</label>}
      </div>
      {connected && <label className="check-label"><input type="checkbox" checked={autoStart} onChange={e=>setAutoStart(e.target.checked)}/>Автоматически начать игру модели</label>}
      {startAuto&&profile&&<label className="check-label"><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/>Разрешаю запросы через API с отдельным биллингом</label>}
      {privateGame && <p>Для честной игры со скрытой информацией используйте API или Arena Desktop.</p>}
      {relayRequired && <label className="check-label"><input type="checkbox" checked={manualRelay} onChange={e=>setManualRelay(e.target.checked)}/>Разрешаю ручную передачу закрытого пакета модели. Я могу увидеть карты, кодовые подсказки или другие закрытые сведения соперника; такой матч не подтверждает честное сравнение.</label>}
      {selected && <p>{automaticProfile(selected) ? (startAuto?'Соперник будет подключён при старте и станет ждать ваши действия.':'Включите автоигру в матч-центре после настройки подключения или освобождения слота.') : 'Ход модели можно получить в её чате через ручной обмен.'}</p>}
      {people.loading && <Loading/>}
      <button className="button primary" disabled={!selected || !info || busy || (relayRequired&&!allowRelay) || (startAuto&&!!profile&&!consent)}>{busy?'Создание…':'Начать игру'}</button>
    </form>
  </>;
}

const labels: Record<string,string> = {move:'Ход',place:'Поставить',drop:'Сбросить',fire:'Выстрел',attack:'Атаковать',defend:'Защититься',fold:'Пас',call:'Колл',check:'Чек',resign:'Сдаться',pass:'Пропустить',guess:'Угадать',take:'Взять',choose:'Выбрать',answer:'Ответить',solve:'Отправить решение'};
export function actionLabel(raw: unknown, board?:Record<string,unknown>) {
  if (!raw || typeof raw !== 'object') return String(raw);
  const a = raw as Record<string,unknown>;
  if(a.type==='answer' && Array.isArray(board?.options))return String(board.options[Number(a.index)]??a.index);
  if(a.type==='choose' && typeof a.gesture==='string')return ({rock:'Камень',paper:'Бумага',scissors:'Ножницы'} as Record<string,string>)[a.gesture]??a.gesture;
  if(a.type==='move' && typeof a.direction==='string')return ({up:'↑ Вверх',down:'↓ Вниз',left:'← Влево',right:'→ Вправо'} as Record<string,string>)[a.direction]??a.direction;
  if(a.type==='move' && a.from!==undefined&&a.to!==undefined)return String(a.from)+' → '+String(a.to)+(a.arrow!==undefined?' · стрела '+a.arrow:a.promotion?' · '+a.promotion:a.promote===true?' · превратить':'');
  if(a.type==='move'&&Array.isArray(a.path))return a.path.join(' → ');
  return [labels[String(a.type)] ?? String(a.type), ...Object.entries(a).filter(([k,v])=>k!=='type' && v!==null).map(([k,v])=>k+': '+(typeof v==='object'?JSON.stringify(v):String(v)))].join(' · ');
}

export function HumanTurn({match,reload,selected,onSelect}:{match:Match;reload:()=>void;selected?:unknown;onSelect:(action:unknown)=>void}) {
  const human = match.humanPlay!;
  const decision = human.decision!;
  const legal = human.legal!;
  const choices = legal.choices ?? [];
  const [rawDraft,setRawDraft] = useState('');
  const draft=selected===undefined?'':JSON.stringify(selected);
  const board=match.session?.board??{};
  const [filter,setFilter] = useState('');
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const pending = useRef<{raw:string;id:string}|null>(null);
  const lock=useRef(false);
  async function send(action:unknown) {
    if(lock.current) return;
    if(!action || typeof action!=='object' || Array.isArray(action)){setError('Выберите действие.');return;}
    const raw=JSON.stringify(action);
    if(pending.current?.raw!==raw) pending.current={raw,id:crypto.randomUUID()};
    lock.current=true;setBusy(true);setError('');
    try {
      await post('/decisions/'+decision.id+'/human-action',{clientRequestId:pending.current.id,matchId:match.id,expectedRevision:decision.revision,action});
      pending.current=null;onSelect(undefined);reload();
    } catch(err){const code=(err as {data?:{code?:string}}).data?.code;setError(code==='ILLEGAL_ACTION'?'Ход запрещён текущей позицией.':code==='SCHEMA_ERROR'?'Проверьте параметры действия.':(err as Error).message);reload();}
    finally{lock.current=false;setBusy(false);}
  }
  const [cardFilter,setCardFilter]=useState('');
  const matching=choices.filter(a=>actionLabel(a,board).toLowerCase().includes(filter.toLowerCase())&&(!cardFilter||(a&&typeof a==='object'&&Object.values(a).includes(cardFilter))));
  const visible=matching.slice(0,100);
  const hand = human.privateState?.hand;
  return <section className="panel form">
    <h2>Ваш ход · {match.session?.sides[human.seat]}</h2>
    <p>Выберите действие и подтвердите ход. Недопустимый ввод не расходует попытки.</p>
    {Array.isArray(hand) && <div className="card-row">{hand.map((c,i)=>match.session?.game==='durak'?<button className={'human-card '+(cardFilter===c?'human-selected':'')} type="button" aria-label={'Выбрать карту '+String(c)} key={i} disabled={busy} onClick={()=>{const card=String(c);setCardFilter(old=>old===card?'':card);const actions=choices.filter(a=>a&&typeof a==='object'&&Object.values(a).includes(card));if(actions.length===1)onSelect(actions[0]);}}><Card code={String(c)}/></button>:<Card key={i} code={String(c)}/>)}</div>}
    {cardFilter&&<button type="button" className="button secondary" onClick={()=>setCardFilter('')}>Все действия</button>}
    {human.privateState && <details><summary>Ваши закрытые данные</summary><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{JSON.stringify(human.privateState,null,2)}</pre></details>}
    {choices.length>0 && <>
      {choices.length>12 && <input aria-label="Поиск хода" placeholder="Поиск хода" value={filter} onChange={e=>setFilter(e.target.value)}/>}
      <div className="human-choices">{visible.map((a,i)=><button type="button" className={'button '+(draft===JSON.stringify(a)?'primary':'secondary')} key={i} disabled={busy} onClick={()=>onSelect(a)}>{actionLabel(a,board)}</button>)}</div>
      {matching.length>visible.length&&<small>Показано {visible.length} из {matching.length}. Выберите клетку на поле или уточните поиск.</small>}
    </>}
    {legal.bounds && match.session && <HumanForms game={match.session.game} board={board} bounds={legal.bounds} disabled={busy} select={onSelect}/>}
    {(!choices.length || legal.bounds) && <details><summary>Расширенный ввод (необязательно)</summary>
      <pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{JSON.stringify(legal.bounds ?? legal.schema,null,2)}</pre>
      <textarea aria-label="Действие JSON" rows={4} value={rawDraft} onChange={e=>setRawDraft(e.target.value)} placeholder={'{"type":"move"}'}/>
      <button type="button" className="button secondary" onClick={()=>{try{onSelect(JSON.parse(rawDraft));setError('');}catch{setError('Некорректный JSON действия.');}}}>Выбрать действие</button>
      <details><summary>Схема действия</summary><pre style={{whiteSpace:'pre-wrap'}}>{JSON.stringify(legal.schema,null,2)}</pre></details>
    </details>}
    {selected!==undefined&&<p role="status">Выбрано: {actionLabel(selected,board)}</p>}
    <button className="button primary" disabled={busy || !draft} onClick={()=>void send(selected)}>{busy?'Проверка…':'Сделать ход'}</button>
    <ErrorNotice>{error}</ErrorNotice>
    <details><summary>Правила игры</summary><p>{human.rules}</p></details>
  </section>;
}
