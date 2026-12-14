import {useEffect,useMemo,useRef,useState} from 'react';
import {Link,useNavigate,useParams} from 'react-router-dom';
import {api,post,useData,download} from '../api.js';
import {Head,ErrorNotice,Loading} from '../ui.js';
import {DesktopCatalogue,useDesktop} from '../desktop.js';
import type {Participant} from '../../../../packages/shared/src/index.js';
import {apiProfile,fixedEffort} from '../../../../packages/shared/src/chat-profiles.js';
import {formatEffort,effortLabels} from '../../../../packages/shared/src/effort.js';
import {cubeFromBoard,cubeFacelets,cubeDifficulties,cubeModes,cubeBatchLimit,cubeElapsedMs,cubeReplayMoveCount,maxCubeParticipants,type CubeSettings,type CubeRace,type CubeStanding,type CubeLane,type CubeRound,type CubeEntrant,type CubeStartCooldown} from '../../../../packages/core/src/cube-race.js';
import {PALETTES,type Face} from '../../../../packages/core/src/cubic-engine.js';
import {CubeCanvas} from '../games/CubeCanvas.js';
import {BoardFocus} from '../games/BoardFocus.js';
import {recordCubeVideo,cubeStopwatch as stopwatch} from '../games/cube-recording.js';

type RaceView=CubeRace&{standings:CubeStanding[];startCooldowns?:CubeStartCooldown[]};
type RaceSummary=Pick<CubeRace,'id'|'title'|'status'|'format'|'createdAt'>&{entrantCount:number;roundCount:number};
const labels:Record<string,string>={draft:'Черновик',preparing:'Подготовка',running:'Гонка',completed:'Завершено',cancelled:'Отменено',interrupted:'Прервано',waiting:'Ожидание',solving:'Решает',solved:'Собран',dnf:'DNF',error:'Ошибка транспорта'};
const phases:Record<string,string>={queued:'Очередь отправки',connecting:'Проверка подключения',dispatching:'Отправка запроса',waiting:'Ожидание Arena Desktop / API',provider_wait:'Очередь / повтор внутри Desktop',reasoning:'Рассуждает',answering:'Генерирует ходы',checking:'Проверка судьёй',cooldown:'Пауза по лимиту',stopping:'Останавливаем запрос',done:'Завершил'};
const issueLabels:Record<string,string>={DESKTOP_RATE_LIMIT:'Лимит Arena Desktop',RATE_LIMIT:'Лимит API',TIME_LIMIT:'Истекло время сборки',REQUEST_TIMEOUT:'Дедлайн запроса',REQUEST_TIMEOUT_LIMIT:'Три запроса подряд без ответа',INVALID_REPLY:'Неверный формат или ход',STOP_UNCONFIRMED:'Остановка не подтверждена',CUBE_CONNECT_TIMEOUT:'Нет подключения',DESKTOP_PACING_TIMEOUT:'Desktop не закончил свою очередь или повтор',DESKTOP_BUSY:'Чат ещё занят',DESKTOP_CONTEXT:'Обновлён контекст чата',MOVE_OR_REQUEST_LIMIT:'Исчерпан бюджет ходов или запросов'};
const scopeLabels:Record<string,string>={daily:'дневной',model:'модели',modality:'текстовых запросов',account:'аккаунта',unknown:'область неизвестна'};
const active=(race?:Pick<CubeRace,'status'>)=>race?.status==='preparing'||race?.status==='running';
const seconds=(ms:number|null|undefined)=>ms===null||ms===undefined?'—':(ms/1000).toFixed(2)+' с';
const localTime=(until:number)=>new Date(until).toLocaleString();
const countdown=(until:number,now:number)=>{const s=Math.max(0,Math.ceil((until-now)/1000));return Math.floor(s/60)+' мин '+s%60+' с'};

