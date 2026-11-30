import { useEffect, useState } from 'react';
import { ActivityIndicator, Linking, StyleSheet, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { Button, Card, ScreenShell, palette, showAlert, showConfirm } from '@/components/ui';
import { useLanguage, t, type Language } from '@/lib/i18n';
import { buildProfessionalMessagePrompt, buildResearchPrompt, type FlowOSAIToolMode } from '@/lib/aiTools';
import { generateFlowOSAIText, loadFlowOSAISettings } from '@/lib/flowosAI';
import { getFlowOSAIProvider, type FlowOSAISettings } from '@/lib/flowosAIConfig';
import { recordDiagnostic } from '@/lib/diagnostics';
type Channel='email'|'linkedin'|'whatsapp';
const LANGUAGES:{id:Language;label:string}[]=[{id:'it',label:'Italiano'},{id:'en',label:'English'},{id:'fr',label:'Français'},{id:'es',label:'Español'}];
const TONES=['Professionale','Famigliare','Amichevole','Comico'] as const;
export default function AIToolsScreen(){
 const {language}=useLanguage();
 const [settings,setSettings]=useState<FlowOSAISettings|null>(null);
 const [mode,setMode]=useState<FlowOSAIToolMode>('research');
 const [query,setQuery]=useState('');
 const [recipient,setRecipient]=useState('');
 const [context,setContext]=useState('');
 const [subject,setSubject]=useState('');
 const [tone,setTone]=useState<(typeof TONES)[number]>('Professionale');
 const [channel,setChannel]=useState<Channel>('email');
 const [messageLanguage,setMessageLanguage]=useState<Language>(language);
 const [result,setResult]=useState('');
 const [generationError,setGenerationError]=useState('');
 const [busy,setBusy]=useState(false);
 useEffect(()=>{let active=true;void loadFlowOSAISettings().then(value=>{if(active)setSettings(value);});return()=>{active=false;};},[]);
 useEffect(()=>{setMessageLanguage(language);},[language]);
 const generate=async()=>{
  if(busy)return;
  if(!settings?.enabled){showAlert(t('Strumenti AI'),t('FlowOS AI deve essere attivata nelle Impostazioni.'));return;}
  let prompt='';
  try{
   prompt=mode==='research'||mode==='products'
    ?buildResearchPrompt(query,'',language,mode==='products')
    :buildProfessionalMessagePrompt({recipient,context,tone,channel,language:messageLanguage,subject:channel==='email'?subject:''});
  }catch(error){showAlert(t('Strumenti AI'),error instanceof Error?error.message:t('Indica almeno una richiesta.'));return;}
  const providerLabel=getFlowOSAIProvider(settings.provider).label;
  const disclosure=mode==='research'||mode==='products'
   ?t('La richiesta sarà inviata direttamente a {{provider}} per essere elaborata dall’AI. La funzione non consulta il web in tempo reale.',{provider:providerLabel})
   :t('Il destinatario e il contesto del messaggio saranno inviati direttamente a {{provider}}.',{provider:providerLabel});
  const confirmed=await showConfirm(t('Confermi invio a {{provider}}?',{provider:providerLabel}),disclosure+' '+t('Non inserire informazioni riservate o dati personali non necessari.'),t('Conferma'));
  if(!confirmed)return;
  setBusy(true);setResult('');setGenerationError('');
  try{const generated=await generateFlowOSAIText(prompt,{maxOutputTokens:mode==='email'?384:1024,timeoutMs:30000});setResult(generated.trim());recordDiagnostic('flowos-ai-tool-generation-success',{mode,provider:settings.provider,model:settings.model});}
  catch(error){const message=error instanceof Error?error.message:t('Generazione AI non riuscita.');setGenerationError(message);recordDiagnostic('flowos-ai-tool-generation-failed',{mode,provider:settings.provider,model:settings.model,message},'error');showAlert(t('Strumenti AI'),message);}
  finally{setBusy(false);}
 };
 const openDraft=async()=>{
  if(!result.trim())return;
  try{
   if(channel==='email'){
    const params=(subject.trim()?'?subject='+encodeURIComponent(subject.trim())+'&':'?')+'body='+encodeURIComponent(result);
    await Linking.openURL('mailto:'+params);
   }else if(channel==='whatsapp'){
    const phone=recipient.replace(/[^0-9]/g,'');
    if(phone.length>=8)await Linking.openURL('https://wa.me/'+phone+'?text='+encodeURIComponent(result));
    else{
     await Clipboard.setStringAsync(result);
     await Linking.openURL('https://wa.me/?text='+encodeURIComponent(result));
     showAlert(t('Strumenti AI'),t('WhatsApp non permette di cercare una chat per nome tramite un collegamento. Il messaggio è copiato: seleziona la chat cercando il destinatario in WhatsApp.'));
    }
   }else{
    await Clipboard.setStringAsync(result);
    await Linking.openURL('https://www.linkedin.com/messaging/');
    showAlert(t('Strumenti AI'),t('Messaggio copiato. Apri la conversazione e incollalo prima di inviarlo.'));
   }
  }catch{showAlert(t('Strumenti AI'),t('Impossibile aprire l’app selezionata.'));}
 };
 const copyResult=async()=>{if(result){await Clipboard.setStringAsync(result);showAlert(t('Strumenti AI'),t('Risultato copiato.'));}};
 const field=(label:string,value:string,onChange:(v:string)=>void,placeholder:string,multiline=false)=><View style={styles.field}><Text style={styles.label}>{label}</Text><TextInput value={value} onChangeText={onChange} placeholder={placeholder} placeholderTextColor={palette.muted} multiline={multiline} textAlignVertical={multiline?'top':'center'} autoCapitalize="sentences" style={[styles.input,multiline&&styles.multiline]}/></View>;
 return <ScreenShell title={t('Strumenti AI')} subtitle={t('Ricerca AI, confronto prodotti e preparazione di comunicazioni.')}>
  <Button secondary label={t('Torna indietro')} onPress={()=>router.back()}/>
  {!settings?.enabled?<Card><Text style={styles.label}>{t('FlowOS AI deve essere attivata nelle Impostazioni.')}</Text><Button label={t('Apri impostazioni')} onPress={()=>router.back()}/></Card>:<>
   <View style={styles.tabs}>{(['research','products','email'] as FlowOSAIToolMode[]).map(item=><Text key={item} onPress={()=>{setMode(item);setResult('');}} style={[styles.tab,mode===item&&styles.tabActive]}>{t(item==='research'?'Ricerca web':item==='products'?'Confronta prodotti':'Email e messaggi')}</Text>)}</View>
   <Card>
    {mode==='research'||mode==='products'?<>
     {field(t(mode==='research'?'Richiesta di ricerca':'Confronta questi prodotti'),query,setQuery,mode==='research'?t('Es. Analizza le prospettive delle batterie allo stato solido'):t('Es. Confronta due prodotti specifici e indica i modelli esatti'),true)}
     <Text style={styles.meta}>{t('La risposta è generata esclusivamente dal modello AI. Non vengono aperti siti web né consultate fonti in tempo reale: verifica autonomamente i dati che possono cambiare, come prezzi e disponibilità.')}</Text>
    </>:<>
     <Text style={styles.label}>{t('Canale')}</Text>
     <View style={styles.tabs}>{(['email','linkedin','whatsapp'] as Channel[]).map(value=><Text key={value} onPress={()=>setChannel(value)} style={[styles.tab,channel===value&&styles.tabActive]}>{t(value==='email'?'Email':value==='linkedin'?'Messaggio LinkedIn':'Messaggio WhatsApp')}</Text>)}</View>
     {field(t('Destinatario'),recipient,setRecipient,t('Es. Nome e cognome oppure ruolo del recruiter'))}
     {field(t('Contesto e informazioni da includere'),context,setContext,t('Spiega liberamente cosa vuoi comunicare, i fatti e i dettagli utili...'),true)}
     {channel==='email'?field(t('Oggetto email'),subject,setSubject,t('Es. Follow-up dopo il colloquio')):null}
     <Text style={styles.label}>{t('Tono')}</Text>
     <View style={styles.tabs}>{TONES.map(value=><Text key={value} onPress={()=>setTone(value)} style={[styles.tab,tone===value&&styles.tabActive]}>{t(value)}</Text>)}</View>
     <Text style={styles.label}>{t('Lingua del messaggio')}</Text>
     <View style={styles.tabs}>{LANGUAGES.map(item=><Text key={item.id} onPress={()=>setMessageLanguage(item.id)} style={[styles.tab,messageLanguage===item.id&&styles.tabActive]}>{item.label}</Text>)}</View>
    </>}
    <Button label={t('Genera con AI')} onPress={()=>void generate()} loading={busy} disabled={busy}/>
   </Card>
   {busy?<Card><View style={styles.busy}><ActivityIndicator color={palette.primary}/><Text style={styles.meta}>{t(mode==='research'||mode==='products'?'Analisi AI in corso…':'Generazione in corso…')}</Text></View></Card>:null}
   {generationError?<Card><Text style={styles.heading}>{t('Errore durante la generazione AI')}</Text><Text selectable style={styles.errorText}>{generationError}</Text><Text style={styles.meta}>{t('Controlla la API key, il modello selezionato e la connessione. Se il problema persiste, riprova più tardi.')}</Text></Card>:null}
   {result?<Card><Text style={styles.heading}>{t('Risultato AI')}</Text><Text selectable style={styles.result}>{result}</Text><Button secondary label={t('Copia risultato')} onPress={()=>void copyResult()}/>{mode==='email'?<Button label={t(channel==='email'?'Apri email':channel==='linkedin'?'Apri LinkedIn':'Apri WhatsApp')} onPress={()=>void openDraft()}/>:null}</Card>:null}
  </>}
 </ScreenShell>;
}
const styles=StyleSheet.create({tabs:{flexDirection:'row',flexWrap:'wrap',gap:7},tab:{overflow:'hidden',borderRadius:10,borderWidth:1,borderColor:palette.border,paddingHorizontal:11,paddingVertical:9,color:palette.ink,fontSize:12,fontWeight:'700'},tabActive:{backgroundColor:palette.soft,borderColor:palette.primary,color:palette.primary},field:{gap:6},label:{fontSize:13,fontWeight:'700',color:palette.ink},input:{borderWidth:1,borderColor:palette.border,borderRadius:11,paddingHorizontal:12,paddingVertical:11,color:palette.ink,backgroundColor:palette.bg,fontSize:14,minHeight:44},multiline:{minHeight:108,paddingTop:12},meta:{fontSize:12,lineHeight:17,color:palette.muted},errorText:{fontSize:13,lineHeight:19,color:palette.danger,fontWeight:'600'},heading:{fontSize:16,fontWeight:'700',color:palette.ink},result:{fontSize:14,lineHeight:21,color:palette.ink},busy:{flexDirection:'row',alignItems:'center',gap:10}});
