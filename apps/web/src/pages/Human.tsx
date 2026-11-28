import { useState, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { post, useData, type Match, type GameInfo } from '../api.js';
import { Head, ErrorNotice, Loading } from '../ui.js';
import type { Participant, HumanMatchInput } from '../../../../packages/shared/src/index.js';
import { requiresAutomaticOpponent } from '../../../../packages/shared/src/human-play.js';
import { automaticProfile, fixedEffort } from '../../../../packages/shared/src/chat-profiles.js';
import { formatEffort } from '../../../../packages/shared/src/effort.js';
import { Card } from '../games/Board.js';

export function HumanSetup() {
  const games = useData<GameInfo[]>('/games');
  const people = useData<Participant[]>('/participants');
  const [params] = useSearchParams();
  const [game, setGame] = useState<HumanMatchInput['game']>((params.get('game') || 'chess') as HumanMatchInput['game']);
  const [opponentId, setOpponent] = useState('');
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
  return <>
    <Head kicker="ЛИЧНАЯ ДУЭЛЬ" title="Играть против ИИ" description="Выберите любую зарегистрированную модель, игру и сторону. Личные матчи не влияют на Elo моделей."/>
    <ErrorNotice>{error || games.error || people.error}</ErrorNotice>
    <form className="panel form" onSubmit={async e => {
      e.preventDefault(); if (!selected || !info || busy || (privateGame && !automaticProfile(selected))) return;
      setBusy(true); setError('');
      try {
        const match = await post<Match>('/matches/human', {game, opponentId, name, side: side === 'random' ? side : Number(side), bestOf});
        navigate('/matches/' + match.id);
      } catch (err) { setError((err as Error).message); } finally {setBusy(false);}
    }}>
      <div className="form-grid">
        <label>Ваше имя<input required maxLength={80} value={name} onChange={e=>setName(e.target.value)}/></label>
        <label>Игра<select value={game} onChange={e=>setGame(e.target.value as HumanMatchInput['game'])}>{games.data?.map(g=><option key={g.id} value={g.id}>{g.title}</option>)}</select></label>
        <label>Сторона<select value={side} onChange={e=>setSide(e.target.value as typeof side)}><option value="random">Случайная</option><option value="0">{info?.sides[0] ?? 'Первая'}</option><option value="1">{info?.sides[1] ?? 'Вторая'}</option></select></label>
        <label>Серия<select value={bestOf} onChange={e=>setBestOf(Number(e.target.value) as typeof bestOf)}>{[1,3,5].map(n=><option key={n} value={n}>BO{n}</option>)}</select></label>
        <label>Поиск модели<input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Название модели"/></label>
        <label>Соперник<select required value={opponentId} onChange={e=>setOpponent(e.target.value)}><option value="">Выберите модель</option>{filtered.map(p=><option key={p.id} value={p.id} disabled={privateGame && !automaticProfile(p)}>{p.displayName} · {p.platform || p.provider}{fixedEffort(p) ? ' · '+formatEffort(fixedEffort(p)!) : ''}</option>)}</select></label>
      </div>
      {privateGame && <p>Для скрытой информации требуется модель с API или Arena Desktop. Ручная передача раскрыла бы данные соперника.</p>}
      {selected && <p>{automaticProfile(selected) ? 'После создания включите автоигру в матч-центре. Модель будет ждать ваши действия.' : 'Ход модели можно получить в её чате через ручной обмен.'}</p>}
      {people.loading && <Loading/>}
      <button className="button primary" disabled={!selected || !info || busy || (privateGame && !automaticProfile(selected))}>{busy?'Создание…':'Начать игру'}</button>
    </form>
  </>;
}

const labels: Record<string,string> = {move:'Ход',place:'Поставить',drop:'Сбросить',fire:'Выстрел',attack:'Атаковать',defend:'Защититься',fold:'Пас',call:'Колл',check:'Чек',resign:'Сдаться',pass:'Пропустить',guess:'Угадать',take:'Взять',choose:'Выбрать',answer:'Ответить',solve:'Отправить решение'};
function actionLabel(raw: unknown) {
  if (!raw || typeof raw !== 'object') return JSON.stringify(raw);
  const a = raw as Record<string,unknown>;
  return [labels[String(a.type)] ?? String(a.type), ...Object.entries(a).filter(([k,v])=>k!=='type' && v!==null).map(([k,v])=>k+': '+(typeof v==='object'?JSON.stringify(v):String(v)))].join(' · ');
}

export function HumanTurn({match,reload}:{match:Match;reload:()=>void}) {
  const human = match.humanPlay!;
  const decision = human.decision!;
  const legal = human.legal!;
  const choices = legal.choices ?? [];
  const [draft,setDraft] = useState('');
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
      pending.current=null;reload();
    } catch(err){setError((err as Error).message);reload();}
    finally{lock.current=false;setBusy(false);}
  }
  const visible = choices.filter(a=>actionLabel(a).toLowerCase().includes(filter.toLowerCase()));
  const hand = human.privateState?.hand;
  return <section className="panel form">
    <h2>Ваш ход · {match.session?.sides[human.seat]}</h2>
    <p>Выберите действие и подтвердите ход. Недопустимый ввод не расходует попытки.</p>
    {Array.isArray(hand) && <div className="card-row">{hand.map((c,i)=><Card key={i} code={String(c)}/>)}</div>}
    {human.privateState && <details open={!Array.isArray(hand)}><summary>Ваши закрытые данные</summary><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{JSON.stringify(human.privateState,null,2)}</pre></details>}
    {choices.length>0 && <>
      {choices.length>12 && <input aria-label="Поиск хода" placeholder="Поиск хода" value={filter} onChange={e=>setFilter(e.target.value)}/>}
      <div className="button-row" style={{flexWrap:'wrap',maxHeight:280,overflowY:'auto'}}>{visible.map((a,i)=><button type="button" className={'button '+(draft===JSON.stringify(a)?'primary':'secondary')} key={i} disabled={busy} onClick={()=>setDraft(JSON.stringify(a))}>{actionLabel(a)}</button>)}</div>
    </>}
    {(!choices.length || legal.bounds) && <details open={!choices.length}><summary>Дополнительные действия</summary>
      <pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{JSON.stringify(legal.bounds ?? legal.schema,null,2)}</pre>
      <textarea aria-label="Действие JSON" rows={4} value={draft} onChange={e=>setDraft(e.target.value)} placeholder={'{"type":"move"}'}/>
      <details><summary>Схема действия</summary><pre style={{whiteSpace:'pre-wrap'}}>{JSON.stringify(legal.schema,null,2)}</pre></details>
    </details>}
    <button className="button primary" disabled={busy || !draft} onClick={()=>{try{void send(JSON.parse(draft));}catch{setError('Некорректный JSON действия.');}}}>{busy?'Проверка…':'Сделать ход'}</button>
    <ErrorNotice>{error}</ErrorNotice>
    <details><summary>Правила игры</summary><p>{human.rules}</p></details>
  </section>;
}
