import { useCallback, useEffect, useState } from 'react';
import type { Arena } from '../../server/src/services/arena.js';
import type { GameId } from '../../../packages/core/src/game.js';

export type Match = ReturnType<Arena['match']>;
export type Tournament = ReturnType<Arena['tournament']>;
export type Decision = NonNullable<ReturnType<Arena['currentDecision']>>;
export type Replay = ReturnType<Arena['replay']>;
export type Event = Match['events'][number];
export type GameInfo = { id: GameId; title: string; rulesetVersion: string; sides: [string, string] };
export class ApiError extends Error {
  constructor(public data: { message?: string; code?: string; remaining?: number;details?:{path:(string|number)[];message:string}[];requestId?:string }, public status: number) {
    super((data.message ?? data.code ?? 'Не удалось выполнить запрос.')+(Array.isArray(data.details)&&data.details.length?' '+data.details.map(issue=>(issue.path.join('.')||'request')+': '+issue.message).join('; '):''));
  }
}
export async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(path.startsWith('/health') ? path : '/api/v1' + path, {
    method, ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  const result = await response.json();
  if (!response.ok) throw new ApiError(result, response.status);
  return result as T;
}
export const post = <T>(path: string, body?: unknown) => api<T>(path, 'POST', body);
export function useData<T>(path: string) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion(v => v + 1), []);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError('');
    api<T>(path).then(value => { if (alive) setData(value); }).catch(err => { if (alive) setError(err.message); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [path, version]);
  return { data, error, loading, refresh, setData };
}
export function download(name: string, data: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
