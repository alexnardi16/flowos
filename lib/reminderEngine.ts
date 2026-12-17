import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { buildReminderPlan, summarizeTaskList, type ReminderPlan } from './reminderPlan';
import { buildCustomReminders, dedupeScheduledReminders, formatReminderNotificationBody, isReminderNotificationBodyCurrent } from './customReminders';
import { ensureDailySummaryChannel, NOTIFICATIONS_SUPPORTED_HERE, requestNotificationPermission } from './notificationService';
import { syncTodayWidget } from './widgetSync';
import { logNotificationEvent } from './notificationLog';
import type { Commitment } from '../types';
import { getLanguage, type Language } from './i18n';

export const EVENT_REMINDER_CHANNEL = 'flowos-event-reminders-silent-v2';
export const REMINDER_ACTION_CATEGORY = 'flowos_reminder_actions';
export const REMINDER_ACTION_POSTPONE = 'reminder_postpone';
export const REMINDER_ACTION_COMPLETE = 'reminder_complete';
export const DUE_SOON_CHANNEL = 'flowos-due-soon-silent-v2';
export const OVERDUE_CHANNEL = 'flowos-overdue-silent-v2';

const EVENT_REMINDER_MAP_KEY = 'flowos:notifications:event-reminder-map';
const DUE_SOON_ID_KEY = 'flowos:notifications:due-soon-scheduled-id';
const OVERDUE_ID_KEY = 'flowos:notifications:overdue-scheduled-id';
const RECOVERED_REMINDER_KEY = 'flowos:notifications:recovered-reminders-v1';

let reminderEngineInFlight: Promise<ReminderPlan | null> | null = null;

type ReminderMap = Record<string, { notificationId: string; triggerAt: string }>;

async function ensureReminderChannels(language: Language) {
  if (Platform.OS !== 'android') return;
  await Notifications.setNotificationChannelAsync(EVENT_REMINDER_CHANNEL, {
    name: ({ it: 'Promemoria FlowOS', en: 'FlowOS reminders', fr: 'Rappels FlowOS', es: 'Recordatorios de FlowOS' } as const)[language],
    importance: Notifications.AndroidImportance.HIGH,
    enableVibrate: false,
  });
  await Notifications.setNotificationChannelAsync(DUE_SOON_CHANNEL, {
    name: ({ it: 'Task in scadenza', en: 'Tasks due soon', fr: 'Tâches à échéance proche', es: 'Tareas próximas a vencer' } as const)[language],
    importance: Notifications.AndroidImportance.DEFAULT,
    enableVibrate: false,
  });
  await Notifications.setNotificationChannelAsync(OVERDUE_CHANNEL, {
    name: ({ it: 'Task scadute', en: 'Overdue tasks', fr: 'Tâches en retard', es: 'Tareas atrasadas' } as const)[language],
    importance: Notifications.AndroidImportance.DEFAULT,
    enableVibrate: false,
  });
}

export async function ensureReminderNotificationCategory(language: Language = 'it') {
  await Notifications.setNotificationCategoryAsync(REMINDER_ACTION_CATEGORY, [
    {
      identifier: REMINDER_ACTION_POSTPONE,
      buttonTitle: ({ it: 'Rimanda', en: 'Snooze', fr: 'Reporter', es: 'Posponer' } as const)[language],
      options: { opensAppToForeground: true },
    },
    {
      identifier: REMINDER_ACTION_COMPLETE,
      buttonTitle: ({ it: 'Completa', en: 'Complete', fr: 'Terminer', es: 'Completar' } as const)[language],
      options: { isDestructive: false, opensAppToForeground: true },
    },
  ]);
}

async function readReminderMap(): Promise<ReminderMap> {
  try {
    const raw = await AsyncStorage.getItem(EVENT_REMINDER_MAP_KEY);
    return raw ? (JSON.parse(raw) as ReminderMap) : {};
  } catch {
    return {};
  }
}

