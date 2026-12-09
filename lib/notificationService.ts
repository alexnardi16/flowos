import * as Notifications from 'expo-notifications';
import { AppState, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { DailySummary } from './dailySummary';
import { logNotificationEvent } from './notificationLog';
import { hasRecoveredToday } from './notificationDedup';
import { getLanguage, type Language } from './i18n';

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: false,
    shouldSetBadge: false,
  }),
});

export { hasRecoveredToday };

// Capture notification delivery while the native service is loaded. These
// events are persisted so we can distinguish a banner timeout from a real
// removal from Android's notification drawer.
Notifications.addNotificationReceivedListener((notification) => {
  const content = notification.request.content;
  const data = (content.data ?? {}) as Record<string, unknown>;
  void logNotificationEvent('notification-received-in-foreground', {
    identifier: notification.request.identifier,
    title: content.title ?? null,
    source: typeof data.source === 'string' ? data.source : null,
    dateKey: typeof data.dateKey === 'string' ? data.dateKey : null,
    platform: Platform.OS,
    receivedAt: new Date().toISOString(),
  });
});

// Record app lifecycle and notification interactions around disappearing-notification
// reports. These listeners deliberately do not dismiss or otherwise mutate alerts.
Notifications.addNotificationResponseReceivedListener((response) => {
  const content = response.notification.request.content;
  const data = (content.data ?? {}) as Record<string, unknown>;
  void logNotificationEvent('notification-response-received', {
    identifier: response.notification.request.identifier,
    title: content.title ?? null,
    source: typeof data.source === 'string' ? data.source : null,
    actionIdentifier: response.actionIdentifier,
    platform: Platform.OS,
    at: new Date().toISOString(),
  });
});

AppState.addEventListener('change', (nextState) => {
  void logNotificationEvent('app-state-changed', {
    nextState,
    platform: Platform.OS,
    at: new Date().toISOString(),
  });
  if (Platform.OS !== 'android') return;
  // Capture the notification tray immediately after lifecycle transitions.
  void (async () => {
    try {
      const presented = await Notifications.getPresentedNotificationsAsync();
      await logNotificationEvent('presented-notifications-after-app-state-change', {
        appState: nextState,
        count: presented.length,
        notifications: presented.map((item) => ({
          identifier: item.request.identifier,
          title: item.request.content.title ?? null,
          source: notificationSource(item),
          sticky: (item.request.content as unknown as { sticky?: boolean }).sticky ?? null,
          autoDismiss: (item.request.content as unknown as { autoDismiss?: boolean }).autoDismiss ?? null,
        })),
      });
    } catch (error) {
      await logNotificationEvent('presented-notifications-after-app-state-change-failed', {
        appState: nextState,
        error,
      }, 'warn');
    }
  })();
});

export const NOTIFICATIONS_SUPPORTED_HERE = Platform.OS !== 'web';
export const DAILY_SUMMARY_CHANNEL = 'flowos-daily-summary-silent-v2';
export const DEFAULT_DAILY_SUMMARY_HOUR = 7;
export const DEFAULT_DAILY_SUMMARY_MINUTE = 30;
export const DAILY_SUMMARY_HOUR = DEFAULT_DAILY_SUMMARY_HOUR;
export const DAILY_SUMMARY_MINUTE = DEFAULT_DAILY_SUMMARY_MINUTE;
export const TOMORROW_SUMMARY_HOUR = 8;
export const TOMORROW_SUMMARY_MINUTE = 0;

export type DailySummaryTime = { hour: number; minute: number };

const SCHEDULED_ID_KEY = 'flowos:notifications:daily-summary-scheduled-id';
const TOMORROW_SCHEDULED_ID_KEY = 'flowos:notifications:tomorrow-summary-scheduled-id';
const LAST_RECOVERY_DATE_KEY = 'flowos:notifications:daily-summary-last-recovery-date';
const ENABLED_KEY = 'flowos:notifications:daily-summary-enabled';
const TIME_KEY = 'flowos:notifications:daily-summary-time';

type NotificationData = Record<string, unknown>;

function notificationSource(notification: Notifications.NotificationRequest | Notifications.Notification): string | null {
  const data = 'request' in notification
    ? notification.request.content.data
    : notification.content.data;
  const record = data as NotificationData | null | undefined;
  return typeof record?.source === 'string' ? record.source : null;
}

