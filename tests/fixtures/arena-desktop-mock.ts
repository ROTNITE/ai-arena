import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export const names = [
  'claude-sonnet-5-5-high', 'gemini-4-argon-high', 'gemini-3.8-flash-high', 'mimo-v2.6-pro', 'glm-5.3-flash',
  'mimo-v2.6-flash', 'gpt-6-luna-max', 'qwen3.8-27b', 'claude-haiku-5-5-high', 'deepseek-v4.1-flash-high',
  'deepseek-v4.1-flash-max', 'gpt-6.1-terra-low', 'grok-4.6-medium', 'inkling-medium', 'kimi-k3',
  'muse-ember-max', 'muse-spark-1.3-xhigh',
];
export type Send = { chat_id: string; model_id: string; mode: string; modality: string; message: string; tools: boolean };
export const decisionId = (send: Send) => /^DECISION_ID: ([a-f0-9-]+)$/m.exec(send.message)?.[1] ?? '';
export const goodAnswer = (send: Send) => {
  const turn = +( /^TURN: (\d+)$/m.exec(send.message)?.[1] ?? 1);
  const cell = ['A1', 'B1', 'A2', 'B2', 'A3'][turn - 1];
  return 'DECISION_ID: ' + decisionId(send) + '\nACTION: ' + JSON.stringify({ type: 'place', cell });
};
export const event = (res: ServerResponse, payload: object) => res.write('data: ' + JSON.stringify(payload) + '\r\n\r\n');
export function done(res: ServerResponse, send: Send, text = goodAnswer(send)) {
  event(res, { type: 'done', chat_id: send.chat_id, dual: false, text_a: text, text_b: '' });
  res.end();
}
export async function fakeDesktop(onSend?: (res: ServerResponse, send: Send, index: number) => void) {
  const turns: Send[] = [];
  const stops: unknown[] = [];
  const modelQueries: string[] = [];
  const statusQueries: string[] = [];
  const models = names.map(name => ({ id: 'exact/' + name, name, org: 'fixture', color: '#C7C2BC' }));
  let account = 'test-account';
  let token = 'd'.repeat(43);
  let enabledMemory = false;
  let workspace = false;
  let showCount = 0;
  let metadataAvailable=true;
  let usage:object|undefined;
  const chats = new Map<string,{id:string;eval_id:string;mode:string;modality:string;message_count:number}>();
  const server = createServer(async (req, res) => {
    const url = req.url ?? '';
    const json = (body: object, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (url === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end('<html><head><title>Arena Desktop</title><meta name="api-token" content="' + token + '"></head></html>');
    }
    if (req.headers['x-arena-token'] !== token) return json({ error: 'Missing or invalid API token' }, 403);
    if (url === '/api/status' || url === '/api/status?refresh=1') {
      statusQueries.push(url);
      return json({ app_version: '1.6.0', desktop: true, authenticated: true,
        current_account_id: account, engine: { ready: true }, workspace_chosen: workspace });
    }
    if (url.startsWith('/api/models?mode=direct&modality=text')) {
      modelQueries.push(url);
      return json(models);
    }
    if (url === '/api/usage'&&usage) return json(usage);
    if (url === '/api/chats') return metadataAvailable ? json([...chats.values()]) : json({error:'Unsupported'},404);
    if (url === '/api/memory') return json({ enabled: enabledMemory, folder: workspace ? 'C:/fixture' : null });
    if (url === '/api/engine/show') { showCount++; return json({ ok: true }); }
    if (url !== '/api/chat' && url !== '/api/stop') return json({ error: 'Unknown route' }, 404);
    const parts: Buffer[] = [];
    for await (const chunk of req) parts.push(Buffer.from(chunk));
    const data = JSON.parse(Buffer.concat(parts).toString()) as Send;
    if (url === '/api/stop') {
      stops.push(data);
      return json({ ok: true });
    }
    turns.push(data);
    const chat=chats.get(data.chat_id)??{id:data.chat_id,eval_id:'remote-'+data.chat_id,mode:'direct',modality:'text',message_count:0};
    chats.set(data.chat_id,chat);
    chat.message_count++;
    res.once('finish',()=>{ chat.message_count++; });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    event(res, { type: 'meta', chat_id: data.chat_id, mode: 'direct', modality: 'text', dual: false });
    if (onSend) return onSend(res, data, turns.length - 1);
    done(res, data);
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = (server.address() as AddressInfo).port;
  return { port, turns, stops, models, modelQueries, statusQueries,
    dropRemoteContext: (id:string) => { const chat=chats.get(id); if(chat) chat.eval_id='renewed-'+id; },
    noMetadata: () => { metadataAvailable=false; },
    setUsage: (value:object) => {usage=value},
    showCount: () => showCount, setAccount: (value: string) => { account = value; },
    rotateToken: () => { token = 'e'.repeat(43); },
    setPrivateMemory: () => { enabledMemory = true; workspace = true; },
    close: async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); },
  };
}
