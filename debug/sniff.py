"""One-off: open the gift page (no clicks) and record which API calls it makes."""
import json, sys
from playwright.sync_api import sync_playwright

URL = json.load(open("config.json"))["urls"][0]
log = []

def shape(v, depth=0):
    if depth > 3: return "…"
    if isinstance(v, dict): return {k: shape(x, depth + 1) for k, x in list(v.items())[:40]}
    if isinstance(v, list): return [shape(v[0], depth + 1)] if v else []
    if isinstance(v, str): return v[:60]
    return v

with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(locale="en-US")
    def on_resp(r):
        req = r.request
        if req.resource_type not in ("xhr", "fetch", "document", "websocket", "eventsource"): return
        item = {"url": r.url[:300], "method": req.method, "status": r.status, "type": req.resource_type,
                "ctype": r.headers.get("content-type", ""), "post": (req.post_data or "")[:300]}
        try:
            if "json" in item["ctype"]: item["body_shape"] = shape(r.json())
        except Exception as e: item["err"] = str(e)[:80]
        log.append(item)
    pg.on("response", on_resp)
    pg.goto(URL, wait_until="networkidle", timeout=45000)
    pg.wait_for_timeout(5000)
    scripts = pg.eval_on_selector_all("script[src]", "els => els.map(e => e.src)")
    b.close()

json.dump({"requests": log, "scripts": scripts}, open("debug/requests.json", "w"), indent=2, ensure_ascii=False)
print(json.dumps(log, indent=2, ensure_ascii=False)[:5000])
