param([ValidatePattern('^[a-f0-9]{24}$')][string]$DeployId = '6b11fc1e5abbaa95a4b31608')
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$privateDirectory = Join-Path $root '.netlify/capability-operator'
$siteId = '3f04600d-561a-4843-a662-82cb417d1170'
$name = 'terraqo-s24-cap-svc-20261203'
try {
  $secure = (Get-Content (Join-Path $privateDirectory 'site-password.dpapi') -Raw).Trim() | ConvertTo-SecureString
  $password = [Net.NetworkCredential]::new('', $secure).Password
  $results = foreach ($origin in @("https://$name.netlify.app", "https://$DeployId--$name.netlify.app")) {
    $login = Invoke-WebRequest -Method Post -Uri "$origin/" -Body @{ password = $password } -SessionVariable session -SkipHttpErrorCheck -MaximumRedirection 0 -ErrorAction SilentlyContinue
    if ([int]$login.StatusCode -ne 302 -or -not $session.Cookies.GetCookies([Uri]$origin)[$siteId]) { throw 'Private session was not established' }
    foreach ($route in @('/', '/api/probe', '/.netlify/functions/probe', '/.netlify/functions/probe?path=/api/private')) {
      foreach ($identity in @('anonymous', 'invalid-cookie', 'valid-cookie')) {
        $request = @{ Uri = "$origin$route"; Headers = @{}; SkipHttpErrorCheck = $true; MaximumRedirection = 0; ErrorAction = 'SilentlyContinue' }
        if ($identity -eq 'invalid-cookie') { $request.Headers.Cookie = "$siteId=invalid" }
        if ($identity -eq 'valid-cookie') { $request.WebSession = $session }
        $response = Invoke-WebRequest @request
        [PSCustomObject]@{ origin = $origin; route = $route; identity = $identity; status = [int]$response.StatusCode; probeExposed = [bool]($response.Content -match 'capability-(?:ingress|function)-probe') }
      }
    }
  }
  $failed = @($results | Where-Object { ($_.identity -ne 'valid-cookie' -and ($_.status -ne 401 -or $_.probeExposed)) -or ($_.identity -eq 'valid-cookie' -and ($_.status -ne 200 -or -not $_.probeExposed)) })
  $receipt = [PSCustomObject]@{ scope = 'credential-free-netlify-ingress-probe'; deployId = $DeployId; siteId = $siteId; passed = $failed.Count -eq 0; nextMiddlewareVerified = $false; s24AcceptanceVerified = $false; checks = $results }
  $receipt | ConvertTo-Json -Depth 5 | Set-Content (Join-Path $privateDirectory 'ingress-receipt.json')
  Write-Output "Ingress probe: $($results.Count - $failed.Count)/$($results.Count) passed. Next middleware and S24 acceptance remain unverified."
  if ($failed.Count) { exit 1 }
} catch {
  Write-Error 'Ingress probe failed. Credential and provider exception details are suppressed.'
  exit 1
} finally {
  $password = $null
  $session = $null
}
