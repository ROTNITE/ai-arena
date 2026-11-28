import { Link } from 'react-router-dom';
import { ArrowUpRight, CircleAlert, Plus } from 'lucide-react';
import type { CSSProperties, ReactNode } from 'react';
import { useState } from 'react';
import type { Participant } from '../../../packages/shared/src/index.js';

export const statuses: Record<string, string> = { DRAFT: 'Черновик', READY: 'Сетка готова', ACTIVE: 'Активен', SCHEDULED: 'Ожидает старта',
  IN_PROGRESS: 'В игре', COMPLETED: 'Завершён', FORFEITED: 'Технический исход', PAUSED: 'Пауза', ARCHIVED: 'Архив', ABORTED: 'Остановлен', BYE: 'BYE', QUARANTINED: 'Требуется восстановление' };
export const formats: Record<string, string> = { single_elimination: 'Олимпийская система', round_robin: 'Круговая система', swiss: 'Швейцарская система' };
export function Pill({ status }: { status: string }) {
  return <span className={'pill ' + (['ACTIVE', 'IN_PROGRESS'].includes(status) ? 'live' : '')}><i/>{statuses[status] ?? status}</span>;
}
export function Head({ kicker, title, description, actions }: { kicker: string; title: string; description?: string; actions?: ReactNode }) {
  return <header className="page-head"><div><div className="eyebrow">{kicker}</div><h1>{title}</h1>{description && <p>{description}</p>}</div>{actions && <div className="head-actions">{actions}</div>}</header>;
}
export function Avatar({ person, small = false }: { person: Pick<Participant, 'color' | 'displayName'> & { avatar?: string }; small?: boolean }) {
  const [failed, setFailed] = useState('');
  return <span className={'avatar' + (small ? ' small' : '')} style={{ '--player': person.color } as CSSProperties}>
    {person.avatar && failed !== person.avatar ? <img src={'/api/v1/avatars/' + person.avatar} alt="" onError={() => setFailed(person.avatar!)}/>
      : person.displayName.split(/\s+/).slice(0, 2).map(value => value[0]?.toUpperCase()).join('')}</span>;
}
export function ErrorNotice({ children }: { children?: ReactNode }) {
  return children ? <div role="alert" className="error-notice"><CircleAlert size={17}/><span>{children}</span></div> : null;
}
export function Loading() { return <div className="skeleton" role="status">Загрузка…</div>; }
export function Empty({ title, description, to, action }: { title: string; description: string; to?: string; action?: string }) {
  return <div className="panel empty"><span className="empty-mark"><Plus size={22}/></span><h2>{title}</h2><p>{description}</p>
    {to && action && <Link className="button secondary" to={to}>{action}<ArrowUpRight size={15}/></Link>}</div>;
}