export async function ensureDailySummaryChannel() {
  if (Platform.OS !== 'android') return;
  const language = await getLanguage();
  await Notifications.setNotificationChannelAsync(DAILY_SUMMARY_CHANNEL, {
    name: ({ it: 'Riepilogo giornaliero FlowOS', en: 'FlowOS daily summary', fr: 'Résumé quotidien FlowOS', es: 'Resumen diario de FlowOS' } as const)[language],
    importance: Notifications.AndroidImportance.HIGH,
    enableVibrate: false,
  });
}

export async function requestNotificationPermission(): Promise<boolean> {
  if (!NOTIFICATIONS_SUPPORTED_HERE) return false;
  const current = await Notifications.getPermissionsAsync();
  await logNotificationEvent('notification-permission-state', {
    granted: current.granted,
    status: current.status,
    canAskAgain: current.canAskAgain,
  });
  if (current.granted) return true;
  const requested = await Notifications.requestPermissionsAsync();
  await logNotificationEvent('notification-permission-request-result', {
    granted: requested.granted,
    status: requested.status,
    canAskAgain: requested.canAskAgain,
  });
  return requested.granted;
}

export async function isDailySummaryEnabledStored(): Promise<boolean> {
  const raw = await AsyncStorage.getItem(ENABLED_KEY);
  return raw === null ? true : raw === '1';
}

export async function setDailySummaryEnabledStored(enabled: boolean) {
  await AsyncStorage.setItem(ENABLED_KEY, enabled ? '1' : '0');
  await logNotificationEvent('daily-summary-preference-changed', { enabled });
}

export async function getDailySummaryTime(): Promise<DailySummaryTime> {
  const raw = await AsyncStorage.getItem(TIME_KEY);
  if (!raw) return { hour: DEFAULT_DAILY_SUMMARY_HOUR, minute: DEFAULT_DAILY_SUMMARY_MINUTE };
  try {
    const parsed = JSON.parse(raw) as Partial<DailySummaryTime>;
    if (
      Number.isInteger(parsed.hour) &&
      Number.isInteger(parsed.minute) &&
      parsed.hour! >= 0 &&
      parsed.hour! <= 23 &&
      parsed.minute! >= 0 &&
      parsed.minute! <= 59
    ) {
      return { hour: parsed.hour!, minute: parsed.minute! };
    }
  } catch {}
  return { hour: DEFAULT_DAILY_SUMMARY_HOUR, minute: DEFAULT_DAILY_SUMMARY_MINUTE };
}

export async function setDailySummaryTime(hour: number, minute: number) {
  if (!Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(minute) || minute < 0 || minute > 59) {
    throw new Error('Orario non valido.');
  }
  await AsyncStorage.setItem(TIME_KEY, JSON.stringify({ hour, minute }));
  await logNotificationEvent('daily-summary-time-changed', {
    hour,
    minute,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || null,
  });
}

function looksLikeLegacyDailySummaryTitle(title: string): boolean {
  return (
    /^Oggi hai [0-9]+ impegn/.test(title) ||
    /^Domani hai [0-9]+ impegn/.test(title) ||
    /^Nessun impegno pianificato per (oggi|domani)$/.test(title) ||
    /^(?:Domani mattina|Tomorrow morning|Demain matin|Mañana por la mañana)(?: · |$)/.test(title) ||
    /^(?:Today|Tomorrow|Aujourd’hui|Demain|Hoy|Mañana) · /.test(title)
  );
}

async function cancelScheduledNotificationsBySource(sources: string[]) {
  if (!NOTIFICATIONS_SUPPORTED_HERE) return;
  const sourceSet = new Set(sources);
  const scheduled = await Notifications.getAllScheduledNotificationsAsync();
  for (const notification of scheduled) {
    const source = notificationSource(notification);
    const title = notification.content.title ?? '';
    const matchesKnownSource = Boolean(source && sourceSet.has(source));
    const matchesLegacySummary =
      sources.includes('daily-summary') &&
      looksLikeLegacyDailySummaryTitle(title);
    const matchesLegacyTomorrow =
      sources.includes('tomorrow-morning') &&
      looksLikeLegacyDailySummaryTitle(title);
    if (!matchesKnownSource && !matchesLegacySummary && !matchesLegacyTomorrow) continue;
    await Notifications.cancelScheduledNotificationAsync(notification.identifier).catch((error) =>
      logNotificationEvent('cancel-summary-scheduled-notification-failed', error, 'warn'),
    );
  }
}

