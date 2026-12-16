# AHEALTH Gift Watcher - Cloudflare Worker one-click setup (Windows PowerShell)
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
function Step($t) { Write-Host "`n==== $t ====" -ForegroundColor Cyan }

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host "Node.js নেই। https://nodejs.org থেকে LTS ইনস্টল করে আবার চালাও।" -ForegroundColor Red; exit 1
}

Step "1/5 Cloudflare লগইন (ব্রাউজার খুলবে, Allow চাপো)"
npx --yes wrangler@4 login

Step "2/5 KV ডাটাবেস বানানো"
$toml = Get-Content wrangler.toml -Raw
if ($toml -match "REPLACE_WITH_KV_ID") {
  $out = (npx --yes wrangler@4 kv namespace create GIFT_KV 2>&1) | Out-String
  Write-Host $out
  if ($out -match '([0-9a-f]{32})') { $id = $Matches[1] } else { Write-Host "KV id পাওয়া যায়নি" -ForegroundColor Red; exit 1 }
  $toml.Replace("REPLACE_WITH_KV_ID", $id) | Set-Content wrangler.toml -NoNewline
}

Step "3/5 Worker ডিপ্লয়"
$dep = (npx --yes wrangler@4 deploy 2>&1) | Out-String
Write-Host $dep
if ($dep -match '(https://[a-z0-9\.-]+\.workers\.dev)') { $url = $Matches[1] } else { $url = Read-Host "Worker URL দেখা যাচ্ছে না। উপরের লেখা থেকে https://...workers.dev লিংকটা পেস্ট করো" }

Step "4/5 Secret বসানো (তুমি নিজে পেস্ট করবে, কেউ দেখবে না)"
Write-Host "BotFather থেকে পাওয়া NEW bot token পেস্ট করে Enter চাপো:" -ForegroundColor Yellow
npx --yes wrangler@4 secret put BOT_TOKEN
Write-Host "GitHub token (github_pat_...) পেস্ট করে Enter চাপো:" -ForegroundColor Yellow
npx --yes wrangler@4 secret put GH_TOKEN

Step "5/5 Telegram webhook চালু + GitHub টেস্ট"
Start-Sleep -Seconds 5
$r = Invoke-RestMethod "$url/setup"
$r | ConvertTo-Json
if ($r.telegram_webhook -eq "OK" -and $r.github_dispatch -eq "OK") {
  Write-Host "`n✅ সব ঠিক আছে! Telegram-এ bot-কে /status লিখে দেখো।" -ForegroundColor Green
} else {
  Write-Host "`n⚠️ কিছু একটা ঠিক হয়নি — এই লেখাটার স্ক্রিনশট Claude-কে পাঠাও।" -ForegroundColor Red
}
