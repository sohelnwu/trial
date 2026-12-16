"""AHEALTH gift watcher - runs on GitHub Actions, alerts via Telegram (BD time)."""
import json
import os
import re
import time
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.abspath(__file__))
CONFIG = json.load(open(os.path.join(ROOT, "config.json"), encoding="utf-8"))
STATE_FILE = os.path.join(ROOT, "state.json")
STATUS_FILE = os.path.join(ROOT, "status.json")
TOKEN = os.environ.get("BOT_TOKEN", "").strip()
BD = timezone(timedelta(hours=6))
BN_DIGITS = str.maketrans("0123456789", "০১২৩৪৫৬৭৮৯")
STATUS_BN = {"active": "🟢 চালু (Active)", "inactive": "🔴 বন্ধ", "unknown": "🟡 অনিশ্চিত", "error": "⚠️ চেক ব্যর্থ"}


# ---------- helpers ----------
def bn(x):
    return str(x).translate(BN_DIGITS)


def bd_time(ts):
    if not ts:
        return "অজানা"
    d = datetime.fromtimestamp(ts, BD)
    h = d.hour
    part = "রাত" if h < 4 or h >= 21 else "ভোর" if h < 6 else "সকাল" if h < 12 else "দুপুর" if h < 15 else "বিকাল" if h < 18 else "সন্ধ্যা"
    months = ["জানুয়ারি", "ফেব্রুয়ারি", "মার্চ", "এপ্রিল", "মে", "জুন", "জুলাই", "আগস্ট", "সেপ্টেম্বর", "অক্টোবর", "নভেম্বর", "ডিসেম্বর"]
    h12 = h % 12 or 12
    return f"{bn(d.day)} {months[d.month - 1]}, {part} {bn(h12)}:{bn(f'{d.minute:02d}')}"


def dur(seconds):
    if seconds is None:
        return "অজানা"
    m = int(seconds // 60)
    d, m = divmod(m, 1440)
    h, m = divmod(m, 60)
    parts = []
    if d:
        parts.append(f"{bn(d)} দিন")
    if h:
        parts.append(f"{bn(h)} ঘণ্টা")
    if m or not parts:
        parts.append(f"{bn(m)} মিনিট")
    return " ".join(parts)


def load_state():
    try:
        return json.load(open(STATE_FILE, encoding="utf-8"))
    except Exception:
        return {}


def save(path, data):
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)


# ---------- telegram ----------
def tg(method, params):
    url = f"https://api.telegram.org/bot{TOKEN}/{method}"
    data = urllib.parse.urlencode(params).encode()
    with urllib.request.urlopen(url, data=data, timeout=20) as r:
        return json.loads(r.read().decode())


def read_updates(state):
    """Learn chat id and collect /status commands sent since last run."""
    if not TOKEN or not CONFIG.get("telegram_from_actions", True):
        return []
    params = {"limit": 100, "timeout": 0}
    if state.get("update_offset"):
        params["offset"] = state["update_offset"]
    res = tg("getUpdates", params)
    commands = []
    for upd in res.get("result", []):
        state["update_offset"] = upd["update_id"] + 1
        msg = upd.get("message") or {}
        chat = msg.get("chat", {})
        if chat.get("type") != "private":
            continue
        if not state.get("chat_id"):
            state["chat_id"] = str(chat["id"])
        text = (msg.get("text") or "").strip().lower()
        if text.startswith(("/status", "status", "/start")):
            commands.append(text)
    return commands


def send(state, text):
    if not CONFIG.get("telegram_from_actions", True):
        print("Telegram sending is handled by the Cloudflare Worker. Message:\n" + text)
        return True
    chat = os.environ.get("CHAT_ID", "").strip() or state.get("chat_id")
    if not TOKEN or not chat:
        print("Telegram not ready. Message:\n" + text)
        return False
    tg("sendMessage", {"chat_id": chat, "text": text, "disable_web_page_preview": "true"})
    return True


# ---------- page ----------
def page_text(browser, url):
    page = browser.new_page(locale="en-US")
    try:
        page.goto(url, wait_until="networkidle", timeout=45000)
        page.wait_for_timeout(3000)
        return page.inner_text("body").strip()
    finally:
        page.close()


API = "https://prod-api-tiger.moneywalk.money/gift-unwraps/web-gifts"


