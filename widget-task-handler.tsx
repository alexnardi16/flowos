import AsyncStorage from '@react-native-async-storage/async-storage';
import { Linking } from 'react-native';
import type { WidgetTaskHandlerProps } from 'react-native-android-widget';
import { TodayWidget, type AndroidTodayWidgetProps } from './widgets/android/TodayWidget';
import { CalendarWidget, type AndroidCalendarWidgetProps } from './widgets/android/CalendarWidget';
import { buildCalendarWidgetData } from './lib/calendarWidgetData';
import { CALENDAR_WIDGET_PAGE_SIZE, CALENDAR_WIDGET_PAGE_CACHE_META_KEY, buildCalendarWidgetPageCache, getCalendarWidgetPage, getCalendarWidgetPageCacheKey } from './lib/calendarWidgetPaging';
import { getGoogleWorkspaceStatus, syncGoogleWorkspace } from './lib/googleWorkspace';
import { flushOfflineQueue, loadCommitmentById, loadCommitments, pushPendingToGoogle, saveCommitment, deleteCommitmentAlsoFromGoogle, removeCommitmentOnlyFromFlowOS } from './lib/commitmentsRepository';
import { findBestVoiceMatch, type VoiceCommand } from './lib/voiceCommands';
import type { Commitment } from './types';
import { recordDiagnostic } from './lib/diagnostics';
import { createUuid } from './lib/uuid';
import { normalizeTaskPriorities } from './lib/taskPriority';
import { sortCommitments } from './lib/activityOrdering';
import { getLanguage, widgetStrings, t } from './lib/i18n';
import { activityOccursOnDate, isCompletedOnDate, isMultiDayActivity, isVisibleInToday } from './lib/commitmentVisibility';
import { formatDurationLabel } from './lib/itemTiming';
import { runWithConcurrency } from './lib/asyncBatch';
import { materializeNextOccurrence } from './lib/recurrence';
import { activitySourceColor, activitySourceKey, buildActivitySourceColors } from './lib/activityColors';
import { colorWithOpacity, getWidgetAppearance, sourceAppearanceColor, type WidgetAppearance } from './lib/widgetAppearance';

const WIDGET_FEEDBACK_KEY='flowos-widget-feedback-v1';
async function readWidgetFeedbackAction():Promise<string|null>{try{const raw=await AsyncStorage.getItem(WIDGET_FEEDBACK_KEY);if(!raw)return null;const value=JSON.parse(raw);if(typeof value?.action==='string'&&Date.now()-Number(value.at)<2000)return value.action;await AsyncStorage.removeItem(WIDGET_FEEDBACK_KEY);}catch{}return null;}
function scheduleWidgetFeedbackReset(props:WidgetTaskHandlerProps,token:string){setTimeout(()=>{void(async()=>{try{if(await AsyncStorage.getItem(WIDGET_FEEDBACK_KEY)!==token)return;await AsyncStorage.removeItem(WIDGET_FEEDBACK_KEY);await widgetTaskHandler({...props,widgetAction:'WIDGET_CLICK',clickAction:undefined,clickActionData:undefined} as WidgetTaskHandlerProps);}catch(error){recordDiagnostic('widget-feedback-reset-failed',error,'warn');}})();},1500);}

const STORAGE_KEY='flowos-store-v2';
const CALENDAR_CACHE_KEY='flowos-calendar-widget-v2';
const CALENDAR_PAGE_KEY='flowos-calendar-widget-page-v2';

