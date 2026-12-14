import { useEffect, useRef, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fixWebmDuration } from '@fix-webm-duration/fix';
import { Link, useParams } from 'react-router-dom';
import { Download, Film, Flag, Pause, Play, SkipBack, SkipForward, StepBack, StepForward } from 'lucide-react';
import type { Arena } from '../../../server/src/services/arena.js';
import { api, download, post, useData, type Replay } from '../api.js';
import { Board, chessColors, fenSquares, initialFen } from '../games/Board.js';
import { BoardFocus } from '../games/BoardFocus.js';
import { ExtendedBoard, isExtended } from '../games/ExtendedBoard.js';
import { Piece } from '../games/pieces.js';
import { CapturedPieces,ChessClockFace } from '../games/ChessTime.js';
import { Avatar, Empty, ErrorNotice, Head, Loading } from '../ui.js';

const profiles = { stream_16_9: '16:9', shorts_9_16: '9:16', clean_board: 'Чистая доска', commentary: 'С комментариями' } as const;
type Profile = keyof typeof profiles;
const speeds = [0.25, 0.5, 1, 2, 4];
const mime = () => ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']
  .find(type => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(type));
const frame = (replay: Replay, sequence: number) => replay.events[sequence - 1];
const boardAt = (replay: Replay, sequence: number) => replay.spectatorFrames?.[sequence] ?? frame(replay, sequence)?.board ?? replay.initial;
const seconds = (replay: Replay, sequence: number, speed: number) =>
  Math.max(1.4 / speed, frame(replay, sequence)?.say ? Math.max(1.6, frame(replay, sequence).say.length / 20) : 0,
    sequence === replay.revision && replay.result.status !== 'ongoing' ? 3 : 0);
const stamp = (time: number) => new Date(Math.round(time * 1000)).toISOString().slice(11, 23).replace('.', ',');
const file = (replay: Replay) => 'ai-arena-' + replay.id.slice(0, 8);
const srt = (replay: Replay, from: number, to: number, speed: number, titleCard: boolean) => {
  let time = titleCard ? 2 : 0, line = 0;
  const result = [];
  for (let sequence = from; sequence <= to; sequence++) {
    const event = frame(replay, sequence);
    const length = seconds(replay, sequence, speed);
    if (event?.say) {
      const actor = replay.players.find(player => player.entrantId === event.actor);
      result.push(++line + '\n' + stamp(time) + ' --> ' + stamp(time + length) + '\n' + actor?.displayName.replace(/[\r\n]/g, ' ') + ': ' + event.say);
    }
    time += length;
  }
  return result.join('\n\n');
};

