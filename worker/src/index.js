// AHEALTH Gift Watcher – Cloudflare Worker
// • Telegram webhook: /start, /status, /stop, /history + inline buttons (instant replies, many users)
// • Cron every minute: checks AHEALTH's API directly (falls back to GitHub state),
//   broadcasts changes, and every 2 minutes starts the GitHub Actions check (US server).

const REPO = "sohelnwu/trial";
const WORKFLOW = "watch.yml";
const API = "https://prod-api-tiger.moneywalk.money/gift-unwraps/web-gifts";
const BN = (s) => String(s).replace(/[0-9]/g, (d) => "০১২৩৪৫৬৭৮৯"[d]);
const MONTHS = ["জানু", "ফেব্রু", "মার্চ", "এপ্রিল", "মে", "জুন", "জুলাই", "আগস্ট", "সেপ্টে", "অক্টো", "নভে", "ডিসে"];
// PRIVATE MODE: only this Telegram chat can use the bot or get alerts.
const OWNER = "5678881532";
const LINE = "━━━━━━━━━━━━━━━";
const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// ---------- formatting ----------
function bdTime(ts, withDate = true) {
  if (!ts) return "অজানা";
  const d = new Date((ts + 6 * 3600) * 1000); // UTC+6
  const h = d.getUTCHours(), m = d.getUTCMinutes();
  const part = h < 4 || h >= 21 ? "রাত" : h < 6 ? "ভোর" : h < 12 ? "সকাল" : h < 15 ? "দুপুর" : h < 18 ? "বিকাল" : "সন্ধ্যা";
  const time = `${part} ${BN(h % 12 || 12)}:${BN(String(m).padStart(2, "0"))}`;
  return withDate ? `${BN(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]}, ${time}` : time;
}
function dur(sec, short = false) {
  if (sec == null) return "অজানা";
  let m = Math.max(0, Math.floor(sec / 60));
  const d = Math.floor(m / 1440); m -= d * 1440;
  const h = Math.floor(m / 60); m -= h * 60;
  const [D, H, M] = short ? ["দি", "ঘ", "মি"] : ["দিন", "ঘণ্টা", "মিনিট"];
  const p = [];
  if (d) p.push(`${BN(d)} ${D}`);
  if (h) p.push(`${BN(h)} ${H}`);
  if (m || !p.length) p.push(`${BN(m)} ${M}`);
  return p.join(" ");
}
function ago(sec) { return sec < 60 ? "এইমাত্র" : `${dur(sec)} আগে`; }
function bnNum(s) { return BN(String(s).replace(/,/g, "").replace(/\B(?=(\d{3})+(?!\d))/g, ",")); }

function stats(hist = []) {
  const done = hist.filter((h) => h.start && h.end).map((h) => h.end - h.start);
  if (!done.length) return null;
  return { avg: done.reduce((a, b) => a + b, 0) / done.length, n: done.length, max: Math.max(...done), min: Math.min(...done) };
}
function estimate(pg, now) {
  const s = stats(pg.history);
  if (!s || !pg.active_since) return null;
  const left = s.avg - (now - pg.active_since);
  return left > 60 ? `আনুমানিক আরও <b>${dur(left)}</b>` : "গড় সময় পার — <b>যেকোনো মুহূর্তে বন্ধ হতে পারে</b>";
}
function giftLines(det = {}) {
  const L = [];
  if (det.gifts?.length) L.push(`🎁 ${det.gifts.map(esc).join("  •  ")}`);
  if (det.people) L.push(`👥 ${bnNum(det.people)}+ জন ইতিমধ্যে নিয়েছে`);
  if (det.latest) L.push(`🔥 এইমাত্র নিল: <i>${esc(det.latest)}</i>`);
  return L;
}
function buttons(url, active) {
  const row = [];
  if (active) row.push({ text: "🎁 এখনই খুলুন", url });
  row.push({ text: "📊 স্ট্যাটাস", callback_data: "status" }, { text: "📜 ইতিহাস", callback_data: "history" });
  return { inline_keyboard: [row] };
}