export function CubeRacesPage(){
 const people=useData<Participant[]>('/participants'),history=useData<RaceSummary[]>('/cube-races');
 const [count,setCount]=useState(4),[ids,setIds]=useState<string[]>([]),[format,setFormat]=useState<'ao5'|'single'>('single');
 const [settings,setSettings]=useState<CubeSettings>({difficulty:2,mode:'step',requestSeconds:25,parallel:2,pacingMs:3000});
 const [title,setTitle]=useState('Cube Open'),[limit,setLimit]=useState(120),[seed,setSeed]=useState(''),[query,setQuery]=useState('');
 const [effortFilter,setEffortFilter]=useState('all');
 const [error,setError]=useState(''),[busy,setBusy]=useState(false),navigate=useNavigate();
 const {desktopEnabled,apiProviders}=useDesktop();
 const available=(people.data??[]).filter(p=>p.active&&!p.demo&&!p.engineId&&p.participantType==='fixed_model'&&(!!p.desktopModelId||!!apiProfile(p)));
 const eligible=new Set(available.map(p=>p.id));
 const solo=count===1;
 const selection=ids.filter(id=>eligible.has(id)),canCreate=selection.length===count&&title.trim()&&(solo||Number.isInteger(limit)&&limit>=15&&limit<=600)&&!busy;
 const polling=history.data?.some(active)??false;
 useEffect(()=>{if(!polling)return;const t=window.setInterval(history.refresh,2000);return()=>clearInterval(t)},[polling,history.refresh]);
 return <>
 <Head kicker="SPEEDCUBING · 3×3×3" title="Кубик Рубика" description="Независимая сборка одинакового кубика: соревнование на скорость, короткие серии или минимум ходов."/>
 <ErrorNotice>{error||people.error||history.error}</ErrorNotice>
 <DesktopCatalogue onImport={()=>people.refresh()}/>
 <form className="panel form cube-setup" onSubmit={async e=>{e.preventDefault();if(!canCreate)return;setBusy(true);setError('');try{const race=await post<RaceView>('/cube-races',{title:title.trim(),participantIds:selection,format:solo?'single':format,limitSeconds:solo?null:limit,seed:seed.trim()||undefined,settings:{...settings,mode:solo?'solo':settings.mode==='solo'?'step':settings.mode,parallel:Math.min(count,settings.parallel)}});navigate('/cube-races/'+race.id)}catch(e){setError((e as Error).message)}finally{setBusy(false)}}}>
  <h2>{solo?'Одиночная сборка':'Новая гонка'}</h2>
  <div className="form-grid">
   <label>Название<input required maxLength={120} value={title} onChange={e=>setTitle(e.target.value)}/></label>
   <label>Участников одновременно<select aria-label="Участников одновременно" value={count} onChange={e=>{const n=Number(e.target.value);setCount(n);setSettings(old=>({...old,mode:n===1?'solo':old.mode==='solo'?'step':old.mode,parallel:Math.min(n,old.parallel)}));if(n===1)setFormat('single');setIds(old=>old.slice(0,n))}}>{Array.from({length:maxCubeParticipants},(_,i)=>i+1).map(n=><option key={n} value={n}>{n===1?'1 — одиночная сборка':n}</option>)}</select></label>
   <label>Дисциплина<select aria-label="Дисциплина" disabled={solo} value={solo?'solo':settings.mode} onChange={e=>{const mode=e.target.value as CubeSettings['mode'];setSettings(old=>({...old,mode}));if(mode==='fewest')setFormat('single')}}>{Object.entries(cubeModes).filter(([key])=>solo?key==='solo':key!=='solo').map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
   <label>Сложность<select aria-label="Сложность кубика" value={settings.difficulty} onChange={e=>setSettings(old=>({...old,difficulty:Number(e.target.value)}))}>{cubeDifficulties.map((d,i)=><option key={i+1} value={i+1}>{i+1}/8 {d.label} · {d.turns} поворотов</option>)}</select></label>
   <label>Формат<select aria-label="Формат" disabled={solo||settings.mode==='fewest'} value={solo?'single':format} onChange={e=>setFormat(e.target.value as typeof format)}><option value="ao5">Average of 5 — пять сборок</option><option value="single">Single — одна сборка</option></select></label>
   {!solo&&<><label>Активное время сборки, с<input required type="number" min={15} max={600} step={1} value={limit} onChange={e=>setLimit(Number(e.target.value))}/></label>
   <label>Дедлайн одного запроса<select aria-label="Дедлайн одного запроса" value={settings.requestSeconds} onChange={e=>setSettings(old=>({...old,requestSeconds:Number(e.target.value)}))}>{[5,10,15,25,40,60,90,120].map(n=><option key={n} value={n}>{n} с</option>)}</select></label>
   <label>Параллельных запросов<select aria-label="Параллельных запросов" value={Math.min(count,settings.parallel)} onChange={e=>setSettings(old=>({...old,parallel:Number(e.target.value)}))}>{Array.from({length:count},(_,i)=>i+1).map(n=><option key={n} value={n}>{n}</option>)}</select></label></>}
   <label>Интервал отправки Desktop<select aria-label="Интервал отправки Desktop" value={settings.pacingMs} onChange={e=>setSettings(old=>({...old,pacingMs:Number(e.target.value)}))}>{[500,1000,1500,2000,3000,5000,6000].map(n=><option key={n} value={n}>{n/1000} с</option>)}</select></label>
   <label>Seed (необязательно)<input value={seed} maxLength={128} onChange={e=>setSeed(e.target.value)} placeholder="Случайный, если пусто"/></label>
   <label>Режим рассуждения (фильтр)<select aria-label="Режим рассуждения" value={effortFilter} onChange={e=>setEffortFilter(e.target.value)}><option value="all">Все режимы</option><option value="fast">Быстрые · Instant / Low</option>{Object.entries(effortLabels).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
   <label>Поиск моделей<input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Имя или ID"/></label>
  </div>
  <h3>Состав · {selection.length}/{count}</h3>
  <div className="cube-roster">{available.filter(p=>ids.includes(p.id)||((effortFilter==='all'||(effortFilter==='fast'?['instant','low'].includes(fixedEffort(p)?.level??''):fixedEffort(p)?.level===effortFilter))&&[p.displayName,p.model,p.desktopModelId,p.chatProfileId].join(' ').toLowerCase().includes(query.toLowerCase()))).map(p=>{
   const checked=selection.includes(p.id),profile=apiProfile(p),effort=fixedEffort(p);
   const ready=p.desktopModelId?desktopEnabled:!!profile&&apiProviders.includes(profile.provider);
   return <label key={p.id} className={'cube-roster-item'+(checked?' chosen':'')}><input type="checkbox" checked={checked} disabled={!checked&&selection.length>=count} onChange={e=>setIds(old=>e.target.checked?[...old,p.id]:old.filter(id=>id!==p.id))}/><span><strong>{p.displayName}{effort?' · '+formatEffort(effort):''}</strong><small>{p.desktopModelId?'Arena Desktop':'API'}{!ready?' · подключение не настроено':''}</small></span></label>
  })}</div>
  {!available.length&&<p>Импортируйте модели Arena Desktop или API в разделе <Link to="/participants">Участники</Link>. Ручной ввод и локальные движки не допускаются.</p>}
  {solo?<small>Без суммарных ограничений времени, ходов и запросов. Запись начинается при старте сборки и сохраняет время каждого принятого пакета, включая ожидание. Остановка доступна в любой момент; при проблеме подключения сборку можно продолжить с той же позиции. Технические ограничения провайдера сохраняются.</small>:<><small>{cubeDifficulties[settings.difficulty-1].turns} поворотов по общему сиду · до {cubeBatchLimit(settings.mode)} ходов за ответ. Дедлайн останавливает зависший запрос; после подтверждённой остановки возможен короткий повтор. Локальная очередь и ожидание снятия лимита не расходуют активное время, а ожидание самого ответа расходует. Для Arena Desktop рекомендуем 2 параллельных запроса и интервал 3 с (обычный встроенный pacing). Для быстрых ходов выбирайте Instant / Low, если такие варианты доступны; настройки Effort моделей не меняются автоматически.</small>
  <small>{settings.mode==='fewest'?'Побеждает минимальное число действительно применённых ходов; при равенстве место общее.':format==='ao5'?'Ao5: отбросить лучший и худший результат; два DNF дают DNF в среднем.':'Single: выигрывает минимальное проверенное активное время.'} Цифровой формат, не официальный WCA. Число поворотов перемешивания не равно гарантированной минимальной длине решения.</small></>}
  <button className="button primary" disabled={!canCreate}>{busy?'Создание…':solo?'Создать сборку':'Создать гонку'}</button>
 </form>
 <section className="panel cube-history"><h2>История гонок</h2>{history.loading&&!history.data?<Loading/>:!history.data?.length?<p>Гонок пока нет.</p>:<div className="cube-history-list">{history.data.map(r=><Link key={r.id} to={'/cube-races/'+r.id}><strong>{r.title}</strong><span>{labels[r.status]} · {r.entrantCount} модели · {r.format==='ao5'?'Ao5':'Single'} · {r.roundCount} сборок</span></Link>)}</div>}</section>
 </>;
}

const faces:Face[]=['U','L','F','R','B','D'];
function CubeNet({lane,initial,at}:{lane:CubeLane;initial:CubeRound['initial'];at:number|null}){
 const board=useMemo(()=>{if(at===null)return lane.board;const cube=cubeFromBoard(initial);for(const move of lane.moves.slice(0,at))cube.apply(move);return cube.cubies},[lane.board,lane.moves,initial,at]);
 const net=cubeFacelets(cubeFromBoard(board));
 return <div className="cube-net" aria-label="Развёртка всех шести граней">{faces.map(face=><div className={'cube-net-face cube-face-'+face} key={face} aria-label={face+': '+net[face]}>{[...net[face]].map((c,i)=><i key={i} style={{background:PALETTES.classic[c as Face]}}/>)}</div>)}</div>
}
function LaneCard({lane,entrant,round,now,limit,stop}:{lane:CubeLane;entrant:CubeEntrant;round:CubeRound;now:number;limit:number|null;stop?:()=>void}){
 const [at,setAt]=useState<number|null>(null),[replay,setReplay]=useState<number|null>(null),[playFrom,setPlayFrom]=useState<number|null>(null);
 const [showTime,setShowTime]=useState(true),[showPosition,setShowPosition]=useState(true);
 const video=useRef<AbortController|null>(null),[videoProgress,setVideoProgress]=useState<number|null>(null),[videoError,setVideoError]=useState('');
 useEffect(()=>()=>video.current?.abort(),[]);
 const solo=limit===null,live=lane.status==='solving',duration=cubeElapsedMs(lane,now);
 const replayDuration=lane.elapsedMs??0,timeline=lane.timeline,playing=playFrom!==null;
 useEffect(()=>{
  if(playFrom===null||live)return;
  let frame=0;const begin=performance.now(),offset=playFrom;
  const tick=(t:number)=>{const value=Math.min(replayDuration,offset+t-begin);setReplay(value);if(value>=replayDuration){setPlayFrom(null);return}frame=requestAnimationFrame(tick)};
  frame=requestAnimationFrame(tick);return()=>cancelAnimationFrame(frame);
 },[playFrom,live,replayDuration]);
 useEffect(()=>{if(live){video.current?.abort();setPlayFrom(null);setReplay(null);setAt(null)}},[live]);
 const replayTime=live?null:replay,position=live?null:replayTime===null?at:cubeReplayMoveCount(timeline??[],replayTime);
 const shown=useMemo(()=>position===null?lane.moves:lane.moves.slice(0,position),[lane.moves,position]);
 const shownProgress=useMemo(()=>{if(position===null)return lane.progress;const cube=cubeFromBoard(round.initial);for(const move of shown)cube.apply(move);return cube.progress()},[position,lane.progress,round.initial,shown]);
 const elapsed=solo?(replayTime??duration):live?(lane.activeMs!==undefined?Math.min((limit??0)*1000,lane.activeMs+(lane.activeSince?Math.max(0,now-lane.activeSince):0)):Math.min((limit??0)*1000,Math.max(0,now-(round.startedAt??now)))):lane.timeMs??lane.activeMs;
 const clock=solo?stopwatch(elapsed??0):seconds(elapsed);
 const status=live&&lane.phase?phases[lane.phase]??labels[lane.status]:labels[lane.status];
 const retry=lane.retryAt&&lane.retryAt>now?Math.ceil((lane.retryAt-now)/1000):0;
 const reset=()=>{setPlayFrom(null);setReplay(null);setAt(null)};
 const toggleReplay=()=>{if(playing){setPlayFrom(null);return}const offset=replay===null||replay>=replayDuration?0:replay;setAt(null);setReplay(offset);setPlayFrom(offset)};
 const playback=solo&&!live&&timeline!==undefined&&replayDuration>0;
 async function exportVideo(){
  if(video.current||!playback)return;
  const controller=new AbortController();video.current=controller;setVideoProgress(0);setVideoError('');setPlayFrom(null);
  try{const blob=await recordCubeVideo({lane,round,name:entrant.displayName,showTime,showPosition,signal:controller.signal,progress:setVideoProgress});if(blob&&!controller.signal.aborted)download('cube-'+entrant.displayName.replace(/[^a-zA-Z0-9_-]/g,'-')+'-'+Date.now()+'.webm',blob,'video/webm');}
  catch(e){if(!controller.signal.aborted)setVideoError((e as Error).message)}finally{video.current=null;setVideoProgress(null)}
 }
 return <article className={'panel cube-lane lane-'+lane.status+(solo?' cube-solo-lane':'')}>
  <div className="cube-lane-heading"><div><strong style={{color:entrant.color||undefined}}>{entrant.displayName}</strong><small>{status}{retry?' · '+retry+' с':''}{lane.errorCode?' · '+(issueLabels[lane.errorCode]??lane.errorCode):''}</small></div><strong className="cube-clock">{lane.status==='dnf'?'DNF':clock}</strong></div>
  <BoardFocus><div className={'cube-render'+(!showPosition?' cube-hide-position':'')}>
   <div className="cube-focus-hud"><strong>{entrant.displayName}</strong>{showTime&&<strong className="cube-focus-clock" aria-label="Время сборки">{clock}</strong>}{showPosition&&<span aria-label="Позиция кубика">{shownProgress}/54 · {shown.length} ходов</span>}</div>
   <CubeCanvas initial={round.initial} moves={shown} label={'3D кубик '+entrant.displayName} immediate={replayTime!==null}/>
   <CubeNet lane={lane} initial={round.initial} at={position}/>
   <div className="cube-focus-controls"><button type="button" className="button secondary" onClick={()=>setShowTime(v=>!v)}>{showTime?'Скрыть время':'Показать время'}</button><button type="button" className="button secondary" onClick={()=>setShowPosition(v=>!v)}>{showPosition?'Скрыть позицию':'Показать позицию'}</button>{live&&stop&&<button type="button" className="button secondary" onClick={stop}>Остановить сборку</button>}{playback&&<button type="button" className="button secondary" onClick={toggleReplay}>{playing?'Пауза записи':'Воспроизвести запись 1×'}</button>}</div>
  </div></BoardFocus>
  <div className="cube-lane-stats"><span>{lane.progress}/54 наклеек по центрам</span><span>{lane.moves.length} ходов · {lane.requests} запросов</span></div>
  {solo&&<small>Запись: {stopwatch(duration)} · активное время {seconds((lane.activeMs??0)+(lane.activeSince!==undefined?Math.max(0,now-lane.activeSince):0))}</small>}
  {(lane.rateRetries||lane.rateScope||lane.timeouts||lane.invalidReplies||lane.lastIssue)?<small className="cube-lane-diagnostic">Лимиты: {lane.rateRetries??0}{lane.rateScope?' ('+(scopeLabels[lane.rateScope]??lane.rateScope)+')':''} · таймауты: {lane.timeouts??0} · ошибки: {lane.invalidReplies}{lane.lastIssue?' · '+(issueLabels[lane.lastIssue]??lane.lastIssue):''}{lane.rateOrigin==='cached'?' · сохранённый лимит, без новой отправки':''}{lane.status==='error'&&lane.rateUntil?' · не ранее '+localTime(lane.rateUntil):''}</small>:null}
  <progress max={54} value={lane.progress} aria-label="Наклейки совпадают с центрами"/>
  {playback&&<div className="cube-recording"><strong>Запись в реальном времени · {stopwatch(replayDuration)}</strong><small>Сохраняет паузы между ответами и всю длительность попытки. При продолжении остановленной сборки время простоя вне попытки не учитывается.</small><label>Время записи: {stopwatch(replay??replayDuration)}<input aria-label="Время записи" type="range" min={0} max={replayDuration} step={1} value={replay??replayDuration} onChange={e=>{setPlayFrom(null);setAt(null);setReplay(Number(e.target.value))}}/></label><div className="cube-recording-actions"><button type="button" className="button secondary" onClick={toggleReplay}>{playing?'Пауза':'Воспроизвести запись 1×'}</button><button type="button" className="button secondary" onClick={reset}>К итоговой позиции</button>{videoProgress===null?<button type="button" className="button secondary" onClick={()=>void exportVideo()}>Экспорт WebM 1×</button>:<button type="button" className="button secondary" onClick={()=>video.current?.abort()}>Отменить экспорт · {videoProgress}%</button>}</div><div className="cube-recording-actions"><button type="button" className="button secondary" onClick={()=>setShowTime(v=>!v)}>{showTime?'Скрыть время в записи':'Показать время в записи'}</button><button type="button" className="button secondary" onClick={()=>setShowPosition(v=>!v)}>{showPosition?'Скрыть позицию в записи':'Показать позицию в записи'}</button></div><small>WebM 1920×1080, 30 FPS: создаётся в браузере с полной длительностью записи, без ускорения. Оставьте вкладку открытой. Длинный экспорт требует свободной памяти и места на диске.</small>{videoError&&<small role="alert">{videoError}</small>}</div>}
  {!live&&lane.moves.length>0&&<label>Повтор ходов: {position??lane.moves.length}/{lane.moves.length}<input aria-label={'Повтор '+entrant.displayName} type="range" min={0} max={lane.moves.length} value={position??lane.moves.length} onChange={e=>{setPlayFrom(null);setReplay(null);setAt(Number(e.target.value))}}/>{!playback&&<button type="button" className="button secondary" onClick={reset}>К итоговой позиции</button>}</label>}
 </article>
}
export function CubeRacePage(){
 const {id}=useParams();const path='/cube-races/'+id;
 const data=useData<RaceView>(path),race=data.data;
 const [error,setError]=useState(''),[busy,setBusy]=useState(false),[consent,setConsent]=useState(false),[roundIndex,setRoundIndex]=useState<number|null>(null),[now,setNow]=useState(Date.now());
 const isActive=active(race),isDraft=race?.status==='draft';
 const canResume=race?.settings?.mode==='solo'&&['cancelled','interrupted'].includes(race.status)&&race.rounds[0]?.lanes[0]?.status!=='solved';
 useEffect(()=>{if(!isActive)return;const poll=window.setInterval(data.refresh,650),clock=window.setInterval(()=>setNow(Date.now()),100);return()=>{clearInterval(poll);clearInterval(clock)}},[isActive,data.refresh]);
 useEffect(()=>{if(!isDraft&&!canResume)return;const poll=window.setInterval(data.refresh,5000),clock=window.setInterval(()=>setNow(Date.now()),1000);return()=>{clearInterval(poll);clearInterval(clock)}},[isDraft,canResume,data.refresh]);
 if(!race)return data.error?<ErrorNotice>{data.error}</ErrorNotice>:<Loading/>;
 const round=race.rounds.find(r=>r.index===roundIndex)??race.rounds.at(-1);
 const requiresApi=race.entrants.some(e=>!e.modelId&&!!e.profileId);
 const fewest=race.settings?.mode==='fewest',solo=race.settings?.mode==='solo';
 const cooldowns=(race.startCooldowns??[]).filter(c=>c.until>now),allBlocked=cooldowns.length===race.entrants.length;
 const neverSent=race.status==='interrupted'&&race.errorCode==='DESKTOP_RATE_LIMIT'&&race.rounds.length>0&&race.rounds.every(r=>r.lanes.every(l=>l.requests===0&&l.errorCode==='DESKTOP_RATE_LIMIT'));
 const cachedUntil=Math.max(0,...race.rounds.flatMap(r=>r.lanes.map(l=>l.rateUntil??0)));
 async function command(action:'start'|'stop'|'check-limits'){setBusy(true);setError('');try{data.setData(await post<RaceView>(path+'/'+action,action==='start'?{apiConsent:consent}:undefined));data.refresh()}catch(e){setError((e as Error).message);data.refresh()}finally{setBusy(false)}}
 return <>
 <Head kicker={"CUBE ARENA · "+(solo?'SOLO · UNLIMITED':race.format==='ao5'?'AVERAGE OF 5':'SINGLE')} title={race.title} description={(solo?'1 модель · без лимитов · ':race.entrants.length+' участников · '+race.limitSeconds+' с на сборку · ')+(race.settings?cubeModes[race.settings.mode]+' · '+cubeDifficulties[race.settings.difficulty-1].turns+' поворотов · ':'')+labels[race.status]} actions={<Link className="button secondary" to="/cube-races">Все гонки</Link>}/>
 <ErrorNotice>{error||data.error||(neverSent?'Запуск был заблокирован сохранённым лимитом Arena Desktop. Ни одного запроса не отправлено.'+(cachedUntil?' Разрешённая повторная отправка не ранее '+localTime(cachedUntil)+'.':'')+' Это не новый ответ провайдера.':race.errorCode?(isActive?'Часть участников недоступна ('+race.errorCode+'). Остальные могут продолжать. ':race.status==='cancelled'?'Гонка остановлена. ':'Гонка прервана: '+race.errorCode+'. ')+(isActive?'':'Результаты сохранены, итоговый рейтинг не присваивается. ')+(race.errorCode==='DESKTOP_RATE_LIMIT'?'Достигнут лимит провайдера. Повтор ограничен; проверьте лимиты Arena Desktop.':''):'')}</ErrorNotice>
 <section className="panel cube-control">
  {race.status==='draft'||canResume?<><h2>{canResume?'Продолжить с сохранённой позиции':'Готово к старту'}</h2><p>{solo?'Одна модель, один кубик. Запись сохраняется с начала попытки. ': 'Состав зафиксирован. Каждый участник получит одинаковое состояние кубика и отдельный чат. '}{solo?'Без общего лимита времени и ходов.':race.settings?'Запросы отправляются параллельно с регулируемым интервалом; время локальной очереди не входит в результат.':'У всех общий момент старта.'}</p><div className="cube-entrant-names">{race.entrants.map(p=><span key={p.id}>{p.displayName}</span>)}</div>{requiresApi&&<label className="check-label"><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/>Разрешаю расходы по API</label>}{cooldowns.length>0&&<div role="status" className="cube-lane-diagnostic"><strong>Сохранённый лимит Arena Desktop</strong><p>{allBlocked?'Все выбранные участники ограничены. Гонка останется черновиком.':'Часть участников ограничена. Если начать сейчас, результат может быть неполным.'} Запросы к ограниченным моделям раньше срока не отправляются.</p>{cooldowns.map(c=><div key={c.participantId}>{race.entrants.find(e=>e.id===c.participantId)?.displayName} · {scopeLabels[c.scope]??c.scope} · не ранее {localTime(c.until)} ({countdown(c.until,now)})</div>)}<p>Если обычный чат или шахматы уже работают, перепроверьте локальный лимит. Арена использует только более свежие подтверждённые данные Desktop, а не отправляет пробные сообщения.</p><button type="button" className="button secondary" disabled={busy} onClick={()=>void command('check-limits')}>Перепроверить доступность Arena Desktop</button><p>Отсчёт показывает сохранённый срок, а не подтверждённый сброс провайдера.</p></div>}
  <button className="button primary" disabled={busy||allBlocked||requiresApi&&!consent} onClick={()=>void command('start')}>{canResume?'Продолжить сборку':solo?'Запустить сборку':'Запустить гонку'}</button>{canResume&&<button className="button secondary" onClick={()=>download('cube-race-'+race.id+'.json',JSON.stringify(race,null,2),'application/json')}>Экспорт результатов JSON</button>}</>:isActive?<><strong>{race.status==='preparing'?'Проверяем подключения…':solo?'Одиночная сборка идёт · запись сохраняется':'Гонка идёт · сборка '+(race.rounds.at(-1)?.index??1)+'/'+(race.format==='ao5'?5:1)}</strong><button className="button secondary" disabled={busy} onClick={()=>void command('stop')}>{solo?'Остановить сборку':'Остановить гонку'}</button></>:<><strong>{labels[race.status]}</strong><button className="button secondary" onClick={async()=>{try{download('cube-race-'+race.id+'.json',JSON.stringify(await api<RaceView>(path),null,2),'application/json')}catch(e){setError((e as Error).message)}}}>Экспорт результатов JSON</button></>}
  <small>Seed SHA-256: <code>{race.seedHash}</code>{race.seed?' · Seed: '+race.seed:''}</small>
 </section>
 {round&&<>
  <div className="cube-round-tabs" role="group" aria-label="Сборка"><button className={'button '+(roundIndex===null?'primary':'secondary')} onClick={()=>setRoundIndex(null)}>Текущая</button>{race.rounds.map(r=><button key={r.index} className={'button '+(roundIndex===r.index?'primary':'secondary')} onClick={()=>setRoundIndex(r.index)}>#{r.index}</button>)}</div>
  <div className={'cube-lanes'+(solo?' cube-solo-grid':'')} style={{gridTemplateColumns:'repeat('+Math.min(race.entrants.length,4)+',minmax(0,1fr))'}}>{round.lanes.map(lane=><LaneCard key={round.index+'/'+lane.participantId} lane={lane} round={round} entrant={race.entrants.find(p=>p.id===lane.participantId)!} now={now} limit={race.limitSeconds} stop={solo&&isActive?()=>void command('stop'):undefined}/>)}</div>
 </>}
 {solo?<section className="panel cube-results"><h2>Результат одиночной сборки</h2><p>{round?.lanes[0]?.status==='solved'?'Кубик собран':'Кубик пока не собран'} · {round?stopwatch(cubeElapsedMs(round.lanes[0],now)):'00:00:00.0'} · {round?.lanes[0]?.moves.length??0} ходов · {round?.lanes[0]?.requests??0} запросов</p><small>Одиночная сборка не имеет турнирного рейтинга.</small></section>:<section className="panel cube-results"><h2>{race.status==='completed'?'Итоговый протокол':'Результаты сборок'}</h2><div className="cube-table-scroll"><table><thead><tr><th>Место</th><th>Модель</th>{Array.from({length:race.format==='ao5'?5:1},(_,i)=><th key={i}>#{i+1}</th>)}<th>Best</th>{fewest&&<th>Ходы</th>}{race.format==='ao5'&&<th>Ao5</th>}</tr></thead><tbody>{race.standings.map(s=><tr key={s.participantId}><td>{s.rank??'—'}</td><td>{race.entrants.find(p=>p.id===s.participantId)?.displayName}</td>{Array.from({length:race.format==='ao5'?5:1},(_,i)=>{const l=race.rounds[i]?.lanes.find(p=>p.participantId===s.participantId);return <td key={i}>{l?.status==='solved'?seconds(l.timeMs):l?.status==='dnf'?'DNF':l?.status==='error'?'ERR':'—'}</td>})}<td>{seconds(s.bestMs)}</td>{fewest&&<td>{s.bestMoves??'—'}</td>}{race.format==='ao5'&&<td>{s.complete&&s.averageMs===null?'DNF':seconds(s.averageMs)}</td>}</tr>)}</tbody></table></div><small>{fewest?'Рейтинг по числу всех применённых ходов. При равенстве место общее.':'При равном Ao5 сравнивается лучшее одиночное время. При полном равенстве место общее.'} Прерванные соревнования не ранжируются.</small></section>}
 </>;
}
