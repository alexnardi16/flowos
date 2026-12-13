import { Platform } from 'react-native';
import { recordDiagnostic } from './diagnostics';
import { parseVoiceCommand, findBestVoiceMatch, type VoiceCommand } from './voiceParser';

export { parseVoiceCommand, findBestVoiceMatch };
export type { VoiceCommand };

export async function listenForVoiceCommand(locale='it-IT'):Promise<string[]>{
  if(Platform.OS==='web'){
    if(typeof window==='undefined')return [];
    const SpeechRecognition=(window as any).SpeechRecognition??(window as any).webkitSpeechRecognition;
    if(!SpeechRecognition)throw new Error('Il riconoscimento vocale non è disponibile su questo dispositivo.');
    const recognition=new SpeechRecognition();
    recognition.lang=locale;recognition.interimResults=false;recognition.maxAlternatives=5;
    return await new Promise<string[]>((resolve,reject)=>{
      let settled=false;
      recognition.onresult=(event:any)=>{if(!settled){settled=true;const alternatives=Array.from(event.results?.[0]??[]).map((alternative:any)=>String(alternative?.transcript??'').trim()).filter(Boolean);resolve(alternatives);}};
      recognition.onerror=(event:any)=>{if(!settled){settled=true;if(event?.error==='aborted'||event?.error==='no-speech')resolve([]);else reject(new Error(`Riconoscimento vocale non riuscito: ${event?.error??'errore sconosciuto'}.`));}};
      recognition.onend=()=>{if(!settled){settled=true;resolve([]);}};
      recognition.start();
    });
  }
  if(Platform.OS!=='android')throw new Error('Il microfono dei comandi vocali è disponibile nell’app Android.');
  const IntentLauncher=await import('expo-intent-launcher');
  recordDiagnostic('voice-command-started',{locale});
  try{
    const result=await IntentLauncher.startActivityAsync('android.speech.action.RECOGNIZE_SPEECH',{extra:{'android.speech.extra.LANGUAGE_MODEL':'free_form','android.speech.extra.LANGUAGE':locale,'android.speech.extra.LANGUAGE_PREFERENCE':locale,'android.speech.extra.MAX_RESULTS':5,'android.speech.extra.PREFER_OFFLINE':false,'android.speech.extra.PROMPT':'Cosa vuoi fare con FlowOS?'}});
    const values=(result.extra as Record<string,unknown>|undefined)?.['android.speech.extra.RESULTS'];
    const alternatives=Array.isArray(values)?values.map(value=>String(value??'').trim()).filter(Boolean):[];
    recordDiagnostic('voice-command-finished',{resultCode:result.resultCode,alternatives:alternatives.length});
    // Android Activity.RESULT_CANCELED (0): the user backed out, stay silent.
    if(result.resultCode===0)return [];
    if(!alternatives.length)throw new Error('Nessun comando riconosciuto. Riprova parlando più vicino al microfono.');
    return alternatives;
  }catch(error){
    if(error instanceof Error&&error.message.startsWith('Nessun comando riconosciuto'))throw error;
    const message=error instanceof Error?error.message:'Errore Android sconosciuto.';
    recordDiagnostic('voice-command-failed',{locale,message},'error');
    throw new Error('Riconoscimento vocale non disponibile. Verifica che Android abbia un servizio di riconoscimento vocale attivo (ad esempio Google) e che sia consentito l’accesso al microfono.');
  }
}