// ---------- messages ----------
function activeMsg(url, pg, now) {
  const s = stats(pg.history), est = estimate(pg, now);
  const L = ["🚨🎉 <b>AHEALTH গিফট অফার চালু!</b> 🎉🚨", LINE,
    `⚡ <b>দেরি করবেন না</b> — অফার যেকোনো সময় আবার থেমে যেতে পারে`, "",
    `🕐 চালু হয়েছে: <b>${bdTime(pg.active_since || now)}</b>`];
  if (pg.inactive_since) L.push(`💤 এর আগে বন্ধ ছিল: ${dur((pg.active_since || now) - pg.inactive_since)}`);
  if (est) L.push(`⏳ ${est} (আগের ${BN(s.n)} বারের গড় দেখে, নিশ্চিত না)`);
  const g = giftLines(pg.details);
  if (g.length) L.push("", ...g);
  L.push(LINE, "👇 নিচের বাটনে চাপ দিয়ে এখনই খুলুন");
  return L.join("\n");
}
function inactiveMsg(url, pg, since, now) {
  const s = stats(pg.history);
  const L = ["⏸️ <b>অফার আপাতত বন্ধ হয়ে গেছে</b>", LINE, `🕐 বন্ধ হয়েছে: <b>${bdTime(pg.inactive_since || now)}</b>`];
  if (since) L.push(`⌛ এবার চালু ছিল: <b>${dur((pg.inactive_since || now) - since)}</b> (${bdTime(since, false)} থেকে)`);
  if (s) L.push(`📊 মোট ${BN(s.n)} বার চালু হয়েছে · গড়ে ${dur(s.avg)} করে`);
  if (pg.details?.block && pg.details.block !== "paused") L.push(`ℹ️ কারণ: <code>${esc(pg.details.block)}</code>`);
  L.push(LINE, "🔔 আবার চালু হলেই সাথে সাথে জানাব — চোখ রাখুন!");
  return L.join("\n");
}
function reminderMsg(pg, now) {
  const est = estimate(pg, now);
  return [`⏰ <b>অফার এখনো চালু আছে!</b>`, `🟢 ${dur(now - pg.active_since)} ধরে চলছে` + (est ? ` · ${est}` : ""),
    "", "এখনো না খুলে থাকলে এখনই খুলে নিন 👇"].join("\n");
}
function statusReport(state, now) {
  const L = ["📊 <b>AHEALTH গিফট — লাইভ স্ট্যাটাস</b>", LINE];
  for (const [url, pg] of Object.entries(state.pages || {})) {
    if (pg.status === "active") {
      L.push(`অবস্থা: 🟢 <b>চালু আছে</b>`, `⏱️ ${dur(now - (pg.active_since || now))} ধরে চলছে (${bdTime(pg.active_since)} থেকে)`);
      const est = estimate(pg, now);
      if (est) L.push(`⏳ ${est}`);
    } else {
      L.push(`অবস্থা: 🔴 <b>বন্ধ</b>`);
      if (pg.inactive_since) L.push(`💤 ${dur(now - pg.inactive_since)} ধরে বন্ধ (${bdTime(pg.inactive_since)} থেকে)`);
    }
    const s = stats(pg.history);
    if (s) L.push("", `📈 মোট চালু: <b>${BN(s.n)} বার</b>`, `⌛ গড়: ${dur(s.avg)} · সর্বোচ্চ: ${dur(s.max)} · সর্বনিম্ন: ${dur(s.min)}`);
    const g = giftLines(pg.details);
    if (g.length) L.push("", ...g);
    L.push(LINE, `🔄 শেষ চেক: ${ago(now - (pg.checked || now))}`);
  }
  return L.join("\n");
}
function historyReport(state, now) {
  const L = ["📜 <b>অফার চালু থাকার ইতিহাস</b> (শেষ ১০ বার)", LINE];
  for (const pg of Object.values(state.pages || {})) {
    const h = (pg.history || []).slice(-10).reverse();
    if (!h.length) L.push("এখনো কোনো রেকর্ড নেই।");
    for (const x of h) {
      const live = !x.end && pg.status === "active";
      L.push(`${live ? "🟢" : "▫️"} ${bdTime(x.start)} → ${live ? "<b>এখনো চালু</b>" : bdTime(x.end, false)}  <i>(${dur((x.end || now) - x.start, true)})</i>`);
    }
    const s = stats(pg.history);
    if (s) L.push(LINE, `গড়ে ${dur(s.avg)} চালু থাকে`);
  }
  return L.join("\n");
}
const WELCOME = ["👋 <b>স্বাগতম! AHEALTH Gift Watcher-এ</b>", LINE,
  "আমি প্রতি মিনিটে AHEALTH-এর গিফট অফার চেক করি।", "",
  "🟢 অফার <b>চালু</b> হলে → সাথে সাথে নোটিফিকেশন",
  "🔴 অফার <b>বন্ধ</b> হলে → জানিয়ে দেব কতক্ষণ চালু ছিল",
  "⏰ অনেকক্ষণ চালু থাকলে → একবার মনে করিয়ে দেব", LINE,
  "/status — এখনকার অবস্থা", "/history — আগে কখন কতক্ষণ চালু ছিল", "/stop — নোটিফিকেশন বন্ধ"].join("\n");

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
async function dispatch(env) {
  const r = await gh(env, `/actions/workflows/${WORKFLOW}/dispatches`, { method: "POST", body: JSON.stringify({ ref: "main" }) });
  return r.status; // 204 = ok
}
// Direct check of AHEALTH's API (start.block null = open). Returns null if unreachable.
async function directCheck(env, url) {
  try {
    const giftId = url.replace(/\/$/, "").split("/").pop();
    let hint = await env.KV.get("device_hint");
    if (!hint) { hint = "dh_" + crypto.randomUUID(); await env.KV.put("device_hint", hint); }
    const r = await fetch(`${API}?giftId=${giftId}&deviceHint=${hint}`, {
      headers: { Accept: "application/json", Origin: "https://webview.ahealth.app", Referer: url,
        "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148" },
    });
    if (!r.ok) return null;
    const d = await r.json();
    if (!d || !("start" in d)) return null;
    const t = (d.ticker || [])[0];
    return { status: d.start && d.start.block ? "inactive" : "active", block: d.start?.block || null,
      people: d.socialProof ? String(d.socialProof) : null,
      latest: t?.name ? `${t.name} → ${String(t.brand || "").replace(/^./, (c) => c.toUpperCase())}` : null };
  } catch (e) { return null; }
}

