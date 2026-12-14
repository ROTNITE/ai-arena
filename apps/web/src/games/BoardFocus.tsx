import {useEffect,useRef,useState,type ReactNode} from 'react';
import {Maximize,Minimize} from 'lucide-react';
export function BoardFocus({children,confirm,canConfirm=false}:{children:ReactNode;confirm?:()=>Promise<void>;canConfirm?:boolean}){
  const box=useRef<HTMLDivElement>(null),[focused,setFocused]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const toggle=async()=>{if(focused){setFocused(false);if(document.fullscreenElement===box.current)await document.exitFullscreen().catch(()=>undefined);return;}
    setFocused(true);try{await box.current?.requestFullscreen?.();}catch{/* CSS fallback */}};
  useEffect(()=>{const sync=()=>{if(document.fullscreenElement!==box.current)setFocused(false);};
    const escape=(event:KeyboardEvent)=>{if(event.key==='Escape')setFocused(false);};
    document.addEventListener('fullscreenchange',sync);document.addEventListener('keydown',escape);
    return()=>{document.removeEventListener('fullscreenchange',sync);document.removeEventListener('keydown',escape);};
  },[]);
  return <div ref={box} className={'board-focus'+(focused?' focused':'')}>
    {children}<button type="button" className="icon-button board-focus-toggle" aria-label={focused?'Выйти из полноэкранного режима':'Доска на весь экран'} title={focused?'Выйти · Esc':'Доска на весь экран'} onClick={()=>void toggle()}>{focused?<Minimize size={19}/>:<Maximize size={19}/>}</button>
    {focused&&confirm&&<div className="board-focus-actions"><button type="button" className="button primary" disabled={!canConfirm||busy} onClick={async()=>{if(busy)return;setBusy(true);setError('');try{await confirm();}catch(e){setError((e as Error).message);}finally{setBusy(false);}}}>Сделать ход</button>{error&&<small role="alert">{error}</small>}</div>}
  </div>;
}
