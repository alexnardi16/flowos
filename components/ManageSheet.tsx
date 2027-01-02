import { FeedbackPressable as Pressable } from '@/components/FeedbackPressable';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Modal, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import DateTimePicker from '@expo/ui/community/datetime-picker';
import { Button, Card, SectionTitle, palette, showAlert, showConfirm, getTypeScale, useAppDensity } from '@/components/ui';
import { friendlyCalendarName, getGoogleWorkspaceStatus, type GoogleCalendar, type GoogleTaskList } from '@/lib/googleWorkspace';
import { formatReminderOffsetLabel } from '@/lib/customReminders';
import { useFlowStore } from '@/lib/store';
import { requestComplete } from '@/lib/completePrompt';
import { buildRecurrenceOccurrences } from '@/lib/recurrence';
import { createUuid } from '@/lib/uuid';
import type { Commitment, CommitmentKind, ReminderOffset, RecurrenceFrequency } from '@/types';
import { localeForLanguage, t, useLanguage } from '@/lib/i18n';
import { formatDurationPreview } from '@/lib/durationPreview';
import { formatRecurrenceSummary } from '@/lib/recurrenceSummary';
import { parseActivityTitle, formatActivityTitle, type ActivityMarkers } from '@/lib/activityMarkers';
import { generateFlowOSAIText, loadFlowOSAISettings, hasFlowOSAIAPIKey } from '@/lib/flowosAI';
import { searchGmailConversation, requestGoogleGmailReadAccess } from '@/lib/googleWorkspace';
import { buildCommitmentProposalPrompt, getGmailSearchQuery } from '@/lib/activityAI';

type RepeatOption = 'none' | RecurrenceFrequency;
const REPEAT_KEYS: Record<RepeatOption, string> = { none: 'Non ripetere', daily: 'Ogni giorno', weekly: 'Ogni settimana', monthly: 'Ogni mese', yearly: 'Ogni anno' };
const REMINDER_PRESETS = [0, 15, 60, 1440];

function toDateInput(iso?: string, allDay?: boolean): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (allDay) return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function toTimeInput(iso?: string, allDay?: boolean): string {
  if (!iso || allDay) return '00:00';
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
function combine(dateStr: string, timeStr: string, allDay: boolean): string | undefined {
  if (!dateStr) return undefined;
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) return undefined;
  if (allDay) return new Date(Date.UTC(y, m - 1, d, 0, 0)).toISOString();
  const [hh, mm] = timeStr.split(':').map(Number);
  return new Date(y, m - 1, d, hh || 0, mm || 0).toISOString();
}

