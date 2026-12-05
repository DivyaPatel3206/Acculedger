# Running AccuLedger on free plans

This setup runs the whole app for ₹0 a month: **Vercel Hobby** (the app), **Neon Free** (the database) and a **free
outside scheduler** for the background jobs. It covers the four limits of serverless hosting:

| Limit | What AccuLedger does |
|---|---|
| Reading bills (OCR) is too heavy for a serverless function | Bills are read **on the person's own device** in the browser, then uploaded with the text. The server only reads what the device could not (`OCR_SERVER_MODE`). |
| Vercel Hobby runs crons only once a day | A free outside scheduler (cron-job.org or Upstash QStash) calls the job URLs. |
| Rate limits counted in memory don't hold across copies of the app | All limits are counted in Postgres (migration `0018_shared_rate_limits`). |
| Nothing runs continuously | Nothing needs to. |

> Vercel's Hobby plan is meant for personal, non-commercial use. It is fine for a demo or a pilot. Once paying
> customers use the app, move to Vercel Pro (or another host).

## 1. Settings on Vercel

Add these in **Vercel → Project → Settings → Environment Variables** (on top of the ones in `docs/deployment.md`):

| Name | Value | Why |
|---|---|---|
| `OCR_SERVER_MODE` | `images` | The server reads a single photo if the device couldn't, but never renders a scanned PDF (too slow for free functions). Use `off` to never read on the server. |
| `JOBS_ACTIVE_HOURS` | `9-21` | The frequent payments job does nothing outside 09:00–21:00 India time, so the free database can sleep at night. |
| `CRON_SECRET` | 64 random hex characters (`openssl rand -hex 32`) | Job URLs refuse every call without it. Keep it secret. |

Then **apply the new migration** to Neon from your computer (same as before):

```bash
pnpm db:deploy
```

You should see `0018_shared_rate_limits` applied.

## 2. Reading bills on the device

Nothing to set up. During install and build, `scripts/copy-ocr-assets.mjs` copies the reader's files into
`public/ocr/`, so the browser loads them from your own site, not from a third-party CDN.

What the person sees after choosing a bill:

1. "Getting the reader ready on this device…": the first time only, the browser downloads the English reading model
   (a few MB). After that it is kept in the browser.
2. "Reading on this device… page 1 of 2": photos take about 5–20 seconds on a phone; PDFs that carry their own text
   are instant.
3. The bill uploads with the text, and the review screen opens as before.

If the device can't read it (very old browser, more than 10 pages, longer than 2 minutes), the file uploads alone and
the server reads it as far as `OCR_SERVER_MODE` allows. With `images`, a scanned PDF that the device could not read
gets a clear message asking the person to try on a computer or upload a photo of each page.

**Safety.** Text read on a device is treated like text the person typed. It goes through the same checks (fields,
totals, GSTIN format, duplicates), the original file is stored and can always be opened, and **auto-confirm never
confirms a bill read on a device**: a person always checks it. The engine is recorded on each reading
(`device:tesseract.js@7/eng` or `device:pdf-text-layer`), so you can always tell where the text came from.

## 3. The background jobs, with cron-job.org (free)

Create a free account at https://cron-job.org and add three cron jobs.

| Title | URL | Schedule (Asia/Kolkata) |
|---|---|---|
| AccuLedger payments | `https://<your-site>/api/jobs/payments` | Every 30 minutes, 09:00–21:00 |
| AccuLedger reminders | `https://<your-site>/api/jobs/reminders` | Daily at 09:00 |
| AccuLedger daily | `https://<your-site>/api/jobs/daily` | Daily at 07:30 |

For each one:

1. **Common → URL**: paste the address above.
2. **Common → Execution schedule**: choose *Custom*, time zone *Asia/Kolkata*. For payments, pick every 30 minutes
   and hours 9 to 20.
3. **Advanced → Request method**: `POST`.
4. **Advanced → Headers**: add `Authorization` with the value `Bearer <your CRON_SECRET>`.
5. Save, then press **Test run**. A good answer is `200` with a short JSON summary. `401` means the secret or the
   header is wrong.

You can keep the three entries in `vercel.json` as well: on Hobby they run once a day and act as a backstop. Running a
job twice is harmless: every job is idempotent.

### Or with Upstash QStash (free)

QStash's free plan allows 1,000 messages a day; the schedule above uses about 26. Create a schedule for each URL with
method `POST`, header `Authorization: Bearer <CRON_SECRET>` and cron `*/30 3-15 * * *` (UTC, which is 09:00–21:00 in
India) for payments, `30 3 * * *` for reminders and `0 2 * * *` for daily.

## 4. Why every 30 minutes, not every 10

Neon's free plan gives each project 100 compute-hours a month. The database sleeps after 5 idle minutes and wakes on
the next query. A job every 10 minutes keeps it awake about half the day and night (roughly 90 of the 100 hours) and
leaves almost nothing for real users. If the allowance runs out, Neon pauses the database until the next month.

Every 30 minutes from 09:00 to 21:00 keeps the database awake for jobs only a few hours a day. Payments still update
the moment Razorpay's webhook arrives; this job only catches the occasional missed webhook.

**Check the first week:** Neon → your project → *Monitoring / Usage*. Compute should stay well under 100 hours a month.

## 5. Rate limits

Nothing to set up beyond the migration. Sign-in, sign-up, one-time codes and password resets (Better Auth), GSTIN
look-ups before a business exists, and buyer answers on bill links are all counted in the `rate_limits` table, so they
hold whichever copy of the app answers. Keys are SHA-256 hashes: the table never holds an IP address or a user id. The
app's database role cannot read the table; it can only call the counting functions. The daily job clears old counters.

If the database cannot be reached, the GSTIN look-up and buyer-answer limits refuse the request (the person sees
"not checked" or "try later"), which is always safe.

## What was not tested here

- The on-device reader was not run in a real browser in this build environment (the packages could not be installed
  here). Try one photo and one PDF after deploying.
- Better Auth's `customStorage.consume` (1.7+) was wired from its documented interface; sign in five times with a wrong password to
  confirm the sixth try is refused.
- cron-job.org and QStash were not called from here.
