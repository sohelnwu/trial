// AHEALTH Gift Watcher – Cloudflare Worker
// • Telegram webhook: /start, /status, /stop  (instant replies, many users)
// • Cron every minute: reads watcher state from GitHub, broadcasts changes,
//   and every 5 minutes starts the GitHub Actions check (US server).

const REPO = "sohelnwu/trial";
const WORKFLOW = "watch.yml";
const BN = (s) => String(s).replace(/[0-9]/g, (d) => "০১২৩৪৫৬৭৮৯"[d]);
const MONTHS = ["জানুয়ারি","ফেব্রুয়ারি","মার্চ","এপ্রিল","মে","জুন","জুলাই","আগস্ট","সেপ্টেম্বর","অক্টোবর","নভেম্বর","ডিসেম্বর"];

// ---------- formatting ----------
function bdTime(ts) {
  if (!ts) return "অজানা";
  const d = new Date((ts + 6 * 3600) * 1000); // shift to UTC+6, read UTC fields
  const h = d.getUTCHours(), m = d.getUTCMinutes();
  const part = h < 4 || h >= 21 ? "রাত" : h < 6 ? "ভোর" : h < 12 ? "সকাল" : h < 15 ? "দুপুর" : h < 18 ? "বিকাল" : "সন্ধ্যা";
  return `${BN(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]}, ${part} ${BN(h % 12 || 12)}:${BN(String(m).padStart(2, "0"))}`;
}
function dur(sec) {
  if (sec == null) return "অজানা";
  let m = Math.floor(sec / 60);
  const d = Math.floor(m / 1440); m -= d * 1440;
  const h = Math.floor(m / 60); m -= h * 60;
  const p = [];
  if (d) p.push(`${BN(d)} দিন`);
  if (h) p.push(`${BN(h)} ঘণ্টা`);
  if (m || !p.length) p.push(`${BN(m)} মিনিট`);
  return p.join(" ");
}
const STATUS_BN = { active: "🟢 চালু (Active)", inactive: "🔴 বন্ধ", unknown: "🟡 অনিশ্চিত", error: "⚠️ চেক ব্যর্থ" };

function avgActive(hist = []) {
  const done = hist.filter((h) => h.start && h.end).map((h) => h.end - h.start);
  return done.length ? [done.reduce((a, b) => a + b, 0) / done.length, done.length] : [null, 0];
}
function estimate(pg, now) {
  const [avg, n] = avgActive(pg.history);
  if (!avg || !pg.active_since) return "⏳ কতক্ষণ থাকবে: পেজে লেখা নেই। আগের রেকর্ড জমলে অনুমান দেখাবে।";
  const left = avg - (now - pg.active_since);
  const tail = left > 0 ? `আনুমানিক আরও ${dur(left)}` : "গড় সময় পার হয়ে গেছে, যেকোনো সময় বন্ধ হতে পারে";
  return `⏳ আগের ${BN(n)} বার গড়ে ${dur(avg)} চালু ছিল → ${tail} (নিশ্চিত না)`;
}
function details(det = {}) {
  const o = [];
  if (det.gifts?.length) o.push("🎁 গিফট অপশন: " + det.gifts.join(" | "));
  if (det.people) o.push(`👥 এ পর্যন্ত নিয়েছে: ${BN(det.people)} জন`);
  if (det.latest) o.push(`🆕 সর্বশেষ: ${det.latest}`);
  if (det.rating) o.push(`⭐ অ্যাপ রেটিং: ${det.rating}`);
  return o;
}
function statusReport(state, now) {
  const L = ["📊 Gift Watcher রিপোর্ট", `🕐 এখন: ${bdTime(now)} (BD)`, ""];
  for (const [url, pg] of Object.entries(state.pages || {})) {
    L.push(`অবস্থা: ${STATUS_BN[pg.status] || pg.status}`);
    if (pg.status === "active" && pg.active_since) {
      L.push(`🟢 চালু আছে ${bdTime(pg.active_since)} থেকে (${dur(now - pg.active_since)})`);
      L.push(estimate(pg, now));
    } else if (pg.inactive_since) {
      L.push(`🔴 বন্ধ আছে ${bdTime(pg.inactive_since)} থেকে (${dur(now - pg.inactive_since)})`);
    }
    L.push(...details(pg.details));
    const [avg] = avgActive(pg.history);
    L.push(`📈 মোট চালু হয়েছে: ${BN((pg.history || []).length)} বার` + (avg ? `, গড়ে ${dur(avg)} করে` : ""));
    L.push(`🔁 শেষ চেক: ${bdTime(pg.checked)} (${dur(now - (pg.checked || now))} আগে)`);
    L.push(url);
  }
  return L.join("\n");
}
function activeMsg(url, pg, now) {
  return ["🎁🎁 AHEALTH GIFT OFFER ACTIVE! 🎁🎁", "",
    `⏰ চালু ধরা পড়েছে: ${bdTime(pg.active_since || now)} (BD)`,
    estimate(pg, now), "", ...details(pg.details), "", `👉 এখনই খোলো:\n${url}`].join("\n");
}
function inactiveMsg(url, pg, prevSince, now) {
  const L = [`${STATUS_BN[pg.status] || pg.status} — অফার আর চালু নেই`, "", `⏰ বন্ধ ধরা পড়েছে: ${bdTime(pg.inactive_since || now)} (BD)`];
  if (prevSince) {
    L.push(`🟢 চালু হয়েছিল: ${bdTime(prevSince)}`);
    L.push(`⌛ মোট চালু ছিল: প্রায় ${dur((pg.inactive_since || now) - prevSince)}`);
  }
  L.push("", url);
  return L.join("\n");
}

