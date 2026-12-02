import { z } from 'zod';

export const chessTimeControlSchema=z.strictObject({
  baseSeconds:z.number().int().min(15).max(10800),
  incrementSeconds:z.number().int().min(0).max(120),
  autoPauseSeconds:z.number().int().min(0).max(1800).refine(n=>n===0||n>=5).optional(),
  delaySeconds:z.number().int().min(0).max(10).optional(),
  mode:z.literal('per_move').optional(),
  stage:z.strictObject({afterMoves:z.number().int().min(10).max(100),bonusSeconds:z.number().int().min(1).max(10800)}).optional(),
}).refine(c=>c.mode!=='per_move'||(c.baseSeconds<=300&&c.incrementSeconds===0&&!c.stage&&!c.autoPauseSeconds),{message:'Режим качества использует 15–300 секунд на ход, без инкремента и отдельного транспортного предела.'});
export type ChessTimeControl=z.infer<typeof chessTimeControlSchema>;
export type ChessClockView={control:ChessTimeControl;remainingMs:[number,number];activeSeat:0|1;running:boolean;started:boolean;delayRemainingMs?:number};
export const chessTimePresets = [
  {id:'hyper-15',group:'Гиперпуля',baseSeconds:15,incrementSeconds:0},
  {id:'hyper-30',group:'Гиперпуля',baseSeconds:30,incrementSeconds:0},
  {id:'bullet-1',group:'Пуля',baseSeconds:60,incrementSeconds:0},
  {id:'bullet-1-1',group:'Пуля',baseSeconds:60,incrementSeconds:1},
  {id:'bullet-2-1',group:'Пуля',baseSeconds:120,incrementSeconds:1},
  {id:'blitz-3',group:'Блиц',baseSeconds:180,incrementSeconds:0},
  {id:'blitz-3-2',group:'Блиц',baseSeconds:180,incrementSeconds:2},
  {id:'blitz-5',group:'Блиц',baseSeconds:300,incrementSeconds:0},
  {id:'blitz-5-3',group:'Блиц',baseSeconds:300,incrementSeconds:3},
  {id:'rapid-10',group:'Рапид (онлайн)',baseSeconds:600,incrementSeconds:0},
  {id:'rapid-10-5',group:'Рапид',baseSeconds:600,incrementSeconds:5},
  {id:'rapid-15-10',group:'Рапид',baseSeconds:900,incrementSeconds:10},
  {id:'rapid-20',group:'Рапид',baseSeconds:1200,incrementSeconds:0},
  {id:'rapid-25-10',group:'Рапид',baseSeconds:1500,incrementSeconds:10},
  {id:'rapid-30',group:'Рапид',baseSeconds:1800,incrementSeconds:0},
  {id:'rapid-30-20',group:'Рапид',baseSeconds:1800,incrementSeconds:20},
  {id:'classical-45-15',group:'Классика',baseSeconds:2700,incrementSeconds:15},
  {id:'classical-60',group:'Классика',baseSeconds:3600,incrementSeconds:0},
  {id:'classical-60-30',group:'Классика',baseSeconds:3600,incrementSeconds:30},
  {id:'classical-90-30',group:'Классика',baseSeconds:5400,incrementSeconds:30},
  {id:'classical-90-40',group:'Классика',baseSeconds:5400,incrementSeconds:30,stage:{afterMoves:40,bonusSeconds:1800}},
] satisfies ({id:string;group:string}&ChessTimeControl)[];
export function chessControlKey(c:ChessTimeControl) {
  return [c.baseSeconds,c.incrementSeconds,c.stage?.afterMoves??0,c.stage?.bonusSeconds??0].join(':');
}
export const automaticTurnLimit=(c:ChessTimeControl)=>c.mode==='per_move'?0:c.autoPauseSeconds??120;
export const chessRatingKey=(c:ChessTimeControl)=>chessControlKey(c)+':auto'+automaticTurnLimit(c)+(c.delaySeconds?':delay'+c.delaySeconds:'')+(c.mode==='per_move'?':per_move':'');
export function chessControlLabel(c:ChessTimeControl) {
  const delay=c.delaySeconds?' · задержка '+c.delaySeconds+' с/ход':'';
  if(c.mode==='per_move')return c.baseSeconds+' с/ход'+delay+' · без Elo';
  const base=c.baseSeconds<60?c.baseSeconds+' с':String(c.baseSeconds/60)+' мин';
  return base+' + '+c.incrementSeconds+' с'+(c.stage?' · после '+c.stage.afterMoves+' ходов + '+c.stage.bonusSeconds/60+' мин':'')+delay;
}
export function chessCategory(c:ChessTimeControl) {
  if(c.mode==='per_move')return 'Качество игры';
  const preset=chessTimePresets.find(p=>chessControlKey(p)===chessControlKey(c));
  if(preset)return preset.group;
  const effective=c.baseSeconds+60*c.incrementSeconds+(c.stage&&c.stage.afterMoves<=60?c.stage.bonusSeconds:0);
  return effective<60?'Гиперпуля':effective<180?'Пуля':effective<=600?'Блиц':effective<3600?'Рапид':'Классика';
}
export function getChessControl(raw:unknown) {
  if(!raw||typeof raw!=='object'||!('timeControl' in raw)||raw.timeControl===undefined)return undefined;
  return chessTimeControlSchema.parse(raw.timeControl);
}
// Plan conservatively, preserving enough bank for future moves. The recommendation
// is not a second timeout; the actual hard deadline is the remaining total bank.
export function chessMoveBudget(clock:ChessClockView,seat:0|1,movesMade:number,automatic=false) {
  const remaining=Math.max(0,clock.remainingMs[seat]);
  const stage=clock.control.stage;
  const horizon=stage&&movesMade<stage.afterMoves?Math.max(1,stage.afterMoves-movesMade):Math.max(12,40-movesMade);
  const reserve=Math.min(remaining,Math.max(200,Math.min(3000,remaining*0.12)));
  const usable=Math.max(0,remaining-reserve);
  const cap=automatic?automaticTurnLimit(clock.control):0;
  const target=Math.min(usable,120000,cap?cap*1000:Infinity,Math.max(0,Math.floor(clock.control.mode==='per_move'?usable*0.6:usable/horizon+clock.control.incrementSeconds*750)));
  return {targetMs:Math.floor(target),hardLimitMs:Math.floor(remaining),reserveMs:Math.floor(reserve),movesToBudget:horizon};
}
export function clockPrompt(clock:ChessClockView,seat:0|1,movesMade:number,automatic=false,retry=false) {
  const b=chessMoveBudget(clock,seat,movesMade,automatic),cap=automatic?automaticTurnLimit(clock.control):0;
  const delay=clock.activeSeat===seat?clock.delayRemainingMs??0:0;
  const quality=clock.control.mode==='per_move';
  return [
    'РЕЖИМ: '+chessCategory(clock.control)+' ('+chessControlLabel(clock.control)+').',
    'WHITE_REMAINING_MS: '+Math.floor(clock.remainingMs[0]),
    'BLACK_REMAINING_MS: '+Math.floor(clock.remainingMs[1]),
    'YOUR_REMAINING_MS: '+b.hardLimitMs,
    'YOUR_SIDE: '+(seat===0?'WHITE':'BLACK'),
    'CLOCK_POLICY: '+(quality?'PER_MOVE_UNRATED':'CUMULATIVE_BANK'),
    'TURN_DELAY_REMAINING_MS: '+delay,
    'HARD_DEADLINE_MS: '+(b.hardLimitMs+delay),
    'INCREMENT_MS: '+clock.control.incrementSeconds*1000,
    'RECOMMENDED_MOVE_BUDGET_MS: '+b.targetMs,
    'RECOMMENDED_MOVE_BUDGET_SECONDS: '+(b.targetMs/1000).toFixed(1),
    ...(!quality?['ESTIMATED_MOVES_TO_BUDGET: '+b.movesToBudget]:[]),
    'TRANSPORT: '+(automatic?'AUTOMATIC':'MANUAL_TEXT'),
    ...(cap?['MAX_AUTOMATIC_WAIT_MS: '+(Math.min(cap*1000,b.hardLimitMs)+delay),'После транспортного предела запрос остановится и партия приостановится; потраченное время не возвращается.']:[]),
    ...(quality?['MOVE_LIMIT_MS: '+clock.control.baseSeconds*1000,'Это нерейтинговая оценка качества игры: бюджет на текущий ход, не банк партии. При истечении времени ход не принят; автоматический режим может повторить запрос один раз, затем поставить партию на паузу.']:[]),
    ...(retry?['RETRY: 1. Предыдущий запрос не завершился в срок. Не повторяй длительный анализ: используй текущую позицию, сразу выбери легальный ход и отправь ACTION.']:[]),
    ...(clock.control.stage?['STAGE_BONUS: '+clock.control.stage.bonusSeconds*1000+' ms after '+clock.control.stage.afterMoves+' legal moves by your side; YOUR_MOVES_DONE: '+movesMade]:[]),
    (clock.running?'Часы уже идут на твоём ходу.':'Часы ещё не запущены или приостановлены; перед отправкой запрос следует обновить.')+' Это снимок на момент отправки. Первые секунды хода в пределах TURN_DELAY_REMAINING_MS не уменьшают банк; остальное время передачи и генерации учитывается.',
    'ПРИОРИТЕТ: закончить легальный ход до дедлайна. Быстро проверь шахи, взятия, непосредственные угрозы и несколько кандидатов. Не проводи исчерпывающий перебор вариантов, не жди истечения лимита. Сначала выведи DECISION_ID и ACTION; не добавляй анализ и пояснения.',
    quality?'Не расходуй весь лимит на анализ: выбери ход до RECOMMENDED_MOVE_BUDGET_SECONDS.':'Сохраняй банк для будущих ходов. Целевой бюджет относится к текущему ходу, а не ко всей партии. После исчерпания банка судья фиксирует исход по времени; инкремент только за принятый легальный шахматный ход.',
    ...(b.hardLimitMs<=15000?['ЦЕЙТНОТ: меньше 15 секунд. Не начинай длинный анализ, сразу отправь ход.']:[]),
  ].join('\n');
}
export function attachChessClock(text:string,clock:ChessClockView,seat:0|1,movesMade:number,automatic=false,retry=false) {
  const block='\n[CHESS_CLOCK]\n'+clockPrompt(clock,seat,movesMade,automatic,retry)+'\n[/CHESS_CLOCK]\n';
  const cleaned=text.replace(/\n\[CHESS_CLOCK\]\n[\s\S]*?\n\[\/CHESS_CLOCK\]\n/g,'\n');
  const at=cleaned.indexOf('\n[RESPONSE_FORMAT]');
  return at<0?cleaned+block:cleaned.slice(0,at)+block+cleaned.slice(at);
}

