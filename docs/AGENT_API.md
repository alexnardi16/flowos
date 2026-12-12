# Agent API: accesso diretto a FlowOS

API REST per permettere a un agente esterno (per esempio Muse) di leggere e
modificare le attività FlowOS di un utente con **tutti i campi FlowOS**,
senza passare da Google Calendar/Tasks. La sincronizzazione verso Google
resta a valle: le scritture marcano `sync_status='pending'` e vengono spinte
a Google dal normale meccanismo di FlowOS (vedi "Limiti").

Implementazione: Edge Function `supabase/functions/agent-api/`
(`index.ts` + `core.ts` con validazione e mapping puri, testati in
`tests/agentApi.test.cjs`), migration
`supabase/migrations/20261212160000_agent_api_tokens.sql`.

## Autenticazione

- Token personale con prefisso `flowos_agent_` seguito da 32 byte casuali in
  base64url, inviato come `Authorization: Bearer <token>`.
- Nel database (`private.agent_tokens`) è salvato solo l'hash SHA-256 del
  token, insieme a `user_id`, nome, scope, scadenza, revoca e ultimo uso.
  Il token in chiaro non è mai salvato e non va mai incollato in chat o in
  un file: solo nel modulo sicuro delle credenziali dell'agente.
- Scope: `commitments:read`, `commitments:write`, `commitments:delete`.
  Ogni query è filtrata per lo `user_id` del token; la service role key
  resta dentro la Edge Function e non viene mai esposta.
- Token sconosciuto, revocato o scaduto: `401`. Scope mancante: `403`.

## Endpoint

Base: `https://<project-ref>.supabase.co/functions/v1/agent-api`

| Metodo | Percorso | Scope | Descrizione |
| --- | --- | --- | --- |
| GET | `/defaults` | read | Default di creazione applicati e destinazioni Google di default dell'utente |
| GET | `/commitments` | read | Lista con filtri `from`, `to`, `kind`, `status`, `q`, `includeDeleted`, `limit` (1-200, default 100), `offset` |
| GET | `/commitments/:id` | read | Singola attività (`?includeDeleted=true` per le eliminate) |
| POST | `/commitments` | write | Crea; supporta header `Idempotency-Key` |
| PATCH | `/commitments/:id` | write | Merge parziale: campi assenti invariati, `null` cancella i campi opzionali |
| POST | `/commitments/:id/complete` | write | Completa; per una task ricorrente crea la prossima occorrenza |
| POST | `/commitments/:id/reopen` | write | Riapre un'attività completata |
| DELETE | `/commitments/:id?scope=flowos\|google` | delete | Soft delete; `scope=google` elimina anche su Google |

Le risposte sono nel formato `Commitment` dell'app (`types/index.ts`), mai
righe DB grezze e mai `user_id`. Errori:
`{"error":{"code":"...","message":"..."}}` con status 400/401/403/404/409/413/502.

Campi scrivibili: `title`, `description`, `notes`, `location`, `link`,
`kind` (`task`/`event`), `status`
(`active`/`waiting`/`scheduled`/`blocked`/`someday`/`done`),
`durationMinutes`, `priority` (solo task, 1 = massima), `energy`,
`context`, `dueAt`, `scheduledAt`, `fixed`, `allDay`, `outcome`,
`confidence`, `googleCalendarId` (solo eventi), `googleTaskListId` (solo
task), `recurrenceRule` (`{frequency, interval, until?, count?}`),
`recurrenceSeriesId`, `recurrenceSeriesEndAt`, `reminders`
(`[{id?, minutesBefore, createdAt?}]`), `reminderDismissedAt`,
`completedAt`, `dailyCompletedDates`. I campi di sincronizzazione
(`externalId`, `syncStatus`, ...) sono in sola lettura e vengono rifiutati
in scrittura. Su un'attività già collegata a Google non si possono cambiare
`kind`, `googleCalendarId` o `googleTaskListId`.

La finestra `from`/`to` della lista confronta `scheduledAt` **oppure**
`dueAt`; le attività senza nessuna delle due date sono escluse quando un
limite è presente.

## Default di creazione

Regola generale: l'API applica **esattamente i default del form di
creazione** (`reset()` in `app/(tabs)/capture.tsx`, percorso principale),
solo ai campi omessi. Costanti in `lib/commitmentDefaults.ts`, copia
identica in `supabase/functions/agent-api/core.ts` (le Edge Function non
possono importare da `lib/` al deploy), uguaglianza fissata dai test.
`GET /defaults` restituisce i valori applicati e le destinazioni Google di
default dell'utente.

| Campo | Task | Evento |
| --- | --- | --- |
| `status` | `active` | `scheduled` |
| `allDay` | `true` | `false` |
| `durationMinutes` | 1440 (1 giorno) | 60 |
| `reminders` | `[{minutesBefore: 0}]` | `[{minutesBefore: 0}]` |
| `priority` | nessuna | n/a |
| `energy` | `medium` | `medium` |
| `context` | `Google Tasks` | `Calendario` |
| `fixed` | `false` | `true` |
| `confidence` | 1 | 1 |
| Destinazione | lista Google Tasks `is_default` | calendario Google `is_default` scrivibile |

Regola orario/durata (confermata da Alex): se la data ha un orario
(es. «task domani alle 17») l'attività è con orario (`allDay=false`) e la
durata di default è **1 ora**, per task ed eventi; se la data è senza
orario (solo giorno, o mezzanotte) è tutto il giorno (`allDay=true`,
1440 minuti). Valori espliciti di `allDay`/`durationMinutes` vincono sempre
sulla regola. Senza nessuna data valgono i default del form qui sopra.
La destinazione Google di default viene applicata solo se il campo è
omesso; `null` esplicito significa nessuna destinazione.

