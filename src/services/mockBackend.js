/**
 * HUB_POSTS_ICODE — Didactic Example & Offline Fallback (Zero Seed Data)
 * Contém APENAS 1 item exemplar didático (somente leitura) para visualização.
 * Nenhuma conta é simulada como conectada; conexões/desconexões são 100% reais via Back-End.
 */

export const DIDACTIC_EXAMPLE_VIDEO = Object.freeze({
  id: 'EXEMPLO_DIDATICO',
  isExample: true,
  readOnly: true,
  title: '[EXEMPLO DIDÁTICO] Como Estruturar um Vídeo Curto Viral (9:16)',
  caption:
    'Item apenas para visualização e aprendizado: 1) Hook nos primeiros 2s; 2) Vídeo vertical 9:16 (≤60s p/ YouTube Shorts e ≤90s p/ Reels); 3) Agendamento em janela de 1h (Qui/Sex/Sáb 09:00–10:00); 4) Sincronização multi-plataforma via API oficial.',
  hashtags: ['#exemplo', '#shorts', '#reels', '#tiktok', '#didatico'],
  durationSec: 45,
  aspectRatio: '9:16',
  viralScore: 95,
  thumbnailColor: 'linear-gradient(135deg, #0284c7 0%, #4f46e5 100%)',
  status: 'scheduled',
  scheduledAt: null,
  scheduleRule: {
    days: ['thu', 'fri', 'sat'],
    windowStart: '09:00',
    windowEnd: '10:00',
    timezone: 'America/Sao_Paulo',
  },
  timezone: 'America/Sao_Paulo',
  platforms: {
    instagram: { enabled: true, syncStatus: 'draft', remoteId: null },
    youtube: { enabled: true, syncStatus: 'draft', remoteId: null },
    tiktok: { enabled: true, syncStatus: 'draft', remoteId: null },
  },
  updatedAt: null,
});

const INITIAL_PLATFORMS = [
  {
    id: 'instagram',
    name: 'Instagram Reels',
    handle: 'Não conectado',
    connected: false,
    lastSyncAt: null,
    tokenHealth: 'Desconectado — Requer OAuth 2.0 real',
  },
  {
    id: 'youtube',
    name: 'YouTube Shorts',
    handle: 'Não conectado',
    connected: false,
    lastSyncAt: null,
    tokenHealth: 'Desconectado — Requer OAuth 2.0 + PKCE real',
  },
  {
    id: 'tiktok',
    name: 'TikTok',
    handle: 'Não conectado',
    connected: false,
    lastSyncAt: null,
    tokenHealth: 'Desconectado — Requer OAuth 2.0 + PKCE real',
  },
];

class MockBackend {
  constructor() {
    this._videos = [structuredClone(DIDACTIC_EXAMPLE_VIDEO)];
    this._platforms = structuredClone(INITIAL_PLATFORMS);
    this._auditCallback = null;
  }

  setAuditCallback(cb) {
    this._auditCallback = cb;
  }

  _log(method, path, status = 200, detail = '') {
    if (this._auditCallback) {
      this._auditCallback({
        id: crypto.randomUUID().slice(0, 8),
        timestamp: new Date().toISOString(),
        method,
        path,
        status,
        detail,
        durationMs: 0,
        idempotencyKey: null,
        headers: { Accept: 'application/json' },
        mode: 'EXEMPLO',
      });
    }
  }

  async listVideos() {
    this._log('GET', '/videos (somente exemplo didático)', 200);
    return structuredClone(this._videos);
  }

  async listPlatforms() {
    this._log('GET', '/platforms (sem seed data)', 200);
    return structuredClone(this._platforms);
  }

  async verifyPlatform() {
    throw new Error('Conexão e verificação requerem Live Back-End API ativo.');
  }

  async createVideo() {
    throw new Error('Ative o Live Back-End API para criar vídeos reais.');
  }

  async updateVideo() {
    throw new Error('O item exemplar didático é somente leitura.');
  }

  async scheduleVideo() {
    throw new Error('O item exemplar didático é somente leitura.');
  }

  async publishNow() {
    throw new Error('O item exemplar didático é somente leitura.');
  }

  async syncVideo() {
    throw new Error('O item exemplar didático é somente leitura.');
  }

  async deleteVideo() {
    throw new Error('O item exemplar didático não pode ser excluído.');
  }
}

export const mockBackend = new MockBackend();
