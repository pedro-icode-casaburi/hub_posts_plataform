/**
 * HUB_POSTS_ICODE — Security & Platform Policy Configuration
 * Enforces strict short-form viral video rules and client-side security boundaries.
 */

export const SECURITY_POLICY = Object.freeze({
  MAX_TITLE_LENGTH: 120,
  MAX_CAPTION_LENGTH: 2200,
  MAX_HASHTAGS: 15,
  MAX_FILE_SIZE_MB: 250,
  MAX_FILE_SIZE_BYTES: 250 * 1024 * 1024,
  REQUEST_TIMEOUT_MS: 12000,
  MAX_RETRIES: 2,
  ALLOWED_VIDEO_MIMES: Object.freeze([
    'video/mp4',
    'video/quicktime',
    'video/webm',
  ]),
  ALLOWED_PROTOCOLS: Object.freeze(['https:']),
  DEV_LOCALHOST_HOSTS: Object.freeze(['localhost', '127.0.0.1', '[::1]']),
  CSRF_HEADER: 'X-CSRF-Token',
  IDEMPOTENCY_HEADER: 'Idempotency-Key',
});

export const PLATFORMS = Object.freeze({
  instagram: {
    id: 'instagram',
    name: 'Instagram Reels',
    shortName: 'Reels',
    maxDurationSec: 90,
    recommendedRatio: '9:16',
    color: '#E1306C',
  },
  youtube: {
    id: 'youtube',
    name: 'YouTube Shorts',
    shortName: 'Shorts',
    maxDurationSec: 60,
    recommendedRatio: '9:16',
    color: '#FF0000',
  },
  tiktok: {
    id: 'tiktok',
    name: 'TikTok',
    shortName: 'TikTok',
    maxDurationSec: 180,
    recommendedRatio: '9:16',
    color: '#00F2EA',
  },
});

export const VIDEO_STATUSES = Object.freeze({
  draft: { id: 'draft', label: 'Rascunho', tone: 'neutral' },
  scheduled: { id: 'scheduled', label: 'Agendado', tone: 'warning' },
  syncing: { id: 'syncing', label: 'Sincronizando', tone: 'info' },
  published: { id: 'published', label: 'Publicado', tone: 'success' },
  failed: { id: 'failed', label: 'Falha', tone: 'danger' },
});
