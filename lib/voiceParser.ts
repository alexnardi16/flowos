import type { Commitment } from '../types';

export type VoiceCommand =
  | { type:'add'; title:string; kind:'task'|'event'; when?:string; allDay?:boolean }
  | { type:'delete'; query:string }
  | { type:'complete'; query:string }
  | { type:'postpone'; query:string }
  | { type:'rename'; query:string; title:string }
  | { type:'move'; query:string; when:string; allDay?:boolean }
  | { type:'remind'; query:string; minutesBefore:number };

const MONTHS:Record<string,number>={gennaio:0,febbraio:1,marzo:2,aprile:3,maggio:4,giugno:5,luglio:6,agosto:7,settembre:8,ottobre:9,novembre:10,dicembre:11};
const WEEKDAYS:Record<string,number>={lunedi:1,martedi:2,mercoledi:3,giovedi:4,venerdi:5,sabato:6,domenica:0};

export function normalizeVoiceText(value:string){
  return value.trim().toLocaleLowerCase('it-IT').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[’']/g,' ').replace(/\s+/g,' ').trim();
}
function nextWeekday(base:Date,target:number,forceNext=false){
  const d=new Date(base);let delta=(target-d.getDay()+7)%7;
  if(forceNext&&delta===0)delta=7;
  d.setDate(d.getDate()+delta);
  return d;
}
export type VoiceWhen={when:string;allDay:boolean};
const NUMBER_WORDS:Record<string,number>={una:1,uno:1,due:2,tre:3,quattro:4,cinque:5,sei:6,sette:7,otto:8,nove:9,dieci:10,undici:11,dodici:12,tredici:13,quattordici:14,quindici:15,sedici:16,diciassette:17,diciotto:18,diciannove:19,venti:20,ventuno:21,ventidue:22,ventitre:23,zero:0,trenta:30,quaranta:40,cinquanta:50};
function parseClockTime(lower:string):{hour:number;minute:number}|null|'invalid'{
  const digit=lower.match(/\b(?:alle|ore|verso le)\s*(\d{1,2})(?:[:.](\d{2}))?\b/)??lower.match(/\b(\d{1,2}):(\d{2})\b/);
  if(digit){
    const hour=Number(digit[1]),minute=Number(digit[2]??0);
    return hour>23||minute>59?'invalid':{hour,minute};
  }
  if(/\ba mezzogiorno\b/.test(lower))return{hour:12,minute:0};
  if(/\ba mezzanotte\b/.test(lower))return{hour:0,minute:0};
  const words=Object.keys(NUMBER_WORDS).join('|');
  const word=lower.match(new RegExp(`\\balle\\s+(${words})(?:\\s+e\\s+(mezza|un quarto|${words}))?(?:\\s+(?:del|di|della)\\s+(pomeriggio|mattina|mattino|sera|notte))?\\b`));
  if(!word)return null;
  let hour=NUMBER_WORDS[word[1]],minute=0;
  if(word[2]==='mezza')minute=30;
  else if(word[2]==='un quarto')minute=15;
  else if(word[2])minute=NUMBER_WORDS[word[2]];
  if(hour>23||minute>59)return'invalid';
  const part=word[3];
  if((part==='pomeriggio'||part==='sera')&&hour<12)hour+=12;
  return{hour,minute};
}
function allDayWhen(date:Date):VoiceWhen{
  return{when:new Date(Date.UTC(date.getFullYear(),date.getMonth(),date.getDate())).toISOString(),allDay:true};
}
function extractWhenInfo(text:string):VoiceWhen|undefined{
  const lower=normalizeVoiceText(text),now=new Date();
  const clock=parseClockTime(lower);
  if(clock==='invalid')return undefined;
  if(/\b(?:tra|fra)\s+mezz\s+ora\b/.test(lower))return{when:new Date(now.getTime()+30*60000).toISOString(),allDay:false};
  if(/\b(?:tra|fra)\s+un\s+quarto\s+d\s+ora\b/.test(lower))return{when:new Date(now.getTime()+15*60000).toISOString(),allDay:false};
  const relativeWord=lower.match(/\b(?:tra|fra)\s+(?:un|una)\s+(minuto|minuti|ora|ore|giorno|giorni)\b/);
  if(relativeWord){
    const unit=relativeWord[1],ms=unit.startsWith('minut')?60000:unit.startsWith('or')?3600000:86400000;
    return{when:new Date(now.getTime()+ms).toISOString(),allDay:false};
  }
  const relative=lower.match(/\b(?:tra|fra)\s+(\d+)\s+(minut[oi]|or[ae]|giorn[oi])\b/);
  if(relative){
    const amount=Number(relative[1]),unit=relative[2],ms=unit.startsWith('minut')?60000:unit.startsWith('or')?3600000:86400000;
    return{when:new Date(now.getTime()+amount*ms).toISOString(),allDay:false};
  }
  let date:Date|undefined,partHour:number|undefined;
  if(/\bdopodomani\b/.test(lower)){date=new Date(now);date.setDate(date.getDate()+2);}
  else if(/\bdomattina\b/.test(lower)){date=new Date(now);date.setDate(date.getDate()+1);partHour=9;}
  else if(/\bdomani\b/.test(lower)){date=new Date(now);date.setDate(date.getDate()+1);}
  else if(/\bstasera\b/.test(lower)){date=new Date(now);partHour=19;}
  else if(/\boggi\b/.test(lower)){date=new Date(now);}
  else{
    const weekday=Object.entries(WEEKDAYS).find(([name])=>new RegExp(`\\b${name}(?:\\s+prossim[oa])?\\b`).test(lower));
    if(weekday)date=nextWeekday(now,weekday[1],/prossim/.test(lower));
    const explicit=lower.match(/\b(?:il\s+)?(\d{1,2})\s+(gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre)(?:\s+(\d{4}))?\b/);
    if(explicit){
      const day=Number(explicit[1]),month=MONTHS[explicit[2]],year=explicit[3]?Number(explicit[3]):now.getFullYear();
      date=new Date(year,month,day);
      if(date.getFullYear()!==year||date.getMonth()!==month||date.getDate()!==day)return undefined;
      if(!explicit[3]&&date<new Date(now.getFullYear(),now.getMonth(),now.getDate()))date.setFullYear(year+1);
    }
  }
  if(clock){
    const target=date??new Date(now);
    target.setHours(clock.hour,clock.minute,0,0);
    return{when:target.toISOString(),allDay:false};
  }
  if(!date)return undefined;
  if(partHour===undefined){
    if(/\bpomeriggio\b/.test(lower))partHour=15;
    else if(/\bsera\b/.test(lower))partHour=19;
    else if(/\bmattina\b/.test(lower))partHour=9;
    else if(/\bnotte\b/.test(lower))partHour=22;
  }
  if(partHour!==undefined){
    date.setHours(partHour,0,0,0);
    return{when:date.toISOString(),allDay:false};
  }
  return allDayWhen(date);
}
function removeWhen(text:string){
  return text
    .replace(/\b(?:dopodomani|domattina|domani|stasera|oggi|prossim[oa]\s+(?:lunedi|martedi|mercoledi|giovedi|venerdi|sabato|domenica)|lunedi|martedi|mercoledi|giovedi|venerdi|sabato|domenica)\b(?:\s+(?:mattina|pomeriggio|sera|notte))?/gi,'')
    .replace(/\b(?:alle|ore|verso le)\s*\d{1,2}(?:[:.]\d{2})?/gi,'')
    .replace(/\b(?:(?:tra|fra)\s+(?:un|una)\s+(?:minuto|minuti|ora|ore|giorno|giorni)|(?:tra|fra)\s+\d+\s+(?:minut[oi]|or[ae]|giorn[oi])|(?:tra|fra)\s+mezz['’]?ora|(?:tra|fra)\s+un\s+quarto\s+d['’]ora)\b/gi,'')
    .replace(/\balle\s+(?:una|uno|due|tre|quattro|cinque|sei|sette|otto|nove|dieci|undici|dodici|tredici|quattordici|quindici|sedici|diciassette|diciotto|diciannove|venti|ventuno|ventidue|ventitre)(?:\s+e\s+(?:mezza|un\s+quarto|una|uno|due|tre|quattro|cinque|sei|sette|otto|nove|dieci|undici|dodici|tredici|quattordici|quindici|sedici|diciassette|diciotto|diciannove|venti|ventuno|ventidue|ventitre|trenta|quaranta|cinquanta))?(?:\s+(?:del|di|della)\s+(?:pomeriggio|mattina|mattino|sera|notte))?\b/gi,'')
    .replace(/\ba\s+(?:mezzogiorno|mezzanotte)\b/gi,'')
    .replace(/\s+\d{1,2}:\d{2}\b/g,'')
    .replace(/\b(?:il\s+)?\d{1,2}\s+(?:gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre)(?:\s+\d{4})?\b/gi,'')
    .replace(/\s+/g,' ').replace(/\s+([,.!?])/g,'$1').trim();
}
function stripKind(text:string){
  return text
    .replace(/^\s*(?:un|una|il|la|l')\s+/i,'')
    .replace(/\b(?:come|tipo|di tipo)\s+(?:evento|appuntamento|meeting|riunione|task|attivita|reminder|promemoria)\b/gi,'')
    .replace(/^\s*(?:evento|appuntamento|meeting|riunione|task|attivita|reminder|promemoria)\s*[:,-]?\s*/i,'')
    .replace(/^\s*(?:di|da)\s+/i,'')
    .replace(/\s+/g,' ').trim();
}
function cleanQuery(text:string){
  return removeWhen(text)
    .replace(/^\s*(?:l['’]?|il|lo|la|i|gli|le|un|uno|una)\s+/i,'')
    .replace(/\s+(?:di|del|della|dei|degli|delle)\s+(?:oggi|domani|dopodomani)\s*$/i,'')
    .replace(/\s+/g,' ').trim();
}

function semanticParse(transcript:string):VoiceCommand|null{
  const raw=transcript.trim(), lower=normalizeVoiceText(raw);
  if(!raw)return null;
  const action=(patterns:RegExp[])=>patterns.some(pattern=>pattern.test(lower));
  const extractAfterAction=(patterns:RegExp[])=>{
    for(const pattern of patterns){const match=lower.match(pattern);if(match?.[1])return match[1].trim();}
    return '';
  };
  if(action([/\b(?:elimina|cancella|rimuovi|togli)\b/])){
    const query=cleanQuery(extractAfterAction([/(?:elimina|cancella|rimuovi|togli)\s+(?:la|il|lo|l['’])?\s*(?:attivita|evento|task|reminder|appuntamento)?\s*(.+)$/]));
    return query?{type:'delete',query}:null;
  }
  if(action([/\b(?:completa|termina|chiudi|finisci|fai|segna)\b.*\b(?:fatto|complet[ao])\b/,/^fatto\b/])){
    const query=cleanQuery(extractAfterAction([/(?:completa|termina|chiudi|finisci|segna(?:\s+come)?\s+fatto|fatto)\s+(?:la|il|lo|l['’])?\s*(?:attivita|evento|task|reminder|appuntamento)?\s*(.+)$/]));
    return query?{type:'complete',query}:null;
  }
  if(action([/\b(?:posticipa|rimanda|sposta)\b/])){
    const match=lower.match(/(?:posticipa|rimanda|sposta)\s+(?:la|il|lo|l['’])?\s*(?:attivita|evento|task|reminder|appuntamento)?\s*(.+?)\s+(?:a|per|su|in)\s+(.+)$/);
    if(match){const info=extractWhenInfo(match[2]);const query=cleanQuery(match[1]);if(info&&query)return{type:'move',query,when:info.when,allDay:info.allDay};}
    const query=cleanQuery(extractAfterAction([/(?:posticipa|rimanda)\s+(?:la|il|lo|l['’])?\s*(?:attivita|evento|task|reminder|appuntamento)?\s*(.+)$/]));
    return query?{type:'postpone',query}:null;
  }
  const rename=lower.match(/(?:rinomina|ribattezza|cambia\s+(?:il\s+)?nome(?:\s+di|\s+a)?)\s+(.+?)\s+(?:in|come|con\s+il\s+nome)\s+(.+)$/);
  if(rename){const query=cleanQuery(rename[1]),title=stripKind(rename[2]);return query&&title?{type:'rename',query,title}:null;}
  if(action([/\b(?:sposta|metti|mettila|mettilo|fissa|programma)\b/])){
    const match=lower.match(/(?:sposta|metti|mettila|mettilo|fissa|programma)\s+(?:la|il|lo|l['’])?\s*(?:attivita|evento|task|reminder|appuntamento)?\s*(.+?)\s+(?:a|per|su|in)\s+(.+)$/);
    if(match){const info=extractWhenInfo(match[2]);const query=cleanQuery(match[1]);if(info&&query)return{type:'move',query,when:info.when,allDay:info.allDay};}
  }
  const add=lower.match(/^(?:aggiungi|crea|inserisci|registra|programma|pianifica|ricordami(?:\s+di)?|devo|devo\s+ricordarmi\s+di)\s+(.+)$/);
  if(add){const original=raw.slice(raw.toLowerCase().indexOf(add[1])).trim();const info=extractWhenInfo(original);const title=stripKind(removeWhen(original));const kind=/\b(?:evento|appuntamento|meeting|riunione|calendar|calendario)\b/.test(add[1])?'event':'task';return{type:'add',title:title||original,kind,when:info?.when,allDay:info?.allDay};}
  const info=extractWhenInfo(raw);
  const title=stripKind(removeWhen(raw));
  const firstWord=lower.split(' ')[0]??'';
  const infinitiveStart=firstWord.length>4&&/(?:are|ere|ire)$/.test(firstWord);
  if(title&&(info||infinitiveStart)){
    const kind=/\b(?:evento|appuntamento|meeting|riunione|calendar|calendario)\b/.test(lower)?'event':'task';
    return{type:'add',title,kind,when:info?.when,allDay:info?.allDay};
  }
  return null;
}

export function parseVoiceAlternatives(alternatives:string[]):{transcript:string;commands:VoiceCommand[]}{
  const cleaned=alternatives.map(value=>value.trim()).filter(Boolean);
  for(const transcript of cleaned){
    const commands=parseVoiceCommands(transcript);
    if(commands.length)return{transcript,commands};
  }
  return{transcript:cleaned[0]??'',commands:[]};
}

export function parseVoiceCommands(transcript:string):VoiceCommand[] {
  const parts=transcript.trim().split(/\s+(?:e\s+poi|e\s+quindi|poi|e)\s+(?=(?:aggiungi|crea|inserisci|registra|programma|pianifica|ricordami|devo|elimina|cancella|rimuovi|togli|completa|termina|chiudi|finisci|fatto|segna|posticipa|rimanda|sposta|metti|fissa|rinomina|ribattezza|cambia)\b)/i).map(part=>part.trim()).filter(Boolean);
  if(parts.length<=1){const single=parseVoiceCommand(transcript);return single?[single]:[];}
  return parts.flatMap(part=>{const command=parseVoiceCommand(part);return command?[command]:[];});
}

export function parseVoiceCommand(transcript:string):VoiceCommand|null{
  const raw=transcript.trim(),lower=normalizeVoiceText(raw);
  if(!raw)return null;
  let match=lower.match(/^(?:elimina|cancella|rimuovi|togli)\s+(?:l\s+|il |lo |la |un |uno |una )?(?:attivita|evento|task|reminder|appuntamento)?\s*(.+)$/);
  if(match)return{type:'delete',query:cleanQuery(match[1])};
  match=lower.match(/^(?:completa|termina|chiudi|fatto|segna\s+(?:come\s+)?complet[ao])\s+(?:l\s+|il |lo |la |un |uno |una )?(?:attivita|evento|task|reminder|appuntamento)?\s*(.+?)(?:\s+come\s+(?:complet[ao]|fatto))?$/);
  if(match)return{type:'complete',query:cleanQuery(match[1])};
  match=lower.match(/^(?:rimanda|posticipa)\s+(?:l\s+|il |lo |la |un |uno |una )?(?:attivita|evento|task|reminder|appuntamento)?\s*(.+?)(?:\s+(?:di|a|per)\s+un\s+giorno)?$/);
  if(match)return{type:'postpone',query:cleanQuery(match[1])};
  match=lower.match(/^(?:rinomina|ribattezza|cambia\s+(?:il\s+)?nome\s+(?:di|dell)?)\s+(.+?)\s+(?:in|come|con il nome)\s+(.+)$/);
  if(match)return{type:'rename',query:cleanQuery(match[1]),title:stripKind(match[2])};
  match=lower.match(/^(?:sposta|rimetti|metti|fissa|programma)\s+(.+?)\s+(?:a|per|su|in)\s+(.+)$/);
  if(match){
    const info=extractWhenInfo(match[2]);
    if(info)return{type:'move',query:cleanQuery(match[1]),when:info.when,allDay:info.allDay};
  }
  const addMatch=raw.match(/^(aggiungi|crea|inserisci|registra|programma|pianifica|ricordami(?:\s+di)?|devo)\s+(.+)$/i);
  if(addMatch){
    const prefix=normalizeVoiceText(addMatch[1]),original=addMatch[2].trim(),normalizedOriginal=normalizeVoiceText(original);
    const info=extractWhenInfo(original),title=stripKind(removeWhen(original));
    const kind=/\b(?:evento|appuntamento|meeting|riunione|calendar|calendario)\b/.test(normalizedOriginal)?'event':'task';
    return{type:'add',title:title||original,kind,when:info?.when,allDay:info?.allDay};
  }
  return semanticParse(transcript);
}

export function findBestVoiceMatch(items:Commitment[],query:string){
  const active=items.filter(item=>item.status!=='done'&&!item.deletedAt);
  const q=normalizeVoiceText(cleanQuery(query));
  if(!q)return null;
  const exact=active.filter(item=>normalizeVoiceText(item.title)===q);
  if(exact.length===1)return exact[0];
  if(exact.length>1)return null;
  const qTokens=q.split(' ').filter(token=>token.length>1);
  const scoreItem=(item:Commitment)=>{
    const title=normalizeVoiceText(item.title);
    const titleTokens=title.split(' ').filter(token=>token.length>1);
    let score=0;
    if(title.includes(q))score+=60;
    if(q.includes(title))score+=45;
    for(const qt of qTokens){
      if(titleTokens.includes(qt))score+=20;
      else if(titleTokens.some(tt=>tt.startsWith(qt)||qt.startsWith(tt)))score+=12;
      else if(titleTokens.some(tt=>editDistance(qt,tt)<=1))score+=8;
    }
    return score;
  };
  const ranked=active.map(item=>({item,score:scoreItem(item)})).filter(x=>x.score>0).sort((a,b)=>b.score-a.score);
  if(!ranked.length)return null;
  if(ranked.length===1)return ranked[0].item;
  return ranked[0].score>=Math.max(35,ranked[1].score+8)?ranked[0].item:null;
}

function editDistance(a:string,b:string){
  const row=Array.from({length:b.length+1},(_,i)=>i);
  for(let i=1;i<=a.length;i++){
    let prev=row[0];row[0]=i;
    for(let j=1;j<=b.length;j++){
      const current=row[j];
      row[j]=Math.min(row[j]+1,row[j-1]+1,prev+(a[i-1]===b[j-1]?0:1));
      prev=current;
    }
  }
  return row[b.length];
}