// ---------- APIs ----------
async function tg(env, method, body) {
  const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  return r.json();
}
async function gh(env, path, init = {}) {
  return fetch(`https://api.github.com/repos/${REPO}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${env.GH_TOKEN}`, "User-Agent": "gift-watcher-worker",
      Accept: "application/vnd.github+json", ...(init.headers || {}) },
  });
}
async function readState(env) {
  const r = await gh(env, `/contents/state.json?ref=main&t=${Date.now()}`, { headers: { Accept: "application/vnd.github.raw+json" } });
  if (!r.ok) throw new Error("GitHub state read failed: " + r.status);
  return r.json();
}
// Direct check of AHEALTH's API (start.block null = open). Returns null if unreachable.
async function directStatus(env, url) {
  try {
    const giftId = url.replace(/\/$/, "").split("/").pop();
    let hint = await env.KV.get("device_hint");
    if (!hint) { hint = "dh_" + crypto.randomUUID(); await env.KV.put("device_hint", hint); }
    const r = await fetch(`https://prod-api-tiger.moneywalk.money/gift-unwraps/web-gifts?giftId=${giftId}&deviceHint=${hint}`, {
      headers: { Accept: "application/json", Origin: "https://webview.ahealth.app", Referer: url,
        "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148" },
    });
    if (!r.ok) return null;
    const d = await r.json();
    if (!d || !("start" in d)) return null;
    return d.start && d.start.block ? "inactive" : "active";
  } catch (e) { return null; }
}

async function dispatch(env) {
  const r = await gh(env, `/actions/workflows/${WORKFLOW}/dispatches`, { method: "POST", body: JSON.stringify({ ref: "main" }) });
  return r.status; // 204 = ok
}

// ---------- subscribers ----------
async function getSubs(env) { return JSON.parse((await env.KV.get("subs")) || "[]"); }
async function setSubs(env, s) { await env.KV.put("subs", JSON.stringify([...new Set(s)])); }
async function send(env, chat, text) {
  return tg(env, "sendMessage", { chat_id: chat, text, disable_web_page_preview: true });
}
async function broadcast(env, text) {
  const subs = await getSubs(env);
  const keep = [];
  for (const c of subs) {
    const r = await send(env, c, text);
    if (r.ok || r.error_code !== 403) keep.push(c); // 403 = user blocked the bot
  }
  if (keep.length !== subs.length) await setSubs(env, keep);
}

