import { z } from 'zod';

export const chessTimeControlSchema=z.strictObject({
  baseSeconds:z.number().int().min(15).max(10800),
  incrementSeconds:z.number().int().min(0).max(120),
  autoPauseSeconds:z.number().int().min(0).max(1800).refine(n=>n===0||n>=5).optional(),
  stage:z.strictObject({afterMoves:z.number().int().min(10).max(100),bonusSeconds:z.number().int().min(1).max(10800)}).optional(),
});
export type ChessTimeControl=z.infer<typeof chessTimeControlSchema>;
export type ChessClockView={control:ChessTimeControl;remainingMs:[number,number];activeSeat:0|1;running:boolean;started:boolean};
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
export const automaticTurnLimit=(c:ChessTimeControl)=>c.autoPauseSeconds??120;
export const chessRatingKey=(c:ChessTimeControl)=>chessControlKey(c)+':auto'+automaticTurnLimit(c);
export function chessControlLabel(c:ChessTimeControl) {
  const base=c.baseSeconds<60?c.baseSeconds+' с':String(c.baseSeconds/60)+' мин';
  return base+' + '+c.incrementSeconds+' с'+(c.stage?' · после '+c.stage.afterMoves+' ходов + '+c.stage.bonusSeconds/60+' мин':'');
}
export function chessCategory(c:ChessTimeControl) {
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
  const target=Math.min(usable,120000,cap?cap*1000:Infinity,Math.max(0,Math.floor(usable/horizon+clock.control.incrementSeconds*750)));
  return {targetMs:Math.floor(target),hardLimitMs:Math.floor(remaining),reserveMs:Math.floor(reserve),movesToBudget:horizon};
}
export function clockPrompt(clock:ChessClockView,seat:0|1,movesMade:number,automatic=false) {
  const b=chessMoveBudget(clock,seat,movesMade,automatic),cap=automatic?automaticTurnLimit(clock.control):0;
  return [
    'РЕЖИМ: '+chessCategory(clock.control)+' ('+chessControlLabel(clock.control)+').',
    'WHITE_REMAINING_MS: '+Math.floor(clock.remainingMs[0]),
    'BLACK_REMAINING_MS: '+Math.floor(clock.remainingMs[1]),
    'YOUR_REMAINING_MS: '+b.hardLimitMs,
    'YOUR_SIDE: '+(seat===0?'WHITE':'BLACK'),
    'INCREMENT_MS: '+clock.control.incrementSeconds*1000,
    'RECOMMENDED_MOVE_BUDGET_MS: '+b.targetMs,
    'ESTIMATED_MOVES_TO_BUDGET: '+b.movesToBudget,
    'TRANSPORT: '+(automatic?'AUTOMATIC':'MANUAL_TEXT'),
    ...(cap?['MAX_AUTOMATIC_WAIT_MS: '+Math.min(cap*1000,b.hardLimitMs), 'Если автоматическое ожидание превысит транспортный предел, запрос будет остановлен и партия приостановлена; это не автоматическое шахматное поражение, пока банк не исчерпан.']:[]),
    ...(clock.control.stage?['STAGE_BONUS: '+clock.control.stage.bonusSeconds*1000+' ms after '+clock.control.stage.afterMoves+' legal moves by your side; YOUR_MOVES_DONE: '+movesMade]:[]),
    (clock.running?'Часы уже идут на твоём ходу.':'Часы ещё не запущены или приостановлены; перед отправкой запрос следует обновить.')+' Время подготовки, передачи и генерации входит в остаток после старта. Это снимок, а не новый лимит на каждый ход.',
    'Распределяй общий банк на будущие ходы. Выбери легальный ход и верни ACTION как можно раньше. Не расходуй весь банк на один глубокий анализ; при цейтноте немедленно выбирай разумный легальный ход. Не печатай цепочку рассуждений.',
    'Целевой бюджет — рекомендация, не гарантированное время генерации. После исчерпания общего банка сервер присудит исход по времени; инкремент начисляется только после принятого шахматного хода.',
    ...(b.hardLimitMs<=15000?['ЦЕЙТНОТ: меньше 15 секунд. Не начинай длинный анализ, сразу отправь ход.']:[]),
  ].join('\n');
}
export function attachChessClock(text:string,clock:ChessClockView,seat:0|1,movesMade:number,automatic=false) {
  const block='\n[CHESS_CLOCK]\n'+clockPrompt(clock,seat,movesMade,automatic)+'\n[/CHESS_CLOCK]\n';
  const cleaned=text.replace(/\n\[CHESS_CLOCK\]\n[\s\S]*?\n\[\/CHESS_CLOCK\]\n/g,'\n');
  const at=cleaned.indexOf('\n[RESPONSE_FORMAT]');
  return at<0?cleaned+block:cleaned.slice(0,at)+block+cleaned.slice(at);
}
