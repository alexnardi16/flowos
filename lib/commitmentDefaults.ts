import type { CommitmentKind } from '../types';

/**
 * Canonical creation defaults, taken from the capture form reset() in
 * app/(tabs)/capture.tsx (the main creation path). The agent API keeps an
 * identical copy in supabase/functions/agent-api/core.ts because Edge
 * Functions cannot import from lib/ at deploy time;
 * tests/agentApi.test.cjs pins the two copies together.
 *
 * Known inconsistencies in other creation paths (not unified here):
 * - in-app voice (executeVoice): durationMinutes 60 for both kinds,
 *   allDay false, no reminders.
 * - widget quick add (lib/widgetQuickAdd.ts): durationMinutes 30,
 *   allDay false, no reminders.
 * - fromRow fallbacks (lib/commitmentsRepository.ts): durationMinutes 30,
 *   energy 'medium', context 'generale', confidence 0.5.
 * There are no user settings for creation defaults; the only per-user
 * defaults are the Google destination calendar/list flagged is_default in
 * google_calendars / google_task_lists.
 */
export const CAPTURE_DEFAULTS = {
  task: {
    kind: 'task',
    status: 'active',
    allDay: true,
    durationMinutes: 1440,
    energy: 'medium',
    context: 'Google Tasks',
    fixed: false,
    confidence: 1,
    reminderMinutesBefore: [0],
  },
  event: {
    kind: 'event',
    status: 'scheduled',
    allDay: false,
    durationMinutes: 60,
    energy: 'medium',
    context: 'Calendario',
    fixed: true,
    confidence: 1,
    reminderMinutesBefore: [0],
  },
} as const satisfies Record<CommitmentKind, Record<string, unknown>>;
