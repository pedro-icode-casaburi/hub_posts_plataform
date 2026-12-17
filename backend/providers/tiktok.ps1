# HUB_POSTS_ICODE — TikTok Content Posting API v2 Adapter
# Docs: https://developers.tiktok.com/docs/en/content-posting-api-get-started-upload-content

function Get-TikTokAuthUrl {
  param($Config, [string]$State, [string]$CodeChallenge, [string]$RedirectUri)
  $clientKey = $Config.tiktok.clientKey
  if ([string]::IsNullOrWhiteSpace($clientKey)) {
    throw "TikTok clientKey não configurado em backend/config.json."
  }
  $scopes = if ($Config.tiktok.scopes) { $Config.tiktok.scopes } else { "user.info.basic,video.upload,video.publish" }
  $qs = Build-QueryString @{
    client_key            = $clientKey
    scope                 = $scopes
    response_type         = "code"
    redirect_uri          = $RedirectUri
    state                 = $State
    code_challenge        = $CodeChallenge
    code_challenge_method = "S256"
  }
  return "https://www.tiktok.com/v2/auth/authorize/?$qs"
}

function Complete-TikTokOAuth {
  param($Config, [string]$Code, [string]$CodeVerifier, [string]$RedirectUri)
  $resp = Invoke-HttpJson -Method "POST" -Url "https://open.tiktokapis.com/v2/oauth/token/" -FormBody @{
    client_key    = $Config.tiktok.clientKey
    client_secret = $Config.tiktok.clientSecret
    code          = $Code
    grant_type    = "authorization_code"
    redirect_uri  = $RedirectUri
    code_verifier = $CodeVerifier
  }
  if (-not $resp.ok -or -not $resp.body.access_token) {
    $msg = if ($resp.body.error_description) { $resp.body.error_description } else { "Falha ao trocar code OAuth TikTok (HTTP $($resp.statusCode))." }
    throw $msg
  }
  $accessToken = $resp.body.access_token
  $handle = "@tiktok_creator"
  try {
    $userResp = Invoke-HttpJson -Method "GET" -Url "https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,username" -Headers @{
      Authorization = "Bearer $accessToken"
    }
    if ($userResp.ok -and $userResp.body.data.user.username) {
      $handle = "@$($userResp.body.data.user.username)"
    } elseif ($userResp.ok -and $userResp.body.data.user.display_name) {
      $handle = $userResp.body.data.user.display_name
    }
  } catch { }

  return @{
    accessToken  = $accessToken
    refreshToken = $resp.body.refresh_token
    openId       = $resp.body.open_id
    expiresAt    = (Get-Date).AddSeconds([int]($resp.body.expires_in)).ToUniversalTime().ToString("o")
    handle       = $handle
  }
}

