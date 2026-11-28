import { useRef, useState, type CSSProperties } from 'react';
import { Chess, type Square } from 'chess.js';
import type { GameId } from '../../../../packages/core/src/game.js';
import { ExtendedBoard, isExtended } from './ExtendedBoard.js';
import { Piece } from './pieces.js';
import type { BoardInput } from './human-actions.js';

export const chessColors = { light: '#d9ddca', dark: '#718a66', from: '#a5ac6b', to: '#c8d67f', check: '#c6796b' };
export type BoardEffect = { sequence: number; actions: unknown[]; actorSeat: 0 | 1; won?: boolean };
const actions = (effect?: BoardEffect) => (effect?.actions ?? []) as {
  type?: string; from?: string; to?: string; san?: string; path?: string[];
  captured?: number[]; promotion?: boolean; index?: number; cell?: string; outcome?: string;
  card?: string; defenseCard?: string; cards?: string[];
}[];
export const initialFen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
export function fenSquares(fen: string) {
  return [...fen.split(' ')[0].replaceAll('/', '').replace(/[1-8]/g, digit => '.'.repeat(Number(digit)))];
}
const coordinates = 'abcdefgh';
const pieceLabels: Record<string, string> = { p: 'пешка', r: 'ладья', n: 'конь', b: 'слон', q: 'ферзь', k: 'король' };
export function ChessBoard({ state, flip = false, interactive = false, effect, input }: { state: Record<string, unknown>; flip?: boolean; interactive?: boolean; effect?: BoardEffect; input?: BoardInput }) {
  const [selection, setSelection] = useState('');
  const [focus, setFocus] = useState(56);
  const boardRef = useRef<HTMLDivElement>(null);
  const squares = fenSquares(String(state.fen ?? initialFen));
  const last = state.lastMove as { from: string; to: string } | undefined;
  const move = actions(effect).find(a => a.type === 'move' && a.san);
  const san = move?.san ?? '';
  const castled = san.startsWith('O-O');
  const rookFrom = castled ? (san.startsWith('O-O-O') ? 'a' : 'h') + move?.to?.[1] : '';
  const rookTo = castled ? (san.startsWith('O-O-O') ? 'd' : 'f') + move?.to?.[1] : '';
  const targets = interactive && selection && !state.drawOffer ? new Set(
    new Chess(String(state.fen ?? initialFen)).moves({ square: selection as Square, verbose: true }).map(move => move.to),
  ) : null;
  return <div className="chess-frame"><div className="chess-board" ref={boardRef} role="group" aria-label="Шахматная доска">
    {squares.map((_, display) => {
      const index = flip ? 63 - display : display;
      const piece = squares[index];
      const x = index % 8, y = Math.floor(index / 8);
      const square = coordinates[x] + (8 - y);
      const dark = (x + y) % 2 === 1;
      const animated = square === move?.to || square === rookTo;
      const origin = square === rookTo ? rookFrom : animated ? move?.from ?? '' : '';
      const captured = square === move?.to && san.includes('x');
      const promoted = square === move?.to && san.includes('=');
      const checked = square === state.checkedKing && /[+#]/.test(san);
      const direction = flip ? -1 : 1;
      const offset = origin ? {
        '--move-x': (coordinates.indexOf(origin[0]) - x) * direction * 111 + '%',
        '--move-y': (8 - Number(origin[1]) - y) * direction * 111 + '%',
      } as CSSProperties : undefined;
      const cls = ['square', dark ? 'dark-square' : 'light-square', square === last?.from && 'from',
        square === last?.to && 'to', square === state.checkedKing && 'check', (input ? input.selected.includes(square) : square === selection) && 'selected', input?.targets.has(square) && 'human-target'].filter(Boolean).join(' ');
      const content = <>{display % 8 === 0 && <span className="rank">{8 - y}</span>}{display >= 56 && <span className="file">{coordinates[x]}</span>}
        {targets?.has(square as Square) && <span className={piece === '.' ? 'move-dot' : 'capture-ring'}/>}
        {(captured || promoted || checked) && <i aria-hidden="true" className={'board-fx ' + (captured ? 'capture-fx' : promoted ? 'crown-fx' : 'check-fx')} key={'impact-'+effect?.sequence}/>}
        {piece !== '.' && <span className={animated ? 'piece-wrap arrived' : 'piece-wrap'} style={offset}
          key={square + piece + (animated ? effect?.sequence : '')}><Piece code={piece}/></span>}</>;
      return (interactive || input) ? <button type="button" key={square} className={cls} aria-label={square + (piece === '.' ? '' : ' · ' + pieceLabels[piece.toLowerCase()])}
        aria-pressed={input ? input.selected.includes(square) : selection === square} tabIndex={input ? (input.targets.has(square)?0:-1) : display === focus ? 0 : -1}
        onFocus={() => setFocus(display)} onClick={() => input ? (input.targets.has(square) && input.onCell(square)) : setSelection(selection === square ? '' : square)}
        onKeyDown={event => {
          if (event.key === 'Escape') { setSelection(''); return; }
          const col = display % 8, row = Math.floor(display / 8);
          const next = ({ ArrowUp: row ? display - 8 : display, ArrowDown: row < 7 ? display + 8 : display,
            ArrowLeft: col ? display - 1 : display, ArrowRight: col < 7 ? display + 1 : display })[event.key];
          if (next === undefined) return;
          event.preventDefault();
          boardRef.current?.querySelectorAll('button')[next]?.focus();
        }}>{content}</button>
        : <div className={cls} key={square}>{content}</div>;
    })}
  </div></div>;
}

export function Card({ code, animation, delay }: { code?: string; animation?: string; delay?: number }) {
  if (!code) return <span className="playing-card card-back" aria-label="Закрытая карта">◆</span>;
  const suit = ({ C: '♣', D: '♦', H: '♥', S: '♠' })[code[1]] ?? '';
  return <span style={delay ? {'--fx-delay':delay+'ms'} as CSSProperties : undefined}
    className={'playing-card ' + (/[DH]/.test(code[1]) ? 'red-card ' : '') + (animation ?? '')}>{code[0] === 'T' ? '10' : code[0]}<b>{suit}</b></span>;
}
const translations:Record<string,string> = {
  preflop:'Префлоп',flop:'Флоп',turn:'Тёрн',river:'Ривер',
  LEAD_ATTACK:'Атака',DEFEND:'Защита',THROW_IN:'Можно подкинуть',SETUP:'Расстановка',FIRE:'Перестрелка',
};
const actionPositions = (size:number,target:number,board:unknown[]) => {
  const dirs=[[1,0],[0,1],[1,1],[1,-1]];
  for(let i=0;i<board.length;i++){
    if (board[i]===null || board[i]===undefined) continue;
    const x=i%size,y=Math.floor(i/size);
    for(const [dx,dy] of dirs) {
      const endX=x+dx*(target-1),endY=y+dy*(target-1);
      if(endX<0||endY<0||endX>=size||endY>=board.length/size) continue;
      if(Array.from({length:target},(_,n)=>board[i+n*(dx+dy*size)]).every(value=>value===board[i])) return [i,endY*size+endX];
    }
  }
};
const defaultReversi = Array.from({length:64},(_,i)=>[28,35].includes(i)?0:[27,36].includes(i)?1:null);
type BoardProps = { game: GameId; state: Record<string, unknown>; flip?: boolean; interactive?: boolean;
  effect?: BoardEffect; previous?: Record<string, unknown>; input?: BoardInput };
export function Board({ game, state, flip, interactive, effect, previous, input }: BoardProps) {
  if (isExtended(game)) return <ExtendedBoard game={game} state={state} input={input}/>;
  const current = actions(effect);
  const sequence = effect?.sequence;
  if (game === 'chess') return <ChessBoard state={state} flip={flip} interactive={interactive} effect={effect} input={input}/>;
  if (game === 'battleship') {
    const radars = (state.radars ?? [{}, {}]) as Record<string, string>[];
    const shot = current.find(a=>a.type==='fire');
    return <div className="radars" role="group" aria-label="Радары морского боя">{radars.map((radar, side) => <section key={side}>
      <div className="radar-heading"><span>{state.humanSeat===undefined?'Радар '+(side+1):side===state.humanSeat?'Цели соперника':'Ваш флот'}</span><small>{Object.values(radar).filter(v=>v==='HIT'||v==='SUNK').length} / 20</small></div>
      <div className="radar-grid">{Array.from({ length: 100 }, (_, i) => {
        const cell = 'ABCDEFGHIJ'[i % 10] + (Math.floor(i / 10) + 1);
        const active=effect?.actorSeat===side && shot?.cell===cell;
        const status=radar[cell];
        const key='fire:'+cell, enabled=side===state.humanSeat&&input?.targets.has(key);
        const fleet=Array.isArray(state.humanFleet)&&side!==state.humanSeat&&(state.humanFleet as string[][]).some(ship=>ship.includes(cell));
        const RadarCell=enabled?'button':'span';
        return <RadarCell title={cell + ' ' + (status ?? '')} className={(status?.toLowerCase() ?? '')+(fleet?' own-ship':'')+(enabled?' human-target':'')+(input?.selected.includes(key)&&side===state.humanSeat?' human-selected':'')} key={cell} {...(enabled?{type:'button' as const,'aria-label':'Выстрел '+cell,onClick:()=>input?.onCell(key)}:{})}>
          {status === 'MISS' ? '·' : status === 'HIT' || status === 'SUNK' ? '×' : ''}
          {active && <i key={sequence} className={'board-fx radar-fx shot-' + shot?.outcome?.toLowerCase()} aria-hidden="true"/>}
        </RadarCell>;
      })}</div></section>)}</div>;
  }
  if (game === 'durak' || game === 'holdem') {
    const board = (state.board ?? []) as string[];
    const table = (state.table ?? []) as { attack: string; defense?: string }[];
    const sizes = (state.handSizes ?? [2, 2]) as number[];
    const stacks = (state.stacks ?? []) as number[];
    const hand=(seat:number)=>state.humanSeat===seat&&Array.isArray(state.humanHand)?(state.humanHand as string[]).map((code,i)=><Card key={i} code={code}/>):Array.from({length:Math.min(sizes[seat],10)},(_,i)=><Card key={i}/>);
    const lastHand = state.lastHand as { hand: number; showdown?: string[][]; awards: number[] } | undefined;
    const award=current.find(a=>a.type==='AWARD');
    const reveal=new Set(current.filter(a=>a.type==='REVEAL').flatMap(a=>a.cards??[]));
    const bet=current.some(a=>['bet_to','raise_to','all_in','call'].includes(a.type??''));
    const attack=current.find(a=>a.type==='attack'||a.type==='throw_in');
    const defense=current.find(a=>a.type==='defend');
    const collect=current.some(a=>a.type==='ROUND_TAKE'||a.type==='ROUND_DISCARD');
    const take=current.some(a=>a.type==='take'||a.type==='ROUND_TAKE');
    const phase=String(state.street ?? state.phase);
    return <div className={'felt felt-' + game} role="group" aria-label={game === 'holdem' ? 'Покерный стол' : 'Карточный стол'}>
      <div className="felt-top"><span>{game === 'holdem' ? 'Раздача ' + state.hand : 'Кон ' + state.round}</span><span>{translations[phase] ?? phase}</span></div>
      <div className="card-row hand-back">{hand(1)}</div>
      {game === 'holdem' ? <><p className="pot-label"><i key={bet?'chip'+sequence:'chip'} className={bet?'pot-chip chip-in':'pot-chip'} aria-hidden="true"/>
          Банк <strong>{String(state.pot ?? 0)}</strong></p><div className="card-row community">
          {Array.from({length:5},(_,i)=>board[i] ? <Card key={String(state.hand)+board[i]} code={board[i]}
            animation={reveal.has(board[i])?'deal-in':undefined} delay={i*30}/> : <span className="card-slot" key={'slot-'+i}/>)}</div>
          <p className="stack-label"><span>{stacks[1]} фишек</span><span>{stacks[0]} фишек</span></p></>
        : <><div className={'card-row table-cards'+(table.length?'':' empty-table')}>
          {table.map(({ attack: a, defense: d }) => <div key={a} className="card-pair">
            <Card code={a} animation={attack?.card===a?'attack-in':undefined}/>
            {d && <Card code={d} animation={defense?.defenseCard===d?'defend-in':undefined}/>}</div>)}
          {(collect||take) && <span className={'card-collect '+(take?'take':'')} key={sequence}>{take?'Взятие':'Отбой'}</span>}
          </div><p>Колода <strong>{String(state.deckSize ?? 0)}</strong> {typeof state.trumpCard === 'string' && <Card code={state.trumpCard}/>}</p></>}
      <div className="card-row hand-back">{hand(0)}</div>
      {lastHand && <div className={'showdown' + (award ? ' award-in' : '')} key={lastHand.hand}>
        <small>Раздача {lastHand.hand} · выигрыш {lastHand.awards.join(' / ')}</small>
        {lastHand.showdown && <div className="card-row">{lastHand.showdown.map((hand, seat) => <div className="card-pair" key={seat}>
          {hand.map(code => <Card key={code} code={code}/>)}</div>)}</div>}</div>}</div>;
  }
  const width = Number(state.width ?? 8), height = Number(state.height ?? 8);
  const board = (state.board ?? Array(width * height).fill(null)) as (0 | 1 | { seat: number; king: boolean } | null)[];
  const cells = (previous?.board ?? (game==='reversi' && sequence===1 ? defaultReversi : [])) as (number|null)[];
  const last = current.find(a=>['move','drop','place'].includes(a.type??''));
  const draughtsMove=game==='draughts' && last?.path?.length ? last.path : undefined;
  const finish=effect?.won && (game==='connect4'||game==='tictactoe') ? actionPositions(width,game==='connect4'?4:3,board):undefined;
  const point=(i:number)=>[i%width+0.5,height-Math.floor(i/width)-0.5];
  const [p1,p2]=finish?.map(point)??[];
  return <div className={'other-board ' + game} style={{ '--columns': width } as CSSProperties} role="group" aria-label="Игровое поле">
    {board.map((_, display) => {
      const x = display % width, y = Math.floor(display / width);
      const index = (height - y - 1) * width + x, value = board[index];
      const seat = typeof value === 'object' ? value?.seat : value;
      const square = coordinates[x]+(height-y);
      const landed=last?.index===index || draughtsMove?.at(-1)===square;
      const flipped=game==='reversi' && last?.type==='place' && typeof cells[index]==='number' && cells[index]!==value && value!==null;
      const captured=game==='draughts' && last?.captured?.includes(index);
      const crowned=landed && game==='draughts' && last?.promotion;
      const from=draughtsMove?.[0];
      const style={'--fall':(y+1)*139+'%', ...(landed && from ? {
        '--move-x': (coordinates.indexOf(from[0])-x)*139+'%', '--move-y': (height-Number(from[1])-y)*139+'%',
      }: {})} as CSSProperties;
      const key=game==='connect4'?'column:'+(x+1):square;
      const enabled=input?.targets.has(key), GridCell=enabled?'button':'div';
      return <GridCell title={square} key={index} className={'grid-cell ' + ((x + (height-y-1)) % 2 ? 'alt ' : '') +
        (state.last === index || state.last === square ? 'last ' : '')+(landed||flipped?'anim-cell':'')+(enabled?' human-target':'')+(input?.selected.includes(key)?' human-selected':'')} {...(enabled?{type:'button' as const,'aria-label':game==='connect4'?'Столбец '+(x+1):'Клетка '+square,onClick:()=>input?.onCell(key)}:{})}>
        {captured && <i className="board-fx capture-fx" key={'take'+sequence} aria-hidden="true"/>}
        {crowned && <i className="board-fx crown-fx" key={'crown'+sequence} aria-hidden="true"/>}
        {seat !== undefined && seat !== null && <span className={'disc seat-' + seat +
          (landed ? ' disc-land' : flipped ? ' disc-flip' : '')} style={style} key={landed||flipped?'move'+sequence:'disc'}>
          {game === 'tictactoe' ? <svg viewBox="0 0 48 48" aria-label={seat===0?'Крестик':'Нолик'} fill="none" stroke="currentColor" strokeWidth="5" strokeLinecap="round">
            {seat===0?<path pathLength="1" d="M12 12l24 24M36 12L12 36"/>:<circle pathLength="1" cx="24" cy="24" r="16"/>}</svg> :
            typeof value === 'object' && value?.king ? '♛' : ''}</span>}
      </GridCell>;
    })}
    {p1 && p2 && <svg key={sequence} aria-hidden="true" className="win-stroke" preserveAspectRatio="none" viewBox={'0 0 '+width+' '+height}>
      <line x1={p1[0]} x2={p2[0]} y1={p1[1]} y2={p2[1]} pathLength="1"/></svg>}
  </div>;
}
