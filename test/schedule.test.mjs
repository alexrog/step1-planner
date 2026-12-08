// Quick checks on the scheduling logic: `npm test`
import { buildPlan, emptyState, applyOp, addDays } from "../public/schedule.js";
import assert from "node:assert";

const day = (p, d) => p.days.find((x) => x.date === d);

// perfect adherence with Sundays off: every video done by the deadline, days roughly even
let st = applyOp(emptyState(), { t: "settings", patch: { offWeekdays: [0] } });
const loads = [];
for (let d = "2026-12-09"; d <= "2027-01-23"; d = addDays(d, 1)) {
  const today = day(buildPlan(st, d), d);
  if (today.off) { assert.equal(today.videos.length, 0); continue; }
  loads.push(today.watch);
  // checking things off mid-day must not reshuffle today's list
  const half = today.videos.slice(0, 3);
  for (const id of half) st = applyOp(st, { t: "video", id, date: d });
  assert.deepEqual(day(buildPlan(st, d), d).videos, today.videos, `today's list changed on ${d}`);
  for (const id of today.videos) st = applyOp(st, { t: "video", id, date: d });
}
assert.equal(buildPlan(st, "2027-01-24").summary.videosDone, 266);
assert.ok(Math.max(...loads) < 90 && Math.min(...loads) > 35, `uneven days: ${Math.min(...loads)}–${Math.max(...loads)} min`);

// UWorld: 40/day, 80/day from the switch date, none on NBME days
const p = buildPlan(emptyState(), "2026-12-08");
assert.equal(day(p, "2027-01-24").qs, 40);
assert.equal(day(p, "2027-03-16").qs, 80);
for (const d of p.nbmes) assert.equal(day(p, d).qs, 0);
assert.equal(p.nbmes.length, 7);
assert.ok(p.nbmes[6] <= "2027-05-27");

console.log("all good · video days", Math.round(Math.min(...loads)), "–", Math.round(Math.max(...loads)), "min · UWorld done", p.summary.uworldFinish);
