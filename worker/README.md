# Cloudflare Worker সেটআপ (PC থেকে, ~১০ মিনিট)

## ধাপ ১ — GitHub token বানাও
1. খোলো: https://github.com/settings/personal-access-tokens/new
2. Token name: `gift-watcher` · Expiration: 1 year
3. Repository access → **Only select repositories** → `trial`
4. Permissions → Repository permissions → **Actions: Read and write**, **Contents: Read-only**
5. **Generate token** → `github_pat_...` কপি করে রাখো (কাউকে পাঠাবে না)

## ধাপ ২ — নতুন bot token
Telegram @BotFather → `/revoke` → bot বেছে নাও → নতুন token কপি।

## ধাপ ৩ — স্ক্রিপ্ট চালাও
PowerShell খুলে:
```
git clone https://github.com/sohelnwu/trial
cd trial\worker
powershell -ExecutionPolicy Bypass -File setup.ps1
```
স্ক্রিপ্ট নিজে লগইন, KV, ডিপ্লয় সব করবে। শুধু ব্রাউজারে Cloudflare **Allow** চাপবে আর দুইবার token পেস্ট করবে।
শেষে ✅ দেখালে Telegram-এ `/status` লিখে দেখো।
