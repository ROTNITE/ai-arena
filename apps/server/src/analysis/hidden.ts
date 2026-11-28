import { other, type GameResult, type Pair, type Seat } from '../../../../packages/core/src/game.js';
import { durak, ranks, suits } from '../../../../packages/core/src/games/durak.js';
import { random as seeded } from '../../../../packages/core/src/random.js';
import type { AnalysisInput, Evaluation } from '../../../../packages/shared/src/evaluation.js';
import { approximate, clamp, split } from './math.js';

const deck36=Array.from(ranks).flatMap(rank=>Array.from(suits,suit=>rank+suit));
type Exchange = { attack: string; defense?: string };
type DurakAction = { type: string; card?: string; attackCard?: string; defenseCard?: string };
const cardValue=(card:string,trump:string)=>ranks.indexOf(card[0])+(card[1]===trump?9:0);
function durakEstimate(input:AnalysisInput):Evaluation {
  const raw=input.board;
  const sizes=raw.handSizes as Pair<number>, table=raw.table as Exchange[], discard=raw.discard as string[];
  const deckSize=Number(raw.deckSize), trump=String(raw.trumpSuit), trumpCard=typeof raw.trumpCard==='string' ? raw.trumpCard : undefined;
  const attacker=raw.attacker as Seat, turn=raw.turn as Seat;
  const known=new Set([...discard,...table.flatMap(e=>e.defense?[e.attack,e.defense]:[e.attack]),...(trumpCard?[trumpCard]:[])]);
  const rest=deck36.filter(card=>!known.has(card));
  const simple=()=>approximate((sizes[1]-sizes[0])/3*(1-deckSize/42)+(attacker===0?1:-1)*0.12,0.13);
  const startLimit=input.durakRound?.limit??Math.min(6,sizes[other(attacker)]+table.filter(e=>e.defense).length);
  if (rest.length!==sizes[0]+sizes[1]+deckSize-Number(Boolean(trumpCard))) return {method:'simulation',samples:0,...simple()};
  // Public-only determinization. The simulated player uses its own sampled cards, not its opponent's.
  const rand=seeded(JSON.stringify([sizes,table,discard,deckSize,trump,trumpCard,attacker,turn,raw.phase,raw.round,input.durakRound]));
  const random=()=>rand()/2**32;
  const seats:Pair<string>=['A','B'];
  const counts:[number,number,number]=[1.5,0.5,1.5];
  const limit=96, maxPlies=95;
  let samples=0;
  for(let trial=0;trial<limit;trial++) {
    const cards=[...rest];
    for(let n=cards.length-1;n>0;n--) {
      const k=Math.floor(random()*(n+1));
      [cards[n],cards[k]]=[cards[k],cards[n]];
    }
    let state=durak.deserialize({players:seats,turn,result:{status:'ongoing'},
      hands:[cards.slice(0,sizes[0]),cards.slice(sizes[0],sizes[0]+sizes[1])],
      deck:[...cards.slice(sizes[0]+sizes[1]),...(trumpCard?[trumpCard]:[])],
      trumpCard:trumpCard??'0'+trump, discard, table, attacker, phase:raw.phase,
      taking:input.durakRound?.taking===true, limit:startLimit, round:raw.round});
    for(let ply=0;ply<maxPlies&&state.result.status==='ongoing';ply++) {
      const actor = seats[state.turn], options=durak.getLegalActions(state,actor).choices as DurakAction[];
      if(!options.length) break;
      const simulated=state as unknown as {hands:Pair<string[]>;table:Exchange[];deck:string[]};
      const own=simulated.hands[state.turn];
      let picked=options[0], score=-Infinity;
      for(const action of options) {
        let value=0;
        const card=action.card??action.defenseCard;
        if (card) {
          value=11-cardValue(card,trump)*0.68;
          if(action.type==='defend') value+=9;
          else value+=Math.min(3,own.filter(c=>c[0]===card[0]).length)*1.8;
          if(own.length===1 && !simulated.deck.length) value+=16;
          if (action.type==='throw_in' && card[1]===trump && own.length>2) value-=4;
        } else if(action.type==='take') value=-simulated.table.length;
        else value=1;
        value+=2.4*random();
        if(value>score) { score=value; picked=action; }
      }
      state=durak.applyAction(state,actor,picked);
    }
    const result:GameResult=state.result;
    if(result.status==='win') counts[result.winnerId==='A'?0:2]++;
    else if(result.status==='draw') counts[1]++;
    else {
      const pos=durak.getPublicState(state), hand=pos.handSizes as Pair<number>;
      const est=approximate((hand[1]-hand[0])/2.9,0.12);
      counts[0]+=0.5*est.wins[0]/100; counts[1]+=0.5*est.draw/100; counts[2]+=0.5*est.wins[1]/100;
    }
    samples++;
  }
  return {method:'simulation',samples,...split(counts)};
}