export function ManageSheet({ item, onClose }: { item: Commitment; onClose: () => void }) { const insets=useSafeAreaInsets(); const { language } = useLanguage(); const {appFontSize}=useAppDensity(); const textScale=getTypeScale(appFontSize);
  const updateCommitment = useFlowStore((state) => state.updateCommitment);
  const addCommitment = useFlowStore((state) => state.addCommitment);
  const commitments = useFlowStore((state) => state.commitments);
  const complete = useFlowStore((state) => state.complete);
  const postpone = useFlowStore((state) => state.postpone);
  const uncomplete = useFlowStore((state) => state.uncomplete);
  const stopRecurrenceSeries = useFlowStore((state) => state.stopRecurrenceSeries);
  const removeOnlyFromFlowOS = useFlowStore((state) => state.removeOnlyFromFlowOS);
  const removeAlsoFromGoogle = useFlowStore((state) => state.removeAlsoFromGoogle);
  const convertCommitmentKind = useFlowStore((state) => state.convertCommitmentKind);
  const removeSeriesFromGoogle = useFlowStore((state) => state.removeSeriesFromGoogle);
  const syncItemToGoogleNow = useFlowStore((state) => state.syncItemToGoogleNow);
  const [calendars, setCalendars] = useState<GoogleCalendar[]>([]);
  const [taskLists, setTaskLists] = useState<GoogleTaskList[]>([]);
  const [calendarId, setCalendarId] = useState<string | undefined>(item.googleCalendarId);
  const [taskListId, setTaskListId] = useState<string | undefined>(item.googleTaskListId);
  const [ownEmail, setOwnEmail] = useState<string | null>(null);
  useEffect(() => {
    void getGoogleWorkspaceStatus().then((status) => {
      const writable = status.calendars.filter((calendar) => calendar.selected && ['owner', 'writer'].includes(calendar.access_role));
      const lists = status.taskLists.filter((list) => list.selected);
      setCalendars(writable); setTaskLists(lists); setOwnEmail(status.connection?.google_email ?? null);
      setCalendarId((current) => current ?? (writable.find((calendar) => calendar.google_calendar_id === item.googleCalendarId) ?? writable.find((calendar) => calendar.is_default) ?? writable[0])?.google_calendar_id);
      setTaskListId((current) => current ?? (lists.find((list) => list.google_task_list_id === item.googleTaskListId) ?? lists.find((list) => list.is_default) ?? lists[0])?.google_task_list_id);
    }).catch(() => undefined);
  }, [item.googleCalendarId, item.googleTaskListId]);

  const [savedBaseline,setSavedBaseline] = useState(item);
  const saveScrollRef=useRef<ScrollView>(null);
  const [saveMessage,setSaveMessage] = useState('');
  const dateField = savedBaseline.scheduledAt ? 'scheduledAt' : 'dueAt';
  const parsedTitle = parseActivityTitle(savedBaseline.title);
  const [title, setTitle] = useState(parsedTitle.title);
  const [markers, setMarkers] = useState<ActivityMarkers>(parsedTitle.markers);
  const [kind, setKind] = useState<CommitmentKind>(item.kind);
  const [allDay, setAllDay] = useState(Boolean(item.allDay));
  const [dateStr, setDateStr] = useState(toDateInput(item[dateField], item.allDay));
  const [timeStr, setTimeStr] = useState(toTimeInput(item[dateField], item.allDay));
  
  const [repeat, setRepeat] = useState<RepeatOption>(item.recurrenceRule?.frequency ?? 'none');
  const [repeatUntil, setRepeatUntil] = useState(item.recurrenceRule?.until ? toDateInput(item.recurrenceRule.until, false) : item.recurrenceSeriesEndAt ? toDateInput(item.recurrenceSeriesEndAt, false) : '');
  const [showDetails, setShowDetails] = useState(Boolean(item.notes || item.location || item.link));
  const [showAdvancedOptions,setShowAdvancedOptions] = useState(false);
  const [days, setDays] = useState(String(Math.floor(item.durationMinutes / 1440)));
  const [hours, setHours] = useState(String(Math.floor((item.durationMinutes % 1440) / 60)));
  const [minutes, setMinutes] = useState(String(item.durationMinutes % 60));
  const initialEnd = new Date(new Date(item[dateField] ?? Date.now()).getTime() + Math.max(1,item.durationMinutes)*60000);
  const [endDate, setEndDate] = useState(allDay ? String(initialEnd.getUTCFullYear())+'-'+String(initialEnd.getUTCMonth()+1).padStart(2,'0')+'-'+String(initialEnd.getUTCDate()).padStart(2,'0') : String(initialEnd.getFullYear())+'-'+String(initialEnd.getMonth()+1).padStart(2,'0')+'-'+String(initialEnd.getDate()).padStart(2,'0'));
  const [endTime, setEndTime] = useState(allDay ? '00:00' : initialEnd.toLocaleTimeString('it-IT',{hour:'2-digit',minute:'2-digit'}));
  const [datePickerTarget, setDatePickerTarget] = useState<'start'|'end'|'recurrence'|null>(null);
  const [priority, setPriority] = useState(String(item.priority ?? ''));
  const [location, setLocation] = useState(item.location ?? '');
  const [notes, setNotes] = useState(item.notes ?? '');
  const [link, setLink] = useState(item.link ?? '');
  const [reminders, setReminders] = useState<ReminderOffset[]>(() => {
    const configured = item.reminders ?? [];
    if (configured.some((reminder) => reminder.minutesBefore === 0)) return configured;
    return [...configured, {
      id: `default-start-${item.id}`,
      minutesBefore: 0,
      createdAt: new Date().toISOString(),
    }].sort((a, b) => a.minutesBefore - b.minutesBefore);
  });
  const [customDays, setCustomDays] = useState('');
  const [customHours, setCustomHours] = useState('');
  const [customMinutes, setCustomMinutes] = useState('');
  const [busy, setBusy] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiProposal, setAiProposal] = useState('');
  const [aiSourceLabel, setAiSourceLabel] = useState('');
  const initialReminderMinutes=[...(savedBaseline.reminders??[]).map(reminder=>reminder.minutesBefore),...((savedBaseline.reminders??[]).some(reminder=>reminder.minutesBefore===0)?[]:[0])].sort((a,b)=>a-b).join(',');
  const currentReminderMinutes=reminders.map(reminder=>reminder.minutesBefore).sort((a,b)=>a-b).join(',');
  const initialReminderDetails=[...(savedBaseline.reminders??[]),...((savedBaseline.reminders??[]).some(reminder=>reminder.minutesBefore===0)?[]:[{id:`default-start-${item.id}`,minutesBefore:0}])].map(({id,minutesBefore,title})=>({id,minutesBefore,title:title??''}));
  const currentReminderDetails=reminders.map(({id,minutesBefore,title})=>({id,minutesBefore,title:title??''}));
  const hasUnsavedChanges=title!==parsedTitle.title||JSON.stringify(markers)!==JSON.stringify(parsedTitle.markers)||kind!==savedBaseline.kind||allDay!==Boolean(savedBaseline.allDay)||dateStr!==toDateInput(savedBaseline[dateField],savedBaseline.allDay)||timeStr!==toTimeInput(savedBaseline[dateField],savedBaseline.allDay)||repeat!==(savedBaseline.recurrenceRule?.frequency??'none')||repeatUntil!==(savedBaseline.recurrenceRule?.until?toDateInput(savedBaseline.recurrenceRule.until,false):savedBaseline.recurrenceSeriesEndAt?toDateInput(savedBaseline.recurrenceSeriesEndAt,false):'')||Number(days)!==Math.floor(savedBaseline.durationMinutes/1440)||Number(hours)!==Math.floor((savedBaseline.durationMinutes%1440)/60)||Number(minutes)!==savedBaseline.durationMinutes%60||priority!==String(savedBaseline.priority??'')||location!==(savedBaseline.location??'')||notes!==(savedBaseline.notes??'')||link!==(savedBaseline.link??'')||(Boolean(savedBaseline.googleCalendarId)&&calendarId!==savedBaseline.googleCalendarId)||(Boolean(savedBaseline.googleTaskListId)&&taskListId!==savedBaseline.googleTaskListId)||currentReminderMinutes!==initialReminderMinutes||JSON.stringify(currentReminderDetails)!==JSON.stringify(initialReminderDetails);
  async function requestClose(){if(hasUnsavedChanges){const message=language==='fr'?'Les modifications non enregistrées seront perdues. Voulez-vous quitter ?':language==='en'?'Unsaved changes will be lost. Do you want to leave?':language==='es'?'Se perderán los cambios no guardados. ¿Quieres salir?':'Le modifiche non salvate andranno perse. Vuoi uscire?';const title=language==='fr'?'Modifications non enregistrées':language==='en'?'Unsaved changes':language==='es'?'Cambios sin guardar':'Modifiche non salvate';const leave=language==='fr'?'Quitter':language==='en'?'Leave':language==='es'?'Salir':'Esci';const confirmed=await showConfirm(title,message,leave);if(!confirmed)return;}onClose();}

  function addReminder(minutesBefore: number) {
    if (reminders.some((r) => r.minutesBefore === minutesBefore)) return;
    setReminders((current) => [...current, { id: `${Date.now()}-${minutesBefore}`, minutesBefore, createdAt: new Date().toISOString() }].sort((a, b) => a.minutesBefore - b.minutesBefore));
  }
  function removeReminder(id: string) {
    setReminders((current) => current.filter((r) => r.id !== id));
  }
  function updateReminderTitle(id: string, value: string) {
    setReminders((current) => current.map((reminder) => reminder.id === id ? { ...reminder, title: value.trim() ? value : undefined } : reminder));
  }

  function setDurationFields(total:number){const safe=Math.max(1,Math.round(total));setDays(String(Math.floor(safe/1440)));setHours(String(Math.floor((safe%1440)/60)));setMinutes(String(safe%60));}
  function setEndFromDuration(total=Math.max(1,(Number(days)||0)*1440+(Number(hours)||0)*60+(Number(minutes)||0)),startIso?:string,utc=allDay){const start=startIso??combine(dateStr,timeStr,utc);if(!start)return;const end=new Date(new Date(start).getTime()+Math.max(1,total)*60000);const y=utc?end.getUTCFullYear():end.getFullYear();const m=(utc?end.getUTCMonth():end.getMonth())+1;const d=utc?end.getUTCDate():end.getDate();const h=utc?end.getUTCHours():end.getHours();const min=utc?end.getUTCMinutes():end.getMinutes();setEndDate(String(y)+'-'+String(m).padStart(2,'0')+'-'+String(d).padStart(2,'0'));setEndTime(String(h).padStart(2,'0')+':'+String(min).padStart(2,'0'));}
  function setDurationInput(field:'days'|'hours'|'minutes',value:string){const clean=value.replace(/\D/g,'');const nd=field==='days'?clean:days;const nh=field==='hours'?clean:hours;const nm=field==='minutes'?clean:minutes;const switchingToTimed=allDay&&field!=='days'&&Number(clean)>0;if(switchingToTimed)setAllDay(false);const effectiveDays=switchingToTimed?'0':nd;if(field==='days')setDays(clean);else if(switchingToTimed)setDays('0');if(field==='hours')setHours(clean);if(field==='minutes')setMinutes(clean);const nextAllDay=allDay&&field==='days';const total=nextAllDay?Math.max(1,Number(nd)||1)*1440:Math.max(1,(Number(effectiveDays)||0)*1440+(Number(nh)||0)*60+(Number(nm)||0));setEndFromDuration(total,nextAllDay?combine(dateStr,timeStr,true):combine(dateStr,timeStr,false),nextAllDay);}
  function toggleAllDay(value:boolean){setAllDay(value);if(value){const count=Math.max(1,Math.ceil((Number(days)||0)*1440+(Number(hours)||0)*60+(Number(minutes)||0))/1440);setDays(String(count));setHours('0');setMinutes('0');setEndFromDuration(count*1440,combine(dateStr,timeStr,true),true);}else{setDurationFields(60);setEndFromDuration(60,combine(dateStr,timeStr,false),false);}}
  function updateStartDate(value:string){setDateStr(value);const start=combine(value,timeStr,allDay);if(start)setEndFromDuration(undefined,start,allDay);}
  function updateStartTime(value:string){const wasAllDay=allDay;setAllDay(false);setTimeStr(value);const start=combine(dateStr,value,false);if(start){if(wasAllDay){setDurationFields(60);setEndFromDuration(60,start,false);}else setEndFromDuration(undefined,start,false);}}
  function updateEndDate(value:string){setEndDate(value);const start=combine(dateStr,timeStr,allDay),end=combine(value,endTime,allDay);if(start&&end)setDurationFields(Math.max(1,Math.round((new Date(end).getTime()-new Date(start).getTime())/60000)));}
  function updateEndTime(value:string){setAllDay(false);setEndTime(value);const start=combine(dateStr,timeStr,false),end=combine(endDate,value,false);if(start&&end)setDurationFields(Math.max(1,Math.round((new Date(end).getTime()-new Date(start).getTime())/60000)));}
  function handleDatePicked(selected:Date){const value=`${selected.getFullYear()}-${String(selected.getMonth()+1).padStart(2,'0')}-${String(selected.getDate()).padStart(2,'0')}`;if(datePickerTarget==='start')updateStartDate(value);else if(datePickerTarget==='end')updateEndDate(value);else if(datePickerTarget==='recurrence')setRepeatUntil(value);setDatePickerTarget(null);}

  async function save() {
    setBusy(true);
    try {
      const kindChanged=kind!==savedBaseline.kind;
      if(kindChanged&&savedBaseline.externalId){
        const confirmed=await showConfirm(t('Cambio del tipo di attività'),t('Per cambiare il tipo, FlowOS eliminerà la vecchia risorsa Google e creerà una nuova risorsa nel servizio corrispondente. L’attività resterà in FlowOS.'),t('Continua'));
        if(!confirmed)return;
      }
      const when = combine(dateStr, timeStr, allDay);
      const durationMinutes = Math.max(1, (Number(days) || 0) * 1440 + (Number(hours) || 0) * 60 + (Number(minutes) || 0));
      if((repeat!=='none'||(!kindChanged&&savedBaseline.googleRecurringEventId))&&(!repeatUntil||!Number.isFinite(new Date(`${repeatUntil}T23:59:59.999`).getTime())||new Date(`${repeatUntil}T23:59:59.999`).getTime()<new Date(when??'').getTime())){showAlert(t('Gestisci'),t('Indica una data di fine della serie uguale o successiva alla data di inizio.'));return;}
      const updated: Commitment = {
        ...savedBaseline,
        title: formatActivityTitle(title.trim() || parsedTitle.title, markers),
        kind,
        status:kindChanged&&savedBaseline.status!=='done'?(kind==='event'?'scheduled':'active'):savedBaseline.status,
        fixed:kind==='event',
        priority: kind === 'task' && priority.trim() ? Math.max(1, Number(priority)) : undefined,
        allDay,
        durationMinutes,
        location: location.trim() || undefined,
        notes: notes.trim() || undefined,
        link: link.trim() || undefined,
        reminders: reminders.length ? reminders : undefined,
        recurrenceRule: repeat !== 'none' ? { frequency: repeat, interval: savedBaseline.recurrenceRule?.frequency === repeat ? savedBaseline.recurrenceRule.interval ?? 1 : 1, until: new Date(`${repeatUntil}T23:59:59.999`).toISOString() } : undefined,
        recurrenceSeriesId: repeat !== 'none' ? savedBaseline.recurrenceSeriesId : undefined,
        recurrenceSeriesEndAt: (repeat !== 'none' || (!kindChanged&&savedBaseline.googleRecurringEventId)) ? new Date(`${repeatUntil}T23:59:59.999`).toISOString() : undefined,
        googleCalendarId: kind === 'event' ? calendarId : undefined,
        googleTaskListId: kind === 'task' ? taskListId : undefined,
        externalId:kindChanged?undefined:savedBaseline.externalId,
        externalEtag:kindChanged?undefined:savedBaseline.externalEtag,
        externalUpdatedAt:kindChanged?undefined:savedBaseline.externalUpdatedAt,
        syncStatus:kindChanged?'pending':savedBaseline.syncStatus,
        syncError:kindChanged?undefined:savedBaseline.syncError,
        resolutionPending:kindChanged?false:savedBaseline.resolutionPending,
        googleRecurringEventId:kindChanged?undefined:savedBaseline.googleRecurringEventId,
        googleEventType:kindChanged?undefined:savedBaseline.googleEventType,
        scheduledAt: kind === 'event' ? when : undefined,
        dueAt: kind !== 'event' ? when : undefined,
      };
      if(!kindChanged&&repeat==='none'&&(savedBaseline.recurrenceRule||savedBaseline.recurrenceSeriesId))await stopRecurrenceSeries(savedBaseline.id);
      if(kindChanged)await convertCommitmentKind(updated);else await updateCommitment(updated);
      if(kind==='task'&&updated.recurrenceRule){
        const occurrences=buildRecurrenceOccurrences(updated,createUuid);
        const seriesId=updated.recurrenceSeriesId??updated.id;
        const existingDates=new Set(commitments.filter(candidate=>(candidate.recurrenceSeriesId??(candidate.recurrenceRule?candidate.id:undefined))===seriesId).map(candidate=>candidate.dueAt??candidate.scheduledAt));
        for(const occurrence of occurrences.slice(1))if(!existingDates.has(occurrence.dueAt??occurrence.scheduledAt))await addCommitment(occurrence);
      }
      setSavedBaseline(updated);
      setSaveMessage(t('Modifiche salvate. Sincronizzazione Google in sospeso.'));
      requestAnimationFrame(()=>saveScrollRef.current?.scrollTo({y:0,animated:true}));
      try { await syncItemToGoogleNow(updated.id); setSaveMessage(t('Modifiche salvate e sincronizzate con Google.')); }
      catch { setSaveMessage(t('Modifiche salvate. Sincronizzazione Google in sospeso.')); }
    } catch (error) {
      showAlert(t('Gestisci'), error instanceof Error ? error.message : t('Salvataggio non riuscito.'));
    } finally {
      setBusy(false);
    }
  }

  async function postponeOneDay() {
    setBusy(true);
    try { await postpone(item.id); onClose(); }
    catch (error) { showAlert(t('Gestisci'), error instanceof Error ? error.message : t('Operazione non riuscita.')); }
    finally { setBusy(false); }
  }

  async function undoCompletion() {
    setBusy(true);
    try { await uncomplete(item.id); onClose(); }
    catch (error) { showAlert(t('Gestisci'), error instanceof Error ? error.message : t('Operazione non riuscita.')); }
    finally { setBusy(false); }
  }

  async function removeLocal() {
    setBusy(true);
    try { await removeOnlyFromFlowOS(item.id); onClose(); }
    catch (error) { showAlert(t('Gestisci'), error instanceof Error ? error.message : t('Eliminazione non riuscita.')); }
    finally { setBusy(false); }
  }
  async function removeGoogle() {
    const ok = await showConfirm('Eliminare definitivamente da Google?', `"${item.title}" verrà eliminato da Google ${item.kind === 'event' ? 'Calendar' : 'Tasks'} e da FlowOS. Questa occorrenza soltanto. Questa operazione non può essere annullata.`, 'Elimina definitivamente');
    if (!ok) return;
    setBusy(true);
    try { await removeAlsoFromGoogle(item.id); onClose(); }
    catch (error) { showAlert(t('Gestisci'), error instanceof Error ? error.message : t('Eliminazione non riuscita.')); }
    finally { setBusy(false); }
  }
  async function removeSeries() {
    const ok = await showConfirm('Eliminare tutta la serie ricorrente?', `"${item.title}" e TUTTE le altre occorrenze verranno eliminate da Google e da FlowOS. Questa operazione non può essere annullata.`, t('Elimina tutta la serie'));
    if (!ok) return;
    setBusy(true);
    try { await removeSeriesFromGoogle(item.id); onClose(); }
    catch (error) { showAlert(t('Gestisci'), error instanceof Error ? error.message : t('Eliminazione non riuscita.')); }
    finally { setBusy(false); }
  }
  async function syncNow() {
    setBusy(true);
    try { await syncItemToGoogleNow(item.id); showAlert(t('Gestisci'), t('Sincronizzazione con Google avviata.')); }
    catch (error) { showAlert(t('Gestisci'), error instanceof Error ? error.message : t('Sincronizzazione non riuscita.')); }
    finally { setBusy(false); }
  }

  const previewDurationMinutes=Math.max(1,(Number(days)||0)*1440+(Number(hours)||0)*60+(Number(minutes)||0));
  const isFlowOSOnly = !savedBaseline.externalId;
  async function proposeWithAI() {
    if (aiBusy) return;
    setAiBusy(true);
    setAiProposal('');
    setAiSourceLabel('');
    try {
      const settings = await loadFlowOSAISettings();
      if (!settings.enabled) throw new Error(language==='fr'?'Active FlowOS AI dans les paramètres.':language==='en'?'Enable FlowOS AI in Settings.':language==='es'?'Activa FlowOS AI en Ajustes.':'Attiva FlowOS AI nelle Impostazioni.');
      if (!await hasFlowOSAIAPIKey(settings.provider)) throw new Error(language==='fr'?'Configure d’abord la clé API du fournisseur AI.':language==='en'?'Configure the AI provider API key first.':language==='es'?'Configura primero la clave API del proveedor AI.':'Configura prima la API key del provider AI.');
      const gmailQuery = kind === 'task' ? getGmailSearchQuery(title.trim() || item.title, language) : null;
      let gmailConversation: { threads: Array<{id:string;subject:string;messages:Array<{from:string;to:string;date:string;body:string}>}> } | null = null;
      if (gmailQuery) {
        const consentMessage = language==='fr'
          ? 'FlowOS recherchera une conversation Gmail liée à cette tâche. Le titre, les détails de l’activité et les messages Gmail trouvés seront transmis au fournisseur AI sélectionné pour préparer une réponse. Aucun message ne sera envoyé.'
          : language==='en'
          ? 'FlowOS will search Gmail for a conversation related to this task. The task title, activity details and matching Gmail messages will be sent to your selected AI provider to draft a reply. Nothing will be sent.'
          : language==='es'
          ? 'FlowOS buscará en Gmail una conversación relacionada con esta tarea. El título, los detalles de la actividad y los mensajes de Gmail encontrados se enviarán al proveedor AI seleccionado para preparar una respuesta. No se enviará ningún mensaje.'
          : 'FlowOS cercherà in Gmail una conversazione relativa a questa task. Il titolo, i dettagli dell’attività e i messaggi Gmail trovati saranno inviati al provider AI selezionato per preparare una risposta. Nessun messaggio verrà inviato.';
        if (!await showConfirm(language==='fr'?'Autoriser la proposition AI':language==='en'?'Allow AI suggestion':language==='es'?'Autorizar propuesta AI':'Autorizza proposta AI', consentMessage, language==='fr'?'Continuer':language==='en'?'Continue':language==='es'?'Continuar':'Continua')) return;
        try {
          gmailConversation = await searchGmailConversation(gmailQuery);
          setAiSourceLabel(gmailConversation.threads.length
            ? (language==='fr'?'Conversation Gmail utilisée':language==='en'?'Gmail conversation used':language==='es'?'Conversación de Gmail utilizada':'Conversazione Gmail utilizzata')
            : (language==='fr'?'Aucune conversation Gmail trouvée':language==='en'?'No Gmail conversation found':language==='es'?'No se encontró ninguna conversación de Gmail':'Nessuna conversazione Gmail trovata'));
        } catch (gmailError) {
          const message = gmailError instanceof Error ? gmailError.message : String(gmailError);
          if (/GMAIL_PERMISSION_REQUIRED|Gmail.*autorisé|Gmail.*permission/i.test(message)) {
            const ask = await showConfirm(language==='fr'?'Accès Gmail nécessaire':language==='en'?'Gmail access required':language==='es'?'Se necesita acceso a Gmail':'Accesso a Gmail necessario', message, language==='fr'?'Autoriser Gmail':language==='en'?'Authorize Gmail':language==='es'?'Autorizar Gmail':'Autorizza Gmail');
            if (ask) await requestGoogleGmailReadAccess();
            return;
          }
          throw gmailError;
        }
      } else {
        const consentMessage = language==='fr'
          ? 'Le titre, la date et les détails de cette activité seront transmis au fournisseur AI sélectionné pour préparer une proposition. Aucune action ne sera exécutée automatiquement.'
          : language==='en'
          ? 'The title, date and details of this activity will be sent to your selected AI provider to prepare a suggestion. No action will be performed automatically.'
          : language==='es'
          ? 'El título, la fecha y los detalles de esta actividad se enviarán al proveedor AI seleccionado para preparar una propuesta. No se realizará ninguna acción automáticamente.'
          : 'Il titolo, la data e i dettagli di questa attività saranno inviati al provider AI selezionato per preparare una proposta. Nessuna azione verrà eseguita automaticamente.';
        if (!await showConfirm(language==='fr'?'Autoriser la proposition AI':language==='en'?'Allow AI suggestion':language==='es'?'Autorizar propuesta AI':'Autorizza proposta AI', consentMessage, language==='fr'?'Continuer':language==='en'?'Continue':language==='es'?'Continuar':'Continua')) return;
      }
      const when = combine(dateStr, timeStr, allDay);
      const prompt = buildCommitmentProposalPrompt({
        item: { ...item, title: title.trim() || item.title, kind, scheduledAt: kind === 'event' ? when : item.scheduledAt, dueAt: kind === 'task' ? when : item.dueAt, location: location.trim() || undefined, notes: notes.trim() || undefined,  link: link.trim() || undefined },
        language,
        gmailConversation,
      });
      const result = await generateFlowOSAIText(prompt, { maxOutputTokens: 700, timeoutMs: 30000 });
      setAiProposal(result.trim());
    } catch (error) {
      showAlert(t('FlowOS AI'), error instanceof Error ? error.message : t('Generazione della proposta non riuscita.'));
    } finally {
      setAiBusy(false);
    }
  }
  async function copyAIProposal() {
    if (!aiProposal) return;
    try {
      await Clipboard.setStringAsync(aiProposal);
      showAlert(t('FlowOS AI'), language==='fr'?'Proposition copiée.':language==='en'?'Suggestion copied.':language==='es'?'Propuesta copiada.':'Proposta copiata.');
    } catch {
      showAlert(t('FlowOS AI'), language==='fr'?'Copie impossible.':language==='en'?'Could not copy.':language==='es'?'No se pudo copiar.':'Copia non riuscita.');
    }
  }

  const destinationName = useMemo(() => {
    if (kind === 'event') { const calendar = calendars.find((entry) => entry.google_calendar_id === calendarId); return calendar ? friendlyCalendarName(calendar.summary, ownEmail, language) : undefined; }
    return taskLists.find((entry) => entry.google_task_list_id === taskListId)?.title;
  }, [kind, calendars, taskLists, calendarId, taskListId, ownEmail, language]);

  return <Modal visible animationType="slide" onRequestClose={()=>{void requestClose();}}>
    <View style={styles.modalRoot}><ScrollView ref={saveScrollRef} showsVerticalScrollIndicator persistentScrollbar keyboardShouldPersistTaps="handled" contentContainerStyle={styles.wrap}>
      <View style={styles.manageHeader}><Text style={[styles.title,{fontSize:textScale.screenTitle,lineHeight:Math.round(textScale.screenTitle*1.25)}]}>{t('Gestisci')}</Text><View style={styles.headerActions}>{item.status!=='done' ? <Pressable disabled={busy} onPress={() => requestComplete(savedBaseline,(id,scope)=>complete(id,scope).then(()=>onClose()))} style={styles.postponeButton}><Text style={styles.postponeButtonText}>{t('Completa')}</Text></Pressable> : <Pressable disabled={busy} onPress={() => void undoCompletion()} style={styles.postponeButton}><Text style={styles.postponeButtonText}>{t('Annulla Completamento')}</Text></Pressable>}{item.status!=='done' ? <Pressable disabled={busy} onPress={() => void postponeOneDay()} style={styles.postponeButton}><Text style={styles.postponeButtonText}>{t('Rimanda di 1 giorno')}</Text></Pressable> : null}</View></View>{saveMessage?<Card><Text style={styles.saveMessage}>{saveMessage}</Text></Card>:null}
      <SectionTitle title={t('1. Tipo')} subtitle={t('Evento per un appuntamento fisso; task per un’attività.')}/>
      <View style={styles.kindRow}>{(['task','event'] as const).map((value) => <Pressable key={value} onPress={() => { if (value !== kind) setKind(value); }} style={[styles.kindCard, kind === value && styles.kindCardActive]}><Text style={[styles.kindTitle, kind === value && styles.kindTitleActive]}>{value === 'event' ? t('Evento') : t('Task')}</Text><Text style={[styles.kindHelp, kind === value && styles.kindTitleActive]}>{value === 'event' ? t('Occupa uno spazio nel calendario') : t('Richiede un’azione')}</Text></Pressable>)}</View>

      <SectionTitle title={t('2. Destinazione Google')} subtitle={kind === 'event' ? t('Scegli il calendario prima di inserire i dettagli.') : t('Scegli la lista Google Tasks prima di inserire i dettagli.')}/>
      <Card><Text style={styles.destination}>{t('Destinazione')}: <Text style={styles.destinationStrong}>{destinationName ?? t('nessuna disponibile')}</Text></Text>
        <View style={styles.rowWrap}>{kind === 'event' ? calendars.map((entry) => <Choice key={entry.id} label={friendlyCalendarName(entry.summary, ownEmail, language)} active={entry.google_calendar_id === calendarId} onPress={() => setCalendarId(entry.google_calendar_id)}/>) : taskLists.map((entry) => <Choice key={entry.id} label={entry.title} active={entry.google_task_list_id === taskListId} onPress={() => setTaskListId(entry.google_task_list_id)}/>)}</View>
        {!destinationName ? <Text style={styles.help}>{t('Configura almeno una destinazione scrivibile nella sezione Io.')}</Text> : null}
      </Card>

      <SectionTitle title={t('3. Informazioni essenziali')}/><Card>
        <Field autoGrow required label={t('Titolo')} value={title} onChangeText={setTitle} placeholder={kind === 'event' ? t('Es. Visita pediatrica') : t('Es. Preparare il budget')}/>
        <Pressable accessibilityRole="button" accessibilityState={{expanded:showAdvancedOptions}} onPress={()=>setShowAdvancedOptions(value=>!value)} style={styles.detailsToggle}><Text style={styles.detailsToggleText}>{showAdvancedOptions?t('Nascondi opzioni avanzate'):t('Mostra opzioni avanzate')}</Text><Text style={styles.chevron}>{showAdvancedOptions?'−':'+'}</Text></Pressable>
        {showAdvancedOptions ? <>
        <View style={styles.rowBetween}><Text style={[styles.fieldLabel,{fontSize:textScale.label}]}>{t('Giornata intera')}</Text><Switch value={allDay} onValueChange={toggleAllDay}/></View>
        <View style={styles.inline}><View style={[styles.flex, styles.field]}><Text numberOfLines={1} style={[styles.fieldLabelFixed,{fontSize:textScale.label}]}>{t('Data di inizio')}<Text style={styles.required}> *</Text></Text><Pressable onPress={() => setDatePickerTarget('start')} style={styles.dateButton}><Text style={styles.dateButtonText}>{dateStr}</Text></Pressable></View><View style={styles.flex}><Field fixedLabel singleLineLabel required label={t('Orario di inizio')} value={timeStr} onChangeText={updateStartTime} placeholder="HH:MM"/></View></View>
        <View style={styles.inline}><View style={[styles.flex, styles.field]}><Text style={[styles.fieldLabelFixed,{fontSize:textScale.label}]}>{t('Data di fine')}<Text style={styles.required}> *</Text></Text><Pressable onPress={() => setDatePickerTarget('end')} style={styles.dateButton}><Text style={styles.dateButtonText}>{endDate}</Text></Pressable></View><View style={styles.flex}><Field fixedLabel singleLineLabel required label={t('Orario di fine')} value={endTime} onChangeText={updateEndTime} placeholder="HH:MM"/></View></View>
        <Text style={[styles.fieldLabel,{fontSize:textScale.label}]}>{t('Durata')}<Text style={styles.required}> *</Text></Text><View style={styles.inline}><View style={styles.flex}><Field label={t('giorni')} value={days} onChangeText={(value) => setDurationInput('days',value)} keyboardType="number-pad" placeholder="0"/></View><View style={styles.flex}><Field label={t('ore')} value={hours} onChangeText={(value) => setDurationInput('hours',value)} keyboardType="number-pad" placeholder="0"/></View><View style={styles.flex}><Field label={t('minuti')} value={minutes} onChangeText={(value) => setDurationInput('minutes',value)} keyboardType="number-pad" placeholder="0"/></View></View>
        <Text style={[styles.fieldLabel,styles.fieldLabelSpaced,{fontSize:textScale.label}]}>{t('Caratteristiche')}</Text>
        <View style={styles.rowWrap}>
          <Choice label={t('👤 Da solo')} active={markers.people==='solo'} onPress={()=>setMarkers(v=>({...v,people:v.people==='solo'?null:'solo'}))}/>
          <Choice label={t('👥 Con altre persone')} active={markers.people==='together'} onPress={()=>setMarkers(v=>({...v,people:v.people==='together'?null:'together'}))}/>
        </View>
        <View style={styles.rowWrap}>
          <Choice label={t('🏠 A casa')} active={markers.place==='home'} onPress={()=>setMarkers(v=>({...v,place:v.place==='home'?null:'home'}))}/>
          <Choice label={t('🏢 Al lavoro')} active={markers.place==='work'} onPress={()=>setMarkers(v=>({...v,place:v.place==='work'?null:'work'}))}/>
          <Choice label={t('🚆 Sui mezzi')} active={markers.place==='transport'} onPress={()=>setMarkers(v=>({...v,place:v.place==='transport'?null:'transport'}))}/>
          <Choice label={t('🌍 Ovunque')} active={markers.place==='anywhere'} onPress={()=>setMarkers(v=>({...v,place:v.place==='anywhere'?null:'anywhere'}))}/>
        </View>
        <View style={styles.timeChoices}>
          <Choice compact label={`🌅 ${t('Mattina')}`} active={markers.timeOfDay==='morning'} onPress={()=>setMarkers(v=>({...v,timeOfDay:v.timeOfDay==='morning'?null:'morning'}))}/>
          <Choice compact label={`☀️ ${t('Pomeriggio')}`} active={markers.timeOfDay==='afternoon'} onPress={()=>setMarkers(v=>({...v,timeOfDay:v.timeOfDay==='afternoon'?null:'afternoon'}))}/>
          <Choice compact label={`🌇 ${t('Sera')}`} active={markers.timeOfDay==='evening'} onPress={()=>setMarkers(v=>({...v,timeOfDay:v.timeOfDay==='evening'?null:'evening'}))}/>
          <Choice compact label={`🌙 ${t('Notte')}`} active={markers.timeOfDay==='night'} onPress={()=>setMarkers(v=>({...v,timeOfDay:v.timeOfDay==='night'?null:'night'}))}/>
        </View>
        <View style={styles.rowWrap}>
          <Choice label={`⚡ ${t('Breve')}`} active={markers.duration==='short'} onPress={()=>setMarkers(v=>({...v,duration:v.duration==='short'?null:'short'}))}/>
          <Choice label={`🕒 ${t('Media')}`} active={markers.duration==='medium'} onPress={()=>setMarkers(v=>({...v,duration:v.duration==='medium'?null:'medium'}))}/>
          <Choice label={`⏳ ${t('Lunga')}`} active={markers.duration==='long'} onPress={()=>setMarkers(v=>({...v,duration:v.duration==='long'?null:'long'}))}/>
        </View>
        <View style={styles.rowWrap}>
          <Choice label={t('💻 Online')} active={markers.online} onPress={()=>setMarkers(v=>({...v,online:!v.online,travel:false}))}/>
          <Choice label={t('🚗 Richiede spostamento')} active={markers.travel} onPress={()=>setMarkers(v=>({...v,travel:!v.travel,online:false}))}/>
        </View>
        {kind === 'task' ? <><Text style={[styles.fieldLabel, styles.fieldLabelSpaced]}>{t('Priorità')}</Text><Field label={t('Ordine di esecuzione')} value={priority} onChangeText={(value) => setPriority(value.replace(/\D/g,''))} keyboardType="number-pad" placeholder={t('Facoltativa')}/><Text style={styles.help}>{t('priority-order-help')}</Text></> : null}
        <Text style={[styles.fieldLabel, styles.fieldLabelSpaced]}>{t('Ripeti')}{kind === 'task' ? ' (' + t('Ripetizione task gestita da FlowOS: Google Tasks non supporta la ricorrenza.') + ')' : ''}</Text><View style={styles.choices}>{(['none','daily','weekly','monthly','yearly'] as const).map((option) => <Choice key={option} label={t(REPEAT_KEYS[option])} active={repeat === option} onPress={() => setRepeat(option)}/>)}</View>{repeat!=='none'||item.googleRecurringEventId||item.recurrenceSeriesId?<View style={styles.field}><Text style={[styles.fieldLabelFixed,{fontSize:textScale.label}]}>{t('Fine della serie')} *</Text><Pressable onPress={()=>setDatePickerTarget('recurrence')} style={styles.dateButton}><Text style={styles.dateButtonText}>{repeatUntil||t('Seleziona una data')}</Text></Pressable>{repeat!=='none'&&repeatUntil?<Text style={styles.help}>{formatRecurrenceSummary(repeat,dateStr,repeatUntil,language)}</Text>:null}<Text style={styles.help}>{t('Tutte le occorrenze fino a questa data saranno create e mostrate.')}</Text></View>:null}
        <Text style={[styles.fieldLabel, styles.fieldLabelSpaced]}>{t('Notifiche promemoria')}</Text>{reminders.length ? <View style={styles.remindersList}>{reminders.map((reminder) => <View key={reminder.id} style={styles.reminderChip}><Text style={styles.reminderChipText}>{formatReminderOffsetLabel(reminder.minutesBefore, language)}</Text><TextInput value={reminder.title??''} onChangeText={value=>updateReminderTitle(reminder.id,value)} placeholder={`${t('Titolo')} (${t('Facoltativa').toLowerCase()})`} placeholderTextColor="#979DAE" style={styles.reminderTitleInput}/><Pressable onPress={() => removeReminder(reminder.id)}><Text style={styles.reminderRemove}>✕</Text></Pressable></View>)}</View> : null}
        <View style={styles.choices}>{REMINDER_PRESETS.map((offset) => <Choice key={offset} label={formatReminderOffsetLabel(offset, language)} active={reminders.some(reminder=>reminder.minutesBefore===offset)} onPress={() => addReminder(offset)}/>)}</View>
        <View style={styles.inline}><View style={styles.flex}><Field fixedLabel label={t('giorni prima').replace(/\s+/, '\n')} value={customDays} onChangeText={(value) => setCustomDays(value.replace(/\D/g,''))} keyboardType="number-pad" placeholder="0"/></View><View style={styles.flex}><Field fixedLabel label={t('ore prima').replace(/\s+/, '\n')} value={customHours} onChangeText={(value) => setCustomHours(value.replace(/\D/g,''))} keyboardType="number-pad" placeholder="0"/></View><View style={styles.flex}><Field fixedLabel label={t('minuti prima').replace(/\s+/, '\n')} value={customMinutes} onChangeText={(value) => setCustomMinutes(value.replace(/\D/g,''))} keyboardType="number-pad" placeholder="0"/></View><Pressable onPress={() => { const offset = (Number(customDays)||0)*1440+(Number(customHours)||0)*60+(Number(customMinutes)||0); if(customDays !== '' || customHours !== '' || customMinutes !== '') { addReminder(offset); setCustomDays(''); setCustomHours(''); setCustomMinutes(''); } }} style={styles.addReminderButton}><Text style={styles.addReminderButtonText}>{t('Aggiungi')}</Text></Pressable></View>
        </> : null}
      </Card>
      <Pressable onPress={() => setShowDetails((value) => !value)} style={styles.detailsToggle}><Text style={styles.detailsToggleText}>{showDetails ? t('Nascondi note, luogo e link') : t('Mostra note, luogo e link')}</Text><Text style={styles.chevron}>{showDetails ? '−' : '+'}</Text></Pressable>{showDetails ? <Card><Field label={t('Note')} value={notes} onChangeText={setNotes} multiline placeholder={t('Dettagli utili per te')}/><Field label={t('Luogo')} value={location} onChangeText={setLocation} placeholder={t('Indirizzo o luogo')}/><Field label={t('Link')} value={link} onChangeText={setLink} keyboardType="url" autoCapitalize="none" placeholder="https://…"/></Card> : null}

      <Card style={styles.aiCard}>
        <View style={styles.aiHeader}><Text style={styles.aiTitle}>{language==='fr'?'Proposition AI':language==='en'?'AI suggestion':language==='es'?'Propuesta AI':'Proposta con AI'}</Text><Text style={styles.aiHint}>{language==='fr'?'Prépare une action concrète à partir de cette activité.':language==='en'?'Prepare a concrete next step based on this activity.':language==='es'?'Prepara una acción concreta a partir de esta actividad.':'Prepara un’azione concreta a partire da questa attività.'}</Text></View>
        <Button label={language==='fr'?'Générer une proposition':language==='en'?'Generate suggestion':language==='es'?'Generar propuesta':'Genera proposta'} onPress={()=>void proposeWithAI()} loading={aiBusy} disabled={aiBusy||busy}/>
        {aiSourceLabel ? <Text style={styles.aiHint}>{aiSourceLabel}</Text> : null}
        {aiProposal ? <><View style={styles.aiProposalBox}><Text selectable style={styles.aiProposalText}>{aiProposal}</Text></View><Button secondary label={language==='fr'?'Copier la proposition':language==='en'?'Copy suggestion':language==='es'?'Copiar propuesta':'Copia proposta'} onPress={()=>void copyAIProposal()}/></> : null}
      </Card>
      <Card style={styles.preview}><View style={styles.previewRow}><Text style={styles.previewTitle}>{formatActivityTitle(title.trim()||parsedTitle.title,markers)||t('Titolo')}</Text><Text style={styles.previewDestination}>{destinationName??t('nessuna disponibile')}</Text></View><Text style={styles.previewMeta}>{dateStr}{allDay?' · '+t('Tutto il giorno'):' · '+timeStr+' · '+formatDurationPreview(previewDurationMinutes,language)}</Text></Card>
      {isFlowOSOnly ? <View style={styles.section}><Text style={styles.sectionTitle}>{t('Solo su FlowOS')}</Text><Text style={styles.help}>{t('Questo elemento non è mai stato sincronizzato con Google.')}</Text><Button secondary label={t('Sincronizza con Google')} onPress={() => void syncNow()} disabled={busy}/></View> : null}

      <View style={styles.section}><Text style={styles.sectionTitle}>{t('Elimina')}</Text>
        <Pressable disabled={busy} onPress={() => void removeLocal()} style={styles.localDelete}><Text style={styles.localDeleteText}>{t('Elimina da FlowOS')}</Text></Pressable>
        {item.externalId ? <Pressable disabled={busy} onPress={() => void removeGoogle()} style={styles.googleDelete}><Text style={styles.googleDeleteText}>{t('Elimina da FlowOS e Google')}</Text></Pressable> : null}
        {item.googleRecurringEventId ? <Pressable disabled={busy} onPress={() => void removeSeries()} style={styles.googleDelete}><Text style={styles.googleDeleteText}>{t('Elimina tutta la serie')}</Text></Pressable> : null}
      </View>
      {datePickerTarget ? <DateTimePicker value={new Date(`${datePickerTarget === 'start' ? dateStr : datePickerTarget === 'end' ? endDate : repeatUntil || dateStr}T12:00:00`)} mode="date" presentation="dialog" locale={localeForLanguage(language)} onValueChange={(_, selectedDate) => handleDatePicked(selectedDate)} onDismiss={() => setDatePickerTarget(null)}/> : null}
    </ScrollView><View style={[styles.stickyFooter,{paddingBottom:Math.max(insets.bottom,16)+12}]}><Button secondary label={t('Annulla')} onPress={()=>void requestClose()} disabled={busy}/><Button label={t('Salva modifiche')} onPress={() => void save()} loading={busy} disabled={busy}/></View></View>
  </Modal>}