// Telegram voice call via CallMeBot when the offer turns active.
// CALL_USERS: comma-separated Telegram @usernames (each must /start @CallMeBot_txtbot once).
// CallMeBot is a shared free service: it sometimes skips a call (FLOOD) or refuses
// two calls within 65 s. A skipped call stays pending and is retried every ~2 minutes.
function callUsers(env) {
  return String(env.CALL_USERS || "").split(",").map((s) => s.trim()).filter(Boolean);
}
async function placeCall(user) {
  const text = "AHEALTH gift offer is active now. Open the gift link quickly.";
  try {
    const r = await fetch(`http://api.callmebot.com/start.php?user=${encodeURIComponent(user)}&text=${encodeURIComponent(text)}&lang=en-US-Standard-B&rpt=3&cc=no`);
    const body = (await r.text()).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    const ok = r.ok && !/error|skipped|not allowed/i.test(body);
    console.log("callmebot", user, ok ? "OK" : "FAILED", body.slice(-200));
    return ok;
  } catch (e) { console.log("callmebot failed", user, String(e)); return false; }
}
// Free phone alarm via ntfy.sh (NTFY_TOPIC secret): urgent priority = loud sound,
// long vibration and a pop-up on the phone. Sent 3 times, about a minute apart.
async function ntfy(env, n) {
  if (!env.NTFY_TOPIC) return;
  try {
    const r = await fetch(`https://ntfy.sh/${env.NTFY_TOPIC}`, {
      method: "POST",
      headers: { Title: `AHEALTH gift offer ACTIVE! (${n}/3)`, Priority: "urgent", Tags: "rotating_light,gift",
        Click: "https://webview.ahealth.app/gift-unwrap/gift/6b1d3c58c736dd1333b20716" },
      body: "AHEALTH gift offer চালু হয়েছে! এখনই খোলো।",
    });
    console.log("ntfy", n, r.status);
  } catch (e) { console.log("ntfy failed", String(e)); }
}
async function callAlert(env, now) {
  const lastCall = Number((await env.KV.get("last_call")) || 0);
  if (now - lastCall < 600) return; // at most one alert every 10 minutes
  await env.KV.put("last_call", String(now));
  if (env.NTFY_TOPIC) {
    await ntfy(env, 1);
    await env.KV.put("ntfy_left", "2");
  }
  const users = callUsers(env);
  if (!users.length) return;
  await env.KV.put("call_pending", JSON.stringify({ users, tries: 0, next: now }));
  await retryCalls(env, now);
}
async function retryNtfy(env) {
  const left = Number((await env.KV.get("ntfy_left")) || 0);
  if (!left) return;
  await ntfy(env, 4 - left);
  if (left > 1) await env.KV.put("ntfy_left", String(left - 1));
  else await env.KV.delete("ntfy_left");
}
async function retryCalls(env, now) {
  const p = JSON.parse((await env.KV.get("call_pending")) || "null");
  if (!p || now < p.next) return;
  const left = [];
  for (const u of p.users) if (!(await placeCall(u))) left.push(u);
  p.tries += 1;
  if (!left.length || p.tries >= 6) { await env.KV.delete("call_pending"); return; }
  await env.KV.put("call_pending", JSON.stringify({ users: left, tries: p.tries, next: now + 110 }));
}

// ---------- handlers ----------
async function handleUpdate(env, upd) {
  const msg = upd.message;
  if (!msg || msg.chat?.type !== "private") return;
  const chat = String(msg.chat.id);
  const text = (msg.text || "").trim().toLowerCase();
  const now = Math.floor(Date.now() / 1000);
  if (text.startsWith("/start")) {
    await setSubs(env, [...(await getSubs(env)), chat]);
    await send(env, chat, "✅ নোটিফিকেশন চালু হলো! AHEALTH গিফট অফার চালু বা বন্ধ হলে সাথে সাথে জানাব।\n\n/status — এখনকার অবস্থা\n/stop — নোটিফিকেশন বন্ধ");
    try { await send(env, chat, statusReport(await readState(env), now)); } catch (e) {}
  } else if (text.startsWith("/stop")) {
    await setSubs(env, (await getSubs(env)).filter((c) => c !== chat));
    await send(env, chat, "🔕 নোটিফিকেশন বন্ধ। আবার চালু করতে /start");
  } else if (text.startsWith("/status") || text === "status") {
    try { await send(env, chat, statusReport(await readState(env), now)); }
    catch (e) { await send(env, chat, "⚠️ এই মুহূর্তে স্ট্যাটাস আনা গেল না, একটু পরে আবার চেষ্টা করো।"); }
  } else {
    await send(env, chat, "কমান্ড: /status — এখনকার অবস্থা, /start — নোটিফিকেশন চালু, /stop — বন্ধ");
  }
}