async function writeReminderMap(map: ReminderMap) {
  await AsyncStorage.setItem(EVENT_REMINDER_MAP_KEY, JSON.stringify(map));
}

/**
 * Reconciles configurable per-item reminders against the current
 * commitments: cancels every previously scheduled reminder and re-schedules
 * the current set. Simpler and safer than diffing item-by-item, and —
 * since it always starts from a clean slate — it can never leave a
 * duplicate pending for the same reminder.
 */
/**
 * Reconciles FlowOS reminders idempotently against the OS queue.
 *
 * The old implementation cancelled every reminder and then recreated every
 * reminder. That is vulnerable to concurrent foreground/background passes:
 * two passes can both observe an empty queue and both schedule the same event.
 *
 * This implementation instead:
 * 1. derives one desired reminder per logical reminder key;
 * 2. keeps an existing notification when it already represents that key/time;
 * 3. cancels stale and duplicate OS entries;
 * 4. schedules only missing reminders;
 * 5. performs a final OS-level reconciliation, so concurrent passes converge
 *    to one notification per logical reminder.
 */
async function syncEventReminders(commitments: Commitment[], now: Date, language: Language) {
  const allReminders = dedupeScheduledReminders(buildCustomReminders(commitments, now, true));
  let recovered: Record<string, string> = {};
  try {
    recovered = JSON.parse((await AsyncStorage.getItem(RECOVERED_REMINDER_KEY)) ?? '{}') as Record<string, string>;
  } catch {
    recovered = {};
  }
  const reminders: typeof allReminders = [];
  const missed = allReminders.filter((reminder) => new Date(reminder.triggerAt).getTime() < now.getTime());
  for (const reminder of allReminders) {
    if (new Date(reminder.triggerAt).getTime() >= now.getTime()) {
      reminders.push(reminder);
      continue;
    }
    if (recovered[reminder.id] === reminder.triggerAt) continue;
    reminders.push({ ...reminder, triggerAt: now.toISOString() });
  }
  const desiredByKey = new Map(reminders.map((reminder) => [reminder.id, reminder]));
  const scheduled = await Notifications.getAllScheduledNotificationsAsync();
  const kept = new Set<string>();

  const getReminderKey = (notification: Notifications.NotificationRequest) => {
    const data = notification.content.data as Record<string, unknown> | null | undefined;
    if (data?.source !== 'reminder') return null;
    const commitmentId = typeof data.commitmentId === 'string' ? data.commitmentId : null;
    const reminderId = typeof data.reminderId === 'string' ? data.reminderId : null;
    if (!commitmentId || !reminderId) return null;
    return reminderId.startsWith(`${commitmentId}:`) ? reminderId : `${commitmentId}:${reminderId}`;
  };

  const getTriggerAt = (notification: Notifications.NotificationRequest): number | null => {
    const trigger = notification.trigger as { date?: Date | string | number } | null;
    if (!trigger || trigger.date === undefined) return null;
    const time = new Date(trigger.date).getTime();
    return Number.isFinite(time) ? time : null;
  };

  for (const notification of scheduled) {
    const key = getReminderKey(notification);
    if (!key) {
      if (notification.content.data?.source === 'reminder') {
        await Notifications.cancelScheduledNotificationAsync(notification.identifier).catch((error) =>
          logNotificationEvent('cancel-event-reminder-invalid-failed', error, 'warn'),
        );
      }
      continue;
    }

    const desired = desiredByKey.get(key);
    if (!desired) {
      await Notifications.cancelScheduledNotificationAsync(notification.identifier).catch((error) =>
        logNotificationEvent('cancel-event-reminder-stale-failed', error, 'warn'),
      );
      continue;
    }

    const desiredTime = new Date(desired.triggerAt).getTime();
    const actualTime = getTriggerAt(notification);
    const sameTrigger = actualTime !== null && Math.abs(actualTime - desiredTime) < 1000;
    const sameBody = isReminderNotificationBodyCurrent(notification.content.body, desired.minutesBefore, language);
    const sameTitle = notification.content.title === desired.title;

    if (kept.has(key) || !sameTrigger || !sameBody || !sameTitle) {
      await Notifications.cancelScheduledNotificationAsync(notification.identifier).catch((error) =>
        logNotificationEvent('cancel-event-reminder-duplicate-failed', error, 'warn'),
      );
      continue;
    }

    kept.add(key);
  }

  for (const reminder of reminders) {
    if (kept.has(reminder.id)) continue;

    try {
      const identifier = await Notifications.scheduleNotificationAsync({
        content: {
          title: reminder.title,
          sticky: Platform.OS === 'android',
          autoDismiss: false,
          priority: Platform.OS === 'android' ? Notifications.AndroidNotificationPriority.MAX : undefined,
          body: formatReminderNotificationBody(reminder.minutesBefore, language),
          data: {
            source: 'reminder',
            commitmentId: reminder.commitmentId,
            reminderKey: reminder.id,
            reminderId: reminder.id.split(':').slice(1).join(':'),
          },
          categoryIdentifier: REMINDER_ACTION_CATEGORY,
        },
        trigger: new Date(reminder.triggerAt).getTime() <= now.getTime()
          ? (Platform.OS === 'android' ? { channelId: EVENT_REMINDER_CHANNEL } : null)
          : {
              type: Notifications.SchedulableTriggerInputTypes.DATE,
              date: new Date(reminder.triggerAt),
                ...(Platform.OS === 'android' ? { channelId: EVENT_REMINDER_CHANNEL } : null),
            },
      });
      kept.add(reminder.id);
    } catch (error) {
      await logNotificationEvent('event-reminder-schedule-failed', {
        reminderId: reminder.id,
        commitmentId: reminder.commitmentId,
        triggerAt: reminder.triggerAt,
        error,
      }, 'error');
    }
  }

  // Final reconciliation closes the race window between two independent
  // foreground/background executions. Whichever pass runs last leaves exactly
  // one notification for every desired logical reminder.
  const finalScheduled = await Notifications.getAllScheduledNotificationsAsync();
  const finalKept = new Set<string>();
  const next: ReminderMap = {};

  for (const notification of finalScheduled) {
    const key = getReminderKey(notification);
    if (!key) continue;

    const desired = desiredByKey.get(key);
    if (!desired) {
      await Notifications.cancelScheduledNotificationAsync(notification.identifier).catch((error) =>
        logNotificationEvent('cancel-event-reminder-final-stale-failed', error, 'warn'),
      );
      continue;
    }

    if (finalKept.has(key)) {
      await Notifications.cancelScheduledNotificationAsync(notification.identifier).catch((error) =>
        logNotificationEvent('cancel-event-reminder-final-duplicate-failed', error, 'warn'),
      );
      continue;
    }

    finalKept.add(key);
    next[key] = {
      notificationId: notification.identifier,
      triggerAt: desired.triggerAt,
    };
  }

  let recoveredCount = 0;
  for (const reminder of missed) {
    if (desiredByKey.has(reminder.id) && desiredByKey.get(reminder.id)?.triggerAt === now.toISOString() && recovered[reminder.id] !== reminder.triggerAt) {
      recovered[reminder.id] = reminder.triggerAt;
      recoveredCount += 1;
    }
  }
  for (const key of Object.keys(recovered)) {
    const current = allReminders.find((reminder) => reminder.id === key);
    if (!current || current.triggerAt !== recovered[key]) delete recovered[key];
  }
  await AsyncStorage.setItem(RECOVERED_REMINDER_KEY, JSON.stringify(recovered));
  await writeReminderMap(next);
  await logNotificationEvent('event-reminders-synced', {
    count: reminders.length,
    scheduled: finalKept.size,
    removed: Math.max(0, finalScheduled.filter((notification) => getReminderKey(notification)).length - finalKept.size),
    recovered: recoveredCount,
  });
}
/**
 * One grouped notification instead of one per task. Re-fires only when the
 * actual set of task ids changes since last time (content-hash dedup) — the
 * engine can run on every foreground/sync without re-alerting the person
 * for the exact same overdue tasks they already saw five minutes ago.
 */
