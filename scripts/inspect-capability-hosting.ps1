param()
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$siteIds = @('7b506f91-79df-4df2-a8ae-c9a745b4df36', '3f04600d-561a-4843-a662-82cb417d1170')
$accountId = '644eb8d7215501088f6b8153'
$webKeys = @('TERRAQO_CAPABILITY_MODE','TERRAQO_CAPABILITY_SERVICE_URL','TERRAQO_CAPABILITY_TRANSPORT_KEY','TERRAQO_CAPABILITY_WEB_ORIGIN','TERRAQO_CAPABILITY_SERVICE_SITE_ID','TERRAQO_CAPABILITY_SITE_PASSWORD')
try {
  $config = Get-Content (Join-Path $env:APPDATA 'netlify/Config/config.json') -Raw | ConvertFrom-Json
  $user = ($config.users.PSObject.Properties | Where-Object Name -eq $config.userId).Value
  if (-not $user.auth.token) { throw 'Local operator login required' }
  $headers = @{ Authorization = "Bearer $($user.auth.token)" }
  $reports = foreach ($id in $siteIds) {
    $site = Invoke-RestMethod -Uri "https://api.netlify.com/api/v1/sites/$id" -Headers $headers
    if ($site.id -ne $id -or $site.account_id -ne $accountId) { throw 'Site identity mismatch' }
    $entries = @(Invoke-RestMethod -Uri "https://api.netlify.com/api/v1/accounts/$accountId/env?site_id=$id" -Headers $headers)
    $unsafeValues = @($entries | Where-Object { @($_.values | Where-Object value -Match '(postgres(ql)?|mysql|mongodb(\+srv)?|redis|rediss|prisma(\+postgres)?):\/\/|[?&]api_key=').Count } | Select-Object -ExpandProperty key)
    [PSCustomObject]@{
      siteId = $id; name = $site.name; origin = $site.ssl_url
      publishedDeployId = $site.published_deploy.id; publishedCommit = $site.published_deploy.commit_ref
      hasPassword = $site.has_password; passwordContext = $site.password_context
      environmentKeys = @($entries.key | Sort-Object)
      unapprovedWebKeys = if ($id -eq $siteIds[0]) { @($entries.key | Where-Object { $_ -notin $webKeys }) } else { @() }
      credentialValueKeys = $unsafeValues
      legacyBuildEnvironmentKeys = @($site.build_settings.env.PSObject.Properties.Name | Where-Object { $_ -ne 'DEPRECATED' })
      runnerOnlyServiceKeys = if ($id -eq $siteIds[1]) { @($entries.key | Where-Object { $_ -match '^B5_GATE|^PLATFORM_STAGING|^S\d+_STAGING|^TERRAQO_STAGING_MUTATING_TESTS$' }) } else { @() }
    }
  }
  # Reports contain identities/key names only, never credentials or cookie values.
  $reports | ConvertTo-Json -Depth 5
} catch {
  Write-Error 'Capability hosting inspection failed. No remote state was changed; provider exception details are suppressed.'
  exit 1
}