function dateKey(date:Date){return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;}
function kindLabel(kind:string,language='it' as import('./lib/i18n').Language){const labels=widgetStrings(language);return kind==='event'?labels.event:labels.task;}
function readCommitments(raw:string|null){try{const parsed=raw?JSON.parse(raw):null;return Array.isArray(parsed?.state?.commitments)?parsed.state.commitments:[];}catch{return[];}}
async function writeCommitments(commitments:Commitment[]){
  const raw=await AsyncStorage.getItem(STORAGE_KEY);
  let parsed:any={state:{},version:0};
  try{parsed=raw?JSON.parse(raw):parsed;}catch{}
  parsed.state={...(parsed.state??{}),commitments};
  await AsyncStorage.setItem(STORAGE_KEY,JSON.stringify(parsed));
}
function todayData(raw:string|null,language='it' as import('./lib/i18n').Language,appearance:WidgetAppearance):Omit<AndroidTodayWidgetProps,'language'|'backgroundColor'|'textColor'>{
  const commitments=readCommitments(raw),now=new Date(),sourceColors=buildActivitySourceColors(commitments as Commitment[]);
  const todayItems=commitments.filter((item:any)=>item&&isVisibleInToday(item as Commitment,now));
  const items=sortCommitments(todayItems as Commitment[])
    .map((item:any)=>{const date=item.scheduledAt??item.dueAt;return {id:item.id,title:item.title,time:item.allDay?'':(()=>{const start=new Date(date);const end=new Date(start.getTime()+Math.max(1,item.durationMinutes||1)*60000);const locale=language==='it'?'it-IT':language==='fr'?'fr-FR':language==='es'?'es-ES':'en-US';const fmt=(d:Date)=>d.toLocaleTimeString(locale,{hour:'2-digit',minute:'2-digit'});return `${fmt(start)} - ${fmt(end)}`;})(),kind:kindLabel(item.kind,language),duration:item.kind==='task'&&!item.allDay?`${({it:'Durata',en:'Duration',fr:'Durée',es:'Duración'} as const)[language]}: ${formatDurationLabel(item as Commitment)}`:undefined,priority:item.kind==='task'?item.priority:undefined,sourceColor:sourceAppearanceColor(activitySourceKey(item as Commitment),activitySourceColor(item as Commitment,sourceColors),appearance)};});
  return{items};
}
async function loadCalendarCache(language:string){try{const raw=await AsyncStorage.getItem(CALENDAR_CACHE_KEY);if(!raw)return null;const parsed=JSON.parse(raw);return parsed?.dateKey===dateKey(new Date())&&parsed?.language===language&&Array.isArray(parsed?.weeks)?{weeks:parsed.weeks as AndroidCalendarWidgetProps['weeks']}:null;}catch{return null;}}
async function saveCalendarCache(data:AndroidCalendarWidgetProps,language:string){try{await AsyncStorage.setItem(CALENDAR_CACHE_KEY,JSON.stringify({dateKey:dateKey(new Date()),language,...data}));}catch{}}
async function saveCalendarPageCache(data:AndroidCalendarWidgetProps,language:string,now:Date=new Date()){
  const cache=buildCalendarWidgetPageCache(data.weeks,language,now);
  try{await AsyncStorage.multiSet(cache.entries);await AsyncStorage.setItem(CALENDAR_WIDGET_PAGE_CACHE_META_KEY,cache.metadata);}catch(error){recordDiagnostic('calendar-widget-page-cache-write-failed',error,'warn');}
}

