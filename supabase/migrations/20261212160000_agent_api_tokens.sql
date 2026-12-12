-- Personal agent tokens for the agent-api Edge Function (direct access to a
-- user's commitments without going through Google). Only the SHA-256 hash of
-- each token is stored; the plaintext is shown once by
-- scripts/generate-agent-token.mjs and never persisted. Tables live in the
-- private schema next to google_oauth_tokens and are reachable only through
-- the service role used inside the Edge Function.

create schema if not exists "private";

create table if not exists "private"."agent_tokens" (
  "id" uuid primary key default gen_random_uuid(),
  "user_id" uuid not null references auth.users(id) on delete cascade,
  "name" text not null,
  "token_hash" text not null unique,
  "scopes" text[] not null default array['commitments:read'],
  "created_at" timestamp with time zone not null default now(),
  "expires_at" timestamp with time zone,
  "revoked_at" timestamp with time zone,
  "last_used_at" timestamp with time zone,
  constraint "agent_tokens_token_hash_format"
    check ("token_hash" ~ '^[0-9a-f]{64}$'),
  constraint "agent_tokens_scopes_known"
    check ("scopes" <@ array['commitments:read', 'commitments:write', 'commitments:delete']::text[])
);

create index if not exists "agent_tokens_user_id_idx"
  on "private"."agent_tokens" ("user_id");

-- One row per (token, Idempotency-Key) accepted by POST /commitments, so a
-- retried create replays the original commitment instead of duplicating it.
create table if not exists "private"."agent_idempotency_keys" (
  "token_id" uuid not null references "private"."agent_tokens"(id) on delete cascade,
  "idempotency_key" text not null,
  "commitment_id" uuid not null,
  "request_hash" text not null,
  "created_at" timestamp with time zone not null default now(),
  primary key ("token_id", "idempotency_key")
);

revoke all on table "private"."agent_tokens" from public, anon, authenticated;
revoke all on table "private"."agent_idempotency_keys" from public, anon, authenticated;
grant select, insert, update, delete on table "private"."agent_tokens" to service_role;
grant select, insert, update, delete on table "private"."agent_idempotency_keys" to service_role;
