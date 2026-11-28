import type { Pair } from './game.js';

export type Format = 'single_elimination' | 'round_robin' | 'swiss';
export type Slots = Pair<string | null>;
export interface ScoreRow {
  id: string; seed: number; points: number; wins: number; buchholz: number; sb: number; byes: number;
  headToHead: number; place: number;
}
export interface MatchRecord { players: Slots; winnerId: string | null; done: boolean; method?: string }

export function bracket(seeds: string[]): Slots[] {
  let order = [1, 2];
  while (order.length < seeds.length) order = order.flatMap(seed => [seed, 2 * order.length + 1 - seed]);
  return order.filter((_value, i) => i % 2 === 0).map((value, i) => [seeds[value - 1] ?? null, seeds[order[i * 2 + 1] - 1] ?? null]);
}

export function roundRobin(seeds: string[]): Slots[][] {
  const circle: (string | null)[] = [...seeds];
  if (circle.length % 2) circle.push(null);
  return Array.from({ length: circle.length - 1 }, () => {
    const pairs: Slots[] = circle.slice(0, circle.length / 2).map((id, i) => [id, circle[circle.length - i - 1]]);
    circle.splice(1, 0, circle.pop()!);
    return pairs;
  });
}

export function standings(seeds: string[], matches: MatchRecord[], format: Format, rounds: number) {
  const rows = seeds.map((id, seed): ScoreRow => ({ id, seed: seed + 1, points: 0, wins: 0, buchholz: 0, sb: 0, byes: 0,
    headToHead: 0, place: 0 }));
  const map = new Map(rows.map(row => [row.id, row]));
  const played = matches.filter(match => match.done);
  const score = (id: string, winner: string | null) => winner === null ? 0.5 : winner === id ? 1 : 0;
  for (const match of played) {
    for (const id of match.players) {
      if (id === null) continue;
      const row = map.get(id)!;
      if (match.players.includes(null)) {
        row.byes++;
        if (format === 'swiss') row.points++;
      } else {
        row.points += score(id, match.winnerId);
        if (match.winnerId === id) row.wins++;
      }
    }
  }
  for (const { players: [a, b], winnerId } of played) {
    if (!a || !b) continue;
    const left = map.get(a)!, right = map.get(b)!;
    left.buchholz += right.points;
    right.buchholz += left.points;
    left.sb += right.points * score(a, winnerId);
    right.sb += left.points * score(b, winnerId);
  }
  for (const row of rows) row.buchholz += row.byes * rounds * 0.5;
  if (format === 'swiss') {
    rows.sort((a, b) => b.points - a.points || b.buchholz - a.buchholz || b.wins - a.wins || b.sb - a.sb || a.seed - b.seed);
    return rows.map((row, index) => ({ ...row, place: index + 1 }));
  }
  rows.sort((a, b) => b.points - a.points || b.wins - a.wins || a.seed - b.seed);
  for (let i = 0; i < rows.length;) {
    let end = i + 1;
    while (end < rows.length && rows[end].points === rows[i].points && rows[end].wins === rows[i].wins) end++;
    const group = rows.slice(i, end);
    const ids = new Set(group.map(row => row.id));
    const mutual = played.filter(match => match.players.every(id => id !== null && ids.has(id)));
    const complete = mutual.length === group.length * (group.length - 1) / 2;
    const mini = (id: string) => complete ? mutual.reduce((total, match) =>
      total + (match.players.includes(id) ? score(id, match.winnerId) : 0), 0) : 0;
    for (const row of group) row.headToHead = mini(row.id);
    group.sort((a, b) => b.headToHead - a.headToHead || b.sb - a.sb || a.seed - b.seed);
    rows.splice(i, group.length, ...group);
    i = end;
  }
  if (format === 'round_robin') rows.forEach((row, index) => {
    const previous = rows[index - 1];
    row.place = previous && previous.points === row.points && previous.wins === row.wins &&
      previous.headToHead === row.headToHead && previous.sb === row.sb ? previous.place : index + 1;
  });
  return rows;
}

export function swiss(seeds: string[], matches: MatchRecord[], rounds: number): Slots[] {
  const ordered = standings(seeds, matches, 'swiss', rounds);
  const bye = ordered.length % 2 ? [...ordered].reverse().sort((a, b) => Number(a.byes > 0) - Number(b.byes > 0) || a.points - b.points || b.seed - a.seed)[0] : undefined;
  const rows = ordered.filter(row => row !== bye);
  const withBye = (pairs: Slots[]): Slots[] => bye ? [...pairs, [bye.id, null]] : pairs;
  if (!matches.length) {
    const half = rows.length / 2;
    return withBye(rows.slice(0, half).map((row, i) => [row.id, rows[i + half].id]));
  }
  const pairKey = (a: string, b: string) => a < b ? a + '/' + b : b + '/' + a;
  const used = new Set(matches.flatMap(({ players: [a, b] }) => a && b ? [pairKey(a, b)] : []));
  const balance = new Map(seeds.map(id => [id, 0]));
  for (const { players: [a, b], done } of matches) {
    if (a && b && done) {
      balance.set(a, balance.get(a)! + 1);
      balance.set(b, balance.get(b)! - 1);
    }
  }
  let best: { pairs: Slots[]; repeats: number; gap: number; sides: number } | undefined;
  let nodes = 0;
  function search(remaining: ScoreRow[], pairs: Slots[], repeats: number, gap: number, sides: number) {
    if (++nodes > 75_000 || (best && (repeats > best.repeats || (repeats === best.repeats &&
      (gap > best.gap || (gap === best.gap && sides >= best.sides)))))) return;
    if (!remaining.length) {
      best = { pairs, repeats, gap, sides };
      return;
    }
    const [a, ...rest] = remaining;
    const candidates = rest.map(b => ({ b, repeat: Number(used.has(pairKey(a.id, b.id))), delta: Math.abs(a.points - b.points) }))
      .sort((x, y) => x.repeat - y.repeat || x.delta - y.delta || x.b.seed - y.b.seed);
    for (const { b, repeat, delta } of candidates) {
      const direct = Math.abs(balance.get(a.id)! + 1) + Math.abs(balance.get(b.id)! - 1);
      const reverse = Math.abs(balance.get(b.id)! + 1) + Math.abs(balance.get(a.id)! - 1);
      const pair: Slots = direct <= reverse ? [a.id, b.id] : [b.id, a.id];
      search(rest.filter(row => row !== b), [...pairs, pair], repeats + repeat, gap + delta, sides + Math.min(direct, reverse));
      if (best?.repeats === 0 && best.gap === 0 && best.sides === 0) break;
    }
  }
  search(rows, [], 0, 0, 0);
  return withBye(best!.pairs);
}
