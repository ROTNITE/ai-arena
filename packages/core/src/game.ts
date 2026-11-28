import { z } from 'zod';

export type GameId = 'chess' | 'durak' | 'holdem' | 'connect4' | 'draughts' | 'reversi' | 'battleship' | 'tictactoe' | 'gomoku' | 'hex' | 'ultimate' | 'pentago' | 'nim' | 'kalah' | 'quarto' | 'boxes' | 'go' | 'quoridor' | 'amazons' | 'bulls' | 'mastermind' | 'rps' | 'sudoku' | 'nonogram' | 'tiles2048' | 'sokoban' | 'wordle' | 'quiz' | 'shogi' | 'xiangqi' | 'tak' | 'blokus' | 'stratego';
export type Seat = 0 | 1;
export type Pair<T> = [T, T];
export const other = (seat: Seat): Seat => seat === 0 ? 1 : 0;

export type GameResult =
  | { status: 'ongoing' }
  | { status: 'win'; winnerId: string; reasonCode: string }
  | { status: 'draw'; reasonCode: string };

export const ongoing: GameResult = { status: 'ongoing' };
export const win = (winnerId: string, reasonCode: string): GameResult => ({ status: 'win', winnerId, reasonCode });
export const draw = (reasonCode: string): GameResult => ({ status: 'draw', reasonCode });

export interface GameState {
  players: Pair<string>;
  turn: Seat;
  result: GameResult;
}

export interface PlayerView {
  actorId: string;
  publicState: Record<string, unknown>;
  privateStateForActor?: Record<string, unknown>;
  recentPublicEvents: unknown[];
}

export interface LegalActionSpec {
  schema: unknown;
  choices?: unknown[];
  bounds?: Record<string, unknown>;
}

export class ActionError extends Error {
  constructor(public readonly code: 'SCHEMA_ERROR' | 'ILLEGAL_ACTION') {
    super(code);
  }
}

interface Definition<S extends GameState, A, C> {
  id: GameId;
  title: string;
  sides: Pair<string>;
  config: z.ZodType<C>;
  action: z.ZodType<A>;
  create(players: Pair<string>, seed: string, config: C): S;
  publicView(state: S): Record<string, unknown>;
  // Opt-in local spectator projection; never used for prompts or canonical events.
  spectatorView?(state: S): Record<string, unknown>;
  privateView?(state: S, seat: Seat): Record<string, unknown>;
  legal(state: S): Omit<LegalActionSpec, 'schema'>;
  humanLegal?(state:S): Omit<LegalActionSpec, 'schema'>;
  step(state: S, action: A): S;
  rules(config: C): string;
  events(before: S, after: S): unknown[];
}

export function defineGame<S extends GameState, A, C>(definition: Definition<S, A, C>) {
  const actionSchema = z.toJSONSchema(definition.action, { io: 'input' });
  function validate(state: S, actor: string, raw: unknown): A {
    const parsed = definition.action.safeParse(raw);
    if (!parsed.success) throw new ActionError('SCHEMA_ERROR');
    if (state.result.status !== 'ongoing' || state.players[state.turn] !== actor) {
      throw new ActionError('ILLEGAL_ACTION');
    }
    return parsed.data;
  }
  return {
    id: definition.id,
    title: definition.title,
    sides: definition.sides,
    adapterVersion: '1.0.0',
    rulesetVersion: 'arena-' + definition.id + '-1.0.0',
    configSchema: z.toJSONSchema(definition.config, { io: 'input' }),
    parseConfig: (raw: unknown): unknown => definition.config.parse(raw),
    createInitialState: (input: { playerIds: Pair<string>; seed: string; config: unknown }): GameState =>
      definition.create(input.playerIds, input.seed, definition.config.parse(input.config)),
    getCurrentActor: (state: GameState) => state.result.status === 'ongoing' ? state.players[state.turn] : null,
    getPublicState: (state: GameState) => definition.publicView(state as S),
    getSpectatorState(state: GameState): Record<string, unknown> | undefined {
      if (!definition.spectatorView) return undefined;
      return { ...definition.publicView(state as S), ...definition.spectatorView(state as S) };
    },
    getPlayerView(state: GameState, actorId: string): PlayerView {
      const seat = state.players.indexOf(actorId);
      if (seat !== 0 && seat !== 1) throw new ActionError('ILLEGAL_ACTION');
      return {
        actorId, publicState: definition.publicView(state as S),
        privateStateForActor: definition.privateView?.(state as S, seat),
        recentPublicEvents: [],
      };
    },
    getLegalActions(state: GameState, actorId: string): LegalActionSpec {
      if (state.result.status !== 'ongoing' || state.players[state.turn] !== actorId) return { schema: actionSchema, choices: [] };
      return { schema: actionSchema, ...definition.legal(state as S) };
    },
    getHumanLegalActions(state:GameState,actorId:string):LegalActionSpec {
      if(state.result.status!=='ongoing'||state.players[state.turn]!==actorId)return {schema:actionSchema,choices:[]};
      return {schema:actionSchema,...(definition.humanLegal??definition.legal)(state as S)};
    },
    validateAction(state: GameState, actorId: string, raw: unknown): unknown {
      const action = validate(state as S, actorId, raw);
      definition.step(state as S, action);
      return action;
    },
    applyAction(state: GameState, actorId: string, raw: unknown): GameState {
      return definition.step(state as S, validate(state as S, actorId, raw));
    },
    transition(state: GameState, actorId: string, raw: unknown) {
      const action = validate(state as S, actorId, raw);
      return { action, state: definition.step(state as S, action) as GameState };
    },
    getResult: (state: GameState) => state.result,
    serialize: (state: GameState): unknown => structuredClone(state),
    deserialize: (value: unknown): GameState => z.object({
      players: z.tuple([z.string(), z.string()]), turn: z.union([z.literal(0), z.literal(1)]),
      result: z.discriminatedUnion('status', [
        z.object({ status: z.literal('ongoing') }),
        z.object({ status: z.literal('draw'), reasonCode: z.string() }),
        z.object({ status: z.literal('win'), reasonCode: z.string(), winnerId: z.string() }),
      ]),
    }).passthrough().parse(value),
    formatPromptRules: (config: unknown) => definition.rules(definition.config.parse(config)),
    getPublicEvents: (before: GameState, after: GameState) => definition.events(before as S, after as S),
  };
}

export const emptyConfig = z.strictObject({});
export function illegal(): never { throw new ActionError('ILLEGAL_ACTION'); }