async function refreshFromGoogle(){
  await flushOfflineQueue();
  await syncGoogleWorkspace();
  const remote=await loadCommitments();
  await writeCommitments(remote);
  return remote;
}
async function runWidgetComplete(id:string):Promise<{sync:Promise<void>|null}>{
  const [raw,remoteItem]=await Promise.all([AsyncStorage.getItem(STORAGE_KEY),loadCommitmentById(id)]);
  if(!remoteItem||remoteItem.status==='done')return{sync:null};
  const stored=readCommitments(raw) as Commitment[];
  const items=stored.length?stored.map(candidate=>candidate.id===id?remoteItem:candidate):[remoteItem];
  const now=new Date();
  if(isMultiDayActivity(remoteItem)){
    if(!activityOccursOnDate(remoteItem,now)||isCompletedOnDate(remoteItem,now))return{sync:null};
    const dayKey=dateKey(now);
    const updated={...remoteItem,dailyCompletedDates:[...(remoteItem.dailyCompletedDates??[]),dayKey]};
    const next=items.map(candidate=>candidate.id===id?updated:candidate);
    await saveCommitment(updated);
    await writeCommitments(next);
    return{sync:null};
  }

  const updated={...remoteItem,status:'done' as const,completedAt:new Date().toISOString(),syncStatus:remoteItem.externalId&&remoteItem.kind==='task'?'pending':remoteItem.syncStatus};
  const nextOccurrence=materializeNextOccurrence(updated,items);
  const changed=[updated,...(nextOccurrence?[nextOccurrence]:[])];
  const nextItems=normalizeTaskPriorities(items.map(candidate=>changed.find(value=>value.id===candidate.id)??candidate));
  if(nextOccurrence&&!nextItems.some(candidate=>candidate.id===nextOccurrence.id))nextItems.unshift(nextOccurrence);
  const toSave=nextItems.filter(candidate=>{
    const previous=items.find(item=>item.id===candidate.id);
    return changed.some(item=>item.id===candidate.id)||!previous||previous.priority!==candidate.priority;
  });
  await runWithConcurrency(toSave,saveCommitment);
  await writeCommitments(nextItems);

  const sync=(async()=>{
    await flushOfflineQueue();
    await pushPendingToGoogle();
    const refreshed=await loadCommitments();
    await writeCommitments(normalizeTaskPriorities(refreshed));
  })();
  return{sync};
}

async function runWidgetPostpone(id:string):Promise<{sync:Promise<void>|null}>{
  const [raw,remoteItem]=await Promise.all([AsyncStorage.getItem(STORAGE_KEY),loadCommitmentById(id)]);
  if(!remoteItem)return{sync:null};
  const base=remoteItem.scheduledAt??remoteItem.dueAt;
  if(!base)return{sync:null};
  const stored=readCommitments(raw) as Commitment[];
  const items=stored.length?stored.map(candidate=>candidate.id===id?remoteItem:candidate):[remoteItem];
  const nextDay=new Date(new Date(base).getTime()+86400000).toISOString();
  const updated={...remoteItem,status:remoteItem.kind==='event'?'scheduled':remoteItem.status,scheduledAt:remoteItem.scheduledAt?nextDay:undefined,dueAt:remoteItem.dueAt?nextDay:undefined} as Commitment;
  const normalized=normalizeTaskPriorities(items.map(candidate=>candidate.id===id?updated:candidate));
  const toSave=normalized.filter(candidate=>{
    const previous=items.find(item=>item.id===candidate.id);
    return !previous||previous.priority!==candidate.priority||candidate.id===id;
  });
  await runWithConcurrency(toSave,saveCommitment);
  await writeCommitments(normalized);

  const sync=(async()=>{
    await flushOfflineQueue();
    await pushPendingToGoogle(id);
    const refreshed=await loadCommitments();
    await writeCommitments(normalizeTaskPriorities(refreshed));
  })();
  return{sync};
}

