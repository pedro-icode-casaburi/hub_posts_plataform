/**
 * HUB_POSTS_ICODE — Object-Oriented Platform Provider Architecture
 * BasePlatformProvider -> TikTokProvider | YouTubeProvider | InstagramProvider
 */

export class BasePlatformProvider {
  constructor(providerId) {
    if (new.target === BasePlatformProvider) {
      throw new Error('BasePlatformProvider é abstrata e não pode ser instanciada diretamente.');
    }
    this.providerId = providerId;
  }

  requireAccessToken(account) {
    const tokenData = account?.token_data;
    if (!account?.connected || !tokenData?.accessToken) {
      throw new Error(`${this.providerId} não conectado via OAuth 2.0.`);
    }
    return tokenData;
  }

  buildFormattedCaption(video, maxLength = 2200) {
    const tags = Array.isArray(video.hashtags) ? video.hashtags.join(' ') : '';
    return `${video.title || ''}\n${video.caption || ''}\n${tags}`.trim().slice(0, maxLength);
  }

  getAuthUrl() {
    throw new Error(`getAuthUrl() não implementado para ${this.providerId}`);
  }

  async exchangeCode() {
    throw new Error(`exchangeCode() não implementado para ${this.providerId}`);
  }

  async publishShort() {
    throw new Error(`publishShort() não implementado para ${this.providerId}`);
  }
}

export class TikTokProvider extends BasePlatformProvider {
  constructor() {
    super('tiktok');
  }

  getAuthUrl({ state, codeChallenge, redirectUri }) {
    const clientKey = process.env.TIKTOK_CLIENT_KEY;
    if (!clientKey) throw new Error('TIKTOK_CLIENT_KEY não configurada.');
    const params = new URLSearchParams({
      client_key: clientKey,
      scope: process.env.TIKTOK_SCOPES || 'user.info.basic,video.upload,video.publish',
      response_type: 'code',
      redirect_uri: redirectUri,
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    });
    return `https://www.tiktok.com/v2/auth/authorize/?${params.toString()}`;
  }

  async exchangeCode({ code, codeVerifier, redirectUri }) {
    const res = await fetch('https://open.tiktokapis.com/v2/oauth/token/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_key: process.env.TIKTOK_CLIENT_KEY || '',
        client_secret: process.env.TIKTOK_CLIENT_SECRET || '',
        code,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
        code_verifier: codeVerifier || '',
      }),
    });
    const data = await res.json();
    if (!res.ok || !data.access_token) {
      throw new Error(data.error_description || 'Falha OAuth TikTok.');
    }
    let handle = '@tiktok_creator';
    try {
      const u = await fetch(
        'https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,username',
        { headers: { Authorization: `Bearer ${data.access_token}` } }
      );
      const uj = await u.json();
      if (uj?.data?.user?.username) handle = `@${uj.data.user.username}`;
    } catch { /* ignore */ }
    return {
      handle,
      scopes: (process.env.TIKTOK_SCOPES || '').split(',').filter(Boolean),
      token_data: {
        accessToken: data.access_token,
        refreshToken: data.refresh_token,
        openId: data.open_id,
        expiresAt: new Date(Date.now() + (data.expires_in || 86400) * 1000).toISOString(),
      },
    };
  }

  async publishShort(account, video) {
    const tokenData = this.requireAccessToken(account);
    if (!video.videoUrl) {
      throw new Error('TikTok na Vercel requer videoUrl HTTPS verificada (PULL_FROM_URL).');
    }
    const fullTitle = this.buildFormattedCaption(video, 2200).replace(/\n+/g, ' - ');
    const res = await fetch('https://open.tiktokapis.com/v2/post/publish/video/init/', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenData.accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
      },
      body: JSON.stringify({
        post_info: {
          title: fullTitle,
          privacy_level: process.env.TIKTOK_PRIVACY_LEVEL || 'SELF_ONLY',
        },
        source_info: {
          source: 'PULL_FROM_URL',
          video_url: video.videoUrl,
        },
      }),
    });
    const data = await res.json();
    if (!res.ok || (data?.error?.code && data.error.code !== 'ok')) {
      throw new Error(data?.error?.message || `Erro TikTok HTTP ${res.status}`);
    }
    return { remoteId: data.data?.publish_id, syncStatus: 'syncing' };
  }

  async syncStatus(account, remoteId) {
    const tokenData = this.requireAccessToken(account);
    if (!remoteId) return { remoteId: null, syncStatus: 'draft' };
    const res = await fetch('https://open.tiktokapis.com/v2/post/publish/status/fetch/', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenData.accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
      },
      body: JSON.stringify({ publish_id: remoteId }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(`Falha sync TikTok HTTP ${res.status}`);
    const st = data?.data?.status;
    const syncStatus =
      st === 'PUBLISH_COMPLETE' || st === 'SEND_TO_USER_INBOX'
        ? 'published'
        : st === 'FAILED'
          ? 'failed'
          : 'syncing';
    return { remoteId, syncStatus, error: syncStatus === 'failed' ? data?.data?.fail_reason : null };
  }
}

