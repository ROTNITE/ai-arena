import { z } from 'zod';
import { defineGame, draw, emptyConfig, illegal, ongoing, other, win, type GameState, type Pair } from '../game.js';
import { random, shuffle } from '../random.js';
interface Guess {guess:string;exact:number;partial:number}
interface CodeGame extends GameState {secret:string;history:Pair<Guess[]>;solved:Pair<boolean>;round:number}
function codes(alphabet:string,distinct:boolean){const result:string[]=[];function visit(prefix:string){if(prefix.length===4){result.push(prefix);return;}for(const c of alphabet)if(!distinct||!prefix.includes(c))visit(prefix+c);}visit('');return result;}
function codeGame(id:'bulls'|'mastermind',title:string,alphabet:string,distinct:boolean){const all=codes(alphabet,distinct),legalSet=new Set(all);
  return defineGame({id,title,sides:['A','B'],config:emptyConfig,action:z.strictObject({type:z.literal('guess'),guess:z.string().length(4)}),
    create:(players,seed):CodeGame=>({players,turn:0,result:ongoing,secret:distinct?shuffle([...alphabet],seed).slice(0,4).join(''):all[random(seed)()%all.length],history:[[],[]],solved:[false,false],round:1}),
    publicView:s=>({round:s.round,attempts:s.history.map(h=>h.length),solved:s.result.status==='ongoing'?[false,false]:[...s.solved],turn:s.turn,...(s.result.status==='ongoing'?{}:{secret:s.secret,history:structuredClone(s.history)})}),
    spectatorView:s=>({history:structuredClone(s.history),solved:[...s.solved]}),
    privateView:(s,seat)=>({guesses:structuredClone(s.history[seat]),alphabet,distinct,maxRounds:12}),
    legal:s=>({bounds:{alphabet,length:4,distinct,alreadyGuessed:s.history[s.turn].map(g=>g.guess)}}),
    step(s,a){if(!legalSet.has(a.guess)||s.history[s.turn].some(g=>g.guess===a.guess))return illegal();const exact=[...a.guess].filter((c,i)=>s.secret[i]===c).length;
      const total=[...alphabet].reduce((sum,c)=>sum+Math.min([...a.guess].filter(x=>x===c).length,[...s.secret].filter(x=>x===c).length),0);
      const history:Pair<Guess[]>=structuredClone(s.history),solved:Pair<boolean>=[...s.solved];history[s.turn].push({guess:a.guess,exact,partial:total-exact});solved[s.turn]=exact===4;
      let result:GameState['result']=ongoing;if(s.turn===1){if(solved[0]||solved[1])result=solved[0]&&solved[1]?draw('SAME_ROUND'):win(s.players[solved[0]?0:1],'CODE_SOLVED');else if(s.round===12)result=draw('MOVE_LIMIT');}
      return {...s,history,solved,turn:other(s.turn),round:s.round+(s.turn===1?1:0),result};},
    rules:()=>`Дуэль на одинаковом секретном коде из 4 символов (${alphabet}), ${distinct?'без повторов':'повторы допустимы'}. ACTION guess: строка из четырёх символов. Судья сообщает только тебе exact (точное совпадение) и partial (правильный символ на другом месте). Повторять догадку нельзя. Оба получают по попытке в раунде; если оба угадают в одном раунде — ничья, иначе выигрывает первый угадавший. После 12 раундов без решения ничья. История соперника скрыта до конца.`,
    events:(s,n)=>[{type:'guess',seat:s.turn,attempt:n.history[s.turn].length}]});
}
export const bulls=codeGame('bulls','Быки и коровы · дуэль','0123456789',true);
export const mastermind=codeGame('mastermind','Mastermind · дуэль','123456',false);
const choices=['rock','paper','scissors'] as const;
type Gesture=typeof choices[number];
interface Rps extends GameState {pending:Gesture|null;score:Pair<number>;rounds:Pair<Gesture>[]}
export const rps=defineGame({id:'rps',title:'Камень, ножницы, бумага',sides:['A','B'],config:emptyConfig,action:z.strictObject({type:z.literal('choose'),gesture:z.enum(choices)}),
  create:(players):Rps=>({players,turn:0,result:ongoing,pending:null,score:[0,0],rounds:[]}),publicView:s=>({score:[...s.score],rounds:structuredClone(s.rounds),turn:s.turn,round:s.rounds.length+1}),
  legal:()=>({choices:choices.map(gesture=>({type:'choose',gesture}))}),
  step(s,a){if(s.turn===0)return {...s,pending:a.gesture,turn:1};if(s.pending===null)return illegal();const score:Pair<number>=[...s.score];const delta=(choices.indexOf(s.pending)-choices.indexOf(a.gesture)+3)%3;if(delta)score[delta===1?0:1]++;const rounds:Pair<Gesture>[]=[...s.rounds,[s.pending,a.gesture]];return {...s,pending:null,turn:0,score,rounds,result:score.some(n=>n>=5)?win(s.players[score[0]>=5?0:1],'SCORE'):rounds.length>=15?score[0]===score[1]?draw('EQUAL_SCORE'):win(s.players[score[0]>score[1]?0:1],'SCORE'):ongoing};},
  rules:()=> 'Выбери rock, paper или scissors. Выборы скрыты до завершения раунда. Камень бьёт ножницы, ножницы бумагу, бумага камень. До 5 очков или 15 раундов; при лимите выигрывает лидер, равенство — ничья.',events:(s,n)=>s.turn===0?[{type:'commit',seat:0}]:[{type:'round',gestures:n.rounds.at(-1),score:n.score}]});
