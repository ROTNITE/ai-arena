import {useEffect,useRef} from 'react';
import {Cube,Renderer,parse,type Cubie} from '../../../../packages/core/src/cubic-engine.js';

export function CubeCanvas({initial,moves,label,immediate=false}:{initial:Cubie[];moves:string[];label:string;immediate?:boolean}){
 const canvas=useRef<HTMLCanvasElement>(null),target=useRef(moves),renderer=useRef<Renderer|null>(null);
 const instant=useRef(immediate);
 const start=useRef(initial),drag=useRef<{x:number;y:number}|null>(null);
 useEffect(()=>{target.current=moves;instant.current=immediate},[moves,immediate]);
 useEffect(()=>{
  const el=canvas.current;if(!el)return;
  const cube=new Cube();cube.cubies=structuredClone(start.current);
  const view=new Renderer(el,cube);renderer.current=view;
  const reduced=window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let applied:string[]=[],animation:{move:string;since:number}|null=null,frame=0,last=0,previous:string[]|undefined;
  const resize=new ResizeObserver(()=>view.resize());resize.observe(el);
  const tick=(now:number)=>{
   const desired=target.current;
   if((previous!==desired&&(applied.length>desired.length||applied.some((m,i)=>m!==desired[i])||(animation&&animation.move!==desired[applied.length])))||(instant.current&&animation)){
    cube.cubies=structuredClone(start.current);applied=[];animation=null;
    for(const m of desired){cube.apply(m);applied.push(m)}
    view.dirty=true;
   }
   previous=desired;
   if(!animation&&applied.length<desired.length){
    const remaining=desired.length-applied.length;
    // Scrubbing/reduced motion is immediate; live batches animate without affecting judging.
    if(instant.current||reduced||remaining>80){for(const m of desired.slice(applied.length)){cube.apply(m);applied.push(m)}view.dirty=true;}
    else animation={move:desired[applied.length],since:now};
   }
   view.update(Math.min(50,now-last),reduced);last=now;
   if(animation){
    const move=parse(animation.move),duration=desired.length-applied.length>15?40:105,progress=Math.min(1,(now-animation.since)/duration);
    if(progress>=1){cube.apply(animation.move);applied.push(animation.move);animation=null;view.render()}
    else{const ease=progress*progress*(3-2*progress);view.render({axis:move.axis,layer:move.layer,angle:move.sign*move.count*Math.PI/2*ease})}
   }else if(view.dirty)view.render();
   frame=requestAnimationFrame(tick);
  };
  frame=requestAnimationFrame(tick);
  return()=>{cancelAnimationFrame(frame);resize.disconnect();renderer.current=null};
 },[]);
 return <canvas ref={canvas} className="cube-canvas" role="img" aria-label={label} tabIndex={0}
  onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);drag.current={x:e.clientX,y:e.clientY}}}
  onPointerMove={e=>{if(drag.current){renderer.current?.orbit(e.clientX-drag.current.x,e.clientY-drag.current.y);drag.current={x:e.clientX,y:e.clientY}}}}
  onPointerUp={()=>{drag.current=null}} onPointerCancel={()=>{drag.current=null}} onLostPointerCapture={()=>{drag.current=null}}
  onKeyDown={e=>{const v=renderer.current;if(!v)return;switch(e.key){case 'ArrowLeft':v.orbit(-20,0);break;case 'ArrowRight':v.orbit(20,0);break;case 'ArrowUp':v.orbit(0,-20);break;case 'ArrowDown':v.orbit(0,20);break;case '+':v.zoom(-.1);break;case '-':v.zoom(.1);break;case 'Home':v.setView();break;default:return}e.preventDefault()}}/>;
}
