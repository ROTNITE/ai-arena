import { z } from 'zod';
import { gameIds } from '../../core/src/registry.js';
import { fairnessSchema } from '../../protocol/src/index.js';
import { effortLabels } from './effort.js';
import { engineProfiles } from './engine-profiles.js';
export { autoEffort, type Effort } from './effort.js';

const trimmed = (max: number) => z.string().trim().min(1).max(max);
export const effortSchema = z.strictObject({
  level: z.enum(Object.keys(effortLabels) as [keyof typeof effortLabels, ...(keyof typeof effortLabels)[]]),
  custom: trimmed(100).optional(),
}).refine(value => value.level === 'custom' ? !!value.custom : !value.custom);
export const participantSchema = z.strictObject({
  displayName: trimmed(80), provider: trimmed(80).default('Не уточнён'), model: z.string().trim().max(120).default(''),
  desktopModelId: z.string().trim().min(1).max(200).optional(),
  desktopEffort: effortSchema.optional(),
  chatProfileId: z.string().trim().min(1).max(160).optional(),
  engineId: z.string().refine(id=>engineProfiles.some(p=>p.id===id),'Неизвестный игровой движок').optional(),
  platform: z.string().trim().max(120).default(''),
  modelFamily: z.string().trim().max(120).default(''),
  participantType: z.enum(['fixed_model', 'router', 'dynamic', 'human']).default('fixed_model'),
  configuration: z.strictObject({
    reasoningIntensity: z.string().trim().max(120).optional(),
    chatLength: z.string().trim().max(120).optional(),
    responseSpeed: z.string().trim().max(120).optional(),
  }).default({}),
  version: z.string().trim().max(120).default(''),
  reasoning: z.enum(['default', 'fast', 'thinking', 'extended', 'custom']).default('default'),
  reasoningNotes: z.string().max(500).default(''),
  chatUrl: z.union([z.url({ protocol: /^https$/ }).refine(value => {
    if (!URL.canParse(value)) return false; const url = new URL(value);
    return !url.username && !url.password;
  }), z.literal('')]).default(''),
  color: z.string().regex(/^#[0-9a-f]{6}$/i).default('#7c5cff'),
  avatar: z.union([z.literal(''), z.string().regex(/^[a-f0-9]{64}\.(png|jpg|webp|svg)$/)]).default(''),
  notes: z.string().max(2000).default(''), active: z.boolean().default(true),
}).refine(row => row.participantType !== 'fixed_model' || row.model.length > 0, { path: ['model'], message: 'Укажите идентификатор модели' }).refine(row=>!row.engineId||(row.participantType==='fixed_model'&&!row.desktopModelId&&!row.chatProfileId&&!row.chatUrl),{path:['engineId'],message:'Локальный движок не использует внешний чат'});
export type ParticipantInput = z.input<typeof participantSchema>;
export type Participant = z.output<typeof participantSchema> & { id: string; demo?: boolean; predefined?: boolean; createdAt?: string; updatedAt?: string };
export const tournamentSchema = z.strictObject({
  customMatch: z.literal(true).optional(),
  humanSide: z.union([z.literal(0), z.literal(1), z.literal('random')]).optional(),
  humanRelay: z.literal(true).optional(),
  humanAutomatic: z.literal(true).optional(),
  title: trimmed(120), description: z.string().max(2000).default(''), game: z.enum(gameIds),
  format: z.enum(['single_elimination', 'round_robin', 'swiss']).default('single_elimination'),
  bestOf: z.union([z.literal(1), z.literal(3), z.literal(5)]).default(1),
  entrants: z.array(z.uuid()).min(2).max(32).refine(ids => new Set(ids).size === ids.length, 'Участники должны быть уникальны'),
  efforts: z.record(z.uuid(), effortSchema).default({}),
  allowExperimental: z.boolean().default(false),
  seeding: z.enum(['manual', 'random', 'rating']).default('manual'), seed: z.string().max(128).optional(),
  swissRounds: z.number().int().min(1).max(12).optional(), thirdPlace: z.boolean().default(false),
  gameConfig: z.record(z.string(), z.unknown()).default({}), fairness: fairnessSchema.default(() => fairnessSchema.parse({})),
}).refine(config => config.humanSide === undefined || (config.customMatch === true && config.fairness.timingMode === 'OFF'), {
  path: ['humanSide'], message: 'Игра с человеком требует отдельной дуэли без операторского таймера',
}).refine(config => !config.humanRelay || config.humanSide !== undefined, {
  path: ['humanRelay'], message: 'Ручная передача скрытых пакетов разрешена только в личной дуэли',
}).refine(config => !config.humanAutomatic || (config.humanSide !== undefined && !config.humanRelay), {
  path: ['humanAutomatic'], message: 'Автоматическая личная дуэль не может использовать ручную передачу',
}).refine(config => !config.customMatch || (config.entrants.length === 2 && config.format === 'round_robin' && !config.thirdPlace), {
  path: ['entrants'], message: 'Кастомный матч требует двух участников и круговой серии без дополнительных матчей',
}).refine(config => Object.keys(config.efforts).every(id => config.entrants.includes(id)), {
  path: ['efforts'], message: 'Effort можно задать только выбранным участникам',
});
export type TournamentInput = z.input<typeof tournamentSchema>;
export type TournamentConfig = z.output<typeof tournamentSchema>;

export const humanMatchSchema = z.strictObject({
  opponentId: z.uuid(), name: trimmed(80).default('Вы'), game: z.enum(gameIds),
  side: z.union([z.literal(0), z.literal(1), z.literal('random')]).default('random'),
  bestOf: z.union([z.literal(1), z.literal(3), z.literal(5)]).default(1),
  effort: effortSchema.optional(), gameConfig: z.record(z.string(), z.unknown()).default({}),
  manualRelay: z.boolean().default(false), automatic: z.boolean().default(false),
});
export type HumanMatchInput = z.input<typeof humanMatchSchema>;
