param(
  [int]$Port = 0
)

$ErrorActionPreference = "Stop"
$BackendRoot = $PSScriptRoot
. (Join-Path $BackendRoot "lib\common.ps1")
. (Join-Path $BackendRoot "lib\supabase.ps1")
. (Join-Path $BackendRoot "providers\tiktok.ps1")
. (Join-Path $BackendRoot "providers\youtube.ps1")
. (Join-Path $BackendRoot "providers\instagram.ps1")

$Config = Get-BackendConfig -BackendRoot $BackendRoot
$ListenPort = if ($Port -gt 0) { $Port } elseif ($Config.server.port) { [int]$Config.server.port } else { 8081 }
$AllowedOrigin = if ($Config.server.allowedOrigin) { [string]$Config.server.allowedOrigin } else { "http://localhost:8080" }
$OAuthRedirectUri = if ($Config.server.oauthRedirectUri) { [string]$Config.server.oauthRedirectUri } else { "http://localhost:$ListenPort/oauth/callback" }

$DataDir = Join-Path $BackendRoot "data"
$UploadsDir = Join-Path $BackendRoot "uploads"
Ensure-Directory $DataDir
Ensure-Directory $UploadsDir

$VideosPath = Join-Path $DataDir "videos.json"
$VaultPath = Join-Path $DataDir "vault.json"
$AuditLogPath = Join-Path $DataDir "audit.log"

function Write-ServerLog {
  param([string]$Event, [string]$Detail, [string]$Method = "SYSTEM", [string]$Path = "/v1", [int]$StatusCode = 200, [string]$Provider = $null, [string]$VideoId = $null)
  $line = "[$((Get-Date).ToUniversalTime().ToString('o'))] [$Event] $Method $Path ($StatusCode) - $Detail"
  Write-Host $line
  Add-Content -Path $AuditLogPath -Value $line -Encoding UTF8 -ErrorAction SilentlyContinue
  Push-AuditLogToSupabase -Config $Config -EventType $Event -Method $Method -Path $Path -StatusCode $StatusCode -Detail $Detail -Provider $Provider -VideoId $VideoId
}

$script:Sessions = @{}          # sid -> @{ csrf = ...; createdAt = ... }
$script:PendingOAuth = @{}      # state -> @{ provider = ...; codeVerifier = ...; redirectUri = ... }
$script:IdempotencyCache = @{}  # key -> @{ status = ...; body = ... }

function Get-VideosStore {
  $list = Read-JsonStore -Path $VideosPath -DefaultValue @()
  $arr = New-Object System.Collections.ArrayList
  if ($null -ne $list) {
    foreach ($item in $list) { [void]$arr.Add($item) }
  }
  return ,$arr
}

function Save-VideosStore {
  param($Videos)
  Write-JsonStore -Path $VideosPath -Data @($Videos)
}

function Get-VaultStore {
  $defaultVault = @{
    tiktok    = @{ connected = $false; handle = "Não conectado"; lastSyncAt = $null; tokenData = $null }
    youtube   = @{ connected = $false; handle = "Não conectado"; lastSyncAt = $null; tokenData = $null }
    instagram = @{ connected = $false; handle = "Não conectado"; lastSyncAt = $null; tokenData = $null }
  }
  return Read-JsonStore -Path $VaultPath -DefaultValue $defaultVault
}

function Save-VaultStore {
  param($Vault)
  Write-JsonStore -Path $VaultPath -Data $Vault
}

function Apply-CorsHeaders {
  param([System.Net.HttpListenerContext]$Context)
  $reqOrigin = $Context.Request.Headers["Origin"]
  $res = $Context.Response
  if ($reqOrigin -and $reqOrigin -eq $AllowedOrigin) {
    $res.Headers["Access-Control-Allow-Origin"] = $AllowedOrigin
    $res.Headers["Vary"] = "Origin"
    $res.Headers["Access-Control-Allow-Credentials"] = "true"
    $res.Headers["Access-Control-Allow-Methods"] = "GET, POST, PATCH, DELETE, OPTIONS"
    $res.Headers["Access-Control-Allow-Headers"] = "Content-Type, X-CSRF-Token, Idempotency-Key, X-Filename"
    $res.Headers["Access-Control-Expose-Headers"] = "X-CSRF-Token"
  }
}

function Ensure-SessionAndCsrf {
  param([System.Net.HttpListenerContext]$Context)
  $sidCookie = $Context.Request.Cookies["hp_sid"]
  $sid = if ($sidCookie) { $sidCookie.Value } else { $null }
  if (-not $sid -or -not $script:Sessions.ContainsKey($sid)) {
    $sid = New-RandomToken 24
    $csrf = New-RandomToken 24
    $script:Sessions[$sid] = @{ csrf = $csrf; createdAt = (Get-Date).ToUniversalTime().ToString("o") }
    $Context.Response.Headers.Add("Set-Cookie", "hp_sid=$sid; Path=/; HttpOnly; SameSite=Strict")
  }
  $session = $script:Sessions[$sid]
  return @{ sid = $sid; csrf = $session.csrf }
}

function Assert-CsrfValid {
  param([System.Net.HttpListenerContext]$Context, $SessionInfo)
  $headerToken = $Context.Request.Headers["X-CSRF-Token"]
  if ([string]::IsNullOrWhiteSpace($headerToken) -or $headerToken -ne $SessionInfo.csrf) {
    return $false
  }
  # Rotate CSRF token on validated mutation
  $newCsrf = New-RandomToken 24
  $script:Sessions[$SessionInfo.sid].csrf = $newCsrf
  $Context.Response.Headers["X-CSRF-Token"] = $newCsrf
  return $true
}

