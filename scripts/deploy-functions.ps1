# Deploys the Supabase Edge Functions used by the app (asks you to log in first if needed).
#   .\scripts\deploy-functions.ps1
$ref = "bsashnlrwflpiwcnmlxh"
npx --yes supabase projects list *> $null
if ($LASTEXITCODE -ne 0) {
  Write-Host "Logging in to Supabase (a browser window opens)..."
  npx --yes supabase login
  if ($LASTEXITCODE -ne 0) { Write-Host "Login failed: run 'npx supabase login' in a terminal, then try again."; exit 1 }
}
npx --yes supabase functions deploy admin-staff --project-ref $ref --use-api --yes
if ($LASTEXITCODE -ne 0) { Write-Host "Deploying admin-staff failed."; exit 1 }
# public-lead is called by the public website without a login, so JWT verification is off;
# it protects itself (honeypot, fill time, allowed origins, database rate limit).
npx --yes supabase functions deploy public-lead --project-ref $ref --use-api --yes --no-verify-jwt
if ($LASTEXITCODE -ne 0) { Write-Host "Deploying public-lead failed."; exit 1 }
Write-Host "Done."
