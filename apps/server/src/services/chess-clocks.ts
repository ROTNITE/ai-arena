import { chessTimeControlSchema,type ChessTimeControl,type ChessClockView } from '../../../../packages/core/src/chess-clock.js';
import { json,type Store } from '../db/store.js';

type Row={session_id:string;control:string;white_ms:number;black_ms:number;seat:0|1;running:number;started:number;anchor_ms:number;delay_ms?:number};
// The database stores checkpoints, never client timestamps. Runtime elapsed
// time is monotonic. On restart a running game is paused at its last durable
// checkpoint, so a computer shutdown does not consume the whole bank.
export class ChessClocks {
  readonly supported:boolean;
  private readonly hasDelay:boolean;
  constructor(private store:Store,private now:()=>number=()=>performance.now()){
    const version=Number(store.get<{user_version:number}>('PRAGMA user_version')?.user_version);
    this.supported=version>=5;this.hasDelay=version>=6;
  }
  runningIds(){return this.supported?this.store.all<{session_id:string}>('SELECT session_id FROM chess_clocks WHERE running=1').map(r=>r.session_id):[];}
  recover(){
    if(!this.supported)return;
    this.store.run("UPDATE matches SET status='PAUSED' WHERE status='IN_PROGRESS' AND id IN (SELECT s.match_id FROM game_sessions s JOIN chess_clocks c ON c.session_id=s.id WHERE s.status='IN_PROGRESS' AND c.started=1)");
    this.store.run('UPDATE chess_clocks SET running=0 WHERE running=1');
  }
  create(id:string,control:ChessTimeControl,seat:0|1){
    const ms=control.baseSeconds*1000;
    if(this.hasDelay)this.store.run('INSERT INTO chess_clocks(session_id,control,white_ms,black_ms,seat,running,started,anchor_ms,delay_ms) VALUES(?,?,?,?,?,0,0,?,?)',id,json(control),ms,ms,seat,Math.floor(this.now()),(control.delaySeconds??0)*1000);
    else this.store.run('INSERT INTO chess_clocks(session_id,control,white_ms,black_ms,seat,running,started,anchor_ms) VALUES(?,?,?,?,?,0,0,?)',id,json(control),ms,ms,seat,Math.floor(this.now()));
  }
  read(id:string):ChessClockView|undefined{
    if(!this.supported)return;
    const r=this.store.get<Row>('SELECT * FROM chess_clocks WHERE session_id=?',id);
    if(!r)return;
    const remainingMs:[number,number]=[r.white_ms,r.black_ms];
    const elapsed=r.running?Math.max(0,Math.floor(this.now())-r.anchor_ms):0;
    const delay=r.delay_ms??0;
    remainingMs[r.seat]=Math.max(0,remainingMs[r.seat]-Math.max(0,elapsed-delay));
    return {control:chessTimeControlSchema.parse(JSON.parse(r.control)),remainingMs,activeSeat:r.seat,running:!!r.running,started:!!r.started,delayRemainingMs:Math.max(0,delay-elapsed)};
  }
  write(id:string,clock:ChessClockView){
    const fields=[...clock.remainingMs,clock.activeSeat,Number(clock.running),Number(clock.started),Math.floor(this.now())];
    if(this.hasDelay)this.store.run('UPDATE chess_clocks SET white_ms=?,black_ms=?,seat=?,running=?,started=?,anchor_ms=?,delay_ms=? WHERE session_id=?',...fields,clock.delayRemainingMs??0,id);
    else this.store.run('UPDATE chess_clocks SET white_ms=?,black_ms=?,seat=?,running=?,started=?,anchor_ms=? WHERE session_id=?',...fields,id);
  }
  pause(id:string){const c=this.read(id);if(c&&c.running)this.write(id,{...c,running:false});}
  resume(id:string,seat:0|1){const c=this.read(id);if(c&&!c.running){
    const remainingMs:[number,number]=[...c.remainingMs];
    // Quality mode gets another bounded attempt, not a new game or Elo result.
    if(c.control.mode==='per_move'&&remainingMs[seat]===0)remainingMs[seat]=c.control.baseSeconds*1000;
    this.write(id,{...c,remainingMs,activeSeat:seat,running:true,started:true});
  }}
  checkpoint(id:string){
    const row=this.store.get<Row>('SELECT * FROM chess_clocks WHERE session_id=?',id);
    if(!row?.running||this.now()-row.anchor_ms<1000)return;
    const c=this.read(id);if(c?.running)this.write(id,c);
  }
  settle(id:string,clock:ChessClockView,nextSeat:0|1,legalMove:boolean,movesMade:number,ongoing:boolean){
    const remainingMs:[number,number]=[...clock.remainingMs];
    if(legalMove){
      remainingMs[clock.activeSeat]+=clock.control.incrementSeconds*1000;
      const stage=clock.control.stage;
      if(stage&&movesMade===stage.afterMoves)remainingMs[clock.activeSeat]+=stage.bonusSeconds*1000;
    }
    if(ongoing&&legalMove&&clock.control.mode==='per_move')remainingMs[nextSeat]=clock.control.baseSeconds*1000;
    const delayRemainingMs=ongoing&&legalMove?(clock.control.delaySeconds??0)*1000:ongoing&&nextSeat===clock.activeSeat?clock.delayRemainingMs??0:0;
    this.write(id,{...clock,remainingMs,activeSeat:nextSeat,running:ongoing,delayRemainingMs});
  }
}
