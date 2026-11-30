import type { Commitment } from '@/types';
import type { Language } from '@/lib/i18n';

type GmailThread = { subject?: string; messages?: Array<{ from?: string; to?: string; date?: string; body?: string }> };

export function getGmailSearchQuery(title: string, language: Language): string | null {
  const locale = language === 'it' ? 'it-IT' : language === 'fr' ? 'fr-FR' : language === 'es' ? 'es-ES' : 'en-GB';
  const normalizedTitle = title.toLocaleLowerCase(locale);
  const hasReplyIntent = /\b(reply|respond|answer|rispond|risposta|répond|repond|contesta|responder)\b/i.test(normalizedTitle);
  const hasEmailChannel = /\b(email|e-mail|mail|gmail|courriel|correo)\b/i.test(normalizedTitle);
  if (!hasReplyIntent || !hasEmailChannel) return null;
  const cleaned = title
    .replace(/\b(reply to|respond to|answer|rispondere a|rispondere|rispondi a|rispondi|risposta a|répondre à|répondre|réponds à|réponds|contesta a|responder a|responder|responde a|responde|email|e-mail|mail|gmail|courriel|correo|per|via|by|to|a|à|por)\b/gi, ' ')
    .replace(/[,:;.!?(){}\[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length >= 2 ? cleaned.slice(0, 100) : null;
}

export function buildCommitmentProposalPrompt({ item, language, gmailConversation }: { item: Commitment; language: Language; gmailConversation: { threads?: GmailThread[] } | null }) {
  const languageName = language === 'it' ? 'Italian' : language === 'fr' ? 'French' : language === 'es' ? 'Spanish' : 'English';
  const date = item.scheduledAt ?? item.dueAt;
  const dateLabel = date ? new Date(date).toLocaleString(language === 'it' ? 'it-IT' : language === 'fr' ? 'fr-FR' : language === 'es' ? 'es-ES' : 'en-GB') : 'not specified';
  const context = [
    'Title: ' + item.title,
    'Type: ' + (item.kind === 'event' ? 'event' : 'task'),
    'Date/time: ' + dateLabel,
    'Duration minutes: ' + item.durationMinutes,
    item.location ? 'Location: ' + item.location : '',
    item.description ? 'Description: ' + item.description : '',
    item.notes ? 'Notes: ' + item.notes : '',
    item.link ? 'Related link: ' + item.link : '',
  ].filter(Boolean).join('\n');
  const threads = gmailConversation?.threads ?? [];
  const emailContext = threads.length ? threads.map((thread, index) => [
    'Gmail thread ' + (index + 1) + ': ' + (thread.subject ?? '(no subject)'),
    ...(thread.messages ?? []).map(message => 'From: ' + (message.from ?? '') + '\nTo: ' + (message.to ?? '') + '\nDate: ' + (message.date ?? '') + '\nMessage: ' + (message.body ?? '')),
  ].join('\n')).join('\n\n') : 'No Gmail conversation was found or provided.';
  return [
    'You are FlowOS, a practical personal task and event assistant.',
    'Reply only in ' + languageName + '.',
    'Read the activity and propose the most useful concrete next action to complete it.',
    'If this is a birthday or anniversary, draft a natural personal greeting message appropriate to the relationship without inventing personal facts.',
    'If this is an email reply task and Gmail messages are provided, understand the thread, identify the latest message and draft a concise, context-aware reply. Do not invent facts, promises, attachments or dates. Preserve the conversation language.',
    'For other tasks or events, provide an actionable short plan, checklist, or ready-to-use text as appropriate.',
    'Make the proposal immediately usable. Do not claim to have performed any action. Never send messages or change calendar data.',
    'Activity context:\n' + context,
    'Gmail conversation context (private content supplied by the user for this request only):\n' + emailContext,
  ].join('\n\n');
}
