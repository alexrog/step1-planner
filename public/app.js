import { buildPlan, emptyState, applyOp, localToday, addDays, daysBetween, DEFAULT_SETTINGS, weekday } from "./schedule.js";

// ---------------------------------------------------------------- state + saving
let state = null;
let version = 0;
let pending = []; // changes not yet confirmed by the server
let saving = false;
let tab = "today";
let openDays = new Set();
let me = null; // signed-in name
try { me = localStorage.getItem("step1-user"); localStorage.removeItem("step1-cache"); } catch {}
const cacheKey = () => "step1-cache:" + (me || "");

const SRC = {
  micro: { name: "Sketchy Micro", cls: "micro" },
  pharm: { name: "Sketchy Pharm", cls: "pharm" },
  path: { name: "Pathoma", cls: "path" },
};

const withDefaults = (st) => {
  const base = emptyState();
  const s = st || base;
  return { ...base, ...s, settings: { ...DEFAULT_SETTINGS, ...(s.settings || {}) } };
};

function cache() {
  try { if (me) localStorage.setItem(cacheKey(), JSON.stringify({ state, version, pending })); } catch {}
}

async function api(method, body) {
  const r = await fetch("/api/state", {
    method,
    headers: { "content-type": "application/json", "x-requested-with": "step1" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 401) { location.href = "/login"; throw new Error("signed out"); }
  return { status: r.status, data: await r.json() };
}

async function load() {
  try {
    const c = me ? JSON.parse(localStorage.getItem(cacheKey()) || "null") : null;
    if (c && c.state) { state = withDefaults(c.state); version = c.version; pending = c.pending || []; showName(); render(); }
  } catch {}
  try {
    const { data } = await api("GET");
    if (data.name !== me) {
      // signed in as someone else on this device: never mix in another person's unsaved changes
      me = data.name;
      try { localStorage.setItem("step1-user", me); } catch {}
      pending = [];
    }
    showName();
    let base = withDefaults(data.state);
    for (const op of pending) base = applyOp(base, op);
    state = base;
    version = data.version;
    setSync(pending.length ? "saving" : "saved");
    render();
    if (pending.length) flush();
  } catch (e) {
    if (!state) { state = emptyState(); render(); }
    setSync("offline");
  }
}

function change(op) {
  state = applyOp(state, op);
  pending.push(op);
  cache();
  render();
  flush();
}

async function flush() {
  if (saving || !pending.length) return;
  saving = true;
  setSync("saving");
  const sent = pending.length;
  try {
    const { status, data } = await api("PUT", { version, state });
    if (status === 409) {
      // another device saved first: start from theirs and replay our changes on top
      let base = withDefaults(data.state);
      for (const op of pending) base = applyOp(base, op);
      state = base;
      version = data.version;
      saving = false;
      render();
      return flush();
    }
    if (status !== 200) throw new Error(data.error || "save failed");
    version = data.version;
    pending = pending.slice(sent);
    setSync(pending.length ? "saving" : "saved");
  } catch (e) {
    setSync("offline");
    setTimeout(() => { saving = false; flush(); }, 5000);
    cache();
    return;
  }
  saving = false;
  cache();
  if (pending.length) flush();
}

async function refresh() {
  if (pending.length || saving) return;
  try {
    const { data } = await api("GET");
    if (data.version !== version) { state = withDefaults(data.state); version = data.version; cache(); }
    render();
  } catch {}
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") refresh(); });
setInterval(refresh, 60000);

function showName() {
  const el = document.getElementById("who");
  if (el) el.textContent = me || "";
}

function setSync(s) {
  const el = document.getElementById("sync");
  el.className = "sync " + s;
  el.textContent = { saving: "Saving…", saved: "Saved", offline: "Offline · will save later" }[s] || "";
}

// ---------------------------------------------------------------- helpers
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DOW_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const fmtDate = (d, long) => `${(long ? DOW_LONG : DOW)[weekday(d)]}, ${MON[+d.slice(5, 7) - 1]} ${+d.slice(8, 10)}`;
const fmtShort = (d) => `${MON[+d.slice(5, 7) - 1]} ${+d.slice(8, 10)}`;
const fmtMin = (m) => {
  m = Math.round(m);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60), r = m % 60;
  return r ? `${h} hr ${r} min` : `${h} hr`;
};
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

function check(on, attrs, label, sub = "", extra = "") {
  return `<label class="row ${on ? "done" : ""} ${extra}">
    <input type="checkbox" ${on ? "checked" : ""} ${attrs}>
    <span class="box" aria-hidden="true"></span>
    <span class="txt"><span class="lbl">${label}</span>${sub ? `<span class="sub">${sub}</span>` : ""}</span>
  </label>`;
}

function videoRows(plan, ids, today) {
  const groups = {};
  for (const id of ids) (groups[plan.byId[id].src] ||= []).push(plan.byId[id]);
  return ["micro", "pharm", "path"].filter((s) => groups[s]).map((src) => `
    <div class="subj ${SRC[src].cls}">${SRC[src].name}</div>
    ${groups[src].map((v) => {
      const done = state.videosDone[v.id];
      const t = `${v.approx ? "~" : ""}${Math.round(v.min / plan.settings.speed)} min`;
      return check(!!done, `data-video="${v.id}"`, esc(v.title), `${esc(v.group)} · ${t}`);
    }).join("")}`).join("");
}

// ---------------------------------------------------------------- one day's to-do list
function dayList(plan, day, today, isToday) {
  const s = plan.settings;
  const tasks = state.tasks[day.date] || {};
  const task = (key, label, sub) => check(!!tasks[key], `data-task="${key}" data-date="${day.date}"`, label, sub);
  let html = "";

  if (day.exam) return `<div class="banner exam">Exam day. You've got this.</div>`;
  if (day.off) {
    return `<div class="banner off">Day off. Rest up.</div>
      ${task("anki", "Anki reviews (optional)", "Keeping up with reviews makes tomorrow easier")}`;
  }

  html += task("anki", "Anki reviews", "Do these first");

  for (const nb of day.nbme) {
    const done = state.nbmeDone[nb.n];
    const late = nb.planned < day.date && !done ? ` · was planned for ${fmtShort(nb.planned)}` : "";
    html += `<div class="subj nbme">Practice exam</div>`;
    html += check(!!done, `data-nbme="${nb.n}" data-date="${day.date}"`, `NBME practice exam #${nb.n}`, `Take it timed, like the real thing${late}`);
    html += task("nbmeReview", "Review the NBME", "Go through every question, especially misses");
  }

  if (day.qs) {
    const done = state.uworld[day.date] || 0;
    const blocks = Math.ceil(day.qs / s.blockSize);
    html += `<div class="subj uworld">UWorld</div>`;
    for (let b = 0; b < blocks; b++) {
      const size = Math.min(s.blockSize, day.qs - b * s.blockSize);
      const on = done >= Math.min(day.qs, (b + 1) * s.blockSize);
      html += check(on, `data-block="${b}" data-size="${size}" data-date="${day.date}" data-qs="${day.qs}"`, `Block ${b + 1} · ${size} questions`, "Then review every answer, right and wrong, with First Aid");
    }
    html += task("incorrects", "Add incorrects to Anki");
  }

  if (day.review) {
    html += `<div class="subj review">Final review</div>`;
    html += task("review", "Review UWorld incorrects", "Plus any high-yield topics you want to tighten up");
  }

  if (day.videos.length) {
    html += `<p class="hint">Make the Anki cards for each video right after you watch it.</p>`;
    html += videoRows(plan, day.videos, today);
  }
  if (day.catchUp.length) {
    // show a few at a time so a big backlog doesn't swamp the day
    const shown = day.catchUp.slice(0, 6);
    const more = day.catchUp.length - shown.length;
    html += `<div class="subj catch">Videos still left · ${day.catchUp.length}</div><p class="hint">These are past the video deadline. Fit a few in when you can${more ? `. The next ones show up as you finish these` : ""}.</p>`;
    html += videoRows(plan, shown, today);
  }
  return html;
}

function daySummary(plan, day) {
  if (day.exam) return "Exam day";
  if (day.off) return "Day off";
  const bits = [];
  if (day.nbme.length) bits.push(day.nbme.map((n) => `NBME #${n.n}`).join(", "));
  if (day.qs) bits.push(`UWorld ${day.qs}`);
  if (day.review) bits.push("Review");
  if (day.videos.length) bits.push(`${plural(day.videos.length, "video")} · ${fmtMin(day.watch)}`);
  return bits.join(" · ") || "Anki reviews";
}

function dayProgress(plan, day) {
  // fraction done, for the little ring on the Plan tab
  let total = 0, done = 0;
  for (const id of day.videos) { total++; if (state.videosDone[id]) done++; }
  if (day.qs) { total++; if ((state.uworld[day.date] || 0) >= day.qs) done++; }
  for (const nb of day.nbme) { total++; if (state.nbmeDone[nb.n]) done++; }
  return total ? done / total : 0;
}

// ---------------------------------------------------------------- Today
function renderToday(plan, today) {
  const s = plan.settings;
  const sum = plan.summary;
  let day = plan.days.find((d) => d.date === today);
  let html = "";

  if (today < s.videoStart) {
    day = plan.days.find((d) => d.date === s.videoStart);
    html += `<section class="hero"><div class="kicker">Starts ${fmtDate(s.videoStart, true)}</div><h1>Your plan is ready</h1>
      <p>Here's what the first day looks like. Pick any days off in Settings first.</p></section>`;
    html += `<section class="card"><h2>${fmtDate(day.date, true)}</h2>${dayList(plan, day, today, false)}</section>`;
    return html;
  }
  if (!day) return `<section class="hero"><h1>Exam's done!</h1><p>Hope it went great.</p></section>`;

  // phase line
  let phase = "", status = "";
  if (today <= s.videoEnd) {
    const studyDays = plan.days.filter((d) => d.date >= s.videoStart && d.date <= s.videoEnd && !d.off);
    const n = studyDays.findIndex((d) => d.date === today) + 1;
    phase = n ? `Videos · day ${n} of ${studyDays.length}` : "Videos";
    if (!day.off && day.watch > sum.baselineWatch * 1.25) status = `<div class="status warn">A little extra today to catch up. Every day left is spread evenly.</div>`;
    else if (!day.off && day.watch < sum.baselineWatch * 0.75 && day.videos.length) status = `<div class="status good">You're ahead, so today is lighter.</div>`;
    else status = `<div class="status good">On track to finish all videos by ${fmtShort(s.videoEnd)}.</div>`;
  } else if (sum.uworldFinish && today > sum.uworldFinish) {
    phase = `Final review · ${plural(daysBetween(today, s.examDate), "day")} to the exam`;
  } else if (today >= s.uworldStart) {
    phase = `UWorld · ${sum.qsDone.toLocaleString()} of ${sum.qsTotal.toLocaleString()} questions`;
    status = sum.uworldFinish
      ? `<div class="status good">On pace to finish UWorld ${fmtShort(sum.uworldFinish)}, leaving ${plural(Math.floor(sum.reviewDays / 7), "week")} for review.</div>`
      : `<div class="status warn">At this pace about ${sum.uworldShort} questions won't fit before the exam. Try moving "two blocks a day" earlier in Settings.</div>`;
  }

  html += `<section class="hero"><div class="kicker">${phase}</div><h1>${fmtDate(today, true)}</h1>
    ${!day.off && day.watch ? `<p class="time">About ${fmtMin(day.watch)} of videos at ${s.speed}x, plus Anki</p>` : ""}
    ${status}</section>`;
  html += `<section class="card">${dayList(plan, day, today, true)}</section>`;

  const next = plan.days.find((d) => d.date > today && !d.off);
  if (next) {
    html += `<details class="card peek"><summary><span>Next up: ${fmtDate(next.date)}</span><span class="muted">${daySummary(plan, next)}</span></summary>
      <div class="peek-body">${dayList(plan, next, today, false)}</div></details>`;
  }
  return html;
}

// ---------------------------------------------------------------- Plan
function bar(label, n, total, cls) {
  const pct = total ? Math.min(100, Math.round((n / total) * 100)) : 0;
  return `<div class="prog"><div class="prog-top"><span>${label}</span><span class="muted">${n.toLocaleString()} / ${total.toLocaleString()}</span></div>
    <div class="track"><div class="fill ${cls}" style="width:${pct}%"></div></div></div>`;
}

function renderPlan(plan, today) {
  const s = plan.settings, sum = plan.summary;
  const nbDone = Object.keys(state.nbmeDone).length;
  let html = `<section class="card">
    <h2>Progress</h2>
    ${bar("Videos", sum.videosDone, sum.videosTotal, "v")}
    ${bar("UWorld questions", sum.qsDone, sum.qsTotal, "u")}
    ${bar("NBME practice exams", nbDone, s.nbmeCount, "n")}
  </section>
  <section class="card">
    <h2>The big picture</h2>
    <ul class="mile">
      <li><b>${fmtShort(s.videoStart)} – ${fmtShort(s.videoEnd)}</b><span>All Sketchy Micro, Sketchy Pharm and Pathoma videos, with Anki cards the same day</span></li>
      <li><b>${fmtShort(s.uworldStart)}</b><span>UWorld starts: ${s.blockSize} questions a day</span></li>
      <li><b>${fmtShort(s.doubleFrom)}</b><span>Up to ${s.blockSize * 2} questions a day (two blocks)</span></li>
      <li><b>${plan.nbmes.map(fmtShort).join(", ")}</b><span>NBME practice exams</span></li>
      <li><b>${sum.uworldFinish ? "≈ " + fmtShort(sum.uworldFinish) : "—"}</b><span>${sum.uworldFinish ? `UWorld finished, about ${plural(Math.floor(sum.reviewDays / 7), "week")} left for final review` : `UWorld won't finish before the exam at this pace`}</span></li>
      <li><b>${fmtShort(s.examDate)}</b><span>Step 1</span></li>
    </ul>
  </section>`;

  // weeks
  let week = null;
  html += `<section class="weeks">`;
  for (const day of plan.days) {
    const wk = addDays(day.date, -((weekday(day.date) + 6) % 7)); // Monday
    if (wk !== week) {
      if (week) html += `</div>`;
      week = wk;
      html += `<h3 class="wk">Week of ${fmtShort(wk)}</h3><div class="card days">`;
    }
    const isToday = day.date === today;
    const past = day.date < today;
    const p = dayProgress(plan, day);
    const open = openDays.has(day.date);
    const cls = ["day", isToday ? "today" : "", past ? "past" : "", day.off ? "off" : "", day.exam ? "exam" : ""].join(" ");
    html += `<div class="${cls}">
      <button class="day-head" data-open="${day.date}">
        <span class="ring" style="--p:${p}"></span>
        <span class="dd"><b>${fmtDate(day.date)}${isToday ? " · Today" : ""}</b><span class="muted">${past && !day.videos.length && !day.qs && !day.nbme.length && !day.off ? "Nothing checked off" : daySummary(plan, day)}</span></span>
        <span class="chev">${open ? "−" : "+"}</span>
      </button>
      ${open ? `<div class="day-body">${past ? pastList(plan, day) : dayList(plan, day, today, isToday)}</div>` : ""}
    </div>`;
  }
  html += `</div></section>`;
  return html;
}

function pastList(plan, day) {
  if (day.off) return `<p class="muted pad">Day off.</p>`;
  let html = "";
  if (day.qs) html += `<p class="pad">UWorld: ${day.qs} questions done</p>`;
  for (const nb of day.nbme) html += `<p class="pad">NBME #${nb.n} ${state.nbmeDone[nb.n] ? "done" : "not done"}</p>`;
  if (day.videos.length) html += videoRows(plan, day.videos);
  return html || `<p class="muted pad">Nothing checked off this day. Anything unfinished moved to the days ahead.</p>`;
}

// ---------------------------------------------------------------- Settings
function renderSettings(plan, today) {
  const s = plan.settings;
  const dateField = (key, label, help) => `<label class="field"><span><b>${label}</b>${help ? `<small>${help}</small>` : ""}</span>
    <input type="date" value="${s[key]}" data-set="${key}"></label>`;
  const numField = (key, label, help, step = 1) => `<label class="field"><span><b>${label}</b>${help ? `<small>${help}</small>` : ""}</span>
    <input type="number" inputmode="decimal" step="${step}" value="${s[key]}" data-setnum="${key}"></label>`;
  const offList = [...s.offDates].sort();
  return `
  <section class="card">
    <h2>Days off</h2>
    <p class="muted">No videos or questions on these days. Everything else spreads out around them.</p>
    <div class="label">Every week</div>
    <div class="dows">${DOW.map((d, i) => `<button class="dow ${s.offWeekdays.includes(i) ? "on" : ""}" data-dow="${i}">${d}</button>`).join("")}</div>
    <div class="label">Specific days</div>
    <div class="offs">${offList.length ? offList.map((d) => `<span class="chip">${fmtDate(d)} <button data-rmoff="${d}" aria-label="Remove">×</button></span>`).join("") : `<span class="muted">None yet</span>`}</div>
    <div class="addoff"><input type="date" id="newoff" min="${today}"><button id="addoff">Add day off</button></div>
  </section>
  <section class="card">
    <h2>Dates</h2>
    ${dateField("examDate", "Exam date", "Change this once the real date is set")}
    ${dateField("videoStart", "Start videos")}
    ${dateField("videoEnd", "Finish videos by")}
    ${dateField("uworldStart", "Start UWorld")}
    ${dateField("doubleFrom", "Two blocks a day from")}
    ${dateField("firstNbme", "First NBME")}
  </section>
  <section class="card">
    <h2>Numbers</h2>
    ${numField("blockSize", "Questions per block")}
    ${numField("totalQs", "UWorld questions total")}
    ${numField("nbmeCount", "NBME practice exams")}
    ${numField("speed", "Video speed", "1.5 means 1.5x", 0.25)}
    <label class="field"><span><b>UWorld questions done so far</b><small>Fix this if the count is ever off</small></span>
      <input type="number" inputmode="numeric" value="${plan.summary.qsDone}" id="qsfix"></label>
  </section>
  <section class="card about">
    <h2>How this plan works</h2>
    <p>Each study day gets an even share of the videos left, mixing Sketchy Micro, Sketchy Pharm and Pathoma in checklist order so all three finish by your video deadline. If you miss a day, the rest spreads across the days that are left. If you get ahead, the next days get lighter.</p>
    <p>From the UWorld start date it's one block a day, then two blocks a day from the date you pick. NBMEs are spaced evenly from the first one to a week before the exam. Once UWorld is done, the remaining days are for reviewing incorrects and high-yield topics.</p>
    <h3>A few study tips with good evidence behind them</h3>
    <ul>
      <li><b>Do Anki reviews every day, first thing.</b> Testing yourself and spacing it out are the two best-supported study techniques (Dunlosky et al., 2013), and students who used Anki more consistently scored higher on Step 1 (Lu et al., 2021).</li>
      <li><b>Questions over rereading.</b> Rereading and highlighting don't reliably help; doing questions does. More UWorld use goes with higher Step 1 scores (Parry et al., 2019).</li>
      <li><b>Use NBMEs to check readiness.</b> Each score report estimates your chance of passing if you tested within a week. Don't retake the same form, because the estimate gets less reliable.</li>
      <li><b>Protect your sleep.</b> Most students sleep badly in the month before Step 1, and tired brains miss details in long question stems.</li>
    </ul>
  </section>
  <section class="card">
    <h2>Your account</h2>
    <p class="muted">Signed in as <b>${esc(me || "")}</b>. Your plan and progress are saved online, so sign in with the same name on your phone, laptop or iPad and you'll see the same thing. On iPhone, tap Share → Add to Home Screen to get an app icon.</p>
    <button class="signout" id="signout">Sign out</button>
  </section>`;
}

// ---------------------------------------------------------------- render + events
function render() {
  if (!state) return;
  const today = localToday();
  const plan = buildPlan(state, today);
  const view = document.getElementById("view");
  const y = window.scrollY;
  view.innerHTML = tab === "today" ? renderToday(plan, today) : tab === "plan" ? renderPlan(plan, today) : renderSettings(plan, today);
  window.scrollTo(0, y);
  document.querySelectorAll(".tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
}

document.querySelector(".tabs").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-tab]");
  if (!b) return;
  tab = b.dataset.tab;
  render();
  window.scrollTo(0, 0);
  if (tab === "plan") requestAnimationFrame(() => document.querySelector(".day.today")?.scrollIntoView({ block: "center" }));
});