// ---------- subscribers & access ----------
// Owner: full access. Members: owner-approved users who only receive offer alerts.
async function getSubs(env) {
  const subs = JSON.parse((await env.KV.get("subs")) || "[]");
  return subs.includes(OWNER) ? [OWNER] : []; // owner's own on/off switch
}
async function setSubs(env, s) { await env.KV.put("subs", JSON.stringify([...new Set(s)].filter((c) => c === OWNER))); }
async function getMembers(env) { return JSON.parse((await env.KV.get("members")) || "{}"); }
async function setMembers(env, m) { await env.KV.put("members", JSON.stringify(m)); }
async function getPending(env) { return JSON.parse((await env.KV.get("pending")) || "{}"); }
async function setPending(env, m) { await env.KV.put("pending", JSON.stringify(m)); }
function who(u) { return `${esc(u.name || "নাম নেই")}${u.username ? ` (@${esc(u.username)})` : ""}`; }

async function send(env, chat, text, markup) {
  const body = { chat_id: chat, text, parse_mode: "HTML", disable_web_page_preview: true };
  if (markup) body.reply_markup = markup;
  return tg(env, "sendMessage", body);
}
// Members only get link buttons (no status/history).
function viewerMarkup(markup) {
  const rows = (markup?.inline_keyboard || []).map((r) => r.filter((b) => b.url)).filter((r) => r.length);
  return rows.length ? { inline_keyboard: rows } : undefined;
}
async function broadcast(env, text, markup) {
  for (const c of await getSubs(env)) await send(env, c, text, markup);
  const members = await getMembers(env);
  let changed = false;
  for (const [id, m] of Object.entries(members)) {
    if (m.muted) continue;
    const r = await send(env, id, text, viewerMarkup(markup));
    if (!r.ok && r.error_code === 403) { delete members[id]; changed = true; } // blocked the bot
  }
  if (changed) await setMembers(env, members);
}

// Merge the live API answer into the GitHub state so every message shows fresh numbers.
async function liveState(env) {
  const state = await readState(env);
  const last = JSON.parse((await env.KV.get("last")) || "{}");
  for (const [url, pg] of Object.entries(state.pages || {})) {
    const l = last[url];
    if (l && l.status) {
      pg.status = l.status;
      if (l.status === "active") pg.active_since = l.active_since || pg.active_since;
      else if (l.inactive_since) pg.inactive_since = l.inactive_since;
    }
    if (l?.details) pg.details = { ...(pg.details || {}), ...l.details };
    if (l?.checked) pg.checked = Math.max(pg.checked || 0, l.checked);
  }
  return state;
}