function Choice({label, active, onPress, compact=false}:{label:string;active:boolean;onPress:()=>void;compact?:boolean}) { return <Pressable onPress={onPress} style={[styles.choice,compact&&styles.timeChoice, active && styles.choiceActive]}><Text numberOfLines={1} adjustsFontSizeToFit style={[styles.choiceText,compact&&styles.timeChoiceText, active && styles.choiceTextActive]}>{label}</Text></Pressable>; }
type FieldProps = {label:string; value:string; onChangeText:(value:string)=>void; required?:boolean; multiline?:boolean; autoGrow?:boolean; placeholder?:string; keyboardType?:'default'|'number-pad'|'url'; autoCapitalize?:'none'|'sentences'; fixedLabel?:boolean; singleLineLabel?:boolean};
function Field({label,value,onChangeText,required,multiline,autoGrow,placeholder,keyboardType,autoCapitalize,fixedLabel,singleLineLabel}:FieldProps) { const [contentHeight,setContentHeight]=useState(48); const {appFontSize}=useAppDensity(); const textScale=getTypeScale(appFontSize); return <View style={styles.field}><Text numberOfLines={singleLineLabel ? 1 : undefined} style={[fixedLabel ? styles.fieldLabelFixed : styles.fieldLabel,{fontSize:textScale.label}]}>{label}{required ? <Text style={styles.required}> *</Text> : null}</Text><TextInput value={value} onChangeText={onChangeText} multiline={Boolean(multiline||autoGrow)} scrollEnabled={autoGrow?false:undefined} onContentSizeChange={autoGrow?event=>setContentHeight(Math.max(48,event.nativeEvent.contentSize.height)):undefined} placeholder={placeholder} placeholderTextColor="#979DAE" keyboardType={keyboardType} autoCapitalize={autoCapitalize} style={[styles.input,{fontSize:textScale.body},multiline&&!autoGrow&&styles.multiline,autoGrow&&{height:contentHeight,minHeight:48,textAlignVertical:'top'}]}/></View>; }