document.getElementById("view").addEventListener("change", (e) => {
  const t = e.target;
  const today = localToday();
  if (t.dataset.video) change({ t: "video", id: t.dataset.video, date: t.checked ? today : null });
  else if (t.dataset.task) change({ t: "task", date: t.dataset.date, key: t.dataset.task, on: t.checked });
  else if (t.dataset.nbme) change({ t: "nbme", n: t.dataset.nbme, date: t.checked ? t.dataset.date : null });
  else if (t.dataset.block !== undefined) {
    // blocks are cumulative: checking block 2 means both are done; unchecking block 1 undoes both
    const b = +t.dataset.block, size = state.settings.blockSize, qs = +t.dataset.qs;
    const want = t.checked ? Math.min(qs, (b + 1) * size) : b * size;
    change({ t: "uworldSet", date: t.dataset.date, qs: want });
  } else if (t.dataset.set) {
    if (t.value) change({ t: "settings", patch: { [t.dataset.set]: t.value } });
  } else if (t.dataset.setnum) {
    const v = parseFloat(t.value);
    if (v > 0) change({ t: "settings", patch: { [t.dataset.setnum]: v } });
  } else if (t.id === "qsfix") {
    // put the difference on today so the total matches what she typed
    const want = Math.max(0, parseInt(t.value, 10) || 0);
    const cur = Object.values(state.uworld).reduce((a, n) => a + n, 0);
    change({ t: "uworld", date: today, delta: want - cur });
  }
});