async function getPieces() {
  const images = new Map<string, HTMLImageElement>();
  await Promise.all([...('pnbrqkPNBRQK')].map(async code => {
    const image = new Image();
    image.src = 'data:image/svg+xml,' + encodeURIComponent(renderToStaticMarkup(<Piece code={code}/>));
    await image.decode();
    images.set(code, image);
  }));
  return images;
}
async function drawFrame(ctx: CanvasRenderingContext2D, replay: Replay, sequence: number, profile: Profile, pieces: Map<string, HTMLImageElement>) {
  const { width, height } = ctx.canvas;
  const event = frame(replay, sequence);
  const board = boardAt(replay, sequence);
  const size = Math.min(width * 0.86, height * (profile === 'shorts_9_16' ? 0.69 : 0.64));
  const x = (width - size) / 2;
  const y = (height - size) / 2;
  const text = (value: string, tx: number, ty: number, font = 35, fill = '#f5f7ff') => {
    ctx.font = '600 ' + font + 'px system-ui';
    ctx.fillStyle = fill; ctx.textAlign = 'center'; ctx.fillText(value, tx, ty, width * 0.90);
  };
  ctx.fillStyle = '#0b1020'; ctx.fillRect(0, 0, width, height);
  if (profile !== 'clean_board') {
    text('AI ARENA  /  ' + replay.game.toUpperCase(), width / 2, y - 81, 25, '#bcaaff');
    text(replay.players.map(p => p.displayName).join('   vs   '), width / 2, y - 28, 40);
  }
  if (isExtended(replay.game)) {
    const image = new Image();
    image.src = 'data:image/svg+xml,' + encodeURIComponent(renderToStaticMarkup(<ExtendedBoard game={replay.game} state={board}/>));
    await image.decode();
    ctx.drawImage(image,x,y,size,size);
  } else if (replay.game === 'chess') {
    const last = board.lastMove as { from: string; to: string } | undefined;
    const cell = size / 8;
    fenSquares(String(board.fen ?? initialFen)).forEach((code, i) => {
      const col = i % 8, row = Math.floor(i / 8);
      const square = 'abcdefgh'[col] + (8 - row);
      ctx.fillStyle = square === board.checkedKing ? chessColors.check : square === last?.from ? chessColors.from
        : square === last?.to ? chessColors.to : (col + row) % 2 ? chessColors.dark : chessColors.light;
      ctx.fillRect(x + col * cell, y + row * cell, Math.ceil(cell), Math.ceil(cell));
      const image = pieces.get(code);
      if (image) ctx.drawImage(image, x + col * cell + cell * 0.055, y + row * cell + cell * 0.045, cell * 0.89, cell * 0.89);
    });
  } else if (replay.game === 'battleship') {
    const radars = board.radars as Record<string, string>[];
    const cell = size / 22;
    radars.forEach((radar, seat) => {
      Object.keys(radar).forEach(key => { if (!/^[A-J](?:10|[1-9])$/.test(key)) throw new Error('Некорректный радар.'); });
      for (let i = 0; i < 100; i++) {
        const cellId = 'ABCDEFGHIJ'[i % 10] + (Math.floor(i / 10) + 1);
        ctx.fillStyle = ({ HIT: '#e59559', SUNK: '#bd525f', MISS: '#5487a0', BLOCKED: '#26384e' })[radar[cellId]] ?? '#1b304a';
        ctx.fillRect(x + (i % 10 + seat * 12) * cell, y + size * 0.26 + Math.floor(i / 10) * cell, cell - 1, cell - 1);
      }
    });
  } else if (replay.game === 'holdem' || replay.game === 'durak') {
    ctx.fillStyle = '#173c34'; ctx.fillRect(x, y, size, size);
    const openCards = replay.game === 'holdem' ? (board.board as string[]) : (board.table as { attack: string; defense?: string }[])
      .flatMap(pair => pair.defense ? [pair.attack, pair.defense] : [pair.attack]);
    text(String(board.street ?? board.phase), width / 2, y + size * 0.25);
    text(openCards.join('  '), width / 2, y + size * 0.51, 42);
    text(replay.game === 'holdem' ? 'Банк ' + board.pot : 'Колода ' + board.deckSize, width / 2, y + size * 0.75);
  } else {
    const cols = Number(board.width ?? 8), rows = Number(board.height ?? 8), cell = size / Math.max(cols, rows);
    (board.board as (number | { seat: number; king: boolean } | null)[]).forEach((value, i) => {
      const col = i % cols, row = rows - 1 - Math.floor(i / cols);
      ctx.fillStyle = (col + row) % 2 ? '#486575' : '#8ca4b1';
      ctx.fillRect(x + col * cell, y + row * cell, cell - 1, cell - 1);
      if (value === null) return;
      const seat = typeof value === 'number' ? value : value.seat;
      const cx = x + (col + 0.5) * cell, cy = y + (row + 0.5) * cell;
      ctx.fillStyle = replay.game === 'connect4' ? (seat === 0 ? '#ee7882' : '#f1c467') : seat === 0 ? '#202836' : '#f5eedb';
      ctx.beginPath(); ctx.arc(cx, cy, cell * 0.35, 0, Math.PI * 2); ctx.fill();
      if (replay.game === 'tictactoe') text(seat === 0 ? '×' : '○', cx, cy + cell * 0.14, cell * 0.46, seat === 0 ? '#fff' : '#191e30');
    });
  }
  if (profile !== 'clean_board' && event?.say) {
    const author = replay.players.find(player => player.entrantId === event.actor)?.displayName ?? '';
    text(author, width / 2, y + size + 54, 28, '#bcaaff');
    const wrap = (font: number) => {
      const lines: string[] = [];
      ctx.font = '600 ' + font + 'px system-ui';
      for (const word of event.say.split(' ')) {
        const last = lines.at(-1);
        if (!last || ctx.measureText(last + ' ' + word).width > width * 0.86) lines.push(word);
        else lines[lines.length - 1] = last + ' ' + word;
      }
      return lines;
    };
    let font = 34;
    let lines = wrap(font);
    while (lines.length > 2 && font > 24) lines = wrap(--font);
    if (lines.length > 2) lines = [lines[0], lines.slice(1).join(' ')];
    lines.forEach((line, index) => text(line, width / 2, y + size + 94 + 38 * index, font));
  }
  if (sequence === replay.revision && replay.result.status !== 'ongoing') {
    const result = replay.result;
    const winner = result.status === 'win' ? replay.players.find(player => player.entrantId === result.winnerId) : undefined;
    text(winner ? 'Победитель · ' + winner.displayName : 'Ничья', width / 2, y + size + (event?.say ? 178 : 68), 32, '#e0cb95');
  }
}
async function record(replay: Replay, profile: Profile, from: number, to: number, speed: number, titleCard: boolean,
  signal: AbortSignal, progress: (value: number) => void) {
  const type = mime();
  if (!type) throw new Error('Браузер не поддерживает запись WebM. Откройте арену в Chromium.');
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = profile === 'shorts_9_16' ? [1080, 1920] : [1920, 1080];
  const buffer = document.createElement('canvas');
  [buffer.width, buffer.height] = [canvas.width, canvas.height];
  const ctx = buffer.getContext('2d');
  const output = canvas.getContext('2d');
  if (!ctx || !output || !canvas.captureStream) throw new Error('Canvas captureStream недоступен.');
  const pieces = replay.game === 'chess' ? await getPieces() : new Map<string, HTMLImageElement>();
  if (signal.aborted) return;
  if (titleCard) {
    ctx.fillStyle = '#0b1020'; ctx.fillRect(0, 0, buffer.width, buffer.height);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#bcaaff'; ctx.font = '700 60px system-ui';
    ctx.fillText('AI ARENA', buffer.width / 2, buffer.height / 2 - 55);
    ctx.fillStyle = '#f5f7ff'; ctx.font = '600 45px system-ui';
    ctx.fillText(replay.players.map(player => player.displayName).join('   vs   '), buffer.width / 2, buffer.height / 2 + 16, buffer.width * 0.88);
    ctx.font = '400 32px system-ui';
    ctx.fillText(replay.title, buffer.width / 2, buffer.height / 2 + 76, buffer.width * 0.88);
  } else await drawFrame(ctx, replay, from, profile, pieces);
  const stream = canvas.captureStream(0);
  const track = stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack;
  if (typeof track?.requestFrame !== 'function') {
    stream.getTracks().forEach(track => track.stop());
    throw new Error('Захват отдельных кадров недоступен. Откройте студию в Chromium.');
  }
  const recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 6_000_000 });
  const chunks: Blob[] = [];
  let timer: number | undefined;
  let frameTimer: number | undefined;
  let duration = 0;
  let started = 0;
  const stop = () => {
    window.clearTimeout(timer);
    window.clearInterval(frameTimer);
    if (recorder.state !== 'inactive') recorder.stop();
  };
  signal.addEventListener('abort', stop, { once: true });
  try {
    await new Promise<void>((resolve, reject) => {
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onstop = () => { duration = performance.now() - started; resolve(); };
      recorder.onerror = () => reject(new Error('MediaRecorder не смог сохранить видео.'));
      let sequence = from;
      const tick = async () => {
        if (signal.aborted || sequence > to) { stop(); return; }
        try { await drawFrame(ctx, replay, sequence, profile, pieces); }
        catch (error) { stop(); reject(error); return; }
        if (signal.aborted) { stop(); return; }
        progress(Math.round((sequence - from) / Math.max(1, to - from + 1) * 100));
        timer = window.setTimeout(tick, seconds(replay, sequence++, speed) * 1000 + (sequence > to ? 60 : 0));
      };
      started = performance.now();
      recorder.start(250);
      const capture = () => {
        output.drawImage(buffer, 0, 0);
        track.requestFrame();
      };
      capture();
      frameTimer = window.setInterval(capture, 1000 / 30);
      if (titleCard) timer = window.setTimeout(tick, 2000);
      else tick();
    });
  } finally {
    window.clearTimeout(timer);
    window.clearInterval(frameTimer);
    signal.removeEventListener('abort', stop);
    stream.getTracks().forEach(track => track.stop());
  }
  if (!signal.aborted) {
    const video = new Blob(chunks, { type: 'video/webm' });
    if (!video.size) throw new Error('Видеофайл пуст.');
    if (video.size > 128 * 1024 * 1024) throw new Error('Клип превышает 128 МиБ. Уменьшите диапазон.');
    return fixWebmDuration(video, duration, { logger: false });
  }
}

