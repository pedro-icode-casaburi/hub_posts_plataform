# HUB_POSTS_ICODE — Supabase Bidirectional Sync (PowerShell 5.1)

function Get-SupabaseSettings {
  param($Config)
  $url = if ($env:SUPABASE_URL) { $env:SUPABASE_URL } elseif ($Config.supabase -and $Config.supabase.url) { $Config.supabase.url } else { "" }
  $key = if ($env:SUPABASE_SERVICE_ROLE_KEY) { $env:SUPABASE_SERVICE_ROLE_KEY } elseif ($Config.supabase -and $Config.supabase.serviceRoleKey) { $Config.supabase.serviceRoleKey } else { "" }
  $url = ([string]$url).TrimEnd('/')
  return @{
    url     = $url
    key     = [string]$key
    enabled = (-not [string]::IsNullOrWhiteSpace($url)) -and (-not [string]::IsNullOrWhiteSpace($key))
  }
}

function Invoke-SupabaseRest {
  param(
    $Sb,
    [string]$Method = "GET",
    [string]$Path,
    $Body = $null,
    [string]$Prefer = "return=representation"
  )
  $headers = @{
    apikey        = $Sb.key
    Authorization = "Bearer $($Sb.key)"
    Prefer        = $Prefer
  }
  return Invoke-HttpJson -Method $Method -Url "$($Sb.url)/rest/v1/$Path" -Headers $headers -JsonBody $Body
}

function Push-PlatformToSupabase {
  param($Config, [string]$Provider, $Entry)
  $sb = Get-SupabaseSettings -Config $Config
  if (-not $sb.enabled) { return }
  $encToken = Protect-VaultTokenData -TokenObj $Entry.tokenData -SecretSeed $sb.key
  $payload = @{
    provider     = $Provider
    connected    = [bool]$Entry.connected
    handle       = [string]$Entry.handle
    token_health = if ($Entry.connected) { "OK (Supabase Vault AES-256)" } else { "Desconectado" }
    token_data   = $encToken
    last_sync_at = $Entry.lastSyncAt
    updated_at   = (Get-Date).ToUniversalTime().ToString("o")
  }
  [void](Invoke-SupabaseRest -Sb $sb -Method "POST" -Path "platform_accounts?on_conflict=provider" -Body $payload -Prefer "resolution=merge-duplicates,return=minimal")
}

function Push-AuditLogToSupabase {
  param($Config, [string]$EventType, [string]$Method, [string]$Path, [int]$StatusCode, [string]$Detail = "", [string]$Provider = $null, [string]$VideoId = $null)
  $sb = Get-SupabaseSettings -Config $Config
  if (-not $sb.enabled) { return }
  try {
    $payload = @{
      event_type  = $EventType
      method      = $Method
      path        = $Path
      status_code = $StatusCode
      provider    = $Provider
      video_id    = $VideoId
      detail      = $Detail
    }
    [void](Invoke-SupabaseRest -Sb $sb -Method "POST" -Path "audit_logs" -Body $payload -Prefer "return=minimal")
  } catch { }
}

function Get-SupabaseStorageUsage {
  param($Config)
  $sb = Get-SupabaseSettings -Config $Config
  $limitBytes = 850 * 1024 * 1024
  if (-not $sb.enabled) {
    return @{ enabled = $false; usedBytes = 0; usedMb = 0; limitMb = 850; percentUsed = 0; uniqueFilesCount = 0 }
  }
  $resp = Invoke-SupabaseRest -Sb $sb -Method "GET" -Path "videos?deleted_at=is.null&media_sha256=not.is.null&select=media_sha256,media_size_bytes"
  $seen = @{}
  if ($resp.ok -and $resp.body) {
    foreach ($r in $resp.body) {
      if ($r.media_sha256 -and -not $seen.ContainsKey($r.media_sha256)) {
        $seen[$r.media_sha256] = [long]$r.media_size_bytes
      }
    }
  }
  [long]$used = 0
  foreach ($v in $seen.Values) { $used += $v }
  return @{
    enabled          = $true
    usedBytes        = $used
    usedMb           = [Math]::Round($used / 1MB, 1)
    limitMb          = 850
    percentUsed      = [Math]::Min(100, [Math]::Round(($used / $limitBytes) * 100, 1))
    uniqueFilesCount = $seen.Count
  }
}

