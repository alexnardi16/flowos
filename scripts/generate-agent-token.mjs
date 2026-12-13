#!/usr/bin/env node
// Generates a personal agent token for the agent-api Edge Function and
// prints the SQL that stores only its SHA-256 hash. The plaintext token is
// shown once, here: paste it into the agent's secure credential form, never
// into chat, email or a file. Run the printed SQL in the Supabase SQL editor
// (or psql) against the FlowOS project. See docs/AGENT_API.md.
//
// Usage:
//   node scripts/generate-agent-token.mjs --user-id <auth.users uuid> [--name Muse]
//       [--scopes commitments:read,commitments:write,commitments:delete]
//       [--expires-days 365]
//   node scripts/generate-agent-token.mjs --revoke --name Muse --user-id <uuid>
import { createHash, randomBytes } from 'node:crypto';

const args = process.argv.slice(2);
const flag = (name) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : undefined;
};
const userId = flag('user-id');
const name = flag('name') ?? 'Muse';
if (!userId || !/^[0-9a-f-]{36}$/i.test(userId)) {
  console.error('Missing or invalid --user-id (the uuid from auth.users).');
  process.exit(1);
}
const sqlString = (value) => `'${String(value).replace(/'/g, "''")}'`;

if (args.includes('--revoke')) {
  console.log(`-- Revoke the "${name}" agent token. Takes effect immediately.`);
  console.log(
    'update private.agent_tokens set revoked_at = now() '
    + `where user_id = ${sqlString(userId)} and name = ${sqlString(name)} and revoked_at is null;`,
  );
  process.exit(0);
}

const scopes = (flag('scopes') ?? 'commitments:read,commitments:write,commitments:delete')
  .split(',').map((scope) => scope.trim()).filter(Boolean);
const known = ['commitments:read', 'commitments:write', 'commitments:delete'];
const unknown = scopes.filter((scope) => !known.includes(scope));
if (!scopes.length || unknown.length) {
  console.error(`Invalid --scopes. Known scopes: ${known.join(', ')}`);
  process.exit(1);
}
const expiresDays = Number(flag('expires-days') ?? 365);
if (!Number.isInteger(expiresDays) || expiresDays < 1) {
  console.error('--expires-days must be a positive integer.');
  process.exit(1);
}

const token = `flowos_agent_${randomBytes(32).toString('base64url')}`;
const tokenHash = createHash('sha256').update(token).digest('hex');

console.log('Token (shown once, paste it only into the secure credential form):');
console.log(token);
console.log('');
console.log('-- Run this in the Supabase SQL editor. Only the hash is stored.');
console.log(
  'insert into private.agent_tokens (user_id, name, token_hash, scopes, expires_at) values ('
  + `${sqlString(userId)}, ${sqlString(name)}, ${sqlString(tokenHash)}, `
  + `array[${scopes.map(sqlString).join(', ')}], now() + interval '${expiresDays} days');`,
);
