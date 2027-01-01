import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import {Platform} from 'react-native';
import {FLOWOS_AI_DEFAULT_SETTINGS,FLOWOS_AI_SETTINGS_KEY,buildFlowOSAIRequest,extractFlowOSAIText,isValidFlowOSAIKey,normalizeFlowOSAISettings,type FlowOSAIProviderId,type FlowOSAISettings} from '@/lib/flowosAIConfig';
const PREFIX='flowos-ai-provider-key-v1-';
const DEFAULT_TIMEOUT_MS=30000;
function keyName(id:FlowOSAIProviderId){return PREFIX+id;}
function secureOnly(){if(Platform.OS==='web')throw new Error('Per proteggere la tua API key, la configurazione AI è disponibile nell’app mobile FlowOS e non nel browser.');}
export async function loadFlowOSAISettings():Promise<FlowOSAISettings>{try{const raw=await AsyncStorage.getItem(FLOWOS_AI_SETTINGS_KEY);return raw?normalizeFlowOSAISettings(JSON.parse(raw)):{...FLOWOS_AI_DEFAULT_SETTINGS};}catch{return {...FLOWOS_AI_DEFAULT_SETTINGS};}}
export async function saveFlowOSAISettings(s:FlowOSAISettings){await AsyncStorage.setItem(FLOWOS_AI_SETTINGS_KEY,JSON.stringify(normalizeFlowOSAISettings(s)));}
export async function saveFlowOSAIAPIKey(id:FlowOSAIProviderId,value:string){secureOnly();const key=value.trim();if(!isValidFlowOSAIKey(key))throw new Error('Inserisci una API key valida.');await SecureStore.setItemAsync(keyName(id),key);}
export async function getFlowOSAIAPIKey(id:FlowOSAIProviderId){secureOnly();return SecureStore.getItemAsync(keyName(id));}
export async function hasFlowOSAIAPIKey(id:FlowOSAIProviderId){try{return Boolean(await getFlowOSAIAPIKey(id));}catch{return false;}}
export async function deleteFlowOSAIAPIKey(id:FlowOSAIProviderId){secureOnly();await SecureStore.deleteItemAsync(keyName(id));}
export type FlowOSAIGenerationOptions={maxOutputTokens?:number;timeoutMs?:number};
function isGeminiCapacityError(error:unknown){const message=error instanceof Error?error.message:String(error??'');return /HTTP 503|UNAVAILABLE|high demand|overload|temporarily unavailable|capacity|timeout|tempo massimo/i.test(message);}
const wait=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
async function requestPayload(s:FlowOSAISettings,key:string,prompt:string,options:FlowOSAIGenerationOptions={}){
  const maxOutputTokens=Math.max(32,Math.min(4096,Math.floor(options.maxOutputTokens??1024)));
  const timeoutMs=Math.max(5000,Math.min(60000,Math.floor(options.timeoutMs??DEFAULT_TIMEOUT_MS)));
  const models=s.provider==='gemini'?[...new Set([s.model,'gemini-3.8-flash','gemini-3.1-flash-lite'])]:[s.model];
  const deadline=Date.now()+timeoutMs;
  let lastError:unknown=null;
  for(const model of models){
      const remaining=deadline-Date.now();
      if(remaining<=0)break;
      const requestSettings=model===s.model?s:{...s,model};
      const r=buildFlowOSAIRequest(requestSettings.provider,requestSettings.model,key,prompt,requestSettings.customBaseUrl,maxOutputTokens);
      const controller=new AbortController(),attemptTimeout=Math.min(8000,remaining),timeout=setTimeout(()=>controller.abort(),attemptTimeout);
      try{
        const response=await fetch(r.url,{method:'POST',headers:r.headers,body:r.body,signal:controller.signal});
        let data:unknown;
        try{data=await response.json();}catch{throw new Error('Risposta non valida dal provider AI (HTTP '+response.status+').');}
        if(!response.ok){
          const root=data&&typeof data==='object'?data as Record<string,unknown>:{};
          const err=root.error&&typeof root.error==='object'?root.error as Record<string,unknown>:{};
          const message=typeof err.message==='string'?err.message:'Errore del provider AI (HTTP '+response.status+').';
          throw new Error(message.slice(0,500)+' (HTTP '+response.status+').');
        }
        return data;
      }catch(error){
        lastError=controller.signal.aborted?new Error('Il provider AI non ha risposto entro '+Math.round(timeoutMs/1000)+' secondi. Controlla la connessione o riprova.'):error;
        if(s.provider!=='gemini'||!isGeminiCapacityError(lastError))throw lastError;
        if(Date.now()<deadline)await wait(250);
      }finally{clearTimeout(timeout);}
  }
  if(lastError instanceof Error)throw new Error('Gemini è temporaneamente sovraccarico anche sui modelli alternativi gratuiti. Riprova tra poco. Dettaglio: '+lastError.message);
  throw new Error('Connessione al provider AI non riuscita. Riprova.');
}
async function request(s:FlowOSAISettings,key:string,prompt:string,options:FlowOSAIGenerationOptions={}){return extractFlowOSAIText(s.provider,await requestPayload(s,key,prompt,options));}
function requireEnabled(s:FlowOSAISettings){if(!s.enabled)throw new Error('FlowOS AI è disattivata nelle Impostazioni.');}
export async function testFlowOSAIConnection(s:FlowOSAISettings){const key=await getFlowOSAIAPIKey(s.provider);if(!key)throw new Error('Salva prima la API key del provider selezionato.');return request(s,key,'Reply with exactly this text and nothing else: OK.',{maxOutputTokens:32,timeoutMs:15000});}
export async function generateFlowOSAIText(prompt:string,options:FlowOSAIGenerationOptions={}){const s=await loadFlowOSAISettings();requireEnabled(s);const key=await getFlowOSAIAPIKey(s.provider);if(!key)throw new Error('Manca la API key del provider AI selezionato.');return request(s,key,prompt,options);}
