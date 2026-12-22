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
async function ownerAccess(env, action, id, q) {
  const members = await getMembers(env), pending = await getPending(env);
  const u = pending[id] || members[id] || { name: id };
  let note;
  if (action === "ok") {
    members[id] = { name: u.name, username: u.username, added: Math.floor(Date.now() / 1000) };
    delete pending[id];
    await send(env, id, "✅ <b>আপনাকে অনুমতি দেওয়া হয়েছে!</b>\n\nএখন থেকে AHEALTH গিফট অফার চালু হলেই এখানে নোটিফিকেশন পাবেন। 🎁\n\n/stop — নোটিফিকেশন বন্ধ\n/start — আবার চালু");
    note = `✅ ${who(u)} — অনুমতি দেওয়া হলো`;
  } else if (action === "no") {
    delete pending[id];
    note = `❌ ${who(u)} — অনুরোধ বাতিল`;
  } else if (action === "rm") {
    delete members[id];
    await send(env, id, "🔕 আপনার নোটিফিকেশন অ্যাক্সেস সরিয়ে নেওয়া হয়েছে।");
    note = `🗑️ ${who(u)} — অ্যাক্সেস সরানো হলো`;
  }
  await setMembers(env, members); await setPending(env, pending);
  if (q) await tg(env, "editMessageText", { chat_id: q.message.chat.id, message_id: q.message.message_id, text: note, parse_mode: "HTML" });
  else await send(env, OWNER, note);
}

async function usersReport(env) {
  const members = await getMembers(env), pending = await getPending(env);
  const L = ["👥 <b>অ্যাক্সেস তালিকা</b>", LINE, `👑 আপনি (মালিক)`, ""];
  const ids = Object.keys(members);
  L.push(`🔔 নোটিফিকেশন পাচ্ছে: <b>${BN(ids.length)} জন</b>`);
  for (const [id, m] of Object.entries(members)) L.push(`• ${who(m)} <code>${id}</code>${m.muted ? " 🔕" : ""}`);
  if (Object.keys(pending).length) {
    L.push("", `⏳ অপেক্ষায় আছে: ${BN(Object.keys(pending).length)} জন`);
    for (const [id, m] of Object.entries(pending)) L.push(`• ${who(m)} <code>${id}</code>`);
  }
  L.push(LINE, "সরাতে নিচের বাটনে চাপুন।", "হাতে যোগ করতে: <code>/add আইডি</code>");
  const rows = [
    ...Object.entries(pending).slice(0, 10).map(([id, m]) => [{ text: `✅ ${m.name || id}`, callback_data: `ok:${id}` }, { text: "❌", callback_data: `no:${id}` }]),
    ...ids.slice(0, 20).map((id) => [{ text: `🗑️ ${members[id].name || id} সরান`, callback_data: `rm:${id}` }]),
  ];
  return [L.join("\n"), rows.length ? { inline_keyboard: rows } : undefined];
}