function isFlowOSDailySummary(notification: Notifications.Notification): boolean {
  const source = notificationSource(notification);
  // A notification with an explicit source must be reconciled by that source.
  // In particular, a manually requested summary must not be mistaken for an
  // automatic recovery merely because its title matches the legacy format.
  if (source) {
    return source === 'daily-summary' || source === 'daily-summary-recovered' || source === 'tomorrow-morning';
  }

  // Older FlowOS builds did not always attach a source to the notification.
  // Recognize their stable Italian summary titles so an app upgrade can
  // clean up stale/duplicate summaries already shown by the previous build.
  const title = notification.request.content.title ?? '';
  return (
    /^Oggi hai [0-9]+ impegn/.test(title) ||
    /^Domani hai [0-9]+ impegn/.test(title) ||
    /^Nessun impegno pianificato per (oggi|domani)$/.test(title) ||
    /^Domani mattina · /.test(title)
  );
}

export async function reconcilePresentedDailySummary(summary: DailySummary): Promise<boolean> {
  if (!NOTIFICATIONS_SUPPORTED_HERE) return false;
  try {
    const presented = await Notifications.getPresentedNotificationsAsync();
    const matching = presented.filter(isFlowOSDailySummary);
    await logNotificationEvent('presented-summary-reconcile-snapshot', {
      presentedCount: presented.length,
      presented: presented.map((notification) => ({
        identifier: notification.request.identifier,
        title: notification.request.content.title ?? null,
        source: notificationSource(notification),
      })),
      matchingFlowOSSummaryCount: matching.length,
    });

    if (
      matching.length === 1 &&
      matching[0].request.content.title === summary.title &&
      matching[0].request.content.body === summary.body
    ) {
      return true;
    }

    // Remove every stale/duplicate FlowOS summary, regardless of dateKey.
    // This is important after upgrades: old scheduled notifications may have
    // been created before the current source/dateKey metadata existed.
    for (const notification of matching) {
      await logNotificationEvent('dismiss-stale-summary-requested', {
        identifier: notification.request.identifier,
        title: notification.request.content.title ?? null,
        source: notificationSource(notification),
      }, 'warn');
      await Notifications.dismissNotificationAsync(notification.request.identifier).catch((error) =>
        logNotificationEvent('dismiss-stale-summary-failed', { identifier: notification.request.identifier, error }, 'warn'),
      );
    }
    return false;
  } catch (error) {
    await logNotificationEvent('presented-summary-reconcile-failed', error, 'warn');
    return false;
  }
}

export async function getLastRecoveryDateKey() {
  return AsyncStorage.getItem(LAST_RECOVERY_DATE_KEY);
}

export async function markRecovered(dateKey: string) {
  await AsyncStorage.setItem(LAST_RECOVERY_DATE_KEY, dateKey);
}

export async function scheduleDailySummaryNotification(summary: DailySummary): Promise<string | null> {
  const allowed = await requestNotificationPermission();
  if (!allowed) {
    await logNotificationEvent(
      NOTIFICATIONS_SUPPORTED_HERE ? 'schedule-summary-permission-denied' : 'schedule-summary-skipped-web-unsupported',
      undefined,
      NOTIFICATIONS_SUPPORTED_HERE ? 'warn' : 'info',
    );
    return null;
  }

  await ensureDailySummaryChannel();
  // Cancel every queued summary from older/racing runs, not only the last
  // identifier stored in AsyncStorage.
  await cancelScheduledNotificationsBySource(['daily-summary']);

  const { hour, minute } = await getDailySummaryTime();
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  const identifier = await Notifications.scheduleNotificationAsync({
    content: {
      title: summary.title,
      body: summary.body,
      sticky: Platform.OS === 'android',
      data: { source: 'daily-summary', dateKey: summary.dateKey, hour, minute, timeZone },
    },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.DAILY,
      hour,
      minute,
      ...(Platform.OS === 'android' ? { channelId: DAILY_SUMMARY_CHANNEL } : null),
    },
  });
  await AsyncStorage.setItem(SCHEDULED_ID_KEY, identifier);
  await logNotificationEvent('daily-summary-scheduled', {
    dateKey: summary.dateKey,
    identifier,
    hour,
    minute,
    timeZone,
  });
  return identifier;
}

