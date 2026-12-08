# Step 1 Plan

A daily Step 1 study planner at step1.alexrog.com: a Cloudflare Worker (`worker/index.js`) serving `public/`, with progress kept in one Durable Object so it's the same on every device.

## What it does

- **Dec 9 – Jan 23:** every Sketchy Micro, Sketchy Pharm and Pathoma ch. 1–4 video, spread evenly across study days in checklist order (about an hour of watching a day at 1.5x). Anki reviews come first each day, and she makes cards right after each video.
- **From Jan 24:** one UWorld block (40) a day, then two blocks from Mar 15, with review and "add incorrects to Anki" each day.
- **NBMEs:** 7, spaced evenly from Mar 27 to a week before the exam. No UWorld block on NBME days.
- **After UWorld:** daily final review until the exam (Jun 3 by default).
- **Days off:** weekly and specific dates, set in Settings. All dates and numbers can be changed there too.
- **Falling behind or getting ahead:** the plan is recalculated from what's checked off, so whatever's left spreads across the remaining days. Today's list doesn't reshuffle while she checks things off.

The plan is never stored. It's computed in `public/schedule.js` from her settings plus what she's checked off. Video data in `public/videos.js` came from her three checklist PDFs (266 videos). Pathoma lesson times are each chapter's time split evenly.

## Setup

```bash
npm install
echo "SITE_PASSWORD=test" > .dev.vars   # local only
npm run dev                             # http://127.0.0.1:5190
npm test                                # checks the scheduling logic
```

## Deploy

```bash
npx wrangler login
npx wrangler secret put SITE_PASSWORD   # the password she'll type once per device
npm run deploy                          # also creates the step1.alexrog.com custom domain
```

Saves are versioned: if two devices save at once, the second replays its change on top of the first. The Durable Object also keeps 14 daily backups.
