# HUB_POSTS_ICODE — Contrato de Integração Back-End & Cyber-Segurança

Este documento define os endpoints REST e os cabeçalhos de segurança esperados pelo Front-End em modo **Live Back-End API**.

## 1. Requisitos de Segurança (Obrigatórios no Back-End)
- **Sessão**: Cookies `HttpOnly; Secure; SameSite=Strict` (`credentials: 'include'` no `fetch`). Não retornar JWTs para armazenamento em `localStorage`.
- **CSRF**: Validar cabeçalho `X-CSRF-Token` em todas as mutações (`POST`, `PATCH`, `DELETE`) e opcionalmente rotacionar via header de resposta `X-CSRF-Token`.
- **Idempotência**: Respeitar o cabeçalho `Idempotency-Key` (UUID v4) em `POST /videos`, `/schedule` e `/publish` para evitar publicações duplicadas em retries.
- **CORS**: Permitir apenas a origem exata do Front-End (`Access-Control-Allow-Credentials: true`), nunca `*`.
- **OAuth 2.0 + PKCE**: Trocar `code` + `code_verifier` exclusivamente no Back-End e armazenar tokens de Instagram/YouTube/TikTok em cofre criptografado (Vault/KMS).

## 2. Endpoints REST (`/v1`)

| Método | Rota | Descrição |
|---|---|---|
| `GET` | `/health` | Healthcheck de conectividade e latência |
| `GET` | `/videos` | Lista de vídeos curtos virais (`9:16`) |
| `POST` | `/videos` | Cria/registra novo vídeo curto (`title`, `caption`, `hashtags`, `durationSec`, `platforms`, `scheduledAt`, `timezone`) |
| `PATCH` | `/videos/:id` | Atualiza metadados e plataformas de destino |
| `POST` | `/videos/:id/schedule` | Agenda publicação (`{ scheduledAt, timezone }`) |
| `POST` | `/videos/:id/publish` | Dispara publicação imediata multi-plataforma |
| `POST` | `/videos/:id/sync` | Sincroniza status remoto com Reels, Shorts e TikTok |
| `DELETE` | `/videos/:id` | Remove vídeo da fila |
| `GET` | `/platforms` | Lista status de conexão das plataformas |
| `POST` | `/platforms/:provider/oauth/init` | Inicia fluxo OAuth 2.0 + PKCE (`codeChallenge`, `state`, `redirectUri`) |
| `POST` | `/videos/:id/media` | Upload binário do arquivo MP4/MOV/WebM com validação de magic bytes |
| `GET` | `/oauth/callback` | Callback OAuth 2.0 que troca `code` + `code_verifier` e grava no Vault |

## 3. Correlação com as APIs Oficiais (Vídeos Curtos 9:16)

| Plataforma | Produto | Fluxo de Upload & Publicação | Sync de Status |
|---|---|---|---|
| **TikTok** | Content Posting API v2 | `POST /v2/post/publish/video/init/` (Direct) ou `/inbox/video/init/` (`FILE_UPLOAD` por chunks PUT ou `PULL_FROM_URL`) | `POST /v2/post/publish/status/fetch/` |
| **YouTube** | Data API v3 (`videos.insert`) | Upload Resumable: `POST /upload/youtube/v3/videos?uploadType=resumable&part=snippet,status` + `PUT` binário (`#Shorts`) | `GET /youtube/v3/videos?part=status,processingDetails` |
| **Instagram** | Graph API (`v21.0`) | 1) `POST /{ig-user-id}/media` (`media_type=REELS`, `video_url`) -> 2) Poll `status_code=FINISHED` -> 3) `POST /{ig-user-id}/media_publish` | `GET /{media-id}?fields=id,media_type,status_code` |

## 4. Como Executar Localmente
1. Copie `backend/config.example.json` para `backend/config.json` e preencha suas chaves OAuth (`tiktok`, `youtube`, `instagram`).
2. Execute `.\start-all.ps1` (ou inicie `.\server.ps1` na porta `8080` e `.\backend\server.ps1` na porta `8081`).
3. No Front-End (`http://localhost:8080`), clique em **Sandbox API** -> selecione **Live Back-End API** (`http://localhost:8081/v1`) -> **Testar /health** -> **Aplicar Configuração**.