// ---------- phone alarm (ntfy) + Telegram voice call (CallMeBot) ----------
// CALL_USERS secret: comma-separated Telegram @usernames. CallMeBot is free but rate-limited
// (one call per 65 s); a skipped call stays pending and is retried every ~2 minutes.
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
async function reply(env, chat, kind) {
  const now = Math.floor(Date.now() / 1000);
  try {
    const st = await liveState(env);
    const [url, pg] = Object.entries(st.pages || {})[0] || [];
    const text = kind === "history" ? historyReport(st, now) : statusReport(st, now);
    await send(env, chat, text, url ? buttons(url, pg?.status === "active") : undefined);
  } catch (e) {
    await send(env, chat, "⚠️ এই মুহূর্তে তথ্য আনা গেল না, একটু পরে আবার চেষ্টা করুন।");
  }
}
// Allowed usernames (added by owner). A user gets alerts once they open the bot and press Start.
async function getAllow(env) { return JSON.parse((await env.KV.get("allow")) || "{}"); }
async function setAllow(env, a) { await env.KV.put("allow", JSON.stringify(a)); }
const cleanName = (s) => String(s || "").trim().replace(/^@/, "").replace(/^https?:\/\/t\.me\//i, "").toLowerCase();

async function addUser(env, raw) {
  const u = cleanName(raw);
  if (!/^[a-z0-9_]{4,32}$/.test(u)) return send(env, OWNER, "⚠️ সঠিক ইউজারনেম দিন, যেমন: <code>/adduser @rahim99</code>");
  const allow = await getAllow(env);
  allow[u] = { added: Math.floor(Date.now() / 1000) };
  await setAllow(env, allow);
  return send(env, OWNER, `✅ <b>@${esc(u)}</b> যোগ করা হলো।\n\nএখন ওনাকে বলুন bot-টা খুলে একবার <b>Start</b> চাপতে — তারপর থেকেই অফারের নোটিফিকেশন পাবেন। (Telegram-এর নিয়মে কেউ Start না চাপলে bot তাকে মেসেজ পাঠাতে পারে না।)`);
}
async function removeUser(env, raw, q) {
  const u = cleanName(raw);
  const allow = await getAllow(env), members = await getMembers(env);
  const had = !!allow[u];
  delete allow[u];
  for (const [id, m] of Object.entries(members)) if (cleanName(m.username) === u) { delete members[id]; await send(env, id, "🔕 আপনার নোটিফিকেশন অ্যাক্সেস সরিয়ে নেওয়া হয়েছে।"); }
  await setAllow(env, allow); await setMembers(env, members);
  const note = had ? `🗑️ @${esc(u)} — সরানো হলো` : `ℹ️ @${esc(u)} তালিকায় ছিল না`;
  if (q) return tg(env, "editMessageText", { chat_id: q.message.chat.id, message_id: q.message.message_id, text: note, parse_mode: "HTML" });
  return send(env, OWNER, note);
}
async function usersReport(env) {
  const allow = await getAllow(env), members = await getMembers(env);
  const linked = new Map(Object.entries(members).map(([id, m]) => [cleanName(m.username), m]));
  const names = Object.keys(allow);
  const L = ["👥 <b>অনুমতিপ্রাপ্ত ইউজার</b>", LINE, `মোট: <b>${BN(names.length)} জন</b>`, ""];
  if (!names.length) L.push("এখনো কাউকে যোগ করা হয়নি।");
  for (const u of names) {
    const m = linked.get(u);
    L.push(`• @${esc(u)} — ${!m ? "⏳ এখনো Start চাপেনি" : m.muted ? "🔕 নিজে বন্ধ রেখেছে" : "🔔 নোটিফিকেশন পাচ্ছে"}`);
  }
  L.push(LINE, "➕ যোগ করতে: <code>/adduser @ইউজারনেম</code>", "🗑️ সরাতে নিচের বাটনে চাপুন");
  const rows = names.slice(0, 30).map((u) => [{ text: `🗑️ @${u} সরান`, callback_data: `rmu:${u}` }]);
  return [L.join("\n"), rows.length ? { inline_keyboard: rows } : undefined];
}

// ---------- messaging: owner <-> everyone who ever pressed Start ----------
// KV "audience": { chatId: { name, username, off (pressed /stop), blocked (blocked the bot), banned (by owner) } }
// Reply targets live in the message buttons (re:<id>), so relaying needs no KV writes.
const BATCH = 35; // free plan allows 50 outgoing requests per run
async function getAudience(env) { return JSON.parse((await env.KV.get("audience")) || "{}"); }
async function setAudience(env, a) { await env.KV.put("audience", JSON.stringify(a)); }
const reachable = (a) => Object.keys(a).filter((id) => id !== OWNER && !a[id].off && !a[id].blocked && !a[id].banned).sort((x, y) => x - y);
const fullName = (u) => [u?.first_name, u?.last_name].filter(Boolean).join(" ");

// Remember the sender; writes only when something changed. Returns their record.
async function remember(env, msg, off) {
  const id = String(msg.chat.id), a = await getAudience(env), old = a[id];
  const rec = { ...(old || {}), name: fullName(msg.from), username: msg.from?.username || "" };
  delete rec.blocked; // they can write to us, so the bot is not blocked
  if (off === true) rec.off = true;
  if (off === false) delete rec.off;
  if (JSON.stringify(rec) !== JSON.stringify(old)) { a[id] = rec; await setAudience(env, a); }
  return rec;
}
async function copyTo(env, to, from, messageId, markup) {
  const body = { chat_id: to, from_chat_id: from, message_id: messageId };
  if (markup) body.reply_markup = markup;
  let r = await tg(env, "copyMessage", body);
  const wait = r.parameters?.retry_after;
  if (!r.ok && r.error_code === 429 && wait <= 5) {
    await new Promise((res) => setTimeout(res, wait * 1000));
    r = await tg(env, "copyMessage", body);
  }
  return r;
}
async function ack(env, msg, text) { // 👍 on the message, or a short text if reactions fail
  const r = await tg(env, "setMessageReaction", { chat_id: msg.chat.id, message_id: msg.message_id, reaction: [{ type: "emoji", emoji: "👍" }] });
  if (!r.ok) await send(env, String(msg.chat.id), text);
}
async function relayToOwner(env, msg, rec) {
  const id = String(msg.chat.id);
  const re = { text: "↩️ উত্তর দিন", callback_data: `re:${id}` };
  const markup = { inline_keyboard: [[re, { text: "🚫 ব্লক", callback_data: `ban:${id}` }]] };
  const head = `💬 <b>${who(rec)}</b>`;
  let r;
  if (msg.text && msg.text.length < 3000) r = await send(env, OWNER, `${head}\n\n${esc(msg.text)}`, markup);
  else {
    await send(env, OWNER, `${head} পাঠিয়েছে 👇`, { inline_keyboard: [[re]] });
    r = await copyTo(env, OWNER, id, msg.message_id, markup);
  }
  if (r.ok) return ack(env, msg, "✅ আপনার মেসেজ পৌঁছেছে।");
  return send(env, id, "⚠️ এই মেসেজটা পাঠানো গেল না। লেখা বা ছবি আকারে আবার পাঠান।");
}
// Whom is the owner replying to? (button on the relayed message, or our "write your reply" prompt)
function replyTarget(msg) {
  const r = msg.reply_to_message;
  if (!r?.from?.is_bot) return null;
  for (const b of (r.reply_markup?.inline_keyboard || []).flat()) {
    const m = /^re:(\d+)$/.exec(b.callback_data || "");
    if (m) return m[1];
  }
  return /^✍️ 🆔 (\d+)/.exec(r.text || "")?.[1] || null;
}
async function replyToUser(env, id, msg) {
  const r = await copyTo(env, id, OWNER, msg.message_id);
  if (r.ok) return ack(env, msg, "✅ পাঠানো হয়েছে।");
  return send(env, OWNER, r.error_code === 403 ? "❌ যায়নি — এই ইউজার bot ব্লক করে রেখেছে।" : `❌ পাঠানো গেল না: ${esc(r.description)}`);
}
async function askBroadcast(env, msg) {
  const n = reachable(await getAudience(env)).length;
  return tg(env, "sendMessage", { chat_id: OWNER, parse_mode: "HTML",
    reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true },
    text: `📢 উপরের মেসেজটা <b>${BN(n)} জনকে</b> পাঠাব?`,
    reply_markup: { inline_keyboard: [[{ text: "✅ সবাইকে পাঠান", callback_data: `bc:${msg.message_id}:0` }, { text: "❌ বাতিল", callback_data: "bcx" }]] } });
}
async function runBroadcast(env, q, messageId, after) {
  const edit = (text, markup) => tg(env, "editMessageText", { chat_id: OWNER, message_id: q.message.message_id, text, parse_mode: "HTML",
    reply_markup: markup || { inline_keyboard: [] } });
  // Editing to the same text fails, so a double tap cannot send twice.
  const lock = await edit(`⏳ পাঠানো হচ্ছে…${after ? " (পরের অংশ)" : ""}`);
  if (!lock.ok) return;
  const all = reachable(await getAudience(env)).filter((id) => Number(id) > after);
  const batch = all.slice(0, BATCH), gone = [];
  let ok = 0, fail = 0, why = "";
  for (const id of batch) {
    const r = await copyTo(env, id, OWNER, messageId).catch((e) => ({ ok: false, description: "network" }));
    if (r.ok) ok++;
    else if (r.error_code === 403) gone.push(id);
    else { fail++; why = r.description || ""; }
  }
  if (gone.length) {
    const a = await getAudience(env); // fresh copy: someone may have joined meanwhile
    for (const id of gone) if (a[id]) a[id].blocked = true;
    await setAudience(env, a);
  }
  const left = all.length - batch.length;
  const L = [`📢 <b>পাঠানো শেষ${left ? " (এই অংশ)" : ""}</b>`, LINE, `✅ পেয়েছে: <b>${BN(ok)} জন</b>`];
  if (gone.length) L.push(`🚫 bot ব্লক করে রেখেছে: ${BN(gone.length)} জন`);
  if (fail) L.push(`⚠️ যায়নি: ${BN(fail)} জন (${esc(why)})`);
  if (left) L.push("", `👥 আরও ${BN(left)} জন বাকি — নিচের বাটনে চাপুন`);
  await edit(L.join("\n"), left ? { inline_keyboard: [[{ text: "▶️ বাকিদের পাঠান", callback_data: `bc:${messageId}:${batch[batch.length - 1]}` }]] } : undefined);
}
async function setBan(env, id, on) {
  const a = await getAudience(env);
  a[id] = { ...(a[id] || {}) };
  if (on) a[id].banned = true; else delete a[id].banned;
  await setAudience(env, a);
  return send(env, OWNER, on ? `🚫 <b>${who(a[id])}</b> ব্লক করা হলো। তার মেসেজ আর আসবে না।` : `✅ <b>${who(a[id])}</b> আনব্লক করা হলো।`,
    on ? { inline_keyboard: [[{ text: "↩️ আনব্লক", callback_data: `unban:${id}` }]] } : undefined);
}
// Owner's messaging buttons. Returns true when handled.
async function messagingButton(env, q) {
  const m = /^(re|ban|unban|bc):(\d+)(?::(\d+))?$/.exec(q.data || "");
  if (!m && q.data !== "bcx") return false;
  await tg(env, "answerCallbackQuery", { callback_query_id: q.id });
  if (!m) await tg(env, "editMessageText", { chat_id: OWNER, message_id: q.message.message_id, text: "❌ বাতিল — কাউকে পাঠানো হয়নি।" });
  else if (m[1] === "re") {
    const u = (await getAudience(env))[m[2]] || {};
    await tg(env, "sendMessage", { chat_id: OWNER, parse_mode: "HTML", text: `✍️ 🆔 ${m[2]} — <b>${who(u)}</b>-কে উত্তর লিখুন (লেখা, ছবি, ভিডিও সব চলবে)`, reply_markup: { force_reply: true } });
  } else if (m[1] === "bc") await runBroadcast(env, q, Number(m[2]), Number(m[3] || 0));
  else await setBan(env, m[2], m[1] === "ban");
  return true;
}

