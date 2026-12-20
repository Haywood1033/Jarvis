# jarvis

The desk above the seven prob apps (cfbprob, golfprob, hrprob, nascarprob, nflprob, nhlprob,
ufcprob). Every morning it scans each app's plays and live record, prices every single bet,
discounts each app's edge by how much graded record it has, sizes stakes, and has an analyst
model write the thought process, the verdict on each bet and an executive summary. Same stack and
design kit as the siblings.

## Layout

- `lib/sources.js`: the seven apps (base URLs from `*PROB_URL` env vars), one adapter each →
  the shared candidate shape; `readRecord` turns each app's grades endpoint into a sample size.
- `lib/extract.js`: pulls single bets out of any app's Best-plays JSON (objects with `prob` and a
  `title`/`name`; `book.dec` is the price). Parlays and Risks & fades are skipped on purpose.
- `lib/rank.js`: the money logic (deterministic): trust weight n/(n+K) per app, adjusted chance
  = market + w × (model − market), classes bet / price-check / lean / pass, quarter Kelly with
  caps (2% a bet, 0.75% at +500 or longer, 8% a day, 2 per event, 8 bets). `CFG` holds every bar.
- `lib/brain.js`: one structured-output call to the analyst (model id in `ANALYST_MODEL`,
  adaptive thinking with a summarized trace). It may veto a bet; it can't add one or change a
  stake. Unknown ids are dropped (`applyVerdicts`).
- `lib/brief.js`: scan → rank → analyst → write-once lock (`jarvis_briefs`).
- `api/brief.js` (saved brief; `?run=1` with the key builds; the cron builds daily at 15:40 UTC),
  `api/scan.js` (numbers only, no analyst, free). `app.html` is the whole page.
- `tests/fixtures/`: responses captured from each sibling's real route handlers over its own
  synthetic test world (`npm run fixtures` with the sibling repos next to this one).

## Rules specific to this app

- Only the cron or a request with `JARVIS_KEY` can start an analyst run (each costs money). The
  public page reads the saved brief.
- Sizing and the bet/no-bet bar live in code, never in the prompt.
- A single-sided book price's implied chance still carries the book's margin: treated as the
  market's number on purpose (conservative).
- Yardage lines with no price are assumed −110 and never staked (price-check only).

## Open items

- Grading Jarvis's own record (each locked bet against the result) isn't built yet.
- The MLB board only exists after someone opens hrprob that day (it computes in the browser);
  the 15:40 UTC cron runs before hrprob's ~1pm ET save, so MLB days need a later run.
- NFL anytime TD and every model-only market have no price in the feeds: real EV there needs a
  priced odds source.

## How to work in this repo

- **Commands:** `npm test` (offline). After editing `app.html`, extract its `<script>` block and
  run `node --check` on it.
- **Deploy:** Vercel deploys `main`; no build step.
- **Secrets:** API key, database URL, `JARVIS_KEY`, `CRON_SECRET` live in Vercel's environment
  variables. Refer to names only.

## House rules (the owner's preferences)

- **Data first, honestly reported.** Changes to the bars or weights are checked on real graded
  results before they're called improvements.
- **Public pages speak plainly.** No internal jargon on the page.
- **Picks lock.** The day's brief is saved write-once; a database that doesn't answer writes
  nothing and shows "unconfirmed".
- **Never** put an AI model name in commits or code.