def api_check(state, url):
    """Ask AHEALTH's own API. start.block == null -> gifts open; "paused" etc -> closed."""
    gift_id = url.rstrip("/").split("/")[-1]
    hint = state.setdefault("device_hint", "dh_" + __import__("uuid").uuid4().__str__())
    q = urllib.parse.urlencode({"giftId": gift_id, "deviceHint": hint})
    req = urllib.request.Request(f"{API}?{q}", headers={
        "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
        "Accept": "application/json", "Origin": "https://webview.ahealth.app", "Referer": url})
    with urllib.request.urlopen(req, timeout=20) as r:
        data = json.loads(r.read().decode())
    block = (data.get("start") or {}).get("block")
    status = "inactive" if block else "active"
    tick = (data.get("ticker") or [{}])[0]
    det = {"block": block, "people": f"{data.get('socialProof'):,}" if data.get("socialProof") else None,
           "latest": f"{tick.get('name')} → {str(tick.get('brand', '')).title()}" if tick.get("name") else None}
    text = f"API: start.block={block!r}, socialProof={data.get('socialProof')}"
    return status, det, text


def classify(text):
    low = text.lower()
    if any(k in low for k in CONFIG["inactive_keywords"]):
        return "inactive"
    if any(k in low for k in CONFIG["active_keywords"]):
        return "active"
    if len(low.replace("⚠️", "").replace("⚠", "").strip()) < 5:
        return "inactive"
    return "unknown"


def parse_details(text):
    lines = [l.strip() for l in text.splitlines() if l.strip()]
    gifts = []
    for i, l in enumerate(lines[:-1]):
        if re.fullmatch(r"\$\s?\d+(\.\d+)?", lines[i + 1]) and len(l) < 25 and "$" not in l:
            gifts.append(f"{l} {lines[i + 1]}")
    people = re.search(r"([\d,]+)\s+people unwrapped", text)
    sender = re.search(r"^(.+?)'s gift", text, re.M)
    latest = re.search(r"^(\S+) just unwrapped (.+)$", text, re.M)
    rating = re.search(r"(\d\.\d)★\s*\(([^)]+)\)", text)
    return {
        "gifts": gifts,
        "people": people.group(1) if people else None,
        "sender": sender.group(1) if sender else None,
        "latest": f"{latest.group(1)} → {latest.group(2)}" if latest else None,
        "rating": f"{rating.group(1)}★ ({rating.group(2)} রিভিউ)" if rating else None,
    }


# ---------- messages ----------
def avg_active(hist):
    done = [h["end"] - h["start"] for h in hist if h.get("end") and h.get("start")]
    return (sum(done) / len(done), len(done)) if done else (None, 0)


def detail_lines(det):
    out = []
    if det.get("gifts"):
        out.append("🎁 গিফট অপশন: " + " | ".join(det["gifts"]))
    if det.get("people"):
        out.append(f"👥 এ পর্যন্ত নিয়েছে: {bn(det['people'])} জন")
    if det.get("latest"):
        out.append(f"🆕 সর্বশেষ: {det['latest']}")
    if det.get("sender"):
        out.append(f"🙋 গিফট পাঠিয়েছে: {det['sender']}")
    if det.get("rating"):
        out.append(f"⭐ অ্যাপ রেটিং: {det['rating']}")
    return out


def estimate_line(pg, now):
    avg, n = avg_active(pg.get("history", []))
    if not avg:
        return "⏳ কতক্ষণ থাকবে: পেজে লেখা নেই। আগের রেকর্ড জমলে অনুমান দেখাবে।"
    left = avg - (now - pg["active_since"])
    tail = f"আনুমানিক আরও {dur(left)}" if left > 0 else "গড় সময় পার হয়ে গেছে, যেকোনো সময় বন্ধ হতে পারে"
    return f"⏳ আগের {bn(n)} বার গড়ে {dur(avg)} চালু ছিল → {tail} (নিশ্চিত না)"


def msg_active(url, pg, det, now):
    lines = ["🎁🎁 AHEALTH GIFT OFFER ACTIVE! 🎁🎁", ""]
    lines.append(f"⏰ চালু ধরা পড়েছে: {bd_time(now)} (BD)")
    if pg.get("inactive_since"):
        lines.append(f"📴 এর আগে বন্ধ ছিল: {dur(now - pg['inactive_since'])}")
    lines.append(estimate_line(pg, now))
    lines += [""] + detail_lines(det) + ["", f"👉 এখনই খোলো:\n{url}"]
    return "\n".join(lines)


def msg_inactive(url, pg, status, snippet, now):
    lines = [f"{STATUS_BN.get(status, status)} — অফার আর চালু নেই", ""]
    lines.append(f"⏰ বন্ধ ধরা পড়েছে: {bd_time(now)} (BD)")
    if pg.get("active_since"):
        lines.append(f"🟢 চালু হয়েছিল: {bd_time(pg['active_since'])}")
        lines.append(f"⌛ মোট চালু ছিল: প্রায় {dur(now - pg['active_since'])}")
    lines += ["", "পেজে এখন লেখা:", snippet[:300], "", url]
    return "\n".join(lines)


