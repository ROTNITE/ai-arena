import type { Effort } from './effort.js';
import { engineProfile } from './engine-profiles.js';

export type ChatProvider = 'openai' | 'zai' | 'deepseek';
export type ChatChannel = 'web' | 'api';
export const chatProviders = {
  openai: {name:'OpenAI', webName:'ChatGPT · Chat', apiName:'OpenAI API', url:'https://chatgpt.com/'},
  zai: {name:'Z.ai', webName:'Z.ai Chat', apiName:'Z.ai API', url:'https://chat.z.ai/'},
  deepseek: {name:'DeepSeek', webName:'DeepSeek Chat', apiName:'DeepSeek API', url:'https://chat.deepseek.com/'},
} as const;
type Level = Effort['level'];
type Definition = {model:string; webEfforts:Level[]; apiModel:string; apiEfforts:PerLevel};
type PerLevel = Partial<Record<Level,string>>;
const families: Record<ChatProvider,Definition[]> = {
  openai: [
    {model:'GPT-6',webEfforts:['instant','medium','high'],apiModel:'gpt-6-sol',apiEfforts:{instant:'none',medium:'medium',high:'high'}},
    {model:'GPT-5.6 Sol',webEfforts:['instant','medium','high'],apiModel:'gpt-5.6-sol',apiEfforts:{instant:'none',medium:'medium',high:'high'}},
  ],
  zai: [
    {model:'GLM-5.2',webEfforts:['high','max'],apiModel:'glm-5.2',apiEfforts:{high:'high',max:'max'}},
    {model:'GLM-5.3',webEfforts:['low','high','max'],apiModel:'glm-5.3',apiEfforts:{low:'low',high:'high',max:'max'}},
    {model:'GLM-5.3-Flash',webEfforts:['low','high','max'],apiModel:'glm-5.3-flash',apiEfforts:{low:'low',high:'high',max:'max'}},
  ],
  deepseek: [
    {model:'DeepSeek-V4.1-Flash',webEfforts:['instant','thinking'],apiModel:'deepseek-flash',apiEfforts:{instant:'none',thinking:'high'}},
  ],
};
export type ChatProfile = {id:string; provider:ChatProvider; channel:ChatChannel; model:string; effort:Effort;
  apiModel?:string; apiEffort?:string; platform:string; chatUrl:string};
export const chatProfiles: readonly ChatProfile[] = (Object.keys(families) as ChatProvider[]).flatMap(provider=>{
  const info=chatProviders[provider];
  return families[provider].flatMap(family=>(['web','api'] as const).flatMap(channel=>
    (channel==='web'?family.webEfforts:Object.keys(family.apiEfforts) as Level[]).map(level=>({
      id:[channel,provider,family.apiModel,level].join('/'),provider,channel,model:family.model,effort:{level},
      platform:channel==='web'?info.webName:info.apiName,chatUrl:channel==='web'?info.url:'',
      ...(channel==='api'?{apiModel:family.apiModel,apiEffort:family.apiEfforts[level]}:{}),
    }))));
});
const byId=new Map(chatProfiles.map(profile=>[profile.id,profile]));
export const chatProfile = (id?:string) => id ? byId.get(id) : undefined;
export const fixedEffort = (person?:{desktopEffort?:Effort;chatProfileId?:string}) => chatProfile(person?.chatProfileId)?.effort ?? person?.desktopEffort;
export const apiProfile = (person?:{chatProfileId?:string}) => {
  const profile=chatProfile(person?.chatProfileId);
  return profile?.channel==='api'?profile:undefined;
};
export const automaticProfile = (person:{chatProfileId?:string;desktopModelId?:string;engineId?:string}) => !!person.desktopModelId || !!apiProfile(person)||!!engineProfile(person);
export const effortKey=(effort:Effort)=>JSON.stringify([effort.level,effort.custom??null]);
