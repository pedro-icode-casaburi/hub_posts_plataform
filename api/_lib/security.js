/**
 * HUB_POSTS_ICODE — Server-Side Cyber-Security Utilities (Vercel / Node 18+)
 * - AES-256-GCM at-rest token encryption (zero hardcoded keys)
 * - Strict HTTPS CDN URL & Anti-SSRF validation
 * - Control-char sanitization & privacy-preserving IP hashing
 */

import crypto from 'node:crypto';

const EPHEMERAL_FALLBACK = crypto.randomBytes(32).toString('hex');

export function getCsrfSigningKey() {
  const raw = process.env.CSRF_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || EPHEMERAL_FALLBACK;
  return crypto.createHash('sha256').update(`csrf:${raw}`).digest();
}

function getVaultKey() {
  const raw = process.env.VAULT_ENCRYPTION_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || EPHEMERAL_FALLBACK;
  return crypto.createHash('sha256').update(`vault:${raw}`).digest(); // 32 bytes for AES-256-GCM
}

export function encryptTokenData(tokenObj) {
  if (!tokenObj) return null;
  const key = getVaultKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = JSON.stringify(tokenObj);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    alg: 'AES-256-GCM',
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ct: encrypted.toString('base64'),
  };
}

export function decryptTokenData(stored) {
  if (!stored) return null;
  if (stored.alg !== 'AES-256-GCM' || !stored.ct || !stored.iv || !stored.tag) {
    return stored; // Backward-compatible read if legacy row exists
  }
  const key = getVaultKey();
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(stored.iv, 'base64')
  );
  decipher.setAuthTag(Buffer.from(stored.tag, 'base64'));
  const plain = Buffer.concat([
    decipher.update(Buffer.from(stored.ct, 'base64')),
    decipher.final(),
  ]);
  return JSON.parse(plain.toString('utf8'));
}

export function sanitizeTextField(val, maxLen = 2200) {
  return String(val || '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLen);
}

export function hashClientIp(req) {
  const fwd = req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown';
  const ip = String(fwd).split(',')[0].trim();
  return crypto.createHash('sha256').update(ip).digest('hex').slice(0, 16);
}

const PRIVATE_IP_PATTERNS = [
  /^localhost$/i,
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^0\.0\.0\.0$/,
  /^\[?::1\]?$/,
  /^\[?fe80:/i,
  /^\[?fc00:/i,
  /^\[?fd/i,
];

export function validateCdnVideoUrl(rawUrl) {
  if (!rawUrl) return { valid: true, url: null };
  let parsed;
  try {
    parsed = new URL(String(rawUrl).trim());
  } catch {
    return { valid: false, reason: 'URL de vídeo CDN inválida.' };
  }
  if (parsed.protocol !== 'https:') {
    return { valid: false, reason: 'Por segurança, a URL do CDN deve usar HTTPS.' };
  }
  const host = parsed.hostname;
  if (PRIVATE_IP_PATTERNS.some((re) => re.test(host))) {
    return { valid: false, reason: 'Host privado/interno bloqueado por proteção anti-SSRF.' };
  }
  return { valid: true, url: parsed.toString() };
}
