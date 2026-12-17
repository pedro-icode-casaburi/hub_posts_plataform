/**
 * HUB_POSTS_ICODE — Input, URL & Short-Form Viral Video Validators
 */

import { PLATFORMS, SECURITY_POLICY } from '../config/security.js';

export function validateApiBaseUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return { valid: false, reason: 'URL do backend não pode ser vazia.' };
  }
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  try {
    const parsed = new URL(trimmed);
    const isLocal = SECURITY_POLICY.DEV_LOCALHOST_HOSTS.includes(parsed.hostname);
    if (parsed.protocol === 'https:') {
      return { valid: true, normalized: trimmed };
    }
    if (parsed.protocol === 'http:' && isLocal) {
      return { valid: true, normalized: trimmed };
    }
    return {
      valid: false,
      reason: 'Por segurança, apenas HTTPS é permitido (HTTP apenas em localhost).',
    };
  } catch {
    return { valid: false, reason: 'Formato de URL inválido.' };
  }
}

export function sanitizeHashtags(raw) {
  if (!raw) return [];
  const tags = String(raw)
    .split(/[\s,]+/)
    .map((t) => t.trim().replace(/[^a-zA-Z0-9_\u00C0-\u024F#]/g, ''))
    .filter(Boolean)
    .map((t) => (t.startsWith('#') ? t : `#${t}`))
    .slice(0, SECURITY_POLICY.MAX_HASHTAGS);

  return [...new Set(tags)];
}

/**
 * Inspects file magic bytes to prevent spoofed MIME types (e.g., executable renamed to .mp4).
 */
export async function inspectVideoMagicBytes(file) {
  const slice = file.slice(0, 16);
  const buffer = await slice.arrayBuffer();
  const bytes = new Uint8Array(buffer);

  // MP4 / MOV: 'ftyp' at offset 4..7
  const isFtyp =
    bytes.length >= 8 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70;

  // WebM / Matroska: 0x1A 0x45 0xDF 0xA3
  const isWebm =
    bytes.length >= 4 &&
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3;

  return isFtyp || isWebm;
}

/**
 * Extracts duration and dimensions from a local video File using an off-DOM video element.
 */
export function probeVideoMetadata(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;

    const cleanup = () => URL.revokeObjectURL(url);

    video.onloadedmetadata = () => {
      const duration = Math.round(video.duration || 0);
      const width = video.videoWidth || 0;
      const height = video.videoHeight || 0;
      cleanup();
      resolve({ duration, width, height });
    };

    video.onerror = () => {
      cleanup();
      reject(new Error('Não foi possível ler os metadados do vídeo.'));
    };

    video.src = url;
  });
}

/**
 * Validates that a video qualifies as a short-form viral video for the selected platforms.
 */
export function validateShortVideoPayload({ title, caption, durationSec, width, height, platforms, videoUrl }) {
  const errors = [];
  const warnings = [];
  let firstInvalidField = null;

  if (videoUrl) {
    try {
      const parsed = new URL(String(videoUrl).trim());
      if (parsed.protocol !== 'https:') {
        errors.push('Por segurança, a URL do CDN do vídeo deve usar HTTPS.');
        firstInvalidField = 'videoUrl';
      } else if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.)/i.test(parsed.hostname)) {
        errors.push('URL CDN privada/interna bloqueada por proteção anti-SSRF.');
        firstInvalidField = 'videoUrl';
      }
    } catch {
      errors.push('Formato inválido na URL pública do vídeo (CDN).');
      firstInvalidField = 'videoUrl';
    }
  }

  const cleanTitle = String(title || '').trim();
  if (!cleanTitle || cleanTitle.length < 3) {
    errors.push('O título é obrigatório e deve ter pelo menos 3 caracteres.');
    if (!firstInvalidField) firstInvalidField = 'title';
  }
  if (cleanTitle.length > SECURITY_POLICY.MAX_TITLE_LENGTH) {
    errors.push(`O título excede ${SECURITY_POLICY.MAX_TITLE_LENGTH} caracteres.`);
    if (!firstInvalidField) firstInvalidField = 'title';
  }

  const cleanCaption = String(caption || '').trim();
  if (!cleanCaption) {
    errors.push('A descrição / legenda é obrigatória.');
    if (!firstInvalidField) firstInvalidField = 'caption';
  } else if (cleanCaption.length > SECURITY_POLICY.MAX_CAPTION_LENGTH) {
    errors.push(`A legenda excede ${SECURITY_POLICY.MAX_CAPTION_LENGTH} caracteres.`);
    if (!firstInvalidField) firstInvalidField = 'caption';
  }

  if (!Array.isArray(platforms) || platforms.length === 0) {
    errors.push('Selecione pelo menos uma plataforma de destino.');
    if (!firstInvalidField) firstInvalidField = 'platforms';
  }

  const dur = Number(durationSec);
  if (!Number.isFinite(dur) || dur <= 0) {
    errors.push('A duração do vídeo curto deve ser maior que 0 segundos.');
  } else {
    for (const pId of platforms || []) {
      const spec = PLATFORMS[pId];
      if (spec && dur > spec.maxDurationSec) {
        errors.push(
          `${spec.name} aceita vídeos curtos de até ${spec.maxDurationSec}s (atual: ${dur}s).`
        );
      }
    }
  }

  if (width && height && width > height) {
    warnings.push('Formato horizontal detectado. Vídeos virais curtos performam melhor em 9:16 vertical.');
  }

  return { valid: errors.length === 0, errors, warnings, firstInvalidField };
}
