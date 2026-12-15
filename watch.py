"""AHEALTH gift watcher - runs on GitHub Actions, alerts via Telegram."""
import hashlib
import json
import os
import time
import urllib.parse
import urllib.request

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.abspath(__file__))
CONFIG = json.load(open(os.path.join(ROOT, "config.json"), encoding="utf-8"))
STATE_FILE = os.path.join(ROOT, "state.json")
STATUS_FILE = os.path.join(ROOT, "status.json")
TOKEN = os.environ.get("BOT_TOKEN", "").strip()


def load_state():
    try:
        return json.load(open(STATE_FILE, encoding="utf-8"))
    except Exception:
        return {"pages": {}, "chat_id": None, "errors": 0, "last_error_alert": 0}


def save(path, data):
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)


def tg(method, params):
    url = f"https://api.telegram.org/bot{TOKEN}/{method}"
    data = urllib.parse.urlencode(params).encode()
    with urllib.request.urlopen(url, data=data, timeout=20) as r:
        return json.loads(r.read().decode())


def find_chat_id(state):
    if os.environ.get("CHAT_ID", "").strip():
        return os.environ["CHAT_ID"].strip()
    if state.get("chat_id"):
        return state["chat_id"]
    # Auto-detect: the newest private chat that messaged the bot
    res = tg("getUpdates", {"limit": 100})
    for upd in reversed(res.get("result", [])):
        msg = upd.get("message") or upd.get("edited_message") or {}
        chat = msg.get("chat", {})
        if chat.get("type") == "private":
            state["chat_id"] = str(chat["id"])
            return state["chat_id"]
    return None


def send(state, text):
    chat = find_chat_id(state)
    if not TOKEN or not chat:
        print("Telegram not ready (no BOT_TOKEN or chat). Message was:\n" + text)
        return False
    tg("sendMessage", {"chat_id": chat, "text": text, "disable_web_page_preview": "false"})
    return True


def page_text(browser, url):
    page = browser.new_page(locale="en-US")
    try:
        page.goto(url, wait_until="networkidle", timeout=45000)
        page.wait_for_timeout(3000)
        return page.inner_text("body").strip()
    finally:
        page.close()


def classify(text):
    low = text.lower()
    if any(k in low for k in CONFIG["inactive_keywords"]):
        return "inactive"
    if any(k in low for k in CONFIG["active_keywords"]):
        return "active"
    if len(low.replace("⚠️", "").replace("⚠", "").strip()) < 5:
        return "inactive"
    return "unknown"


def main():
    state = load_state()
    now = int(time.time())
    results = {}
    had_error = False

    with sync_playwright() as p:
        browser = p.chromium.launch()
        for url in CONFIG["urls"]:
            try:
                text = page_text(browser, url)
                status = classify(text)
                digest = hashlib.sha256(text.encode()).hexdigest()[:16]
                prev = state["pages"].get(url, {})
                snippet = text[:300] or "(খালি পেজ)"

                if not state.get("greeted"):
                    if send(state, f"👀 Watcher চালু হয়েছে! প্রতি ৫ মিনিটে চেক করবে।\nএখনকার স্ট্যাটাস: {status}\n\n{snippet}\n\n{url}"):
                        state["greeted"] = True
                elif status != prev.get("status"):
                    if status == "active":
                        send(state, f"🎁 AHEALTH gift OFFER ACTIVE! এখন খোলো:\n{url}")
                    else:
                        send(state, f"🔴 অফারের অবস্থা বদলেছে: {prev.get('status')} → {status}\n{snippet}\n\n{url}")

                state["pages"][url] = {"status": status, "hash": digest, "checked": now}
                results[url] = {"status": status, "text": snippet}
            except Exception as e:
                had_error = True
                results[url] = {"status": "error", "error": str(e)[:200]}
        browser.close()

    if had_error:
        state["errors"] = state.get("errors", 0) + 1
        gap = CONFIG["error_alert_every_hours"] * 3600
        if state["errors"] >= CONFIG["errors_before_alert"] and now - state.get("last_error_alert", 0) > gap:
            send(state, f"⚠️ Gift watcher সমস্যা: পরপর {state['errors']} বার চেক ব্যর্থ। পরে আবার চেষ্টা করবে।")
            state["last_error_alert"] = now
    else:
        state["errors"] = 0

    save(STATE_FILE, state)
    save(STATUS_FILE, {"last_check_utc": time.strftime("%Y-%m-%d %H:%M:%S", time.gmtime(now)), "results": results})
    print(json.dumps(results, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
