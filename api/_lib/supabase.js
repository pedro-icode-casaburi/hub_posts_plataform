/**
 * HUB_POSTS_ICODE — Supabase PostgREST Client (Zero Dependencies, Vercel Edge/Node)
 * Uses SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY for server-side bidirectional sync.
 */

import { decryptTokenData, encryptTokenData } from './security.js';

function getSupabaseConfig() {
  const url = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  return { url, key, enabled: Boolean(url && key) };
}

export function isSupabaseEnabled() {
  return getSupabaseConfig().enabled;
}

async function sbFetch(path, options = {}) {
  const { url, key, enabled } = getSupabaseConfig();
  if (!enabled) {
    throw new Error('Supabase não configurado (defina SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY).');
  }

  const resp = await fetch(`${url}/rest/v1/${path}`, {
    method: options.method || 'GET',
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      Prefer: options.prefer || 'return=representation',
      ...options.headers,
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  const text = await resp.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }

  if (!resp.ok) {
    throw new Error(data?.message || data?.error || `Supabase HTTP ${resp.status}`);
  }
  return data;
}

export async function listPlatformsDb() {
  const rows = await sbFetch('platform_accounts?select=*&order=provider.asc');
  return (rows || []).map((r) => ({
    ...r,
    token_data: decryptTokenData(r.token_data),
  }));
}

export async function getPlatformAccountDb(provider) {
  const rows = await sbFetch(`platform_accounts?provider=eq.${encodeURIComponent(provider)}&select=*`);
  const row = rows?.[0] || null;
  if (row && row.token_data) {
    row.token_data = decryptTokenData(row.token_data);
  }
  return row;
}

export async function upsertPlatformAccountDb(account) {
  const payload = { ...account, updated_at: new Date().toISOString() };
  if (payload.token_data) {
    payload.token_data = encryptTokenData(payload.token_data);
  }
  const rows = await sbFetch('platform_accounts?on_conflict=provider', {
    method: 'POST',
    prefer: 'resolution=merge-duplicates,return=representation',
    body: payload,
  });
  return rows?.[0] || account;
}

export async function saveOAuthStateDb({ state, provider, codeVerifier, redirectUri }) {
  await sbFetch('oauth_states?on_conflict=state', {
    method: 'POST',
    prefer: 'resolution=merge-duplicates,return=minimal',
    body: {
      state,
      provider,
      code_verifier: codeVerifier || null,
      redirect_uri: redirectUri,
    },
  });
}

export async function consumeOAuthStateDb(state) {
  const rows = await sbFetch(`oauth_states?state=eq.${encodeURIComponent(state)}&select=*`);
  if (!rows || rows.length === 0) return null;
  await sbFetch(`oauth_states?state=eq.${encodeURIComponent(state)}`, {
    method: 'DELETE',
    prefer: 'return=minimal',
  });
  return rows[0];
}

export function mapDbVideoToApi(row) {
  return {
    id: row.id,
    title: row.title,
    caption: row.caption || '',
    hashtags: row.hashtags || [],
    durationSec: row.duration_sec,
    aspectRatio: row.aspect_ratio || '9:16',
    videoUrl: row.video_url || null,
    mediaSha256: row.media_sha256 || null,
    mediaSizeBytes: Number(row.media_size_bytes) || 0,
    viralScore: row.viral_score || 88,
    thumbnailColor: row.thumbnail_color || 'linear-gradient(135deg, #0ea5e9 0%, #6366f1 100%)',
    status: row.status,
    scheduledAt: row.scheduled_at || null,
    scheduleRule: row.schedule_rule || null,
    timezone: row.timezone || 'America/Sao_Paulo',
    platforms: row.platforms || {},
    updatedAt: row.updated_at,
  };
}

export function mapApiVideoToDb(v) {
  return {
    id: v.id,
    title: v.title,
    caption: v.caption || '',
    hashtags: v.hashtags || [],
    duration_sec: Number(v.durationSec) || 45,
    aspect_ratio: v.aspectRatio || '9:16',
    video_url: v.videoUrl || null,
    media_sha256: v.mediaSha256 || null,
    media_size_bytes: Number(v.mediaSizeBytes) || 0,
    viral_score: Number(v.viralScore) || 88,
    thumbnail_color: v.thumbnailColor || 'linear-gradient(135deg, #0ea5e9 0%, #6366f1 100%)',
    status: v.status || 'draft',
    scheduled_at: v.scheduledAt || null,
    schedule_rule: v.scheduleRule || null,
    timezone: v.timezone || 'America/Sao_Paulo',
    platforms: v.platforms || {},
    updated_at: v.updatedAt || new Date().toISOString(),
  };
}

export async function listVideosDb() {
  const rows = await sbFetch('videos?deleted_at=is.null&select=*&order=updated_at.desc');
  return (rows || []).map(mapDbVideoToApi);
}

export async function getVideoDb(id) {
  const rows = await sbFetch(`videos?id=eq.${encodeURIComponent(id)}&deleted_at=is.null&select=*`);
  return rows?.[0] ? mapDbVideoToApi(rows[0]) : null;
}

export async function upsertVideoDb(video) {
  const rows = await sbFetch('videos?on_conflict=id', {
    method: 'POST',
    prefer: 'resolution=merge-duplicates,return=representation',
    body: mapApiVideoToDb(video),
  });
  return rows?.[0] ? mapDbVideoToApi(rows[0]) : video;
}

export async function deleteVideoDb(id) {
  await sbFetch(`videos?id=eq.${encodeURIComponent(id)}`, {
    method: 'PATCH',
    prefer: 'return=minimal',
    body: { deleted_at: new Date().toISOString(), updated_at: new Date().toISOString() },
  });
}

export async function insertAuditLogDb({
  eventType,
  method,
  path,
  statusCode,
  provider = null,
  videoId = null,
  ipHash = null,
  detail = null,
  metadata = {},
}) {
  if (!isSupabaseEnabled()) return;
  try {
    await sbFetch('audit_logs', {
      method: 'POST',
      prefer: 'return=minimal',
      body: {
        event_type: eventType,
        method,
        path,
        status_code: statusCode,
        provider,
        video_id: videoId,
        ip_hash: ipHash,
        detail,
        metadata,
      },
    });
  } catch {
    // Non-blocking audit log write
  }
}

export async function listAuditLogsDb(limit = 50) {
  const rows = await sbFetch(`audit_logs?select=*&order=created_at.desc&limit=${Number(limit) || 50}`);
  return rows || [];
}

export const MAX_STORAGE_QUOTA_BYTES = 850 * 1024 * 1024; // 850 MB safe ceiling

export async function getStorageUsageDb() {
  const rows = await sbFetch('videos?deleted_at=is.null&media_sha256=not.is.null&select=media_sha256,media_size_bytes');
  const unique = new Map();
  for (const r of rows || []) {
    if (r.media_sha256 && !unique.has(r.media_sha256)) {
      unique.set(r.media_sha256, Number(r.media_size_bytes) || 0);
    }
  }
  let usedBytes = 0;
  for (const sz of unique.values()) usedBytes += sz;
  return {
    usedBytes,
    usedMb: Math.round((usedBytes / (1024 * 1024)) * 10) / 10,
    limitMb: Math.round(MAX_STORAGE_QUOTA_BYTES / (1024 * 1024)),
    percentUsed: Math.min(100, Math.round((usedBytes / MAX_STORAGE_QUOTA_BYTES) * 1000) / 10),
    uniqueFilesCount: unique.size,
  };
}

export async function createSignedUploadUrlDb({ sha256, ext, sizeBytes }) {
  const { url, key, enabled } = getSupabaseConfig();
  if (!enabled) throw new Error('Supabase não configurado.');

  // 1. Deduplication check
  const existing = await sbFetch(
    `videos?media_sha256=eq.${encodeURIComponent(sha256)}&deleted_at=is.null&video_url=not.is.null&select=video_url,media_size_bytes&limit=1`
  );
  if (existing?.[0]?.video_url) {
    return {
      deduplicated: true,
      signedUploadUrl: null,
      cdnUrl: existing[0].video_url,
      sha256,
      sizeBytes: Number(existing[0].media_size_bytes) || Number(sizeBytes) || 0,
    };
  }

  // 2. Storage quota guard (850 MB ceiling)
  const usage = await getStorageUsageDb();
  if (usage.usedBytes + Number(sizeBytes || 0) > MAX_STORAGE_QUOTA_BYTES) {
    const err = new Error(
      `Limite seguro de armazenamento Supabase (${usage.limitMb} MB) atingido (${usage.usedMb} MB usados).`
    );
    err.status = 413;
    throw err;
  }

  // 3. Create Supabase Storage signed upload URL (bypasses Vercel 4.5MB limit, up to 250MB)
  const objectPath = `${sha256}${ext}`;
  const signRes = await fetch(`${url}/storage/v1/object/upload/sign/videos-9-16/${objectPath}`, {
    method: 'POST',
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      'x-upsert': 'true',
    },
    body: JSON.stringify({}),
  });
  const signJson = await signRes.json();
  if (!signRes.ok || !signJson?.url) {
    throw new Error(signJson?.message || `Erro ao gerar URL assinada Supabase (${signRes.status}).`);
  }

  const signedUploadUrl = signJson.url.startsWith('http') ? signJson.url : `${url}/storage/v1${signJson.url}`;
  return {
    deduplicated: false,
    signedUploadUrl,
    cdnUrl: `${url}/storage/v1/object/public/videos-9-16/${objectPath}`,
    sha256,
    sizeBytes: Number(sizeBytes) || 0,
  };
}