export function ReplayList() {
  const list = useData<ReturnType<Arena['replayList']>>('/replays');
  const [query, setQuery] = useState('');
  const [exported, setExported] = useState(false);
  const [since, setSince] = useState('');
  const rows = list.data?.filter(row => (!exported || row.exported) && (!since || new Date(row.createdAt) >= new Date(since + 'T00:00:00')) &&
    [row.title, row.gameTitle, ...row.names].join(' ').toLowerCase().includes(query.toLowerCase()));
  return <><Head kicker="REPLAY STUDIO" title="Повторы" description="Сохранённые партии, ключевые моменты и клипы."/>
    <ErrorNotice>{list.error}</ErrorNotice><div className="filters"><input value={query} onChange={event => setQuery(event.target.value)} placeholder="Игра, турнир или участник" aria-label="Поиск повторов"/>
      <input type="date" aria-label="Начиная с даты" value={since} onChange={e => setSince(e.target.value)}/>
      <label className="check-label"><input type="checkbox" checked={exported} onChange={e => setExported(e.target.checked)}/>Экспортированные</label></div>
    {rows?.length ? <div className="panel list">{rows.map(row => <Link to={'/replays/' + row.id} key={row.id}>
      <div className="tile-icon"><Film size={19}/></div><div className="grow"><strong>{row.names.join(' vs ')}</strong><small>{row.gameTitle} · {row.title} · Ходов {row.revision} · {new Date(row.createdAt).toLocaleDateString('ru')}</small>{row.listIssue&&<small role="status">{row.listIssue}</small>}</div>
      {row.exported && <small>Есть клип</small>}</Link>)}</div>
      : list.loading ? <Loading/> : list.error ? <button className="button secondary" onClick={list.refresh}>Повторить загрузку</button> : <Empty title="Нет сохранённых повторов" description="После старта партии её состояние и ходы доступны в студии."/>}
  </>;
}
export function ReplayPage() {
  const { id } = useParams();
  const path = '/replays/' + id;
  const { data: replay, error, refresh } = useData<Replay>(path + '?view=spectator');
  const { data: health } = useData<{ ffmpeg: boolean }>('/health');
  const hide = new URLSearchParams(location.search).get('hide_controls') === 'true';
  const [sequence, setSequence] = useState(0);
  const [playing, setPlaying] = useState(hide);
  const [speed, setSpeed] = useState(1);
  const [profile, setProfile] = useState<Profile>('stream_16_9');
  const [from, setFrom] = useState(0);
  const [to, setTo] = useState<number>();
  const [label, setLabel] = useState('');
  const [titleCard, setTitleCard] = useState(false);
  const [filename, setFilename] = useState('');
  const [issue, setIssue] = useState('');
  const [progress, setProgress] = useState<number>();
  const exportJob = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => exportJob.current?.abort(), []);
  useEffect(() => {
    if (!playing || !replay) return;
    const timer = window.setTimeout(() => {
      if (sequence === replay.revision) setPlaying(false);
      else setSequence(value => value + 1);
    }, seconds(replay, sequence, speed) * 1000);
    return () => window.clearTimeout(timer);
  }, [playing, replay, sequence, speed]);
  if (!replay) return error ? <ErrorNotice>{error}</ErrorNotice> : <Loading/>;
  const end = to ?? replay.revision;
  const event = frame(replay, sequence);
  const quoteAuthor = replay.players.find(player => player.entrantId === event?.actor);
  const clamp = (n: number) => setSequence(Math.max(0, Math.min(n, replay.revision)));
  async function exportVideo(format: 'webm' | 'mp4') {
    if (!replay) return;
    const controller = new AbortController();
    exportJob.current = controller;
    setIssue('');
    setProgress(0);
    let id: string | undefined;
    try {
      const video = await record(replay, profile, from, end, speed, titleCard, controller.signal, value => setProgress(Math.round(value * 0.9)));
      if (!video) return;
      setProgress(90);
      const query = new URLSearchParams({ sessionId: replay.id, profile, kind: format, from: String(from), to: String(end),
        speed: String(speed), titleCard: String(titleCard) });
      const response = await fetch('/api/v1/exports?' + query, { method: 'POST', body: video, signal: controller.signal,
        headers: { 'Content-Type': 'video/webm' } });
      let job = await response.json();
      if (!response.ok) throw new Error(job.message ?? 'Не удалось сохранить видео.');
      id = job.id;
      while (job.status === 'PROCESSING') {
        setProgress(90 + Math.floor(job.progress / 10));
        await new Promise(resolve => window.setTimeout(resolve, 150));
        const status = await fetch('/api/v1/exports/' + id, { signal: controller.signal });
        job = await status.json();
        if (!status.ok) throw new Error(job.message ?? 'Не удалось прочитать состояние экспорта.');
      }
      if (job.status !== 'COMPLETED') throw new Error(job.message ?? 'Экспорт не завершился.');
      const asset = await fetch('/api/v1/exports/' + id + '/file', { signal: controller.signal });
      if (!asset.ok) throw new Error((await asset.json()).message ?? 'Файл экспорта недоступен.');
      const name = filename.trim().replace(/[^\p{L}\p{N} ._-]/gu, '_').replace(/^[ .]+|[ .]+$/g, '') || file(replay);
      download(name + '.' + format, await asset.blob(), 'video/' + format);
      // Reload the canonical saved clip list, retaining the spectator replay view.
      refresh();
    } catch (err) { if (!controller.signal.aborted) setIssue((err as Error).message); }
    finally {
      if (controller.signal.aborted && id) void fetch('/api/v1/exports/' + id, { method: 'DELETE' }).catch(() => undefined);
      setProgress(undefined); exportJob.current = undefined;
    }
  }
  const exportDisabled = progress !== undefined || !Number.isInteger(from) || !Number.isInteger(end) ||
    from < 0 || from > end || end > replay.revision;
  return <div className={hide ? 'obs' : ''}>
    {!hide && <Head kicker="REPLAY STUDIO" title={replay.players.map(player => player.displayName).join(' vs ')} description={replay.title}
      actions={<a className="button secondary" href={'/replays/' + replay.id + '?hide_controls=true'} target="_blank" rel="noreferrer">Чистый экран OBS</a>}/>}
    <ErrorNotice>{issue || error}</ErrorNotice>
    <div className={'replay-layout ' + (profile === 'shorts_9_16' ? 'vertical' : '')}>
      <section className={'panel replay-stage ' + profile}><div className="replay-top"><span>AI ARENA</span><span>{sequence} / {replay.revision}</span></div>
        {profile !== 'clean_board' && <div className="replay-players">{replay.players.map((player,i) => <div key={player.id} className="replay-player-info"><Avatar person={player} small/>{player.displayName}{replay.chessCaptureFrames?.[sequence]&&<CapturedPieces captured={replay.chessCaptureFrames[sequence]} seat={i as 0|1}/>}{event?.chessClock&&<ChessClockFace clock={{...event.chessClock,running:false}} seat={i as 0|1}/>}</div>)}</div>}
        <BoardFocus><Board game={replay.game} state={boardAt(replay, sequence)}
          previous={boardAt(replay, Math.max(0, sequence - 1))}
          effect={event && { sequence: event.sequence, actions: event.events, actorSeat: event.actor === replay.seats[0] ? 0 : 1,
            won: event.result.status === 'win' && event.result.reasonCode === 'LINE' }}/></BoardFocus>
        {profile !== 'clean_board' && <div className="replay-quote">{event?.say && <><strong>{quoteAuthor?.displayName}</strong><span>{event.say}</span></>}</div>}
      </section>
      {!hide && <section className="panel form replay-controls">
        <h2>Воспроизведение</h2>
        <label>Композиция<select value={profile} onChange={e => setProfile(e.target.value as Profile)}>{Object.entries(profiles).map(([key, text]) => <option key={key} value={key}>{text}</option>)}</select></label>
        <label>Кадр {sequence}<input type="range" min={0} max={replay.revision} value={sequence} onChange={e => clamp(Number(e.target.value))}/></label>
        <div className="button-row controls">
          {[[SkipBack, 'Первый кадр', () => clamp(0)], [StepBack, 'Предыдущий кадр', () => clamp(sequence - 1)],
            [playing ? Pause : Play, playing ? 'Пауза' : 'Воспроизвести', () => { if (!playing && sequence === replay.revision) clamp(0); setPlaying(!playing); }],
            [StepForward, 'Следующий кадр', () => clamp(sequence + 1)], [SkipForward, 'Последний кадр', () => clamp(replay.revision)]].map(([Icon, label, action]) => {
              const Control = Icon as typeof Play;
              return <button className="button secondary icon-button" key={String(label)} title={String(label)} aria-label={String(label)} onClick={action as () => void}><Control size={16}/></button>;
            })}
        </div>
        <label>Скорость<select value={speed} onChange={e => setSpeed(Number(e.target.value))}>{speeds.map(value => <option key={value} value={value}>{value}×</option>)}</select></label>
        <h2>Маркеры</h2><form className="button-row" onSubmit={async e => {
          e.preventDefault();
          try { await post<Replay>(path + '/markers', { sequence, label }); refresh(); setLabel(''); }
          catch (err) { setIssue((err as Error).message); }
        }}><input value={label} onChange={e => setLabel(e.target.value)} placeholder="Название эпизода" aria-label="Название маркера" maxLength={100} required/>
          <button className="button secondary icon-button" aria-label="Добавить маркер"><Flag size={16}/></button></form>
        <div className="button-row">{replay.markers.map(marker => <button key={marker.id} className="text-button" onClick={() => clamp(marker.sequence)}>#{marker.sequence} {marker.label}</button>)}</div>
        <h2>Экспорт</h2><div className="form-grid"><label>С кадра<input type="number" value={from} min={0} max={replay.revision} onChange={e => setFrom(Number(e.target.value))}/></label>
          <label>По кадр<input type="number" value={end} min={0} max={replay.revision} onChange={e => setTo(Number(e.target.value))}/></label></div>
        <label>Имя файла<input maxLength={100} placeholder={file(replay)} value={filename} onChange={e => setFilename(e.target.value)}/></label>
        <label className="check-label"><input type="checkbox" checked={titleCard} onChange={e => setTitleCard(e.target.checked)}/>Заставка на 2 секунды</label>
        <div className="button-row">
          <button className="button primary" disabled={exportDisabled} onClick={() => void exportVideo('webm')}><Download size={16}/>WebM</button>
          <button className="button secondary" disabled={exportDisabled || !health?.ffmpeg} onClick={() => void exportVideo('mp4')}>MP4</button>
          {progress !== undefined && <button className="button secondary" onClick={() => exportJob.current?.abort()}>Отмена · {progress}%</button>}
          <button className="button secondary" disabled={exportDisabled} onClick={() => download(file(replay) + '.srt', srt(replay, from, end, speed, titleCard), 'text/plain')}>SRT</button>
          <button className="button secondary" onClick={async () => { try { const publicReplay = await api<Replay>(path); download(file(replay) + '.json', JSON.stringify(publicReplay, null, 2), 'application/json'); } catch (err) { setIssue((err as Error).message); } }}>JSON</button>
          {replay.game === 'chess' && <a className="button secondary" href={'/api/v1' + path + '/pgn'} download={file(replay) + '.pgn'}>PGN</a>}
        </div>
        {health && !health.ffmpeg && <small>Для MP4 установите FFmpeg командой winget install Gyan.FFmpeg и перезапустите арену.</small>}
        {!!replay.assets.length && <><h2>Сохранённые клипы</h2><div className="button-row">{replay.assets.map(asset =>
          <a className="button secondary" href={'/api/v1/exports/' + asset.id + '/file'} key={asset.id} download>
            {asset.kind.toUpperCase()} · {new Date(asset.created_at).toLocaleDateString('ru')}
          </a>)}</div></>}
      </section>}
    </div>
  </div>;
}
