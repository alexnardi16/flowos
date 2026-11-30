import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import { FLOWOS_AI_PROVIDERS, FLOWOS_AI_SETTINGS_KEY, normalizeFlowOSAISettings } from './flowosAIConfig';
import { deleteFlowOSAIAPIKey } from './flowosAI';
import { loadGoogleAppDataBackup, saveGoogleAppDataBackup } from './googleWorkspace';

const LANGUAGE_KEY='flowos-language-v1';
const WIDGET_APPEARANCE_PREFIX='flowos-widget-appearance-v1:';
const DAILY_SUMMARY_ENABLED_KEY='flowos:notifications:daily-summary-enabled';
const DAILY_SUMMARY_TIME_KEY='flowos:notifications:daily-summary-time';
const LIST_FILTERS_KEY='flowos-list-filters-v1';
const BACKUP_VERSION=1;
type SettingsBackup={version:number;userId:string;createdAt:string;settings:Record<string,string>};
function allowedKeys(userId:string){return [LANGUAGE_KEY,FLOWOS_AI_SETTINGS_KEY,DAILY_SUMMARY_ENABLED_KEY,DAILY_SUMMARY_TIME_KEY,LIST_FILTERS_KEY,WIDGET_APPEARANCE_PREFIX+userId];}
export async function saveFlowOSSettingsBackupToGoogleDrive(userId:string){if(!userId)throw new Error('Account FlowOS non disponibile.');const keys=allowedKeys(userId),entries=await AsyncStorage.multiGet(keys),settings=Object.fromEntries(entries.filter((entry):entry is [string,string]=>typeof entry[1]==='string'));if(!settings[LANGUAGE_KEY])settings[LANGUAGE_KEY]='it';const backup:SettingsBackup={version:BACKUP_VERSION,userId,createdAt:new Date().toISOString(),settings};await saveGoogleAppDataBackup(backup);return {createdAt:backup.createdAt,settingsCount:Object.keys(settings).length};}
export async function restoreFlowOSSettingsBackupFromGoogleDrive(userId:string){if(!userId)throw new Error('Account FlowOS non disponibile.');const raw=await loadGoogleAppDataBackup() as Partial<SettingsBackup>|null;if(!raw||raw.version!==BACKUP_VERSION||raw.userId!==userId||!raw.settings||typeof raw.settings!=='object'||Array.isArray(raw.settings))throw new Error('Il backup non è valido o non appartiene a questo account FlowOS.');const allowed=new Set(allowedKeys(userId)),entries=Object.entries(raw.settings);if(entries.length>allowed.size||entries.some(([key,value])=>!allowed.has(key)||typeof value!=='string'||value.length>50000))throw new Error('Il backup contiene impostazioni non riconosciute.');const restored=entries.filter(([key])=>key!==FLOWOS_AI_SETTINGS_KEY) as [string,string][];const aiEntry=entries.find(([key])=>key===FLOWOS_AI_SETTINGS_KEY);if(aiEntry){try{const ai=normalizeFlowOSAISettings(JSON.parse(aiEntry[1]));restored.push([FLOWOS_AI_SETTINGS_KEY,JSON.stringify({...ai,enabled:false})]);}catch{throw new Error('Le impostazioni FlowOS AI nel backup non sono valide.');}}await AsyncStorage.multiRemove(allowedKeys(userId));if(restored.length)await AsyncStorage.multiSet(restored);return {createdAt:raw.createdAt??null,restoredKeys:restored.map(([key])=>key)};}
export async function resetFlowOSSettingsToDefaults(userId:string){if(!userId)throw new Error('Account FlowOS non disponibile.');await AsyncStorage.multiRemove(allowedKeys(userId));if(Platform.OS!=='web')await Promise.all(FLOWOS_AI_PROVIDERS.map(provider=>deleteFlowOSAIAPIKey(provider.id).catch(()=>undefined)));return true;}