export async function uploadMediaToSupabaseStorage({ buffer, contentType, ext, sha256 }) {
  const { url, key, enabled } = getSupabaseConfig();
  if (!enabled) throw new Error('Supabase não configurado.');

  // 1. Deduplication check in videos table
  const existing = await sbFetch(
    `videos?media_sha256=eq.${encodeURIComponent(sha256)}&deleted_at=is.null&video_url=not.is.null&select=video_url,media_size_bytes&limit=1`
  );
  if (existing?.[0]?.video_url) {
    return {
      cdnUrl: existing[0].video_url,
      sha256,
      sizeBytes: Number(existing[0].media_size_bytes) || buffer.byteLength,
      deduplicated: true,
    };
  }

  // 2. Storage quota guard
  const usage = await getStorageUsageDb();
  if (usage.usedBytes + buffer.byteLength > MAX_STORAGE_QUOTA_BYTES) {
    const err = new Error(
      `Limite de armazenamento seguro do Supabase (${usage.limitMb} MB) atingido (${usage.usedMb} MB usados).`
    );
    err.status = 413;
    throw err;
  }

  // 3. Upload once to Supabase Storage bucket videos-9-16
  const objectPath = `${sha256}${ext}`;
  const uploadRes = await fetch(`${url}/storage/v1/object/videos-9-16/${objectPath}`, {
    method: 'POST',
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': contentType || 'video/mp4',
      'x-upsert': 'true',
    },
    body: buffer,
  });

  if (!uploadRes.ok) {
    const errText = await uploadRes.text();
    throw new Error(`Falha no upload para Supabase Storage (${uploadRes.status}): ${errText}`);
  }

  return {
    cdnUrl: `${url}/storage/v1/object/public/videos-9-16/${objectPath}`,
    sha256,
    sizeBytes: buffer.byteLength,
    deduplicated: false,
  };
}
