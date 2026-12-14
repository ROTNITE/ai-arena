import { useState, useRef } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { post, useData, type Match, type GameInfo } from '../api.js';
import { Head, ErrorNotice, Loading } from '../ui.js';
import type { Participant, HumanMatchInput } from '../../../../packages/shared/src/index.js';
import { requiresAutomaticOpponent } from '../../../../packages/shared/src/human-play.js';
import { apiProfile, automaticProfile, fixedEffort } from '../../../../packages/shared/src/chat-profiles.js';
import { autoEffort, effortLabels, formatEffort, type Effort } from '../../../../packages/shared/src/effort.js';
import { Card } from '../games/Board.js';
import { HumanForms } from '../games/HumanForms.js';
import { armVerificationSound, DesktopCatalogue, isAutoActive, useDesktop } from '../desktop.js';
import { modelMatches } from './Roster.js';
import { gameIds } from '../../../../packages/core/src/registry.js';
import { EngineCatalogue } from './EngineCatalogue.js';
import { engineProfile,engineSupports } from '../../../../packages/shared/src/engine-profiles.js';
import { ChessTimeSettings, presetChessControl } from '../games/ChessTime.js';
import { chessTimeControlSchema,type ChessTimeControl } from '../../../../packages/core/src/chess-clock.js';

type OpponentSource = 'desktop' | 'api' | 'manual' | 'engine';
const sourceOf = (person:Participant):OpponentSource => person.engineId?'engine':person.desktopModelId ? 'desktop' : apiProfile(person) ? 'api' : 'manual';
const sourceNames:Record<OpponentSource,string>={desktop:'Arena Desktop',api:'Официальный API',manual:'Веб-чат / вручную',engine:'Локальный движок'};

