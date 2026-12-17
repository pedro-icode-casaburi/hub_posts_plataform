# HUB_POSTS_ICODE — Instagram Graph API (Reels) Adapter
# Docs: https://developers.facebook.com/products/instagram/apis/

function Get-InstagramAuthUrl {
  param($Config, [string]$State, [string]$RedirectUri)
  $appId = $Config.instagram.appId
  if ([string]::IsNullOrWhiteSpace($appId)) {
    throw "Instagram appId não configurado em backend/config.json."
  }
  $ver = if ($Config.instagram.graphApiVersion) { $Config.instagram.graphApiVersion } else { "v21.0" }
  $scopes = if ($Config.instagram.scopes) { $Config.instagram.scopes } else { "instagram_basic,instagram_content_publish,pages_show_list" }
  $qs = Build-QueryString @{
    client_id     = $appId
    redirect_uri  = $RedirectUri
    scope         = $scopes
    response_type = "code"
    state         = $State
  }
  return "https://www.facebook.com/$ver/dialog/oauth?$qs"
}

function Complete-InstagramOAuth {
  param($Config, [string]$Code, [string]$RedirectUri)
  $ver = if ($Config.instagram.graphApiVersion) { $Config.instagram.graphApiVersion } else { "v21.0" }
  $qs = Build-QueryString @{
    client_id     = $Config.instagram.appId
    client_secret = $Config.instagram.appSecret
    redirect_uri  = $RedirectUri
    code          = $Code
  }
  $resp = Invoke-HttpJson -Method "GET" -Url "https://graph.facebook.com/$ver/oauth/access_token?$qs"
  if (-not $resp.ok -or -not $resp.body.access_token) {
    $msg = if ($resp.body.error.message) { $resp.body.error.message } else { "Falha ao trocar code OAuth Instagram (HTTP $($resp.statusCode))." }
    throw $msg
  }
  $accessToken = $resp.body.access_token

  # Discover linked Instagram Business Account ID via Facebook Pages
  $igUserId = $null
  $handle = "@instagram_business"
  $pagesResp = Invoke-HttpJson -Method "GET" -Url "https://graph.facebook.com/$ver/me/accounts?fields=id,name,instagram_business_account{id,username}&access_token=$([System.Uri]::EscapeDataString($accessToken))"
  if ($pagesResp.ok -and $pagesResp.body.data) {
    foreach ($page in $pagesResp.body.data) {
      if ($page.instagram_business_account -and $page.instagram_business_account.id) {
        $igUserId = $page.instagram_business_account.id
        if ($page.instagram_business_account.username) {
          $handle = "@$($page.instagram_business_account.username)"
        }
        break
      }
    }
  }

  return @{
    accessToken = $accessToken
    igUserId    = $igUserId
    expiresAt   = (Get-Date).AddDays(60).ToUniversalTime().ToString("o")
    handle      = $handle
  }
}

function Publish-InstagramReel {
  param($Config, $TokenData, $Video)
  if (-not $TokenData -or [string]::IsNullOrWhiteSpace($TokenData.accessToken)) {
    throw "Instagram não conectado via OAuth 2.0."
  }
  if ([string]::IsNullOrWhiteSpace($TokenData.igUserId)) {
    throw "Conta Instagram Business vinculada (igUserId) não encontrada no token."
  }
  if ([string]::IsNullOrWhiteSpace($Video.videoUrl)) {
    throw "Instagram Graph API (/media) exige uma videoUrl HTTPS pública para ingestão de Reels."
  }

  $ver = if ($Config.instagram.graphApiVersion) { $Config.instagram.graphApiVersion } else { "v21.0" }
  $igUserId = $TokenData.igUserId
  $accessToken = $TokenData.accessToken

  $tagsText = if ($Video.hashtags -and $Video.hashtags.Count -gt 0) { "`n" + ($Video.hashtags -join " ") } else { "" }
  $caption = ("$($Video.title)`n$($Video.caption)$tagsText").Trim()
  if ($caption.Length -gt 2200) { $caption = $caption.Substring(0, 2200) }

  # Step 1: Create REELS media container
  $shareToFeed = if ($null -ne $Config.instagram.shareToFeed) { [bool]$Config.instagram.shareToFeed } else { $true }
  $createResp = Invoke-HttpJson -Method "POST" -Url "https://graph.facebook.com/$ver/$igUserId/media" -JsonBody @{
    media_type    = "REELS"
    video_url     = $Video.videoUrl
    caption       = $caption
    share_to_feed = $shareToFeed
    access_token  = $accessToken
  }

  if (-not $createResp.ok -or -not $createResp.body.id) {
    $errMsg = if ($createResp.body.error.message) { $createResp.body.error.message } else { "Falha ao criar container Reels (HTTP $($createResp.statusCode))." }
    throw $errMsg
  }

  $creationId = $createResp.body.id

  # Step 2: Poll container status until FINISHED (up to ~60s)
  $ready = $false
  for ($i = 0; $i -lt 15; $i++) {
    Start-Sleep -Seconds 4
    $statusResp = Invoke-HttpJson -Method "GET" -Url "https://graph.facebook.com/$ver/$creationId?fields=status_code,status&access_token=$([System.Uri]::EscapeDataString($accessToken))"
    if ($statusResp.ok) {
      $code = $statusResp.body.status_code
      if ($code -eq "FINISHED") {
        $ready = $true
        break
      } elseif ($code -eq "ERROR" -or $code -eq "EXPIRED") {
        throw "Processamento do Reel falhou no Instagram ($code): $($statusResp.body.status)"
      }
    }
  }

  if (-not $ready) {
    return @{
      remoteId   = $creationId
      syncStatus = "syncing"
    }
  }

  # Step 3: Publish container
  $pubResp = Invoke-HttpJson -Method "POST" -Url "https://graph.facebook.com/$ver/$igUserId/media_publish" -JsonBody @{
    creation_id  = $creationId
    access_token = $accessToken
  }

  if (-not $pubResp.ok -or -not $pubResp.body.id) {
    $errMsg = if ($pubResp.body.error.message) { $pubResp.body.error.message } else { "Falha ao publicar container Reels (HTTP $($pubResp.statusCode))." }
    throw $errMsg
  }

  return @{
    remoteId   = $pubResp.body.id
    syncStatus = "published"
  }
}

function Sync-InstagramReel {
  param($Config, $TokenData, [string]$MediaId)
  if (-not $TokenData -or [string]::IsNullOrWhiteSpace($TokenData.accessToken)) {
    throw "Instagram não conectado."
  }
  if ([string]::IsNullOrWhiteSpace($MediaId)) {
    return @{ syncStatus = "draft"; remoteId = $null }
  }
  $ver = if ($Config.instagram.graphApiVersion) { $Config.instagram.graphApiVersion } else { "v21.0" }
  $resp = Invoke-HttpJson -Method "GET" -Url "https://graph.facebook.com/$ver/$MediaId?fields=id,media_type,status_code,permalink&access_token=$([System.Uri]::EscapeDataString($TokenData.accessToken))"
  if (-not $resp.ok) {
    throw "Falha ao sincronizar status Instagram (HTTP $($resp.statusCode))."
  }
  if ($resp.body.status_code) {
    $st = switch ($resp.body.status_code) {
      "FINISHED"    { "published" }
      "IN_PROGRESS" { "syncing" }
      "ERROR"       { "failed" }
      default       { "syncing" }
    }
    return @{ remoteId = $MediaId; syncStatus = $st }
  }
  return @{ remoteId = $MediaId; syncStatus = "published" }
}