async function renderCachedCalendarNavigation(props:WidgetTaskHandlerProps):Promise<boolean>{
  const [language,appearance,metadataRaw,savedStartRaw,activeAction]=await Promise.all([getLanguage(),getWidgetAppearance(),AsyncStorage.getItem(CALENDAR_WIDGET_PAGE_CACHE_META_KEY),AsyncStorage.getItem(CALENDAR_PAGE_KEY),readWidgetFeedbackAction()]);
  if(!metadataRaw)return false;
  let metadata:any;try{metadata=JSON.parse(metadataRaw);}catch{return false;}
  const now=new Date(),todayKey=dateKey(now);
  if(metadata?.dateKey!==todayKey||metadata?.language!==language||!Number.isFinite(metadata?.totalWeeks))return false;
  const savedStart=savedStartRaw!==null&&Number.isFinite(Number(savedStartRaw))?Number(savedStartRaw):Number(metadata.defaultStartIndex)||0;
  const maxStart=Math.max(0,Number(metadata.totalWeeks)-CALENDAR_WIDGET_PAGE_SIZE);
  const currentStart=Math.max(0,Math.min(Math.floor(savedStart),maxStart));
  const pageStarts=Array.isArray(metadata.pageStarts)?metadata.pageStarts.map(Number).filter(Number.isFinite):[];
  const currentPageIndex=pageStarts.indexOf(currentStart);
  let requestedStart=currentStart;
  if(props.clickAction==='CALENDAR_PAGE_OLDER')requestedStart=currentPageIndex>0?pageStarts[currentPageIndex-1]:Math.max(0,currentStart-CALENDAR_WIDGET_PAGE_SIZE);
  else if(props.clickAction==='CALENDAR_PAGE_NEWER')requestedStart=currentPageIndex>=0&&currentPageIndex<pageStarts.length-1?pageStarts[currentPageIndex+1]:Math.min(maxStart,currentStart+CALENDAR_WIDGET_PAGE_SIZE);
  else if(props.clickAction==='CALENDAR_PAGE_TODAY')requestedStart=Number(metadata.defaultStartIndex)||0;
  const pageRaw=await AsyncStorage.getItem(getCalendarWidgetPageCacheKey(requestedStart));
  if(!pageRaw)return false;
  let cached:any;try{cached=JSON.parse(pageRaw);}catch{return false;}
  if(cached?.dateKey!==todayKey||cached?.language!==language||!Array.isArray(cached?.weeks))return false;
  const calendarBackgroundColor=colorWithOpacity(appearance.calendar.backgroundColor,appearance.calendar.backgroundOpacity);
  const calendarTextColor=colorWithOpacity(appearance.calendar.textColor,appearance.calendar.textOpacity);
  const calendarButtonBackgroundColor=colorWithOpacity(appearance.calendar.buttonBackgroundColor,appearance.calendar.buttonBackgroundOpacity);
  const calendarButtonTextColor=colorWithOpacity(appearance.calendar.buttonTextColor,appearance.calendar.buttonTextOpacity);
  const widgetBorderColor=appearance.theme==='flowos-dark'?'#454B61':'#C8CEDA';
  const widgetSurfaceColor=appearance.theme==='flowos-dark'?'#242838':'#FFFFFF';
  const widgetTodaySurfaceColor=appearance.theme==='flowos-dark'?'#302D4F':'#E8ECFF';
  const activeNavigation=activeAction==='older'?'older':activeAction==='newer'?'newer':null;
  await AsyncStorage.setItem(CALENDAR_PAGE_KEY,String(cached.startIndex));
  props.renderWidget(<CalendarWidget weeks={cached.weeks} hasOlderWeeks={cached.hasOlderWeeks} hasNewerWeeks={cached.hasNewerWeeks} activeNavigation={activeNavigation} activeAction={activeAction} language={language}
    backgroundColor={calendarBackgroundColor} textColor={calendarTextColor} buttonBackgroundColor={calendarButtonBackgroundColor} buttonTextColor={calendarButtonTextColor}
    density={appearance.density} borderColor={widgetBorderColor} surfaceColor={widgetSurfaceColor} todaySurfaceColor={widgetTodaySurfaceColor}/>);
  recordDiagnostic('calendar-widget-navigation-cache-hit',{startIndex:cached.startIndex,weeks:cached.weeks.length});
  return true;
}

