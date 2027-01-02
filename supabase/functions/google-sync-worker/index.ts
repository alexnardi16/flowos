import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2.57.4";
const URL=Deno.env.get("SUPABASE_URL")!;
const SERVICE=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
async function internalKey(){if(Deno.env.get("FLOWOS_SYNC_INTERNAL_KEY"))return Deno.env.get("FLOWOS_SYNC_INTERNAL_KEY")!;const {data}=await admin.rpc("get_flowos_sync_internal_key");return data??"";}
const admin=createClient(URL,SERVICE,{auth:{persistSession:false}});
const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"Content-Type":"application/json"}});
const now=()=>new Date().toISOString();
function errorMessage(error:unknown){
  if(error instanceof Error)return error.message;
  if(error&&typeof error==='object'){
    const e=error as Record<string,unknown>;
    const parts=[e.message,e.details,e.hint,e.code,e.status].filter(value=>typeof value==='string'||typeof value==='number').map(String);
    if(parts.length)return parts.join(' — ');
    try{return JSON.stringify(error);}
    catch{return 'Unknown error';}
  }
  return String(error??'Unknown error');
}
function isWatchUnsupportedCalendar(calendarId:string){
  return calendarId.includes('#holiday@group.v.calendar.google.com') || calendarId==='addressbook#contacts@group.v.calendar.google.com';
}
async function gfetch(url:string,token:string,init:RequestInit={}){const r=await fetch(url,{...init,headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json",...(init.headers??{})}});const text=await r.text();let data:any=null;try{data=text?JSON.parse(text):null}catch{data=text}if(!r.ok){const e:any=new Error(typeof data==="string"?data:(data?.error?.message??JSON.stringify(data)));e.status=r.status;throw e;}return data;}
async function tokenFor(userId:string,forceRefresh=false){const {data,error}=await admin.schema("private").from("google_oauth_tokens").select("*").eq("user_id",userId).maybeSingle();if(error||!data)throw new Error("Google account is not connected");if(!forceRefresh&&(!data.expires_at||new Date(data.expires_at).getTime()>Date.now()+60000))return data;const clientId=Deno.env.get("GOOGLE_CLIENT_ID")??"";const clientSecret=Deno.env.get("GOOGLE_CLIENT_SECRET")??"";if(!data.refresh_token||!clientId||!clientSecret)throw new Error("Google authorization expired");const r=await fetch("https://oauth2.googleapis.com/token",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({client_id:clientId,client_secret:clientSecret,refresh_token:data.refresh_token,grant_type:"refresh_token"})});const p:any=await r.json();if(!r.ok||!p.access_token)throw new Error("Unable to refresh Google token");const next={...data,access_token:p.access_token,expires_at:new Date(Date.now()+Math.max(60,p.expires_in??3600)*1000).toISOString(),token_type:p.token_type??"Bearer"};await admin.schema("private").from("google_oauth_tokens").update({access_token:next.access_token,expires_at:next.expires_at,token_type:next.token_type,updated_at:now()}).eq("user_id",userId);return next;}
async function gfetchForUser(userId:string,url:string,init:RequestInit={}){let token=(await tokenFor(userId)).access_token;try{return await gfetch(url,token,init);}catch(e:any){if(e?.status!==401)throw e;try{token=(await tokenFor(userId,true)).access_token;}catch(refreshError){const authError:any=new Error("Google authorization expired. Reconnect Google.");authError.code="GOOGLE_AUTH_EXPIRED";authError.cause=refreshError;throw authError;}try{return await gfetch(url,token,init);}catch(retryError:any){if(retryError?.status===401){const authError:any=new Error("Google authorization expired. Reconnect Google.");authError.code="GOOGLE_AUTH_EXPIRED";authError.cause=retryError;throw authError;}throw retryError;}}}
function externalIdentity(row:any){return [row.external_resource_type??"",row.google_calendar_id??row.google_task_list_id??"",row.external_id??""].join("\u001f");}
function preserveTaskDeadlineDate(remoteDue:string|undefined,existingDue:string|undefined){
  if(!remoteDue||!existingDue)return remoteDue??existingDue??null;
  const remote=new Date(remoteDue),existing=new Date(existingDue);
  if(!Number.isFinite(remote.getTime())||!Number.isFinite(existing.getTime()))return remoteDue;
  return new Date(Date.UTC(remote.getUTCFullYear(),remote.getUTCMonth(),remote.getUTCDate(),existing.getUTCHours(),existing.getUTCMinutes(),existing.getUTCSeconds(),existing.getUTCMilliseconds())).toISOString();
}
async function upsertRows(userId:string,rows:any[]){if(!rows.length)return 0;const ids=rows.map(r=>r.external_id).filter(Boolean);const {data:existing,error}=await admin.from("commitments").select("id,external_id,external_resource_type,google_calendar_id,google_task_list_id,updated_at,external_updated_at,last_sync_origin,sync_status,status,kind,ai_metadata,starts_at,deadline_at,duration_minutes").eq("user_id",userId).in("external_id",ids);if(error)throw error;const map=new Map((existing??[]).map((r:any)=>[externalIdentity(r),r]));const prepared=rows.flatMap(row=>{const found:any=map.get(externalIdentity(row));const remoteChangedSinceLastSync=Boolean(found?.external_updated_at&&row.external_updated_at&&new Date(row.external_updated_at).getTime()>new Date(found.external_updated_at).getTime());
if(found?.last_sync_origin==="flowos"&&new Date(found.updated_at)>new Date(row.external_updated_at??0)&&!remoteChangedSinceLastSync)return[];const preserved=found?.kind==="event"&&row.kind==="event"&&(found.status==="done"||found.status==="completed");
const normalizedStatus=preserved?"completed":row.status==="done"?"completed":row.status;
const preserveFlowOsTaskTiming=found?.kind==="task"&&row.kind==="task"&&(found.ai_metadata?.flowosTimedTask===true||found.ai_metadata?.allDay===false);
return[{...row,id:found?.id??crypto.randomUUID(),status:normalizedStatus,deadline_at:preserveFlowOsTaskTiming?preserveTaskDeadlineDate(row.deadline_at,found.deadline_at):row.deadline_at,duration_minutes:preserveFlowOsTaskTiming?found.duration_minutes:row.duration_minutes,ai_metadata:{...(found?.ai_metadata??{}),...(row.ai_metadata??{}),...(preserveFlowOsTaskTiming?{allDay:false,flowosTimedTask:true}:{flowosTimedTask:false})}}];});if(!prepared.length)return 0;const {error:e}=await admin.from("commitments").upsert(prepared,{onConflict:"id"});if(e)throw e;return prepared.length;}
async function eventRows(userId:string,calendarId:string,items:any[]){return items.map(ev=>({user_id:userId,title:ev.summary??"(Senza titolo)",description:ev.description??null,kind:"event",status:"scheduled",starts_at:ev.start?.dateTime??(ev.start?.date?`${ev.start.date}T00:00:00.000Z`:null),deadline_at:null,duration_minutes:ev.start?.dateTime&&ev.end?.dateTime?Math.max(1,Math.round((new Date(ev.end.dateTime).getTime()-new Date(ev.start.dateTime).getTime())/60000)):1440,energy:"medium",context:"Google Calendar",confidence_score:1,external_provider:"google",external_resource_type:"calendar_event",google_calendar_id:calendarId,google_task_list_id:null,external_id:ev.id,external_etag:ev.etag??null,external_updated_at:ev.updated??null,last_sync_origin:"google",sync_status:"synced",sync_error:null,deleted_at:ev.status==="cancelled"?now():null,updated_at:ev.updated??now(),ai_metadata:{fixed:true,googleHtmlLink:ev.htmlLink,allDay:Boolean(ev.start?.date&&!ev.start?.dateTime),googleRecurringEventId:ev.recurringEventId??null,googleEventType:ev.eventType??"default"}}));}
async function syncCalendar(userId:string,calendarId:string){const {data:state}=await admin.schema("private").from("google_calendar_sync_state").select("*").eq("user_id",userId).eq("google_calendar_id",calendarId).maybeSingle();let syncToken=state?.sync_token??null;let pageToken:string|null=null;let changed=0;for(let attempt=0;attempt<2;attempt++){try{do{const p=new URLSearchParams({maxResults:"250",showDeleted:"true",singleEvents:"true"});if(syncToken)p.set("syncToken",syncToken);else{const {data:range}=await admin.from("google_connections").select("sync_range_start,sync_range_end").eq("user_id",userId).maybeSingle();const allPeriod=range?.sync_range_start==="0001-01-01"&&range?.sync_range_end==="9999-12-30";if(!allPeriod){const start=range?.sync_range_start?new Date(range.sync_range_start):new Date(new Date().getFullYear()-1,0,1);const end=range?.sync_range_end?new Date(range.sync_range_end):new Date(new Date().getFullYear()+2,0,1);p.set("timeMin",start.toISOString());p.set("timeMax",end.toISOString());p.set("orderBy","startTime");}}if(pageToken)p.set("pageToken",pageToken);const payload:any=await gfetchForUser(userId,`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events?${p}`);changed+=await upsertRows(userId,await eventRows(userId,calendarId,payload?.items??[]));pageToken=payload?.nextPageToken??null;if(!pageToken&&payload?.nextSyncToken){syncToken=payload.nextSyncToken;}}while(pageToken);await admin.schema("private").from("google_calendar_sync_state").upsert({user_id:userId,google_calendar_id:calendarId,sync_token:syncToken,last_sync_at:now(),updated_at:now()},{onConflict:"user_id,google_calendar_id"});return changed;}catch(e:any){if(e?.status===410&&attempt===0){syncToken=null;pageToken=null;continue;}throw e;}}return changed;}
async function syncTasks(userId:string,listId:string){const {data:state}=await admin.schema("private").from("google_task_sync_state").select("*").eq("user_id",userId).eq("google_task_list_id",listId).maybeSingle();const {data:range}=await admin.from("google_connections").select("sync_range_start,sync_range_end").eq("user_id",userId).maybeSingle();const allPeriod=range?.sync_range_start==="0001-01-01"&&range?.sync_range_end==="9999-12-30";const start=range?.sync_range_start?new Date(range.sync_range_start):new Date(new Date().getFullYear()-3,0,1);const end=range?.sync_range_end?new Date(new Date(range.sync_range_end).getTime()+86400000):new Date(new Date().getFullYear()+4,0,1);const updatedMin=state?.updated_min?new Date(new Date(state.updated_min).getTime()-2000).toISOString():null;let pageToken:string|null=null;let changed=0;let newest=state?.updated_min??null;do{const p=new URLSearchParams({maxResults:"100",showCompleted:"true",showDeleted:"true",showHidden:"true"});if(updatedMin)p.set("updatedMin",updatedMin);if(pageToken)p.set("pageToken",pageToken);const payload:any=await gfetchForUser(userId,"https://tasks.googleapis.com/tasks/v1/lists/"+encodeURIComponent(listId)+"/tasks?"+p);const items=payload?.items??[];const filtered=allPeriod?items:items.filter((t:any)=>!t.due||(new Date(t.due).getTime()>=start.getTime()&&new Date(t.due).getTime()<end.getTime()));const rows=filtered.map((t:any)=>({user_id:userId,title:t.title??"(Senza titolo)",description:t.notes??null,kind:"task",status:t.status==="completed"?"completed":"active",starts_at:null,deadline_at:t.due??null,duration_minutes:1440,energy:"medium",context:"Google Tasks",confidence_score:1,external_provider:"google",external_resource_type:"task",google_calendar_id:null,google_task_list_id:listId,external_id:t.id,external_etag:t.etag??null,external_updated_at:t.updated??null,last_sync_origin:"google",sync_status:"synced",sync_error:null,deleted_at:t.deleted?now():null,updated_at:t.updated??now(),ai_metadata:{googleWebViewLink:t.webViewLink,allDay:true}}));changed+=await upsertRows(userId,rows);for(const t of items)if(t.updated&&(!newest||new Date(t.updated)>new Date(newest)))newest=t.updated;pageToken=payload?.nextPageToken??null;}while(pageToken);await admin.schema("private").from("google_task_sync_state").upsert({user_id:userId,google_task_list_id:listId,updated_min:newest??now(),last_sync_at:now(),updated_at:now()},{onConflict:"user_id,google_task_list_id"});return changed;}
async function ensureCalendarWatches(userId:string){
  const token=(await tokenFor(userId)).access_token;
  const {data:calendars}=await admin.from("google_calendars").select("google_calendar_id").eq("user_id",userId).eq("selected",true).is("deleted_at",null);
  const watchableCalendars=(calendars??[]).filter((calendar:any)=>!isWatchUnsupportedCalendar(String(calendar.google_calendar_id??"")));
  const webhook=`${URL}/functions/v1/google-push-webhook`;
  for(const calendar of watchableCalendars){
    const {data:state}=await admin.schema("private").from("google_calendar_sync_state").select("*").eq("user_id",userId).eq("google_calendar_id",calendar.google_calendar_id).maybeSingle();
    if(state?.channel_id&&state?.channel_expires_at&&new Date(state.channel_expires_at).getTime()>Date.now()+24*60*60*1000)continue;
    if(state?.channel_id&&state?.resource_id){try{await fetch("https://www.googleapis.com/calendar/v3/channels/stop",{method:"POST",headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},body:JSON.stringify({id:state.channel_id,resourceId:state.resource_id})});}catch{}}
    const channelId=crypto.randomUUID();const channelToken=crypto.randomUUID();const expiration=Date.now()+6*24*60*60*1000;
    try {
      const response=await gfetchForUser(userId,`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendar.google_calendar_id)}/events/watch`,{method:"POST",body:JSON.stringify({id:channelId,type:"web_hook",address:webhook,token:channelToken,expiration})});
      await admin.schema("private").from("google_calendar_sync_state").upsert({user_id:userId,google_calendar_id:calendar.google_calendar_id,channel_id:channelId,channel_token:channelToken,resource_id:response.resourceId??null,channel_expires_at:response.expiration?new Date(Number(response.expiration)).toISOString():new Date(expiration).toISOString(),updated_at:now()},{onConflict:"user_id,google_calendar_id"});
    } catch(error) { const message=errorMessage(error);
      if(!/Push notifications are not supported by this resource/i.test(message))console.warn("calendar-watch-create-failed",calendar.google_calendar_id,message); }
  }
}
async function sendPush(userId:string){const {data:tokens}=await admin.from("device_push_tokens").select("expo_push_token").eq("user_id",userId);if(!tokens?.length)return 0;const messages=tokens.map((t:any)=>({to:t.expo_push_token,data:{source:"google-sync",timestamp:Date.now()},priority:"high",ttl:60,_contentAvailable:true}));const r=await fetch("https://exp.host/--/api/v2/push/send",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(messages)});if(!r.ok)throw new Error(`Expo push failed (${r.status})`);return tokens.length;}
function eventBody(c:any){const start=c.starts_at?new Date(c.starts_at):new Date();const end=new Date(start.getTime()+Math.max(1,c.duration_minutes??30)*60000);const body:any={summary:c.title,description:c.description??c.ai_metadata?.outcome??undefined,start:{dateTime:start.toISOString()},end:{dateTime:end.toISOString()},extendedProperties:{private:{flowosCommitmentId:c.id}},reminders:{useDefault:false,overrides:[]}};if(c.ai_metadata?.recurrenceRule)body.recurrence=[c.ai_metadata.recurrenceRule];return body;}
function taskBody(c:any){return{title:c.title,notes:c.description??c.ai_metadata?.outcome??undefined,due:c.deadline_at?new Date(c.deadline_at).toISOString():undefined,status:c.status==="completed"||c.status==="done"?"completed":"needsAction"};}
async function saveGooglePushResult(userId:string,c:any,metadata:Record<string,unknown>){
  const common={...metadata,last_sync_origin:"flowos",sync_claimed_at:null,sync_error:null};
  const {data,error}=await admin.from("commitments").update({...common,sync_status:"synced"}).eq("id",c.id).eq("user_id",userId).eq("updated_at",c.updated_at).select("id").maybeSingle();
  if(error)throw error;
  if(data)return "synced";
  const {error:pendingError}=await admin.from("commitments").update({...common,sync_status:"pending"}).eq("id",c.id).eq("user_id",userId).neq("updated_at",c.updated_at);
  if(pendingError)throw pendingError;
  return "pending";
}