def msg_status(state, now):
    lines = ["📊 Gift Watcher রিপোর্ট", f"🕐 এখন: {bd_time(now)} (BD)", ""]
    for url, pg in state.get("pages", {}).items():
        st = pg.get("status")
        lines.append(f"অবস্থা: {STATUS_BN.get(st, st)}")
        if st == "active" and pg.get("active_since"):
            lines.append(f"🟢 চালু আছে {bd_time(pg['active_since'])} থেকে ({dur(now - pg['active_since'])})")
            lines.append(estimate_line(pg, now))
        elif pg.get("inactive_since"):
            lines.append(f"🔴 বন্ধ আছে {bd_time(pg['inactive_since'])} থেকে ({dur(now - pg['inactive_since'])})")
        lines += detail_lines(pg.get("details", {}))
        avg, n = avg_active(pg.get("history", []))
        lines.append(f"📈 মোট চালু হয়েছে: {bn(len(pg.get('history', [])))} বার" + (f", গড়ে {dur(avg)} করে" if avg else ""))
        lines.append(f"🔁 মোট চেক: {bn(pg.get('checks', 0))} বার, শেষ চেক {bd_time(pg.get('checked'))}")
        lines.append(url)
    lines += ["", "ℹ️ যেকোনো সময় /status লিখলে ৫ মিনিটের মধ্যে এই রিপোর্ট পাবে।"]
    return "\n".join(lines)


# ---------- main ----------
def main():
    state = load_state()
    state.setdefault("pages", {})
    now = int(time.time())
    try:
        commands = read_updates(state)
    except Exception as e:
        print("getUpdates failed:", e)
        commands = []

    results, had_error = {}, False
    pw = {"p": None, "b": None}

    def get_browser():
        if not pw["b"]:
            import subprocess, sys
            subprocess.run([sys.executable, "-m", "playwright", "install", "--with-deps", "chromium"], check=False)
            pw["p"] = sync_playwright().start()
            pw["b"] = pw["p"].chromium.launch()
        return pw["b"]

    if True:
        for url in CONFIG["urls"]:
            pg = state["pages"].setdefault(url, {})
            try:
                try:
                    status, det, text = api_check(state, url)
                    old = pg.get("details") or {}
                    det.setdefault("gifts", old.get("gifts"))
                    det.setdefault("rating", old.get("rating"))
                except Exception as api_err:
                    print("API check failed, using page:", api_err)
                    text = page_text(get_browser(), url)
                    status = classify(text)
                    det = parse_details(text)
                prev = pg.get("status")
                pg["checks"] = pg.get("checks", 0) + 1
                pg["checked"] = now
                pg["details"] = det
                hist = pg.setdefault("history", [])

                if status != prev:
                    if status == "active":
                        if not pg.get("active_since"):
                            pg["active_since"] = now
                        hist.append({"start": pg["active_since"], "end": None})
                        if prev is not None:
                            send(state, msg_active(url, pg, det, now))
                    elif prev == "active":
                        if hist and hist[-1].get("end") is None:
                            hist[-1]["end"] = now
                        send(state, msg_inactive(url, pg, status, text, now))
                        pg["active_since"] = None
                        pg["inactive_since"] = now
                    else:
                        pg.setdefault("inactive_since", now)
                    pg["status"] = status
                pg["history"] = hist[-30:]
                results[url] = {"status": status, "text": text[:400]}
            except Exception as e:
                had_error = True
                results[url] = {"status": "error", "error": str(e)[:200]}
        if pw["b"]:
            pw["b"].close(); pw["p"].stop()

    if not state.get("greeted_v2") or commands:
        if send(state, msg_status(state, now)):
            state["greeted_v2"] = True

    if had_error:
        state["errors"] = state.get("errors", 0) + 1
        gap = CONFIG["error_alert_every_hours"] * 3600
        if state["errors"] >= CONFIG["errors_before_alert"] and now - state.get("last_error_alert", 0) > gap:
            send(state, f"⚠️ Gift watcher সমস্যা: পরপর {bn(state['errors'])} বার চেক ব্যর্থ ({bd_time(now)})। নিজে থেকে আবার চেষ্টা করবে।")
            state["last_error_alert"] = now
    else:
        state["errors"] = 0

    save(STATE_FILE, state)
    save(STATUS_FILE, {"last_check_bd": bd_time(now), "results": results})
    print(json.dumps(results, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
