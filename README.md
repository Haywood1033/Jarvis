# Jarvis

One page, every morning: what the seven prob apps like today, which of those plays are actually
worth money at today's prices, how much to stake, and why. The reasoning is shown in full.

**Jarvis costs nothing to run.** The write-up is produced by fixed rules from the numbers, with no
paid AI calls. An optional AI analyst exists in the code but is switched off (see the end).

## How it decides

1. **Scan.** Each app's Best plays (singles only) and its live graded record.
2. **Trust.** An app is believed over the market only as far as its graded record has earned:
   weight = graded ÷ (graded + K), between 15% and 60%. A new app's edge is mostly discounted.
3. **Price.** With a sportsbook price: expected value after the discount; a bet needs 3%+.
   With only a spread or line: the worst price at which it becomes a bet ("check these prices").
   Model-only: a watchlist lean with the price it would need, never staked.
4. **Size.** Quarter Kelly, at most 2% of bankroll a bet (0.75% for +500 or longer), 8% a day,
   2 bets per game, 8 bets total.
5. **Write-up.** Rules turn the board into the headline, executive summary, thought process,
   a conviction on each bet (high: 8%+ value from a proven app; medium: 5%+; else low), the
   watchlist and the risk notes. Every bet that cleared the bar is kept.
6. **Lock.** The day's brief is saved once and never changes.

## The record

Every morning (11:10 UTC) Jarvis grades the plays on its locked briefs: NHL from the NHL's box
scores, UFC from ufcprob, college and NFL moneylines from final scores, MLB home runs from
hrprob. Golf, NASCAR and NFL yardage plays wait on the Record tab for you to mark won / lost /
push / void. Type the price you actually got next to any bet and the profit uses it.

The Record tab shows profit in units (1u = 1% of bankroll), won-lost, return on money staked,
hit rate against the chance Jarvis believed, and whether the result is outside the range luck
alone would give. Briefs that were never locked (no database) can't be graded.

## Setup (Vercel)

New Vercel project from this repo, then these environment variables:

| Variable | What |
|---|---|
| `JARVIS_KEY` | any long random string: the "Run now" password |
| `CRON_SECRET` | any long random string: lets the daily cron run |
| `DATABASE_URL` | Postgres (the same Supabase works; table `jarvis_briefs`) |
| `BANKROLL` | default bankroll in dollars (the page can override it) |
| `NHLPROB_URL`, `NFLPROB_URL`, `CFBPROB_URL`, `UFCPROB_URL`, `HRPROB_URL`, `GOLFPROB_URL`, `NASCARPROB_URL` | each app's live address, if not the default `<name>.vercel.app` |

`/api/scan` is the quickest check that every app answers.

## The optional AI analyst (off; costs money)

`lib/brain.js` can have an AI model write the brief instead of the rules, and veto bets it
doesn't trust. Each run is a paid API call (roughly 10–35 cents). It stays off unless all three
are set: `ANALYST=on`, `ANALYST_MODEL` (the model id) and `ANTHROPIC_API_KEY`. Leave them unset
and nothing is ever billed.

Probabilities, not promises. Bet only what you can afford to lose, where it's legal.
