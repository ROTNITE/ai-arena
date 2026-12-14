import {fixWebmDuration} from '@fix-webm-duration/fix';
import {cubeElapsedMs,cubeFromBoard,cubeReplayMoveCount,cubeFacelets,type CubeLane,type CubeRound} from '../../../../packages/core/src/cube-race.js';
import {Renderer,PALETTES,type Face} from '../../../../packages/core/src/cubic-engine.js';
export const cubeVideoMime=()=>['video/webm;codecs=vp9','video/webm;codecs=vp8','video/webm'].find(type=>typeof MediaRecorder!=='undefined'&&MediaRecorder.isTypeSupported(type));
export function cubeStopwatch(ms:number){
 const n=Math.max(0,Math.floor(ms/1000));return [Math.floor(n/3600),Math.floor(n/60)%60,n%60].map(v=>String(v).padStart(2,'0')).join(':')+'.'+Math.floor(ms%1000/100);
}
type Options={lane:CubeLane;round:CubeRound;name:string;showTime:boolean;showPosition:boolean;signal:AbortSignal;progress:(value:number)=>void};
// The authoritative server timeline survives browser closure. Video is a local
// rendering of it, at the recorded speed, with no artificial title cards.
export async function recordCubeVideo({lane,round,name,showTime,showPosition,signal,progress}:Options):Promise<Blob|undefined>{
 const type=cubeVideoMime(),timeline=lane.timeline,duration=cubeElapsedMs(lane);
 if(!type)throw new Error('Браузер не поддерживает запись WebM. Откройте арену в Chromium.');
 if(!timeline||lane.elapsedSince!==undefined||duration<=0)throw new Error('Запись ещё не завершена.');
 signal.throwIfAborted();
 if(document.visibilityState!=='visible')throw new Error('Откройте вкладку арены для экспорта видео.');
 const width=1920,height=1080,canvas=document.createElement('canvas'),mesh=document.createElement('canvas');
 canvas.width=width;canvas.height=height;
 const output=canvas.getContext('2d');
 if(!output||!canvas.captureStream)throw new Error('Canvas captureStream недоступен.');
 mesh.style.cssText='position:fixed;left:-10000px;top:0;width:1920px;height:900px;pointer-events:none';
 document.body.appendChild(mesh);
 let stream:MediaStream|undefined,recorder:MediaRecorder|undefined,timer:number|undefined,finishTimer:number|undefined;
 let aborted=false,finished=false,started=0,applied=0;
 const chunks:Blob[]=[];
 const stop=()=>{window.clearInterval(timer);window.clearTimeout(finishTimer);if(recorder&&recorder.state!=='inactive')recorder.stop()};
 const abort=()=>{aborted=true;stop()};
 const hidden=()=>{if(document.visibilityState!=='visible'){aborted=true;stop()}};
 signal.addEventListener('abort',abort,{once:true});
 document.addEventListener('visibilitychange',hidden);
 try{
  const cube=cubeFromBoard(round.initial),view=new Renderer(mesh,cube);
  view.setQuality('eco');view.render();
  const draw=(elapsed:number)=>{
   const count=cubeReplayMoveCount(timeline,elapsed);
   if(count>applied){while(applied<count)cube.apply(lane.moves[applied++]);view.render()}
   output.fillStyle='#10141d';output.fillRect(0,0,width,height);
   output.drawImage(mesh,0,95,width,900);
   output.textAlign='center';output.fillStyle='#f1f4fb';output.font='600 36px system-ui';
   output.fillText(name,width/2,55,width-160);
   if(showTime){output.font='600 74px ui-monospace,monospace';output.fillText(cubeStopwatch(elapsed),width/2,143);}
   if(showPosition){
    output.font='500 30px system-ui';output.fillText(cube.progress()+'/54 · '+applied+' ходов',width/2,height-52);
    const net=cubeFacelets(cube),faces:[Face,number,number][]=[['U',1,0],['L',0,1],['F',1,1],['R',2,1],['B',3,1],['D',1,2]];
    const size=18,gap=2,step=(size+gap)*3+5,x0=width-310,y0=height-245;
    for(const [face,x,y] of faces)for(let k=0;k<9;k++){
     output.fillStyle=PALETTES.classic[net[face][k] as Face];
     output.fillRect(x0+x*step+(k%3)*(size+gap),y0+y*step+Math.floor(k/3)*(size+gap),size,size);
    }
   }
  };
  draw(0);
  stream=canvas.captureStream(0);
  const track=stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack;
  if(typeof track?.requestFrame!=='function')throw new Error('Захват отдельных кадров недоступен. Откройте арену в Chromium.');
  const recording=new MediaRecorder(stream,{mimeType:type,videoBitsPerSecond:3_000_000});recorder=recording;
  await new Promise<void>((resolve,reject)=>{
   recording.ondataavailable=event=>{if(event.data.size)chunks.push(event.data)};
   recording.onstop=()=>resolve();
   recording.onerror=()=>{stop();reject(new Error('MediaRecorder не смог сохранить видео.'))};
   const capture=()=>{
    if(aborted||signal.aborted){stop();return}
    try{
     const elapsed=Math.min(duration,Math.max(0,performance.now()-started));
     draw(elapsed);track.requestFrame();progress(Math.min(99,Math.floor(elapsed/duration*100)));
     if(elapsed>=duration&&!finished){finished=true;window.clearInterval(timer);finishTimer=window.setTimeout(stop,34)}
    }catch(error){stop();reject(error)}
   };
   started=performance.now();recording.start(1000);
   track.requestFrame();timer=window.setInterval(capture,1000/30);
  });
  if(signal.aborted)return;
  if(aborted)throw new Error('Экспорт остановлен: вкладка была скрыта. Запись сборки сохранена.');
  const video=new Blob(chunks,{type:'video/webm'});
  if(!video.size)throw new Error('Видеофайл пуст.');
  progress(100);
  return await fixWebmDuration(video,duration,{logger:false});
 }finally{
  stop();stream?.getTracks().forEach(t=>t.stop());mesh.remove();
  signal.removeEventListener('abort',abort);document.removeEventListener('visibilitychange',hidden);
 }
}
