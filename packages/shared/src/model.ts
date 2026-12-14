import type { Effort } from './effort.js';

const effortSuffix = /[\s_-]+(?:effort[\s_-]+)?(auto|default|low|medium|mediym|high|xhigh|max)\s*$/i;
type ImportedLevel = Exclude<Effort['level'], 'custom'>;

function effortFromName(raw: string): Effort | undefined {
  const match = effortSuffix.exec(raw.trim());
  if (!match || match.index === 0) return;
  const level = match[1].toLowerCase();
  return { level: (level === 'mediym' ? 'medium' : level) as ImportedLevel };
}
const modelKey = (name: string) => name.normalize('NFKC').trim().toLowerCase().replace(/[\s_-]+/g, '-');
const knownAliases: Record<string, string> = {
  'gpt-6-luna': 'GPT-6 Luna',
  'gpt-6.1-terra': 'GPT-6.1 Terra',
  'deepseek-v4.1-flash': 'DeepSeek-V4.1-Flash',
  'glm-5.3-flash': 'GLM-5.3-Flash',
  'kimi-k3': 'K3',
  'gemma4:31b-cloud': 'Gemma 4 31B',
};

export function baseModelName(name: string) {
  const stripped = name.trim().replace(effortSuffix, '');
  const key = modelKey(stripped);
  return Object.hasOwn(knownAliases, key) ? knownAliases[key] : stripped;
}

export function cleanModelProfile<T extends { model: string; displayName: string; participantType: string;
  desktopModelId?: string; desktopEffort?: Effort }>(person: T): T & { desktopEffort?: Effort } {
  if (person.participantType !== 'fixed_model' || !person.model) return person;
  const model = baseModelName(person.model);
  const displayName = baseModelName(person.displayName);
  if (!person.desktopModelId) return { ...person, model, displayName };
  // Some catalogues send an opaque ID. The original label carries Effort in that case.
  const desktopEffort = person.desktopEffort ?? effortFromName(person.model) ?? effortFromName(person.desktopModelId);
  return { ...person, model, displayName, ...(desktopEffort ? { desktopEffort } : {}) };
}

export function modelIdentity(person: { model: string; displayName: string; participantType: string; demo?: boolean; desktopModelId?: string; chatProfileId?: string;engineId?:string }) {
  if(person.engineId)return JSON.stringify(['local-engine',person.engineId]);
  if (person.desktopModelId) return JSON.stringify(['arena-desktop', person.desktopModelId]);
  if (person.chatProfileId) return JSON.stringify(['chat-profile', person.chatProfileId]);
  return JSON.stringify([!!person.demo, person.participantType,
    modelKey(person.participantType === 'fixed_model' ? baseModelName(person.model) : person.model || person.displayName)]);
}
