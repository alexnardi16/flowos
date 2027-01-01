import React from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import { buildTodayGlance } from './widgetData';
import { friendlyCalendarName, getCachedGoogleWorkspaceStatus, getGoogleWorkspaceStatus } from './googleWorkspace';
import { logNotificationEvent } from './notificationLog';
import { recordDiagnostic } from './diagnostics';
import type { Commitment } from '../types';
import type { AndroidCalendarWeek } from '../widgets/android/CalendarWidget';
import { buildCalendarWidgetData } from './calendarWidgetData';
import { buildCalendarWidgetPageCache, CALENDAR_WIDGET_PAGE_CACHE_META_KEY, getCalendarWidgetPage } from './calendarWidgetPaging';
import { getLanguage, widgetStrings } from './i18n';
import { activitySourceKey } from './activityColors';
import { colorWithOpacity, getWidgetAppearance, sourceAppearanceColor } from './widgetAppearance';

let lastTodayWidgetSignature:string|null=null;
let lastCalendarInputSignature:string|null=null;
let cachedCalendarWeeks:AndroidCalendarWeek[]|null=null;
let cachedCalendarPayload:string|null=null;
let lastCalendarRenderedSignature:string|null=null;
let lastCalendarPageCacheSignature:string|null=null;


async function performWidgetSync(commitments: Commitment[], now: Date = new Date(), forceRefresh = false) {
  const startedAt=Date.now();
  try {
    const [language,appearance]=await Promise.all([getLanguage(),getWidgetAppearance()]);
    let activeAction:string|null=null;try{const raw=await AsyncStorage.getItem('flowos-widget-feedback-v1');const value=raw?JSON.parse(raw):null;if(value&&Date.now()-Number(value.at)<2000)activeAction=typeof value.action==='string'?value.action:null;else if(raw)await AsyncStorage.removeItem('flowos-widget-feedback-v1');}catch{}
    // Render immediately with the latest cached names. A slow status request
    // must never hold up the visual refresh of either native widget.
    const status=getCachedGoogleWorkspaceStatus();
    const calendarNames:Map<string,string>|undefined=status
      ? new Map(status.calendars.map(calendar=>[calendar.google_calendar_id,friendlyCalendarName(calendar.summary,status.connection?.google_email,language)]))
      : undefined;
    void getGoogleWorkspaceStatus().then(refreshed=>{
      const signature=(value:typeof refreshed|null)=>value?JSON.stringify({
        email:value.connection?.google_email??null,
        calendars:value.calendars.map(calendar=>[calendar.google_calendar_id,calendar.summary])
      }):'null';
      if(signature(refreshed)!==signature(status)){
        const latest=latestWidgetCommitments??lastSubmittedWidgetCommitments??commitments;
        void syncTodayWidget(latest,new Date());
      }
    }).catch(error=>recordDiagnostic('widget-google-status-refresh-failed',error,'warn'));
    const glance = buildTodayGlance(commitments, now, calendarNames, language);
    const labels=widgetStrings(language);
    const commitmentById=new Map(commitments.map(item=>[item.id,item]));
    const items = glance.items.map((item) => {const source=commitmentById.get(item.id);return { id:item.id, title:item.title, time:item.time, kind:item.kind === 'event' ? labels.event : labels.task, priority:item.priority, sourceColor:source?sourceAppearanceColor(activitySourceKey(source),item.sourceColor??'#F3F4F7',appearance):item.sourceColor };});
    const todayBackgroundColor=colorWithOpacity(appearance.today.backgroundColor,appearance.today.backgroundOpacity);
    const calendarBackgroundColor=colorWithOpacity(appearance.calendar.backgroundColor,appearance.calendar.backgroundOpacity);
    const widgetBorderColor=appearance.theme==='flowos-dark'?'#454B61':'#C8CEDA';
    const widgetSurfaceColor=appearance.theme==='flowos-dark'?'#242838':'#FFFFFF';
    const widgetTodaySurfaceColor=appearance.theme==='flowos-dark'?'#302D4F':'#E8ECFF';
    if (Platform.OS === 'ios') {
      const { default: TodayWidget } = await import('../widgets/TodayWidget');
      TodayWidget.updateSnapshot(glance);
      await logNotificationEvent('today-widget-updated', { platform: 'ios', dateKey: glance.dateKey, count: glance.items.length });
      recordDiagnostic('widget-sync-completed',{platform:'ios',durationMs:Date.now()-startedAt,count:glance.items.length});
      return;
    }
    if (Platform.OS === 'android') {
      const { requestWidgetUpdate } = await import('react-native-android-widget');
      const { TodayWidget } = await import('../widgets/android/TodayWidget');
      const { CalendarWidget } = await import('../widgets/android/CalendarWidget');
      let syncEndDate = new Date(now.getFullYear() + 1, 11, 31);
      try { const cachedRange=await AsyncStorage.getItem('flowos-calendar-widget-range-v1'); if(cachedRange){const parsed=JSON.parse(cachedRange);if(parsed?.endDate)syncEndDate=new Date(`${parsed.endDate}T23:59:59`);} } catch {}
      const todayTextColor=colorWithOpacity(appearance.today.textColor,appearance.today.textOpacity);
      const todayButtonBackgroundColor=colorWithOpacity(appearance.today.buttonBackgroundColor,appearance.today.buttonBackgroundOpacity);
      const todayButtonTextColor=colorWithOpacity(appearance.today.buttonTextColor,appearance.today.buttonTextOpacity);
      const todaySignature=JSON.stringify({dateKey:glance.dateKey,items,language,backgroundColor:todayBackgroundColor,textColor:todayTextColor,buttonBackgroundColor:todayButtonBackgroundColor,buttonTextColor:todayButtonTextColor,transparentUnusedSpace:appearance.todayTransparentUnusedSpace,activeAction,density:appearance.density,borderColor:widgetBorderColor,surfaceColor:widgetSurfaceColor});
      if(forceRefresh||todaySignature!==lastTodayWidgetSignature){
        await requestWidgetUpdate({widgetName:'TodayAndroidWidget',renderWidget:()=>React.createElement(TodayWidget,{items,language,backgroundColor:todayBackgroundColor,textColor:todayTextColor,buttonBackgroundColor:todayButtonBackgroundColor,buttonTextColor:todayButtonTextColor,transparentUnusedSpace:appearance.todayTransparentUnusedSpace,activeAction,density:appearance.density,borderColor:widgetBorderColor,surfaceColor:widgetSurfaceColor})});
        lastTodayWidgetSignature=todaySignature;
      }else{
        recordDiagnostic('today-widget-render-skipped-unchanged',{dateKey:glance.dateKey,count:items.length});
      }

      // Only fields consumed by CalendarWidget data generation belong in
      // this signature. Editing notes, reminders or other non-rendered metadata
      // must not rebuild the entire multi-year widget timeline.
      const calendarCommitmentSignature=commitments.map(item=>[
        item.id,item.title,item.kind,item.status,item.scheduledAt??null,item.dueAt??null,
        item.durationMinutes,item.allDay,item.priority??null,item.googleCalendarId??null,
        item.googleTaskListId??null,item.deletedAt??null,item.dailyCompletedDates??null
      ]);
      const calendarInputSignature=JSON.stringify({
        commitments:calendarCommitmentSignature,
        syncEndDate:syncEndDate.toISOString(),
        dateKey:glance.dateKey,
        language,
        calendarNames:calendarNames?[...calendarNames.entries()]:null,
        appearance
      });
      if(forceRefresh||calendarInputSignature!==lastCalendarInputSignature||!cachedCalendarWeeks||!cachedCalendarPayload){
        const {weeks:rawWeeks}=buildCalendarWidgetData(commitments,syncEndDate,now,calendarNames,language,appearance.showCompletedCalendarEvents,appearance.showCompletedCalendarTasks,appearance.greyCompletedCalendarEvents,appearance.greyCompletedCalendarTasks);
        cachedCalendarWeeks=rawWeeks.map(week=>({...week,days:week.days.map(day=>({...day,items:day.items.map(item=>{
          const source=commitmentById.get(item.id);
          return {...item,sourceColor:item.greyed?'#E5E7EB':source?sourceAppearanceColor(activitySourceKey(source),String(item.sourceColor),appearance):item.sourceColor};
        })}))}));
        cachedCalendarPayload=JSON.stringify({dateKey:glance.dateKey,weeks:cachedCalendarWeeks,language});
        lastCalendarInputSignature=calendarInputSignature;
        recordDiagnostic('calendar-widget-data-rebuilt',{weeks:cachedCalendarWeeks.length});
      }else{
        recordDiagnostic('calendar-widget-data-cache-hit',{weeks:cachedCalendarWeeks.length});
      }
      const allWeeks=cachedCalendarWeeks!;
      const payload=cachedCalendarPayload!;
      let storedCalendarPayload:string|null=null;
      try{storedCalendarPayload=await AsyncStorage.getItem('flowos-calendar-widget-v2');}catch{}
      if(storedCalendarPayload!==payload){
        await AsyncStorage.setItem('flowos-calendar-widget-v2',payload);
      }
      // Keep the page explicitly selected by the user. Rebuilding the calendar
      // data must not silently jump the widget back to the current week.
      let requestedPageStart:number|undefined;
      try{
        const savedPageStart=await AsyncStorage.getItem('flowos-calendar-widget-page-v2');
        if(savedPageStart!==null&&Number.isFinite(Number(savedPageStart)))requestedPageStart=Number(savedPageStart);
      }catch(error){recordDiagnostic('calendar-widget-page-selection-read-failed',error,'warn');}
      const page=getCalendarWidgetPage(allWeeks,requestedPageStart,now);
      if(forceRefresh||lastCalendarPageCacheSignature!==calendarInputSignature){
        const pageCache=buildCalendarWidgetPageCache(allWeeks,language,now);
        try{await AsyncStorage.multiSet(pageCache.entries);await AsyncStorage.setItem(CALENDAR_WIDGET_PAGE_CACHE_META_KEY,pageCache.metadata);lastCalendarPageCacheSignature=calendarInputSignature;}catch(error){recordDiagnostic('calendar-widget-page-cache-write-failed',error,'warn');}
      }
      // Persist the clamped index in case the calendar horizon has changed.
      await AsyncStorage.setItem('flowos-calendar-widget-page-v2',String(page.startIndex));
      const calendarTextColor=colorWithOpacity(appearance.calendar.textColor,appearance.calendar.textOpacity);
      const calendarButtonBackgroundColor=colorWithOpacity(appearance.calendar.buttonBackgroundColor,appearance.calendar.buttonBackgroundOpacity);
      const calendarButtonTextColor=colorWithOpacity(appearance.calendar.buttonTextColor,appearance.calendar.buttonTextOpacity);
      const calendarRenderSignature=JSON.stringify({
        startIndex:page.startIndex,
        weeks:page.weeks,
        hasOlderWeeks:page.hasOlderWeeks,
        hasNewerWeeks:page.hasNewerWeeks,
        language,
        backgroundColor:calendarBackgroundColor,
        textColor:calendarTextColor,
        buttonBackgroundColor:calendarButtonBackgroundColor,
        buttonTextColor:calendarButtonTextColor,activeAction,density:appearance.density,borderColor:widgetBorderColor,surfaceColor:widgetSurfaceColor,todaySurfaceColor:widgetTodaySurfaceColor
      });
      if(forceRefresh||calendarRenderSignature!==lastCalendarRenderedSignature){
        await requestWidgetUpdate({widgetName:'CalendarAndroidWidget',renderWidget:()=>React.createElement(CalendarWidget,{
          weeks:page.weeks,hasOlderWeeks:page.hasOlderWeeks,hasNewerWeeks:page.hasNewerWeeks,language,
          backgroundColor:calendarBackgroundColor,textColor:calendarTextColor,
          buttonBackgroundColor:calendarButtonBackgroundColor,buttonTextColor:calendarButtonTextColor,activeAction,density:appearance.density,borderColor:widgetBorderColor,surfaceColor:widgetSurfaceColor,todaySurfaceColor:widgetTodaySurfaceColor
        })});
        lastCalendarRenderedSignature=calendarRenderSignature;
      }else{
        recordDiagnostic('calendar-widget-render-skipped-unchanged',{startIndex:page.startIndex,weeks:page.weeks.length});
      }
      await logNotificationEvent('today-widget-updated',{platform:'android',dateKey:glance.dateKey,count:items.length,calendarWeeks:allWeeks.length,calendarRenderedWeeks:page.weeks.length,calendarDays:allWeeks.reduce((sum,week)=>sum+week.days.length,0),equalWidthDays:true});
      recordDiagnostic('widget-sync-completed',{platform:'android',durationMs:Date.now()-startedAt,count:items.length,calendarWeeks:allWeeks.length,calendarRenderedWeeks:page.weeks.length});
    }
  } catch (error) {
    recordDiagnostic('widget-sync-failed',{durationMs:Date.now()-startedAt,error},'warn');
    await logNotificationEvent('today-widget-update-failed', error, 'warn');
  }
}