document.getElementById("view").addEventListener("click", (e) => {
  const t = e.target.closest("button");
  if (!t) return;
  const s = state.settings;
  if (t.dataset.open) {
    openDays.has(t.dataset.open) ? openDays.delete(t.dataset.open) : openDays.add(t.dataset.open);
    render();
  } else if (t.dataset.dow !== undefined) {
    const i = +t.dataset.dow;
    const next = s.offWeekdays.includes(i) ? s.offWeekdays.filter((x) => x !== i) : [...s.offWeekdays, i].sort();
    if (next.length >= 7) return;
    change({ t: "settings", patch: { offWeekdays: next } });
  } else if (t.dataset.rmoff) {
    change({ t: "settings", patch: { offDates: s.offDates.filter((d) => d !== t.dataset.rmoff) } });
  } else if (t.id === "signout") {
    signOut();
  } else if (t.id === "addoff") {
    const d = document.getElementById("newoff").value;
    if (d && !s.offDates.includes(d)) change({ t: "settings", patch: { offDates: [...s.offDates, d] } });
  }
});

async function signOut() {
  if (pending.length && !confirm("Some changes haven't saved yet. Sign out anyway?")) return;
  try { await fetch("/api/logout", { method: "POST", headers: { "x-requested-with": "step1" } }); } catch {}
  try { localStorage.removeItem(cacheKey()); localStorage.removeItem("step1-user"); } catch {}
  location.href = "/login";
}

// re-draw after midnight so "today" moves on
let shownDay = localToday();
setInterval(() => { if (localToday() !== shownDay) { shownDay = localToday(); render(); } }, 60000);

load();
