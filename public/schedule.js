// The plan is never stored. It is worked out fresh from her settings and what she has checked off,
// so falling behind or getting ahead just reshapes the days that are left.
import { VIDEOS } from "./videos.js";

export const DEFAULT_SETTINGS = {
  videoStart: "2026-12-09",
  videoEnd: "2027-01-23", // last day of videos; UWorld starts the day after by default
  uworldStart: "2027-01-24",
  doubleFrom: "2027-03-15", // two blocks a day from here
  examDate: "2027-06-03",
  totalQs: 3700,
  blockSize: 40,
  firstNbme: "2027-03-27",
  nbmeCount: 7,
  speed: 1.5,
  offWeekdays: [], // 0 = Sunday … 6 = Saturday
  offDates: [], // "YYYY-MM-DD"
};

export const emptyState = () => ({ settings: { ...DEFAULT_SETTINGS }, videosDone: {}, uworld: {}, nbmeDone: {}, tasks: {} });

// ---------- dates (plain "YYYY-MM-DD" strings, no time zones) ----------
const toUTC = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
const fromUTC = (t) => new Date(t).toISOString().slice(0, 10);
export const addDays = (d, n) => fromUTC(toUTC(d) + n * 86400000);
export const daysBetween = (a, b) => Math.round((toUTC(b) - toUTC(a)) / 86400000);
export const weekday = (d) => new Date(toUTC(d)).getUTCDay();
export const localToday = () => {
  const n = new Date();
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, "0")}-${String(n.getDate()).padStart(2, "0")}`;
};
const maxDate = (a, b) => (a > b ? a : b);
function* range(a, b) {
  for (let d = a; d <= b; d = addDays(d, 1)) yield d;
}

export const isOff = (s, d) => s.offWeekdays.includes(weekday(d)) || s.offDates.includes(d);
export const watchMin = (s, v) => v.min / (s.speed || 1);

// ---------- NBMEs: spread evenly from the first one to a week before the exam ----------
export function nbmeDates(s) {
  const last = addDays(s.examDate, -7);
  const n = Math.max(1, s.nbmeCount | 0);
  const span = Math.max(0, daysBetween(s.firstNbme, last));
  const out = [];
  let prev = null;
  for (let i = 0; i < n; i++) {
    let d = addDays(s.firstNbme, n === 1 ? 0 : Math.round((span * i) / (n - 1)));
    while (isOff(s, d) && d < s.examDate) d = addDays(d, 1); // never on a day off
    if (prev && d <= prev) d = addDays(prev, 1);
    out.push(d);
    prev = d;
  }
  return out;
}

// ---------- videos: three lists in their checklist order, spread so all three finish together ----------
function spreadVideos(s, state, today) {
  const start = maxDate(today, s.videoStart);
  const days = [...range(start, s.videoEnd)].filter((d) => !isOff(s, d));
  const byDay = {};
  const doneToday = (v) => state.videosDone[v.id] === today && start === today;
  const streams = ["micro", "pharm", "path"].map((src) => VIDEOS.filter((v) => v.src === src && (!state.videosDone[v.id] || doneToday(v))));
  const leftover = [];

  if (!days.length) {
    // past the video deadline (or every day left is off): whatever's left is catch-up
    for (const st of streams) for (const v of st) if (!state.videosDone[v.id]) leftover.push(v.id);
    return { byDay, leftover, days };
  }
  // Aim every day at an even running total across all three lists. Within a day, the list that is
  // furthest behind its own even pace goes next, so a long Pathoma lesson means less Sketchy that day.
  const S = streams.map((st) => ({
    queue: st.filter((v) => !doneToday(v)),
    forced: st.filter(doneToday), // anything checked off today stays on today's list
    total: st.reduce((a, v) => a + v.min, 0),
    cum: 0,
  }));
  const grand = S.reduce((a, s) => a + s.total, 0);
  let cum = 0;
  days.forEach((d, k) => {
    const list = (byDay[d] = []);
    if (k === 0) for (const s of S) for (const v of s.forced) (list.push(v.id), (s.cum += v.min), (cum += v.min));
    const last = k === days.length - 1;
    const target = (grand * (k + 1)) / days.length;
    for (;;) {
      const open = S.filter((s) => s.queue.length);
      if (!open.length) break;
      const s = open.reduce((a, b) => ((b.total * (k + 1)) / days.length - b.cum > (a.total * (k + 1)) / days.length - a.cum ? b : a));
      const v = s.queue[0];
      if (!last && cum + v.min / 2 > target) break;
      s.queue.shift();
      list.push(v.id);
      s.cum += v.min;
      cum += v.min;
    }
  });
  // keep the day's videos grouped by subject, each in checklist order
  const order = Object.fromEntries(VIDEOS.map((v, i) => [v.id, i]));
  for (const d in byDay) byDay[d].sort((a, b) => order[a] - order[b]);
  return { byDay, leftover, days };
}

// ---------- UWorld: 40 a day, 80 from the switch date, until the questions run out ----------
function spreadUworld(s, state, today, nbmes) {
  const doneBefore = Object.entries(state.uworld).reduce((a, [d, n]) => a + (d < today ? n : 0), 0);
  const doneTotal = Object.values(state.uworld).reduce((a, n) => a + n, 0);
  let left = Math.max(0, s.totalQs - doneBefore);
  const byDay = {};
  let finish = null;
  const start = maxDate(today, s.uworldStart);
  // count what was already done on past days
  for (const [d, n] of Object.entries(state.uworld)) if (d < start && n) byDay[d] = { qs: n, past: true };
  if (left > 0) {
    for (const d of range(start, addDays(s.examDate, -1))) {
      if (isOff(s, d) || nbmes.includes(d)) continue;
      const cap = (d >= s.doubleFrom ? 2 : 1) * s.blockSize;
      const qs = Math.min(cap, left);
      byDay[d] = { qs };
      left -= qs;
      if (left <= 0) {
        finish = d;
        break;
      }
    }
  }
  if (!finish && doneTotal >= s.totalQs) {
    finish = Object.keys(state.uworld).sort().pop() || null;
  }
  return { byDay, finish, left, doneTotal };
}

// ---------- the whole plan ----------
export function buildPlan(state, today = localToday()) {
  const s = { ...DEFAULT_SETTINGS, ...state.settings };
  const nbmes = nbmeDates(s);
  const vids = spreadVideos(s, state, today);
  const uw = spreadUworld(s, state, today, nbmes);
  const byId = Object.fromEntries(VIDEOS.map((v) => [v.id, v]));

  // planned NBMEs that slipped by without being checked move to today
  const nbmeOn = {};
  nbmes.forEach((d, i) => {
    const done = state.nbmeDone[i + 1];
    const when = done || (d < today ? today : d);
    (nbmeOn[when] ||= []).push({ n: i + 1, planned: d, done: !!done });
  });

  // past days: show what she actually checked off that day
  const doneOn = {};
  for (const [id, d] of Object.entries(state.videosDone)) (doneOn[d] ||= []).push(id);

  const first = s.videoStart < today ? s.videoStart : today;
  const days = [];
  for (const d of range(first, s.examDate)) {
    const day = { date: d, off: isOff(s, d), exam: d === s.examDate, videos: [], catchUp: [], qs: 0, nbme: nbmeOn[d] || [], review: false };
    if (d < today) day.videos = (doneOn[d] || []).sort();
    else day.videos = vids.byDay[d] || [];
    if (d === today && vids.leftover.length && !day.off) day.catchUp = vids.leftover;
    const u = uw.byDay[d];
    if (u) day.qs = u.qs;
    if (d >= s.uworldStart && !day.off && !day.exam && !day.qs && !day.nbme.length && uw.finish && d > uw.finish) day.review = true;
    day.watch = [...day.videos, ...day.catchUp.slice(0, 6)].reduce((a, id) => a + watchMin(s, byId[id]), 0);
    days.push(day);
  }

  // how heavy is today compared to an even spread from the very start?
  const allStudyDays = [...range(s.videoStart, s.videoEnd)].filter((d) => !isOff(s, d)).length || 1;
  const baseline = VIDEOS.reduce((a, v) => a + watchMin(s, v), 0) / allStudyDays;
  const videosLeft = VIDEOS.filter((v) => !state.videosDone[v.id]);

  return {
    settings: s,
    days,
    byId,
    nbmes,
    summary: {
      videosDone: VIDEOS.length - videosLeft.length,
      videosTotal: VIDEOS.length,
      watchLeft: videosLeft.reduce((a, v) => a + watchMin(s, v), 0),
      baselineWatch: baseline,
      leftover: vids.leftover.length,
      qsDone: uw.doneTotal,
      qsTotal: s.totalQs,
      uworldFinish: uw.finish,
      uworldShort: uw.finish ? 0 : uw.left, // questions that won't fit before the exam
      reviewDays: uw.finish ? daysBetween(uw.finish, s.examDate) - 1 : 0,
    },
  };
}

// ---------- every change is a small operation, so two devices can be merged ----------
export function applyOp(state, op) {
  const st = structuredClone(state);
  switch (op.t) {
    case "video":
      if (op.date) st.videosDone[op.id] = op.date;
      else delete st.videosDone[op.id];
      break;
    case "uworld": {
      const n = Math.max(0, (st.uworld[op.date] || 0) + op.delta);
      if (n) st.uworld[op.date] = n;
      else delete st.uworld[op.date];
      break;
    }
    case "uworldSet":
      if (op.qs > 0) st.uworld[op.date] = op.qs;
      else delete st.uworld[op.date];
      break;
    case "nbme":
      if (op.date) st.nbmeDone[op.n] = op.date;
      else delete st.nbmeDone[op.n];
      break;
    case "task": {
      const t = (st.tasks[op.date] ||= {});
      if (op.on) t[op.key] = true;
      else delete t[op.key];
      if (!Object.keys(t).length) delete st.tasks[op.date];
      break;
    }
    case "settings":
      st.settings = { ...st.settings, ...op.patch };
      break;
  }
  return st;
}
