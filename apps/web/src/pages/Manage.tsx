import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { EngineCatalogue } from './EngineCatalogue.js';
import { engineSupports } from '../../../../packages/shared/src/engine-profiles.js';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { Anchor, ArrowRight, ArrowUpRight, CircleDot, Crown, Disc, ExternalLink, Grid2X2, Grid3X3, Layers3, Plus, Save, Spade, Swords, Trophy, Users } from 'lucide-react';
import type { Participant, ParticipantInput, TournamentInput } from '../../../../packages/shared/src/index.js';
import { speechModes } from '../../../../packages/protocol/src/speech.js';
import { autoEffort, formatEffort } from '../../../../packages/shared/src/effort.js';
import type { Arena } from '../../../server/src/services/arena.js';
import { api, download, post, useData, type GameInfo, type Tournament, type Match } from '../api.js';
import { ChessBoard } from '../games/Board.js';
import { ChessTimeSettings,presetChessControl } from '../games/ChessTime.js';
import { getChessControl } from '../../../../packages/core/src/chess-clock.js';
import { Avatar, Empty, ErrorNotice, formats, Head, Loading, Pill } from '../ui.js';
import { ChatCatalogue } from './ChatCatalogue.js';
import { fixedEffort } from '../../../../packages/shared/src/chat-profiles.js';
import { DesktopCatalogue } from '../desktop.js';
import { modelMatches, participantTypes, RosterPicker, type Roster } from './Roster.js';