async function syncGroupedNotification(
  storageKey: string,
  channel: string,
  tasks: { id: string }[],
  title: (n: number) => string,
  body: string,
  source: string,
  language: Language,
) {
  const uniqueTasks = Array.from(new Map(tasks.map((task) => [task.id, task])).values());
  const hash = `${language}:${uniqueTasks.map((task) => task.id).sort().join(',')}`;
  const scheduled = await Notifications.getAllScheduledNotificationsAsync();
  const matchingScheduled = scheduled.filter((notification) => notification.content.data?.source === source);
  const presented = NOTIFICATIONS_SUPPORTED_HERE
    ? await Notifications.getPresentedNotificationsAsync().catch(() => [])
    : [];
  const matchingPresented = presented.filter((notification) => notification.request.content.data?.source === source);

  let previousHash: string | null = null;
  try {
    const raw = await AsyncStorage.getItem(storageKey);
    previousHash = (JSON.parse(raw ?? 'null') as { hash?: string } | null)?.hash ?? null;
  } catch {
    previousHash = null;
  }

  if (uniqueTasks.length === 0) {
    for (const notification of matchingScheduled) {
      await Notifications.cancelScheduledNotificationAsync(notification.identifier).catch((error) =>
        logNotificationEvent(`cancel-${source}-failed`, error, 'warn'),
      );
    }
    for (const notification of matchingPresented) {
      await Notifications.dismissNotificationAsync(notification.request.identifier).catch((error) =>
        logNotificationEvent(`dismiss-${source}-failed`, error, 'warn'),
      );
    }
    await AsyncStorage.removeItem(storageKey);
    return;
  }

  // Same logical set: never generate another alert. This remains true even
  // after the first alert has already been presented, preventing repeated
  // notifications on every background/foreground engine pass.
  if (previousHash === hash) {
    if (matchingScheduled.length > 1) {
      const keep = [...matchingScheduled].sort((a, b) => a.identifier.localeCompare(b.identifier))[0];
      for (const notification of matchingScheduled) {
        if (notification.identifier === keep.identifier) continue;
        await Notifications.cancelScheduledNotificationAsync(notification.identifier).catch((error) =>
          logNotificationEvent(`cancel-${source}-duplicate-failed`, error, 'warn'),
        );
      }
    }
    return;
  }

  // The task set changed: the old alert is stale. Remove both queued and
  // already-presented FlowOS alerts before emitting the new consolidated one.
  for (const notification of matchingScheduled) {
    await Notifications.cancelScheduledNotificationAsync(notification.identifier).catch((error) =>
      logNotificationEvent(`cancel-${source}-stale-failed`, error, 'warn'),
    );
  }
  for (const notification of matchingPresented) {
    await Notifications.dismissNotificationAsync(notification.request.identifier).catch((error) =>
      logNotificationEvent(`dismiss-${source}-stale-failed`, error, 'warn'),
    );
  }

  const identifier = await Notifications.scheduleNotificationAsync({
    content: {
      title: title(uniqueTasks.length),
      body,
      sticky: Platform.OS === 'android',
      data: { source, hash, taskIds: uniqueTasks.map((task) => task.id) },
      ...(Platform.OS === 'ios' ? { threadIdentifier: source } : null),
    },
    trigger: Platform.OS === 'android'
      ? { channelId: channel, seconds: 1, type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL, repeats: false }
      : null,
  });

  // Deterministically collapse a race with another engine instance.
  const afterSchedule = await Notifications.getAllScheduledNotificationsAsync();
  const sameSource = afterSchedule
    .filter((notification) => notification.content.data?.source === source)
    .sort((a, b) => a.identifier.localeCompare(b.identifier));
  const keeper = sameSource[0]?.identifier ?? identifier;
  for (const notification of sameSource) {
    if (notification.identifier === keeper) continue;
    await Notifications.cancelScheduledNotificationAsync(notification.identifier).catch((error) =>
      logNotificationEvent(`cancel-${source}-race-duplicate-failed`, error, 'warn'),
    );
  }

  await AsyncStorage.setItem(storageKey, JSON.stringify({ notificationId: keeper, hash }));
  await logNotificationEvent(`${source}-scheduled`, {
    count: uniqueTasks.length,
    identifier: keeper,
  });
}
async function syncBadge(count: number) {
  try {
    await Notifications.setBadgeCountAsync(count);
  } catch (error) {
    await logNotificationEvent('badge-update-failed', error, 'warn');
  }
}