function Publish-TikTokVideo {
  param($Config, $TokenData, $Video, [string]$LocalMediaPath)
  if (-not $TokenData -or [string]::IsNullOrWhiteSpace($TokenData.accessToken)) {
    throw "TikTok não conectado via OAuth 2.0 + PKCE."
  }

  $accessToken = $TokenData.accessToken
  $publishMode = if ($Config.tiktok.publishMode -eq "inbox") { "inbox" } else { "direct" }
  $initEndpoint = if ($publishMode -eq "inbox") {
    "https://open.tiktokapis.com/v2/post/publish/inbox/video/init/"
  } else {
    "https://open.tiktokapis.com/v2/post/publish/video/init/"
  }

  $tagsText = if ($Video.hashtags -and $Video.hashtags.Count -gt 0) { " " + ($Video.hashtags -join " ") } else { "" }
  $fullTitle = ("$($Video.title) - $($Video.caption)$tagsText").Trim()
  if ($fullTitle.Length -gt 2200) { $fullTitle = $fullTitle.Substring(0, 2200) }

  $privacy = if ($Config.tiktok.privacyLevel) { $Config.tiktok.privacyLevel } else { "SELF_ONLY" }
  $hasLocalFile = (-not [string]::IsNullOrWhiteSpace($LocalMediaPath)) -and (Test-Path $LocalMediaPath)

  if (-not $hasLocalFile -and [string]::IsNullOrWhiteSpace($Video.videoUrl)) {
    throw "TikTok requer arquivo de vídeo local (.mp4/.mov/.webm) ou videoUrl HTTPS verificada."
  }

  $payload = @{}
  if ($publishMode -eq "direct") {
    $payload["post_info"] = @{
      title                    = $fullTitle
      privacy_level            = $privacy
      disable_duet             = $false
      disable_comment          = $false
      disable_stitch           = $false
      video_cover_timestamp_ms = 1000
    }
  }

  if ($hasLocalFile) {
    $fileBytes = [System.IO.File]::ReadAllBytes($LocalMediaPath)
    $videoSize = $fileBytes.Length
    $chunkSize = [Math]::Min($videoSize, 10485760) # 10 MB chunks
    $totalChunks = [int][Math]::Ceiling($videoSize / [double]$chunkSize)
    $payload["source_info"] = @{
      source            = "FILE_UPLOAD"
      video_size        = $videoSize
      chunk_size        = $chunkSize
      total_chunk_count = $totalChunks
    }
  } else {
    $payload["source_info"] = @{
      source    = "PULL_FROM_URL"
      video_url = $Video.videoUrl
    }
  }

  $initResp = Invoke-HttpJson -Method "POST" -Url $initEndpoint -Headers @{
    Authorization = "Bearer $accessToken"
  } -JsonBody $payload

  if (-not $initResp.ok -or ($initResp.body.error.code -and $initResp.body.error.code -ne "ok")) {
    $errMsg = if ($initResp.body.error.message) { $initResp.body.error.message } else { "Erro TikTok init (HTTP $($initResp.statusCode))." }
    throw $errMsg
  }

  $publishId = $initResp.body.data.publish_id
  $uploadUrl = $initResp.body.data.upload_url

  if ($hasLocalFile -and -not [string]::IsNullOrWhiteSpace($uploadUrl)) {
    $client = New-Object System.Net.Http.HttpClient
    $client.Timeout = [TimeSpan]::FromMinutes(5)
    try {
      $offset = 0
      while ($offset -lt $fileBytes.Length) {
        $len = [Math]::Min($chunkSize, $fileBytes.Length - $offset)
        $chunk = New-Object byte[] $len
        [Array]::Copy($fileBytes, $offset, $chunk, 0, $len)
        $endByte = $offset + $len - 1

        $req = New-Object System.Net.Http.HttpRequestMessage([System.Net.Http.HttpMethod]::Put, $uploadUrl)
        $content = New-Object System.Net.Http.ByteArrayContent(,$chunk)
        $content.Headers.ContentType = [System.Net.Http.Headers.MediaTypeHeaderValue]::Parse("video/mp4")
        $content.Headers.Add("Content-Range", "bytes $offset-$endByte/$($fileBytes.Length)")
        $req.Content = $content

        $putResp = $client.SendAsync($req).GetAwaiter().GetResult()
        if (-not $putResp.IsSuccessStatusCode) {
          throw "Falha no upload de chunk TikTok (HTTP $([int]$putResp.StatusCode))."
        }
        $offset += $len
      }
    } finally {
      $client.Dispose()
    }
  }

  return @{
    remoteId   = $publishId
    syncStatus = "syncing"
  }
}

function Sync-TikTokVideo {
  param($TokenData, [string]$PublishId)
  if (-not $TokenData -or [string]::IsNullOrWhiteSpace($TokenData.accessToken)) {
    throw "TikTok não conectado."
  }
  if ([string]::IsNullOrWhiteSpace($PublishId)) {
    return @{ syncStatus = "draft"; remoteId = $null }
  }

  $resp = Invoke-HttpJson -Method "POST" -Url "https://open.tiktokapis.com/v2/post/publish/status/fetch/" -Headers @{
    Authorization = "Bearer $($TokenData.accessToken)"
  } -JsonBody @{
    publish_id = $PublishId
  }

  if (-not $resp.ok) {
    throw "Falha ao consultar status TikTok (HTTP $($resp.statusCode))."
  }

  $st = $resp.body.data.status
  $mapped = switch ($st) {
    "PUBLISH_COMPLETE"    { "published" }
    "SEND_TO_USER_INBOX"  { "published" }
    "FAILED"              { "failed" }
    default               { "syncing" }
  }

  return @{
    remoteId   = $PublishId
    syncStatus = $mapped
    error      = if ($mapped -eq "failed") { $resp.body.data.fail_reason } else { $null }
  }
}
