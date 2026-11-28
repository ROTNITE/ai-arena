import { useEffect, useState } from 'react';
import { Activity, Download } from 'lucide-react';
import type { DesktopRun } from '../../../server/src/services/autoplay.js';
import type { DesktopTraces } from '../../../server/src/services/desktop-trace.js';
import type { TraceStage, TraceEvent } from '../../../../packages/shared/src/desktop-trace.js';
import { api } from '../api.js';

export const traceLabel: Record<TraceStage,string> = {
  turn_start:'Подготовка хода',status_start:'Проверка аккаунта и готовности Desktop',status_ready:'Desktop готов',
  catalogue_start:'Запрос каталога моделей',catalogue_ready:'Каталог получен',game_ready:'Партия запущена',
  chat_check:'Проверка непрерывности чата',chat_checked:'Проверка чата закончена',
  context_changed:'Изменение сессии на стороне Desktop',context_fallback:'Переход на полный снимок',
  packet_selected:'Формирование пакета',memory_start:'Проверка внешней памяти',memory_ready:'Внешняя память проверена',
  chat_dispatch:'Отправлено в локальный Desktop',http_headers:'HTTP-заголовки Desktop',desktop_meta:'Desktop открыл поток · ждём провайдера',
  pacing:'Desktop ждёт слот по лимитам',challenge_open:'Ожидание проверки человека',challenge_done:'Проверка человека завершена',
  desktop_retry:'Внутренний повтор Desktop',resume_wait:'Desktop восстанавливает ответ после обрыва',context_warning:'Служебное уведомление Desktop',
  first_reasoning:'Первые данные рассуждения',first_text:'Первые данные видимого текста',stream_done:'Получен завершённый ответ',
  stream_end:'Поток без завершённого ответа',stream_error:'Ошибка потока',stream_progress:'Данные потока поступают',
  desktop_deadline:'Истёк локальный таймер Arena Desktop',
  arena_retry:'Повтор после сбоя генерации',judge_start:'Проверка ответа игровым движком',judge_parse:'Разбор формата',judge_apply:'Проверка легальности и расчёт хода',
  judge_persist:'Запись хода в БД',next_packet_ready:'Готов пакет следующего решения',judge_done:'Движок закончил проверку',
  refresh_done:'Состояние партии обновилось',stop_requested:'Остановка оператором',desktop_stop:'Остановка запроса в Desktop',run_close:'Работа завершена',
};
const packetLabel:Record<string,string>={full:'полный',fast_full:'полный, оптимизированный',fast_continuation:'проверенное продолжение',correction:'исправление'};
const notes:Record<string,string>={connection_recovery:'восстановление потока',context_renewed:'Desktop сообщил о новой сессии',
  context_limit:'предупреждение о длине чата',desktop_notice:'служебный сигнал',no_chat_metadata:'нет подтверждённых метаданных',
  chat_replaced:'чат или эпоха Desktop изменились',chat_verified:'метаданные чата получены',cache_unknown:'попадание в серверный кеш неизвестно',
  full_required:'необходим полный пакет',order_unconfirmed:'порядок сообщений не подтверждён'};
const outcomeLabel:Record<string,string>={working:'в работе',accepted:'ход принят',rejected:'ответ отклонён',paused:'пауза',stopped:'остановлено',
  completed:'завершено',interrupted:'процесс был прерван'};
const stageLabel=(stage:TraceStage,transport?:DesktopRun['transport'])=>
  stage==='chat_dispatch'&&transport==='official_chat_api'?'Отправлено в официальный API':traceLabel[stage];
export const elapsedLabel=(ms:number)=>ms<1000?ms+' мс':(ms/1000).toLocaleString('ru',{maximumFractionDigits:1})+' с';