/**
 * Runs the full ReminderEngine pass: recomputes the plan from the current
 * commitments and reconciles event reminders, the two grouped due/overdue
 * notifications, and the app badge against it. Safe to call repeatedly
 * (foreground, after sync, after local edits) — every step is a
 * cancel-then-reschedule, so re-running never produces duplicates.
 */
async function runReminderEngineInternal(commitments: Commitment[], now: Date = new Date()): Promise<ReminderPlan | null> {
  const allowed = await requestNotificationPermission();
  if (!allowed) {
    await logNotificationEvent(
      NOTIFICATIONS_SUPPORTED_HERE ? 'reminder-engine-permission-denied' : 'reminder-engine-skipped-web-unsupported',
      undefined,
      NOTIFICATIONS_SUPPORTED_HERE ? 'warn' : 'info',
    );
    return null;
  }
  const language = await getLanguage();
  await ensureDailySummaryChannel();
  await ensureReminderChannels(language);
  await ensureReminderNotificationCategory(language);

  const plan = buildReminderPlan(commitments, now);

  await syncEventReminders(commitments, now, language);
  await syncGroupedNotification(
    DUE_SOON_ID_KEY,
    DUE_SOON_CHANNEL,
    plan.dueSoon,
    (n) => ({ it: `${n} task in scadenza`, en: `${n} ${n === 1 ? 'task' : 'tasks'} due soon`, fr: `${n} ${n === 1 ? 'tâche à échéance proche' : 'tâches à échéance proche'}`, es: `${n} ${n === 1 ? 'tarea próxima a vencer' : 'tareas próximas a vencer'}` } as const)[language],
    summarizeTaskList(plan.dueSoon, 3, language),
    'due-soon',
    language,
  );
  await syncGroupedNotification(
    OVERDUE_ID_KEY,
    OVERDUE_CHANNEL,
    plan.overdue,
    (n) => ({ it: `${n} task scadut${n === 1 ? 'a' : 'e'}`, en: `${n} ${n === 1 ? 'overdue task' : 'overdue tasks'}`, fr: `${n} ${n === 1 ? 'tâche en retard' : 'tâches en retard'}`, es: `${n} ${n === 1 ? 'tarea atrasada' : 'tareas atrasadas'}` } as const)[language],
    summarizeTaskList(plan.overdue, 3, language),
    'overdue',
    language,
  );
  await syncBadge(plan.badgeCount);
  await syncTodayWidget(commitments, now);

  await logNotificationEvent('reminder-engine-completed', {
    events: buildCustomReminders(commitments, now).length,
    dueSoon: plan.dueSoon.length,
    overdue: plan.overdue.length,
  });
  return plan;
}

export async function runReminderEngine(commitments: Commitment[], now: Date = new Date()): Promise<ReminderPlan | null> {
  if (reminderEngineInFlight) return reminderEngineInFlight;
  reminderEngineInFlight = runReminderEngineInternal(commitments, now).finally(() => {
    reminderEngineInFlight = null;
  });
  return reminderEngineInFlight;
}
