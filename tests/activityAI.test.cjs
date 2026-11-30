const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const source = fs.readFileSync('lib/activityAI.ts', 'utf8');
const manage = fs.readFileSync('components/ManageSheet.tsx', 'utf8');
const workspace = fs.readFileSync('lib/googleWorkspace.ts', 'utf8');
const edge = fs.readFileSync('supabase/functions/google-workspace/index.ts', 'utf8');
test('activity AI proposal supports email reply intent and Gmail context', () => {
  assert.match(source, /getGmailSearchQuery/);
  assert.match(source, /buildCommitmentProposalPrompt/);
  assert.match(source, /latest message/);
  assert.match(manage, /Proposta con AI/);
  assert.match(manage, /copyAIProposal/);
  const widget = fs.readFileSync('lib/widgetSync.ts', 'utf8');
  const store = fs.readFileSync('lib/store.ts', 'utf8');
  assert.ok(widget.includes('if(forceRefresh||calendarRenderSignature'));
  assert.ok(store.includes('syncTodayWidget(commitments,new Date(),true)'));
});
test('Gmail access is explicit and read-only', () => {
  assert.match(workspace, /gmail\.readonly/);
  assert.match(workspace, /requestGoogleGmailReadAccess/);
  assert.match(edge, /GMAIL_PERMISSION_REQUIRED/);
  assert.match(edge, /gmail-search/);
});
