const test=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');
const backup=fs.readFileSync('lib/flowosSettingsBackup.ts','utf8');
const workspace=fs.readFileSync('lib/googleWorkspace.ts','utf8');
const edge=fs.readFileSync('supabase/functions/google-workspace/index.ts','utf8');
const settings=fs.readFileSync('app/(tabs)/me.tsx','utf8');
test('Google settings backup uses only the private appDataFolder scope',()=>{assert.match(workspace,/https:\/\/www\.googleapis\.com\/auth\/drive\.appdata/);assert.match(edge,/'appDataFolder' in parents/);assert.doesNotMatch(edge,/drive\.file|drive\.readonly/);});
test('settings backup allowlist excludes activity data, diagnostics and API keys',()=>{assert.match(backup,/flowos-language-v1/);assert.match(backup,/flowos-widget-appearance-v1:/);assert.match(backup,/flowos-ai-settings-v1/);assert.doesNotMatch(backup,/flowos-store-v2|flowos-diagnostics|flowos-ai-provider-key-v1/);assert.match(backup,/normalizeFlowOSAISettings\(JSON\.parse/);assert.match(backup,/FLOWOS_AI_SETTINGS_KEY/);assert.doesNotMatch(backup,/flowos-ai-provider-key-v1/);assert.match(backup,/multiRemove\(allowedKeys\(userId\)\)/);assert.match(backup,/settings\[LANGUAGE_KEY\]='it'/);});
test('backup is scoped to the same FlowOS account and validates all restored keys',()=>{assert.match(backup,/raw\.userId!==userId/);assert.match(backup,/allowed\.has\(key\)/);assert.match(edge,/backup\.userId!==userId/);});
test('settings screen offers backup, restore and factory defaults',()=>{assert.match(settings,/Salva backup su Google Drive/);assert.match(settings,/Ripristina configurazione da Google Drive/);assert.match(settings,/Ripristina impostazioni predefinite/);assert.match(settings,/Aggiorna autorizzazioni Google/);});