async function handleGuest(env, msg) {
  const id = String(msg.chat.id);
  const text = (msg.text || "").trim().toLowerCase();
  const stop = text.startsWith("/stop"), start = text.startsWith("/start");
  const rec = await remember(env, msg, stop ? true : start ? false : undefined);
  if (rec.banned) return;
  if (!text.startsWith("/")) return relayToOwner(env, msg, rec);

  const uname = cleanName(msg.from?.username);
  const allow = await getAllow(env), members = await getMembers(env);
  if (!uname || !allow[uname]) {
    if (members[id]) { delete members[id]; await setMembers(env, members); } // username changed or removed
    if (stop) return send(env, id, "🔕 আপনাকে আর মেসেজ পাঠানো হবে না। আবার চালু করতে /start লিখুন।");
    return send(env, id, "🔒 এটি একটি প্রাইভেট bot, তাই অফারের নোটিফিকেশন শুধু অনুমতিপ্রাপ্তরা পান।\n\n💬 কিছু বলার থাকলে এখানেই লিখুন বা ছবি পাঠান, bot-এর মালিকের কাছে পৌঁছে যাবে।");
  }
  const isNew = !members[id];
  members[id] = { ...(members[id] || {}), username: uname, name: [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(" ") };
  if (stop) {
    members[id].muted = true; await setMembers(env, members);
    return send(env, id, "🔕 নোটিফিকেশন বন্ধ। আবার চালু করতে /start লিখুন।");
  }
  delete members[id].muted; await setMembers(env, members);
  if (isNew) await send(env, OWNER, `🔗 @${esc(uname)} bot চালু করেছে — এখন থেকে নোটিফিকেশন পাবে।`);
  return send(env, id, "✅ <b>আপনি অনুমতিপ্রাপ্ত।</b>\n\nAHEALTH গিফট অফার চালু হলেই এখানে নোটিফিকেশন পাবেন। 🎁\n💬 কিছু বলার থাকলে এখানেই লিখুন, bot-এর মালিক পেয়ে যাবেন।\n\n/stop — নোটিফিকেশন বন্ধ");
}

async function handleUpdate(env, upd) {
  const from = String(upd.callback_query?.message?.chat?.id ?? upd.message?.chat?.id ?? "");
  if (from !== OWNER) {
    if (upd.callback_query) return tg(env, "answerCallbackQuery", { callback_query_id: upd.callback_query.id });
    if (upd.message?.chat?.type === "private") return handleGuest(env, upd.message);
    return;
  }
  if (upd.callback_query) {
    const q = upd.callback_query;
    if (q.data === "adduser") {
      await tg(env, "answerCallbackQuery", { callback_query_id: q.id });
      await env.KV.put("await_add", "1", { expirationTtl: 600 });
      return send(env, OWNER, "✍️ যাকে যোগ করবেন তার ইউজারনেম পাঠান (যেমন <code>@rahim99</code>)");
    }
    if (await messagingButton(env, q)) return;
    const m = /^rmu:([a-z0-9_]+)$/.exec(q.data || "");
    if (m) { await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "হয়ে গেছে ✅" }); return removeUser(env, m[1], q); }
    await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "এক সেকেন্ড…" });
    return reply(env, OWNER, q.data === "history" ? "history" : "status");
  }
  const msg = upd.message;
  if (!msg || msg.chat?.type !== "private") return;
  const chat = String(msg.chat.id);
  const raw = (msg.text || "").trim();
  const text = raw.toLowerCase();
  const target = text.startsWith("/") ? null : replyTarget(msg);
  if (target) return replyToUser(env, target, msg);
  if (!text.startsWith("/") && (await env.KV.get("await_add"))) {
    await env.KV.delete("await_add");
    return addUser(env, raw);
  }
  if (text.startsWith("/broadcast")) {
    await env.KV.delete("await_add");
    const a = await getAudience(env), ids = Object.keys(a).filter((i) => i !== OWNER), n = (k) => ids.filter((i) => a[i][k]).length;
    await send(env, chat, ["📢 <b>সবাইকে মেসেজ</b>", LINE, `👥 মোট ইউজার: ${BN(ids.length)} জন`, `✅ মেসেজ পাবে: <b>${BN(reachable(a).length)} জন</b>`,
      `🔕 নিজে বন্ধ করেছে: ${BN(n("off"))} · 🚫 bot ব্লক করেছে: ${BN(n("blocked"))} · আপনি ব্লক করেছেন: ${BN(n("banned"))}`, LINE,
      "✍️ এখন যা পাঠাতে চান এখানে পাঠান — লেখা, ছবি, ভিডিও, ফাইল। পাঠানোর আগে আমি একবার নিশ্চিত করে নেব।"].join("\n"));
  } else if (text.startsWith("/adduser")) {
    const arg = raw.split(/\s+/)[1];
    if (arg) return addUser(env, arg);
    await env.KV.put("await_add", "1", { expirationTtl: 600 });
    return send(env, chat, "✍️ যাকে যোগ করবেন তার ইউজারনেম পাঠান (যেমন <code>@rahim99</code>)");
  } else if (text.startsWith("/deluser") || text.startsWith("/removeuser")) {
    const arg = raw.split(/\s+/)[1];
    if (!arg) return send(env, chat, "যেমন: <code>/deluser @rahim99</code>");
    return removeUser(env, arg);
  } else if (text.startsWith("/users")) {
    const [t, mk] = await usersReport(env);
    const kb = mk || { inline_keyboard: [] };
    kb.inline_keyboard.unshift([{ text: "➕ ইউজার যোগ করুন", callback_data: "adduser" }]);
    await send(env, chat, t, kb);
  } else if (text.startsWith("/start")) {
    await setSubs(env, [...(await getSubs(env)), chat]);
    await send(env, chat, WELCOME);
    await reply(env, chat, "status");
  } else if (text.startsWith("/stop")) {
    await setSubs(env, []);
    await send(env, chat, "🔕 <b>আপনার নিজের নোটিফিকেশন বন্ধ করা হলো।</b>\n(যোগ করা ইউজাররা পেতে থাকবে।) আবার চালু করতে /start লিখুন।");
  } else if (text.startsWith("/history")) {
    await reply(env, chat, "history");
  } else if (text.startsWith("/status") || text === "status") {
    await reply(env, chat, "status");
  } else if (!text.startsWith("/")) {
    await askBroadcast(env, msg);
  } else {
    await send(env, chat, "🤖 কমান্ড:\n\n/broadcast — সবাইকে মেসেজ পাঠান\n/status — এখনকার অবস্থা\n/history — আগের রেকর্ড\n/adduser @নাম — ইউজার যোগ করুন\n/deluser @নাম — ইউজার সরান\n/users — যোগ করা ইউজারদের তালিকা\n/start, /stop — আপনার নোটিফিকেশন চালু/বন্ধ");
  }
}

