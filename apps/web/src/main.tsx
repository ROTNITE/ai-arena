import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Navigate, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { Activity, ChevronRight, CircleHelp, Film, LayoutDashboard, Plus, Settings, Swords, Trophy, Users, ChartNoAxesColumnIncreasing, Box } from 'lucide-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import type { Arena } from '../../server/src/services/arena.js';
import { api, download, useData, type GameInfo } from './api.js';
import { Dashboard, EditRosterPage, MatchListPage, NewTournament, ParticipantsPage, TournamentList, TournamentPage } from './pages/Manage.js';
import { MatchPage } from './pages/Match.js';
import { HumanSetup } from './pages/Human.js';
import { Empty, ErrorNotice, formats, Head, Loading } from './ui.js';
import '@fontsource-variable/inter';

import { formatEffort } from '../../../packages/shared/src/effort.js';
import { DesktopProvider, DesktopRunningLink, VerificationAlert } from './desktop.js';
import './style.css';
import './arena-theme.css';

const navigation = [
  ['/dashboard', 'Панель', LayoutDashboard], ['/participants', 'Участники', Users], ['/tournaments', 'Турниры', Trophy],
  ['/play', 'Играть против ИИ', Swords], ['/matches', 'Матчи', Swords], ['/rankings', 'Рейтинги', ChartNoAxesColumnIncreasing], ['/replays', 'Повторы', Film],
  ['/cube-races', 'Кубик Рубика', Box], ['/settings', 'Настройки', Settings],
] as const;
const CubeRacesPage=lazy(()=>import('./pages/CubeRaces.js').then(m=>({default:m.CubeRacesPage})));
const CubeRacePage=lazy(()=>import('./pages/CubeRaces.js').then(m=>({default:m.CubeRacePage})));
const ReplayList = lazy(() => import('./pages/Replay.js').then(module => ({ default: module.ReplayList })));
const ReplayPage = lazy(() => import('./pages/Replay.js').then(module => ({ default: module.ReplayPage })));
type Preferences = { theme: 'dark' | 'light'; motion: boolean; motionScale: number; sounds: boolean;
  defaultPreset: 'STRICT' | 'SHOWCASE' | 'BLITZ'; autoBackup: boolean; sayMaxChars: number; maxAttemptsPerDecision: number };