### Incoerenze note tra percorsi di creazione (da decidere, non uniformate)

| Percorso | Durata | allDay | Promemoria | Altro |
| --- | --- | --- | --- | --- |
| Form capture (canonico per l'API) | task 1440 / evento 60 | task sì / evento no | `[{0}]` | context `Google Tasks`/`Calendario`, confidence 1 |
| Comando vocale in app (`executeVoice`) | 60 per entrambi | `false` | nessuno | stessi energy/context/fixed/status |
| Widget quick add (`lib/widgetQuickAdd.ts`) | 30 | `false` | nessuno | stessi energy/context/fixed/status |
| Fallback `fromRow` (lettura DB) | 30 | da metadata | da metadata | energy `medium`, context `generale`, confidence 0.5 |
| Edge Function `interpret-commitment` | 30 (o da testo) | n/a | n/a | context `Generale`/`Telefono`/`Commissioni` |

Non esistono impostazioni utente per i default di creazione: le preferenze
locali sul telefono (AsyncStorage) riguardano lingua, filtri, notifiche e
AI, non i default delle attività. Gli unici default per utente sono le
destinazioni Google `is_default` in `google_calendars`/`google_task_lists`,
che l'API legge lato server. Se in futuro servono default personalizzabili
(durata, promemoria, contesto), vanno spostati lato server (tabella
impostazioni in Supabase) perché l'API possa leggerli.

## Deploy (da approvare, non ancora eseguito)

```bash
supabase db push
supabase functions deploy agent-api --no-verify-jwt
```

`--no-verify-jwt` è necessario perché l'autenticazione è il token personale,
non un JWT utente Supabase. La funzione usa le variabili già presenti per le
altre funzioni: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` e, solo per
`DELETE ?scope=google`, `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`.

## Generare e revocare un token

```bash
node scripts/generate-agent-token.mjs --user-id <uuid da auth.users> --name Muse
```

Lo script stampa il token una sola volta e l'SQL da eseguire nell'editor SQL
di Supabase (salva solo l'hash). Incolla il token solo nel modulo sicuro
delle credenziali dell'agente. Revoca immediata:

```bash
node scripts/generate-agent-token.mjs --revoke --name Muse --user-id <uuid>
```

## Esempi

```bash
BASE=https://<project-ref>.supabase.co/functions/v1/agent-api
# Il token va letto dal gestore di credenziali, mai scritto in chiaro qui.
curl -s "$BASE/defaults" -H "Authorization: Bearer $FLOWOS_AGENT_TOKEN"

curl -s -X POST "$BASE/commitments" \
  -H "Authorization: Bearer $FLOWOS_AGENT_TOKEN" \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: esempio-1' \
  -d '{"title":"Task domani alle 17","dueAt":"2026-12-13T17:00:00+01:00","priority":2}'

curl -s -X PATCH "$BASE/commitments/<id>" \
  -H "Authorization: Bearer $FLOWOS_AGENT_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"reminders":[{"minutesBefore":30},{"minutesBefore":5}]}'

curl -s -X POST "$BASE/commitments/<id>/complete" \
  -H "Authorization: Bearer $FLOWOS_AGENT_TOKEN"

curl -s -X DELETE "$BASE/commitments/<id>?scope=flowos" \
  -H "Authorization: Bearer $FLOWOS_AGENT_TOKEN"
```

## Limiti noti

- **Sync immediato dopo ogni scrittura**: create, patch, complete, reopen
  e delete chiamano lato server `google-sync-worker` (azione interna
  `push-pending`, chiave interna via vault, mai esposta all'agente). Il
  worker prima spinge su Google Calendar/Tasks tutte le modifiche
  `pending`/`error` dell'utente con destinazione Google (claim
  `claim_flowos_google_push` anti-duplicati, `If-Match` sull'etag salvo
  risoluzioni forzate), poi invia sempre una push silenziosa Expo
  (`data.source='google-sync'`) così app, widget Today/Calendar e
  promemoria si aggiornano in background senza aprire FlowOS. La risposta
  API include `sync: {triggered, googlePushed, googleFailed,
  phoneNotified, error?}` e l'attività riletta già sincronizzata. Se
  Google o la push falliscono, la scrittura FlowOS resta valida,
  `sync_status`/`sync_error` riflettono l'esito e il cron del worker
  (ogni minuto) riprova i `pending` come fallback.
- **Promemoria e notifiche**: i `reminders` vengono salvati su FlowOS e
  la push silenziosa fa ripianificare le notifiche locali in background.
  Su Android la consegna è best-effort: app force-stopped, batteria
  restrittiva o rete assente possono ritardarla; realtime, cron e
  prossima apertura restano i fallback.
- **Ricorrenza eventi**: per gli eventi la regola è salvata come stringa
  RRULE in `ai_metadata` (come fa l'app) e l'API la restituisce come
  oggetto; l'espansione delle occorrenze resta quella di Google Calendar.
  Per le task ricorrenti, `complete` materializza la prossima occorrenza
  con un nuovo uuid (l'id `${seriesId}-${timestamp}` dell'app non è un uuid
  e non è salvabile nella colonna `id`).
- **Priorità task**: l'API scrive il valore richiesto senza rinormalizzare
  le altre task; la rinormalizzazione avviene alla prossima apertura
  dell'app (`normalizeTaskPriorities`).
