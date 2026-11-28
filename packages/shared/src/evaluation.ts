import type { GameId, GameResult, Pair } from '../../core/src/game.js';

export type AnalysisInput = {
  game: GameId; board: Record<string, unknown>; seats: Pair<string>; result: GameResult;
  // Only public board and public, chess-specific move history. Never send private views.
  chessHistory?: { start: string; moves: string[] };
  draughtsHistory?: { quiet: number; repetitions: Record<string, number> };
  durakRound?: { taking: boolean; limit: number };
};
export type AnalysisMethod = 'result' | 'stockfish' | 'chess-light' | 'solved' | 'search' | 'simulation' | 'radar' | 'stacks';
export type Evaluation = {
  method: AnalysisMethod; wins: Pair<number>; draw: number; depth?: number; nodes?: number; samples?: number;
  mate?: { seat: 0 | 1; moves: number }; centipawns?: number; engine?: string;
};
export type PositionEvaluation = { sessionId: string; revision: number; evaluation: Evaluation | null };
