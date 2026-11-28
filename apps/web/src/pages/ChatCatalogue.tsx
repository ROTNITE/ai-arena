import { useState } from 'react';
import { ExternalLink, Import } from 'lucide-react';
import { chatProviders, type ChatChannel, type ChatProfile, type ChatProvider } from '../../../../packages/shared/src/chat-profiles.js';
import { formatEffort } from '../../../../packages/shared/src/effort.js';
import { post, useData } from '../api.js';
import { ErrorNotice } from '../ui.js';

export function ChatCatalogue({onImport}:{onImport:()=>void}) {
  return <details className="panel chat-catalogue">
    <summary>ChatGPT, Z.ai и DeepSeek</summary>
    <Catalogue onImport={onImport}/>
  </details>;
}
function Catalogue({onImport}:{onImport:()=>void}) {
  const data=useData<{profiles:ChatProfile[];configuredApi:ChatProvider[]}>('/chat-profiles');
  const [provider,setProvider]=useState<ChatProvider>('openai');
  const [channel,setChannel]=useState<ChatChannel>('web');
  const [skipped,setSkipped]=useState<string[]>([]);
  const [status,setStatus]=useState('');
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const all=data.data?.profiles.filter(profile=>profile.provider===provider&&profile.channel===channel)??[];
  const ids=all.filter(profile=>!skipped.includes(profile.id)).map(profile=>profile.id);
  const tournamentPack=data.data?.profiles.filter(profile=>profile.channel==='api'&&(profile.provider==='openai'||profile.provider==='zai'))
    .map(profile=>profile.id)??[];
  async function add(selected: string[]) {
    setBusy(true);setError('');setStatus('');
    try {
      const result=await post<{total:number;created:number}>('/participants/chat-profiles',{ids:selected});
      setStatus('Выбрано '+result.total+' · добавлено '+result.created+' · уже было '+(result.total-result.created)+'.');
      onImport();
    } catch (issue) {setError((issue as Error).message);}
    finally {setBusy(false);}
  }
  return <div className="form chat-catalogue-body">
    <p>Импорт готовых профилей. Наличие вариантов в твоём веб-аккаунте арена не проверяет.</p>
    <div className="button-row">
      <button type="button" className="button secondary" disabled={!tournamentPack.length||busy} onClick={()=>void add(tournamentPack)}>
        <Import size={16}/>Импортировать все API-профили OpenAI и Z.ai{tournamentPack.length>0?' · '+tournamentPack.length:''}
      </button>
      <small>Импорт не отправляет запросы моделям и не требует ключей. Ключи нужны для запуска матча.</small>
    </div>
    <div className="form-grid">
      <label htmlFor="chat-provider-select"><span id="chat-provider-label">Площадка</span><select id="chat-provider-select" aria-labelledby="chat-provider-label" aria-label="Площадка" value={provider} onChange={e=>{setProvider(e.target.value as ChatProvider);setStatus('');}}>
        {Object.entries(chatProviders).map(([id,info])=><option key={id} value={id}>{info.webName}</option>)}</select></label>
      <label htmlFor="chat-channel-select"><span id="chat-channel-label">Подключение</span><select id="chat-channel-select" aria-labelledby="chat-channel-label" aria-label="Подключение" value={channel} onChange={e=>{setChannel(e.target.value as ChatChannel);setStatus('');}}>
        <option value="web">Обычный веб-чат · ручной ввод</option><option value="api">Официальный API · автоигра</option>
      </select></label>
    </div>
    {channel==='api' ? <small>{data.data?.configuredApi.includes(provider)?'Ключ настроен на сервере.':'Для автоигры понадобится отдельный ключ API.'}
      {' '}API использует свой биллинг и не создаёт чат в веб-интерфейсе.</small> :
      <div className="button-row"><a className="button secondary" href={chatProviders[provider].url} target="_blank" rel="noreferrer"><ExternalLink size={15}/>Открыть чат</a>
        <small>Открой обычный Chat и выбери модель и Effort из профиля.</small></div>}
    <div className="entrant-picker">{all.map(profile=><label key={profile.id} className="check-label">
      <input type="checkbox" checked={!skipped.includes(profile.id)} onChange={e=>setSkipped(previous=>e.target.checked?previous.filter(id=>id!==profile.id):[...previous,profile.id])}/>
      <span>{profile.model}<small>{formatEffort(profile.effort)}</small></span></label>)}</div>
    <div className="button-row"><button type="button" className="button primary" disabled={!ids.length||busy} onClick={()=>void add(ids)}><Import size={16}/>Импортировать выбранные</button></div>
    {status && <small role="status">{status}</small>}
    <ErrorNotice>{error||data.error}</ErrorNotice>
  </div>;
}