export class YouTubeProvider extends BasePlatformProvider {
  constructor() {
    super('youtube');
  }

  getAuthUrl({ state, codeChallenge, redirectUri }) {
    const clientId = process.env.YOUTUBE_CLIENT_ID;
    if (!clientId) throw new Error('YOUTUBE_CLIENT_ID não configurada.');
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope:
        process.env.YOUTUBE_SCOPES ||
        'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly',
      access_type: 'offline',
      prompt: 'consent',
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  }

  async exchangeCode({ code, codeVerifier, redirectUri }) {
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: process.env.YOUTUBE_CLIENT_ID || '',
        client_secret: process.env.YOUTUBE_CLIENT_SECRET || '',
        code,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
        code_verifier: codeVerifier || '',
      }),
    });
    const data = await res.json();
    if (!res.ok || !data.access_token) {
      throw new Error(data.error_description || 'Falha OAuth YouTube.');
    }
    let handle = 'YouTube Shorts';
    try {
      const ch = await fetch('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', {
        headers: { Authorization: `Bearer ${data.access_token}` },
      });
      const chj = await ch.json();
      if (chj?.items?.[0]?.snippet?.title) handle = chj.items[0].snippet.title;
    } catch { /* ignore */ }
    return {
      handle,
      scopes: (process.env.YOUTUBE_SCOPES || '').split(' ').filter(Boolean),
      token_data: {
        accessToken: data.access_token,
        refreshToken: data.refresh_token,
        expiresAt: new Date(Date.now() + (data.expires_in || 3600) * 1000).toISOString(),
      },
    };
  }

  async publishShort(account, video) {
    const tokenData = this.requireAccessToken(account);
    if (!video.videoUrl) throw new Error('YouTube Shorts requer arquivo de vídeo ou videoUrl acessível.');
    const mediaRes = await fetch(video.videoUrl);
    if (!mediaRes.ok) throw new Error(`Não foi possível baixar videoUrl para upload YouTube (${mediaRes.status}).`);
    const buf = await mediaRes.arrayBuffer();

    const title = video.title.includes('#Shorts') ? video.title : `${video.title} #Shorts`.slice(0, 100);
    const initRes = await fetch(
      'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenData.accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Length': String(buf.byteLength),
          'X-Upload-Content-Type': 'video/mp4',
        },
        body: JSON.stringify({
          snippet: {
            title,
            description: `${video.caption}\n#Shorts`.trim(),
            tags: [...(video.hashtags || []).map((t) => t.replace(/^#/, '')), 'Shorts'],
            categoryId: process.env.YOUTUBE_DEFAULT_CATEGORY_ID || '22',
          },
          status: {
            privacyStatus: process.env.YOUTUBE_DEFAULT_PRIVACY || 'private',
            selfDeclaredMadeForKids: false,
          },
        }),
      }
    );
    const location = initRes.headers.get('location');
    if (!initRes.ok || !location) throw new Error(`Erro ao iniciar upload resumable YouTube (${initRes.status}).`);

    const putRes = await fetch(location, {
      method: 'PUT',
      headers: { 'Content-Type': 'video/mp4' },
      body: buf,
    });
    const putJson = await putRes.json();
    if (!putRes.ok || !putJson.id) throw new Error(putJson?.error?.message || 'Falha no upload YouTube Shorts.');
    return { remoteId: putJson.id, syncStatus: 'published' };
  }

  async syncStatus(account, remoteId) {
    const tokenData = this.requireAccessToken(account);
    if (!remoteId) return { remoteId: null, syncStatus: 'draft' };
    const res = await fetch(
      `https://www.googleapis.com/youtube/v3/videos?part=status,processingDetails&id=${encodeURIComponent(remoteId)}`,
      { headers: { Authorization: `Bearer ${tokenData.accessToken}` } }
    );
    const data = await res.json();
    if (!res.ok) throw new Error(`Falha sync YouTube HTTP ${res.status}`);
    const proc = data?.items?.[0]?.processingDetails?.processingStatus;
    const syncStatus = proc === 'failed' ? 'failed' : proc === 'processing' ? 'syncing' : 'published';
    return { remoteId, syncStatus };
  }
}

export class InstagramProvider extends BasePlatformProvider {
  constructor() {
    super('instagram');
  }

  getAuthUrl({ state, redirectUri }) {
    const appId = process.env.INSTAGRAM_APP_ID;
    if (!appId) throw new Error('INSTAGRAM_APP_ID não configurada.');
    const ver = process.env.INSTAGRAM_GRAPH_VERSION || 'v21.0';
    const params = new URLSearchParams({
      client_id: appId,
      redirect_uri: redirectUri,
      scope: process.env.INSTAGRAM_SCOPES || 'instagram_basic,instagram_content_publish,pages_show_list',
      response_type: 'code',
      state,
    });
    return `https://www.facebook.com/${ver}/dialog/oauth?${params.toString()}`;
  }

