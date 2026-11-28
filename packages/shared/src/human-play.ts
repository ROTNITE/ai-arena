import type { GameId } from '../../core/src/game.js';

// A human operator must never copy the opponent's private player view.
// Games with hidden submissions but identical public prompts can use manual exchange.
const privateGames = new Set<GameId>(['battleship', 'durak', 'holdem', 'stratego', 'bulls', 'mastermind', 'tiles2048', 'sokoban', 'wordle']);
export const requiresAutomaticOpponent = (game: GameId) => privateGames.has(game);
