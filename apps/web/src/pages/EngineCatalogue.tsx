import {useState} from 'react';
import {engineProfiles,type EngineGame} from '../../../../packages/shared/src/engine-profiles.js';
import {post} from '../api.js';
import {ErrorNotice} from '../ui.js';
export function EngineCatalogue({game,onImport}:{game?:EngineGame;onImport:(ids:string[])=>void}){
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const [choice,setChoice]=useState<EngineGame>('chess');
  const selected=game??choice;
  async function load(){setBusy(true);setError('');try{const result=await post<{ids:string[]}>('/participants/engines',{ids:engineProfiles.filter(p=>p.game===selected).map(p=>p.id)});onImport(result.ids);}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
  return <section className="panel form"><h2>Локальные движки</h2>{!game&&<label>Дисциплина<select value={choice} onChange={e=>setChoice(e.target.value as EngineGame)}><option value="chess">Шахматы</option><option value="draughts">Русские шашки</option></select></label>}
    <small>{selected==='chess'?'Stockfish: установите движок через scripts/windows-stockfish.ps1.':'Русские шашки: поиск negamax/alpha-beta, обязательные цепочки взятий, без внешних зависимостей.'} Восемь уровней от новичка до максимума. Не калиброваны по Elo.</small>
    <button type="button" className="button secondary" disabled={busy} onClick={()=>void load()}>{busy?'Импорт…':'Добавить 8 уровней · '+(selected==='chess'?'Stockfish':'Шашки')}</button><ErrorNotice>{error}</ErrorNotice></section>;
}