async function createOrRecoverCalendarEvent(userId:string,calendarId:string,c:any){const base=`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`;const lookup=new URLSearchParams({privateExtendedProperty:"flowosCommitmentId="+c.id,showDeleted:"false",maxResults:"10"});const existing:any=await gfetchForUser(userId,base+"?"+lookup.toString());const matches=existing?.items??[];const remote=matches[0]??await gfetchForUser(userId,base,{method:"POST",body:JSON.stringify(eventBody(c))});for(const duplicate of matches.slice(1)){try{await gfetchForUser(userId,base+"/"+encodeURIComponent(duplicate.id),{method:"DELETE"});console.warn("duplicate-calendar-event-cleaned",c.id,duplicate.id);}catch(error){console.warn("duplicate-calendar-event-cleanup-failed",c.id,duplicate.id,error);}}return remote;}
// Push every FlowOS change waiting for Google (agent-api writes included),
// not only conflict resolutions. Claim leases make concurrent pushes safe:
// whoever loses the claim skips the item. Items without a Google destination
// are left alone (explicit local-only), and deletions are pushed only for
// resolution_pending rows, matching claim_flowos_google_push.
async function pushPending(userId:string,options:{includeError?:boolean}={}){
  const statuses=options.includeError?["pending","error","syncing"]:["pending","syncing"];
  const {data:items,error}=await admin.from("commitments").select("*").eq("user_id",userId).in("sync_status",statuses).order("updated_at").limit(100);
  if(error)throw error;
  let pushed=0,failed=0,skipped=0;const errors:{id:string;message:string}[]=[];
  for(const candidate of items??[]){
    const destination=candidate.kind==="event"?candidate.google_calendar_id:candidate.google_task_list_id;
    if(!destination&&!candidate.deleted_at){skipped++;continue;}
    if(candidate.deleted_at&&!candidate.resolution_pending){skipped++;continue;}
    const {data:claimedRows,error:claimError}=await admin.rpc("claim_flowos_google_push",{p_user_id:userId,p_commitment_id:candidate.id,p_allow_synced:false});
    if(claimError)throw claimError;
    const c=Array.isArray(claimedRows)?claimedRows[0]:claimedRows;
    if(!c){skipped++;continue;}
    try{
      if(c.deleted_at){
        if(c.external_id){
          const base=c.kind==="event"?`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(c.google_calendar_id)}/events`:`https://tasks.googleapis.com/tasks/v1/lists/${encodeURIComponent(c.google_task_list_id)}/tasks`;
          try{await gfetchForUser(userId,`${base}/${encodeURIComponent(c.external_id)}`,{method:"DELETE"});}
          catch(e:any){if(e?.status!==404&&e?.status!==410)throw e;}
        }
        await admin.from("commitments").delete().eq("id",c.id).eq("user_id",userId);
        pushed++;continue;
      }
      if(c.kind==="event"&&(c.status==="completed"||c.status==="done")&&c.external_id){
        // Calendar has no completed state; completion stays FlowOS-side.
        await saveGooglePushResult(userId,c,{resolution_pending:false});
        pushed++;continue;
      }
      const base=c.kind==="event"?`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(c.google_calendar_id)}/events`:`https://tasks.googleapis.com/tasks/v1/lists/${encodeURIComponent(c.google_task_list_id)}/tasks`;
      const body=JSON.stringify(c.kind==="event"?eventBody(c):taskBody(c));
      let remote:any;
      try{
        remote=c.external_id
          ?await gfetchForUser(userId,`${base}/${encodeURIComponent(c.external_id)}`,{method:"PATCH",body,headers:!c.resolution_pending&&c.external_etag?{"If-Match":c.external_etag}:undefined})
          :c.kind==="event"?await createOrRecoverCalendarEvent(userId,c.google_calendar_id,c)
          :await gfetchForUser(userId,base,{method:"POST",body});
      }catch(error:any){
        if(c.external_id&&(error?.status===404||error?.status===410)){
          remote=c.kind==="event"?await createOrRecoverCalendarEvent(userId,c.google_calendar_id,c):await gfetchForUser(userId,base,{method:"POST",body});
        }else throw error;
      }
      await saveGooglePushResult(userId,c,{external_provider:"google",external_resource_type:c.kind==="event"?"calendar_event":"task",external_id:remote.id,external_etag:remote.etag??null,external_updated_at:remote.updated??null,resolution_pending:false});
      pushed++;
    }catch(e){
      failed++;const message=errorMessage(e);errors.push({id:c.id,message});
      console.warn("google-push-failed",c.id,message);
      await admin.from("commitments").update({sync_status:"error",sync_claimed_at:null,sync_error:message}).eq("id",c.id).eq("user_id",userId);
    }
  }
  return{pushed,failed,skipped,errors};
}
async function syncUser(userId:string,options:{tasksOnly?:boolean;notify?:boolean}={}){const pushResult=await pushPending(userId);const resolutionPushed=pushResult.pushed;if(!options.tasksOnly){try{await ensureCalendarWatches(userId);}catch(error){console.warn("calendar-watch-worker-failed",error);}}const {data:calendars}=await admin.from("google_calendars").select("google_calendar_id").eq("user_id",userId).eq("selected",true).is("deleted_at",null);const {data:lists}=await admin.from("google_task_lists").select("google_task_list_id").eq("user_id",userId).eq("selected",true).is("deleted_at",null);let changed=0;if(!options.tasksOnly)for(const c of calendars??[])changed+=await syncCalendar(userId,c.google_calendar_id);for(const l of lists??[])changed+=await syncTasks(userId,l.google_task_list_id);if((changed||resolutionPushed)&&options.notify!==false)await sendPush(userId);return changed+resolutionPushed;}
Deno.serve(async(req)=>{let userId:string|null=null;try{if(req.headers.get("x-flowos-internal-key")!==(await internalKey()))return json({error:"Unauthorized"},401);const body=await req.json().catch(()=>({}));
const channelId=typeof body.channelId==="string"?body.channelId:null;
const channelToken=typeof body.channelToken==="string"?body.channelToken:null;
if(channelId&&channelToken){
  const {data:state}=await admin.schema("private").from("google_calendar_sync_state").select("user_id").eq("channel_id",channelId).eq("channel_token",channelToken).maybeSingle();
  if(!state?.user_id)return json({ok:true,ignored:true});
  const changed=await syncUser(state.user_id);return json({ok:true,userId:state.user_id,changed});
}
const requestedUserId=typeof body.userId==="string"?body.userId:null;
if(requestedUserId&&body.action==="push-pending"){
  userId=requestedUserId;
  // Agent write path: push pending changes to Google first, then wake the
  // phone so app, widgets and reminders reload the synced state. The phone
  // is notified even when Google fails, so FlowOS itself stays up to date.
  let pushResult={pushed:0,failed:0,skipped:0,errors:[] as {id:string;message:string}[]};
  let pushError:string|null=null;
  try{pushResult=await pushPending(requestedUserId,{includeError:true});}
  catch(e){pushError=errorMessage(e);console.warn("push-pending-failed",userId,pushError);}
  let notified=0;let notifyError:string|null=null;
  try{notified=await sendPush(requestedUserId);}
  catch(e){notifyError=errorMessage(e);console.warn("push-pending-notify-failed",userId,notifyError);}
  return json({ok:true,userId,action:"push-pending",googlePushed:pushResult.pushed,googleFailed:pushResult.failed,googleSkipped:pushResult.skipped,googleErrors:pushResult.errors,googleError:pushError,phoneNotified:notified,notifyError});
}
if(requestedUserId){userId=requestedUserId;const changed=await syncUser(requestedUserId,{tasksOnly:Boolean(body.tasksOnly),notify:body.notify!==false});return json({ok:true,userId,changed});}const {data:users}=await admin.from("google_connections").select("user_id").neq("last_sync_status","disconnected");const results=[];for(const u of users??[]){try{results.push({userId:u.user_id,changed:await syncUser(u.user_id,{tasksOnly:Boolean(body.tasksOnly)})});}catch(e){results.push({userId:u.user_id,error:e instanceof Error?e.message:String(e)});}}return json({ok:true,results});}catch(e){const message=errorMessage(e);const code=(e as any)?.code??null;if(code==="GOOGLE_AUTH_EXPIRED")await admin.from("google_connections").update({last_sync_status:"error",last_sync_error:message,updated_at:now()}).eq("user_id",userId??"");return json({error:message,code},500);}});