export function DesktopStage({ run }: { run: DesktopRun }) {
  const phase=run.stage;
  const at=run.stageAt;
  const [now,setNow]=useState(()=>Date.now());
  useEffect(()=>{
    if(!phase||!at) return;
    const id=window.setInterval(()=>setNow(Date.now()),1000);
    return ()=>clearInterval(id);
  },[at,phase]);
  if(!phase||!at) return null;
  return <div className="desktop-stage"><Activity size={15}/><b>{stageLabel(phase,run.transport)}</b>
    {run.revision!==undefined && <small>Ход {run.revision+1}</small>}<span>{elapsedLabel(Math.max(0,now-Date.parse(at)))}</span></div>;
}
function facts(e: TraceEvent) {
  const data = e.counts;
  return [
    e.request ? 'запрос '+e.request : null,e.packet ? packetLabel[e.packet] : null,
    e.bytes===undefined?null:e.bytes+' байт',e.baselineBytes===undefined?null:'обычный пакет '+e.baselineBytes+' байт',
    e.durationMs===undefined?null:(e.kind==='desktop_deadline'?'без новых данных ': 'заняло ')+elapsedLabel(e.durationMs),e.status ? 'HTTP '+e.status:null,e.code,e.note?notes[e.note]:null,
    e.attempt===undefined?null:'повтор '+e.attempt,e.index===undefined?null:'счётчик '+e.index,
    e.historyChars===undefined?null:'история '+e.historyChars+' симв.',
    e.rateScope ? 'лимит: '+({daily:'дневной',model:'модель',modality:'тип запроса',account:'аккаунт',unknown:'не уточнён'}[e.rateScope]??'не уточнён') : null,
    e.retryAfterSeconds===undefined?null:'подсказка Desktop: '+e.retryAfterSeconds+' с',
    data ? 'фрагменты reasoning '+data.reasoning+' ('+data.chars+' симв.) · текст '+data.text+' · heartbeat '+data.heartbeat+
      ' · макс. пауза '+elapsedLabel(data.longestGapMs)+(data.sinceLastTextMs===undefined?'':' · после последнего текста '+elapsedLabel(data.sinceLastTextMs)) : null,
  ].filter(Boolean).join(' · ');
}
type Report=ReturnType<DesktopTraces['report']>;
export function DesktopTimeline({ matchId, run, active }: { matchId:string; run:DesktopRun|null; active:boolean }) {
  const [open,setOpen]=useState(false);
  const [report,setReport]=useState<Report>();
  const [error,setError]=useState('');
  const [selected,setSelected]=useState('');
  const path='/matches/'+matchId+'/diagnostics';
  const change=run?.boardTick;
  useEffect(()=>{
    if(!open) return;
    let current=true;
    let running=false;
    const load=()=>{
      if(running) return;
      running=true;
      void api<Report>(path).then(data=>{if(current) {setReport(data);setError('');}})
        .catch(err=>{if(current) setError((err as Error).message);}).finally(()=>{running=false;});
    };
    load();
    const timer=active ? window.setInterval(load,3500) : undefined;
    return ()=>{current=false;window.clearInterval(timer);};
  },[path,open,active,change]);
  const trace=report?.traces.find(row=>row.id===selected)??report?.traces[0];
  return <details className="panel desktop-diagnostic" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary><Activity size={17}/> Диагностика скорости</summary>
    {open && <div className="desktop-diagnostic-body">
      <p>Локальные замеры. Первый сигнал не отделяет очередь провайдера от скрытого рассуждения.</p>
      <a className="button secondary" href={'/api/v1'+path+'?download=1'}><Download size={15}/>Скачать подробный журнал JSON</a>
      {error && <p role="alert">{error}</p>}
      {!error && !report && <p>Загружаем замеры…</p>}
      {report?.stats.length ? <div className="table-wrap"><table><caption>Статистика принятых ходов</caption>
        <thead><tr><th>Модель</th><th>Ходы</th><th>Всего p50 / p95</th><th>Первый сигнал p50 / p95</th><th>Повторы</th><th>Очередь</th></tr></thead>
        <tbody>{report.stats.map(row=><tr key={row.modelId+row.profile}><td>{row.modelId} · {row.profile === 'fast' ? 'оптим.' : 'обычный'}</td><td>{row.accepted}/{row.moves}</td>
          <td>{row.total ? elapsedLabel(row.total.p50)+' / '+elapsedLabel(row.total.p95):'—'}</td>
          <td>{row.firstSignal?elapsedLabel(row.firstSignal.p50)+' / '+elapsedLabel(row.firstSignal.p95):'—'}</td>
          <td>{row.retries}</td><td>{row.pacing}</td></tr>)}</tbody>
      </table></div> : null}
      {trace ? <><label>Запись журнала <select aria-label="Запись журнала" value={trace.id} onChange={e=>setSelected(e.target.value)}>
        {report?.traces.map(row=><option key={row.id} value={row.id}>
          {new Date(row.startedAt).toLocaleTimeString('ru')} · {row.kind==='run'?'Запуск': 'Ход '+((row.revision??0)+1)} ·
          {' '+(row.modelId??'')+' · '+outcomeLabel[row.outcome]}</option>)}</select></label>
        <p>Всего {elapsedLabel(trace.elapsedMs)} · {outcomeLabel[trace.outcome]}{trace.dropped?' · агрегировано '+trace.dropped:''}</p>
        <ol>{trace.events.map((event,i)=><li key={i}><time>{elapsedLabel(event.elapsedMs)}</time>
          <div><strong>{stageLabel(event.kind,trace.transport)}</strong>{facts(event) && <small>{facts(event)}</small>}</div></li>)}</ol>
      </> : report && <p>Записей пока нет. Запустите автоигру, чтобы собрать их.</p>}
      <small>Экспорт не содержит позиции, запросы, тексты ответов, токены, cookies или ID аккаунта.</small>
    </div>}
  </details>;
}