function Upload-MediaToSupabaseStorage {
  param($Config, [byte[]]$Bytes, [string]$ContentType, [string]$Ext)
  $sb = Get-SupabaseSettings -Config $Config
  if (-not $sb.enabled) { return $null }

  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    $hashBytes = $sha.ComputeHash($Bytes)
    $sha256 = ([BitConverter]::ToString($hashBytes)).Replace("-", "").ToLowerInvariant()
  } finally {
    $sha.Dispose()
  }

  # 1. Deduplication check: reuse existing CDN URL if same SHA-256 already stored
  $existing = Invoke-SupabaseRest -Sb $sb -Method "GET" -Path "videos?media_sha256=eq.$sha256&deleted_at=is.null&video_url=not.is.null&select=video_url,media_size_bytes&limit=1"
  if ($existing.ok -and $existing.body -and $existing.body.Count -gt 0 -and $existing.body[0].video_url) {
    return @{
      cdnUrl       = [string]$existing.body[0].video_url
      sha256       = $sha256
      sizeBytes    = [long]$existing.body[0].media_size_bytes
      deduplicated = $true
    }
  }

  # 2. Quota guard (850 MB ceiling)
  $usage = Get-SupabaseStorageUsage -Config $Config
  $limitBytes = 850 * 1024 * 1024
  if (($usage.usedBytes + $Bytes.Length) -gt $limitBytes) {
    throw "QUOTA_EXCEEDED: Limite seguro de armazenamento Supabase (850 MB) atingido ($($usage.usedMb) MB usados)."
  }

  # 3. Upload once to Supabase Storage bucket videos-9-16
  $objectPath = "$sha256$Ext"
  $uploadUrl = "$($sb.url)/storage/v1/object/videos-9-16/$objectPath"
  $client = New-Object System.Net.Http.HttpClient
  $client.Timeout = [TimeSpan]::FromMinutes(5)
  try {
    $req = New-Object System.Net.Http.HttpRequestMessage([System.Net.Http.HttpMethod]::Post, $uploadUrl)
    $req.Headers.TryAddWithoutValidation("apikey", $sb.key) | Out-Null
    $req.Headers.TryAddWithoutValidation("Authorization", "Bearer $($sb.key)") | Out-Null
    $req.Headers.TryAddWithoutValidation("x-upsert", "true") | Out-Null
    $content = New-Object System.Net.Http.ByteArrayContent(,$Bytes)
    $content.Headers.ContentType = [System.Net.Http.Headers.MediaTypeHeaderValue]::Parse($ContentType)
    $req.Content = $content
    $resp = $client.SendAsync($req).GetAwaiter().GetResult()
    if (-not $resp.IsSuccessStatusCode) {
      $errTxt = $resp.Content.ReadAsStringAsync().GetAwaiter().GetResult()
      throw "Falha no upload para Supabase Storage (HTTP $([int]$resp.StatusCode)): $errTxt"
    }
  } finally {
    $client.Dispose()
  }

  return @{
    cdnUrl       = "$($sb.url)/storage/v1/object/public/videos-9-16/$objectPath"
    sha256       = $sha256
    sizeBytes    = $Bytes.Length
    deduplicated = $false
  }
}

function Push-VideoToSupabase {
  param($Config, $Video)
  $sb = Get-SupabaseSettings -Config $Config
  if (-not $sb.enabled) { return }
  $payload = @{
    id              = [string]$Video["id"]
    title           = [string]$Video["title"]
    caption         = [string]$Video["caption"]
    hashtags        = @($Video["hashtags"])
    duration_sec    = [int]$Video["durationSec"]
    aspect_ratio     = if ($Video["aspectRatio"]) { [string]$Video["aspectRatio"] } else { "9:16" }
    video_url        = $Video["videoUrl"]
    media_sha256     = $Video["mediaSha256"]
    media_size_bytes = if ($Video["mediaSizeBytes"]) { [long]$Video["mediaSizeBytes"] } else { 0 }
    viral_score      = if ($Video["viralScore"]) { [int]$Video["viralScore"] } else { 88 }
    thumbnail_color = if ($Video["thumbnailColor"]) { [string]$Video["thumbnailColor"] } else { "linear-gradient(135deg, #0ea5e9 0%, #6366f1 100%)" }
    status          = [string]$Video["status"]
    scheduled_at    = $Video["scheduledAt"]
    schedule_rule   = $Video["scheduleRule"]
    timezone        = [string]$Video["timezone"]
    platforms       = $Video["platforms"]
    updated_at      = if ($Video["updatedAt"]) { [string]$Video["updatedAt"] } else { (Get-Date).ToUniversalTime().ToString("o") }
  }
  [void](Invoke-SupabaseRest -Sb $sb -Method "POST" -Path "videos?on_conflict=id" -Body $payload -Prefer "resolution=merge-duplicates,return=minimal")
}