async function upgradeWebhook(env) {
  if (await env.KV.get("hook_v5")) return;
  const info = await tg(env, "getWebhookInfo", {});
  const secret = await env.KV.get("hook_secret");
  if (info.ok && info.result.url && secret) {
    await tg(env, "setWebhook", { url: info.result.url, secret_token: secret, allowed_updates: ["message", "callback_query"] });
    await tg(env, "setMyCommands", { commands: [
      { command: "start", description: "🔔 নোটিফিকেশন চালু" },
      { command: "stop", description: "🔕 নোটিফিকেশন বন্ধ" } ] });
    await tg(env, "setMyCommands", { scope: { type: "chat", chat_id: Number(OWNER) }, commands: [
      { command: "status", description: "📊 এখনকার অবস্থা" },
      { command: "history", description: "📜 আগে কখন কতক্ষণ চালু ছিল" },
      { command: "broadcast", description: "📢 সবাইকে মেসেজ" },
      { command: "adduser", description: "➕ ইউজার যোগ করুন" },
      { command: "users", description: "👥 যোগ করা ইউজার" },
      { command: "start", description: "🔔 নোটিফিকেশন চালু" },
      { command: "stop", description: "🔕 নোটিফিকেশন বন্ধ" } ] });
    await env.KV.put("hook_v5", "1");
  }
}