const fleet=[4,3,3,2,2,2,1,1,1,1];
const cells=Array.from({length:100},(_,i)=>'ABCDEFGHIJ'[i%10]+(Math.floor(i/10)+1));
const neighbor=(a:number,b:number)=>Math.abs(a%10-b%10)<=1&&Math.abs(Math.floor(a/10)-Math.floor(b/10))<=1;
const placements=[[],...Array.from({length:4},(_,level)=> {
  const size=level+1;
  return cells.flatMap((_,i)=>(size===1?[1]:[1,10]).flatMap(step=>
    (step===1?i%10:Math.floor(i/10))+size<=10 ? [Array.from({length:size},(_,j)=>i+j*step)] : []));
})];
function remainingEffort(radar:Record<string,string>) {
  const board=cells.map(cell=>radar[cell]);
  const hits=board.flatMap((v,i)=>v==='HIT'?[i]:[]);
  const sunk=new Set(board.flatMap((v,i)=>v==='SUNK'?[i]:[]));
  const rest=[...fleet];
  for (const i of sunk) {
    const group=[i];
    sunk.delete(i);
    for (let k=0;k<group.length;k++) for (const j of sunk) if(neighbor(group[k],j)) { group.push(j); sunk.delete(j); }
    const count=rest.indexOf(group.length);
    if(count>=0) rest.splice(count,1);
  }
  const empty=board.filter(v=>!v).length;
  const weights=Array<number>(100).fill(0);
  let mass=0;
  let targetMass=0;
  for(const size of rest) for(const shape of placements[size]) {
    if(shape.some(i=>board[i]&&board[i]!=='HIT')) continue;
    if(hits.some(i=>!shape.includes(i)&&shape.some(j=>neighbor(i,j)))) continue;
    const cover=shape.filter(i=>board[i]==='HIT').length;
    const open=shape.filter(i=>!board[i]);
    if (!open.length) continue;
    // Normalize per length to avoid favoring lengths with more raw placements.
    const weight=(cover ? 5+cover*cover : 1)/placements[size].length;
    if (cover) targetMass+=weight*open.length;
    mass+=weight*open.length;
    for(const i of open) weights[i]+=weight;
  }
  const decks=Math.max(0,rest.reduce((s,n)=>s+n,0)-hits.length);
  const concentration=mass ? Math.max(...weights)/mass : 1/Math.max(1,empty);
  const targeting=mass ? targetMass/mass : 0;
  return decks*0.48 + Math.max(0,rest.length-hits.length*0.7)*2.4 + empty*0.28 - concentration*19 - targeting*4;
}
function battleship(input:AnalysisInput):Evaluation {
  const { phase,radars,turn }=input.board as {phase:string;radars:Pair<Record<string,string>>;turn:Seat};
  if(phase==='SETUP') return {method:'radar',wins:[50,50],draw:0};
  const edge=(remainingEffort(radars[1])-remainingEffort(radars[0]))/8+ (turn===0?0.13:-0.13);
  return {method:'radar',...approximate(edge,0)};
}
function holdem(input:AnalysisInput):Evaluation {
  const {stacks,wagers,pot,hand}=input.board as {stacks:Pair<number>;wagers:Pair<number>;pot:number;hand:number};
  const called=Math.min(wagers[0],wagers[1]);
  const matchedPot=pot-Math.abs(wagers[0]-wagers[1]);
  const protectedA=stacks[0]+wagers[0]-called;
  const protectedB=stacks[1]+wagers[1]-called;
  const total=protectedA+protectedB+matchedPot;
  // Unbiased unknown hands. Scenarios split the covered pot. Chips share is the
  // equal-skill eventual ruin prior. Near the round limit, a lead matters more.
  const horizon=Math.max(1,(hand<=40?40:Math.min(50,hand+2-hand%2))-hand+1);
  const weight=clamp((22-horizon)/22,0,0.78);
  function chance(a:number) {
    if(a<=0 || a>=total) return a<=0?0:1;
    const share=a/total;
    const deadline=1/(1+Math.exp(-(2*a-total)/(180*Math.sqrt(horizon))));
    return share*(1-weight)+deadline*weight;
  }
  const chanceA=(chance(protectedA)+chance(protectedA+matchedPot))/2;
  // No estimated draw for a typical position; the rules can still produce one on settlement.
  return {method:'stacks',...split([clamp(chanceA,0.015,0.985),0,clamp(1-chanceA,0.015,0.985)])};
}
export function hiddenEstimate(input:AnalysisInput):Evaluation {
  return input.game==='durak' ? durakEstimate(input) : input.game==='battleship' ? battleship(input) : holdem(input);
}