function Remove-VideoFromSupabase {
  param($Config, [string]$Id)
  $sb = Get-SupabaseSettings -Config $Config
  if (-not $sb.enabled) { return }
  $payload = @{
    deleted_at = (Get-Date).ToUniversalTime().ToString("o")
    updated_at = (Get-Date).ToUniversalTime().ToString("o")
  }
  [void](Invoke-SupabaseRest -Sb $sb -Method "PATCH" -Path "videos?id=eq.$([System.Uri]::EscapeDataString($Id))" -Body $payload -Prefer "return=minimal")
}

function Sync-SupabaseBidirectional {
  param($Config, $LocalVideos, $LocalVault)
  $sb = Get-SupabaseSettings -Config $Config
  if (-not $sb.enabled) {
    return @{ enabled = $false; videos = $LocalVideos; vault = $LocalVault }
  }

  # 1. Bidirectional sync for videos (last-write-wins by updatedAt)
  $remoteResp = Invoke-SupabaseRest -Sb $sb -Method "GET" -Path "videos?deleted_at=is.null&select=*"
  $remoteMap = @{}
  if ($remoteResp.ok -and $remoteResp.body) {
    foreach ($r in $remoteResp.body) {
      $remoteMap[$r.id] = @{
        id             = $r.id
        title          = $r.title
        caption        = $r.caption
        hashtags       = @($r.hashtags)
        durationSec    = [int]$r.duration_sec
        aspectRatio    = $r.aspect_ratio
        videoUrl       = $r.video_url
        localMediaPath = $null
        hasMediaFile   = $false
        viralScore     = [int]$r.viral_score
        thumbnailColor = $r.thumbnail_color
        status         = $r.status
        scheduledAt    = $r.scheduled_at
        scheduleRule   = $r.schedule_rule
        timezone       = $r.timezone
        platforms      = $r.platforms
        updatedAt      = $r.updated_at
      }
    }
  }

  $mergedMap = @{}
  foreach ($lv in $LocalVideos) {
    $id = $lv["id"]
    if ($remoteMap.ContainsKey($id)) {
      $rv = $remoteMap[$id]
      $lTime = [DateTime]::Parse($lv["updatedAt"]).ToUniversalTime()
      $rTime = [DateTime]::Parse($rv["updatedAt"]).ToUniversalTime()
      if ($rTime -gt $lTime) {
        $rv["localMediaPath"] = $lv["localMediaPath"]
        $rv["hasMediaFile"] = $lv["hasMediaFile"]
        $mergedMap[$id] = $rv
      } else {
        $mergedMap[$id] = $lv
        Push-VideoToSupabase -Config $Config -Video $lv
      }
    } else {
      $mergedMap[$id] = $lv
      Push-VideoToSupabase -Config $Config -Video $lv
    }
  }
  foreach ($rid in $remoteMap.Keys) {
    if (-not $mergedMap.ContainsKey($rid)) {
      $mergedMap[$rid] = $remoteMap[$rid]
    }
  }

  $mergedList = New-Object System.Collections.ArrayList
  foreach ($v in ($mergedMap.Values | Sort-Object { [DateTime]::Parse($_["updatedAt"]) } -Descending)) {
    [void]$mergedList.Add($v)
  }

  # 2. Bidirectional sync for platform_accounts
  $platResp = Invoke-SupabaseRest -Sb $sb -Method "GET" -Path "platform_accounts?select=*"
  if ($platResp.ok -and $platResp.body) {
    foreach ($rp in $platResp.body) {
      $prov = $rp.provider
      if ($LocalVault.ContainsKey($prov)) {
        if ($rp.connected -and -not $LocalVault[$prov]["connected"]) {
          $LocalVault[$prov] = @{
            connected  = $true
            handle     = $rp.handle
            lastSyncAt = $rp.last_sync_at
            tokenData  = $rp.token_data
          }
        } elseif ($LocalVault[$prov]["connected"] -and -not $rp.connected) {
          Push-PlatformToSupabase -Config $Config -Provider $prov -Entry $LocalVault[$prov]
        }
      }
    }
  }

  return @{
    enabled = $true
    videos  = ,$mergedList
    vault   = $LocalVault
  }
}