  async exchangeCode({ code, redirectUri }) {
    const ver = process.env.INSTAGRAM_GRAPH_VERSION || 'v21.0';
    const qs = new URLSearchParams({
      client_id: process.env.INSTAGRAM_APP_ID || '',
      client_secret: process.env.INSTAGRAM_APP_SECRET || '',
      redirect_uri: redirectUri,
      code,
    });
    const res = await fetch(`https://graph.facebook.com/${ver}/oauth/access_token?${qs.toString()}`);
    const data = await res.json();
    if (!res.ok || !data.access_token) {
      throw new Error(data?.error?.message || 'Falha OAuth Instagram.');
    }
    let igUserId = null;
    let handle = '@instagram_reels';
    const pages = await fetch(
      `https://graph.facebook.com/${ver}/me/accounts?fields=id,name,instagram_business_account{id,username}&access_token=${encodeURIComponent(data.access_token)}`
    );
    const pj = await pages.json();
    for (const page of pj?.data || []) {
      if (page.instagram_business_account?.id) {
        igUserId = page.instagram_business_account.id;
        if (page.instagram_business_account.username) handle = `@${page.instagram_business_account.username}`;
        break;
      }
    }
    return {
      handle,
      scopes: (process.env.INSTAGRAM_SCOPES || '').split(',').filter(Boolean),
      token_data: {
        accessToken: data.access_token,
        igUserId,
        expiresAt: new Date(Date.now() + 60 * 86400 * 1000).toISOString(),
      },
    };
  }

  async publishShort(account, video) {
    const tokenData = this.requireAccessToken(account);
    if (!tokenData.igUserId) throw new Error('igUserId não encontrado na conta Instagram.');
    if (!video.videoUrl) throw new Error('Instagram Graph API exige videoUrl HTTPS pública para Reels.');
    const ver = process.env.INSTAGRAM_GRAPH_VERSION || 'v21.0';
    const caption = this.buildFormattedCaption(video, 2200);
    const createRes = await fetch(`https://graph.facebook.com/${ver}/${tokenData.igUserId}/media`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        media_type: 'REELS',
        video_url: video.videoUrl,
        caption,
        share_to_feed: process.env.INSTAGRAM_SHARE_TO_FEED !== 'false',
        access_token: tokenData.accessToken,
      }),
    });
    const createJson = await createRes.json();
    if (!createRes.ok || !createJson.id) {
      throw new Error(createJson?.error?.message || 'Erro ao criar container Reels.');
    }
    return { remoteId: createJson.id, syncStatus: 'syncing' };
  }

  async syncStatus(account, remoteId) {
    const tokenData = this.requireAccessToken(account);
    if (!remoteId) return { remoteId: null, syncStatus: 'draft' };
    const ver = process.env.INSTAGRAM_GRAPH_VERSION || 'v21.0';
    const res = await fetch(
      `https://graph.facebook.com/${ver}/${encodeURIComponent(remoteId)}?fields=id,status_code,status&access_token=${encodeURIComponent(tokenData.accessToken)}`
    );
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error?.message || `Falha sync Instagram HTTP ${res.status}`);
    if (data.status_code === 'FINISHED' && tokenData.igUserId) {
      const pubRes = await fetch(`https://graph.facebook.com/${ver}/${tokenData.igUserId}/media_publish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ creation_id: remoteId, access_token: tokenData.accessToken }),
      });
      const pubJson = await pubRes.json();
      if (pubRes.ok && pubJson.id) {
        return { remoteId: pubJson.id, syncStatus: 'published' };
      }
    }
    const syncStatus =
      data.status_code === 'ERROR' || data.status_code === 'EXPIRED'
        ? 'failed'
        : data.status_code === 'IN_PROGRESS'
          ? 'syncing'
          : 'published';
    return { remoteId, syncStatus };
  }
}

export class PlatformProviderFactory {
  static _registry = {
    tiktok: new TikTokProvider(),
    youtube: new YouTubeProvider(),
    instagram: new InstagramProvider(),
  };

  static get(providerId) {
    const adapter = this._registry[providerId];
    if (!adapter) throw new Error(`Provedor desconhecido: ${providerId}`);
    return adapter;
  }
}

export function getProviderAuthUrl(provider, params) {
  return PlatformProviderFactory.get(provider).getAuthUrl(params);
}

export function completeProviderOAuth(provider, params) {
  return PlatformProviderFactory.get(provider).exchangeCode(params);
}

export function publishToProvider(provider, account, video) {
  return PlatformProviderFactory.get(provider).publishShort(account, video);
}

export function syncProviderStatus(provider, account, remoteId) {
  return PlatformProviderFactory.get(provider).syncStatus(account, remoteId);
}
