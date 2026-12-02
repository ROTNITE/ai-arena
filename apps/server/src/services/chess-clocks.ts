import { chessTimeControlSchema,type ChessTimeControl,type ChessClockView } from '../../../../packages/core/src/chess-clock.js';
import { json,type Store } from '../db/store.js';

type Row={session_id:string;control:string;white_ms:number;black_ms:number;seat:0|1;running:number;started:number};
// The database stores checkpoints, never client timestamps. Runtime elapsed
// time is monotonic. On restart a running game is paused at its last durable
// checkpoint, so a computer shutdown does not consume the whole bank.
export class ChessClocks {
  private anchors=new Map<string,number>();
  readonly supported:boolean;
  constructor(private store:Store,private now:()=>number=()=>performance.now()){
    this.supported=Number(store.get<{user_version:number}>('PRAGMA user_version')?.user_version)>=5;
  }
  runningIds(){return this.supported?this.store.all<{session_id:string}>('SELECT session_id FROM chess_clocks WHERE running=1').map(r=>r.session_id):[];}
  recover(){
    if(!this.supported)return;
    for(const id of this.runningIds()){
      this.store.run("UPDATE matches SET status='PAUSED' WHERE status='IN_PROGRESS' AND id=(SELECT match_id FROM game_sessions WHERE id=? AND status='IN_PROGRESS')",id);
      this.store.run('UPDATE chess_clocks SET running=0 WHERE session_id=?',id);
    }
    this.anchors.clear();
  }
  create(id:string,control:ChessTimeControl,seat:0|1){
    const ms=control.baseSeconds*1000;
    this.store.run('INSERT INTO chess_clocks VALUES(?,?,?,?,?,0,0)',id,json(control),ms,ms,seat);
  }
  read(id:string):ChessClockView|undefined{
    if(!this.supported)return;
    const r=this.store.get<Row>('SELECT * FROM chess_clocks WHERE session_id=?',id);
    if(!r)return;
    const remainingMs:[number,number]=[r.white_ms,r.black_ms];
    const anchor=this.anchors.get(id);
    if(r.running&&anchor!==undefined)remainingMs[r.seat]=Math.max(0,remainingMs[r.seat]-Math.max(0,Math.floor(this.now()-anchor)));
    return {control:chessTimeControlSchema.parse(JSON.parse(r.control)),remainingMs,activeSeat:r.seat,running:!!r.running&&anchor!==undefined,started:!!r.started};
  }
  write(id:string,clock:ChessClockView){
    this.store.run('UPDATE chess_clocks SET white_ms=?,black_ms=?,seat=?,running=?,started=? WHERE session_id=?',
      ...clock.remainingMs,clock.activeSeat,Number(clock.running),Number(clock.started),id);
    if(clock.running)this.anchors.set(id,this.now());else this.anchors.delete(id);
  }
  pause(id:string){const c=this.read(id);if(c&&c.running)this.write(id,{...c,running:false});}
  resume(id:string,seat:0|1){const c=this.read(id);if(c&&!c.running)this.write(id,{...c,activeSeat:seat,running:true,started:true});}
  checkpoint(id:string){
    const anchor=this.anchors.get(id);
    if(anchor===undefined||this.now()-anchor<1000)return;
    const c=this.read(id);if(c?.running)this.write(id,c);
  }
  settle(id:string,clock:ChessClockView,nextSeat:0|1,legalMove:boolean,movesMade:number,ongoing:boolean){
    const remainingMs:[number,number]=[...clock.remainingMs];
    if(legalMove){
      remainingMs[clock.activeSeat]+=clock.control.incrementSeconds*1000;
      const stage=clock.control.stage;
      if(stage&&movesMade===stage.afterMoves)remainingMs[clock.activeSeat]+=stage.bonusSeconds*1000;
    }
    this.write(id,{...clock,remainingMs,activeSeat:nextSeat,running:ongoing});
  }
}
