# HUB_POSTS_ICODE — Common Backend Utilities (PowerShell 5.1 + .NET)

Add-Type -AssemblyName System.Net.Http
Add-Type -AssemblyName System.Web.Extensions

$script:JsonSerializer = New-Object System.Web.Script.Serialization.JavaScriptSerializer
$script:JsonSerializer.MaxJsonLength = 52428800

function ConvertTo-SafeJson {
  param([Parameter(Mandatory = $false)]$Data)
  if ($null -eq $Data) { return "null" }
  if ($Data -is [System.Collections.ArrayList] -and $Data.Count -eq 0) { return "[]" }
  if ($Data -is [System.Array] -and $Data.Length -eq 0) { return "[]" }
  $json = ConvertTo-Json -InputObject $Data -Depth 12 -Compress
  return $json
}

function ConvertFrom-SafeJson {
  param([Parameter(Mandatory = $true)][string]$Json)
  if ([string]::IsNullOrWhiteSpace($Json)) { return $null }
  return $script:JsonSerializer.DeserializeObject($Json)
}

function New-RandomToken {
  param([int]$Bytes = 32)
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  $buf = New-Object byte[] $Bytes
  $rng.GetBytes($buf)
  $rng.Dispose()
  return [Convert]::ToBase64String($buf).TrimEnd('=').Replace('+', '-').Replace('/', '_')
}

function Get-BackendConfig {
  param([string]$BackendRoot)
  $configPath = Join-Path $BackendRoot "config.json"
  $examplePath = Join-Path $BackendRoot "config.example.json"
  if (Test-Path $configPath) {
    return ConvertFrom-SafeJson (Get-Content $configPath -Raw -Encoding UTF8)
  }
  return ConvertFrom-SafeJson (Get-Content $examplePath -Raw -Encoding UTF8)
}

function Ensure-Directory {
  param([string]$Path)
  if (-not (Test-Path $Path)) {
    New-Item -ItemType Directory -Path $Path -Force | Out-Null
  }
}

function Read-JsonStore {
  param([string]$Path, $DefaultValue)
  if (-not (Test-Path $Path)) {
    return $DefaultValue
  }
  $raw = Get-Content $Path -Raw -Encoding UTF8
  if ([string]::IsNullOrWhiteSpace($raw)) { return $DefaultValue }
  return ConvertFrom-SafeJson $raw
}

function Write-JsonStore {
  param([string]$Path, $Data)
  $dir = Split-Path -Parent $Path
  Ensure-Directory $dir
  $json = ConvertTo-SafeJson $Data
  [System.IO.File]::WriteAllText($Path, $json, [System.Text.Encoding]::UTF8)
}

function Send-JsonResponse {
  param(
    [System.Net.HttpListenerContext]$Context,
    [int]$StatusCode = 200,
    $Body = $null,
    [hashtable]$ExtraHeaders = @{}
  )
  $res = $Context.Response
  $res.StatusCode = $StatusCode
  $res.Headers["X-Content-Type-Options"] = "nosniff"
  $res.Headers["X-Frame-Options"] = "DENY"
  $res.Headers["Cache-Control"] = "no-store"
  $res.Headers["Referrer-Policy"] = "strict-origin-when-cross-origin"

  foreach ($k in $ExtraHeaders.Keys) {
    $res.Headers[$k] = [string]$ExtraHeaders[$k]
  }

  if ($StatusCode -eq 204) {
    $res.Close()
    return
  }

  $res.ContentType = "application/json; charset=utf-8"
  $json = ConvertTo-SafeJson $Body
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
  $res.ContentLength64 = $bytes.Length
  $res.OutputStream.Write($bytes, 0, $bytes.Length)
  $res.Close()
}

