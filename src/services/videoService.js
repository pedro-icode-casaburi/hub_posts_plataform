/**
 * HUB_POSTS_ICODE — Unified Video & Platform Service
 * Switches cleanly between Sandbox Mode (MockBackend) and Live Backend API (HardenedApiClient).
 */

import { apiClient } from './apiClient.js';
import { DIDACTIC_EXAMPLE_VIDEO, mockBackend } from './mockBackend.js';
import { createPkceChallenge } from './oauthPkce.js';

class VideoService {
  constructor() {
    // Sempre inicia em modo Live Back-End API para conexões reais e logs transparentes
    this._mode = 'live';
  }

  getMode() {
    return this._mode;
  }

  setMode(mode) {
    this._mode = mode === 'live' ? 'live' : 'sandbox';
  }

  isLive() {
    return this._mode === 'live';
  }

  async checkHealth() {
    if (!this.isLive()) {
      return { ok: true, mode: 'sandbox', latencyMs: 12 };
    }
    const start = performance.now();
    const res = await apiClient.request('/health', { method: 'GET', retry: false });
    return { ok: true, mode: 'live', latencyMs: Math.round(performance.now() - start), data: res };
  }

  async listVideos() {
    if (!this.isLive()) return mockBackend.listVideos();
    const realVideos = await apiClient.request('/videos', { method: 'GET' });
    const list = Array.isArray(realVideos) ? realVideos : [];
    return [structuredClone(DIDACTIC_EXAMPLE_VIDEO), ...list];
  }

  async listPlatforms() {
    if (!this.isLive()) return mockBackend.listPlatforms();
    return apiClient.request('/platforms', { method: 'GET' });
  }

  async initiatePlatformOAuth(platformId) {
    if (!this.isLive()) {
      throw new Error('Ative o Live Back-End API para conectar contas reais via OAuth 2.0 + PKCE.');
    }
    const pkce = await createPkceChallenge();
    const res = await apiClient.request(`/platforms/${encodeURIComponent(platformId)}/oauth/init`, {
      method: 'POST',
      body: {
        codeChallenge: pkce.codeChallenge,
        codeChallengeMethod: pkce.codeChallengeMethod,
        codeVerifier: pkce.codeVerifier,
        state: pkce.state,
        redirectUri: `${window.location.origin}/oauth/callback`,
      },
    });

    if (!res?.authUrl) {
      throw new Error('Back-End não retornou authUrl OAuth.');
    }

    return new Promise((resolve, reject) => {
      const popup = window.open(res.authUrl, 'hp_oauth', 'width=580,height=700,noopener=no');
      if (!popup) {
        reject(new Error('Pop-up bloqueado pelo navegador. Permita pop-ups para concluir o OAuth 2.0.'));
        return;
      }

      const timeout = setTimeout(() => {
        window.removeEventListener('message', onMsg);
        reject(new Error('Tempo limite do fluxo OAuth excedido (3 min).'));
      }, 180000);

      function onMsg(event) {
        if (event.data?.type !== 'HP_OAUTH_DONE') return;
        clearTimeout(timeout);
        window.removeEventListener('message', onMsg);
        if (event.data.ok) resolve(event.data);
        else reject(new Error(event.data.error || 'Falha na autenticação OAuth.'));
      }

      window.addEventListener('message', onMsg);
    });
  }

  async disconnectPlatform(platformId) {
    if (!this.isLive()) {
      throw new Error('Ative o Live Back-End API para desconectar contas reais.');
    }
    return apiClient.request(`/platforms/${encodeURIComponent(platformId)}/disconnect`, {
      method: 'POST',
    });
  }

  async uploadVideoMedia(id, file) {
    if (!this.isLive() || !file) return null;
    return apiClient.request(`/videos/${encodeURIComponent(id)}/media`, {
      method: 'POST',
      body: file,
      rawContentType: file.type || 'video/mp4',
      headers: {
        'X-Filename': encodeURIComponent(file.name || 'video.mp4'),
      },
      timeoutMs: 120000,
    });
  }

