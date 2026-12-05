
## Frontend redesign, Phase 2: Connection (Dec 2026)

Search everywhere (`/`), the money story on every bill, the "Done for you" feed on Home, and Sales, Purchases,
Payments, Passbook check, GST, Parties, Products, Insights, Audit, Settings and the Assistant re-laid in three layers
with entity chips and plain words. No feature was removed. Unit 391 pass; SQL suites pass in both owner modes
(new `search_parties` isolation suite); every raw query PREPAREs; drift 0; token lint clean; rendered and audited in
Chrome (0 contrast failures over 2,887 text elements, no overflow at 360 px). Not run: a real `next build`, the search
API through Prisma against a live database, a screen-reader pass. Details in docs/ui-theme.md.


## Frontend redesign, Phase 3: Attraction (Dec 2026)

Phone sign-in with a code; a first minute that fills the business from the GSTIN, reads a first bill in front of the
person and offers the bank; a buyer's bill page that needs no account; the start checklist, "month all clear" and a
plain monthly summary; Hindi and Gujarati for the first-minute screens, Home, menus and the buyer page. Two migrations
(0015 phone sign-in, 0016 bill links). Unit 405 pass; SQL suites pass in both owner modes (new `bill_links` suite);
drift 0; token lint clean; rendered and audited in Chrome. Not done: real SMS, a real `next build`, native-speaker
review, and the five shop-owner sessions (kit in docs/testing-with-shop-owners.md). Details in docs/ui-theme.md and
docs/known-issues.md.
