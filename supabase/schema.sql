-- Milestone Escrow backend. Paste this whole file into Supabase > SQL Editor > Run.
-- Money and approvals live on Solana. Supabase only holds what's too big or too
-- wordy for the chain: evidence files, milestone descriptions, AI check reports.

-- 1. Evidence files (photos, BOQ extracts, reports). Public read so the inspector
--    and the AI check can fetch them. Integrity comes from the SHA-256 stored on-chain.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('evidence', 'evidence', true, 8388608,
        array['image/jpeg','image/png','image/webp','application/pdf'])
on conflict (id) do nothing;

create policy "evidence: anyone can read"
  on storage.objects for select using (bucket_id = 'evidence');

-- Uploads are allowed but never overwritten: a file's path contains its hash.
create policy "evidence: anyone can upload"
  on storage.objects for insert with check (bucket_id = 'evidence');

-- 2. Human-readable job details, keyed by the on-chain job address.
create table if not exists public.job_meta (
  job          text primary key,          -- job PDA (base58)
  client       text not null,             -- client wallet, must match on-chain job
  title        text not null,
  site         text,                      -- site location
  milestones   jsonb not null,            -- [{ "label": "...", "boq": "..." }]
  created_at   timestamptz not null default now()
);
alter table public.job_meta enable row level security;
create policy "job_meta: public read"   on public.job_meta for select using (true);
create policy "job_meta: insert once"   on public.job_meta for insert with check (true);
-- No update/delete policies: once written, descriptions can't be changed from the app.

-- 3. AI evidence checks. Written only by the server (service role key bypasses RLS).
create table if not exists public.ai_checks (
  id             bigint generated always as identity primary key,
  job            text not null,
  milestone      int  not null,
  evidence_hash  text not null,           -- hex SHA-256 the check ran against
  hash_verified  boolean not null,        -- downloaded file matched the on-chain hash
  verdict        text not null check (verdict in ('supported','unclear','mismatch','integrity_failed')),
  confidence     real,
  observed_stage text,
  reasons        jsonb not null default '[]',
  model          text,
  created_at     timestamptz not null default now()
);
create index if not exists ai_checks_job_idx on public.ai_checks (job, milestone, created_at desc);
alter table public.ai_checks enable row level security;
create policy "ai_checks: public read" on public.ai_checks for select using (true);
