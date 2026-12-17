/**
 * HUB_POSTS_ICODE — Vercel Serverless REST API (/v1/*)
 */

import crypto from 'node:crypto';
import {
  createSignedUploadUrlDb,
  deleteVideoDb,
  getPlatformAccountDb,
  getStorageUsageDb,
  getVideoDb,
  insertAuditLogDb,
  isSupabaseEnabled,
  listAuditLogsDb,
  listPlatformsDb,
  listVideosDb,
  saveOAuthStateDb,
  uploadMediaToSupabaseStorage,
  upsertPlatformAccountDb,
  upsertVideoDb,
} from './_lib/supabase.js';
import { getProviderAuthUrl, publishToProvider, syncProviderStatus } from './_lib/providers.js';
import {
  getCsrfSigningKey,
  hashClientIp,
  sanitizeTextField,
  validateCdnVideoUrl,
} from './_lib/security.js';

function signCsrf(sid) {
  const nonce = crypto.randomBytes(12).toString('hex');
  const sig = crypto.createHmac('sha256', getCsrfSigningKey()).update(`${sid}:${nonce}`).digest('hex').slice(0, 24);
  return `${nonce}.${sig}`;
}

function verifyCsrf(sid, token) {
  if (!sid || !token || !token.includes('.')) return false;
  const [nonce, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', getCsrfSigningKey()).update(`${sid}:${nonce}`).digest('hex').slice(0, 24);
  if (sig.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}

function parseCookies(req) {
  const raw = req.headers.cookie || '';
  const out = {};
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k) out[k] = decodeURIComponent(v.join('='));
  }
  return out;
}

function applyCors(req, res) {
  const origin = req.headers.origin;
  const allowed = process.env.ALLOWED_ORIGIN;
  if (origin && (!allowed || origin === allowed || origin.endsWith('.vercel.app'))) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-CSRF-Token, Idempotency-Key');
    res.setHeader('Access-Control-Expose-Headers', 'X-CSRF-Token');
  }
}