let widgetSyncTimer: ReturnType<typeof setTimeout> | null = null;
let widgetSyncRunning = false;
let widgetSyncPending = false;
let latestWidgetCommitments: Commitment[] | null = null;
// Keep the newest submitted snapshot even while the queue is processing another one.
// Async Google-status callbacks must never fall back to an older render's snapshot.
let lastSubmittedWidgetCommitments: Commitment[] | null = null;
let latestWidgetNow = new Date();
let latestWidgetForceRefresh = false;
let widgetSyncWaiters: Array<() => void> = [];

async function flushWidgetSyncQueue() {
  if (widgetSyncRunning) return;
  widgetSyncRunning = true;
  try {
    do {
      widgetSyncPending = false;
      const commitments = latestWidgetCommitments ?? [];
      const now = latestWidgetNow;
      const forceRefresh = latestWidgetForceRefresh;
      latestWidgetCommitments = null;
      latestWidgetForceRefresh = false;
      await performWidgetSync(commitments, now, forceRefresh);
    } while (widgetSyncPending || latestWidgetCommitments);
  } finally {
    widgetSyncRunning = false;
    const waiters = widgetSyncWaiters.splice(0);
    waiters.forEach(resolve => resolve());
  }
}

export function syncTodayWidget(commitments: Commitment[], now: Date = new Date(), forceRefresh = false): Promise<void> {
  lastSubmittedWidgetCommitments = commitments;
  latestWidgetCommitments = commitments;
  latestWidgetNow = now;
  latestWidgetForceRefresh = latestWidgetForceRefresh || forceRefresh;
  widgetSyncPending = true;
  if (widgetSyncTimer) clearTimeout(widgetSyncTimer);
  const promise = new Promise<void>(resolve => widgetSyncWaiters.push(resolve));
  widgetSyncTimer = setTimeout(() => {
    widgetSyncTimer = null;
    void flushWidgetSyncQueue();
  }, 50);
  return promise;
}
