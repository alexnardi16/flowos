const assert=require('node:assert/strict');
const fs=require('node:fs');
const i18n=fs.readFileSync('lib/i18n.ts','utf8');
const me=fs.readFileSync('app/(tabs)/me.tsx','utf8');
const today=fs.readFileSync('app/(tabs)/today.tsx','utf8');
const plan=fs.readFileSync('app/(tabs)/plan.tsx','utf8');
const calendar=fs.readFileSync('app/(tabs)/calendar.tsx','utf8');
const widget=fs.readFileSync('widgets/android/TodayWidget.tsx','utf8');
const calWidget=fs.readFileSync('widgets/android/CalendarWidget.tsx','utf8');
const handler=fs.readFileSync('widget-task-handler.tsx','utf8');
const capture=fs.readFileSync('app/(tabs)/capture.tsx','utf8');

assert.ok(i18n.includes("type Language = 'it' | 'en' | 'fr' | 'es'"));
assert.match(i18n,/let currentLanguage:Language='it'/);
assert.match(i18n,/LANGUAGES/);
assert.match(i18n,/flowos-language-v1/);
assert.doesNotMatch(i18n,/flowos-translate-activities-v1/);
assert.doesNotMatch(me,/Traduci anche le attività/);
assert.doesNotMatch(me,/translateActivities|setTranslateActivities/);
assert.doesNotMatch(today,/useActivityTitleMap/);
assert.doesNotMatch(plan,/useActivityTitleMap/);
assert.doesNotMatch(calendar,/useActivityTitleMap/);
assert.ok(calendar.includes('widgetStrings(language)'));
assert.match(widget,/widgetStrings/);
assert.match(i18n,/giorni prima/);
assert.match(i18n,/ore prima/);
assert.match(i18n,/minuti prima/);
assert.match(i18n,/Sincronizzazione completata/);
assert.match(i18n,/owner/);
assert.match(i18n,/Jours fériés en France/);
assert.match(calWidget,/height: 'match_parent'/);
assert.doesNotMatch(handler,/getDisplayTitleMap|getTranslateActivities|translateActivities/);

console.log('language regression tests passed');

assert.match(i18n,/Notifiche promemoria/);
assert.doesNotMatch(i18n,/Notifiche di rappel/);
assert.ok(capture.includes("t('Notifiche promemoria')"));
assert.ok(fs.readFileSync('components/ManageSheet.tsx','utf8').includes("t('Notifiche promemoria')"));


test('Memory macrosection and all active feature modules are removed',()=>{
  const layout=fs.readFileSync('app/(tabs)/_layout.tsx','utf8');
  const root=fs.readFileSync('app/_layout.tsx','utf8');
  const notifications=fs.readFileSync('lib/notificationService.ts','utf8');
  const workspace=fs.readFileSync('lib/googleWorkspace.ts','utf8');
  const edge=fs.readFileSync('supabase/functions/google-workspace/index.ts','utf8');
  assert.doesNotMatch(layout,/name="memory"/);
  assert.equal(fs.existsSync('app/(tabs)/memory.tsx'),false);
  assert.equal(fs.existsSync('lib/memory.ts'),false);
  assert.equal(fs.existsSync('lib/memoryBackup.ts'),false);
  assert.doesNotMatch(notifications,/scheduleMemoryReminders|MEMORY_REMINDER_CHANNEL/);
  assert.doesNotMatch(workspace,/saveGoogleMemoryBackup|loadGoogleMemoryBackup|memory-backup-save|memory-backup-load/);
  assert.match(workspace,/deleteLegacyGoogleMemoryBackup/);
  assert.doesNotMatch(edge,/memory-backup-save|memory-backup-load/);
  assert.match(edge,/memory-backup-delete/);
  assert.match(root,/purgeLegacyMemoryFeatureData/);
  assert.match(root,/flowos:memory:v1/);
});