function Invoke-VideoPublish {
  param($Video, $Vault)
  $localMedia = if ($Video["localMediaPath"]) { [string]$Video["localMediaPath"] } else { $null }
  $anyPublished = $false
  $anyFailed = $false
  $anySyncing = $false

  foreach ($platId in @("instagram", "youtube", "tiktok")) {
    $pState = $Video["platforms"][$platId]
    if (-not $pState -or -not $pState["enabled"]) { continue }
    $tokenData = $Vault[$platId]["tokenData"]

    try {
      $result = switch ($platId) {
        "tiktok"    { Publish-TikTokVideo -Config $Config -TokenData $tokenData -Video $Video -LocalMediaPath $localMedia }
        "youtube"   { Publish-YouTubeShort -Config $Config -TokenData $tokenData -Video $Video -LocalMediaPath $localMedia }
        "instagram" { Publish-InstagramReel -Config $Config -TokenData $tokenData -Video $Video }
      }
      $pState["remoteId"] = $result.remoteId
      $pState["syncStatus"] = $result.syncStatus
      $pState["error"] = $null
      if ($result.syncStatus -eq "published") { $anyPublished = $true }
      elseif ($result.syncStatus -eq "syncing") { $anySyncing = $true }
    } catch {
      $pState["syncStatus"] = "failed"
      $pState["error"] = $_.Exception.Message
      $anyFailed = $true
    }
  }

  if ($anyFailed -and -not $anyPublished -and -not $anySyncing) { $Video["status"] = "failed" }
  elseif ($anySyncing) { $Video["status"] = "syncing" }
  elseif ($anyPublished) { $Video["status"] = "published" }
  $Video["updatedAt"] = (Get-Date).ToUniversalTime().ToString("o")
  return $Video
}

function Invoke-VideoSync {
  param($Video, $Vault)
  $anySyncing = $false
  $anyFailed = $false
  $anyPublished = $false

  foreach ($platId in @("instagram", "youtube", "tiktok")) {
    $pState = $Video["platforms"][$platId]
    if (-not $pState -or -not $pState["enabled"]) { continue }
    $remoteId = $pState["remoteId"]
    if ([string]::IsNullOrWhiteSpace($remoteId)) { continue }
    $tokenData = $Vault[$platId]["tokenData"]

    try {
      $result = switch ($platId) {
        "tiktok"    { Sync-TikTokVideo -TokenData $tokenData -PublishId $remoteId }
        "youtube"   { Sync-YouTubeShort -TokenData $tokenData -VideoId $remoteId }
        "instagram" { Sync-InstagramReel -Config $Config -TokenData $tokenData -MediaId $remoteId }
      }
      $pState["syncStatus"] = $result.syncStatus
      $pState["error"] = $result.error
      if ($result.syncStatus -eq "published") { $anyPublished = $true }
      elseif ($result.syncStatus -eq "syncing") { $anySyncing = $true }
      elseif ($result.syncStatus -eq "failed") { $anyFailed = $true }
    } catch {
      $pState["error"] = $_.Exception.Message
      $anyFailed = $true
    }
  }

  if ($anySyncing) { $Video["status"] = "syncing" }
  elseif ($anyFailed -and -not $anyPublished) { $Video["status"] = "failed" }
  elseif ($anyPublished) { $Video["status"] = "published" }
  $Video["updatedAt"] = (Get-Date).ToUniversalTime().ToString("o")
  return $Video
}

function Process-DueSchedules {
  $videos = Get-VideosStore
  $vault = Get-VaultStore
  $changed = $false
  $nowUtc = (Get-Date).ToUniversalTime()

  for ($i = 0; $i -lt $videos.Count; $i++) {
    $v = $videos[$i]
    if ($v["status"] -ne "scheduled") { continue }

    $anyDue = $false
    foreach ($platId in @("instagram", "youtube", "tiktok")) {
      $pState = $v["platforms"][$platId]
      if (-not $pState -or -not $pState["enabled"] -or $pState["syncStatus"] -ne "scheduled") { continue }
      $pSchedIso = if ($pState["scheduledAt"]) { $pState["scheduledAt"] } else { $v["scheduledAt"] }
      if (-not [string]::IsNullOrWhiteSpace($pSchedIso)) {
        $schedDt = [DateTime]::Parse($pSchedIso).ToUniversalTime()
        if ($schedDt -le $nowUtc) { $anyDue = $true; break }
      }
    }

    if ($anyDue) {
      $videos[$i] = Invoke-VideoPublish -Video $v -Vault $vault
      Push-VideoToSupabase -Config $Config -Video $videos[$i]
      Write-ServerLog -Event "SCHEDULE_EXECUTED" -Method "SCHEDULER" -Path "/v1/videos/$($v['id'])/publish" -StatusCode 200 -VideoId $v["id"] -Detail "Agendamento disparado automaticamente"
      $changed = $true
    }
  }
  if ($changed) { Save-VideosStore $videos }
}

$Listener = New-Object System.Net.HttpListener
$Prefix = "http://localhost:$ListenPort/"
$Listener.Prefixes.Add($Prefix)
$Listener.Start()

Write-Host "HUB_POSTS_ICODE Live Back-End API listening on $Prefix"
Write-Host "Allowed CORS Origin: $AllowedOrigin"