export function HumanSetup() {
  const games = useData<GameInfo[]>('/games');
  const people = useData<Participant[]>('/participants');
  const [params] = useSearchParams();
  const location=useLocation();
  const [chessControl,setChessControl]=useState<ChessTimeControl|undefined>(()=>{
    const restored=chessTimeControlSchema.safeParse((location.state as {chessControl?:unknown}|null)?.chessControl);
    return restored.success?restored.data:presetChessControl(params.get('chessTime'));
  });
  const requested = params.get('game') as HumanMatchInput['game'];
  const [game, setGame] = useState<HumanMatchInput['game']>(gameIds.includes(requested) ? requested : 'chess');
  const [opponentId, setOpponent] = useState(params.get('opponent') ?? '');
  const [sourceChoice,setSourceChoice]=useState<OpponentSource>();
  const [effort,setEffort]=useState<Effort>(autoEffort);
  const [autoStart,setAutoStart]=useState(true);
  const [fast,setFast]=useState(false);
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
  const available = (people.data ?? []).filter(p => p.active && !p.demo && p.participantType !== 'human'&&engineSupports(p,game));
  const counts={desktop:0,api:0,manual:0,engine:0};
  for(const person of available)counts[sourceOf(person)]++;
  const preselected = available.find(p => p.id === opponentId);
  const source:OpponentSource=sourceChoice ?? (preselected?sourceOf(preselected):(desktopEnabled||counts.desktop)?'desktop':(apiProviders.length&&counts.api)?'api':'manual');
  const selected=preselected&&sourceOf(preselected)===source?preselected:undefined;
  const privateGame = requiresAutomaticOpponent(game);
  const filtered = available.filter(p => sourceOf(p)===source&&(p.id===opponentId||modelMatches(p,query)))
    .sort((a,b)=>a.displayName.localeCompare(b.displayName,'ru')||(a.desktopModelId??a.chatProfileId??a.id).localeCompare(b.desktopModelId??b.chatProfileId??b.id));
  const info = games.data?.find(g => g.id === game);
  const profile=apiProfile(selected);
  const connected=!!selected&&(!!engineProfile(selected)||(profile?apiProviders.includes(profile.provider):!!selected.desktopModelId&&desktopEnabled));
  const activeRuns=runs.filter(isAutoActive).length;
  // A requested automatic duel must never silently become a manual duel.
  const startAuto=!!selected&&automaticProfile(selected)&&(autoStart||!!selected.engineId);
  const autoBlock=startAuto&&!connected?(selected?.desktopModelId?'Подключение Arena Desktop не настроено. Запустите AI Arena через scripts/windows-desktop.ps1 с портом клиента.':'Настройте ключ выбранного API-провайдера.')
    :startAuto&&activeRuns>=maxConcurrent?'Все слоты автоигры заняты. Остановите другой матч или дождитесь его завершения.':'';
  const relayRequired=privateGame&&!!selected&&!startAuto;
  const allowRelay=relayRequired&&manualRelay;
  const selectedEffort=fixedEffort(selected)??effort;
  const canStart=!!selected&&!!info&&!busy&&!autoBlock&&(!relayRequired||allowRelay)&&(!startAuto||!profile||consent);
  function chooseSource(value:OpponentSource) {
    setSourceChoice(value);setOpponent('');setQuery('');setManualRelay(false);setAutoStart(true);setConsent(false);
  }
  return <>
    <Head kicker="ЛИЧНАЯ ДУЭЛЬ" title="Играть против ИИ" description="Выберите модель, игру и сторону. Arena Desktop сам получает ходы соперника. Личные матчи не влияют на Elo."/>
    <ErrorNotice>{error || games.error || people.error}</ErrorNotice>
    <DesktopCatalogue onImport={()=>{setSourceChoice('desktop');setQuery('');setAutoStart(true);setManualRelay(false);people.refresh();}}/>
    {(game==='chess'||game==='draughts')&&<EngineCatalogue game={game} onImport={ids=>{setSourceChoice('engine');setOpponent(ids[0]);setQuery('');people.refresh();}}/>}
    <form className="panel form" onSubmit={async e => {
      e.preventDefault(); if (!canStart || !selected) return;
      if(startAuto)armVerificationSound();
      setBusy(true); setError('');
      try {
        const match = await post<Match>('/matches/human', {game, opponentId:selected.id, name, side: side === 'random' ? side : Number(side), bestOf, effort:selectedEffort, manualRelay:allowRelay, automatic:startAuto, gameConfig:game==='chess'?{agreedDraw,timeControl:chessControl}:{}});
        let autoError='';
        if(startAuto) { try{await post('/matches/'+match.id+'/auto/start',{profile:fast?'fast':'classic',parallel:activeRuns>0,apiConsent:profile?true:undefined});}catch(err){autoError='Автоигра не запустилась: '+(err as Error).message+' Матч сохранён; повторите запуск в матч-центре.';} }
        navigate('/matches/' + match.id,{state:{autoError}});
      } catch (err) { setError((err as Error).message); } finally {setBusy(false);}
    }}>
      <div className="human-source">
        <h2>Источник соперника</h2>
        <div className="human-source-options" role="group" aria-label="Источник соперника">
          {(['desktop','api','manual','engine'] as const).map(value=><button type="button" className={'button '+(source===value?'primary':'secondary')} aria-pressed={source===value} key={value} onClick={()=>chooseSource(value)} disabled={busy}>{sourceNames[value]} · {counts[value]}</button>)}
        </div>
        {source==='desktop'&&<small>Точные синхронизированные варианты Direct / Text. {desktopEnabled?'Локальный порт настроен; вход и доступность модели проверяются при синхронизации и запуске.':'Подключение не настроено; для автоигры используйте scripts/windows-desktop.ps1.'}</small>}
        {source==='api'&&<small>Автоматические ходы через настроенный API; запросы могут тарифицироваться отдельно.</small>}
        {source==='engine'&&<small>Выберите один из восьми уровней. Импортировать профили можно выше. Ходы выполняются локально.</small>}
        {source==='manual'&&<small>Ходы соперника переносятся из веб-чата вручную. Для автоматической игры выберите Arena Desktop или API.</small>}
        {!people.loading&&counts[source]===0&&<p role="status">{source==='desktop'?'Нет активных синхронизированных моделей. Нажмите «Синхронизировать модели» выше или проверьте архивные записи.':source==='api'?'Нет импортированных API-профилей.':'Нет активных ручных профилей.'} <Link to="/participants">Участники</Link></p>}
      </div>
      <div className="form-grid">
        <label>Ваше имя<input required maxLength={80} value={name} onChange={e=>setName(e.target.value)}/></label>
        <label>Игра<select value={game} onChange={e=>{setGame(e.target.value as HumanMatchInput['game']);setManualRelay(false);}}>{games.data?.map(g=><option key={g.id} value={g.id}>{g.title}</option>)}</select></label>
        <label>Сторона<select value={side} onChange={e=>setSide(e.target.value as typeof side)}><option value="random">Случайная</option><option value="0">{info?.sides[0] ?? 'Первая'}</option><option value="1">{info?.sides[1] ?? 'Вторая'}</option></select></label>
        <label>Серия<select value={bestOf} onChange={e=>setBestOf(Number(e.target.value) as typeof bestOf)}>{[1,3,5].map(n=><option key={n} value={n}>BO{n}</option>)}</select></label>
        <label>Поиск модели<input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Название, точный ID или Effort"/></label>
        <label>Соперник<select aria-label="Соперник" required value={selected?.id??''} onChange={e=>{setOpponent(e.target.value);setManualRelay(false);setConsent(false);setAutoStart(true);setEffort(autoEffort);}}><option value="">Выберите модель</option>{filtered.map(p=><option key={p.id} value={p.id}>{p.displayName} · {p.platform || p.provider}{fixedEffort(p) ? ' · '+formatEffort(fixedEffort(p)!) : ''}{p.desktopModelId?' · '+p.desktopModelId:''}</option>)}</select></label>
        {selected && !selected.engineId && <label>Effort<select aria-label="Effort" value={selectedEffort.level} disabled={!!fixedEffort(selected)} onChange={e=>setEffort({level:e.target.value as Effort['level']})}>{Object.entries(effortLabels).filter(([level])=>level!=='custom'||selectedEffort.level==='custom').map(([level,label])=><option key={level} value={level}>{label}</option>)}</select></label>}
        {game==='chess' && <label className="check-label"><input type="checkbox" checked={agreedDraw} onChange={e=>setAgreedDraw(e.target.checked)}/>Разрешить предложение ничьей</label>}
      </div>
      {game==='chess'&&<ChessTimeSettings control={chessControl} change={setChessControl}/>}
      {selected?.desktopModelId&&<small className="human-model-id">Точный ID Arena Desktop: <code>{selected.desktopModelId}</code></small>}
      {selected&&automaticProfile(selected)&&!selected.engineId&&<label className="check-label"><input type="checkbox" checked={autoStart} onChange={e=>{setAutoStart(e.target.checked);setManualRelay(false);setConsent(false);}}/>Автоматически начать игру модели</label>}
      {startAuto&&<label className="check-label"><input type="checkbox" checked={fast} onChange={e=>setFast(e.target.checked)}/>Оптимизированные пакеты автоигры</label>}
      {startAuto&&profile&&<label className="check-label"><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/>Разрешаю запросы через API с отдельным биллингом</label>}
      {autoBlock&&<ErrorNotice>{autoBlock}</ErrorNotice>}
      {privateGame && <p>Для честной игры со скрытой информацией используйте API или Arena Desktop.</p>}
      {relayRequired && <label className="check-label"><input type="checkbox" checked={manualRelay} onChange={e=>setManualRelay(e.target.checked)}/>Разрешаю ручную передачу закрытого пакета модели. Я могу увидеть карты, кодовые подсказки или другие закрытые сведения соперника; такой матч не подтверждает честное сравнение.</label>}
      {selected && <p>{startAuto?'Соперник автоматически отвечает на ваши ходы. Копировать запросы или ответы не требуется.': 'Ход модели можно получить в её чате через ручной обмен.'}</p>}
      {startAuto&&activeRuns>0&&activeRuns<maxConcurrent&&<small>Автоигра займёт второй свободный слот.</small>}
      {people.loading && <Loading/>}
      <button className="button primary" disabled={!canStart}>{busy?'Создание…':'Начать игру'}</button>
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
