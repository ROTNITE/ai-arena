import { useState } from 'react';
import { chessTimePresets,chessControlKey,chessControlLabel,chessCategory,automaticTurnLimit,type ChessTimeControl,type ChessClockView } from '../../../../packages/core/src/chess-clock.js';
import { Piece } from './pieces.js';

const presetControl=(p:typeof chessTimePresets[number]):ChessTimeControl=>({baseSeconds:p.baseSeconds,incrementSeconds:p.incrementSeconds,delaySeconds:3,autoPauseSeconds:60,...(p.stage?{stage:p.stage}:{})});
export function presetChessControl(id:string|null):ChessTimeControl|undefined{if(id==='quality-60')return {mode:'per_move',baseSeconds:60,incrementSeconds:0,delaySeconds:3};const p=chessTimePresets.find(p=>p.id===id);return p?presetControl(p):undefined;}
const groups=Array.from(new Set(chessTimePresets.map(p=>p.group)));
const bound=(raw:string,min:number,max:number)=>Math.max(min,Math.min(max,Math.floor(Number(raw)||min)));

export function ChessTimeSettings({control,change}:{control?:ChessTimeControl;change:(c:ChessTimeControl|undefined)=>void}){
  const [custom,setCustom]=useState(false);
  const preset=control&&chessTimePresets.find(p=>chessControlKey(p)===chessControlKey(control));
  const mode=!control?'off':control.mode==='per_move'?'quality-60':custom||!preset?'custom':preset.id;
  const set=(id:string)=>{setCustom(id==='custom');
    if(id==='off'){change(undefined);return;}
    if(id==='quality-60'){change({...presetChessControl(id)!,delaySeconds:control?.delaySeconds??3});return;}
    const prior=control?.mode==='per_move'?undefined:control;
    const next=id==='custom'?prior??{baseSeconds:600,incrementSeconds:0,delaySeconds:3,autoPauseSeconds:60}:presetChessControl(id);
    change(next?{...next,delaySeconds:prior?.delaySeconds??next.delaySeconds,autoPauseSeconds:prior?.autoPauseSeconds??next.autoPauseSeconds}:undefined);
  };
  return <section className="chess-time-settings">
    <h3>Шахматный контроль времени</h3>
    <label>Режим шахмат<select aria-label="Шахматный контроль времени" value={mode} onChange={e=>set(e.target.value)}>
      <option value="off">Без часов · свободная партия</option>
      <option value="quality-60">Качество игры · отдельный лимит на ход (без Elo)</option>
      {groups.map(group=><optgroup key={group} label={group}>{chessTimePresets.filter(p=>p.group===group).map(p=>
        <option key={p.id} value={p.id}>{group} · {chessControlLabel(p)}</option>)}</optgroup>)}
      <option value="custom">Свой контроль времени</option>
    </select></label>
    {mode==='custom'&&control&&<div className="form-grid">
      <label>Начальное время на игрока, с<input type="number" aria-label="Начальное время в секундах" min={15} max={10800} value={control.baseSeconds} onChange={e=>change({...control,baseSeconds:bound(e.target.value,15,10800)})}/></label>
      <label>Прибавка за ход, с<input type="number" aria-label="Инкремент в секундах" min={0} max={120} value={control.incrementSeconds} onChange={e=>change({...control,incrementSeconds:bound(e.target.value,0,120)})}/></label>
      <label className="check-label"><input type="checkbox" checked={!!control.stage} onChange={e=>change({...control,stage:e.target.checked?{afterMoves:40,bonusSeconds:1800}:undefined})}/>Дополнительное время после заданного числа ходов</label>
      {control.stage&&<><label>После ходов каждого игрока<input type="number" min={10} max={100} value={control.stage.afterMoves} onChange={e=>change({...control,stage:{...control.stage!,afterMoves:bound(e.target.value,10,100)}})}/></label>
        <label>Добавить времени, с<input type="number" min={1} max={10800} value={control.stage.bonusSeconds} onChange={e=>change({...control,stage:{...control.stage!,bonusSeconds:bound(e.target.value,1,10800)}})}/></label></>}
    </div>}
    {control?.mode==='per_move'&&<><label>Время на одну попытку хода<select aria-label="Время на ход" value={control.baseSeconds} onChange={e=>change({...control,baseSeconds:Number(e.target.value)})}>{Array.from(new Set([15,30,45,60,90,120,180,300,control.baseSeconds])).sort((a,b)=>a-b).map(n=><option key={n} value={n}>{n} с</option>)}</select></label><small>Без поражений по времени и без Elo. После истечения лимита — одна автоматическая попытка в свежем чате; при повторном истечении партия приостанавливается. Для ручного режима продолжение по кнопке. После принятого хода следующая сторона получает полный лимит.</small></>}
    {control&&<label>Задержка часов в начале каждого хода<select aria-label="Компенсация доставки" value={control.delaySeconds??0} onChange={e=>change({...control,delaySeconds:Number(e.target.value)})}>{Array.from({length:11},(_,n)=><option key={n} value={n}>{n?n+' с':'0 с · строгие часы'}</option>)}</select></label>}
    {control&&<small>Одинаковая задержка у обеих сторон. Первые секунды не списываются из банка; неиспользованный остаток не накапливается и не восстанавливается при повторе или паузе.</small>}
    {control?<>{control.mode!=='per_move'&&<><label>Предел непрерывного ожидания ИИ<select aria-label="Предел ожидания модели" value={automaticTurnLimit(control)} onChange={e=>change({...control,autoPauseSeconds:Number(e.target.value)})}>{Array.from(new Set([30,60,120,180,300,600,0,automaticTurnLimit(control)])).map(n=><option key={n} value={n}>{n?n+' с · затем пауза':'Без отдельного предела'}</option>)}</select></label><small>Предел автоигры не заменяет шахматные часы. Для новых настроек стандартный предел 60 секунд (старые партии сохраняют свой регламент). Потраченное время не возвращается. При проверке человека часы временно замораживаются.</small></>}<strong>{chessCategory(control)} · {chessControlLabel(control)}</strong><small>{control.mode==='per_move'?'Отдельный бюджет на ход.':'Общий банк на каждого игрока.'} Часы стартуют после подключения автоигры или по кнопке; в ручном режиме отсчёт начинается также при копировании первого запроса. После задержки передача и генерация входят в время. Инкремент в режиме банка начисляется только за легальный ход. Модели получают остатки обоих игроков и рекомендуемый бюджет на ход.</small><small>Для пули и блица разумно выбирать быстрый Effort. Выбранный вариант модели не заменяется автоматически.</small></>:<small>Обычная партия без ограничения времени. Существующий ручной таймер ответа — отдельная настройка для турниров.</small>}
  </section>;
}
export function formatChessClock(ms:number){
  const total=Math.max(0,Math.ceil(ms/1000)),hours=Math.floor(total/3600),minutes=Math.floor(total/60)%60,seconds=total%60;
  return (hours?hours+':':'')+String(minutes).padStart(2,'0')+':'+String(seconds).padStart(2,'0');
}
export function ChessClockFace({clock,seat,elapsed=0}:{clock:ChessClockView;seat:0|1;elapsed?:number}){
  const active=clock.running&&clock.activeSeat===seat;
  const ms=Math.max(0,clock.remainingMs[seat]-(active?Math.max(0,elapsed-(clock.delayRemainingMs??0)):0));
  return <span className={'chess-clock-face'+(active?' ticking':'')+(ms<=15000?' time-trouble':'')} aria-label={(seat===0?'Белые':'Чёрные')+': время'} title={formatChessClock(ms)}>
    {ms<10000&&ms>0?formatChessClock(Math.floor(ms/1000)*1000)+'.'+Math.floor(ms%1000/100):formatChessClock(ms)}
  </span>;
}
const values:Record<string,number>={p:1,n:3,b:3,r:5,q:9,k:0};
const pieceNames:Record<string,string>={p:'пешка',n:'конь',b:'слон',r:'ладья',q:'ферзь',k:'король'};
export function CapturedPieces({captured,seat}:{captured:[string[],string[]];seat:0|1}){
  const own=captured[seat];
  const ordered=[...own].sort((a,b)=>(values[b.toLowerCase()]??0)-(values[a.toLowerCase()]??0));
  return <div className="chess-captured" aria-label={'Взято '+(seat===0?'белыми':'чёрными')}>
    <span className="capture-label">Взято</span>
    {ordered.length?ordered.map((code,i)=><span key={i} className="captured-piece" title={pieceNames[code.toLowerCase()]}><Piece code={code}/></span>):<span className="muted">—</span>}
  </div>;
}