async function tick(env, scheduledTime) {
  const now = Math.floor(scheduledTime / 1000);
  const minute = new Date(scheduledTime).getUTCMinutes();
  if (minute % 2 === 0) await dispatch(env); // every 2 minutes
  await retryCalls(env, now); // finish any CallMeBot call that was skipped earlier
  await retryNtfy(env); // repeat the phone alarm (3 alarms, ~1 minute apart)

  const state = await readState(env);
  // make sure the owner (first chat the old watcher learned) is subscribed
  if (state.chat_id && !(await env.KV.get("owner_added"))) {
    await setSubs(env, [...(await getSubs(env)), String(state.chat_id)]);
    await env.KV.put("owner_added", "1");
  }
  const last = JSON.parse((await env.KV.get("last")) || "{}");
  const next = {};
  for (const [url, pg] of Object.entries(state.pages || {})) {
    const direct = await directStatus(env, url); // every minute, no GitHub delay
    if (direct && direct !== pg.status) {
      pg.status = direct;
      if (direct === "active") pg.active_since = (last[url] && last[url].status === "active" && last[url].active_since) || now;
      else pg.inactive_since = now;
    } else if (direct === "active" && last[url]?.status === "active" && last[url].active_since) {
      pg.active_since = last[url].active_since;
    }
    next[url] = { status: pg.status, active_since: pg.active_since || null, via: direct ? "api" : "github" };
    const prev = last[url];
    if (prev && prev.status !== pg.status) {
      if (pg.status === "active") {
        await broadcast(env, activeMsg(url, pg, now));
        await callAlert(env, now);
      }
      else if (prev.status === "active") await broadcast(env, inactiveMsg(url, pg, prev.active_since, now));
    }
    // watcher silent for 30+ minutes → warn once
    const stale = pg.checked && now - pg.checked > 1800;
    const warned = await env.KV.get("stale_warned");
    if (stale && !warned) {
      await broadcast(env, `⚠️ Gift watcher ${dur(now - pg.checked)} ধরে চেক করেনি। GitHub-এ সমস্যা হতে পারে।`);
      await env.KV.put("stale_warned", "1");
    } else if (!stale && warned) await env.KV.delete("stale_warned");
  }
  if (JSON.stringify(next) !== JSON.stringify(last)) await env.KV.put("last", JSON.stringify(next));
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (url.pathname === "/tg" && req.method === "POST") {
      const secret = await env.KV.get("hook_secret");
      if (!secret || req.headers.get("X-Telegram-Bot-Api-Secret-Token") !== secret) return new Response("forbidden", { status: 403 });
      ctx.waitUntil(handleUpdate(env, await req.json()));
      return new Response("ok");
    }
    if (url.pathname === "/setup") {
      let secret = await env.KV.get("hook_secret");
      if (!secret) { secret = crypto.randomUUID().replace(/-/g, ""); await env.KV.put("hook_secret", secret); }
      const hook = await tg(env, "setWebhook", { url: `${url.origin}/tg`, secret_token: secret, allowed_updates: ["message"] });
      await tg(env, "setMyCommands", { commands: [
        { command: "status", description: "অফারের এখনকার অবস্থা" },
        { command: "start", description: "নোটিফিকেশন চালু" },
        { command: "stop", description: "নোটিফিকেশন বন্ধ" } ] });
      const ghTest = await dispatch(env);
      return Response.json({ telegram_webhook: hook.ok ? "OK" : hook, github_dispatch: ghTest === 204 ? "OK" : `HTTP ${ghTest}` });
    }
    return new Response("AHEALTH Gift Watcher চলছে ✅");
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(tick(env, event.scheduledTime));
  },
};
