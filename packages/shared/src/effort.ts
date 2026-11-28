export const effortLabels = {
  auto: 'Авто', instant: 'Instant', thinking: 'Thinking', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'XHigh', max: 'Max', default: 'Default', custom: 'Свой',
} as const;

export type Effort = { level: keyof typeof effortLabels; custom?: string };
export const autoEffort: Effort = { level: 'auto' };
export const formatEffort = (value: Effort) => value.level === 'custom' ? value.custom! : effortLabels[value.level];