const styles = StyleSheet.create({
  modalRoot:{flex:1,backgroundColor:palette.bg},
  wrap:{padding:20,paddingTop:50,paddingBottom:24,gap:8,backgroundColor:palette.bg},
  stickyFooter:{flexDirection:'row',gap:8,paddingHorizontal:20,paddingTop:12,paddingBottom:12,borderTopWidth:1,borderTopColor:palette.border,backgroundColor:palette.bg},
  preview:{gap:8,backgroundColor:palette.card,marginTop:12},
  aiCard:{gap:9,marginTop:10,borderWidth:1,borderColor:palette.primary},
  aiHeader:{gap:4},
  aiTitle:{fontSize:15,fontWeight:'800',color:palette.primary},
  aiHint:{fontSize:12,lineHeight:17,color:palette.muted},
  aiProposalBox:{borderWidth:1,borderColor:palette.border,borderRadius:12,padding:12,backgroundColor:palette.bg},
  aiProposalText:{fontSize:14,lineHeight:21,color:palette.ink},
  previewRow:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:10},
  previewTitle:{fontSize:16,fontWeight:'700',color:palette.ink,flexShrink:1},
  previewDestination:{fontSize:12,color:palette.muted,flexShrink:1},
  previewMeta:{fontSize:13,color:palette.muted},
  manageHeader:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:12,marginBottom:10,flexWrap:'wrap'},headerActions:{flexDirection:'row',alignItems:'center',gap:6,flexShrink:0},saveMessage:{fontWeight:'700',color:palette.success},
  title:{fontSize:26,fontWeight:'700',color:palette.ink,marginBottom:0,flexShrink:1},
  postponeButton:{backgroundColor:palette.primary,borderRadius:12,paddingHorizontal:13,paddingVertical:10,alignItems:'center',justifyContent:'center'},
  postponeButtonText:{fontSize:13,fontWeight:'700',color:'#FFF'},
  kindRow:{flexDirection:'row',gap:10,marginTop:4},
  kindCard:{flex:1,minWidth:0,borderWidth:1,borderColor:palette.border,borderRadius:16,padding:14,backgroundColor:palette.card,gap:5},
  kindCardActive:{borderColor:palette.primary,backgroundColor:palette.soft},
  kindTitle:{fontSize:15,fontWeight:'700',color:palette.ink},
  kindTitleActive:{color:palette.primary},
  kindHelp:{fontSize:12,color:palette.muted},
  destination:{fontSize:13,color:palette.muted,marginBottom:8},
  destinationStrong:{fontWeight:'700',color:palette.ink},
  field:{marginTop:13},
  fieldLabel:{fontSize:12,fontWeight:'700',color:palette.muted,marginBottom:6},
  fieldLabelFixed:{fontSize:12,fontWeight:'700',color:palette.muted,marginBottom:6,minHeight:26,lineHeight:13},
  fieldLabelSpaced:{marginTop:18},
  required:{color:palette.danger},
  input:{backgroundColor:palette.card,borderWidth:1,borderColor:palette.border,borderRadius:12,padding:12,color:palette.ink,fontSize:15},
  multiline:{minHeight:88,textAlignVertical:'top'},
  dateButton:{backgroundColor:palette.card,borderWidth:1,borderColor:palette.border,borderRadius:12,padding:12,minHeight:48,justifyContent:'center'},
  dateButtonText:{color:palette.ink,fontSize:15},
  inline:{flexDirection:'row',gap:10},
  flex:{flex:1},
  row:{flexDirection:'row',gap:8,marginTop:6,flexWrap:'nowrap'},
  rowWrap:{flexDirection:'row',gap:8,marginTop:8,flexWrap:'wrap'},
  flexField:{flex:1,minWidth:0},
  durationInput:{flex:1},
  durationLabel:{fontSize:11,fontWeight:'700',color:palette.muted,marginBottom:4,marginTop:8},
  rowBetween:{flexDirection:'row',justifyContent:'space-between',alignItems:'center',marginTop:13},
  choices:{flexDirection:'row',flexWrap:'wrap',gap:8,marginTop:12},
  timeChoices:{flexDirection:'row',flexWrap:'nowrap',gap:5,marginTop:8},
  timeChoice:{flex:1,minWidth:0,paddingHorizontal:3,paddingVertical:9,alignItems:'center'},
  timeChoiceText:{fontSize:11},
  choice:{borderRadius:99,paddingHorizontal:12,paddingVertical:9,backgroundColor:palette.soft,borderWidth:1,borderColor:palette.border},
  choiceActive:{backgroundColor:palette.primary,borderColor:palette.primary},
  choiceText:{fontSize:13,fontWeight:'700',color:palette.ink},
  choiceTextActive:{color:'#FFF'},

  section:{marginTop:24,paddingTop:16,borderTopWidth:1,borderTopColor:palette.border,gap:8},
  sectionTitle:{fontSize:14,fontWeight:'700',color:palette.ink},
  help:{fontSize:12,color:palette.muted},
  localDelete:{alignSelf:'flex-start',backgroundColor:palette.soft,borderRadius:12,paddingHorizontal:12,paddingVertical:12,minHeight:44,justifyContent:'center'},
  localDeleteText:{color:palette.danger,fontWeight:'700'},
  googleDelete:{alignSelf:'flex-start',backgroundColor:palette.danger,borderRadius:12,paddingHorizontal:12,paddingVertical:12,minHeight:44,justifyContent:'center'},
  googleDeleteText:{color:'#FFF',fontWeight:'700'},
  remindersList:{flexDirection:'row',flexWrap:'wrap',gap:6,marginTop:6},
  reminderList:{flexDirection:'row',flexWrap:'wrap',gap:6,marginTop:8},
  reminderChip:{flexDirection:'row',alignItems:'center',gap:6,backgroundColor:palette.soft,borderRadius:99,paddingHorizontal:10,paddingVertical:6},
  reminderChipText:{fontSize:12,fontWeight:'700',color:palette.primary},
  reminderTitleInput:{minWidth:120,maxWidth:190,height:34,paddingHorizontal:8,paddingVertical:4,borderRadius:8,backgroundColor:palette.card,color:palette.ink,fontSize:12},
  reminderRemove:{fontSize:12,fontWeight:'700',color:palette.muted},
  addReminderButton:{backgroundColor:palette.soft,borderRadius:12,paddingHorizontal:12,justifyContent:'center'},
  addReminderButtonText:{fontSize:12,fontWeight:'700',color:palette.ink},
  detailsToggle:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',paddingVertical:13},
  detailsToggleText:{fontSize:15,fontWeight:'700',color:palette.primary},
  chevron:{fontSize:24,color:palette.primary},
});