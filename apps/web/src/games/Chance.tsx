import { useEffect, useState } from 'react';
import { Activity, Eye, EyeOff } from 'lucide-react';
import type { Evaluation, PositionEvaluation } from '../../../../packages/shared/src/evaluation.js';

const setting = 'ai-arena-live-eval';
type Frame = { revision: number; signature: string; evaluation: Evaluation };
type Store = { id: string; frames: Frame[]; failed?: number };
export function useLiveChance(session?: { id: string; revision: number; status: string; board: Record<string, unknown> }) {
  const [enabled, setEnabled] = useState(() => localStorage.getItem(setting) !== 'off');
  const [store, setStore] = useState<Store>();
  const id = session?.id, revision = session?.revision;
  const signature=JSON.stringify(session?.board??{});
  const available = !!id && session?.status !== 'QUARANTINED' && session?.status !== 'ABORTED';
  function toggle() {
    localStorage.setItem(setting, enabled ? 'off' : 'on');
    setEnabled(!enabled);
  }
  useEffect(() => {
    if (!enabled || !available || !id || revision === undefined) return;
    const abort = new AbortController();
    let retry: number | undefined;
    const path = '/api/v1/gamesessions/' + id + '/evaluation?revision=' + revision;
    const get = async (again: boolean) => {
      try {
        const response = await fetch(path, { signal: abort.signal, cache: 'no-store' });
        if (!response.ok) throw new Error();
        const value: PositionEvaluation = await response.json();
        if (abort.signal.aborted || value.sessionId !== id || value.revision !== revision) return;
        if (!value.evaluation) {
          if (again) { retry = window.setTimeout(() => void get(false), 550); return; }
          throw new Error();
        }
        const evaluation = value.evaluation;
        setStore(before => ({ id, frames: [...(before?.id === id ? before.frames.filter(frame => frame.revision < revision) : []), { revision, signature, evaluation }].slice(-128) }));
      } catch {
        if (!abort.signal.aborted) setStore(before => ({id, frames: before?.id === id ? before.frames : [], failed: revision}));
      }
    };
    void get(true);
    return () => { abort.abort(); window.clearTimeout(retry); };
  }, [enabled, available, id, revision, signature]);
  const frames = enabled && available && store?.id === id ? (store?.frames ?? []).filter(frame => frame.revision <= revision!) : [];
  const latest = frames.at(-1);
  const fresh=latest?.revision===revision && latest?.signature===signature;
  return { enabled, toggle, available, frames, latest,
    current: fresh ? latest?.evaluation : undefined,
    busy: enabled && available && !fresh && !(store?.id === id && store?.failed === revision),
  };
}
export type LiveChance = ReturnType<typeof useLiveChance>;
const descriptions: Record<Evaluation['method'], [string,string]> = {
  stockfish: ['Stockfish · NNUE', 'Выигрыш, ничья и проигрыш по модели Stockfish для соперников сопоставимой силы. Это не статистика этих ИИ.'],
  'chess-light': ['Локальный поиск', 'Упрощённая шахматная оценка. Stockfish не подключён или не ответил.'],
  result: ['Итог партии', 'Фактический результат, зафиксированный судьёй.'],
  solved: ['Решено поиском', 'Исход при оптимальной игре обеих сторон. На практике игроки могут ошибаться.'],
  search: ['Позиционный поиск', 'Поиск с ограниченным бюджетом. Проценты ориентировочные, не откалиброваны для этих моделей.'],
  simulation: ['Симуляции розыгрыша', 'Расчёт на возможных раздачах по открытым данным. Реальные руки и колода не используются.'],
  radar: ['Модель попаданий', 'Оценка по открытым попаданиям, оставшимся кораблям и возможным размещениям. Закрытая карта не используется.'],
  stacks: ['Модель стеков · вся игра', 'Шансы на победу во всей покерной сессии. Модель использует стеки, банк и лимит раздач, но не закрытые карты. Ничья до результата не моделируется.'],
};
export function ChanceToggle({ live }: { live: LiveChance }) {
  return <button type="button" className="icon-button ghost" aria-pressed={live.enabled} aria-label="Оценка позиции"
    title={live.enabled ? 'Скрыть оценку позиции и остановить расчёты' : 'Показывать оценку позиции'} onClick={live.toggle}>
    {live.enabled ? <Eye size={17}/> : <EyeOff size={17}/>}</button>;
}
export function ChanceRail({ live, top }: { live: LiveChance; top: 0 | 1 }) {
  if (!live.enabled || !live.available) return null;
  const e=live.latest?.evaluation;
  const bottom=top===0?1:0;
  return <div className={'chance-rail' + (live.current ? '' : ' stale')} role="img"
    aria-label={e ? 'Шансы · верх ' + e.wins[top] + '% · ничья ' + e.draw + '% · низ ' + e.wins[bottom] + '%' : 'Оценка загружается'}>
    <span className={'chance-seat seat-' + top} style={{flexGrow:e?.wins[top]??0}}/>
    <span className="chance-draw" style={{flexGrow:e?.draw??100}}/>
    <span className={'chance-seat seat-' + bottom} style={{flexGrow:e?.wins[bottom]??0}}/>
    <i/>
  </div>;
}
export function ChanceDetails({ live, sides }: { live: LiveChance; sides: [string,string] }) {
  if (!live.enabled || !live.available) return null;
  const frame=live.latest, e=frame?.evaluation;
  const name=e ? descriptions[e.method][0] : 'Оценка позиции';
  const note=e ? descriptions[e.method][1] : 'Оценка не участвует в решениях судьи и не отправляется моделям.';
  const trend=live.frames.slice(-32);
  const span=(trend.at(-1)?.revision??0)-(trend[0]?.revision??0);
  const points=span>0 ? trend.map(f=>{
    const chance=f.evaluation.wins[0]+f.evaluation.draw/2;
    return ((f.revision-trend[0].revision)*100/span)+','+(28-chance*0.26);
  }).join(' ') : '';
  return <section className="chance-strip" aria-label="Вероятности исхода партии" title={note}>
    <div className="chance-meta"><Activity size={15}/><span><strong>{name}</strong>
      <small>{live.busy ? 'Обновляем позицию…' : !live.current && e ? 'Оценка хода ' + frame?.revision :
        e ? [e.depth ? 'глубина ' + e.depth : '', e.samples ? e.samples + ' симуляций' : '', e.mate ? sides[e.mate.seat] + ' · мат за ' + e.mate.moves : '']
          .filter(Boolean).join(' · ') || (e.method === 'result' || e.method === 'solved' ? 'Исход' : 'При равной силе') : 'Нет оценки'}</small></span></div>
    {points && trend.length>=3 && <svg className="chance-trend" viewBox="0 0 100 30" aria-label={'История перевеса: ' + sides[0]} role="img">
      <line x1="0" x2="100" y1="15" y2="15"/><polyline points={points}/></svg>}
    <div className="chance-neutral"><span>Ничья</span><strong>{e && e.method !== 'stacks' ? e.draw + '%' : '—'}</strong></div>
  </section>;
}