async function handleGuest(env, msg) {
  const id = String(msg.chat.id);
  const text = (msg.text || "").trim().toLowerCase();
  const members = await getMembers(env);
  if (members[id]) {
    if (text.startsWith("/stop")) { members[id].muted = true; await setMembers(env, members);
      return send(env, id, "🔕 নোটিফিকেশন বন্ধ। আবার চালু করতে /start লিখুন।"); }
    if (text.startsWith("/start")) { delete members[id].muted; await setMembers(env, members);
      return send(env, id, "🔔 <b>নোটিফিকেশন চালু আছে।</b>\nAHEALTH গিফট অফার চালু হলেই এখানে জানানো হবে। 🎁\n\n/stop — নোটিফিকেশন বন্ধ"); }
    return send(env, id, `✅ আপনি নোটিফিকেশন ${members[id].muted ? "বন্ধ রেখেছেন (/start দিয়ে চালু করুন)" : "পাচ্ছেন — অফার চালু হলেই জানানো হবে"}।`);
  }
  const pending = await getPending(env);
  if (pending[id]) return send(env, id, "⏳ আপনার অনুরোধ মালিকের কাছে পাঠানো আছে। অনুমতি পেলে এখানে জানানো হবে।");
  if (Object.keys(pending).length >= 50) return send(env, id, "🔒 এটি একটি প্রাইভেট bot।");
  const u = { name: [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(" "), username: msg.from?.username, at: Math.floor(Date.now() / 1000) };
  pending[id] = u; await setPending(env, pending);
  await send(env, OWNER, `🙋 <b>নতুন অ্যাক্সেস অনুরোধ</b>\n${LINE}\n👤 ${who(u)}\n🆔 <code>${id}</code>\n\nএকে শুধু অফারের নোটিফিকেশন পাওয়ার অনুমতি দেবেন?`,
    { inline_keyboard: [[{ text: "✅ অনুমতি দিন", callback_data: `ok:${id}` }, { text: "❌ বাতিল", callback_data: `no:${id}` }]] });
  return send(env, id, "🔒 <b>এটি একটি প্রাইভেট bot।</b>\n\nআপনার অনুরোধ মালিকের কাছে পাঠানো হয়েছে। অনুমতি পেলে এখানে জানিয়ে দেওয়া হবে।");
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
    const m = /^(ok|no|rm):(-?\d+)$/.exec(q.data || "");
    if (m) { await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "হয়ে গেছে ✅" }); return ownerAccess(env, m[1], m[2], q); }
    await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "এক সেকেন্ড…" });
    return reply(env, String(q.message.chat.id), q.data === "history" ? "history" : "status");
  }
  const msg = upd.message;
  if (!msg || msg.chat?.type !== "private") return;
  const chat = String(msg.chat.id);
  const text = (msg.text || "").trim().toLowerCase();
  if (text.startsWith("/start")) {
    await setSubs(env, [...(await getSubs(env)), chat]);
    await send(env, chat, WELCOME);
    await reply(env, chat, "status");
  } else if (text.startsWith("/stop")) {
    await setSubs(env, []);
    await send(env, chat, "🔕 <b>আপনার নিজের নোটিফিকেশন বন্ধ করা হলো।</b>\n(অনুমতি পাওয়া ইউজাররা পেতে থাকবে।) আবার চালু করতে /start লিখুন।");
  } else if (text.startsWith("/users")) {
    const [t, mk] = await usersReport(env);
    await send(env, chat, t, mk);
  } else if (text.startsWith("/add") || text.startsWith("/remove")) {
    const id = (text.split(/\s+/)[1] || "").trim();
    if (!/^-?\d+$/.test(id)) return send(env, chat, "আইডি দিন, যেমন: <code>/add 123456789</code>");
    await ownerAccess(env, text.startsWith("/add") ? "ok" : "rm", id);
  } else if (text.startsWith("/history")) {
    await reply(env, chat, "history");
  } else if (text.startsWith("/status") || text === "status") {
    await reply(env, chat, "status");
  } else {
    await send(env, chat, "🤖 কমান্ড:\n\n/status — এখনকার অবস্থা\n/history — আগের রেকর্ড\n/users — কারা অ্যাক্সেস পেয়েছে\n/add আইডি — কাউকে অনুমতি দিন\n/remove আইডি — অনুমতি সরান\n/start, /stop — আপনার নোটিফিকেশন চালু/বন্ধ");
  }
}

async function upgradeWebhook(env) {
  if (await env.KV.get("hook_v3")) return;
  const info = await tg(env, "getWebhookInfo", {});
  const secret = await env.KV.get("hook_secret");
  if (info.ok && info.result.url && secret) {
    await tg(env, "setWebhook", { url: info.result.url, secret_token: secret, allowed_updates: ["message", "callback_query"] });
    await tg(env, "setMyCommands", { commands: [
      { command: "start", description: "🔔 নোটিফিকেশন চালু / অনুমতি চান" },
      { command: "stop", description: "🔕 নোটিফিকেশন বন্ধ" } ] });
    await tg(env, "setMyCommands", { scope: { type: "chat", chat_id: Number(OWNER) }, commands: [
      { command: "status", description: "📊 এখনকার অবস্থা" },
      { command: "history", description: "📜 আগে কখন কতক্ষণ চালু ছিল" },
      { command: "users", description: "👥 কারা অ্যাক্সেস পেয়েছে" },
      { command: "start", description: "🔔 নোটিফিকেশন চালু" },
      { command: "stop", description: "🔕 নোটিফিকেশন বন্ধ" } ] });
    await env.KV.put("hook_v3", "1");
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
      if (secret && url.searchParams.get("key") !== secret) return new Response("forbidden", { status: 403 });
      if (!secret) { secret = crypto.randomUUID().replace(/-/g, ""); await env.KV.put("hook_secret", secret); }
      const hook = await tg(env, "setWebhook", { url: `${url.origin}/tg`, secret_token: secret, allowed_updates: ["message", "callback_query"] });
      await env.KV.delete("hook_v3");
      await upgradeWebhook(env);
      const ghTest = await dispatch(env);
      return Response.json({ telegram_webhook: hook.ok ? "OK" : hook, github_dispatch: ghTest === 204 ? "OK" : `HTTP ${ghTest}` });
    }
    return new Response("AHEALTH Gift Watcher চলছে ✅");
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(tick(env, event.scheduledTime));
  },
};
