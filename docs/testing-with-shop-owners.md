# Testing Phase 3 with five shop owners

The design spec's last Phase 3 step is a person's job, not code: sit with five real shop owners and watch them use
AccuLedger. This kit is what to bring. Nothing in it has been run yet.

## What we want to learn

| Measure (design spec) | Target after Phase 3 | How to read it |
|---|---|---|
| Time from sign-up to first confirmed bill | Under 60 seconds for 4 of 5 | Stopwatch on the sheet below, checked against `scripts/onboarding-times.sql` |
| Does the plain wording work? | No "what does this mean?" on Home, a bill, or the buyer page | Note every word they ask about |
| Does the buyer page bring people in? | They understand it without help, and know how to answer | Task 4 |
| Hindi and Gujarati | Read without stumbling; nothing sounds machine-made | Task 5, plus the review below |

## Who to invite

Five owners who do their own billing, in Surat or nearby, and between them:
- at least one who prefers Gujarati and one who prefers Hindi;
- at least one shop (sells to the public) and one wholesaler or supplier;
- at least one who has never used accounting software;
- at least one whose accountant keeps their books today.

Pay them for their time. Do not test with friends from the team.

## Before the session

- Use a **test server** (`NODE_ENV=development`), never production. Payments stay in test mode; funding and investment
  stay off.
- Sign-in codes: `SMS_PROVIDER=log` prints the code in the server console (nothing is sent). The facilitator reads it
  out. If an MSG91 test account with a DLT template is available, use it instead and note that on the sheet.
- GSTIN: `GSTIN_PROVIDER=mock` fills the state and type from the number but does not ask the GST registry. Say so.
- Bank: `ACCOUNT_AGGREGATOR_PROVIDER=mock` shows sample bank entries, not their bank. Say so.
- Bring two phones: one for the owner, one to play the buyer in task 4.
- Bring two printed sample bills in case they would rather not photograph a real one.

## Consent (read aloud)

"We are testing the app, not you. Anything that is hard is our fault. We will time a few steps and write notes. We will
not record your screen or voice unless you say yes. If you photograph a real bill, it stays on a test server that only
our team can see, and we delete it within 7 days. You can stop at any time and still be paid."

Write down: yes or no to screen recording; real bill or sample bill; date to delete.

## Tasks

Say the task once. Do not explain the screen. Start the stopwatch when they first touch the phone.

1. **"Start using AccuLedger for your business."** (sign-up → GSTIN → snap a bill → check and confirm.)
   Stop the watch when the "Confirmed" message shows. Note where they pause.
2. **"Is there anything you need to do today?"** On Home. Do they find "What needs you", and do they understand it?
3. **"Find the bill you just added."** Do they find search (the box, or `/` on a laptop)?
4. **"Send that bill to your customer."** On the bill: "Make a link" → "Send on WhatsApp". Then give the second phone
   and say: **"You are the customer. Is this bill right?"** Do they answer without help? Do they notice "Try AccuLedger free"?
5. **"Switch the app to Hindi (or Gujarati) and tell me what Home says."** Note every word that sounds wrong.

## Sheet (one per owner)

| | Owner 1 | Owner 2 | Owner 3 | Owner 4 | Owner 5 |
|---|---|---|---|---|---|
| Language preferred | | | | | |
| Shop / wholesale / maker | | | | | |
| Real or sample bill | | | | | |
| Task 1 time (s) | | | | | |
| Task 1 under 60 s? | | | | | |
| Where they paused | | | | | |
| Task 2: understood? | | | | | |
| Task 3: found search? | | | | | |
| Task 4: sent link / buyer answered alone? | | | | | |
| Words they asked about | | | | | |
| Translation problems | | | | | |
| One thing they liked | | | | | |
| One thing that annoyed them | | | | | |

After all five: run `psql "$DATABASE_URL" -f scripts/onboarding-times.sql` on the test server and compare with the
stopwatch. Then delete the test businesses and their files on the date promised.

## Reviewing the Hindi and Gujarati

`src/i18n/messages/hi.json` and `gu.json` are first drafts written by an AI. The spec requires a person who speaks
the language in a trade setting to review them, and three shop owners to check them, before release. For the reviewer:

- Keep GST words exactly as on the GST portal: GSTIN, GST, CGST, SGST/UTGST, IGST, HSN, GSTR-1, GSTR-3B.
- Keep every `{placeholder}` unchanged; `pnpm test` fails if one goes missing.
- Prefer the words a shopkeeper says at the counter over formal or Sanskritised words.
- Amounts and dates stay in their standard form (₹1,18,000; 30 Nov 2026).
- When done, change `_meta.status` in the file to say who reviewed it and when.

Only the first-minute screens (sign-in, set-up), Home, the app's menus, and the buyer's bill page are translated so far.
Every other page is still in English.
