import AsyncStorage from '@react-native-async-storage/async-storage';
import { queueMemoryBackup } from './memoryBackup';
export type MemorySession='morning'|'evening';
export type MemoryRecord={id:string;subject:string;content:string;createdAt:string;nextReviewAt:string;reviewCount:number;lastReviewedAt?:string};
export type MemoryReflection={dateKey:string;session:MemorySession;answers:Record<string,string>;savedAt:string};
export type MemoryState={records:MemoryRecord[];reflections:MemoryReflection[];promptHistory:Record<string,string[]>;updatedAt?:string};
const KEY='flowos:memory:v1',DAY=86400000,INTERVALS=[1,3,7,14,30,90,180,365];
const MORNING=[
{id:'yesterday-people',category:'recent',question:'Chi hai incontrato o sentito ieri? Quale dettaglio della sua vita vorresti ricordare?'},
{id:'yesterday-conversation',category:'recent',question:'Quale conversazione di ieri merita di essere ricostruita? Quali dettagli ricordi senza aiutarti con appunti?'},
{id:'yesterday-episode',category:'recent',question:'Quale episodio di ieri vorresti riuscire a raccontare anche tra qualche anno?'},
{id:'yesterday-detail',category:'recent',question:'Quale piccolo dettaglio di ieri potrebbe diventare importante in futuro?'},
{id:'past-person',category:'past',question:'Ripensa a una persona che non vedi da tempo: quali dettagli della sua vita ricordi?'},
{id:'past-event',category:'past',question:'Quale episodio significativo di settimane, mesi o anni fa riesci a rivivere con precisione?'},
{id:'past-conversation',category:'past',question:'Quale conversazione passata potrebbe esserti utile ricordare oggi?'}];
const EVENING=[
{id:'today-people',category:'recent',question:'Chi hai incontrato o sentito oggi? Che cosa di nuovo hai scoperto su questa persona?'},
{id:'next-meeting',category:'recent',question:'Quali dettagli vorresti ricordare le prossime volte che rivedrai questa persona?'},
{id:'useful-conversation',category:'recent',question:'Quali dettagli delle conversazioni potrebbero tornarti utili?'},
{id:'today-episode',category:'recent',question:'Quali episodi vorresti conservare nella memoria?'},
{id:'years-detail',category:'past',question:'Quali dettagli vorresti ricordare anche tra qualche anno?'},
{id:'past-salient',category:'past',question:'Quale ricordo passato, di giorni o anni fa, vale la pena riportare alla mente oggi?'},
{id:'relationship-detail',category:'past',question:'Cosa hai imparato tempo fa su una persona importante che non vuoi dimenticare?'}];
export const emptyMemoryState=():MemoryState=>({records:[],reflections:[],promptHistory:{}});
export function dateKey(date=new Date()){return date.getFullYear()+'-'+String(date.getMonth()+1).padStart(2,'0')+'-'+String(date.getDate()).padStart(2,'0');}
export async function loadMemoryState():Promise<MemoryState>{try{const raw=await AsyncStorage.getItem(KEY);if(!raw)return emptyMemoryState();const v=JSON.parse(raw) as Partial<MemoryState>;return {records:Array.isArray(v.records)?v.records:[],reflections:Array.isArray(v.reflections)?v.reflections:[],promptHistory:v.promptHistory&&typeof v.promptHistory==='object'?v.promptHistory:{},updatedAt:typeof v.updatedAt==='string'?v.updatedAt:undefined};}catch{return emptyMemoryState();}}
async function persist(s:MemoryState){const next={...s,updatedAt:new Date().toISOString()};await AsyncStorage.setItem(KEY,JSON.stringify(next));queueMemoryBackup(next);}
export function buildMemoryPrompts(session:MemorySession,date=new Date(),history:Record<string,string[]>={}){const key=dateKey(date),pool=session==='morning'?MORNING:EVENING,recent=Object.entries(history).filter(([d])=>d<key).sort(([a],[b])=>b.localeCompare(a)).slice(0,7).flatMap(([,ids])=>ids),seen=new Set(recent),offset=Math.floor(date.getTime()/DAY)%pool.length,ordered=[...pool].sort((a,b)=>((pool.indexOf(a)-offset+pool.length)%pool.length)-((pool.indexOf(b)-offset+pool.length)%pool.length)),first=ordered.find(x=>x.category==='recent'&&!seen.has(x.id))??ordered.find(x=>x.category==='recent')!,past=ordered.find(x=>x.category==='past'&&!seen.has(x.id))??ordered.find(x=>x.category==='past')!,third=ordered.find(x=>x.id!==first.id&&x.id!==past.id&&!seen.has(x.id))??ordered.find(x=>x.id!==first.id&&x.id!==past.id)!;return [first,past,third].map(x=>({id:x.id,question:x.question,category:x.category}));}
export function getDueMemoryRecords(records:MemoryRecord[],now=new Date(),limit=3){const due=records.filter(x=>new Date(x.nextReviewAt).getTime()<=now.getTime()).sort((a,b)=>a.nextReviewAt.localeCompare(b.nextReviewAt)),subjects=new Set<string>();return due.filter(x=>{const k=x.subject.trim().toLocaleLowerCase();if(subjects.has(k))return false;subjects.add(k);return true;}).slice(0,limit);}
export async function saveMemoryReflection(session:MemorySession,answers:Record<string,string>,date=new Date()){const s=await loadMemoryState(),key=dateKey(date),r:MemoryReflection={dateKey:key,session,answers,savedAt:new Date().toISOString()},reflections=[...s.reflections.filter(x=>!(x.dateKey===key&&x.session===session)),r].slice(-180),ids=buildMemoryPrompts(session,date,s.promptHistory).map(x=>x.id),next={...s,reflections,promptHistory:{...s.promptHistory,[key]:[...new Set([...(s.promptHistory[key]??[]),...ids])]}};await persist(next);return next;}
export async function addMemoryRecord(subject:string,content:string,now=new Date()){if(!subject.trim()||!content.trim())throw new Error('Inserisci un argomento e un dettaglio da conservare.');const s=await loadMemoryState(),createdAt=now.toISOString(),r:MemoryRecord={id:'memory-'+now.getTime()+'-'+Math.random().toString(36).slice(2,8),subject:subject.trim(),content:content.trim(),createdAt,nextReviewAt:new Date(now.getTime()+DAY).toISOString(),reviewCount:0},next={...s,records:[r,...s.records]};await persist(next);return next;}
export async function markMemoryReviewed(id:string,now=new Date()){const s=await loadMemoryState(),records=s.records.map(x=>{if(x.id!==id)return x;const interval=INTERVALS[Math.min(x.reviewCount,INTERVALS.length-1)];return {...x,reviewCount:x.reviewCount+1,lastReviewedAt:now.toISOString(),nextReviewAt:new Date(now.getTime()+interval*DAY).toISOString()};}),next={...s,records};await persist(next);return next;}
export async function deleteMemoryRecord(id:string){const s=await loadMemoryState(),next={...s,records:s.records.filter(x=>x.id!==id)};await persist(next);return next;}
