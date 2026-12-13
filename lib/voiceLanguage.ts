import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Language } from './i18n';

// The voice parser understands Italian, so recognition defaults to Italian
// regardless of the interface language. The setting is independent and can
// be changed in Settings; it never follows the UI language automatically.
export const VOICE_LANGUAGE_KEY='flowos-voice-language-v1';
export const DEFAULT_VOICE_LANGUAGE:Language='it';

export async function getVoiceLanguage():Promise<Language>{
  try{
    const value=await AsyncStorage.getItem(VOICE_LANGUAGE_KEY);
    if(value==='it'||value==='en'||value==='fr'||value==='es')return value;
  }catch{/* fall through to the default */}
  return DEFAULT_VOICE_LANGUAGE;
}

export async function setVoiceLanguage(value:Language){
  await AsyncStorage.setItem(VOICE_LANGUAGE_KEY,value);
}