function Send-HtmlResponse {
  param(
    [System.Net.HttpListenerContext]$Context,
    [int]$StatusCode = 200,
    [string]$Html
  )
  $res = $Context.Response
  $res.StatusCode = $StatusCode
  $res.ContentType = "text/html; charset=utf-8"
  $res.Headers["X-Content-Type-Options"] = "nosniff"
  $res.Headers["Cache-Control"] = "no-store"
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($Html)
  $res.ContentLength64 = $bytes.Length
  $res.OutputStream.Write($bytes, 0, $bytes.Length)
  $res.Close()
}

function Read-RequestBodyString {
  param([System.Net.HttpListenerRequest]$Request)
  if (-not $Request.HasEntityBody) { return "" }
  $reader = New-Object System.IO.StreamReader($Request.InputStream, [System.Text.Encoding]::UTF8)
  $text = $reader.ReadToEnd()
  $reader.Dispose()
  return $text
}

function Read-RequestBodyBytes {
  param([System.Net.HttpListenerRequest]$Request, [int]$MaxBytes = 262144000)
  if (-not $Request.HasEntityBody) { return [byte[]]@() }
  $ms = New-Object System.IO.MemoryStream
  $buf = New-Object byte[] 65536
  $total = 0
  while ($true) {
    $read = $Request.InputStream.Read($buf, 0, $buf.Length)
    if ($read -le 0) { break }
    $total += $read
    if ($total -gt $MaxBytes) {
      $ms.Dispose()
      throw "Arquivo excede o limite máximo permitido."
    }
    $ms.Write($buf, 0, $read)
  }
  $bytes = $ms.ToArray()
  $ms.Dispose()
  return $bytes
}

function Test-VideoMagicBytes {
  param([byte[]]$Bytes)
  if ($null -eq $Bytes -or $Bytes.Length -lt 12) { return $false }
  # MP4 / MOV: 'ftyp' at offset 4..7
  if ($Bytes[4] -eq 0x66 -and $Bytes[5] -eq 0x74 -and $Bytes[6] -eq 0x79 -and $Bytes[7] -eq 0x70) { return $true }
  # WebM / Matroska: 1A 45 DF A3
  if ($Bytes[0] -eq 0x1A -and $Bytes[1] -eq 0x45 -and $Bytes[2] -eq 0xDF -and $Bytes[3] -eq 0xA3) { return $true }
  return $false
}

function Test-SafeCdnUrl {
  param([string]$Url)
  if ([string]::IsNullOrWhiteSpace($Url)) { return @{ valid = $true; url = $null } }
  try {
    $uri = [System.Uri]$Url.Trim()
    if ($uri.Scheme -ne "https") {
      return @{ valid = $false; reason = "Por seguranca, a URL do CDN deve usar HTTPS." }
    }
    $h = $uri.Host.ToLowerInvariant()
    if ($h -eq "localhost" -or $h -match "^127\." -or $h -match "^10\." -or $h -match "^192\.168\." -or $h -match "^169\.254\." -or $h -match "^172\.(1[6-9]|2\d|3[0-1])\." -or $h -eq "::1") {
      return @{ valid = $false; reason = "Host privado/interno bloqueado por protecao anti-SSRF." }
    }
    return @{ valid = $true; url = $uri.AbsoluteUri }
  } catch {
    return @{ valid = $false; reason = "Formato de URL CDN invalido." }
  }
}

function Get-DerivedAesKey {
  param([string]$SecretSeed)
  $seed = if (-not [string]::IsNullOrWhiteSpace($SecretSeed)) { $SecretSeed } else { [Environment]::UserName + "@" + [Environment]::MachineName }
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    return $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes("vault:" + $seed))
  } finally {
    $sha.Dispose()
  }
}