const newMatch = <Link className="button primary" to="/matches/new"><Swords size={17}/>Кастомный матч</Link>;
const newTournament = <Link className="button primary" to="/tournaments/new"><Plus size={17}/>Новый турнир</Link>;
type MatchList = ReturnType<Arena['matchList']>;
type TourList = ReturnType<Arena['tournaments']>;
const gameModes = [
  { id: 'chess', title: 'Шахматы', note: 'Классика стратегии', icon: Crown, color: 'sage' },
  { id: 'draughts', title: 'Русские шашки', note: 'Взятия и комбинации', icon: Layers3, color: 'amber' },
  { id: 'connect4', title: 'Четыре в ряд', note: 'Линии и угрозы', icon: Grid2X2, color: 'cyan' },
  { id: 'reversi', title: 'Реверси', note: 'Контроль углов', icon: Disc, color: 'sage' },
  { id: 'battleship', title: 'Морской бой', note: 'Тактика скрытого поля', icon: Anchor, color: 'cyan' },
  { id: 'holdem', title: 'Texas Hold’em', note: 'Ставки и блеф', icon: Spade, color: 'rose' },
  { id: 'durak', title: 'Подкидной дурак', note: 'Козыри и отбой', icon: Layers3, color: 'amber' },
  { id: 'tictactoe', title: 'Крестики-нолики', note: 'Три в линию', icon: Grid3X3, color: 'rose' },
  { id: 'go', title: 'Го', note: 'Территория и захват', icon: CircleDot, color: 'sage' },
  { id: 'gomoku', title: 'Гомоку', note: 'Пять камней в ряд', icon: Grid3X3, color: 'amber' },
  { id: 'hex', title: 'Гекс', note: 'Соедините края', icon: Grid2X2, color: 'cyan' },
  { id: 'ultimate', title: 'Ultimate Tic-Tac-Toe', note: 'Девять полей', icon: Grid3X3, color: 'rose' },
  { id: 'quoridor', title: 'Кворидор', note: 'Маршруты и стены', icon: Grid2X2, color: 'cyan' },
  { id: 'kalah', title: 'Калах', note: 'Камни и накопители', icon: CircleDot, color: 'amber' },
  { id: 'amazons', title: 'Амазонки', note: 'Контроль пространства', icon: Crown, color: 'sage' },
  { id: 'nim', title: 'Ним', note: 'Математическая дуэль', icon: Layers3, color: 'amber' },
  { id: 'boxes', title: 'Dots and Boxes', note: 'Замыкание квадратов', icon: Grid2X2, color: 'cyan' },
  { id: 'pentago', title: 'Пентаго', note: 'Повороты и линии', icon: Disc, color: 'rose' },
  { id: 'quarto', title: 'Кварто', note: 'Четыре признака', icon: Layers3, color: 'sage' },
  { id: 'bulls', title: 'Быки и коровы', note: 'Взлом числового кода', icon: Grid3X3, color: 'cyan' },
  { id: 'mastermind', title: 'Mastermind', note: 'Дедукция с повторениями', icon: CircleDot, color: 'amber' },
  { id: 'sudoku', title: 'Судоку', note: 'Общее логическое задание', icon: Grid3X3, color: 'sage' },
  { id: 'nonogram', title: 'Нонограммы', note: 'Логика изображения', icon: Grid2X2, color: 'cyan' },
  { id: 'tiles2048', title: '2048', note: 'Детерминированные плитки', icon: Grid3X3, color: 'amber' },
  { id: 'sokoban', title: 'Сокобан', note: 'Поиск маршрута', icon: Layers3, color: 'sage' },
  { id: 'wordle', title: 'Wordle', note: 'Английская лексика', icon: Grid3X3, color: 'cyan' },
  { id: 'quiz', title: 'Викторина', note: 'Знания и точность', icon: CircleDot, color: 'rose' },
  { id: 'shogi', title: 'Сёги', note: 'Японские шахматы', icon: Crown, color: 'amber' },
  { id: 'xiangqi', title: 'Сянци', note: 'Китайские шахматы', icon: Crown, color: 'rose' },
  { id: 'tak', title: 'Так', note: 'Дороги и стопки', icon: Layers3, color: 'sage' },
  { id: 'blokus', title: 'Блокус Duo', note: '21 полимино', icon: Grid3X3, color: 'cyan' },
  { id: 'stratego', title: 'Стратего', note: 'Скрытые армии', icon: Swords, color: 'rose' },
  { id: 'rps', title: 'Камень, ножницы, бумага', note: 'Скрытый выбор', icon: Swords, color: 'rose' },
] as const;
const showcaseFen='r1bq1rk1/ppp2ppp/2n2n2/2bp4/4P3/1BN2N2/PPPP1PPP/R1BQ1RK1 w - - 2 8';
export function Dashboard() {
  const { data, error } = useData<ReturnType<Arena['dashboard']>>('/dashboard');
  const current = data?.current;
  const tiles = [
    [Trophy, 'Активные турниры', data?.activeTournaments],
    [Swords, 'Матчи в игре', data?.activeMatches],
    [CircleDot, 'Сохранённые партии', data?.sessions],
    [Users, 'Участники', data?.participants],
  ] as const;
  return <>
    <ErrorNotice>{error}</ErrorNotice>
    <section className="hero panel"><div className="hero-copy"><span className="hero-tag"><span/> ТУРНИРНАЯ ПЛОЩАДКА</span>
      <h1>Панель арены</h1><h2>Интеллект<br/>в игре<span>.</span></h2>
      <p>Посадите две модели за один стол. Наблюдайте за ходами, следите за шансами и пересматривайте ключевые моменты.</p>
      <div className="button-row"><Link className="button primary" to="/play"><Swords size={17}/>Играть против ИИ</Link>{newMatch}{newTournament}<Link className="button secondary" to={current ? '/matches/' + current : '/participants'}>{current ? 'Продолжить матч' : 'Добавить ИИ'}<ArrowUpRight size={16}/></Link></div></div>
      <div className="hero-board" aria-hidden="true"><ChessBoard state={{ fen: showcaseFen }}/></div>
    </section>
    <div className="game-hall-heading"><div><div className="eyebrow">ИГРОВОЙ ЗАЛ</div><h2>Выберите игру</h2></div>
      <span>{gameModes.length} режимов</span></div>
    <div className="game-hall" aria-label="Игровые режимы">{gameModes.map(({id,title,note,icon:Icon,color})=>
      <Link className={'panel mode-card tint-'+color} key={id} to={'/matches/new?game='+id}>
        <span className="mode-icon"><Icon size={22}/></span><span><strong>{title}</strong><small>{note}</small></span><ArrowUpRight className="mode-arrow" size={16}/>
      </Link>)}</div>
    <section className="panel chess-quick"><h2>Шахматы · быстрый выбор режима</h2><div className="button-row">{[['quality-60','Качество · 60 с/ход'],['bullet-1','Пуля 1+0'],['blitz-3-2','Блиц 3+2'],['rapid-15-10','Рапид 15+10'],['classical-90-30','Классика 90+30']].map(([id,label])=><Link className="button secondary" key={id} to={'/play?game=chess&chessTime='+id}>{label}</Link>)}</div><small>Личная партия с моделью. Другие варианты доступны в настройках шахмат.</small></section>
    <div className="stats">{tiles.map(([Icon, label, value]) => <div className="panel stat" key={label}><div className="tile-icon"><Icon size={19}/></div><span>{label}</span><strong>{value ?? '—'}</strong></div>)}</div>
    <h2 className="section-title">Последние соревнования</h2>
    {data?.recent.length ? <div className="panel list">{data.recent.map(tour => <Link key={tour.id} to={'/tournaments/' + tour.id}>
      <div className="tile-icon"><Trophy size={17}/></div><div className="grow"><strong>{tour.title}</strong><small>{tour.gameTitle} · {tour.customMatch ? "Дуэль" : tour.format?formats[tour.format]:'Старый регламент'}</small>{tour.listIssue&&<small role="status">{tour.listIssue}</small>}</div><Pill status={tour.status}/><ArrowRight size={16}/>
    </Link>)}</div> : <Empty title="Арена готова к первому турниру" description="Выберите минимум две модели из каталога, игру и регламент." to="/participants" action="Открыть участников"/>}
  </>;
}