try {
  while ($Listener.IsListening) {
    $Context = $Listener.GetContext()
    $Req = $Context.Request
    $Method = $Req.HttpMethod.ToUpperInvariant()
    $Path = $Req.Url.AbsolutePath

    Apply-CorsHeaders -Context $Context

    if ($Method -eq "OPTIONS") {
      Send-JsonResponse -Context $Context -StatusCode 204
      continue
    }

    # OAuth 2.0 Callback Route (redirected from TikTok / Google / Meta)
    if ($Method -eq "GET" -and $Path -eq "/oauth/callback") {
      $qs = $Req.QueryString
      $code = $qs["code"]
      $state = $qs["state"]
      $oauthErr = $qs["error"]

      if ($oauthErr) {
        Send-HtmlResponse -Context $Context -StatusCode 400 -Html "<html><body><h3>Erro OAuth: $oauthErr</h3><script>window.opener && window.opener.postMessage({type:'HP_OAUTH_DONE',ok:false,error:'$oauthErr'},'*');window.close();</script></body></html>"
        continue
      }
      if (-not $state -or -not $script:PendingOAuth.ContainsKey($state)) {
        Send-HtmlResponse -Context $Context -StatusCode 400 -Html "<html><body><h3>State OAuth inválido ou expirado.</h3></body></html>"
        continue
      }

      $pending = $script:PendingOAuth[$state]
      $script:PendingOAuth.Remove($state)
      $provider = $pending.provider

      try {
        $tokenData = switch ($provider) {
          "tiktok"    { Complete-TikTokOAuth -Config $Config -Code $code -CodeVerifier $pending.codeVerifier -RedirectUri $pending.redirectUri }
          "youtube"   { Complete-YouTubeOAuth -Config $Config -Code $code -CodeVerifier $pending.codeVerifier -RedirectUri $pending.redirectUri }
          "instagram" { Complete-InstagramOAuth -Config $Config -Code $code -RedirectUri $pending.redirectUri }
        }
        $vault = Get-VaultStore
        $vault[$provider] = @{
          connected  = $true
          handle     = $tokenData.handle
          lastSyncAt = (Get-Date).ToUniversalTime().ToString("o")
          tokenData  = $tokenData
        }
        Save-VaultStore $vault
        Push-PlatformToSupabase -Config $Config -Provider $provider -Entry $vault[$provider]
        Write-ServerLog -Event "OAUTH_CONNECTED" -Detail "$provider conectado como $($tokenData.handle)"

        Send-HtmlResponse -Context $Context -StatusCode 200 -Html @"
<!DOCTYPE html><html><body style="font-family:sans-serif;background:#0b1120;color:#f8fafc;padding:24px;">
<h3>Conexão $provider concluída com segurança!</h3>
<p>Tokens armazenados no Back-End Vault. Esta janela será fechada automaticamente.</p>
<script>
  if (window.opener) {
    window.opener.postMessage({ type: 'HP_OAUTH_DONE', ok: true, provider: '$provider' }, '$AllowedOrigin');
  }
  setTimeout(() => window.close(), 900);
</script>
</body></html>
"@
      } catch {
        $errTxt = ($_.Exception.Message -replace "'", "")
        Send-HtmlResponse -Context $Context -StatusCode 500 -Html "<html><body><h3>Falha OAuth ($provider): $errTxt</h3><script>if(window.opener){window.opener.postMessage({type:'HP_OAUTH_DONE',ok:false,error:'$errTxt'},'$AllowedOrigin');}</script></body></html>"
      }
      continue
    }

    $SessionInfo = Ensure-SessionAndCsrf -Context $Context
    $isMutation = @("POST", "PUT", "PATCH", "DELETE") -contains $Method

    if ($isMutation) {
      if (-not (Assert-CsrfValid -Context $Context -SessionInfo $SessionInfo)) {
        Send-JsonResponse -Context $Context -StatusCode 403 -Body @{ code = "CSRF_INVALID"; message = "X-CSRF-Token ausente ou inválido. Teste /health para inicializar sessão." }
        continue
      }
    }

    try {
      # GET /v1/health
      if ($Method -eq "GET" -and $Path -eq "/v1/health") {
        $sb = Get-SupabaseSettings -Config $Config
        Send-JsonResponse -Context $Context -StatusCode 200 -Body @{
          status      = "ok"
          service     = "HUB_POSTS_ICODE"
          environment = "local"
          branch      = "local"
          supabase    = $sb.enabled
          timestamp   = (Get-Date).ToUniversalTime().ToString("o")
        } -ExtraHeaders @{ "X-CSRF-Token" = $SessionInfo.csrf }
        continue
      }

      # GET /v1/storage/usage
      if ($Method -eq "GET" -and $Path -eq "/v1/storage/usage") {
        $usage = Get-SupabaseStorageUsage -Config $Config
        Send-JsonResponse -Context $Context -StatusCode 200 -Body $usage
        continue
      }

      # POST /v1/media/upload (Upload direto para Supabase Storage com deduplicacao SHA-256 + teto 850MB)
      if ($Method -eq "POST" -and $Path -eq "/v1/media/upload") {
        $bytes = Read-RequestBodyBytes -Request $Req
        if (-not (Test-VideoMagicBytes -Bytes $bytes)) {
          Write-ServerLog -Event "SECURITY_BLOCKED" -Method "POST" -Path "/v1/media/upload" -StatusCode 400 -Detail "Magic bytes invalidos no upload"
          Send-JsonResponse -Context $Context -StatusCode 400 -Body @{ code = "INVALID_MEDIA"; message = "Magic bytes invalidos. Envie MP4, MOV ou WebM." }
          continue
        }
        $ext = switch -Wildcard ($Req.ContentType) {
          "*quicktime*" { ".mov" }
          "*webm*"      { ".webm" }
          default       { ".mp4" }
        }
        $ct = if ($Req.ContentType) { $Req.ContentType } else { "video/mp4" }
        $sb = Get-SupabaseSettings -Config $Config
        if ($sb.enabled) {
          try {
            $up = Upload-MediaToSupabaseStorage -Config $Config -Bytes $bytes -ContentType $ct -Ext $ext
            Write-ServerLog -Event "MEDIA_UPLOADED_CDN" -Method "POST" -Path "/v1/media/upload" -StatusCode 200 -Detail "CDN pronto (dedup=$($up.deduplicated))"
            Send-JsonResponse -Context $Context -StatusCode 200 -Body $up
          } catch {
            $code = if ($_.Exception.Message -like "QUOTA_EXCEEDED*") { 413 } else { 500 }
            Write-ServerLog -Event "MEDIA_UPLOAD_ERR" -Method "POST" -Path "/v1/media/upload" -StatusCode $code -Detail $_.Exception.Message
            Send-JsonResponse -Context $Context -StatusCode $code -Body @{ code = "UPLOAD_FAILED"; message = $_.Exception.Message }
          }
        } else {
          $sha = [System.Security.Cryptography.SHA256]::Create()
          $sha256 = [string](([BitConverter]::ToString($sha.ComputeHash($bytes))).Replace("-", "").ToLowerInvariant())
          $sha.Dispose()
          $destPath = [string](Join-Path $UploadsDir "$sha256$ext")
          $alreadyExists = [bool](Test-Path $destPath)
          if (-not $alreadyExists) { [System.IO.File]::WriteAllBytes($destPath, $bytes) }
          Send-JsonResponse -Context $Context -StatusCode 200 -Body @{
            cdnUrl       = $null
            localPath    = $destPath
            sha256       = $sha256
            sizeBytes    = [long]$bytes.Length
            deduplicated = $alreadyExists
            note         = "Supabase nao configurado: salvo apenas localmente. Configure SUPABASE_URL e SERVICE_ROLE_KEY para gerar URL CDN."
          }
        }
        continue
      }

      # GET /v1/logs (retorna logs persistidos de auditoria)
      if ($Method -eq "GET" -and $Path -eq "/v1/logs") {
        $lines = if (Test-Path $AuditLogPath) { @(Get-Content $AuditLogPath -Tail 50 -Encoding UTF8 | ForEach-Object { [string]$_ }) } else { @() }
        [Array]::Reverse($lines)
        Send-JsonResponse -Context $Context -StatusCode 200 -Body $lines
        continue
      }

      # POST /v1/config/oauth (salva chaves OAuth no backend/config.json sem expor secrets ao browser)
      if ($Method -eq "POST" -and $Path -eq "/v1/config/oauth") {
        $payload = ConvertFrom-SafeJson (Read-RequestBodyString $Req)
        $cfgPath = Join-Path $BackendRoot "config.json"
        if (-not (Test-Path $cfgPath)) {
          Copy-Item (Join-Path $BackendRoot "config.example.json") $cfgPath
        }
        $cfg = Read-JsonStore -Path $cfgPath -DefaultValue $Config

        if ($payload.tiktok) {
          if ($payload.tiktok.clientKey) { $cfg.tiktok.clientKey = [string]$payload.tiktok.clientKey }
          if ($payload.tiktok.clientSecret) { $cfg.tiktok.clientSecret = [string]$payload.tiktok.clientSecret }
        }
        if ($payload.youtube) {
          if ($payload.youtube.clientId) { $cfg.youtube.clientId = [string]$payload.youtube.clientId }
          if ($payload.youtube.clientSecret) { $cfg.youtube.clientSecret = [string]$payload.youtube.clientSecret }
        }
        if ($payload.instagram) {
          if ($payload.instagram.appId) { $cfg.instagram.appId = [string]$payload.instagram.appId }
          if ($payload.instagram.appSecret) { $cfg.instagram.appSecret = [string]$payload.instagram.appSecret }
        }
        if ($payload.supabase) {
          if (-not $cfg.supabase) { $cfg.supabase = @{} }
          if ($payload.supabase.url) { $cfg.supabase.url = [string]$payload.supabase.url }
          if ($payload.supabase.serviceRoleKey) { $cfg.supabase.serviceRoleKey = [string]$payload.supabase.serviceRoleKey }
        }

        Write-JsonStore -Path $cfgPath -Data $cfg
        $script:Config = $cfg
        $Config = $cfg
        Write-ServerLog -Event "CONFIG_SAVED" -Detail "Credenciais OAuth/Supabase atualizadas em backend/config.json"
        Send-JsonResponse -Context $Context -StatusCode 200 -Body @{
          ok      = $true
          message = "Credenciais salvas com segurança no Back-End."
        }
        continue
      }

      # POST /v1/sync/supabase
      if ($Method -eq "POST" -and $Path -eq "/v1/sync/supabase") {
        $videos = Get-VideosStore
        $vault = Get-VaultStore
        $syncRes = Sync-SupabaseBidirectional -Config $Config -LocalVideos $videos -LocalVault $vault
        if ($syncRes.enabled) {
          Save-VideosStore $syncRes.videos
          Save-VaultStore $syncRes.vault
        }
        Send-JsonResponse -Context $Context -StatusCode 200 -Body @{
          ok             = $syncRes.enabled
          direction      = "bidirectional"
          videosCount    = $syncRes.videos.Count
          syncedAt       = (Get-Date).ToUniversalTime().ToString("o")
        }
        continue
      }

      # POST /v1/platforms/:provider/verify (verificação real na API da plataforma)
      if ($Method -eq "POST" -and $Path -match "^/v1/platforms/(tiktok|youtube|instagram)/verify$") {
        $provider = $Matches[1]
        $vault = Get-VaultStore
        $entry = $vault[$provider]
        if (-not $entry -or -not $entry.connected -or -not $entry.tokenData -or [string]::IsNullOrWhiteSpace($entry.tokenData.accessToken)) {
          Write-ServerLog -Event "VERIFY_FAIL" -Detail "$provider não conectado."
          Send-JsonResponse -Context $Context -StatusCode 200 -Body @{
            id          = $provider
            connected   = $false
            handle      = "Não conectado"
            tokenHealth = "Desconectado - Requer OAuth 2.0 real"
          }
          continue
        }

        $token = $entry.tokenData.accessToken
        $verifiedOk = $false
        $verifyErr = $null
        try {
          switch ($provider) {
            "tiktok" {
              $r = Invoke-HttpJson -Method "GET" -Url "https://open.tiktokapis.com/v2/user/info/?fields=open_id,username,display_name" -Headers @{ Authorization = "Bearer $token" }
              if ($r.ok -and $r.body.data.user) {
                $verifiedOk = $true
                if ($r.body.data.user.username) { $entry.handle = "@$($r.body.data.user.username)" }
              } else { $verifyErr = "TikTok HTTP $($r.statusCode)" }
            }
            "youtube" {
              $r = Invoke-HttpJson -Method "GET" -Url "https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true" -Headers @{ Authorization = "Bearer $token" }
              if ($r.ok -and $r.body.items) {
                $verifiedOk = $true
                if ($r.body.items.Count -gt 0) { $entry.handle = $r.body.items[0].snippet.title }
              } else { $verifyErr = "YouTube HTTP $($r.statusCode)" }
            }
            "instagram" {
              $igId = $entry.tokenData.igUserId
              $ver = if ($Config.instagram.graphApiVersion) { $Config.instagram.graphApiVersion } else { "v21.0" }
              $r = Invoke-HttpJson -Method "GET" -Url "https://graph.facebook.com/$ver/$igId`?fields=id,username&access_token=$([System.Uri]::EscapeDataString($token))"
              if ($r.ok -and $r.body.id) {
                $verifiedOk = $true
                if ($r.body.username) { $entry.handle = "@$($r.body.username)" }
              } else { $verifyErr = "Instagram HTTP $($r.statusCode)" }
            }
          }
        } catch {
          $verifyErr = $_.Exception.Message
        }

        $entry.lastSyncAt = (Get-Date).ToUniversalTime().ToString("o")
        if ($verifiedOk) {
          $entry.connected = $true
          $vault[$provider] = $entry
          Save-VaultStore $vault
          Push-PlatformToSupabase -Config $Config -Provider $provider -Entry $entry
          Write-ServerLog -Event "VERIFY_OK" -Detail "$provider verificado ($($entry.handle))"
          Send-JsonResponse -Context $Context -StatusCode 200 -Body @{
            id          = $provider
            connected   = $true
            handle      = $entry.handle
            lastSyncAt  = $entry.lastSyncAt
            tokenHealth = "Verificado na API Oficial"
          }
        } else {
          Write-ServerLog -Event "VERIFY_ERR" -Detail "$provider falhou: $verifyErr"
          Send-JsonResponse -Context $Context -StatusCode 401 -Body @{
            code    = "TOKEN_VERIFY_FAILED"
            message = "Token $provider inválido ou expirado ($verifyErr). Reconecte via OAuth."
          }
        }
        continue
      }

      # POST /v1/platforms/:provider/disconnect
      if ($Method -eq "POST" -and $Path -match "^/v1/platforms/(tiktok|youtube|instagram)/disconnect$") {
        $provider = $Matches[1]
        $vault = Get-VaultStore
        $vault[$provider] = @{
          connected  = $false
          handle     = "Não conectado"
          lastSyncAt = (Get-Date).ToUniversalTime().ToString("o")
          tokenData  = $null
        }
        Save-VaultStore $vault
        Push-PlatformToSupabase -Config $Config -Provider $provider -Entry $vault[$provider]
        Write-ServerLog -Event "OAUTH_DISCONNECTED" -Detail "$provider desconectado e token removido do Vault."
        Send-JsonResponse -Context $Context -StatusCode 200 -Body @{
          id          = $provider
          connected   = $false
          handle      = "Não conectado"
          tokenHealth = "Desconectado pelo usuário"
        }
        continue
      }

      # GET /v1/platforms
      if ($Method -eq "GET" -and $Path -eq "/v1/platforms") {
        $vault = Get-VaultStore
        $defs = @(
          @{ id = "instagram"; name = "Instagram Reels" },
          @{ id = "youtube"; name = "YouTube Shorts" },
          @{ id = "tiktok"; name = "TikTok" }
        )
        $out = @()
        foreach ($d in $defs) {
          $entry = $vault[$d.id]
          $configured = switch ($d.id) {
            "tiktok"    { -not [string]::IsNullOrWhiteSpace($Config.tiktok.clientKey) }
            "youtube"   { -not [string]::IsNullOrWhiteSpace($Config.youtube.clientId) }
            "instagram" { -not [string]::IsNullOrWhiteSpace($Config.instagram.appId) }
          }
          $out += @{
            id          = $d.id
            name        = $d.name
            handle      = if ($entry.handle) { $entry.handle } else { "Não conectado" }
            connected   = [bool]$entry.connected
            configured  = $configured
            redirectUri = $OAuthRedirectUri
            lastSyncAt  = $entry.lastSyncAt
            tokenHealth = if ($entry.connected) { "OK (Backend Vault)" } elseif ($configured) { "Pronto p/ OAuth2+PKCE" } else { "Faltam App Keys" }
          }
        }
        Send-JsonResponse -Context $Context -StatusCode 200 -Body $out
        continue
      }

      # POST /v1/platforms/:provider/oauth/init
      if ($Method -eq "POST" -and $Path -match "^/v1/platforms/(tiktok|youtube|instagram)/oauth/init$") {
        $provider = $Matches[1]
        $body = ConvertFrom-SafeJson (Read-RequestBodyString $Req)
        $state = if ($body.state) { [string]$body.state } else { New-RandomToken 16 }
        $codeVerifier = if ($body.codeVerifier) { [string]$body.codeVerifier } else { $null }
        $codeChallenge = if ($body.codeChallenge) { [string]$body.codeChallenge } else { $null }

        $script:PendingOAuth[$state] = @{
          provider     = $provider
          codeVerifier = $codeVerifier
          redirectUri  = $OAuthRedirectUri
        }

        try {
          $authUrl = switch ($provider) {
            "tiktok"    { Get-TikTokAuthUrl -Config $Config -State $state -CodeChallenge $codeChallenge -RedirectUri $OAuthRedirectUri }
            "youtube"   { Get-YouTubeAuthUrl -Config $Config -State $state -CodeChallenge $codeChallenge -RedirectUri $OAuthRedirectUri }
            "instagram" { Get-InstagramAuthUrl -Config $Config -State $state -RedirectUri $OAuthRedirectUri }
          }
          Write-ServerLog -Event "OAUTH_INIT" -Detail "Fluxo OAuth iniciado para $provider"
          Send-JsonResponse -Context $Context -StatusCode 200 -Body @{
            provider = $provider
            authUrl  = $authUrl
            state    = $state
          }
        } catch {
          Write-ServerLog -Event "OAUTH_CONFIG_MISSING" -Detail "$provider -> $($_.Exception.Message)"
          Send-JsonResponse -Context $Context -StatusCode 400 -Body @{
            code    = "OAUTH_NOT_CONFIGURED"
            message = $_.Exception.Message
          }
        }
        continue
      }

      # GET /v1/videos
      if ($Method -eq "GET" -and $Path -eq "/v1/videos") {
        Process-DueSchedules
        $videos = Get-VideosStore
        $vault = Get-VaultStore
        $syncRes = Sync-SupabaseBidirectional -Config $Config -LocalVideos $videos -LocalVault $vault
        if ($syncRes.enabled) {
          $videos = $syncRes.videos
          Save-VideosStore $videos
          Save-VaultStore $syncRes.vault
        }
        Send-JsonResponse -Context $Context -StatusCode 200 -Body @($videos)
        continue
      }

      # POST /v1/videos
      if ($Method -eq "POST" -and $Path -eq "/v1/videos") {
        $idempKey = $Req.Headers["Idempotency-Key"]
        if ($idempKey -and $script:IdempotencyCache.ContainsKey("POST:/v1/videos:$idempKey")) {
          $cached = $script:IdempotencyCache["POST:/v1/videos:$idempKey"]
          Send-JsonResponse -Context $Context -StatusCode $cached.status -Body $cached.body
          continue
        }

        $payload = ConvertFrom-SafeJson (Read-RequestBodyString $Req)
        $cdnCheck = Test-SafeCdnUrl -Url $payload.videoUrl
        if (-not $cdnCheck.valid) {
          Write-ServerLog -Event "SECURITY_BLOCKED" -Method "POST" -Path "/v1/videos" -StatusCode 400 -Detail $cdnCheck.reason
          Send-JsonResponse -Context $Context -StatusCode 400 -Body @{ code = "INVALID_CDN_URL"; message = $cdnCheck.reason }
          continue
        }
        $id = "vid_" + (New-RandomToken 4).ToUpper()
        $platformsObj = @{}
        foreach ($platId in @("instagram", "youtube", "tiktok")) {
          $enabled = ($payload.platforms -contains $platId)
          $pSched = if ($payload.platformSchedules -and $payload.platformSchedules[$platId]) { $payload.platformSchedules[$platId] } else { $null }
          $pScheduledAt = if ($pSched -and $pSched.scheduledAt) { $pSched.scheduledAt } else { $payload.scheduledAt }
          $pRule = if ($pSched -and $pSched.scheduleRule) { $pSched.scheduleRule } else { $payload.scheduleRule }
          $platformsObj[$platId] = @{
            enabled      = $enabled
            syncStatus   = if ($enabled) { if ($pScheduledAt) { "scheduled" } else { "draft" } } else { "disabled" }
            scheduledAt  = $pScheduledAt
            scheduleRule = $pRule
            remoteId     = $null
            error        = $null
          }
        }

        $item = @{
          id             = $id
          title          = [string]$payload.title
          caption        = [string]$payload.caption
          hashtags       = @($payload.hashtags)
          durationSec    = [int]$payload.durationSec
          aspectRatio    = "9:16"
          videoUrl       = $cdnCheck.url
          mediaSha256    = if ($payload.mediaSha256) { [string]$payload.mediaSha256 } else { $null }
          mediaSizeBytes = if ($payload.mediaSizeBytes) { [long]$payload.mediaSizeBytes } else { 0 }
          localMediaPath = $null
          hasMediaFile   = [bool]($cdnCheck.url)
          viralScore     = 88
          thumbnailColor = "linear-gradient(135deg, #0ea5e9 0%, #6366f1 100%)"
          status         = if ($payload.scheduledAt) { "scheduled" } else { "draft" }
          scheduledAt    = $payload.scheduledAt
          scheduleRule   = $payload.scheduleRule
          timezone       = if ($payload.timezone) { [string]$payload.timezone } else { "America/Sao_Paulo" }
          platforms      = $platformsObj
          updatedAt      = (Get-Date).ToUniversalTime().ToString("o")
        }

        $videos = Get-VideosStore
        $videos.Insert(0, $item)
        Save-VideosStore $videos
        Push-VideoToSupabase -Config $Config -Video $item

        if ($idempKey) {
          $script:IdempotencyCache["POST:/v1/videos:$idempKey"] = @{ status = 201; body = $item }
        }
        Send-JsonResponse -Context $Context -StatusCode 201 -Body $item
        Write-ServerLog -Event "VIDEO_CREATED" -Method "POST" -Path "/v1/videos" -StatusCode 201 -VideoId $id -Detail "Video criado: $($item.title)"
        continue
      }

      # POST /v1/videos/:id/media (Upload binary .mp4/.mov/.webm)
      if ($Method -eq "POST" -and $Path -match "^/v1/videos/([^/]+)/media$") {
        $id = $Matches[1]
        $videos = Get-VideosStore
        $target = $null
        $idx = -1
        for ($i = 0; $i -lt $videos.Count; $i++) {
          if ($videos[$i]["id"] -eq $id) { $target = $videos[$i]; $idx = $i; break }
        }
        if ($null -eq $target) {
          Send-JsonResponse -Context $Context -StatusCode 404 -Body @{ code = "NOT_FOUND"; message = "Vídeo não encontrado." }
          continue
        }

        $bytes = Read-RequestBodyBytes -Request $Req
        if (-not (Test-VideoMagicBytes -Bytes $bytes)) {
          Send-JsonResponse -Context $Context -StatusCode 400 -Body @{ code = "INVALID_MEDIA"; message = "Magic bytes inválidos. Envie MP4, MOV ou WebM válido." }
          continue
        }

        $ext = switch -Wildcard ($Req.ContentType) {
          "*quicktime*" { ".mov" }
          "*webm*"      { ".webm" }
          default       { ".mp4" }
        }
        $destPath = Join-Path $UploadsDir "$id$ext"
        [System.IO.File]::WriteAllBytes($destPath, $bytes)

        $target["localMediaPath"] = $destPath
        $target["hasMediaFile"] = $true

        $sb = Get-SupabaseSettings -Config $Config
        if ($sb.enabled) {
          $ct = if ($Req.ContentType) { $Req.ContentType } else { "video/mp4" }
          $up = Upload-MediaToSupabaseStorage -Config $Config -Bytes $bytes -ContentType $ct -Ext $ext
          $target["videoUrl"] = $up.cdnUrl
          $target["mediaSha256"] = $up.sha256
          $target["mediaSizeBytes"] = $up.sizeBytes
        }

        $target["updatedAt"] = (Get-Date).ToUniversalTime().ToString("o")
        $videos[$idx] = $target
        Save-VideosStore $videos
        Push-VideoToSupabase -Config $Config -Video $target

        Send-JsonResponse -Context $Context -StatusCode 200 -Body $target
        continue
      }

      # PATCH /v1/videos/:id
      if ($Method -eq "PATCH" -and $Path -match "^/v1/videos/([^/]+)$") {
        $id = $Matches[1]
        $payload = ConvertFrom-SafeJson (Read-RequestBodyString $Req)
        $videos = Get-VideosStore
        $idx = -1
        for ($i = 0; $i -lt $videos.Count; $i++) {
          if ($videos[$i]["id"] -eq $id) { $idx = $i; break }
        }
        if ($idx -lt 0) {
          Send-JsonResponse -Context $Context -StatusCode 404 -Body @{ code = "NOT_FOUND"; message = "Vídeo não encontrado." }
          continue
        }

        $v = $videos[$idx]
        if ($payload.ContainsKey("title")) { $v["title"] = [string]$payload.title }
        if ($payload.ContainsKey("caption")) { $v["caption"] = [string]$payload.caption }
        if ($payload.ContainsKey("hashtags")) { $v["hashtags"] = @($payload.hashtags) }
        if ($payload.ContainsKey("durationSec")) { $v["durationSec"] = [int]$payload.durationSec }
        if ($payload.ContainsKey("videoUrl")) { $v["videoUrl"] = $payload.videoUrl }
        if ($payload.ContainsKey("scheduledAt")) { $v["scheduledAt"] = $payload.scheduledAt }
        if ($payload.ContainsKey("timezone")) { $v["timezone"] = [string]$payload.timezone }
        if ($payload.ContainsKey("platforms")) {
          foreach ($platId in @("instagram", "youtube", "tiktok")) {
            $enabled = ($payload.platforms -contains $platId)
            $prev = $v["platforms"][$platId]
            $pSched = if ($payload.platformSchedules -and $payload.platformSchedules[$platId]) { $payload.platformSchedules[$platId] } else { $null }
            $v["platforms"][$platId]["enabled"] = $enabled
            if ($pSched) {
              $v["platforms"][$platId]["scheduledAt"] = $pSched.scheduledAt
              $v["platforms"][$platId]["scheduleRule"] = $pSched.scheduleRule
            }
            if (-not $enabled) { $v["platforms"][$platId]["syncStatus"] = "disabled" }
            elseif ($prev["syncStatus"] -ne "published") {
              $v["platforms"][$platId]["syncStatus"] = if ($v["platforms"][$platId]["scheduledAt"] -or $v["scheduledAt"]) { "scheduled" } else { "draft" }
            }
          }
        }
        $v["updatedAt"] = (Get-Date).ToUniversalTime().ToString("o")
        $videos[$idx] = $v
        Save-VideosStore $videos
        Send-JsonResponse -Context $Context -StatusCode 200 -Body $v
        continue
      }

      # POST /v1/videos/:id/schedule
      if ($Method -eq "POST" -and $Path -match "^/v1/videos/([^/]+)/schedule$") {
        $id = $Matches[1]
        $payload = ConvertFrom-SafeJson (Read-RequestBodyString $Req)
        $videos = Get-VideosStore
        $idx = -1
        for ($i = 0; $i -lt $videos.Count; $i++) {
          if ($videos[$i]["id"] -eq $id) { $idx = $i; break }
        }
        if ($idx -lt 0) {
          Send-JsonResponse -Context $Context -StatusCode 404 -Body @{ code = "NOT_FOUND"; message = "Vídeo não encontrado." }
          continue
        }
        $v = $videos[$idx]
        if ($payload.ContainsKey("title") -and -not [string]::IsNullOrWhiteSpace($payload.title)) { $v["title"] = [string]$payload.title }
        if ($payload.ContainsKey("caption")) { $v["caption"] = [string]$payload.caption }
        if ($payload.ContainsKey("scheduleRule")) { $v["scheduleRule"] = $payload.scheduleRule }
        $v["scheduledAt"] = $payload.scheduledAt
        if ($payload.timezone) { $v["timezone"] = [string]$payload.timezone }
        $v["status"] = "scheduled"
        foreach ($platId in @("instagram", "youtube", "tiktok")) {
          if ($v["platforms"][$platId]["enabled"] -and $v["platforms"][$platId]["syncStatus"] -ne "published") {
            $v["platforms"][$platId]["syncStatus"] = "scheduled"
          }
        }
        $v["updatedAt"] = (Get-Date).ToUniversalTime().ToString("o")
        $videos[$idx] = $v
        Save-VideosStore $videos
        Push-VideoToSupabase -Config $Config -Video $v
        Send-JsonResponse -Context $Context -StatusCode 200 -Body $v
        continue
      }

      # POST /v1/videos/:id/publish
      if ($Method -eq "POST" -and $Path -match "^/v1/videos/([^/]+)/publish$") {
        $id = $Matches[1]
        $idempKey = $Req.Headers["Idempotency-Key"]
        if ($idempKey -and $script:IdempotencyCache.ContainsKey("POST:$Path`:$idempKey")) {
          $cached = $script:IdempotencyCache["POST:$Path`:$idempKey"]
          Send-JsonResponse -Context $Context -StatusCode $cached.status -Body $cached.body
          continue
        }

        $videos = Get-VideosStore
        $idx = -1
        for ($i = 0; $i -lt $videos.Count; $i++) {
          if ($videos[$i]["id"] -eq $id) { $idx = $i; break }
        }
        if ($idx -lt 0) {
          Send-JsonResponse -Context $Context -StatusCode 404 -Body @{ code = "NOT_FOUND"; message = "Vídeo não encontrado." }
          continue
        }
        $vault = Get-VaultStore
        $updated = Invoke-VideoPublish -Video $videos[$idx] -Vault $vault
        $videos[$idx] = $updated
        Save-VideosStore $videos
        Push-VideoToSupabase -Config $Config -Video $updated

        if ($idempKey) {
          $script:IdempotencyCache["POST:$Path`:$idempKey"] = @{ status = 200; body = $updated }
        }
        Send-JsonResponse -Context $Context -StatusCode 200 -Body $updated
        continue
      }

      # POST /v1/videos/:id/sync
      if ($Method -eq "POST" -and $Path -match "^/v1/videos/([^/]+)/sync$") {
        $id = $Matches[1]
        $videos = Get-VideosStore
        $idx = -1
        for ($i = 0; $i -lt $videos.Count; $i++) {
          if ($videos[$i]["id"] -eq $id) { $idx = $i; break }
        }
        if ($idx -lt 0) {
          Send-JsonResponse -Context $Context -StatusCode 404 -Body @{ code = "NOT_FOUND"; message = "Vídeo não encontrado." }
          continue
        }
        $vault = Get-VaultStore
        $updated = Invoke-VideoSync -Video $videos[$idx] -Vault $vault
        $videos[$idx] = $updated
        Save-VideosStore $videos
        Push-VideoToSupabase -Config $Config -Video $updated
        Send-JsonResponse -Context $Context -StatusCode 200 -Body $updated
        continue
      }

      # DELETE /v1/videos/:id
      if ($Method -eq "DELETE" -and $Path -match "^/v1/videos/([^/]+)$") {
        $id = $Matches[1]
        $videos = Get-VideosStore
        $idx = -1
        for ($i = 0; $i -lt $videos.Count; $i++) {
          if ($videos[$i]["id"] -eq $id) { $idx = $i; break }
        }
        if ($idx -ge 0) {
          $localMedia = $videos[$idx]["localMediaPath"]
          if ($localMedia -and (Test-Path $localMedia)) { Remove-Item $localMedia -Force -ErrorAction SilentlyContinue }
          $videos.RemoveAt($idx)
          Save-VideosStore $videos
          Remove-VideoFromSupabase -Config $Config -Id $id
        }
        Send-JsonResponse -Context $Context -StatusCode 204
        continue
      }

      Send-JsonResponse -Context $Context -StatusCode 404 -Body @{ code = "ROUTE_NOT_FOUND"; message = "Rota não encontrada: $Method $Path" }
    } catch {
      Send-JsonResponse -Context $Context -StatusCode 500 -Body @{
        code    = "INTERNAL_ERROR"
        message = $_.Exception.Message
      }
    }
  }
} finally {
  $Listener.Stop()
}
