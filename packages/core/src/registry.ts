import { chess } from './games/chess.js';
import { connect4, reversi, tictactoe } from './games/grid.js';
import { draughts } from './games/draughts.js';
import { battleship } from './games/battleship.js';
import { durak } from './games/durak.js';
import { holdem } from './games/holdem.js';
import { gomoku, hex, ultimate, pentago, nim, kalah, quarto, boxes, go, quoridor, amazons } from './games/abstract.js';
import { bulls, mastermind, rps } from './games/deduction.js';
import { sudoku, nonogram, tiles2048, sokoban, wordle, quiz } from './games/puzzles.js';
import { shogi, xiangqi } from './games/eastern.js';
import { tak } from './games/tak.js';
import { blokus } from './games/blokus.js';
import { stratego } from './games/stratego.js';
import type { GameId } from './game.js';

export const gameIds = ['chess', 'durak', 'holdem', 'connect4', 'draughts', 'reversi', 'battleship', 'tictactoe', 'gomoku', 'hex', 'ultimate', 'pentago', 'nim', 'kalah', 'quarto', 'boxes', 'go', 'quoridor', 'amazons', 'bulls', 'mastermind', 'rps', 'sudoku', 'nonogram', 'tiles2048', 'sokoban', 'wordle', 'quiz', 'shogi', 'xiangqi', 'tak', 'blokus', 'stratego'] as const;
export const games = { chess, durak, holdem, connect4, draughts, reversi, battleship, tictactoe, gomoku, hex, ultimate, pentago, nim, kalah, quarto, boxes, go, quoridor, amazons, bulls, mastermind, rps, sudoku, nonogram, tiles2048, sokoban, wordle, quiz, shogi, xiangqi, tak, blokus, stratego } satisfies Record<GameId, unknown>;
