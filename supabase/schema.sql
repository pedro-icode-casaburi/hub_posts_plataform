-- HUB_POSTS_ICODE — Supabase PostgreSQL Schema
-- Execute este script no SQL Editor do seu projeto Supabase.

create extension if not exists "pgcrypto";

-- 1. Contas conectadas (TikTok, YouTube, Instagram) + Tokens no Vault Server-Side
create table if not exists public.platform_accounts (
  provider text primary key check (provider in ('tiktok', 'youtube', 'instagram')),
  connected boolean not null default false,
  handle text not null default '@desconectado',
  token_health text not null default 'Desconectado',
  scopes text[] not null default '{}',
  token_data jsonb,
  last_sync_at timestamptz,
  updated_at timestamptz not null default now()
);

insert into public.platform_accounts (provider, connected, handle, token_health)
values
  ('instagram', false, '@instagram_reels', 'Pronto p/ OAuth2'),
  ('youtube', false, 'YouTube Shorts', 'Pronto p/ OAuth2+PKCE'),
  ('tiktok', false, '@tiktok_creator', 'Pronto p/ OAuth2+PKCE')
on conflict (provider) do nothing;

-- 2. Vídeos curtos (9:16), regras de agendamento semanal (seg-seg + janela 1h) e sync multi-plataforma
create table if not exists public.videos (
  id text primary key,
  title text not null,
  caption text not null default '',
  hashtags text[] not null default '{}',
  duration_sec integer not null default 30,
  aspect_ratio text not null default '9:16',
  video_url text,
  media_sha256 text,
  media_size_bytes bigint not null default 0,
  viral_score integer not null default 88,
  thumbnail_color text not null default 'linear-gradient(135deg, #0ea5e9 0%, #6366f1 100%)',
  status text not null default 'draft' check (status in ('draft', 'scheduled', 'syncing', 'published', 'failed')),
  scheduled_at timestamptz,
  schedule_rule jsonb,
  timezone text not null default 'America/Sao_Paulo',
  platforms jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create index if not exists idx_videos_status on public.videos (status);
create index if not exists idx_videos_updated_at on public.videos (updated_at desc);
create index if not exists idx_videos_media_sha256 on public.videos (media_sha256);

-- Storage Bucket para vídeos curtos 9:16 (CDN HTTPS público p/ Reels & TikTok, upload apenas via Service Role)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('videos-9-16', 'videos-9-16', true, 262144000, array['video/mp4', 'video/quicktime', 'video/webm'])
on conflict (id) do nothing;

do $$
begin
  if not exists (
    select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'Public read videos-9-16'
  ) then
    create policy "Public read videos-9-16" on storage.objects
      for select using (bucket_id = 'videos-9-16');
  end if;
end $$;

-- 3. Estado temporário de OAuth 2.0 + PKCE (necessário para Serverless na Vercel)
create table if not exists public.oauth_states (
  state text primary key,
  provider text not null check (provider in ('tiktok', 'youtube', 'instagram')),
  code_verifier text,
  redirect_uri text not null,
  created_at timestamptz not null default now()
);

-- 4. Logs de Auditoria & Cyber-Segurança (todos os passos e ações)
create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  event_type text not null,
  method text not null,
  path text not null,
  status_code integer not null,
  provider text,
  video_id text references public.videos(id) on delete set null,
  ip_hash text,
  detail text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_audit_logs_created_at on public.audit_logs (created_at desc);
create index if not exists idx_audit_logs_event_type on public.audit_logs (event_type);

-- Segurança: habilitar RLS (Service Role Key no Back-End ignora RLS; anon/client direto fica bloqueado)
alter table public.platform_accounts enable row level security;
alter table public.videos enable row level security;
alter table public.oauth_states enable row level security;
alter table public.audit_logs enable row level security;