function rankModeLabel(mode: string) {
  const parts = mode.split('/');
  parts[2] = ({ SAY_VIDEO: 'Только для видео', SAY: 'Диалог', SILENT: 'Без реплик' } as Record<string, string>)[parts[2]] ?? parts[2];
  return parts.join(' · ');
}
function Rankings() {
  const [game, setGame] = useState('chess');
  const [mode, setMode] = useState('');
  const [format, setFormat] = useState('');
  const [participant, setParticipant] = useState('');
  const [since, setSince] = useState('');
  const [until, setUntil] = useState('');
  const games = useData<GameInfo[]>('/games');
  const params = new URLSearchParams(Object.entries({ game, format, participant, since, until }).filter(([, value]) => value));
  const ranks = useData<ReturnType<Arena['rankings']>>('/rankings?' + params);
  const modes = [...new Set(ranks.data?.filter(row => row.game === game).map(row => row.mode))].sort();
  const selectedMode = modes.includes(mode) ? mode : modes.find(value => value.includes('/SAY_VIDEO/')) ?? modes[0];
  const rows = ranks.data?.filter(row => row.game === game && row.mode === selectedMode);
  return <><Head kicker="ТАБЛИЦА РЕЗУЛЬТАТОВ" title="Рейтинги" description="Elo ведётся отдельно по игре, правилам, профилю подключения и Effort."/>
    <ErrorNotice>{ranks.error}</ErrorNotice><div className="panel form"><div className="form-grid">
      <label>Игра<select value={game} aria-label="Игра рейтинга" onChange={e => { setGame(e.target.value); setMode(''); }}>
        {games.data?.map(row => <option key={row.id} value={row.id}>{row.title}</option>)}</select></label>
      <label>Регламент<select value={selectedMode ?? ''} onChange={e => setMode(e.target.value)}>
        {!modes.length && <option value="">Нет данных</option>}{modes.map(value => <option key={value} value={value}>{rankModeLabel(value)}</option>)}</select></label>
      <label>Формат<select value={format} onChange={e => setFormat(e.target.value)}><option value="">Все форматы</option>
        {Object.entries(formats).map(([key, text]) => <option key={key} value={key}>{text}</option>)}</select></label>
      <label>Участник<input maxLength={80} value={participant} onChange={e => setParticipant(e.target.value)}/></label>
      <label>Период<div className="button-row"><input type="date" aria-label="Начало периода" value={since} onChange={e => setSince(e.target.value)}/>
        <input type="date" aria-label="Конец периода" value={until} onChange={e => setUntil(e.target.value)}/></div></label>
    </div></div>
    {ranks.loading && !ranks.data ? <Loading/> : rows?.length ?
      <div className="panel table-wrap"><table><thead><tr><th>Участник</th><th>Elo</th><th>Матчи / партии</th><th>В / Н / П</th><th>Победы</th><th>Тех. поражения</th><th>Ошибки / 100 решений</th>
        {game === 'holdem' && <><th>Раздачи</th><th>Выиграно</th><th>Δ фишек</th></>}</tr></thead>
      <tbody>{rows.map(row => <tr key={row.variantKey + row.mode + row.ruleset}><td><b>{row.name}</b><small> · {formatEffort(row.effort)}{row.platform&&' · '+row.platform}</small></td>
        <td><b>{Math.round(row.elo)}</b>{row.matches < 10 && <small> · малая выборка</small>}</td><td>{row.matches} / {row.games}</td>
        <td>{row.wins} / {row.draws} / {row.losses}</td><td>{row.winPercent.toFixed(0)}%</td><td>{row.technicalLosses}</td><td>{row.errors} / {row.errorsPer100.toFixed(1)}</td>
        {game === 'holdem' && <><td>{row.pokerHands}</td><td>{row.pokerHands ? (row.pokerWins / row.pokerHands * 100).toFixed(0) + '%' : '—'}</td><td>{row.chipDelta}</td></>}</tr>)}</tbody></table></div>
      : <Empty title="Рейтинг ещё не сформирован" description="После первого завершённого матча модели появятся здесь." to="/tournaments" action="Открыть турниры"/>}</>;
}
function SettingsPage({ preferences, update }: { preferences?: Preferences; update: (value: Preferences) => void }) {
  const health = useData<Record<string, unknown>>('/health');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [archive, setArchive] = useState<File>();
  const [validated, setValidated] = useState(false);
  const [restoreNote, setRestoreNote] = useState('');
  async function save(patch: Partial<Preferences>) {
    setBusy(true);
    try { update(await api<Preferences>('/settings', 'PATCH', patch)); setError(''); }
    catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }
  async function backup(verb: 'create' | 'validate' | 'confirm') {
    setBusy(true); setError(''); setRestoreNote('');
    try {
      const response = await fetch('/api/v1/' + (verb === 'create' ? 'backup' : 'restore/' + verb), {
        method: 'POST', ...(verb === 'create' ? {} : { body: archive, headers: {
          'Content-Type': 'application/zip', ...(verb === 'confirm' ? { 'X-Arena-Restore': 'confirmed' } : {}),
        } }),
      });
      if (!response.ok) throw new Error((await response.json()).message ?? 'Ошибка резервного копирования.');
      if (verb === 'create') download('ai-arena-backup.zip', await response.blob(), 'application/zip');
      if (verb === 'validate') { setValidated(true); setRestoreNote('Архив прошёл проверку.'); }
      if (verb === 'confirm') { setValidated(false); setArchive(undefined); setRestoreNote('Копия подготовлена. Перезапустите локальный сервер для восстановления.'); }
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }
  return <><Head kicker="ЛОКАЛЬНЫЕ НАСТРОЙКИ" title="Настройки" description="Оформление и диагностика арены."/>
    <ErrorNotice>{error || health.error}</ErrorNotice><section className="panel form"><h2>Интерфейс</h2>
      {!preferences ? <Loading/> : <><label>Тема<select value={preferences.theme} disabled={busy} onChange={e => void save({ theme: e.target.value as Preferences['theme'] })}>
        <option value="dark">Тёмная</option><option value="light">Светлая</option></select></label>
      <label className="check-label"><input type="checkbox" checked={preferences.motion} disabled={busy} onChange={e => void save({ motion: e.target.checked })}/>Анимации</label></>}
      {preferences && <label>Скорость анимации<select value={preferences.motionScale} disabled={busy || !preferences.motion}
        onChange={e => void save({ motionScale: Number(e.target.value) })}>
        {[0.5, 1, 1.5, 2].map(value => <option key={value} value={value}>{value}×</option>)}
      </select></label>}
      {preferences && <label className="check-label"><input type="checkbox" checked={preferences.sounds} disabled={busy}
        onChange={e => void save({ sounds: e.target.checked })}/>Звук подтверждённого хода</label>}
      {preferences && <label>Регламент по умолчанию<select value={preferences.defaultPreset} disabled={busy}
        onChange={e => void save({ defaultPreset: e.target.value as Preferences['defaultPreset'] })}>
        {['STRICT', 'SHOWCASE', 'BLITZ'].map(value => <option key={value}>{value}</option>)}
      </select></label>}
      {preferences && <label>Попытки на решение по умолчанию<select value={preferences.maxAttemptsPerDecision} disabled={busy}
        onChange={e => void save({ maxAttemptsPerDecision: Number(e.target.value) })}>
        <option value={1}>Одна</option><option value={2}>Две</option>
      </select></label>}
      {preferences && <label>Лимит реплики SAY по умолчанию<select value={preferences.sayMaxChars} disabled={busy}
        onChange={e => void save({ sayMaxChars: Number(e.target.value) })}>
        {[...new Set([25, 50, 75, 100, preferences.sayMaxChars])].sort((a, b) => a - b).map(value => <option key={value}>{value}</option>)}
      </select></label>}
    </section><section className="panel form"><h2>Резервная копия</h2>
      <p>Архив содержит закрытые данные партий. Храните его локально.</p>
      {preferences && <label className="check-label"><input type="checkbox" checked={preferences.autoBackup} disabled={busy}
        onChange={e => void save({ autoBackup: e.target.checked })}/>Автоматическая копия при завершении турнира</label>}
      <div className="button-row"><button className="button secondary" disabled={busy} onClick={() => void backup('create')}>Скачать резервную копию</button></div>
      <label>Архив для восстановления<input type="file" accept=".zip,application/zip" disabled={busy} onChange={e => {
        setArchive(e.target.files?.[0]); setValidated(false); setRestoreNote('');
      }}/></label>
      <div className="button-row"><button className="button secondary" disabled={!archive || busy} onClick={() => void backup('validate')}>Проверить архив</button>
        {validated && <button className="button primary" disabled={busy} onClick={() => {
          if (window.confirm('Восстановить архив при следующем запуске? Текущие данные будут сохранены отдельной копией.')) void backup('confirm');
        }}>Подготовить восстановление</button>}</div><p role="status">{restoreNote}</p>
    </section><section className="panel form"><h2>Диагностика</h2><pre>{JSON.stringify({
      ...health.data, clipboard: !!navigator.clipboard, mediaRecorder: typeof MediaRecorder !== 'undefined',
    }, null, 2)}</pre></section></>;
}
function App() {
  const location = useLocation();
  const settings = useData<Preferences>('/settings');
  const health = useData<{ ok: boolean }>('/health');
  const preferences = settings.data;
  const obs = new URLSearchParams(location.search).get('hide_controls') === 'true' && location.pathname.startsWith('/replays/');
  const active = navigation.find(([path]) => location.pathname.startsWith(path))?.[1] ?? 'Панель';
  useEffect(() => {
    document.documentElement.dataset.theme = preferences?.theme ?? 'dark';
    document.documentElement.dataset.motion = preferences?.motion === false ? 'off' : 'on';
    document.documentElement.style.setProperty('--motion-scale', String(preferences?.motionScale ?? 1));
  }, [preferences]);
  useEffect(() => { window.scrollTo({ top: 0 }); }, [location.pathname]);
  return <div className={obs ? 'app obs-app' : 'app'}>
    {!obs && <aside className="sidebar"><Link className="brand" to="/dashboard"><span className="brand-icon"><Swords size={23}/></span><span><strong>AI ARENA</strong><small>ИГРОВАЯ ПЛОЩАДКА</small></span></Link>
      <p className="nav-caption">ПРОСТРАНСТВО</p><nav aria-label="Основная навигация">{navigation.map(([to, label, Icon]) =>
        <NavLink key={to} to={to} aria-label={label}><Icon size={18}/><span>{label}</span></NavLink>)}</nav>
      <div className="sidebar-bottom"><div className="local-badge"><Activity size={16}/><div><strong>Локальная арена</strong><small>Ручная и автоигра</small></div></div></div></aside>}
    <div className="shell">{!obs && <header className="topbar"><div className="breadcrumb"><span>Арена</span><ChevronRight size={14}/><strong>{active}</strong></div>
      <div className="top-actions"><DesktopRunningLink/><span className="storage"><i className={health.data?.ok ? 'green' : ''}/>{health.data?.ok ? 'Хранилище доступно' : 'Хранилище'}</span>
      <Link className="icon-button ghost help" to="/settings" aria-label="Диагностика"><CircleHelp size={19}/></Link>
      <Link className="button secondary top-new" to="/tournaments/new"><Plus size={16}/>Турнир</Link></div></header>}
      <main><Suspense fallback={<Loading/>}><Routes>
        <Route path="/" element={<Navigate replace to="/dashboard"/>}/><Route path="/dashboard" element={<Dashboard/>}/>
        <Route path="/participants" element={<ParticipantsPage/>}/><Route path="/tournaments" element={<TournamentList/>}/>
        <Route path="/tournaments/new" element={<NewTournament/>}/><Route path="/tournaments/:id" element={<TournamentPage/>}/>
        <Route path="/tournaments/:id/roster" element={<EditRosterPage/>}/>
        <Route path="/play" element={<HumanSetup/>}/><Route path="/matches" element={<MatchListPage/>}/><Route path="/matches/new" element={<NewTournament key={"custom"+location.search} custom/>}/><Route path="/matches/:id" element={<MatchPage key={location.pathname} sounds={preferences?.sounds}/>}/>
        <Route path="/cube-races" element={<CubeRacesPage/>}/><Route path="/cube-races/:id" element={<CubeRacePage key={location.pathname}/>}/>
        <Route path="/rankings" element={<Rankings/>}/><Route path="/replays" element={<ReplayList/>}/>
        <Route path="/replays/:id" element={<ReplayPage key={location.pathname}/>}/><Route path="/settings" element={<SettingsPage preferences={preferences} update={settings.setData}/>}/>
        <Route path="*" element={<Empty title="Страница не найдена" description="Проверьте ссылку или вернитесь на панель." to="/dashboard" action="Панель"/>}/>
      </Routes></Suspense></main>
    </div>
    <VerificationAlert hidden={obs}/>
  </div>;
}
createRoot(document.getElementById('root')!).render(<BrowserRouter><DesktopProvider><App/></DesktopProvider></BrowserRouter>);
