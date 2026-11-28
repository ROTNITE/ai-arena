import { parentPort } from 'node:worker_threads';
import type { AnalysisInput } from '../../../../packages/shared/src/evaluation.js';
import { finalResult } from './math.js';
import { lightChess } from './chess.js';
import { boardEstimate } from './boards.js';
import { hiddenEstimate } from './hidden.js';

export function evaluatePublic(input: AnalysisInput) {
  return finalResult(input) ?? (input.game === 'chess' ? lightChess(String(input.board.fen)) :
    ['durak', 'holdem', 'battleship'].includes(input.game) ? hiddenEstimate(input) : ['tictactoe','connect4','draughts','reversi'].includes(input.game) ? boardEstimate(input) : null);
}
parentPort?.on('message', (input: AnalysisInput) => {
  try { parentPort?.postMessage(evaluatePublic(input)); }
  catch { parentPort?.postMessage(null); }
});
