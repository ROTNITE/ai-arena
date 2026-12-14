import { useState } from 'react';
import type { Participant, TournamentConfig } from '../../../../packages/shared/src/index.js';
import { autoEffort, effortLabels, formatEffort, type Effort } from '../../../../packages/shared/src/effort.js';
import { fixedEffort } from '../../../../packages/shared/src/chat-profiles.js';
import { modelIdentity } from '../../../../packages/shared/src/model.js';
import { Avatar } from '../ui.js';

export const participantTypes = { fixed_model: 'Модель', router: 'Маршрутизатор', dynamic: 'Динамический режим', human: 'Человек' };
export const modelMatches = (person: Participant, query: string) =>
  [person.displayName, person.model, person.desktopModelId, person.platform, fixedEffort(person) && formatEffort(fixedEffort(person)!)].join(' ').toLocaleLowerCase('ru').includes(query.trim().toLocaleLowerCase('ru'));
export type Roster = Pick<TournamentConfig, 'entrants' | 'efforts' | 'allowExperimental' | 'seeding'>;

export function RosterPicker({ people, registered = [], roster, official, change, limit = 32 }: {
  people: Participant[]; registered?: Participant[]; roster: Roster; official: boolean; change: (value: Roster) => void; limit?: number;
}) {
  const [query, setQuery] = useState('');
  const [desktopOnly, setDesktopOnly] = useState(false);
  const available = people.filter(person => person.active);
  const selected = roster.entrants.map(id => registered.find(person => person.id === id) ?? people.find(person => person.id === id))
    .filter(person => person !== undefined);
  const selectedByModel = new Map(selected.map(person => [modelIdentity(person), person]));
  const visible = available.filter(person => (!desktopOnly || person.desktopModelId) && modelMatches(person, query));
  const canSelect = (person: Participant) => !official || roster.allowExperimental || person.participantType === 'fixed_model';
  const addable = visible.filter(person => canSelect(person) && !selectedByModel.has(modelIdentity(person)));
  const update = (entrants: string[]) => change({ ...roster, entrants,
    efforts: Object.fromEntries(entrants.flatMap(id => {
      const value = fixedEffort(registered.find(person => person.id === id) ?? people.find(person => person.id === id)) ?? roster.efforts[id];
      return value ? [[id, value]] : [];
    })) });
  const effort = (id: string, value: Effort) => change({ ...roster, efforts: { ...roster.efforts, [id]: value } });
  const move = (index: number, direction: -1 | 1) => {
    const next = [...roster.entrants];
    [next[index], next[index + direction]] = [next[index + direction], next[index]];
    update(next);
  };
  return <>
    <h2>Выбор участников · {roster.entrants.length}/{limit}</h2>
    <div className="filters">
      <input aria-label="Поиск моделей для турнира" value={query} onChange={event => setQuery(event.target.value)} placeholder="Найти модель"/>
      {available.some(person => person.desktopModelId) && <label className="check-label"><input type="checkbox" checked={desktopOnly} onChange={event => setDesktopOnly(event.target.checked)}/>Только Arena Desktop</label>}
    </div>
    {official && <label className="check-label"><input type="checkbox" checked={roster.allowExperimental}
      onChange={event => change({ ...roster, allowExperimental: event.target.checked })}/>Разрешить экспериментальные записи вне Elo</label>}
    <div className="button-row">
      <button type="button" className="button secondary" disabled={roster.entrants.length >= limit || !addable.length}
        onClick={() => update([...roster.entrants, ...addable.map(person => person.id)].slice(0, limit))}>Выбрать все из фильтра (до {limit})</button>
      <button type="button" className="text-button" disabled={!roster.entrants.length} onClick={() => update([])}>Снять всё</button>
    </div>
    <div className="entrant-picker">{visible.map(person => {
      const registration = selectedByModel.get(modelIdentity(person));
      return <label key={person.id} className="check-label">
        <input type="checkbox" checked={!!registration} disabled={!registration && (!canSelect(person) || roster.entrants.length >= limit)}
          onChange={event => update(event.target.checked ? [...roster.entrants, person.id] : roster.entrants.filter(id => id !== registration?.id))}/>
        <Avatar person={person} small/><span>{person.displayName}
          {(person.desktopModelId||person.chatProfileId) && <small>{person.platform}{fixedEffort(person) && ' · '+formatEffort(fixedEffort(person)!)}</small>}{person.participantType !== 'fixed_model' && <small> · {participantTypes[person.participantType]}</small>}</span>
      </label>;
    })}</div>
    {!visible.length && <p>По этому фильтру нет доступных моделей.</p>}
    <h2>Выбранный состав</h2>
    {selected.some(person => !canSelect(person)) && <p role="alert">Уберите экспериментальные записи или разрешите их участие.</p>}
    <label>Посев<select value={roster.seeding} onChange={event => change({ ...roster, seeding: event.target.value as Roster['seeding'] })}>
      <option value="manual">Вручную</option><option value="random">Случайный по seed</option><option value="rating">По рейтингу</option>
    </select></label>
    {!selected.length && <p>Выберите минимум две модели. Для неизвестного Effort оставьте «Авто».</p>}
    <div className="roster-selected">{selected.map((person, index) => {
      const fixed=fixedEffort(person);
      const value = fixed ?? roster.efforts[person.id] ?? autoEffort;
      const label = fixed ? [person.displayName,person.platform,formatEffort(fixed)].filter(Boolean).join(' · ') : person.displayName;
      return <div className="panel roster-row" key={person.id}>
        <span>#{index + 1}</span><Avatar person={person} small/><strong>{person.displayName}{person.chatProfileId&&<small> · {person.platform}</small>}</strong>
        {person.engineId?<small>Фиксированный уровень движка</small>:<label>Effort<select aria-label={'Effort для ' + label} disabled={!!fixed}
          title={fixed ? 'Задан выбранным профилем. Другой Effort выбирается в списке моделей.' : undefined}
          value={value.level} onChange={event => effort(person.id, { level: event.target.value as Effort['level'] })}>
          {Object.entries(effortLabels).map(([key, name]) => <option key={key} value={key}>{name}</option>)}</select></label>}
        {value.level === 'custom' && <label>Свой Effort<input required maxLength={100} value={value.custom ?? ''}
          onChange={event => effort(person.id, { level: 'custom', custom: event.target.value })}/></label>}
        <div className="button-row">
          <button className="text-button" type="button" aria-label={'Поднять ' + person.displayName} disabled={roster.seeding !== 'manual' || index === 0} onClick={() => move(index, -1)}>↑</button>
          <button className="text-button" type="button" aria-label={'Опустить ' + person.displayName} disabled={roster.seeding !== 'manual' || index === selected.length - 1} onClick={() => move(index, 1)}>↓</button>
          <button className="text-button" type="button" aria-label={'Убрать ' + person.displayName} onClick={() => update(roster.entrants.filter(id => id !== person.id))}>Убрать</button>
        </div>
      </div>;
    })}</div>
  </>;
}
