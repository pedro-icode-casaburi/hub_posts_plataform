/**
 * HUB_POSTS_ICODE — Offline Fallback (Zero Seed Data)
 * Nenhum dado simulado ou de exemplo é inserido.
 * Todos os vídeos e conexões de contas vêm exclusivamente do Back-End / Supabase.
 */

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
    this._videos = [];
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
        mode: 'OFFLINE',
      });
    }
  }

  async listVideos() {
    this._log('GET', '/videos (sem seed data)', 200);
    return [];
  }

  async listPlatforms() {
    this._log('GET', '/platforms (sem seed data)', 200);
    return structuredClone(this._platforms);
  }

  async verifyPlatform() {
    throw new Error('Conexão e verificação requerem Live Back-End API ativo.');
  }

  async createVideo() {
    throw new Error('Conecte o Back-End API para criar e salvar vídeos no Supabase.');
  }

  async updateVideo() {
    throw new Error('Conecte o Back-End API para atualizar vídeos.');
  }

  async scheduleVideo() {
    throw new Error('Conecte o Back-End API para agendar vídeos.');
  }

  async publishNow() {
    throw new Error('Conecte o Back-End API para publicar vídeos.');
  }

  async syncVideo() {
    throw new Error('Conecte o Back-End API para sincronizar vídeos.');
  }

  async deleteVideo() {
    throw new Error('Conecte o Back-End API para excluir vídeos.');
  }
}

export const mockBackend = new MockBackend();