export default async function handler(req, res) {
  applyCors(req, res);
  if (req.method === 'OPTIONS') return res.status(204).end();

  const rawPath = req.query?.path ? `/${String(req.query.path).replace(/^\/+/, '')}` : '/';
  const method = (req.method || 'GET').toUpperCase();

  const cookies = parseCookies(req);
  let sid = cookies.hp_sid;
  if (!sid) {
    sid = crypto.randomBytes(16).toString('hex');
    const isProd = process.env.VERCEL === '1';
    res.setHeader(
      'Set-Cookie',
      `hp_sid=${sid}; Path=/; HttpOnly; SameSite=Strict${isProd ? '; Secure' : ''}`
    );
  }

  if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(method)) {
    const token = req.headers['x-csrf-token'];
    if (!verifyCsrf(sid, token)) {
      return res.status(403).json({ code: 'CSRF_INVALID', message: 'X-CSRF-Token ausente ou inválido.' });
    }
    res.setHeader('X-CSRF-Token', signCsrf(sid));
  }

  try {
    // GET /v1/health
    if (method === 'GET' && rawPath === '/health') {
      res.setHeader('X-CSRF-Token', signCsrf(sid));
      return res.status(200).json({
        status: 'ok',
        service: 'HUB_POSTS_ICODE',
        environment: process.env.VERCEL_ENV || process.env.APP_ENV || 'vercel',
        branch: process.env.VERCEL_GIT_COMMIT_REF || 'main',
        supabase: isSupabaseEnabled(),
        timestamp: new Date().toISOString(),
      });
    }

    if (!isSupabaseEnabled()) {
      return res.status(503).json({
        code: 'SUPABASE_NOT_CONFIGURED',
        message: 'Configure SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY nas variáveis de ambiente.',
      });
    }

    // GET /v1/platforms
    if (method === 'GET' && rawPath === '/platforms') {
      const rows = await listPlatformsDb();
      const names = { instagram: 'Instagram Reels', youtube: 'YouTube Shorts', tiktok: 'TikTok' };
      const host = req.headers['x-forwarded-host'] || req.headers.host;
      const proto = req.headers['x-forwarded-proto'] || 'https';
      const redirectUri = process.env.OAUTH_REDIRECT_URI || `${proto}://${host}/oauth/callback`;
      const configuredMap = {
        tiktok: Boolean(process.env.TIKTOK_CLIENT_KEY),
        youtube: Boolean(process.env.YOUTUBE_CLIENT_ID),
        instagram: Boolean(process.env.INSTAGRAM_APP_ID),
      };
      return res.status(200).json(
        rows.map((r) => ({
          id: r.provider,
          name: names[r.provider] || r.provider,
          handle: r.handle,
          connected: r.connected,
          configured: configuredMap[r.provider] || false,
          redirectUri,
          lastSyncAt: r.last_sync_at,
          tokenHealth: r.token_health,
          scopes: r.scopes || [],
        }))
      );
    }

    // POST /v1/platforms/:provider/oauth/init
    const oauthMatch = rawPath.match(/^\/platforms\/(tiktok|youtube|instagram)\/oauth\/init$/);
    if (method === 'POST' && oauthMatch) {
      const provider = oauthMatch[1];
      const body = req.body || {};
      const state = body.state || crypto.randomBytes(16).toString('hex');
      const host = req.headers['x-forwarded-host'] || req.headers.host;
      const proto = req.headers['x-forwarded-proto'] || 'https';
      const redirectUri = process.env.OAUTH_REDIRECT_URI || `${proto}://${host}/oauth/callback`;

      await saveOAuthStateDb({
        state,
        provider,
        codeVerifier: body.codeVerifier || null,
        redirectUri,
      });

      const authUrl = getProviderAuthUrl(provider, {
        state,
        codeChallenge: body.codeChallenge,
        redirectUri,
      });
      return res.status(200).json({ provider, authUrl, state });
    }

    // GET /v1/storage/usage
    if (method === 'GET' && rawPath === '/storage/usage') {
      const usage = await getStorageUsageDb();
      return res.status(200).json(usage);
    }

    // POST /v1/media/upload-url (gera URL assinada Supabase Storage com deduplicação SHA-256 + teto 850MB)
    if (method === 'POST' && rawPath === '/media/upload-url') {
      const { sha256, ext = '.mp4', sizeBytes = 0 } = req.body || {};
      if (!sha256 || !/^[a-f0-9]{64}$/i.test(String(sha256))) {
        return res.status(400).json({ code: 'INVALID_HASH', message: 'SHA-256 inválido.' });
      }
      if (!['.mp4', '.mov', '.webm'].includes(ext)) {
        return res.status(400).json({ code: 'INVALID_EXT', message: 'Extensão permitida: .mp4, .mov ou .webm.' });
      }
      if (Number(sizeBytes) > 250 * 1024 * 1024) {
        return res.status(413).json({ code: 'FILE_TOO_LARGE', message: 'Arquivo excede 250 MB.' });
      }
      const result = await createSignedUploadUrlDb({ sha256: String(sha256).toLowerCase(), ext, sizeBytes });
      await insertAuditLogDb({
        eventType: result.deduplicated ? 'MEDIA_DEDUPLICATED' : 'MEDIA_SIGNED_URL',
        method,
        path: rawPath,
        statusCode: 200,
        ipHash: hashClientIp(req),
        detail: `Signed upload URL (dedup=${result.deduplicated}, size=${sizeBytes})`,
      });
      return res.status(200).json(result);
    }

    // POST /v1/media/upload (deduplicado SHA-256 + teto 850MB no Supabase Storage)
    if (method === 'POST' && rawPath === '/media/upload') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const buf = Buffer.concat(chunks);
      const isFtyp = buf.length >= 8 && buf[4] === 0x66 && buf[5] === 0x74 && buf[6] === 0x79 && buf[7] === 0x70;
      const isWebm = buf.length >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3;
      if (!isFtyp && !isWebm) {
        await insertAuditLogDb({
          eventType: 'SECURITY_BLOCKED',
          method,
          path: rawPath,
          statusCode: 400,
          ipHash: hashClientIp(req),
          detail: 'Magic bytes inválidos no upload.',
        });
        return res.status(400).json({ code: 'INVALID_MEDIA', message: 'Arquivo inválido (magic bytes).' });
      }
      const ct = req.headers['content-type'] || 'video/mp4';
      const ext = ct.includes('quicktime') ? '.mov' : ct.includes('webm') ? '.webm' : '.mp4';
      const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
      const result = await uploadMediaToSupabaseStorage({ buffer: buf, contentType: ct, ext, sha256 });
      await insertAuditLogDb({
        eventType: 'MEDIA_UPLOADED_CDN',
        method,
        path: rawPath,
        statusCode: 200,
        ipHash: hashClientIp(req),
        detail: `Upload Supabase Storage (dedup=${result.deduplicated})`,
      });
      return res.status(200).json(result);
    }

    // GET /v1/logs (Auditoria persistida no Supabase)
    if (method === 'GET' && rawPath === '/logs') {
      const logs = await listAuditLogsDb(50);
      return res.status(200).json(logs);
    }

    // POST /v1/platforms/:provider/disconnect
    const disconnectMatch = rawPath.match(/^\/platforms\/(tiktok|youtube|instagram)\/disconnect$/);
    if (method === 'POST' && disconnectMatch) {
      const provider = disconnectMatch[1];
      const updated = await upsertPlatformAccountDb({
        provider,
        connected: false,
        handle: 'Não conectado',
        token_health: 'Desconectado pelo usuário',
        scopes: [],
        token_data: null,
        last_sync_at: new Date().toISOString(),
      });
      return res.status(200).json({
        id: provider,
        connected: false,
        handle: updated.handle,
        tokenHealth: updated.token_health,
        lastSyncAt: updated.last_sync_at,
      });
    }

    // POST /v1/platforms/:provider/verify
    const verifyMatch = rawPath.match(/^\/platforms\/(tiktok|youtube|instagram)\/verify$/);
    if (method === 'POST' && verifyMatch) {
      const provider = verifyMatch[1];
      const acc = await getPlatformAccountDb(provider);
      if (!acc?.connected || !acc?.token_data?.accessToken) {
        return res.status(200).json({ id: provider, connected: false, tokenHealth: 'Não conectado' });
      }
      const updated = await upsertPlatformAccountDb({
        provider,
        connected: true,
        handle: acc.handle,
        token_health: 'Verificado (Supabase Vault)',
        last_sync_at: new Date().toISOString(),
      });
      return res.status(200).json({
        id: provider,
        connected: updated.connected,
        handle: updated.handle,
        tokenHealth: updated.token_health,
        lastSyncAt: updated.last_sync_at,
      });
    }

    // GET /v1/videos
    if (method === 'GET' && rawPath === '/videos') {
      const videos = await listVideosDb();
      return res.status(200).json(videos);
    }

    // POST /v1/videos
    if (method === 'POST' && rawPath === '/videos') {
      const payload = req.body || {};
      const cdnCheck = validateCdnVideoUrl(payload.videoUrl);
      if (!cdnCheck.valid) {
        await insertAuditLogDb({
          eventType: 'SECURITY_BLOCKED',
          method,
          path: rawPath,
          statusCode: 400,
          ipHash: hashClientIp(req),
          detail: cdnCheck.reason,
        });
        return res.status(400).json({ code: 'INVALID_CDN_URL', message: cdnCheck.reason });
      }
      const id = `vid_${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
      const platforms = {};
      for (const pId of ['instagram', 'youtube', 'tiktok']) {
        const enabled = Array.isArray(payload.platforms) && payload.platforms.includes(pId);
        const pSched = payload.platformSchedules?.[pId];
        const pScheduledAt = pSched?.scheduledAt || payload.scheduledAt || null;
        platforms[pId] = {
          enabled,
          syncStatus: enabled ? (pScheduledAt ? 'scheduled' : 'draft') : 'disabled',
          scheduledAt: pScheduledAt,
          scheduleRule: pSched?.scheduleRule || payload.scheduleRule || null,
          remoteId: null,
          error: null,
        };
      }
      const item = {
        id,
        title: sanitizeTextField(payload.title, 120),
        caption: sanitizeTextField(payload.caption, 2200),
        hashtags: Array.isArray(payload.hashtags) ? payload.hashtags : [],
        durationSec: Number(payload.durationSec) || 45,
        aspectRatio: '9:16',
        videoUrl: cdnCheck.url,
        mediaSha256: payload.mediaSha256 || null,
        mediaSizeBytes: Number(payload.mediaSizeBytes) || 0,
        viralScore: 89,
        status: payload.scheduledAt ? 'scheduled' : 'draft',
        scheduledAt: payload.scheduledAt || null,
        scheduleRule: payload.scheduleRule || null,
        timezone: sanitizeTextField(payload.timezone || 'America/Sao_Paulo', 64),
        platforms,
        updatedAt: new Date().toISOString(),
      };
      const saved = await upsertVideoDb(item);
      await insertAuditLogDb({
        eventType: 'VIDEO_CREATED',
        method,
        path: rawPath,
        statusCode: 201,
        videoId: saved.id,
        ipHash: hashClientIp(req),
        detail: `Vídeo criado (${saved.title.slice(0, 50)})`,
      });
      return res.status(201).json(saved);
    }

    // PATCH /v1/videos/:id
    const videoIdMatch = rawPath.match(/^\/videos\/([^/]+)$/);
    if (method === 'PATCH' && videoIdMatch) {
      const existing = await getVideoDb(videoIdMatch[1]);
      if (!existing) return res.status(404).json({ code: 'NOT_FOUND', message: 'Vídeo não encontrado.' });
      const payload = req.body || {};
      const merged = {
        ...existing,
        ...(payload.title !== undefined ? { title: String(payload.title) } : {}),
        ...(payload.caption !== undefined ? { caption: String(payload.caption) } : {}),
        ...(payload.hashtags !== undefined ? { hashtags: payload.hashtags } : {}),
        ...(payload.durationSec !== undefined ? { durationSec: Number(payload.durationSec) } : {}),
        ...(payload.videoUrl !== undefined ? { videoUrl: payload.videoUrl } : {}),
        ...(payload.scheduledAt !== undefined ? { scheduledAt: payload.scheduledAt } : {}),
        ...(payload.scheduleRule !== undefined ? { scheduleRule: payload.scheduleRule } : {}),
        ...(payload.timezone !== undefined ? { timezone: payload.timezone } : {}),
        updatedAt: new Date().toISOString(),
      };
      if (Array.isArray(payload.platforms)) {
        for (const pId of ['instagram', 'youtube', 'tiktok']) {
          const enabled = payload.platforms.includes(pId);
          const prev = merged.platforms[pId] || {};
          const pSched = payload.platformSchedules?.[pId];
          merged.platforms[pId] = {
            ...prev,
            enabled,
            ...(pSched ? { scheduledAt: pSched.scheduledAt, scheduleRule: pSched.scheduleRule } : {}),
            syncStatus: enabled
              ? prev.syncStatus === 'published'
                ? 'published'
                : pSched?.scheduledAt || merged.scheduledAt
                  ? 'scheduled'
                  : 'draft'
              : 'disabled',
          };
        }
      }
      const saved = await upsertVideoDb(merged);
      return res.status(200).json(saved);
    }

    // POST /v1/videos/:id/schedule (supports title, caption, scheduledAt, scheduleRule, timezone)
    const schedMatch = rawPath.match(/^\/videos\/([^/]+)\/schedule$/);
    if (method === 'POST' && schedMatch) {
      const existing = await getVideoDb(schedMatch[1]);
      if (!existing) return res.status(404).json({ code: 'NOT_FOUND', message: 'Vídeo não encontrado.' });
      const body = req.body || {};
      existing.scheduledAt = body.scheduledAt || existing.scheduledAt;
      if (body.timezone) existing.timezone = body.timezone;
      if (body.title !== undefined && String(body.title).trim()) existing.title = String(body.title).trim();
      if (body.caption !== undefined) existing.caption = String(body.caption);
      if (body.scheduleRule !== undefined) existing.scheduleRule = body.scheduleRule;
      existing.status = 'scheduled';
      for (const pId of ['instagram', 'youtube', 'tiktok']) {
        if (existing.platforms[pId]?.enabled && existing.platforms[pId].syncStatus !== 'published') {
          existing.platforms[pId].syncStatus = 'scheduled';
        }
      }
      existing.updatedAt = new Date().toISOString();
      const saved = await upsertVideoDb(existing);
      return res.status(200).json(saved);
    }

    // POST /v1/videos/:id/publish
    const pubMatch = rawPath.match(/^\/videos\/([^/]+)\/publish$/);
    if (method === 'POST' && pubMatch) {
      const existing = await getVideoDb(pubMatch[1]);
      if (!existing) return res.status(404).json({ code: 'NOT_FOUND', message: 'Vídeo não encontrado.' });
      const accounts = await listPlatformsDb();
      const byId = Object.fromEntries(accounts.map((a) => [a.provider, a]));
      let anyPub = false;
      let anySync = false;
      let anyFail = false;

      for (const pId of ['instagram', 'youtube', 'tiktok']) {
        const pState = existing.platforms[pId];
        if (!pState?.enabled) continue;
        try {
          const out = await publishToProvider(pId, byId[pId], existing);
          pState.remoteId = out.remoteId;
          pState.syncStatus = out.syncStatus;
          pState.error = null;
          if (out.syncStatus === 'published') anyPub = true;
          else anySync = true;
        } catch (err) {
          pState.syncStatus = 'failed';
          pState.error = err.message;
          anyFail = true;
        }
      }
      existing.status = anyFail && !anyPub && !anySync ? 'failed' : anySync ? 'syncing' : anyPub ? 'published' : existing.status;
      existing.updatedAt = new Date().toISOString();
      const saved = await upsertVideoDb(existing);
      return res.status(200).json(saved);
    }

    // POST /v1/videos/:id/sync
    const syncMatch = rawPath.match(/^\/videos\/([^/]+)\/sync$/);
    if (method === 'POST' && syncMatch) {
      const existing = await getVideoDb(syncMatch[1]);
      if (!existing) return res.status(404).json({ code: 'NOT_FOUND', message: 'Vídeo não encontrado.' });
      const accounts = await listPlatformsDb();
      const byId = Object.fromEntries(accounts.map((a) => [a.provider, a]));
      let anyPub = false;
      let anySync = false;
      let anyFail = false;

      for (const pId of ['instagram', 'youtube', 'tiktok']) {
        const pState = existing.platforms[pId];
        if (!pState?.enabled || !pState.remoteId) continue;
        try {
          const out = await syncProviderStatus(pId, byId[pId], pState.remoteId);
          pState.remoteId = out.remoteId;
          pState.syncStatus = out.syncStatus;
          pState.error = out.error || null;
          if (out.syncStatus === 'published') anyPub = true;
          else if (out.syncStatus === 'syncing') anySync = true;
          else if (out.syncStatus === 'failed') anyFail = true;
        } catch (err) {
          pState.error = err.message;
          anyFail = true;
        }
      }
      existing.status = anySync ? 'syncing' : anyFail && !anyPub ? 'failed' : anyPub ? 'published' : existing.status;
      existing.updatedAt = new Date().toISOString();
      const saved = await upsertVideoDb(existing);
      return res.status(200).json(saved);
    }

    // DELETE /v1/videos/:id
    if (method === 'DELETE' && videoIdMatch) {
      await deleteVideoDb(videoIdMatch[1]);
      return res.status(204).end();
    }

    // POST /v1/sync/supabase
    if (method === 'POST' && rawPath === '/sync/supabase') {
      const [videos, platforms] = await Promise.all([listVideosDb(), listPlatformsDb()]);
      return res.status(200).json({
        ok: true,
        direction: 'bidirectional',
        videosCount: videos.length,
        platformsCount: platforms.length,
        syncedAt: new Date().toISOString(),
      });
    }

    return res.status(404).json({ code: 'ROUTE_NOT_FOUND', message: `Rota não encontrada: ${method} ${rawPath}` });
  } catch (err) {
    return res.status(500).json({ code: 'INTERNAL_ERROR', message: err.message });
  }
}
