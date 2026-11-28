import { useState } from 'react';
import { Board, type BoardEffect } from './Board.js';
import { actionRoute, advanceRoute, routesFor, routeOptions, type Action, type BoardInput } from './human-actions.js';
import type { GameId, LegalActionSpec } from '../../../../packages/core/src/game.js';

type Props={game:GameId;state:Action;flip?:boolean;effect?:BoardEffect;previous?:Action;legal:LegalActionSpec;selected?:unknown;select:(a:unknown)=>void};
function variant(a:Action) {
  if(a.promotion)return ({q:'Ферзь',r:'Ладья',b:'Слон',n:'Конь'} as Record<string,string>)[String(a.promotion)]??String(a.promotion);
  if(typeof a.promote==='boolean')return a.promote?'Превратить':'Без превращения';
  if(a.type==='drop'&&a.piece!==undefined)return 'Выставить '+a.piece;
  if(a.type==='take')return 'Взять '+a.count;
  if(a.type==='place'&&a.quadrant!==undefined)return 'Квадрант '+a.quadrant+' · '+(a.direction===1?'↻':'↺');
  if(a.type==='place'&&a.kind!==undefined)return ({flat:'Плоский',wall:'Стена',cap:'Камень'} as Record<string,string>)[String(a.kind)]??String(a.kind);
  if(a.type==='spread')return 'Перенести '+String(a.direction)+' · '+(Array.isArray(a.drops)?a.drops.join(' / '):String(a.drops));
  if(a.piece!==undefined)return 'Фигура '+a.piece+' · вариант '+a.orientation;
  return Object.entries(a).filter(([k,v])=>k!=='type'&&v!==null).map(([k,v])=>k+' '+String(v)).join(' · ');
}
export function HumanBoard({game,state,flip,effect,previous,legal,selected,select}:Props) {
  const [prefix,setPrefix]=useState<string[]>([]);
  const routes=routesFor(game,legal);
  const {targets,exact}=routeOptions(routes,prefix);
  const initial=routeOptions(routes,[]).targets;
  const clickable=new Set([...targets,...initial]);
  const selectedRoute=selected&&typeof selected==='object'&&!Array.isArray(selected)?actionRoute(game,selected as Action):[];
  const input:BoardInput|undefined=routes.length?{
    targets:clickable, selected:selectedRoute.length?selectedRoute:prefix,
    onCell:key=>{
      const next=advanceRoute(routes,prefix,key);
      if(next===prefix)return;
      setPrefix(next);
      const options=routeOptions(routes,next);
      select(options.exact.length===1&&options.targets.size===0?options.exact[0]:undefined);
    },
  }:undefined;
  return <div className="human-board" tabIndex={game==='tiles2048'||game==='sokoban'?0:undefined} onKeyDown={event=>{
    if(event.target!==event.currentTarget||!['tiles2048','sokoban'].includes(game))return;
    const direction=({ArrowUp:'up',ArrowDown:'down',ArrowLeft:'left',ArrowRight:'right'} as Record<string,string>)[event.key];
    if(!direction)return;
    event.preventDefault();const choice=legal.choices?.find(a=>a&&typeof a==='object'&&'direction' in a&&a.direction===direction);
    if(choice)select(choice);
  }}>
    <Board game={game} state={state} flip={flip} effect={effect} previous={previous} input={input}/>
    {(game==='tiles2048'||game==='sokoban')&&<p className="muted">Нажмите на поле и используйте стрелки или кнопки направления справа.</p>}
    {routes.length>0&&<div className="human-board-actions">
      <small>{prefix.length?(targets.size?'Выберите следующую клетку':exact.length>1?'Уточните вариант хода':'Ход выбран. Подтвердите его справа.'):'Нажмите на подсвеченную клетку, фигуру или край.'}</small>
      {(prefix.length>0||selected!==undefined)&&<button type="button" className="button secondary" onClick={()=>{setPrefix([]);select(undefined);}}>Сбросить выбор</button>}
      {exact.length>0&&(exact.length>1||targets.size>0)&&<div className="human-choices" aria-label="Варианты хода">{exact.map((a,i)=><button type="button" key={i} className={'button '+(JSON.stringify(a)===JSON.stringify(selected)?'primary':'secondary')} onClick={()=>select(a)}>{variant(a)}</button>)}</div>}
    </div>}
  </div>;
}
