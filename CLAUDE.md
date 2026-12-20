# jarvis

The desk above the seven prob apps (cfbprob, golfprob, hrprob, nascarprob, nflprob, nhlprob,
ufcprob). Every morning it scans each app's plays and live record, prices every single bet,
discounts each app's edge by how much graded record it has, sizes stakes, and writes the
thought process, a verdict on each bet and an executive summary by fixed rules (free). An AI
analyst can take over the write-up, but it costs money and is off. Same stack and
design kit as the siblings.

## Layout

- `lib/sources.js`: the seven apps (base URLs from `*PROB_URL` env vars), one adapter each →
  the shared candidate shape; `readRecord` turns each app's grades endpoint into a sample size.
- `lib/extract.js`: pulls single bets out of any app's Best-plays JSON (objects with `prob` and a
  `title`/`name`; `book.dec` is the price). Parlays and Risks & fades are skipped on purpose.
- `lib/rank.js`: the money logic (deterministic): trust weight n/(n+K) per app, adjusted chance
  = market + w × (model − market), classes bet / price-check / lean / pass, quarter Kelly with
  caps (2% a bet, 0.75% at +500 or longer, 8% a day, 2 per event, 8 bets). `CFG` holds every bar.
- `lib/writeup.js`: the default, free write-up, in the analyst's output shape: headline,
  summary, steps, a conviction per bet by rule (high = 8%+ EV and trust ≥ 40%, medium = 5%+,
  else low), watchlist, risk notes. Never vetoes.
- `lib/brain.js`: OFF by default (costs money). Runs only with `ANALYST=on` plus `ANALYST_MODEL`
  and `ANTHROPIC_API_KEY`. One structured-output call to the analyst (model id in `ANALYST_MODEL`,
  adaptive thinking with a summarized trace). It may veto a bet; it can't add one or change a
  stake. Unknown ids are dropped (`applyVerdicts`).
- `lib/brief.js`: scan → rank → write-up (rules, or the analyst if switched on) → write-once
  lock (`jarvis_briefs`). An analyst that is on but fails gives an unlocked draft.
- `lib/grade.js`: settles one play from real results via its `ref` (set by each adapter): NHL
  from the NHL API box score (goal, 2+ goals, shots, saves, moneyline, puck line, total; a
  scratched player or a backup goalie who never played is void), UFC from ufcprob's own
  won/lost, CFB and NFL moneylines from the apps' final scores (a tie is a push), MLB from
  hrprob's graded history. Everything else (golf, NASCAR, NFL yardage, NHL first goal and period
  bets) returns `manual` and waits for a hand settle.
- `lib/record.js`: the record, built only from locked briefs: staked bets (P&L at the price taken,
  else the brief's), price checks (hit rate, hypothetical return at the minimum price) and leans
  (hit rate). Results live in `jarvis_results`; a hand settle is never overwritten by the grader,
  and recording only the price taken leaves the result to the grader. The "luck band" is the
  expected profit ± 2 SD at the believed chances.
- `api/brief.js` (saved brief; `?run=1` with the key builds; the cron builds daily at 15:40 UTC),
  `api/scan.js` (live board with the rules write-up, not saved, free), `api/record.js` (the record; `?grade=1` with
  the key or the 11:10 UTC cron grades; POST with the key settles by hand / records the price
  taken). `app.html` is the whole page (Brief and Record tabs).
- `tests/fixtures/`: responses captured from each sibling's real route handlers over its own
  synthetic test world (`npm run fixtures` with the sibling repos next to this one).

## Rules specific to this app

- **Nothing that costs money is on.** The owner hasn't approved paid API calls: don't switch
  the analyst on or add any paid service without asking. Only the cron or a request with
  `JARVIS_KEY` can build a brief; the public page reads the saved one.
- Sizing and the bet/no-bet bar live in code, never in the prompt.
- A single-sided book price's implied chance still carries the book's margin: treated as the
  market's number on purpose (conservative).
- Yardage lines with no price are assumed −110 and never staked (price-check only).

## Open items

- Auto-grading for golf, NASCAR and NFL yardage isn't built (hand settle for now); NFL yardage
  could read ESPN's box score.
- Jarvis's own record doesn't feed back into the trust weights yet: once a sport has a few
  hundred settled bets, compare its hit rate with the believed chance before changing anything.
- The MLB board only exists after someone opens hrprob that day (it computes in the browser);
  the 15:40 UTC cron runs before hrprob's ~1pm ET save, so MLB days need a later run.
- NFL anytime TD and every model-only market have no price in the feeds: real EV there needs a
  priced odds source.

## How to work in this repo

- **Commands:** `npm test` (offline). With `TEST_DATABASE_URL` set to a throwaway Postgres, the
  record test also runs the lock → grade → hand-settle path through the database. After editing `app.html`, extract its `<script>` block and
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
