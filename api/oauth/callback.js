/**
 * HUB_POSTS_ICODE — Vercel OAuth 2.0 + PKCE Callback (/oauth/callback)
 */

import { consumeOAuthStateDb, insertAuditLogDb, upsertPlatformAccountDb } from '../_lib/supabase.js';
import { completeProviderOAuth } from '../_lib/providers.js';

export default async function handler(req, res) {
  const { code, state, error } = req.query || {};
  const allowedOrigin = process.env.ALLOWED_ORIGIN || '*';

  if (error) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(400).send(
      `<html><body><h3>Erro OAuth: ${String(error)}</h3><script>window.opener?.postMessage({type:'HP_OAUTH_DONE',ok:false,error:${JSON.stringify(String(error))}},'*');window.close();</script></body></html>`
    );
  }

  const pending = state ? await consumeOAuthStateDb(String(state)) : null;
  if (!pending) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(400).send('<html><body><h3>State OAuth inválido ou expirado.</h3></body></html>');
  }

  try {
    const result = await completeProviderOAuth(pending.provider, {
      code: String(code),
      codeVerifier: pending.code_verifier,
      redirectUri: pending.redirect_uri,
    });

    await upsertPlatformAccountDb({
      provider: pending.provider,
      connected: true,
      handle: result.handle,
      token_health: 'OK (Supabase Vault Criptografado)',
      scopes: result.scopes,
      token_data: result.token_data,
      last_sync_at: new Date().toISOString(),
    });

    await insertAuditLogDb({
      eventType: 'OAUTH_CONNECTED',
      method: 'GET',
      path: '/oauth/callback',
      statusCode: 200,
      provider: pending.provider,
      detail: `Conta ${pending.provider} conectada (${result.handle})`,
    });

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(200).send(`<!DOCTYPE html><html><body style="font-family:sans-serif;background:#0b1120;color:#f8fafc;padding:24px;">
      <h3>Conexão ${pending.provider} concluída!</h3>
      <p>Tokens salvos no Supabase Vault. Fechando janela...</p>
      <script>
        window.opener?.postMessage({ type: 'HP_OAUTH_DONE', ok: true, provider: '${pending.provider}' }, '${allowedOrigin}');
        setTimeout(() => window.close(), 800);
      </script>
    </body></html>`);
  } catch (err) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(500).send(
      `<html><body><h3>Falha OAuth: ${err.message}</h3><script>window.opener?.postMessage({type:'HP_OAUTH_DONE',ok:false,error:${JSON.stringify(err.message)}},'*');</script></body></html>`
    );
  }
}
