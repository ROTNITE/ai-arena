import { useState } from 'react';
import type { GameId } from '../../../../packages/core/src/game.js';

type Action = Record<string, unknown>;
type FormProps = { game: GameId; board: Record<string,unknown>; bounds: Record<string,unknown>; disabled: boolean; select: (action:Action)=>void };
const numbers = (v:unknown):number[] => Array.isArray(v) ? v.map(Number) : [];
const list = (n:number) => Array.from({length:n},(_,i)=>i);
const dict = (v:unknown):Record<string,unknown> => v && typeof v==='object' && !Array.isArray(v) ? v as Record<string,unknown> : {};
const cells = list(100).map(i=>'ABCDEFGHIJ'[i%10]+(Math.floor(i/10)+1));
const rankNames = ['Флаг','Шпион','Разведчик','Минёр','4','5','6','7','8','9','Маршал','Бомба'];
const directions: Record<string,string> = { H:'Горизонтально', V:'Вертикально' };
type Ship = { start:string; direction:'H'|'V'; length:number };
function occupied(ship:Ship) {
  const start = cells.indexOf(ship.start);
  if (start<0 || (ship.direction==='H'?start%10:Math.floor(start/10))+ship.length>10) return [];
  return list(ship.length).map(i=>start+i*(ship.direction==='H'?1:10));
}
function Fleet({disabled,select}:FormProps) {
  const [ships,setShips] = useState<Ship[]>(()=>[
    {start:'A1',direction:'H',length:4},{start:'F1',direction:'H',length:3},{start:'A3',direction:'H',length:3},
    {start:'E3',direction:'H',length:2},{start:'H3',direction:'H',length:2},{start:'A5',direction:'H',length:2},
    ...['D5','F5','H5','J5'].map(start=>({start,direction:'H' as const,length:1})),
  ]);
  const footprints = ships.map(occupied);
  const conflict = footprints.some((a,i)=>!a.length || footprints.slice(0,i).some(b=>a.some(x=>b.some(y=>Math.abs(x%10-y%10)<=1 && Math.abs(Math.floor(x/10)-Math.floor(y/10))<=1))));
  const [active,setActive]=useState(0);
  const change=(index:number,patch:Partial<Ship>)=>setShips(s=>s.map((v,i)=>i===index?{...v,...patch}:v));
  return <div className="human-composer">
    <h3>Расставьте свой флот</h3><p>Выберите корабль, затем его начальную клетку. Корабли не должны касаться друг друга.</p>
    <div className="human-puzzle fleet-editor" style={{gridTemplateColumns:'repeat(10,1fr)'}}>
      {cells.map((cell,i)=><button type="button" key={cell} disabled={disabled} aria-label={'Клетка '+cell} className={footprints.some(a=>a.includes(i))?'filled':''} onClick={()=>change(active,{start:cell})}>{cell}</button>)}
    </div>
    {ships.map((ship,i)=><div className="human-ship" key={i}>
      <button type="button" className={'button '+(active===i?'primary':'secondary')} onClick={()=>setActive(i)} disabled={disabled}>{ship.length} палуб · {ship.start}</button>
      <select aria-label={'Направление корабля '+(i+1)} value={ship.direction} disabled={disabled} onChange={e=>change(i,{direction:e.target.value as Ship['direction']})}>{Object.entries(directions).map(([v,n])=><option key={v} value={v}>{n}</option>)}</select>
    </div>)}
    {conflict && <p role="alert">Корабли пересекаются, касаются или выходят за поле.</p>}
    <button type="button" className="button secondary" disabled={disabled||conflict} onClick={()=>select({type:'place_fleet',ships})}>Выбрать расстановку</button>
  </div>;
}
function StrategoSetup({bounds,disabled,select}:FormProps) {
  const stock=numbers(bounds.ranks), order=numbers(bounds.order);
  const [ranks,setRanks]=useState(()=>[...stock]);
  const count=(arr:number[],rank:number)=>arr.filter(n=>n===rank).length;
  const valid=ranks.length===40 && rankNames.every((_,i)=>count(ranks,i)===count(stock,i));
  const shuffle=()=>setRanks(old=>{const a=[...old]; for(let i=a.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[a[i],a[j]]=[a[j],a[i]];}return a;});
  return <div className="human-composer"><h3>Расставьте 40 фигур</h3><p>Количество каждого ранга должно соответствовать запасу.</p>
    <button type="button" className="button secondary" disabled={disabled} onClick={shuffle}>Перемешать расстановку</button>
    <div className="human-ranks">{ranks.map((rank,i)=><label key={i}>Клетка {order[i]}<select value={rank} disabled={disabled} onChange={e=>setRanks(old=>old.map((n,j)=>j===i?Number(e.target.value):n))}>{rankNames.map((name,n)=><option key={n} value={n}>{name}</option>)}</select></label>)}</div>
    <p>{rankNames.map((name,n)=>name+': '+count(ranks,n)+'/'+count(stock,n)).join(' · ')}</p>
    <button type="button" className="button secondary" disabled={disabled||!valid} onClick={()=>select({type:'setup',ranks})}>Выбрать расстановку</button>
  </div>;
}
function Puzzle({game,board,disabled,select}:FormProps) {
  const sudoku=game==='sudoku', width=sudoku?9:7, givens=sudoku?numbers(board.puzzle):[];
  const [values,setValues]=useState(()=>sudoku?list(81).map(i=>givens[i]??0):Array<number>(49).fill(0));
  const rows=Array.isArray(board.rows)?board.rows:[], cols=Array.isArray(board.cols)?board.cols:[];
  const change=(i:number,n:number)=>setValues(old=>old.map((v,j)=>i===j?n:v));
  return <div className="human-composer"><h3>{sudoku?'Заполните судоку':'Закрасьте нонограмму'}</h3>
    {!sudoku && <div className="human-clues"><small>Столбцы: {cols.map(v=>Array.isArray(v)?v.join(' '):String(v)).join(' | ')}</small><small>Строки: {rows.map(v=>Array.isArray(v)?v.join(' '):String(v)).join(' | ')}</small></div>}
    <div className="human-puzzle" style={{gridTemplateColumns:'repeat('+width+',1fr)'}}>{values.map((v,i)=>sudoku?<input key={i} inputMode="numeric" aria-label={'Строка '+(Math.floor(i/9)+1)+', столбец '+(i%9+1)} maxLength={1} className={givens[i]?'given':''} disabled={disabled||!!givens[i]} value={v||''} onChange={e=>{const t=e.target.value;if(/^([1-9])?$/.test(t))change(i,Number(t));}}/>:<button key={i} type="button" className={v?'filled':''} disabled={disabled} aria-label={'Строка '+(Math.floor(i/7)+1)+', столбец '+(i%7+1)} aria-pressed={!!v} onClick={()=>change(i,1-v)}>{v?'■':'·'}</button>)}</div>
    <button type="button" className="button secondary" disabled={disabled||(sudoku&&values.some(v=>!v))} onClick={()=>select({type:'solve',board:values})}>Выбрать решение</button>
    <small>Движок принимает одну завершённую попытку. Проверьте решение перед подтверждением.</small>
  </div>;
}
function Guess({game,bounds,disabled,select}:FormProps) {
  const word=game==='wordle', length=word?5:4, [guess,setGuess]=useState('');
  const alphabet=String(bounds.alphabet??'');
  const valid=guess.length===length && (word?/^[a-z]{5}$/.test(guess):[...guess].every(c=>alphabet.includes(c))) && (!bounds.distinct||new Set(guess).size===length) && !(Array.isArray(bounds.alreadyGuessed)&&bounds.alreadyGuessed.includes(guess));
  return <div className="human-composer"><label>{word?'Английское слово':'Ваш код'}<input aria-label={word?'Слово':'Код'} autoComplete="off" inputMode={word?'text':'numeric'} maxLength={length} disabled={disabled} value={guess} onChange={e=>setGuess(e.target.value.toLowerCase())}/></label>
    <small>{word?'Пять латинских букв':alphabet+' · '+(bounds.distinct?'без повторов':'повторы разрешены')}</small>
    <button type="button" className="button secondary" disabled={disabled||!valid} onClick={()=>select(word?{type:'guess',word:guess}:{type:'guess',guess})}>Выбрать попытку</button></div>;
}
function Bet({bounds,disabled,select}:FormProps) {
  const type=Object.hasOwn(bounds,'raise_to')?'raise_to':'bet_to', limit=dict(bounds[type]);
  const min=Number(limit.min_total),max=Number(limit.max_total);
  const [amount,setAmount]=useState(String(min));
  if(!Number.isFinite(min)||!Number.isFinite(max))return null;
  const n=Number(amount);
  return <div className="human-composer"><label>{type==='raise_to'?'Повысить до':'Поставить до'}<input type="number" min={min} max={max} step={1} value={amount} disabled={disabled} onChange={e=>setAmount(e.target.value)}/></label>
    <small>От {min} до {max} фишек (общая ставка).</small><button type="button" className="button secondary" disabled={disabled||!Number.isInteger(n)||n<min||n>max} onClick={()=>select({type,amount:n})}>Выбрать ставку</button></div>;
}
function Blokus({bounds,disabled,select}:FormProps) {
  const pieces=(Array.isArray(bounds.orientations)?bounds.orientations:[]) as {piece:number;orientations:number[][][]}[];
  const [piece,setPiece]=useState(pieces[0]?.piece??0),[orientation,setOrientation]=useState(0),[index,setIndex]=useState('');
  const shape=pieces.find(p=>p.piece===piece)?.orientations[orientation]??[];
  const anchor=Number(index);
  const valid=index!==''&&Number.isInteger(anchor)&&anchor>=0&&anchor<196&&shape.length>0&&shape.every(([dx,dy])=>anchor%14+dx<14&&Math.floor(anchor/14)+dy<14);
  return <div className="human-composer"><h3>Своё размещение фигуры</h3>
    <label>Фигура<select value={piece} disabled={disabled} onChange={e=>{setPiece(Number(e.target.value));setOrientation(0);}}>{pieces.map(p=><option key={p.piece} value={p.piece}>Фигура {p.piece}</option>)}</select></label>
    <label>Поворот / отражение<select value={orientation} disabled={disabled} onChange={e=>setOrientation(Number(e.target.value))}>{pieces.find(p=>p.piece===piece)?.orientations.map((_,i)=><option key={i} value={i}>Вариант {i+1}</option>)}</select></label>
    <div className="human-shape">{list(25).map(i=><span key={i} className={shape.some(([x,y])=>x===i%5&&y===4-Math.floor(i/5))?'filled':''}/>)}</div>
    <label>Нижняя левая клетка (0–195)<input type="number" min={0} max={195} value={index} disabled={disabled} onChange={e=>setIndex(e.target.value)}/></label>
    <button type="button" className="button secondary" disabled={disabled||!valid} onClick={()=>select({type:'place',piece,orientation,index:anchor})}>Выбрать размещение</button>
  </div>;
}
export function HumanForms(props:FormProps) {
  const {game,bounds}=props;
  if(game==='battleship'&&bounds.type==='place_fleet')return <Fleet {...props}/>;
  if(game==='stratego'&&bounds.phase==='setup')return <StrategoSetup {...props}/>;
  if(game==='sudoku'||game==='nonogram')return <Puzzle {...props}/>;
  if(game==='wordle'||game==='bulls'||game==='mastermind')return <Guess {...props}/>;
  if(game==='holdem'&&(bounds.bet_to||bounds.raise_to))return <Bet {...props}/>;
  if(game==='blokus'&&Array.isArray(bounds.orientations))return <Blokus {...props}/>;
  return null;
}