export async function scheduleTomorrowMorningSummary(summary: DailySummary, now: Date = new Date(), requestedLanguage?: Language): Promise<string | null> {
  const allowed = await requestNotificationPermission();
  if (!allowed) return null;

  await ensureDailySummaryChannel();
  await cancelScheduledNotificationsBySource(['tomorrow-morning']);

  const triggerAt = new Date(now);
  triggerAt.setDate(triggerAt.getDate() + 1);
  triggerAt.setHours(TOMORROW_SUMMARY_HOUR, TOMORROW_SUMMARY_MINUTE, 0, 0);

  const identifier = await Notifications.scheduleNotificationAsync({
    content: {
      title: ({ it: 'Domani mattina', en: 'Tomorrow morning', fr: 'Demain matin', es: 'Mañana por la mañana' } as const)[requestedLanguage ?? await getLanguage()] + ` · ${summary.title.replace(/^(Domani|Tomorrow|Demain|Mañana)(?:\s*·\s*|\s*)/, '')}`,
      body: summary.body,
      sticky: Platform.OS === 'android',
      data: { source: 'tomorrow-morning', dateKey: summary.dateKey },
    },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.DATE,
      date: triggerAt,
      ...(Platform.OS === 'android' ? { channelId: DAILY_SUMMARY_CHANNEL } : null),
    },
  });
  await AsyncStorage.setItem(TOMORROW_SCHEDULED_ID_KEY, identifier);
  await logNotificationEvent('tomorrow-morning-summary-scheduled', {
    dateKey: summary.dateKey,
    identifier,
    triggerAt: triggerAt.toISOString(),
  });
  return identifier;
}

export async function disableDailySummaryNotification() {
  await cancelScheduledNotificationsBySource(['daily-summary', 'tomorrow-morning']);
  await AsyncStorage.removeItem(SCHEDULED_ID_KEY);
  await AsyncStorage.removeItem(TOMORROW_SCHEDULED_ID_KEY);
  await logNotificationEvent('daily-summary-disabled');
}

export async function sendImmediateSummaryNotification(summary: DailySummary, test = false): Promise<string | null> {
  const allowed = await requestNotificationPermission();
  if (!allowed) {
    await logNotificationEvent(
      NOTIFICATIONS_SUPPORTED_HERE ? 'send-immediate-summary-permission-denied' : 'send-immediate-summary-skipped-web-unsupported',
      undefined,
      NOTIFICATIONS_SUPPORTED_HERE ? 'warn' : 'info',
    );
    return null;
  }

  await ensureDailySummaryChannel();
  const before = await Notifications.getPresentedNotificationsAsync().catch(() => []);
  const channel = Platform.OS === 'android'
    ? await Notifications.getNotificationChannelAsync(DAILY_SUMMARY_CHANNEL).catch(() => null)
    : null;
  await logNotificationEvent('send-immediate-summary-scheduling', {
    test,
    foreground: true,
    platform: Platform.OS,
    title: test ? `[Prova] ${summary.title}` : summary.title,
    bodyLength: summary.body.length,
    dateKey: summary.dateKey,
    channelId: DAILY_SUMMARY_CHANNEL,
    channelState: channel ? {
      id: channel.id,
      name: channel.name,
      importance: channel.importance,
      lockscreenVisibility: channel.lockscreenVisibility ?? null,
      sound: channel.sound ?? null,
      vibrationPattern: channel.vibrationPattern ?? null,
    } : null,
    presentedBeforeCount: before.length,
    presentedBefore: before.map((notification) => ({
      identifier: notification.request.identifier,
      title: notification.request.content.title ?? null,
      source: notificationSource(notification),
    })),
  });
  try {
    const identifier = await Notifications.scheduleNotificationAsync({
      content: {
        title: test ? `[Prova] ${summary.title}` : summary.title,
        body: summary.body,
        sticky: Platform.OS === 'android',
        autoDismiss: false,
        priority: Platform.OS === 'android' ? Notifications.AndroidNotificationPriority.MAX : undefined,
        data: { source: test ? 'daily-summary-test' : 'daily-summary-manual', dateKey: summary.dateKey },
      },
      // Use an explicit one-second Android time-interval trigger rather than an empty channel-only trigger.
      // This follows the same native scheduling path used by FlowOS grouped alerts and avoids an
      // immediate notification being briefly reported as presented and then disappearing.
      trigger: Platform.OS === 'android'
        ? {
            type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
            seconds: 1,
            repeats: false,
            channelId: DAILY_SUMMARY_CHANNEL,
          }
        : null,
    });
    await logNotificationEvent(test ? 'daily-summary-test-scheduled' : 'daily-summary-manual-scheduled', {
      dateKey: summary.dateKey,
      identifier,
      platform: Platform.OS,
      sticky: Platform.OS === 'android',
      autoDismiss: false,
      priority: Platform.OS === 'android' ? 'MAX' : null,
    });
    const scheduled = await Notifications.getAllScheduledNotificationsAsync();
    const presented = await Notifications.getPresentedNotificationsAsync().catch(() => []);
    await logNotificationEvent('send-immediate-summary-post-schedule-snapshot', {
      identifier,
      scheduledCount: scheduled.length,
      matchingScheduled: scheduled.some((notification) => notification.identifier === identifier),
      presentedCount: presented.length,
      matchingPresented: presented.some((notification) => notification.request.identifier === identifier),
      presented: presented.map((notification) => ({
        identifier: notification.request.identifier,
        title: notification.request.content.title ?? null,
        source: notificationSource(notification),
      })),
    });
    // Android's heads-up banner normally disappears after a few seconds. Check
    // whether the underlying notification is still in the notification drawer.
    for (const delayMs of [1500, 5000, 15000]) {
      setTimeout(() => {
        void (async () => {
          try {
            const current = await Notifications.getPresentedNotificationsAsync();
            const matching = current.find((notification) => notification.request.identifier === identifier);
            await logNotificationEvent('send-immediate-summary-presence-probe', {
              identifier,
              delayMs,
              elapsedMsApprox: delayMs,
              present: Boolean(matching),
              presentedCount: current.length,
              matchingTitle: matching?.request.content.title ?? null,
              matchingSource: matching ? notificationSource(matching) : null,
              platform: Platform.OS,
            }, matching ? 'info' : 'warn');
          } catch (error) {
            await logNotificationEvent('send-immediate-summary-presence-probe-failed', { identifier, delayMs, error }, 'warn');
          }
        })();
      }, delayMs);
    }
    return identifier;
  } catch (error) {
    await logNotificationEvent('send-immediate-summary-schedule-failed', error, 'error');
    throw error;
  }
}