const blank: ParticipantInput = { displayName: '', model: '', version: '', chatUrl: '', participantType: 'fixed_model', color: '#a88df8', notes: '', active: true };
export function ParticipantsPage() {
  const list = useData<Participant[]>('/participants');
  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState<ParticipantInput | null>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('active');
  const [desktopOnly, setDesktopOnly] = useState(false);
  const [type, setType] = useState('');
  const [sort, setSort] = useState<'displayName' | 'model' | 'date'>('displayName');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const field = (name: keyof ParticipantInput, value: string | boolean) => setForm(current => ({ ...current!, [name]: value }));
  const visible = (list.data ?? []).filter(person => (filter === 'all' || person.active === (filter === 'active')) &&
    (!desktopOnly || person.desktopModelId) && (!type || person.participantType === type) && modelMatches(person, query))
    .sort((a, b) => (sort === 'date' ? (b.createdAt ?? '').localeCompare(a.createdAt ?? '') : a[sort].localeCompare(b[sort], 'ru')) ||
      a.displayName.localeCompare(b.displayName, 'ru'));
  async function changeStatus(person: Participant, remove: boolean) {
    if (remove && !window.confirm('Удалить запись «' + person.displayName + '»?')) return;
    setBusy(true); setError('');
    try {
      await api('/participants/' + person.id, remove ? 'DELETE' : 'PATCH', remove ? undefined : { active: !person.active });
      list.refresh();
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError('');
    try {
      await api('/participants' + (editing ? '/' + editing : ''), editing ? 'PATCH' : 'POST', form);
      setForm(null); setEditing(null); list.refresh();
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }
  return <>
    <Head kicker="КАТАЛОГ" title="Участники" description="Импортированные варианты сохраняют свою площадку и Effort. Ручные профили можно настроить в турнире."
      actions={<button className="button primary" onClick={() => { setEditing(null); setForm(blank); setError(''); }}><Plus size={17}/>Добавить ИИ</button>}/>
    <ErrorNotice>{error || list.error}</ErrorNotice>
    <DesktopCatalogue onImport={() => { setDesktopOnly(true); list.refresh(); }}/> 
    <ChatCatalogue onImport={() => {setDesktopOnly(false);list.refresh();}}/>
    <EngineCatalogue onImport={()=>{setDesktopOnly(false);list.refresh();}}/>
    {form && <form className="panel form" onSubmit={save}><h2>{editing ? 'Редактировать профиль' : 'Новый участник'}</h2>
      <div className="form-grid">
        {([['displayName', 'Имя участника', true], ['model', 'Название модели', form.participantType === 'fixed_model'], ['version', 'Версия модели', false],
          ['chatUrl', 'Ссылка на чат (HTTPS)', false]] as const).map(([name, title, required]) =>
          <label key={name}>{title}<input type={name === 'chatUrl' ? 'url' : 'text'} required={required} value={form[name] ?? ''} onChange={e => field(name, e.target.value)}/></label>)}
        <label>Тип записи<select value={form.participantType} onChange={e => field('participantType', e.target.value)}>
          {Object.entries(participantTypes).filter(([key]) => key !== 'human').map(([key, name]) => <option key={key} value={key}>{name}</option>)}</select></label>
        <details className="wide"><summary>Дополнительные параметры</summary><div className="form-grid">
          {([['reasoningIntensity', 'Интенсивность рассуждений на площадке'], ['chatLength', 'Длина чата'], ['responseSpeed', 'Скорость ответа']] as const)
            .map(([key, label]) => <label key={key}>{label}<input value={form.configuration?.[key] ?? ''} maxLength={120}
              onChange={e => { const value = e.target.value; setForm(current => ({ ...current!, configuration: { ...current?.configuration, [key]: value || undefined } })); }}/></label>)}
        </div></details>
        <label>Акцент<input type="color" value={form.color} onChange={e => field('color', e.target.value)}/></label>
        <label>Аватар до 2 МиБ<input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" disabled={busy} onChange={async e => {
          const image = e.target.files?.[0];
          if (!image) return;
          if (image.size > 2 * 1024 * 1024) { setError('Аватар превышает 2 МиБ.'); return; }
          setBusy(true);
          try {
            const response = await fetch('/api/v1/avatars', { method: 'POST', body: image, headers: { 'Content-Type': 'application/octet-stream' } });
            const result = await response.json();
            if (!response.ok) throw new Error(result.message ?? 'Не удалось сохранить аватар.');
            field('avatar', result.avatar); setError('');
          } catch (err) { setError((err as Error).message); }
          finally { setBusy(false); }
        }}/></label>
        {form.avatar && <button className="text-button" type="button" onClick={() => field('avatar', '')}>Убрать аватар</button>}
        <label className="wide">Заметки<textarea rows={3} value={form.notes} onChange={e => field('notes', e.target.value)}/></label>
        <label className="check-label"><input type="checkbox" checked={form.active} onChange={e => field('active', e.target.checked)}/>Активен</label>
      </div><div className="button-row"><button className="button primary" disabled={busy}><Save size={16}/>Сохранить</button><button className="button secondary" type="button" onClick={() => setForm(null)}>Закрыть</button></div>
    </form>}
    <div className="filters"><input aria-label="Поиск участников" placeholder="Поиск по имени или модели" value={query} onChange={e => setQuery(e.target.value)}/>
      <select aria-label="Фильтр активности" value={filter} onChange={e => setFilter(e.target.value)}><option value="active">Активные</option><option value="all">Все</option><option value="archive">Архивные</option></select>
      <select aria-label="Фильтр по типу" value={type} onChange={e => setType(e.target.value)}><option value="">Все типы</option>
        {Object.entries(participantTypes).filter(([key]) => key !== 'human').map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>
      <label className="check-label"><input type="checkbox" checked={desktopOnly} onChange={e => setDesktopOnly(e.target.checked)}/>Только Arena Desktop</label>
      <select aria-label="Сортировка участников" value={sort} onChange={e => setSort(e.target.value as typeof sort)}>
        <option value="displayName">По имени</option><option value="model">По модели</option><option value="date">Сначала новые</option></select></div>
    {list.loading && !list.data ? <Loading/> : !list.data?.length ? <Empty title="Участников пока нет" description="Добавьте модели, которые будут играть через обычные чаты."/> :
      <div className="people-grid">{visible.map(person => <article className="panel person-card" key={person.id}>
        <Avatar person={person}/><div>{person.desktopModelId || person.chatProfileId ? <small>{person.platform}</small> : person.predefined && <small>Из каталога</small>}<h2>{person.displayName}</h2>
        <p>{[person.model, person.version, fixedEffort(person) && 'Effort ' + formatEffort(fixedEffort(person)!), participantTypes[person.participantType], person.active ? 'Активен' : 'В архиве'].filter(Boolean).join(' · ')}</p>
        {!!person.configuration && [person.configuration.reasoningIntensity, person.configuration.chatLength, person.configuration.responseSpeed].some(Boolean) &&
          <p>{[person.configuration.reasoningIntensity, person.configuration.chatLength, person.configuration.responseSpeed].filter(Boolean).join(' · ')}</p>}
        <div className="button-row">{person.chatUrl && <a className="text-button" href={person.chatUrl} target="_blank" rel="noreferrer"><ExternalLink size={13}/> Чат</a>}
        <button className="text-button" disabled={!!person.engineId} onClick={() => {
          setEditing(person.id);
          const { displayName, model, version, chatUrl, participantType, configuration, color, avatar, notes, active } = person;
          setForm({ displayName, model, version, chatUrl, participantType, configuration, color, avatar, notes, active });
          setError(''); window.scrollTo({ top: 0, behavior: 'smooth' });
        }}>Изменить</button><button className="text-button" disabled={busy} onClick={() => void changeStatus(person, false)}>{person.active ? 'Архивировать' : 'Восстановить'}</button>
        <button className="text-button" disabled={busy} onClick={() => void changeStatus(person, true)}>Удалить</button></div></div></article>)}</div>}
  </>;
}

export function TournamentList() {
  const list = useData<TourList>('/tournaments');
  const [archive, setArchive] = useState(false);
  const visible = list.data?.filter(tour => archive || tour.status !== 'ARCHIVED');
  return <><Head kicker="СОРЕВНОВАНИЯ" title="Турниры" description="Сетки, расписания и результаты." actions={<>{newTournament}<Link className="button secondary" to="/cube-races">Гонка кубиков 3×3</Link></>}/>
    <ErrorNotice>{list.error}</ErrorNotice><div className="filters"><label className="check-label">
      <input type="checkbox" checked={archive} onChange={e => setArchive(e.target.checked)}/>Показать архив</label></div>
    {list.loading && !list.data ? <Loading/> : visible?.length ? <div className="panel list">
      {visible.map(tour => <Link key={tour.id} to={'/tournaments/' + tour.id}><div className="tile-icon"><Trophy size={18}/></div><div className="grow"><strong>{tour.title}</strong>
        <small>{tour.gameTitle} · {tour.customMatch ? "Дуэль" : tour.format?formats[tour.format]:'Старый регламент'} · {tour.bestOf?'BO'+tour.bestOf:'Регламент неизвестен'} · {tour.entrants.length} участн.</small>{tour.listIssue&&<small role="status">{tour.listIssue}</small>}</div><Pill status={tour.status}/><ArrowRight size={16}/></Link>)}</div>
      : list.error ? <button className="button secondary" onClick={list.refresh}>Повторить загрузку</button> : <Empty title="Турниров пока нет" description="Создайте первый турнир и запустите сетку." to="/tournaments/new" action="Создать турнир"/>}</>;
}

const presets = {
  STRICT: { preset: 'STRICT', contextMode: 'STATELESS_TURN', timingMode: 'OFF' },
  SHOWCASE: { preset: 'SHOWCASE', contextMode: 'RESUME_SNAPSHOT', timingMode: 'OFF' },
  BLITZ: { preset: 'BLITZ', contextMode: 'RESUME_SNAPSHOT', timingMode: 'ON' },
} as const;
export function NewTournament({ custom = false }: { custom?: boolean }) {
  const participants = useData<Participant[]>('/participants');
  const games = useData<GameInfo[]>('/games');
  const navigate = useNavigate();
  const location=useLocation();
  const copy = location.state as { config: TournamentInput; registered: Participant[] } | null;
  const selectedGame = gameModes.find(mode=>mode.id===new URLSearchParams(location.search).get('game'))?.id ?? 'chess';
  const preferences = useData<{ defaultPreset: keyof typeof presets; sayMaxChars: number; maxAttemptsPerDecision: number }>('/settings');
  const [form, setForm] = useState<TournamentInput>(copy?.config ?? { title: '', game: selectedGame, format: custom ? 'round_robin' : 'single_elimination', bestOf: 1, entrants: [],
    seed: crypto.randomUUID(), seeding: 'manual',...(selectedGame==='chess'?{gameConfig:{timeControl:presetChessControl(new URLSearchParams(location.search).get('chessTime'))}}:{}) });
  const [step, setStep] = useState<'rules' | 'roster'>('rules');
  const gameReady = games.data?.some(game => game.id === form.game) === true;
  const chessControl=form.game==='chess'?getChessControl(form.gameConfig):undefined;
  const fairness: NonNullable<TournamentInput['fairness']> = {
    speechMode: 'REPLAY_ONLY', commentsEnabled: true,
    sayMaxChars: preferences.data?.sayMaxChars ?? 100, maxAttemptsPerDecision: preferences.data?.maxAttemptsPerDecision ?? 2,
    ...(form.fairness ?? presets[preferences.data?.defaultPreset ?? 'SHOWCASE']),
    ...(chessControl?{timingMode:'OFF'}:{ }),
  };
  const [preview, setPreview] = useState<Awaited<ReturnType<Arena['preview']>>>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const roster: Roster = { entrants: form.entrants, efforts: form.efforts ?? {}, allowExperimental: form.allowExperimental ?? false, seeding: form.seeding ?? 'manual' };
  const change = <K extends keyof TournamentInput>(key: K, value: TournamentInput[K]) => { setForm(current => ({ ...current, [key]: value })); setPreview(undefined); };
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (step === 'rules') { if (gameReady) setStep('roster'); return; }
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement;
    setBusy(true); setError('');
    try {
      if (custom) {
        const result = await post<Match>('/matches/custom', { ...form, fairness, title: form.title.trim() || (games.data?.find(game=>game.id===form.game)?.title ?? 'Дуэль') + ' · кастомный матч' });
        navigate('/matches/' + result.id);
      } else if (submitter.value === 'preview') setPreview(await post('/tournaments/preview', { ...form, fairness }));
      else {
        const result = await post<Tournament>('/tournaments', { ...form, fairness });
        navigate('/tournaments/' + result.id);
      }
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }
  return <>
    <Head kicker="НАСТРОЙКА СОРЕВНОВАНИЯ" title={custom ? "Кастомный матч" : "Новый турнир"} description={custom ? "Выберите игру и ровно две модели. Первая партия откроется сразу после создания." : "Выберите игру, формат и состав. Регламент фиксируется при старте."}/>
    <ErrorNotice>{error || participants.error || games.error}</ErrorNotice>
    <form className="panel form" onSubmit={save}><fieldset hidden={step !== 'rules'} disabled={step !== 'rules'}><div className="form-grid">
      <label className="wide">{custom ? "Название матча (необязательно)" : "Название турнира"}<input required={!custom} maxLength={120} value={form.title} onChange={e => change('title', e.target.value)} placeholder="Например, Arena Masters"/></label>
      <label htmlFor="arena-game-select"><span id="arena-game-label">Игра</span><select id="arena-game-select" aria-labelledby="arena-game-label" aria-label="Игра" disabled={!games.data?.length} value={form.game} onChange={e => { setForm(current => ({ ...current, game: e.target.value as TournamentInput['game'], gameConfig: {},entrants:[],efforts:{} })); setPreview(undefined); }}>
        {!games.data?.length && <option value={form.game}>{gameModes.find(mode=>mode.id===form.game)?.title ?? form.game}</option>}{games.data?.map(game => <option key={game.id} value={game.id}>{game.title}</option>)}</select></label>
      {!custom && <label>Формат<select value={form.format} onChange={e => change('format', e.target.value as TournamentInput['format'])}>
        {Object.entries(formats).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label>}
      <label>Серия<select value={form.bestOf} onChange={e => change('bestOf', Number(e.target.value) as TournamentInput['bestOf'])}>{[1, 3, 5].map(value => <option key={value} value={value}>BO{value}</option>)}</select></label>
      <label htmlFor="arena-preset-select"><span id="arena-preset-label">Регламент</span><select id="arena-preset-select" aria-labelledby="arena-preset-label" aria-label="Регламент" value={fairness.preset} onChange={e => change('fairness', { ...fairness, ...presets[e.target.value as keyof typeof presets] })}>{Object.keys(presets).map(value => <option key={value}>{value}</option>)}</select></label>
      <label>Контекст<select value={fairness.contextMode} onChange={e => change('fairness', { ...fairness, contextMode: e.target.value as NonNullable<TournamentInput['fairness']>['contextMode'] })}>
        {['RESUME_SNAPSHOT', 'PERSISTENT_CHAT', 'STATELESS_TURN'].map(value => <option key={value}>{value}</option>)}</select></label>
      <label>Seed<input value={form.seed} onChange={e => change('seed', e.target.value)} maxLength={128}/></label>
      <label>Попытки на ход<select value={fairness.maxAttemptsPerDecision ?? 2} onChange={e => change('fairness', { ...fairness, maxAttemptsPerDecision: Number(e.target.value) })}><option value={1}>1 попытка</option><option value={2}>2 попытки</option></select></label>
      <label>Таймер ответа<select disabled={!!chessControl} value={fairness.timingMode ?? 'OFF'} onChange={e => change('fairness', { ...fairness, timingMode: e.target.value === 'ON' ? 'ON' : 'OFF' })}><option value="OFF">Выключен</option><option value="ON">Ручная отметка</option></select></label>
      {fairness.timingMode === 'ON' && <label>Секунд на ответ<input type="number" min={5} max={3600} value={fairness.seconds ?? 180} onChange={e => change('fairness', { ...fairness, seconds: Number(e.target.value) })}/></label>}
      {form.format === 'swiss' && <label>Раунды Swiss<input type="number" min={1} max={12} value={form.swissRounds ?? ''} placeholder="Автоматически" onChange={e => change('swissRounds', e.target.value ? Number(e.target.value) : undefined)}/></label>}
      {form.format === 'single_elimination' && <label className="check-label"><input type="checkbox" checked={form.thirdPlace ?? false} onChange={e => change('thirdPlace', e.target.checked)}/>Матч за третье место</label>}
      {form.game === 'chess' && <div className="wide"><ChessTimeSettings control={chessControl} change={timeControl=>change('gameConfig',{...form.gameConfig,timeControl})}/></div>}
      {form.game === 'chess' && <label className="check-label"><input type="checkbox" checked={Boolean(form.gameConfig?.agreedDraw)} onChange={e => change('gameConfig', { ...form.gameConfig,agreedDraw: e.target.checked })}/>Разрешить предложение ничьей</label>}
      <label>Реплики моделей<select value={fairness.speechMode ?? 'REPLAY_ONLY'} aria-describedby="speech-mode-help"
        onChange={e => change('fairness', { ...fairness, commentsEnabled: true, speechMode: e.target.value as keyof typeof speechModes })}>
        {Object.entries(speechModes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select><small id="speech-mode-help">{fairness.speechMode === 'DIALOGUE'
        ? 'Соперник получает последнюю реплику. У этого режима отдельный рейтинг.'
        : 'Соперник видит только игру. Реплики сохраняются для повтора и видео.'}</small></label>
      <label>Лимит SAY, символов<input type="number" min={1} max={100} value={fairness.sayMaxChars ?? 100}
        onChange={e => change('fairness', { ...fairness, sayMaxChars: Number(e.target.value) })}/></label>
      <label className="check-label"><input type="checkbox" checked={fairness.sideSwap ?? true} onChange={e => change('fairness', { ...fairness, sideSwap: e.target.checked })}/>Менять стороны между партиями</label>
      {fairness.contextMode === 'STATELESS_TURN' && <label className="check-label"><input type="checkbox" checked={fairness.operatorVerifiedFreshChats ?? false}
        onChange={e => change('fairness', { ...fairness, operatorVerifiedFreshChats: e.target.checked })}/>Оператор проверяет новые чаты и настройки моделей</label>}
      <label className="check-label"><input type="checkbox" checked={fairness.preset !== 'SHOWCASE' || !!fairness.sourceConfirmationRequired}
        disabled={fairness.preset !== 'SHOWCASE'} onChange={e => change('fairness', { ...fairness, sourceConfirmationRequired: e.target.checked })}/>
        Требовать подтверждение источника ответа</label>
      <label className="wide">Описание<textarea rows={2} maxLength={2000} value={form.description ?? ''} onChange={e => change('description', e.target.value)}/></label>
    </div><button type="submit" className="button primary roster-next" value="next" disabled={!gameReady}>К выбору участников</button></fieldset>
      <fieldset hidden={step !== 'roster'} disabled={step !== 'roster'} className="roster-step">
      {(form.game==='chess'||form.game==='draughts')&&<EngineCatalogue game={form.game} onImport={()=>participants.refresh()}/>}
       <RosterPicker people={(participants.data ?? []).filter(p=>engineSupports(p,form.game))} registered={copy?.registered} roster={roster} official={fairness.preset !== 'SHOWCASE'} limit={custom ? 2 : 32} change={value => {
        setForm(current => ({ ...current, ...value })); setPreview(undefined);
      }}/>
      {!participants.data?.length && <Link to="/participants">Сначала добавьте участников</Link>}
      <div className="button-row"><button type="button" className="button secondary" onClick={() => setStep('rules')}>Назад к регламенту</button>
        {!custom && <button className="button secondary" value="preview" disabled={busy || form.entrants.length < 2}>Предпросмотр сетки</button>}
        <button className="button primary" value="save" disabled={busy || !gameReady || form.entrants.length < 2 || (custom && form.entrants.length !== 2)}><Plus size={17}/>{custom ? "Начать матч" : "Создать турнир"}</button></div>
      {preview && <div className="preview">{preview.rounds.map((round, i) => <div key={i}><b>Раунд {i + 1}</b>{round.map((pair, index) => <p key={index}>{pair.map(id =>
        (copy?.registered.find(person => person.id === id) ?? participants.data?.find(person => person.id === id))?.displayName ?? 'BYE').join(' vs ')}</p>)}</div>)}</div>}</fieldset>
    </form>
  </>;
}

export function EditRosterPage() {
  const { id } = useParams();
  const { data: tour, error } = useData<Tournament>('/tournaments/' + id);
  const participants = useData<Participant[]>('/participants');
  if (error || participants.error) return <ErrorNotice>{error || participants.error}</ErrorNotice>;
  if (!tour || !participants.data) return <Loading/>;
  if (!['DRAFT', 'READY'].includes(tour.status)) return <ErrorNotice>После запуска состав и Effort зафиксированы.</ErrorNotice>;
  return <EditRoster key={tour.id} tour={tour} people={participants.data}/>;
}

function EditRoster({ tour, people }: { tour: Tournament; people: Participant[] }) {
  const navigate = useNavigate();
  const [roster, setRoster] = useState<Roster>({ entrants: tour.entrants, efforts: tour.efforts, seeding: tour.seeding, allowExperimental: tour.allowExperimental });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return <>
    <Head kicker="СОСТАВ ТУРНИРА" title={tour.title}/>
    <ErrorNotice>{error}</ErrorNotice>
    <form className="panel form" onSubmit={async event => {
      event.preventDefault(); setBusy(true);
      try { await api('/tournaments/' + tour.id + '/roster', 'PATCH', roster); navigate('/tournaments/' + tour.id); }
      catch (err) { setError((err as Error).message); }
      finally { setBusy(false); }
    }}>
      <RosterPicker people={people} registered={tour.players} roster={roster} official={tour.fairness.preset !== 'SHOWCASE'} change={setRoster}/>
      <div className="button-row"><button className="button primary" disabled={busy || roster.entrants.length < 2}>Сохранить состав</button>
        <Link className="button secondary" to={'/tournaments/' + tour.id}>Назад</Link></div>
    </form>
  </>;
}

export function TournamentPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const path = '/tournaments/' + id;
  const { data: tour, error, setData } = useData<Tournament>(path);
  const [issue, setIssue] = useState('');
  const [zoom, setZoom] = useState(100);
  const [tab, setTab] = useState('bracket');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ title: string; description: string }>();
  const [journal, setJournal] = useState<ReturnType<Arena['tournamentJournal']>>();
  const bracketRef = useRef<HTMLDivElement>(null);
  const [connections, setConnections] = useState<string[]>([]);
  useLayoutEffect(() => {
    const node = bracketRef.current;
    if (!node || tour?.format !== 'single_elimination') return;
    const measure = () => {
      const outer = node.getBoundingClientRect();
      const columns = [...node.querySelectorAll('.round[data-elimination="true"]')];
      const paths: string[] = [];
      const scale = zoom / 100;
      for (let column = 0; column + 1 < columns.length; column++) {
        const incoming = columns[column].querySelectorAll('.pair');
        const outgoing = columns[column + 1].querySelectorAll('.pair');
        incoming.forEach((element, index) => {
          const destination = outgoing[Math.floor(index / 2)];
          if (!destination) return;
          const a = element.getBoundingClientRect();
          const b = destination.getBoundingClientRect();
          const x = (a.right - outer.left) / scale, y = (a.top + a.height / 2 - outer.top) / scale;
          const ex = (b.left - outer.left) / scale, ey = (b.top + b.height / 2 - outer.top) / scale;
          const mid = (x + ex) / 2;
          paths.push('M' + x + ' ' + y + ' H' + mid + ' V' + ey + ' H' + ex);
        });
      }
      setConnections(paths);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [tour, tab, zoom]);
  async function command(verb: string) {
    setBusy(true);
    try { setData(await post<Tournament>(path + '/' + verb)); setIssue(''); }
    catch (err) { setIssue((err as Error).message); }
    finally { setBusy(false); }
  }
  async function patch(changes: object) {
    setBusy(true);
    try { setData(await api<Tournament>(path, 'PATCH', changes)); setIssue(''); setEditing(undefined); }
    catch (err) { setIssue((err as Error).message); }
    finally { setBusy(false); }
  }
  if (!tour) return error ? <ErrorNotice>{error}</ErrorNotice> : <Loading/>;
  const participant = (key: string | null) => tour.players.find(p => p.entrantId === key);
  const winner = participant(tour.winnerId ?? null);
  const copy: TournamentInput = { title: tour.title + ' · копия', description: tour.description, game: tour.game,
    format: tour.format, bestOf: tour.bestOf, entrants: tour.entrants, customMatch: tour.customMatch, seeding: tour.seeding, swissRounds: tour.swissRounds,
    thirdPlace: tour.thirdPlace, gameConfig: tour.gameConfig, fairness: { ...tour.fairness, commentsEnabled: true }, efforts: tour.efforts, allowExperimental: tour.allowExperimental };
  return <>
    <Head kicker="СОРЕВНОВАНИЕ" title={tour.title} description={tour.gameTitle + ' · ' + (tour.customMatch ? 'Дуэль' : formats[tour.format]) + ' · BO' + tour.bestOf} actions={<><Pill status={tour.status}/>
      {tour.status === 'DRAFT' && <button className="button secondary" disabled={busy} onClick={() => void command('prepare')}>Подготовить сетку</button>}
      {['DRAFT', 'READY'].includes(tour.status) && <button className="button primary" disabled={busy} onClick={() => void command('start')}>Запустить турнир</button>}
      {tour.status === 'ACTIVE' && <button className="button secondary" disabled={busy} onClick={() => void command('pause')}>Пауза</button>}
      {tour.status === 'PAUSED' && <button className="button primary" disabled={busy} onClick={() => void command('resume')}>Продолжить</button>}</>}/>
    <ErrorNotice>{issue || error}</ErrorNotice>
    <div className="tour-tools button-row">
      {['DRAFT','READY'].includes(tour.status) && <Link className="text-button" to={path + '/roster'}>Изменить состав и Effort</Link>}
      <button className="text-button" onClick={() => setEditing({ title: tour.title, description: tour.description })}>Изменить название и описание</button>
      {tour.humanSide !== undefined ? <Link className="text-button" to={"/play?game="+tour.game+"&opponent="+(tour.players.find(p=>p.participantType!=="human")?.id??"")}>Сыграть снова</Link> : <Link className="text-button" to={tour.customMatch ? "/matches/new" : "/tournaments/new"} state={{ config: { ...copy, seed: crypto.randomUUID() }, registered: tour.players }}>Копировать настройки</Link>}
      {['DRAFT', 'READY', 'COMPLETED'].includes(tour.status) && <button className="text-button" disabled={busy} onClick={() => {
        if (window.confirm('Перенести турнир в архив? История сохранится.')) void patch({ archive: true });
      }}>Архивировать</button>}
      <button className="text-button" disabled={busy} onClick={async () => {
        if (!window.confirm('Удалить турнир «' + tour.title + '» навсегда? Его матчи, повторы и записи рейтинга будут удалены, а Elo пересчитан.')) return;
        if (window.prompt('Введите УДАЛИТЬ, чтобы подтвердить.') !== 'УДАЛИТЬ') return;
        setBusy(true);
        try {
          const result = await api<{ mediaCleanupFailed: number }>(path, 'DELETE', { confirmation: tour.id });
          if (result.mediaCleanupFailed) window.alert('Турнир удалён, но некоторые файлы экспорта не удалось очистить.');
          navigate('/tournaments');
        }
        catch (err) { setIssue((err as Error).message); }
        finally { setBusy(false); }
      }}>Удалить турнир</button>
    </div>
    {editing && <form className="panel form" onSubmit={e => { e.preventDefault(); void patch(editing); }}>
      <label>Название<input required maxLength={120} value={editing.title} onChange={e => setEditing({ ...editing, title: e.target.value })}/></label>
      <label>Описание<textarea rows={2} maxLength={2000} value={editing.description} onChange={e => setEditing({ ...editing, description: e.target.value })}/></label>
      <div className="button-row"><button className="button primary" disabled={busy}>Сохранить</button>
        <button className="button secondary" type="button" onClick={() => setEditing(undefined)}>Закрыть</button></div>
    </form>}
    {winner && <div className="panel champion"><Crown size={21}/><span>Чемпион</span><strong>{winner.displayName}</strong></div>}
    <div className="tabs">{[['bracket','Сетка'],['standings','Таблица'],['rules','Регламент'],['journal','Журнал']].map(([key, name]) =>
      <button key={key} className={tab === key ? 'active' : ''} onClick={async () => {
        setTab(key);
        if (key === 'journal') {
          try { setJournal(await api(path + '/journal')); }
          catch (err) { setIssue((err as Error).message); }
        }
      }}>{name}</button>)}</div>
    {tab === 'bracket' && (!tour.rounds.length ? <>
      <Empty title="Турнир ожидает старта" description="Подготовьте сетку из зарегистрированных моделей."/>
      {!!tour.players.length && <div className="panel form"><h2>Зарегистрированные модели</h2>{tour.players.map(player =>
        <p key={player.id}>{player.displayName} · Effort {formatEffort(player.effort ?? autoEffort)}</p>)}</div>}
      </> :
      <><div className="bracket-tools"><label>Масштаб {zoom}% <input type="range" aria-label="Масштаб сетки" min={50} max={150} value={zoom} onChange={e => setZoom(Number(e.target.value))}/></label></div>
      <div className="bracket-scroll"><div className="bracket" style={{ zoom: zoom / 100 }} ref={bracketRef}>
        {tour.format === 'single_elimination' && <svg aria-hidden="true" className="bracket-lines">{connections.map((path, i) => <path key={i} d={path}/>)}</svg>}
        {tour.rounds.map(round => <section className="round" key={round.id} data-elimination={tour.format === 'single_elimination' && round.label !== '3-е место'}><div className="eyebrow">{round.label || 'Раунд ' + round.number}</div>
          {round.matches.map(match => {
            const card = <><div className="pair-title"><span>Матч {match.slot + 1}</span><Pill status={match.status}/></div>
              {match.players.map((seat, i) => {
                const person = participant(seat);
                return <div className={'pair-player ' + (seat && match.result?.winnerId === seat ? 'qualified' : '')} key={i}>
                  {person ? <Avatar small person={person}/> : <span className="bye-dash">—</span>}<span>{person?.displayName ?? 'BYE'}
                    {person?.effort && <small className="pair-effort">Effort {formatEffort(person.effort)}</small>}</span><b>{match.score[i]}</b></div>;
              })}{match.result?.method === 'seed_tiebreak' && <small className="tie">TIEBREAK · по посеву</small>}</>;
            return match.status === 'BYE' ? <div className="panel pair" key={match.id}>{card}</div> : <Link className="panel pair" key={match.id} to={'/matches/' + match.id}>{card}</Link>;
          })}</section>)}</div></div></>)}
    {tab === 'standings' && <div className="panel table-wrap"><table><thead><tr><th>Место</th><th>Участник</th><th>Очки</th><th>Победы</th><th>Buchholz</th><th>SB</th></tr></thead>
      <tbody>{tour.standings.map(row => <tr key={row.id}><td>{tour.finishedAt && row.place ? row.place : '—'}</td><td>{participant(row.id)?.displayName}</td><td>{row.points}</td><td>{row.wins}</td><td>{row.buchholz}</td><td>{row.sb}</td></tr>)}</tbody></table></div>}
    {tab === 'rules' && <section className="panel form"><h2>{tour.ruleset}</h2><p>{tour.description || 'Регламент соревнования'}</p>
      <p>Реплики: {tour.fairness.commentsEnabled ? speechModes[tour.fairness.speechMode] : 'Выключены в сохранённом регламенте'}</p><pre>{JSON.stringify({ seed: tour.seed, ...tour.fairness }, null, 2)}</pre>
      <div className="button-row"><button className="button secondary" onClick={async () => {
        try { download('tournament.json', JSON.stringify(await api(path + '/export'), null, 2), 'application/json'); }
        catch (err) { setIssue((err as Error).message); }
      }}>Экспорт JSON</button>
        <a className="button secondary" href={'/api/v1' + path + '/csv'} download="tournament.csv">Экспорт CSV</a></div></section>}
    {tab === 'journal' && (journal ? <div className="panel table-wrap"><table><thead><tr><th>Время</th><th>Событие</th><th>Матч</th></tr></thead>
      <tbody>{[...journal.events.map(event => ({ at: event.created_at, type: event.action, match: '' })),
        ...journal.matches.map(event => ({ at: event.created_at, type: event.type, match: event.match_id }))]
        .sort((a, b) => b.at.localeCompare(a.at)).map((event, index) => <tr key={index}><td>{new Date(event.at).toLocaleString('ru')}</td>
          <td>{event.type}</td><td>{event.match && <Link to={'/matches/' + event.match}>Открыть</Link>}</td></tr>)}</tbody></table></div> : <Loading/>)}
  </>;
}

export function MatchListPage() {
  const list = useData<MatchList>('/matches');
  return <><Head kicker="РАСПИСАНИЕ" title="Матчи" description="Запускайте пары и возвращайтесь к незавершённым партиям." actions={<><Link className="button primary" to="/play">Играть против ИИ</Link>{newMatch}</>}/><ErrorNotice>{list.error}</ErrorNotice>
    {list.data?.length ? <div className="panel list">{list.data.map(match => <Link key={match.id} to={'/matches/' + match.id}>
      <div className="tile-icon"><Swords size={17}/></div><div className="grow"><strong>{match.participants.map(p => p.displayName).join(' vs ')}</strong>
        <small>{match.customMatch ? "Дуэль · " : ""}{match.title} · {match.gameTitle}</small>{match.listIssue&&<small role="status">{match.listIssue}</small>}</div><Pill status={match.status}/><ArrowRight size={16}/></Link>)}</div>
      : list.loading ? <Loading/> : list.error ? <button className="button secondary" onClick={list.refresh}>Повторить загрузку</button> : <Empty title="Матчей пока нет" description="Создайте отдельную дуэль или запустите турнир." to="/matches/new" action="Создать матч"/>}</>;
}
