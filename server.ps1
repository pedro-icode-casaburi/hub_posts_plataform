param(
  [int]$Port = 8080
)

$Root = $PSScriptRoot
$Listener = New-Object System.Net.HttpListener
$Prefix = "http://localhost:$Port/"
$Listener.Prefixes.Add($Prefix)
$Listener.Start()

Write-Host "HUB_POSTS_ICODE server listening on $Prefix"

$MimeTypes = @{
  ".html" = "text/html; charset=utf-8"
  ".css"  = "text/css; charset=utf-8"
  ".js"   = "application/javascript; charset=utf-8"
  ".json" = "application/json; charset=utf-8"
  ".svg"  = "image/svg+xml"
  ".png"  = "image/png"
}

try {
  while ($Listener.IsListening) {
    $Context = $Listener.GetContext()
    $RequestPath = $Context.Request.Url.AbsolutePath.TrimStart('/')
    if ([string]::IsNullOrWhiteSpace($RequestPath)) { $RequestPath = "index.html" }

    # Path traversal protection
    $FullPath = [System.IO.Path]::GetFullPath((Join-Path $Root $RequestPath))
    if (-not $FullPath.StartsWith($Root, [System.StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path $FullPath -PathType Leaf)) {
      $Context.Response.StatusCode = 404
      $Bytes = [System.Text.Encoding]::UTF8.GetBytes("Not Found")
      $Context.Response.OutputStream.Write($Bytes, 0, $Bytes.Length)
      $Context.Response.Close()
      continue
    }

    $Ext = [System.IO.Path]::GetExtension($FullPath).ToLowerInvariant()
    $ContentType = if ($MimeTypes.ContainsKey($Ext)) { $MimeTypes[$Ext] } else { "application/octet-stream" }

    # Security Headers
    $Context.Response.Headers["X-Content-Type-Options"] = "nosniff"
    $Context.Response.Headers["X-Frame-Options"] = "DENY"
    $Context.Response.Headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    $Context.Response.Headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
    $Context.Response.ContentType = $ContentType

    $FileBytes = [System.IO.File]::ReadAllBytes($FullPath)
    $Context.Response.ContentLength64 = $FileBytes.Length
    $Context.Response.OutputStream.Write($FileBytes, 0, $FileBytes.Length)
    $Context.Response.Close()
  }
} finally {
  $Listener.Stop()
}