function Protect-VaultTokenData {
  param($TokenObj, [string]$SecretSeed)
  if ($null -eq $TokenObj) { return $null }
  $key = Get-DerivedAesKey -SecretSeed $SecretSeed
  $aes = [System.Security.Cryptography.Aes]::Create()
  $aes.Key = $key
  $aes.GenerateIV()
  try {
    $plainBytes = [System.Text.Encoding]::UTF8.GetBytes((ConvertTo-SafeJson $TokenObj))
    $enc = $aes.CreateEncryptor()
    $ctBytes = $enc.TransformFinalBlock($plainBytes, 0, $plainBytes.Length)
    return @{
      alg = "AES-256-CBC"
      iv  = [Convert]::ToBase64String($aes.IV)
      ct  = [Convert]::ToBase64String($ctBytes)
    }
  } finally {
    $aes.Dispose()
  }
}

function Unprotect-VaultTokenData {
  param($Stored, [string]$SecretSeed)
  if ($null -eq $Stored) { return $null }
  if ($Stored.alg -ne "AES-256-CBC" -or -not $Stored.ct -or -not $Stored.iv) { return $Stored }
  $key = Get-DerivedAesKey -SecretSeed $SecretSeed
  $aes = [System.Security.Cryptography.Aes]::Create()
  $aes.Key = $key
  $aes.IV = [Convert]::FromBase64String($Stored.iv)
  try {
    $ctBytes = [Convert]::FromBase64String($Stored.ct)
    $dec = $aes.CreateDecryptor()
    $plainBytes = $dec.TransformFinalBlock($ctBytes, 0, $ctBytes.Length)
    return ConvertFrom-SafeJson ([System.Text.Encoding]::UTF8.GetString($plainBytes))
  } finally {
    $aes.Dispose()
  }
}

function Invoke-HttpJson {
  param(
    [string]$Method = "GET",
    [string]$Url,
    [hashtable]$Headers = @{},
    $JsonBody = $null,
    [hashtable]$FormBody = $null
  )
  $client = New-Object System.Net.Http.HttpClient
  $client.Timeout = [TimeSpan]::FromSeconds(45)
  try {
    $req = New-Object System.Net.Http.HttpRequestMessage((New-Object System.Net.Http.HttpMethod($Method)), $Url)
    foreach ($k in $Headers.Keys) {
      $req.Headers.TryAddWithoutValidation($k, [string]$Headers[$k]) | Out-Null
    }
    if ($null -ne $JsonBody) {
      $jsonStr = if ($JsonBody -is [string]) { $JsonBody } else { ConvertTo-SafeJson $JsonBody }
      $req.Content = New-Object System.Net.Http.StringContent($jsonStr, [System.Text.Encoding]::UTF8, "application/json")
    } elseif ($null -ne $FormBody) {
      $pairs = New-Object 'System.Collections.Generic.List[System.Collections.Generic.KeyValuePair[string,string]]'
      foreach ($k in $FormBody.Keys) {
        $pairs.Add((New-Object 'System.Collections.Generic.KeyValuePair[string,string]'($k, [string]$FormBody[$k])))
      }
      $req.Content = New-Object System.Net.Http.FormUrlEncodedContent($pairs)
    }

    $resp = $client.SendAsync($req).GetAwaiter().GetResult()
    $respText = $resp.Content.ReadAsStringAsync().GetAwaiter().GetResult()
    $parsed = $null
    try { $parsed = ConvertFrom-SafeJson $respText } catch { $parsed = @{ raw = $respText } }

    $respHeaders = @{}
    foreach ($h in $resp.Headers) {
      $respHeaders[$h.Key.ToLowerInvariant()] = ($h.Value -join ", ")
    }

    return @{
      ok         = $resp.IsSuccessStatusCode
      statusCode = [int]$resp.StatusCode
      body       = $parsed
      raw        = $respText
      headers    = $respHeaders
    }
  } finally {
    $client.Dispose()
  }
}

function Build-QueryString {
  param([hashtable]$Params)
  $parts = @()
  foreach ($k in $Params.Keys) {
    $ek = [System.Uri]::EscapeDataString([string]$k)
    $ev = [System.Uri]::EscapeDataString([string]$Params[$k])
    $parts += "$ek=$ev"
  }
  return ($parts -join "&")
}