  async uploadMediaToCdn(file) {
    if (!this.isLive() || !file) return null;

    // 1. Tenta fluxo de Signed Upload URL (ideal para Vercel: suporta até 250MB direto no Supabase Storage)
    try {
      const buf = await file.arrayBuffer();
      const digest = await crypto.subtle.digest('SHA-256', buf);
      const sha256 = Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
      const ext = file.type === 'video/quicktime' ? '.mov' : file.type === 'video/webm' ? '.webm' : '.mp4';

      const ticket = await apiClient.request('/media/upload-url', {
        method: 'POST',
        body: { sha256, ext, contentType: file.type || 'video/mp4', sizeBytes: file.size },
        retry: false,
      });

      if (ticket?.deduplicated && ticket?.cdnUrl) {
        return ticket;
      }
      if (ticket?.signedUploadUrl) {
        const putRes = await fetch(ticket.signedUploadUrl, {
          method: 'PUT',
          headers: { 'Content-Type': file.type || 'video/mp4' },
          body: file,
        });
        if (!putRes.ok) {
          throw new Error(`Falha no upload direto ao Supabase Storage (${putRes.status}).`);
        }
        return ticket;
      }
    } catch (err) {
      if (err?.status !== 404) throw err;
    }

    // 2. Fallback para upload via Back-End (/media/upload)
    return apiClient.request('/media/upload', {
      method: 'POST',
      body: file,
      rawContentType: file.type || 'video/mp4',
      headers: {
        'X-Filename': encodeURIComponent(file.name || 'video.mp4'),
      },
      timeoutMs: 180000,
    });
  }

  async getStorageUsage() {
    if (!this.isLive()) return { usedMb: 0, limitMb: 850, percentUsed: 0 };
    return apiClient.request('/storage/usage', { method: 'GET', retry: false });
  }

  async createVideo(payload) {
    if (!this.isLive()) return mockBackend.createVideo(payload);
    return apiClient.request('/videos', {
      method: 'POST',
      body: payload,
    });
  }

  async updateVideo(id, payload) {
    if (!this.isLive()) return mockBackend.updateVideo(id, payload);
    return apiClient.request(`/videos/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: payload,
    });
  }

  async scheduleVideo(id, payloadOrIso, timezone) {
    const body =
      typeof payloadOrIso === 'object' && payloadOrIso !== null
        ? payloadOrIso
        : { scheduledAt: payloadOrIso, timezone };
    if (!this.isLive()) return mockBackend.scheduleVideo(id, body.scheduledAt, body.timezone, body);
    return apiClient.request(`/videos/${encodeURIComponent(id)}/schedule`, {
      method: 'POST',
      body,
    });
  }

  async verifyPlatform(platformId) {
    if (!this.isLive()) return mockBackend.verifyPlatform(platformId);
    return apiClient.request(`/platforms/${encodeURIComponent(platformId)}/verify`, {
      method: 'POST',
    });
  }

  async syncSupabase() {
    if (!this.isLive()) return { ok: true, mode: 'sandbox' };
    return apiClient.request('/sync/supabase', { method: 'POST' });
  }

  async publishNow(id) {
    if (!this.isLive()) return mockBackend.publishNow(id);
    return apiClient.request(`/videos/${encodeURIComponent(id)}/publish`, {
      method: 'POST',
    });
  }

  async syncVideo(id) {
    if (!this.isLive()) return mockBackend.syncVideo(id);
    return apiClient.request(`/videos/${encodeURIComponent(id)}/sync`, {
      method: 'POST',
    });
  }

  async deleteVideo(id) {
    if (!this.isLive()) return mockBackend.deleteVideo(id);
    return apiClient.request(`/videos/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }
}

export const videoService = new VideoService();