// Lossless transport-only UCI encoding. Never change stored referee packets,
// unknown action fields or the JSON format required in the model's answer.
export function compactTimedChessPacket(text:string) {
  const opening='\n[LEGAL_ACTIONS]\n',closing='\n[/LEGAL_ACTIONS]';
  const at=text.indexOf(opening);if(at<0)return text;
  const start=at+opening.length,end=text.indexOf(closing,start);if(end<0)return text;
  try{
    const raw=JSON.parse(text.slice(start,end)) as Record<string,unknown>;
    if(!Array.isArray(raw.choices)||Object.keys(raw).some(k=>k!=='schema'&&k!=='choices'))return text;
    const moves:string[]=[],otherActions:unknown[]=[];
    for(const choice of raw.choices){
      if(!choice||typeof choice!=='object')return text;
      if(choice.type==='move'){
        if(Object.keys(choice).some(k=>!['type','from','to','promotion'].includes(k))||!(typeof choice.from==='string'&&typeof choice.to==='string'&&/^[a-h][1-8]$/.test(choice.from)&&/^[a-h][1-8]$/.test(choice.to))||(choice.promotion!=null&&!(typeof choice.promotion==='string'&&/^[qrbn]$/.test(choice.promotion))))return text;
        moves.push(choice.from+choice.to+(choice.promotion??''));
      }else{
        if(!['resign','offer_draw','accept_draw','decline_draw'].includes(choice.type)||Object.keys(choice).length!==1)return text;
        otherActions.push(choice);
      }
    }
    const compact={encoding:'UCI: первые две буквы/цифры — from, следующие две — to, пятый символ (если есть) — promotion. В ACTION верни JSON с type:move, from, to и promotion при превращении, а НЕ строку UCI.',moves,otherActions};
    return text.slice(0,start)+JSON.stringify(compact)+text.slice(end);
  }catch{return text;}
}
