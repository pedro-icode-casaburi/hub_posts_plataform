# HUB_POSTS_ICODE — YouTube Data API v3 (Shorts) Adapter
# Docs: https://developers.google.com/youtube/data/reference/rest?hl=pt-br

function Get-YouTubeAuthUrl {
  param($Config, [string]$State, [string]$CodeChallenge, [string]$RedirectUri)
  $clientId = $Config.youtube.clientId
  if ([string]::IsNullOrWhiteSpace($clientId)) {
    throw "YouTube clientId não configurado em backend/config.json."
  }
  $scopes = if ($Config.youtube.scopes) { $Config.youtube.scopes } else { "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly" }
  $qs = Build-QueryString @{
    client_id             = $clientId
    redirect_uri          = $RedirectUri
    response_type         = "code"
    scope                 = $scopes
    access_type           = "offline"
    prompt                = "consent"
    state                 = $State
    code_challenge        = $CodeChallenge
    code_challenge_method = "S256"
  }
  return "https://accounts.google.com/o/oauth2/v2/auth?$qs"
}

function Complete-YouTubeOAuth {
  param($Config, [string]$Code, [string]$CodeVerifier, [string]$RedirectUri)
  $resp = Invoke-HttpJson -Method "POST" -Url "https://oauth2.googleapis.com/token" -FormBody @{
    client_id     = $Config.youtube.clientId
    client_secret = $Config.youtube.clientSecret
    code          = $Code
    grant_type    = "authorization_code"
    redirect_uri  = $RedirectUri
    code_verifier = $CodeVerifier
  }
  if (-not $resp.ok -or -not $resp.body.access_token) {
    $msg = if ($resp.body.error_description) { $resp.body.error_description } else { "Falha ao trocar code OAuth YouTube (HTTP $($resp.statusCode))." }
    throw $msg
  }

  $accessToken = $resp.body.access_token
  $handle = "YouTube Channel"
  try {
    $chResp = Invoke-HttpJson -Method "GET" -Url "https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true" -Headers @{
      Authorization = "Bearer $accessToken"
    }
    if ($chResp.ok -and $chResp.body.items -and $chResp.body.items.Count -gt 0) {
      $handle = $chResp.body.items[0].snippet.title
    }
  } catch { }

  return @{
    accessToken  = $accessToken
    refreshToken = $resp.body.refresh_token
    expiresAt    = (Get-Date).AddSeconds([int]($resp.body.expires_in)).ToUniversalTime().ToString("o")
    handle       = $handle
  }
}

function Publish-YouTubeShort {
  param($Config, $TokenData, $Video, [string]$LocalMediaPath)
  if (-not $TokenData -or [string]::IsNullOrWhiteSpace($TokenData.accessToken)) {
    throw "YouTube não conectado via OAuth 2.0 + PKCE."
  }
  if ([string]::IsNullOrWhiteSpace($LocalMediaPath) -or -not (Test-Path $LocalMediaPath)) {
    throw "YouTube Shorts (videos.insert) requer upload do arquivo de vídeo (.mp4/.mov/.webm)."
  }

  $fileBytes = [System.IO.File]::ReadAllBytes($LocalMediaPath)
  $title = [string]$Video.title
  if ($title -notmatch "#Shorts") {
    $candidate = "$title #Shorts"
    if ($candidate.Length -le 100) { $title = $candidate }
  }

  $tags = @()
  if ($Video.hashtags) {
    $tags = @($Video.hashtags | ForEach-Object { ([string]$_).TrimStart('#') })
  }
  if ($tags -notcontains "Shorts") { $tags += "Shorts" }

  $desc = [string]$Video.caption
  if ($desc -notmatch "#Shorts") { $desc = ("$desc`n#Shorts").Trim() }

  $categoryId = if ($Config.youtube.defaultCategoryId) { $Config.youtube.defaultCategoryId } else { "22" }
  $privacy = if ($Config.youtube.defaultPrivacyStatus) { $Config.youtube.defaultPrivacyStatus } else { "private" }

  $metadata = @{
    snippet = @{
      title       = $title
      description = $desc
      tags        = $tags
      categoryId  = $categoryId
    }
    status = @{
      privacyStatus           = $privacy
      selfDeclaredMadeForKids = $false
    }
  }

  # Step 1: Initialize resumable upload session
  $initResp = Invoke-HttpJson -Method "POST" `
    -Url "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status" `
    -Headers @{
      Authorization             = "Bearer $($TokenData.accessToken)"
      "X-Upload-Content-Length" = [string]$fileBytes.Length
      "X-Upload-Content-Type"   = "video/mp4"
    } -JsonBody $metadata

  if (-not $initResp.ok -or -not $initResp.headers["location"]) {
    $errMsg = if ($initResp.body.error.message) { $initResp.body.error.message } else { "Erro ao iniciar upload resumable YouTube (HTTP $($initResp.statusCode))." }
    throw $errMsg
  }

  $uploadSessionUri = $initResp.headers["location"]

  # Step 2: Upload binary video stream to session URI
  $client = New-Object System.Net.Http.HttpClient
  $client.Timeout = [TimeSpan]::FromMinutes(10)
  try {
    $req = New-Object System.Net.Http.HttpRequestMessage([System.Net.Http.HttpMethod]::Put, $uploadSessionUri)
    $content = New-Object System.Net.Http.ByteArrayContent(,$fileBytes)
    $content.Headers.ContentType = [System.Net.Http.Headers.MediaTypeHeaderValue]::Parse("video/mp4")
    $req.Content = $content

    $putResp = $client.SendAsync($req).GetAwaiter().GetResult()
    $putText = $putResp.Content.ReadAsStringAsync().GetAwaiter().GetResult()
    if (-not $putResp.IsSuccessStatusCode) {
      throw "Falha no upload YouTube Shorts (HTTP $([int]$putResp.StatusCode)): $putText"
    }
    $parsed = ConvertFrom-SafeJson $putText
    return @{
      remoteId   = $parsed.id
      syncStatus = "published"
    }
  } finally {
    $client.Dispose()
  }
}

function Sync-YouTubeShort {
  param($TokenData, [string]$VideoId)
  if (-not $TokenData -or [string]::IsNullOrWhiteSpace($TokenData.accessToken)) {
    throw "YouTube não conectado."
  }
  if ([string]::IsNullOrWhiteSpace($VideoId)) {
    return @{ syncStatus = "draft"; remoteId = $null }
  }
  $resp = Invoke-HttpJson -Method "GET" `
    -Url "https://www.googleapis.com/youtube/v3/videos?part=status,processingDetails&id=$([System.Uri]::EscapeDataString($VideoId))" `
    -Headers @{ Authorization = "Bearer $($TokenData.accessToken)" }

  if (-not $resp.ok) {
    throw "Falha ao consultar status YouTube (HTTP $($resp.statusCode))."
  }
  if (-not $resp.body.items -or $resp.body.items.Count -eq 0) {
    return @{ remoteId = $VideoId; syncStatus = "failed"; error = "Vídeo não encontrado no YouTube." }
  }
  $item = $resp.body.items[0]
  $proc = $item.processingDetails.processingStatus
  $syncStatus = if ($proc -eq "failed") { "failed" } elseif ($proc -eq "processing") { "syncing" } else { "published" }
  return @{
    remoteId   = $VideoId
    syncStatus = $syncStatus
  }
}
