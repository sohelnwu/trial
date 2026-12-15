# AHEALTH Gift Watcher

প্রতি ৫ মিনিটে GitHub Actions থেকে (US সার্ভার) গিফট পেজ চেক করে, Telegram bot-এ মেসেজ পাঠায়।

- লিংক ও keyword বদলাতে: `config.json`
- শেষ চেকের ফলাফল: `status.json`
- Secret লাগবে: `BOT_TOKEN` (Settings → Secrets and variables → Actions)
- `CHAT_ID` না দিলে, bot-কে /start পাঠালে নিজেই খুঁজে নেবে।