function findVoiceItem(items:Commitment[],query:string){return findBestVoiceMatch(items,query);}
function localWhen(value?:string){return value?new Date(value):undefined;}
async function executeVoice(command:VoiceCommand,items:Commitment[]){
  const status=await import('./lib/googleWorkspace').then(m=>m.getGoogleWorkspaceStatus());
  const writable=status.calendars.filter(c=>c.selected&&['owner','writer'].includes(c.access_role));
  const lists=status.taskLists.filter(l=>l.selected);
  if(command.type==='add'){
    const when=localWhen(command.when);
    const calendar=writable.find(c=>c.is_default)||writable[0];
    const list=lists.find(l=>l.is_default)||lists[0];
    if((command.kind==='event'&&!calendar)||(command.kind!=='event'&&!list))throw new Error('Nessuna destinazione Google scrivibile configurata.');
    const id=createUuid();
    const item:Commitment={id,title:command.title,kind:command.kind,status:command.kind==='event'?'scheduled':'active',durationMinutes:60,allDay:false,energy:'medium',context:command.kind==='event'?'Calendario':'Google Tasks',scheduledAt:command.kind==='event'&&when?when.toISOString():undefined,dueAt:command.kind==='task'&&when?when.toISOString():undefined,fixed:command.kind==='event',confidence:1,googleCalendarId:command.kind==='event'?calendar?.google_calendar_id:undefined,googleTaskListId:command.kind==='task'?list?.google_task_list_id:undefined,syncStatus:'pending'};
    await saveCommitment(item);await refreshFromGoogle();return;
  }
  const item=findVoiceItem(items,command.query);
  if(!item)throw new Error(`Non trovo un'attività corrispondente a «${command.query}».`);
  if(command.type==='complete'){const updated={...item,status:'done' as const};await saveCommitment(updated);await pushPendingToGoogle();await refreshFromGoogle();return;}
  if(command.type==='postpone'){const base=item.scheduledAt??item.dueAt;if(!base)throw new Error('L’attività non ha una data da posticipare.');const next=new Date(new Date(base).getTime()+86400000).toISOString();await saveCommitment({...item,status:item.kind==='event'?'scheduled':item.status,scheduledAt:item.scheduledAt?next:undefined,dueAt:item.dueAt?next:undefined});await pushPendingToGoogle();await refreshFromGoogle();return;}
  if(command.type==='rename'){await saveCommitment({...item,title:command.title,confidence:1});await pushPendingToGoogle();await refreshFromGoogle();return;}
  if(command.type==='move'){const next=command.when;await saveCommitment({...item,status:item.kind==='event'?'scheduled':item.status,scheduledAt:item.scheduledAt?next:undefined,dueAt:item.dueAt?next:undefined});await pushPendingToGoogle();await refreshFromGoogle();return;}
  if(command.type==='delete'){if(item.externalId)await deleteCommitmentAlsoFromGoogle(item);else await removeCommitmentOnlyFromFlowOS(item.id);await refreshFromGoogle();}
}
async function refreshAllWidgetsFromStoredCommitments(reason:string){
  try{
    const commitments=readCommitments(await AsyncStorage.getItem(STORAGE_KEY)) as Commitment[];
    await (await import('./lib/widgetSync')).syncTodayWidget(commitments,new Date(),true);
    recordDiagnostic('widget-all-surfaces-refreshed',{reason,count:commitments.length});
  }catch(error){recordDiagnostic('widget-all-surfaces-refresh-failed',{reason,error},'warn');}
}
async function runWidgetSync(){
  try{const refreshed=await refreshFromGoogle();await (await import('./lib/widgetSync')).syncTodayWidget(refreshed,new Date(),true);recordDiagnostic('widget-google-sync-completed');}
  catch(error){recordDiagnostic('widget-google-sync-failed',error,'error');}
}
export async function widgetTaskHandler(props:WidgetTaskHandlerProps){
  if(props.widgetAction==='WIDGET_CLICK'&&props.clickAction){
    const id=String((props.clickActionData as Record<string,unknown>|undefined)?.id??'');
    const action=props.clickAction==='SYNC_GOOGLE'?'sync':props.clickAction==='CALENDAR_PAGE_TODAY'?'today':props.clickAction==='CALENDAR_PAGE_OLDER'?'older':props.clickAction==='CALENDAR_PAGE_NEWER'?'newer':props.clickAction==='OPEN_TODAY'?'today':props.clickAction==='OPEN_CALENDAR'?'calendar':props.clickAction==='OPEN_VOICE'?'voice':props.clickAction==='OPEN_CAPTURE'?'add':props.clickAction==='POSTPONE'?'postpone:'+id:props.clickAction==='COMPLETE'?'complete:'+id:null;
    if(action){const token=JSON.stringify({action,at:Date.now()});await AsyncStorage.setItem(WIDGET_FEEDBACK_KEY,token);scheduleWidgetFeedbackReset(props,token);}
  }
  if(props.widgetAction==='WIDGET_CLICK'&&props.clickAction==='OPEN_TODAY')await Linking.openURL('flowos://today').catch(()=>undefined);
  else if(props.widgetAction==='WIDGET_CLICK'&&props.clickAction==='OPEN_CALENDAR')await Linking.openURL('flowos://calendar').catch(()=>undefined);
  else if(props.widgetAction==='WIDGET_CLICK'&&props.clickAction==='OPEN_VOICE')await Linking.openURL('flowos://capture?voice=1').catch(()=>undefined);
  else if(props.widgetAction==='WIDGET_CLICK'&&props.clickAction==='OPEN_CAPTURE')await Linking.openURL('flowos://capture').catch(()=>undefined);

  if(props.widgetInfo.widgetName==='CalendarAndroidWidget'&&props.widgetAction==='WIDGET_CLICK'&&['CALENDAR_PAGE_OLDER','CALENDAR_PAGE_NEWER','CALENDAR_PAGE_TODAY'].includes(String(props.clickAction))){
    try{if(await renderCachedCalendarNavigation(props))return;}catch(error){recordDiagnostic('calendar-widget-navigation-cache-failed',error,'warn');}
  }
  let pendingGoogleSync:Promise<void>|null=null;
  let refreshBothWidgetsAfterGoogleSync=false;
  if(props.widgetAction==='WIDGET_CLICK'){
    if(props.clickAction==='SYNC_GOOGLE'){void runWidgetSync();}
    else if(props.clickAction==='COMPLETE'){
      const id=String((props.clickActionData as Record<string,unknown>|undefined)?.id??'');
      if(id)try{const result=await runWidgetComplete(id);pendingGoogleSync=result.sync;refreshBothWidgetsAfterGoogleSync=Boolean(pendingGoogleSync);await refreshAllWidgetsFromStoredCommitments('today-widget-complete');recordDiagnostic('widget-complete-local-update-ready',{id,googleSyncPending:Boolean(pendingGoogleSync)});}catch(error){recordDiagnostic('widget-complete-failed',error,'warn');}
    }else if(props.clickAction==='POSTPONE'){
      const id=String((props.clickActionData as Record<string,unknown>|undefined)?.id??'');
      if(id)try{const result=await runWidgetPostpone(id);pendingGoogleSync=result.sync;refreshBothWidgetsAfterGoogleSync=Boolean(pendingGoogleSync);await refreshAllWidgetsFromStoredCommitments('today-widget-postpone');recordDiagnostic('widget-postpone-local-update-ready',{id,googleSyncPending:Boolean(pendingGoogleSync)});}catch(error){recordDiagnostic('widget-postpone-failed',error,'warn');}
    }
  }
  const raw=await AsyncStorage.getItem(STORAGE_KEY);
  const language=await getLanguage();
  const appearance=await getWidgetAppearance();
  const activeAction=await readWidgetFeedbackAction();
  const todayBackgroundColor=colorWithOpacity(appearance.today.backgroundColor,appearance.today.backgroundOpacity);
  const calendarBackgroundColor=colorWithOpacity(appearance.calendar.backgroundColor,appearance.calendar.backgroundOpacity);
  if(props.widgetInfo.widgetName==='TodayAndroidWidget'){
    const data=todayData(raw,language,appearance);
    switch(props.widgetAction){case 'WIDGET_ADDED':case 'WIDGET_UPDATE':case 'WIDGET_RESIZED':case 'WIDGET_CLICK':props.renderWidget(<TodayWidget {...data} language={language} backgroundColor={todayBackgroundColor} textColor={colorWithOpacity(appearance.today.textColor,appearance.today.textOpacity)} buttonBackgroundColor={colorWithOpacity(appearance.today.buttonBackgroundColor,appearance.today.buttonBackgroundOpacity)} buttonTextColor={colorWithOpacity(appearance.today.buttonTextColor,appearance.today.buttonTextOpacity)} transparentUnusedSpace={appearance.todayTransparentUnusedSpace} activeAction={activeAction}/>);break;default:break;}
  }else if(props.widgetInfo.widgetName==='CalendarAndroidWidget'){
    let data=await loadCalendarCache(language);
    if(!data) {
      props.renderWidget(<CalendarWidget weeks={[]} language={language} backgroundColor={calendarBackgroundColor} textColor={colorWithOpacity(appearance.calendar.textColor,appearance.calendar.textOpacity)} buttonBackgroundColor={colorWithOpacity(appearance.calendar.buttonBackgroundColor,appearance.calendar.buttonBackgroundOpacity)} buttonTextColor={colorWithOpacity(appearance.calendar.buttonTextColor,appearance.calendar.buttonTextOpacity)}/>);
      let syncEnd=new Date(new Date().getFullYear()+1,11,31);
      try { const status=await import('./lib/googleWorkspace').then(m=>m.getGoogleWorkspaceStatus()); if(status.range?.endDate)syncEnd=new Date(`${status.range.endDate}T23:59:59`); } catch(error) { recordDiagnostic('widget-calendar-range-load-failed',error,'warn'); }
      let calendarNames:Map<string,string>|undefined;
      try { const status=await getGoogleWorkspaceStatus(); calendarNames=new Map(status.calendars.map(calendar=>[calendar.google_calendar_id,friendlyCalendarName(calendar.summary,status.connection?.google_email,language)])); } catch {}
      data=buildCalendarWidgetData(readCommitments(raw),syncEnd,new Date(),calendarNames,language,appearance.showCompletedCalendarEvents,appearance.showCompletedCalendarTasks);
      await saveCalendarCache(data,language);
    }
    const widgetCommitments=readCommitments(raw) as Commitment[];
    const commitmentById=new Map(widgetCommitments.map(item=>[item.id,item]));
    const sourceColors=buildActivitySourceColors(widgetCommitments);
    data={weeks:data.weeks.map(week=>({...week,days:week.days.map(day=>({...day,items:day.items.map(item=>{const source=commitmentById.get(item.id);return source?{...item,sourceColor:sourceAppearanceColor(activitySourceKey(source),activitySourceColor(source,sourceColors),appearance)}:item;})}))}))};
    await saveCalendarPageCache(data,language);
    let requestedStart:number|undefined;
    try { const saved=await AsyncStorage.getItem(CALENDAR_PAGE_KEY); if(saved!==null&&Number.isFinite(Number(saved)))requestedStart=Number(saved); } catch {}
    const isCalendarNavigation=props.widgetAction==='WIDGET_CLICK'&&['CALENDAR_PAGE_OLDER','CALENDAR_PAGE_NEWER','CALENDAR_PAGE_TODAY'].includes(String(props.clickAction));
    let page=getCalendarWidgetPage(data.weeks,requestedStart,new Date());
    if(isCalendarNavigation) {
      let pageStarts:number[]=[];
      try{const metadata=JSON.parse((await AsyncStorage.getItem(CALENDAR_WIDGET_PAGE_CACHE_META_KEY))??'{}');if(Array.isArray(metadata.pageStarts))pageStarts=metadata.pageStarts.map(Number).filter(Number.isFinite);}catch{}
      const currentPageIndex=pageStarts.indexOf(page.startIndex);
      if(props.clickAction==='CALENDAR_PAGE_OLDER')requestedStart=currentPageIndex>0?pageStarts[currentPageIndex-1]:Math.max(0,page.startIndex-CALENDAR_WIDGET_PAGE_SIZE);
      if(props.clickAction==='CALENDAR_PAGE_NEWER')requestedStart=currentPageIndex>=0&&currentPageIndex<pageStarts.length-1?pageStarts[currentPageIndex+1]:page.startIndex+CALENDAR_WIDGET_PAGE_SIZE;
      if(props.clickAction==='CALENDAR_PAGE_TODAY')requestedStart=undefined;
      page=getCalendarWidgetPage(data.weeks,requestedStart,new Date());
    }
    const activeNavigation:'older'|'newer'|null=null;
    try{await AsyncStorage.setItem(CALENDAR_PAGE_KEY,String(page.startIndex));}catch{}
    switch(props.widgetAction){case 'WIDGET_ADDED':case 'WIDGET_UPDATE':case 'WIDGET_RESIZED':case 'WIDGET_CLICK':props.renderWidget(<CalendarWidget weeks={page.weeks} hasOlderWeeks={page.hasOlderWeeks} hasNewerWeeks={page.hasNewerWeeks} activeNavigation={activeNavigation} activeAction={activeAction} language={language} backgroundColor={calendarBackgroundColor} textColor={colorWithOpacity(appearance.calendar.textColor,appearance.calendar.textOpacity)} buttonBackgroundColor={colorWithOpacity(appearance.calendar.buttonBackgroundColor,appearance.calendar.buttonBackgroundOpacity)} buttonTextColor={colorWithOpacity(appearance.calendar.buttonTextColor,appearance.calendar.buttonTextOpacity)}/>);break;default:break;}
    if(props.widgetAction==='WIDGET_UPDATE'){
      try{
        const remote=await refreshFromGoogle();
        let syncEnd=new Date(new Date().getFullYear()+1,11,31);
        try {
          const status=await import('./lib/googleWorkspace').then(m=>m.getGoogleWorkspaceStatus());
          if(status.range?.endDate)syncEnd=new Date(`${status.range.endDate}T23:59:59`);
        } catch(error) { recordDiagnostic('widget-calendar-range-load-failed',error,'warn'); }
        let calendarNames:Map<string,string>|undefined;
        try { const status=await getGoogleWorkspaceStatus(); calendarNames=new Map(status.calendars.map(calendar=>[calendar.google_calendar_id,calendar.summary])); } catch {}
        const refreshedRaw=buildCalendarWidgetData(remote,syncEnd,new Date(),calendarNames,language,appearance.showCompletedCalendarEvents,appearance.showCompletedCalendarTasks);
        const refreshedSourceColors=buildActivitySourceColors(remote);
        const refreshed={weeks:refreshedRaw.weeks.map(week=>({...week,days:week.days.map(day=>({...day,items:day.items.map(item=>{const source=remote.find(candidate=>candidate.id===item.id);return source?{...item,sourceColor:sourceAppearanceColor(activitySourceKey(source),activitySourceColor(source,refreshedSourceColors),appearance)}:item;})}))}))};
        await saveCalendarCache(refreshed,language);
        await saveCalendarPageCache(refreshed,language);
        page=getCalendarWidgetPage(refreshed.weeks,page.startIndex,new Date());
        try { await AsyncStorage.setItem(CALENDAR_PAGE_KEY,String(page.startIndex)); } catch {}
        props.renderWidget(<CalendarWidget weeks={page.weeks} hasOlderWeeks={page.hasOlderWeeks} hasNewerWeeks={page.hasNewerWeeks} language={language} backgroundColor={calendarBackgroundColor} textColor={colorWithOpacity(appearance.calendar.textColor,appearance.calendar.textOpacity)} buttonBackgroundColor={colorWithOpacity(appearance.calendar.buttonBackgroundColor,appearance.calendar.buttonBackgroundOpacity)} buttonTextColor={colorWithOpacity(appearance.calendar.buttonTextColor,appearance.calendar.buttonTextOpacity)}/>);
      }catch(error){recordDiagnostic('widget-calendar-background-refresh-failed',error,'warn');}
    }
  }
  if(pendingGoogleSync)await pendingGoogleSync.catch(error=>recordDiagnostic('widget-action-google-push-failed',error,'warn'));
  if(refreshBothWidgetsAfterGoogleSync)await refreshAllWidgetsFromStoredCommitments('today-widget-google-sync');
}
