# Deploys the Supabase Edge Functions used by the app (asks you to log in first if needed).
#   .\scripts\deploy-functions.ps1
$ref = "bsashnlrwflpiwcnmlxh"
npx --yes supabase projects list *> $null
if ($LASTEXITCODE -ne 0) {
  Write-Host "Logging in to Supabase (a browser window opens)..."
  npx --yes supabase login
}
npx --yes supabase functions deploy admin-staff --project-ref $ref --use-api --yes
Write-Host "Done."
