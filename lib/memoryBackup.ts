import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase } from './supabase';
import { loadGoogleMemoryBackup, saveGoogleMemoryBackup } from './googleWorkspace';
import type { MemoryState } from './memory';

const STATE_KEY='flowos:memory:v1';
const PENDING_KEY='flowos:memory:backup-pending:v1';
const LAST_BACKUP_KEY='flowos:memory:backup-last-success:v1';
const SAFETY_KEY='flowos:memory:pre-restore:v1';
const BACKUP_VERSION=1;
type Envelope={version:number;userId:string;createdAt:string;state:MemoryState};
let timer:ReturnType<typeof setTimeout>|null=null;
let inFlight:Promise<string>|null=null;
let latestQueuedState:MemoryState|null=null;
function validState(value:any):value is MemoryState{return !!value&&typeof value==='object'&&Array.isArray(value.records)&&Array.isArray(value.reflections)&&!!value.promptHistory&&typeof value.promptHistory==='object';}
function hasContent(state:MemoryState){return state.records.length>0||state.reflections.length>0||Object.keys(state.promptHistory).length>0;}
async function currentUserId(){const {data,error}=await supabase.auth.getUser();if(error)throw error;if(!data.user?.id)throw new Error('Accedi a FlowOS per usare il backup della Memoria.');return data.user.id;}
async function upload(state:MemoryState){if(inFlight)return inFlight;inFlight=(async()=>{const userId=await currentUserId();const createdAt=state.updatedAt??new Date().toISOString();const envelope:Envelope={version:BACKUP_VERSION,userId,createdAt,state};await saveGoogleMemoryBackup(envelope);await AsyncStorage.setItem(LAST_BACKUP_KEY,createdAt);await AsyncStorage.removeItem(PENDING_KEY);return createdAt;})().finally(()=>{inFlight=null;});return inFlight;}
export function queueMemoryBackup(state:MemoryState){latestQueuedState=state;void AsyncStorage.setItem(PENDING_KEY,'1');if(timer)clearTimeout(timer);timer=setTimeout(()=>{timer=null;const snapshot=latestQueuedState;if(!snapshot)return;void upload(snapshot).then(()=>{if(latestQueuedState!==snapshot)queueMemoryBackup(latestQueuedState!);}).catch(()=>undefined);},1800);}
export async function flushPendingMemoryBackup(state:MemoryState){const pending=await AsyncStorage.getItem(PENDING_KEY);if(pending!=='1')return null;try{return await upload(state);}catch{return null;}}
async function readEnvelope(userId:string):Promise<Envelope>{const result=await loadGoogleMemoryBackup();const raw=result.backup as Partial<Envelope>|null;if(!raw||raw.version!==BACKUP_VERSION||raw.userId!==userId||!validState(raw.state)||typeof raw.createdAt!=='string')throw new Error('Il backup della Memoria non è valido o non appartiene a questo account FlowOS.');return raw as Envelope;}
export async function checkMemoryBackup(state:MemoryState):Promise<{remoteNewer:boolean;remoteCreatedAt:string|null;localCreatedAt:string|null;error?:string}>{try{const userId=await currentUserId();let remote:Envelope;try{remote=await readEnvelope(userId);}catch(error){const message=error instanceof Error?error.message:String(error);if(/404|Nessun backup trovato/i.test(message)){if(hasContent(state))try{await upload(state);}catch(e){return {remoteNewer:false,remoteCreatedAt:null,localCreatedAt:state.updatedAt??null,error:e instanceof Error?e.message:String(e)};}return {remoteNewer:false,remoteCreatedAt:null,localCreatedAt:state.updatedAt??null};}throw error;}const localTime=state.updatedAt?new Date(state.updatedAt).getTime():0,remoteTime=new Date(remote.createdAt).getTime();if(remoteTime>localTime)return {remoteNewer:true,remoteCreatedAt:remote.createdAt,localCreatedAt:state.updatedAt??null};if(localTime>remoteTime)await upload(state);else await flushPendingMemoryBackup(state);return {remoteNewer:false,remoteCreatedAt:remote.createdAt,localCreatedAt:state.updatedAt??null};}catch(error){return {remoteNewer:false,remoteCreatedAt:null,localCreatedAt:state.updatedAt??null,error:error instanceof Error?error.message:String(error)};}}
export async function saveMemoryBackupNow(state:MemoryState){return upload(state);}
export async function restoreMemoryBackupFromDrive():Promise<{state:MemoryState;createdAt:string}>{const userId=await currentUserId();const envelope=await readEnvelope(userId);const current=await AsyncStorage.getItem(STATE_KEY);if(current)await AsyncStorage.setItem(SAFETY_KEY,current);await AsyncStorage.setItem(STATE_KEY,JSON.stringify(envelope.state));await AsyncStorage.setItem(LAST_BACKUP_KEY,envelope.createdAt);await AsyncStorage.removeItem(PENDING_KEY);return {state:envelope.state,createdAt:envelope.createdAt};}