async function tick(env, scheduledTime) {
  const now = Math.floor(scheduledTime / 1000);
  const minute = new Date(scheduledTime).getUTCMinutes();
  if (minute % 2 === 0) await dispatch(env); // every 2 minutes
  await upgradeWebhook(env);
  await retryCalls(env, now); // finish any CallMeBot call that was skipped earlier
  await retryNtfy(env); // repeat the phone alarm (3 alarms, ~1 minute apart)

  const state = await readState(env);
  if (!(await env.KV.get("private_v1"))) { await env.KV.put("subs", JSON.stringify([OWNER])); await env.KV.put("private_v1", "1"); }
  if (state.chat_id && !(await env.KV.get("owner_added"))) {
    await setSubs(env, [...(await getSubs(env)), String(state.chat_id)]);
    await env.KV.put("owner_added", "1");
  }
  if (state.chat_id && !(await env.KV.get("owner"))) await env.KV.put("owner", String(state.chat_id));
  const last = JSON.parse((await env.KV.get("last")) || "{}");
  const next = {};
  for (const [url, pg] of Object.entries(state.pages || {})) {
    const prev = last[url];
    const live = await directCheck(env, url); // every minute, no GitHub delay
    const status = live ? live.status : pg.status;
    let active_since = null, inactive_since = prev?.inactive_since || pg.inactive_since || null;
    if (status === "active") active_since = prev?.status === "active" && prev.active_since ? prev.active_since : (live ? now : pg.active_since || now);
    else if (prev?.status === "active" || !inactive_since) inactive_since = live ? now : pg.inactive_since || now;

    pg.status = status; pg.active_since = active_since; pg.inactive_since = inactive_since;
    if (live) pg.details = { ...(pg.details || {}), block: live.block, people: live.people || pg.details?.people, latest: live.latest || pg.details?.latest };
    next[url] = { status, active_since, inactive_since, via: live ? "api" : "github", reminded: prev?.reminded && status === "active",
      details: pg.details, checked: live ? now : pg.checked };

    if (prev && prev.status !== status) {
      if (status === "active") { await broadcast(env, activeMsg(url, pg, now), buttons(url, true)); await callAlert(env, now); }
      else if (prev.status === "active") await broadcast(env, inactiveMsg(url, pg, prev.active_since, now), buttons(url, false));
    } else if (status === "active" && active_since && now - active_since > 1800 && !prev?.reminded) {
      await broadcast(env, reminderMsg(pg, now), buttons(url, true)); // one reminder after 30 min
      next[url].reminded = true;
    }

    const checkedAt = live ? now : pg.checked;
    const stale = checkedAt && now - checkedAt > 1800;
    const warned = await env.KV.get("stale_warned");
    if (stale && !warned) {
      await broadcast(env, `⚠️ <b>Watcher ${dur(now - checkedAt)} ধরে চেক করতে পারছে না</b>\nGitHub বা নেটওয়ার্কে সমস্যা হতে পারে। ঠিক হলে আবার স্বাভাবিকভাবে চলবে।`);
      await env.KV.put("stale_warned", "1");
    } else if (!stale && warned) {
      await env.KV.delete("stale_warned");
      await broadcast(env, "✅ <b>Watcher আবার স্বাভাবিকভাবে চেক করছে।</b>");
    }
  }
  const strip = (o) => JSON.stringify(Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { ...v, checked: 0, details: { ...v.details, latest: 0 } }])));
  if (strip(next) !== strip(last) || minute % 10 === 0) await env.KV.put("last", JSON.stringify(next));
}