const MEMORY_MORNING_TIME_KEY='flowos:memory:morning-time-v1',MEMORY_EVENING_TIME_KEY='flowos:memory:evening-time-v1';
// Keep Memory reminders on their own Android channel so their persistence and
// importance are not affected by the daily-summary channel configuration.
const MEMORY_REMINDER_CHANNEL='flowos-memory-reminders-v1';
async function ensureMemoryReminderChannel(){if(Platform.OS!=='android')return;const language=await getLanguage();await Notifications.setNotificationChannelAsync(MEMORY_REMINDER_CHANNEL,{name:({it:'Promemoria Memoria',en:'Memory reminders',fr:'Rappels mémoire',es:'Recordatorios de memoria'} as const)[language],importance:Notifications.AndroidImportance.HIGH,enableVibrate:false});}
export type MemoryReminderTimes={morning:{hour:number;minute:number};evening:{hour:number;minute:number}};
export async function getMemoryReminderTimes():Promise<MemoryReminderTimes>{const read=async(key:string,fallback:{hour:number;minute:number})=>{try{const raw=await AsyncStorage.getItem(key);if(!raw)return fallback;const v=JSON.parse(raw);if(Number.isInteger(v.hour)&&v.hour>=0&&v.hour<=23&&Number.isInteger(v.minute)&&v.minute>=0&&v.minute<=59)return {hour:v.hour,minute:v.minute};}catch{}return fallback;};return {morning:await read(MEMORY_MORNING_TIME_KEY,{hour:8,minute:0}),evening:await read(MEMORY_EVENING_TIME_KEY,{hour:21,minute:30})};}
export async function scheduleMemoryReminders(times?: MemoryReminderTimes): Promise<boolean> {
  if (!NOTIFICATIONS_SUPPORTED_HERE) return false;
  if (!await requestNotificationPermission()) return false;

  await ensureMemoryReminderChannel();
  const selected = times ?? await getMemoryReminderTimes();
  const language = await getLanguage();
  const copy = {
    it: {
      mt: 'Memoria · Richiamo mattutino',
      mb: 'Ricorda ieri e recupera un ricordo passato.',
      et: 'Memoria · Riflessione serale',
      eb: 'Ripercorri la giornata e scegli i dettagli da conservare.',
    },
    en: {
      mt: 'Memory · Morning recall',
      mb: 'Recall yesterday and revisit a past memory.',
      et: 'Memory · Evening reflection',
      eb: 'Review your day and choose details to keep.',
    },
    fr: {
      mt: 'Mémoire · Rappel du matin',
      mb: 'Rappelle-toi hier et retrouve un souvenir passé.',
      et: 'Mémoire · Réflexion du soir',
      eb: 'Reviens sur ta journée et choisis les détails à garder.',
    },
    es: {
      mt: 'Memoria · Recuerdo matutino',
      mb: 'Recuerda ayer y recupera un recuerdo pasado.',
      et: 'Memoria · Reflexión nocturna',
      eb: 'Repasa el día y elige los detalles que quieres conservar.',
    },
  }[language];

  const channel = Platform.OS === 'android'
    ? await Notifications.getNotificationChannelAsync(MEMORY_REMINDER_CHANNEL).catch(() => null)
    : null;
  await logNotificationEvent('memory-reminder-channel-state', {
    platform: Platform.OS,
    channelId: MEMORY_REMINDER_CHANNEL,
    channel: channel ? {
      id: channel.id,
      importance: channel.importance,
      name: channel.name,
      lockscreenVisibility: channel.lockscreenVisibility ?? null,
      sound: channel.sound ?? null,
      vibrationPattern: channel.vibrationPattern ?? null,
    } : null,
  });

  for (const session of ['morning', 'evening'] as const) {
    const source = 'memory-reminder-' + session;
    await cancelScheduledNotificationsBySource([source]);
    const time = selected[session];
    const title = session === 'morning' ? copy.mt : copy.et;
    const body = session === 'morning' ? copy.mb : copy.eb;
    const identifier = await Notifications.scheduleNotificationAsync({
      content: {
        title,
        body,
        sticky: Platform.OS === 'android',
        autoDismiss: false,
        priority: Platform.OS === 'android' ? Notifications.AndroidNotificationPriority.MAX : undefined,
        data: { source, session, destination: 'memory' },
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DAILY,
        hour: time.hour,
        minute: time.minute,
        ...(Platform.OS === 'android' ? { channelId: MEMORY_REMINDER_CHANNEL } : null),
      },
    });

    const scheduled = await Notifications.getAllScheduledNotificationsAsync();
    const matchingScheduled = scheduled.find((item) => item.identifier === identifier);
    const presented = await Notifications.getPresentedNotificationsAsync().catch(() => []);
    await logNotificationEvent('memory-reminder-scheduled', {
      session,
      source,
      identifier,
      hour: time.hour,
      minute: time.minute,
      platform: Platform.OS,
      sticky: Platform.OS === 'android',
      autoDismiss: false,
      channelId: MEMORY_REMINDER_CHANNEL,
      scheduledCount: scheduled.length,
      matchingScheduled: Boolean(matchingScheduled),
      scheduledTrigger: matchingScheduled?.trigger ?? null,
      presentedCount: presented.length,
      matchingPresented: presented.some((item) => item.request.identifier === identifier),
    });

    // A scheduled notification should become a presented notification at its
    // trigger time and remain in Android's notification drawer. These probes
    // make an actual removal distinguishable from a heads-up banner timeout.
    for (const delayMs of [3000, 10000, 30000]) {
      setTimeout(() => {
        void (async () => {
          try {
            const current = await Notifications.getPresentedNotificationsAsync();
            const matching = current.find((item) => item.request.identifier === identifier);
            await logNotificationEvent('memory-reminder-presence-probe', {
              session,
              source,
              identifier,
              delayMs,
              present: Boolean(matching),
              presentedCount: current.length,
              title: matching?.request.content.title ?? null,
              sticky: (matching?.request.content as unknown as { sticky?: boolean } | undefined)?.sticky ?? null,
              autoDismiss: (matching?.request.content as unknown as { autoDismiss?: boolean } | undefined)?.autoDismiss ?? null,
              platform: Platform.OS,
            }, matching ? 'info' : 'warn');
          } catch (error) {
            await logNotificationEvent('memory-reminder-presence-probe-failed', {
              session, source, identifier, delayMs, error,
            }, 'warn');
          }
        })();
      }, delayMs);
    }
  }

  return true;
}
export async function setMemoryReminderTimes(times:MemoryReminderTimes):Promise<boolean>{for(const x of [times.morning,times.evening])if(!Number.isInteger(x.hour)||x.hour<0||x.hour>23||!Number.isInteger(x.minute)||x.minute<0||x.minute>59)throw new Error('Orario dei promemoria non valido.');await AsyncStorage.setItem(MEMORY_MORNING_TIME_KEY,JSON.stringify(times.morning));await AsyncStorage.setItem(MEMORY_EVENING_TIME_KEY,JSON.stringify(times.evening));return scheduleMemoryReminders(times);}