// OFF SWITCH: true = the bot does nothing (no replies, checks, alerts or alarms).
// To turn it on: set false, restore crons in wrangler.toml and the triggers in watch.yml, then deploy.
const BOT_OFF = true;

export default {
  async fetch(req, env, ctx) {
    if (BOT_OFF) return new Response("AHEALTH Gift Watcher OFF"); // 200, so Telegram does not queue retries
    const url = new URL(req.url);
    if (url.pathname === "/tg" && req.method === "POST") {
      const secret = await env.KV.get("hook_secret");
      if (!secret || req.headers.get("X-Telegram-Bot-Api-Secret-Token") !== secret) return new Response("forbidden", { status: 403 });
      ctx.waitUntil(handleUpdate(env, await req.json()));
      return new Response("ok");
    }
    if (url.pathname === "/setup") {
      let secret = await env.KV.get("hook_secret");
      if (secret && url.searchParams.get("key") !== secret) return new Response("forbidden", { status: 403 });
      if (!secret) { secret = crypto.randomUUID().replace(/-/g, ""); await env.KV.put("hook_secret", secret); }
      const hook = await tg(env, "setWebhook", { url: `${url.origin}/tg`, secret_token: secret, allowed_updates: ["message", "callback_query"] });
      await env.KV.delete("hook_v5");
      await upgradeWebhook(env);
      const ghTest = await dispatch(env);
      return Response.json({ telegram_webhook: hook.ok ? "OK" : hook, github_dispatch: ghTest === 204 ? "OK" : `HTTP ${ghTest}` });
    }
    return new Response("AHEALTH Gift Watcher চলছে ✅");
  },
  async scheduled(event, env, ctx) {
    if (BOT_OFF) return;
    ctx.waitUntil(tick(env, event.scheduledTime));
  },
};
