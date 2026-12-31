# Fund Guru 📈

A screener for Indian **direct-plan** mutual funds. It screens funds through explicit gates, ranks
what is left against comparable funds on consistency, cost and volatility, and shows what tax treatment does to those returns.

> **Not investment advice.** This is a personal screening tool over publicly available data. It is
> not SEBI-registered as an Investment Adviser or Research Analyst, and nothing it outputs is a
> recommendation to buy, sell, hold, or continue any scheme. Rankings are arithmetic over historical
> figures; past performance does not indicate future returns. Tax figures are illustrative — verify
> against [incometax.gov.in](https://incometax.gov.in) before relying on them.

## What works today

| Feature | Status | Notes |
| --- | --- | --- |
| **Fund Explorer** | ✅ Working | Filter by category, sub-category, fund house, risk, tax bucket, returns, expense ratio, AUM, Sharpe, alpha. Sort on any column. Compare up to 4 funds side by side. |
| **Peer Score** | ✅ Working | Gates, then a percentile ranking within a peer group of comparable funds. Equity weights are admin-configurable. |
| **Fund Detail** | ✅ Working | Full metrics, score breakdown with peer count, standing in each period and every reason a fund is left out of ranked lists, tax profile, peer funds. |
| **Tax layer** | ✅ Working | Bucket classification from allocation, holding-period thresholds, approximate post-tax returns. |
| **Redemption calculator** | ✅ Working | Amount + holding-period slider → value after exit load and capital gains tax. See [below](#redemption-calculator). |
| **Track record filter** | ✅ Working | Minimum-history gate, defaulted to 3y. See [below](#track-record--filtering-out-new-funds). |
| **Investment Builder** | ✅ Working | Rules + amount + risk + asset split → per-fund allocation, overlap-aware. Lumpsum or monthly SIP. See [below](#investment-builder). |
| **Evaluate Holdings** | ✅ Working | Upload holdings and/or SIP files — several at once, CSV or .xlsx — → ranking, keep/switch/trim verdicts costed against exit load and capital gains tax, overlap, stock look-through. Works signed out; saves to Firestore only on an explicit Save. See [below](#evaluate-holdings). |
| **Dashboard** | ✅ Working | Universe stats, top 3 per category, shortlist filtered by riskometer band. |
| **Data sync** | ✅ Working | Weekly GitHub Action that opens a refresh PR, or the local CLI — see [Data pipeline](#data-pipeline). |
| **Auth** | ✅ Working | Google sign-in; admin gated by Firestore rules. |
| **SIP Tracker** | ⚠️ Prototype | UI works but runs on hardcoded sample SIPs and nothing persists. Its continue/pause/stop rules are not trustworthy and are pending a rewrite. |
| **Portfolio / Reports / Goals** | ⚠️ Mock | Static sample data, no persistence. Design mocks, not features. |

## How the Peer Score works

Two stages, kept separate on purpose.

1. **Gates** decide whether a fund belongs in a curated list at all. They are yes/no questions about
   things that are knowable and durable — how much history there is, how big the fund is, what it
   costs — and every failure is reported as a sentence on the fund's page.
2. **The score** ranks what is left, as a weighted percentile within the fund's own
   [peer group](#peer-groups). Percentiles make a return in percent and an expense ratio in percent
   addable, let a liquid fund and a small-cap fund each be top-decile *for what they are*, and make a
   weight of 0.30 mean "30% of the decision".

This is a screen, not a forecast. On the September 2026 dataset nothing here predicted the following
year's ranking, and neither did the model it replaced. The gates and signals are chosen because they
are explainable and because cost is the best-documented predictor of fund outcomes, not because they
were shown to work.

### Three signals

The score used to weight eleven metrics. Nine of them were the same trailing return seen from
different angles: measured on real data, the score had a **0.97 rank correlation with the 3Y return
alone**, alpha tracked the 3Y return at 0.97 and Sharpe tracked alpha at 0.98. Eleven metrics carried
about 1.7 independent signals. The three used now measure different things (pairwise rank
correlations of +0.22, −0.35 and +0.10 on the same data):

| Signal | Equity weight | What it is |
| --- | --- | --- |
| Consistency | 0.50 | The fund's standing against its peers in each of three **non-overlapping** periods — the last year, years 2–3 back, years 4–5 back — averaged. The periods are derived from the 1Y/3Y/5Y returns the feed already carries, and are close to independent of each other, so this is three readings rather than one number counted three times. One huge year cannot carry it. A fund needs at least two of the three periods for the signal to exist — one period is the single trailing return it is there to avoid — and each missing period leaves a third of the weight unmeasured, which shrinks the score toward 50 like any other gap. |
| Cost | 0.30 | Expense ratio, lower is better. The only input known in advance. |
| Volatility | 0.20 | Standard deviation, lower is better. Scored separately because a return ranking is partly a ranking of risk taken (+0.42 rank correlation between return and volatility inside a peer group). |

Removed, and why: Sharpe, Sortino, alpha, information ratio and "beat the category" duplicated the 3Y
return. Rank consistency was meant as an anti-momentum term and was a momentum term in practice —
Groww's rank field shrinks from 107 funds at 1Y to 64 at 5Y in Large Cap, so a steadily last fund got
a large spread and a steadily first fund got none. The ±10% risk tilt capped every equity fund near
85 and filled the top 50 of the universe with 31 debt funds; risk is now a filter (the shortlist's risk
tolerance) and never a multiplier.

Different kinds of fund get different weights, because they are different ranking problems. Only the
equity row is configurable from the admin page; the rest are fixed in `PROFILE_RULES` in
`src/utils/scoringEngine.ts`.

| Profile | Consistency | Cost | Volatility | Why |
| --- | --- | --- | --- | --- |
| Equity (incl. sector, thematic) | 0.50 | 0.30 | 0.20 | As above. |
| Hybrid | 0.40 | 0.30 | 0.30 | Funds in one sub-category hold very different amounts of equity (31–70% in Multi Asset Allocation), and raw return rewards whoever holds the most. |
| Debt | 0.30 | 0.50 | 0.20 | Past return in debt persists but tracks yield, which is credit and duration risk rather than skill. |
| Cash-like (overnight to low duration, arbitrage) | — | 0.80 | 0.20 | The whole peer group's 1Y returns span 0.1–0.2 points, about the spread of the expense ratios. Ranking on return is ranking on noise. |
| Tracker | — | 0.40 | — | Plus tracking, see [below](#trackers-are-scored-on-tracking-and-cost). |

### Gates

A fund that fails a gate keeps its score and stays visible in the explorer; it is left out of ranked
lists (dashboard tiles, shortlists, the builder's automatic picks), and its page lists every reason.
The thresholds are judgement, not evidence — no study gives a rupee figure below which a fund is too
small — and they sit in one table in the code so they can be argued with.

| Gate | Equity | Hybrid | Debt | Cash-like | Tracker |
| --- | --- | --- | --- | --- | --- |
| Return history | 5 years | 5 years | 5 years | 3 years | 1 year |
| Assets (₹ cr), when known (the feed's 0 is read as unknown) | ≥ 500 | ≥ 500 | ≥ 500 | ≥ 1,000 | ≥ 100 |
| Not in the costliest quarter of its peers | ✓ | ✓ | | | |
| Not below the peer median in all three periods | ✓ | | | | |
| Did not trail the index fund you could have bought | ✓ | | | | |
| Yield no more than 0.5 points above the peer median | | | ✓ | ✓ | |
| Comparable funds | 2 (5 for sector and thematic) | 2 | 2 | 2 | 3 |

Also: a scheme with a lock-in outside ELSS (children's and retirement funds) is not ranked, and
neither is any Credit Risk fund — its return is payment for default risk that trailing numbers do not
show. Sector and thematic funds are ranked within their sector and never appear in a cross-category
list, where a high score would read as an endorsement of the sector.

**The index-fund gate** asks whether active management paid for itself: the fund's 5Y return (3Y where
no tracker has 5Y) must be at least the median return of the trackers on its category's index in the
dataset — Nifty 100 for Large Cap, Nifty Midcap 150, Nifty Smallcap 250, Nifty 500 for Flexi Cap,
Multi Cap, ELSS and Value, and the Bank, IT and Pharma indices for those sectors. It is thin (one to
three trackers have 5Y history on each index) and is the strongest stance in the model.

On the September 2026 dataset 655 of 1,553 funds pass every gate. The floors on assets and history do
most of the work: 479 funds are under their asset floor and 251 have under five years of returns.

### Peer groups

A percentile only means something among funds doing the same job, and the feed's sub-category is not
that group. Measured on the September 2026 dataset (1,553 funds):

- **Large Cap** was 78 trackers and 34 active funds, and its ten best scores were ten copies of the
  Nifty Next 50.
- **Sectoral** is four unrelated sectors. Which sector a fund sits in explained 72–81% of the variance
  in its 1Y/3Y/5Y return and about half of its score, so the ranking was a sector-momentum table.
- **Target Maturity** returns are set by the maturity year (rank correlation −0.85 with 1Y return); the
  top ten were nine 2027 funds and one 2026 fund. Within a year they are set by who the fund lends
  to: grouped by year alone, all six gilt funds maturing in 2027 sat in the bottom 12 of 28.

So `peerGroupKey()` in `src/utils/fundKind.ts` builds the group from what the fund does:

| Fund | Compared with | How it is detected |
| --- | --- | --- |
| Index fund, ETF, ETF FoF | Funds on the same index | Name (`isPassive`), grouped by normalised `benchmarkName` |
| Gold, Silver | The same commodity | Sub-category |
| Target Maturity | The same maturity year and bond type (gilt, SDL, gilt & SDL, PSU & corporate) | Year in the scheme name, bond type from keywords in `benchmarkName`. Not the exact index: there are 73 indices for 89 funds |
| Sectoral | The same sector | Largest weight in `sectors.equitySectors` |
| Thematic | The same theme; nothing, and so no score, when no theme is recognised | Keyword table on the scheme name with the fund house's leading words removed — crude, see Known limitations |
| Fund of funds (allocation) | Other FoFs filed under the same sub-category | "FoF" in the name, and not a tracker |
| Locked-in scheme outside ELSS | Other locked-in schemes in the sub-category | `lockInMonths` |
| Everything else | Active funds in the sub-category | — |

The cost is smaller groups: 230 funds now sit in a group of fewer than five, where the confidence
shrinkage below pulls them toward 50, and 83 of those have no peer at all and are unranked.

### Trackers are scored on tracking and cost

Alpha, information ratio, Sharpe and "beat the category" all measure distance from the index, which a
tracker is built to have none of. What separates two funds on one index is how much of the index
return reaches you and what it costs. Inside a same-index group the return percentile *is* the
tracking difference — among 24 Nifty 50 funds the 1Y returns span 0.69 points and fall 0.92 points per
point of expense ratio — so trackers use a fixed weight set:

| Metric | Weight |
| --- | --- |
| 3Y return vs the funds in its group | 0.40 |
| 1Y return vs the funds in its group | 0.20 |
| Expense ratio | 0.40 |

A tracker gets no score when its benchmark is blank, when it has no 1Y return to check, or when its
1Y return is too far from the median of the funds in its group — at that distance either the benchmark
label is wrong or the tracking is. "Too far" is 1.5 points, or 5% of that median if larger, because the
gap scales with the return: in a year silver returned 65%, a flat 1.5 points threw out three of ten
silver funds. It is left out of ranked lists when fewer than three funds are in its group.

### Missing data and confidence

Scoring a fund only on the signals it happens to have sounds fair, but creates a perverse incentive:
a brand-new passive fund-of-fund with no return history and a 0.06% expense ratio scores in the high
90s off that single input. **Less data produced a better score**, because the signals that would have
dragged it down were not counted.

So an unmeasurable signal is treated as **average**, not absent. The score is shrunk toward the
neutral 50 in proportion to how little is known:

```
score = measuredScore × confidence + 50 × (1 − confidence)
confidence = coverage × min(1, peerCount / 5)
```

A fully covered fund is unaffected. Peer-group size feeds in because "top third of three funds" is not
information.

Below **40% coverage**, under a year of history, with no comparable fund, or with fewer than two return
periods where returns are part of the score, there is **no score at all** — and always a sentence
saying which of those it was. It used to be a number near 50, and that was wrong in its own way: on real data 224 of 440
data-poor funds carried a score above the median *measured* fund in their own peer group, so sorting
by score put unknowns ahead of established funds that had earned a 30. "Unknown" is not "average".
The explorer shows such a fund as "Not scored" with the reason, and sorts it last.

## Tax layer

Rates live in one dated table (`TAX_REGIME` in [`src/utils/taxation.ts`](src/utils/taxation.ts)) so a
Budget change is a one-file edit. Classification is by **asset allocation**, not scheme name, because
that is how the Act is written:

| Bucket | Trigger | Long-term after | Notes |
| --- | --- | --- | --- |
| Equity-oriented | ≥65% equity | 12 months | Flat rates — the holder's slab does not change the tax. Per-PAN annual exemption applies. |
| Hybrid | 35-65% equity | 24 months | Short-term gains at slab. |
| Specified debt | ≤35% equity | never | Always at slab, no indexation. **The only bucket where holding in a lower-slab account actually saves tax.** |
| Gold / commodity | name or category match | 24 months | Physical gold, ETFs and gold funds are not all alike — check the vehicle. |
| International / FoF | name match | 24 months | Checked *before* allocation: a US equity feeder holds 100% equity but is not equity-oriented for Indian tax. |

Post-tax figures deliberately return `null` rather than assuming a 30% slab when the bucket is
slab-taxed and no marginal rate was supplied. They are also a **single-lot approximation** — good
enough to compare two funds, not an accounting of a real SIP where every instalment has its own
holding period.

## Investment Builder

Give it rules, an amount, a risk ceiling, a fund count and an asset split, and it produces a concrete
per-fund allocation.

It picks only from funds that pass every screening gate, so the minimum track record setting can raise
the bar but not lower it: an active fund still needs five years of returns (three for liquid and
similar funds, one for index funds). Sector and thematic funds are never picked, because topping a
sector is not a reason to hold it. Pinning a fund overrides both.

Picking high-scoring funds is the easy part — that is just the existing ranking. The work is in what
turns a *list* of good funds into a *portfolio*:

**Overlap.** Five top-ranked large-cap funds hold largely the same twenty stocks. Diversifying across
funds is not diversifying across holdings, and a plan that ignores this gives a false sense of spread.
The builder computes weighted overlap — `Σ min(weight_A(stock), weight_B(stock))` — and skips a
candidate that overlaps an already-picked fund by more than 55%. Weighted rather than a count of
shared names, because sharing a 9% position matters far more than sharing a 0.2% one.

**Scheme minimums.** Observed minimums range ₹100 to ₹5,000. Splitting ₹50,000 ten ways lands at
₹5,000, exactly some funds' floor — so allocations that look fine on paper are not placeable. Any fund
whose share falls below its minimum is dropped and the money redistributed, iteratively, because
dropping one fund raises everyone else's share.

**Exact reconciliation.** Rounding each share independently leaves the total off by hundreds of
rupees. Amounts are split by largest-remainder so per-fund figures sum to the input exactly.

Diversification rules are relaxed in a deliberate order when a target cannot otherwise be met —
sub-category first, then AMC cap, and holdings overlap last, since it is the one that actually
protects against concentration. Every relaxation, drop and shortfall is reported in the plan's
warnings rather than silently applied.

Overlap needs [`holdings.json`](#data-pipeline); without it the builder falls back to sub-category and
AMC diversification and says so on screen. Overlap for an unknown pair is `null`, never `0` —
"we don't know" and "these share nothing" are opposite conclusions.

### Lumpsum vs SIP

The builder runs in either mode, and SIP is not a relabelled lumpsum — three
things genuinely differ:

**The binding minimum.** Across 1,556 live funds the median lumpsum minimum is
₹1,000 while the median SIP minimum is ₹200, and 880 funds set a lower SIP
minimum than lumpsum. At a ₹500 per-fund share, 674 funds are affordable by the
lumpsum rule against **1,349** by the SIP rule. Applying the lumpsum minimum to a
SIP would wrongly exclude half the universe.

**Not every scheme accepts one.** 27 of 1,659 sampled schemes report
`sip_allowed: false` — mostly target-maturity and gilt index funds, plus the newer
SIF category. SIP mode filters them out and says how many.

**Lock-in means something different.** Under a SIP every instalment locks from its
own date, so an ELSS holding is not free three years after you start — a rolling
portion stays locked until three years after your *final* instalment. The warning
says so in SIP mode.

What deliberately does **not** differ is the return basis. The feed exposes SIP
XIRR under both `sip_returnNy` and `sipReturnNy`, and neither is usable: the
camelCase set reports an identical value for 3Y and 5Y in **100%** of sampled
funds (775/775), and the two casings disagree on **every** fund (0/769 agree).
Ranking therefore uses lumpsum trailing returns in both modes — imperfect for a
SIP, and better than a number that cannot be read.

### Minimum per fund — a default, not a rule

Scheme minimums are facts; a floor on how small a slice is worth holding is an
opinion, so it is an adjustable input (`minPerFund`) rather than a constant.

Some floor is needed — at scheme minimums alone a ₹1,000/month SIP splits ten ways
at ₹100 each. But a hard floor has real cost. Measured on the live universe, funds
placed and smallest slice for a 70/30 SIP at `fundCount: 6`:

| Monthly | No floor | ₹500 | ₹1,000 (SIP default) |
| --- | --- | --- | --- |
| ₹1,000 | 6 / ₹100 | 1 / ₹700 | 0 |
| ₹2,000 | 6 / ₹300 | 3 / ₹600 | 1 / ₹1,400 |
| ₹5,000 | 6 / ₹700 | 6 / ₹700 | 4 / ₹1,100 |
| ₹25,000 | 6 / ₹3,700 | 6 / ₹3,700 | 6 / ₹3,700 |

Defaults are **₹1,000 for a SIP and none for a lumpsum**. They differ because
every SIP instalment is a separate acquisition lot for capital gains — four funds
is 48 lots a year and 480 over a decade — whereas a lumpsum slice is a one-off
with no such tail.

Warnings distinguish *which* limit bound the fund count, since one is changeable
and the other is not: "supports 2 funds under your ₹1,000 per-fund floor" versus
"under SIP scheme minimums". And when the floor blocks every class — which a 70/30
split at ₹1,000/month does, leaving debt ₹300 — a single plain sentence names the
three ways out rather than leaving the user with several unexplained shortfalls.

### Affordability before selection

Fund selection is greedy on score and blind to money, which used to produce
underfunded classes. Observed on real data: a ₹1,500 debt share picked the
top-scoring debt fund, found it needed ₹5,000, dropped it, and left the class with
**nothing** — while 442 other debt funds would have accepted ₹1,500.

So the builder now works out the largest fund count each class can support at
scheme minimums, and filters the pool to funds that clear the resulting per-fund
share, before ranking. Fewer funded funds beat more unfunded ones. On a
₹3,000/month SIP this is the difference between 30% of the money sitting
unallocated and all of it being placed.

### Stock-level holdings

The holdings the builder compares come from the **same v4 search response the sync already fetches**,
so collecting them costs no extra requests. Two notes on that data:

- The `portfolio/stats` endpoint only exposes concentration percentages (`top_five_corpus_per` and
  friends), not stock names. The names are on the search endpoint under `holdings`, with
  `company_name`, `sector_name`, `corpus_per` and a `stock_search_id` slug that joins cleanly across
  funds — company names do not (`HDFC Bank Ltd` vs `HDFC Bank Limited`).
- Only the **top 20 per fund** are stored, in a separate `holdings.json` rather than the main dataset.
  The top 20 cover 80-99% of a fund's corpus, which is ample for judging whether two funds are the
  same bet, and keeping them out of `funds.json` avoids making every first page load pay ~2.8 MB for a
  feature most visits never reach.

## Evaluate Holdings

Upload what you hold and what you are adding to each month. Either file alone is enough — they are
independent.

The builder answers "where should this money go?". This answers a harder question, because **buying
is free and leaving is not**. A position carries an embedded gain, a capital gains clock and possibly
an unexpired exit load, so "this fund is mediocre" is not on its own a reason to move. Three
principles follow.

### 1. Existing units and future instalments get different bars

Redirecting a SIP costs nothing: no load, no tax, nothing realised — the next instalment simply goes
elsewhere. Selling units costs real money. So the same fund can honestly warrant **"keep what you
hold, stop adding to it"**, and holdings and SIPs are therefore evaluated separately with different
thresholds rather than collapsed into one verdict per fund.

Verdicts are `keep` / `keep for now` / `trim` / `worth switching` for holdings, and
`continue` / `review` / `redirect` for SIPs. There is deliberately no "stop" for a SIP: stopping
without redirecting changes how much you invest and your asset mix, which is a decision about your
plan, and this knows nothing about your plan.

### 2. A switch has to pay for itself

Every "worth switching" clears two independent tests, not one:

1. A fund in the same peer group that you **do not already hold** ranks at least 15 percentile
   points higher.
2. The load plus tax is either negligible (≤1% of the position) or recovered by the return gap within
   two years.

Exit load reuses the [parser](#exit-load-parsing) — including the "first 10% of units are free" form,
which a naive rate × value overstates by up to 10× — and tax reuses the one dated
[rate table](#tax-layer), so the long-term exemption and the slab-taxed buckets behave correctly.

**The two clocks are counted in different units, deliberately.** Capital gains thresholds are written
in months from the acquisition date, so tax uses completed *calendar* months — day-arithmetic with an
average 30.44-day month makes 365 days read as 11.99 and floor to 11, which would apply 20%
short-term tax to a holding that is exactly a year old. Exit load windows are mostly written in
**days**: measured on the live dataset, 408 of the 882 schemes that charge a load use a window under
a month, with 7, 15 and 30 days dominating. Rounding those to whole months charges a 20-day-old
holding a 15-day load it has already escaped, so exit load is evaluated on the exact day count via
`applyExitLoadForDays`. `applyExitLoad` remains for the redemption calculator, whose input really is
a whole number of months, and its doc comment says what it loses.

A position still being fed by a SIP is flagged rather than mis-costed: it is one lot per instalment,
each with its own load window and gains clock, while the file gives a single purchase date. The
switch cost is computed as though it were one lot bought then, which *understates* it, and the row
says so.

The
break-even figure is `cost% ÷ annual return gap`, which assumes the trailing gap persists; that is an
assumption, not a forecast, so the verdict text always names the gap and the horizon it came from.

Where the cost cannot be computed the verdict stops short rather than guessing:

| Missing input | Effect |
| --- | --- |
| No purchase date | No exit load or capital gains figure; a laggard reads "keep for now", saying why |
| No cost figure | Gain unknown, so the tax on a switch is unknown |
| Debt/hybrid with no marginal rate set | Cost shown as unknown, never assumed at 30% |

It also quantifies **waiting**: a holding three months short of long-term treatment reports what those
three months save on today's gain.

### 3. Peer standing is the measured score, not the shortlist

Verdicts use `measuredScore`, the weighted percentile within the fund's own peer group before it is
shrunk for missing data. A holding that fails a screening gate — too small, too costly, too young for
a curated list — is still judged on that standing, because "would not be shortlisted today" is a
different question from "worth paying tax and exit load to leave". Only the alternatives offered have
to pass the gates. A holding the engine cannot measure is left unjudged with the engine's own reason
— alone in its group, one year of returns, not tracking its index — rather than a generic note about
missing data.

### Index funds are not judged on peer standing

A tracker's standing is measured against other funds on the same index, on tracking and cost (see
[Trackers are scored on tracking and cost](#trackers-are-scored-on-tracking-and-cost)). It used to be
measured against active peers, which flagged a Nifty 50 index fund for exit as "bottom 35% of Large
Cap" — the metric misapplied.

Even measured correctly, a low standing among same-index funds is a gap of a few hundredths of a point
a year, which never justifies paying tax and exit load to move. So standing is still shown for a
passive holding and never used to justify leaving it. "Passive" here is whatever the engine scored as
a tracker, so gold, silver and target-maturity funds are covered although nothing in their names says
index. What applies instead is cost: funds reporting the same benchmark are compared on expense ratio,
which on live data surfaces things like a 0.19% Nifty 50 fund against a 0.07% one tracking the same
index. Duplication still counts — owning the index twice is real.

### What else it reports

- **Overlap between your own funds**, using the same weighted measure as the builder. Two holdings
  above 60% shared are a duplication, and the lower-ranked half is the switch candidate.
- **Stock look-through** — every fund's disclosed holdings weighted by the money you have in it, so
  eight funds resolving to 72 companies with the top 10 at 25% is visible. Labelled with its coverage,
  since only the top 20 per fund are published.
- **Concentration** by fund and by AMC. Both are gated on having enough holdings for concentration to
  be a *choice*: with four funds an equal split is already 25% each, so the per-fund guard requires an
  equal split to fall below the threshold rather than flagging arithmetic as a problem.
- **Allocation drift** against a target you pick. Unset by default — reporting drift against a
  benchmark nobody chose would be inventing it and then judging against it. Drift is also cheaper to
  correct with new money than by selling, and the text says so.
- **Annual fee cost in rupees**, since a money-weighted 0.32% is abstract and "₹365 a year" is not.

### Reading the files

There is no standard export, so nothing about the layout is assumed. Columns are matched by name
against an alias table (`Current Value`, `Market Value`, `Valuation`, `Present Value (₹)` all work),
never by position, and the header row is *found* rather than assumed — real exports lead with a title,
an account number and a blank line. `Amount` deliberately means cost in a holdings file and instalment
in a SIP file; swapping them would report a nonsense return.

**Several files at once**, because one portfolio is often several accounts — a broker export plus a
registrar statement, or one file per family member.

**Files are staged, then analysed on one explicit Generate.** Each file is read and validated as it is
picked, because column mapping, skipped rows and parse errors are feedback about *that file* and
withholding them until the end would make a bad upload hard to attribute. But nothing reaches the
analysis until the button is pressed.

That split is not about saving work. Portfolio-level figures — allocation, AMC concentration, overlap,
ranking — are only meaningful over a *complete* portfolio, so recomputing as each file lands would put
"62% of your portfolio is with one fund house" on screen when two of three accounts have been read: a
confident, wrong, actionable number. One deterministic transition means a half-portfolio verdict is
never rendered at all. Generate replaces both lists wholesale, and the staged summary says how many
files and rows are about to be analysed.

Clubbing is where double-counting gets in, and the two ways it happens need opposite handling:

| Case | Handling | Why |
| --- | --- | --- |
| The **same row** in two files (a statement uploaded twice) | Dropped, and counted in the report | The rows are identical, so nothing is lost |
| The **same position restated** — same fund and folio, different units (a January file and an August one) | First kept, collision **reported** naming both files | Summing invents money that does not exist; dropping silently picks a version |
| Repeated fund+folio **within one file** | Both kept | A transaction-level statement lists one row per purchase, and each has its own acquisition date and so its own tax lot |
| Same fund, **different folio** | Both kept | Genuinely separate positions |
| Same fund, **no folio** to tell them apart | Both kept | With nothing to identify a restatement by, dropping would be a guess |

**.xlsx is read directly**, with no dependency. SheetJS on npm is stuck at 0.18.5 with known
prototype-pollution advisories (the fixed builds are only on the maintainer's own CDN), and ExcelJS is
about a megabyte on a page this app otherwise keeps lean — while the platform now supplies the hard
part, since `DecompressionStream('deflate-raw')` does the inflate. What is left is the zip directory
and a little XML.

Two things make .xlsx harder than it looks, and both are handled:

- **Dates are numbers.** A purchase date arrives as `45397`, and whether that is a date or a quantity
  is recorded in the cell's *style*, not the cell. So `styles.xml` is parsed and serials are converted
  only for date-formatted cells — a currency-formatted `44813.5` stays a number. The epoch is
  1899-12-30, not 1900-01-01, because Excel is bug-compatible with Lotus 1-2-3 over the 1900 leap
  year; using the obvious date puts everything two days out.
- **The first sheet is usually not the data.** Workbooks lead with "Summary" or "Disclaimer", so every
  sheet is scored on how many columns its header maps and how many rows follow, and the best one wins.

Two parsing details that are easy to get silently wrong:

Two parsing details that are easy to get silently wrong:

- **`Number('')` is 0.** An empty cost cell coerced that way becomes a free holding with an infinite
  gain, so figures parse to `null` instead. Lakh grouping (`1,23,456.78`), `₹`, `Rs.`, `/-` and the
  accounting negative `(1,200)` are all handled.
- **`03/04/2024` is ambiguous** and the capital gains clock turns on which reading is right. Day-first
  is assumed, matching Indian convention, and the import *says* how many dates that applied to. Where
  only one reading is possible (`15/04`), no assumption is reported.

Scheme names are matched on token similarity with two guards: a floor below which nothing is accepted,
and an **ambiguity check** that rejects a winner the runner-up nearly tied with — a row reading only
"Small Cap Fund" fits two hundred schemes and must not silently resolve to whichever sorted first. It
reports the near-miss instead ("matches Bandhan Small Cap and ITI Small Cap about equally well").
Measured against all 1,529 real scheme names, 48/48 rewritings matched — uppercased, regular-plan,
re-punctuated, truncated and `- Direct Plan - Growth Option` forms.

Because the dataset holds direct plans only, a **regular-plan row is matched to the direct plan of the
same scheme** and flagged: the expense ratio shown is the direct one and is lower than what you are
paying.

Every skipped row is reported with its line number, its reason and **how much money was on it** — a
silently short import would make every percentage on the page look like it covered the whole
portfolio.

### Storage

Signed out, **nothing is stored anywhere** — not on the server and not in browser storage either. This
is somebody's whole financial position, and leaving it in localStorage on a possibly shared machine is
a worse default than making them pick the file again. Refreshing clears it, and the page says so.

Signed in, Save writes one owner-only document to `users/{uid}/holdings/snapshot` under the existing
rules. It is written on an explicit Save only, never on import or edit, so uploading a file to look at
something is not the same as filing it away. There is a delete, and it says what it removes.

## Track record — filtering out new funds

The explorer defaults to **3 years minimum history**, because a screener aimed at long-term holdings
should not surface funds whose entire record is one favourable stretch. Presets: Any / 1y+ / 3y+
(survived a drawdown) / 5y+ (a full cycle) / 10y+ (multiple cycles).

Getting a trustworthy age needed care, because neither obvious source is right on its own:

**Groww's `launch_date` is unusable.** Measured across 1,659 live schemes it holds only **20 distinct
values**, all inside the last 13 months, and funds with a populated 10-year return are stamped with
today's date. It is an ingestion timestamp. It is deliberately not ingested.

**An AMFI first-NAV date is a floor, not the truth.** Real inception dates come from the AMFI-derived
snapshot (98.5% join rate on scheme code, validated: Quantum funds resolve to 20.4 years, matching
their 2006 launch). But the date is per *plan*, and direct plans only began in January 2013 — scheme
119528 resolves to `2013-01-02` even though the scheme is far older. Using it alone would call a
twenty-year-old fund twelve years old.

**Return horizons are the most honest signal.** A populated 10Y return means ten years of history
whatever any date field says, and it measures the thing that actually matters — how much history is
available to judge — rather than mere calendar age.

So `trackRecordOf()` takes the **maximum** of the two, and `describeTrackRecord()` discloses the gap
when they disagree ("13 years of returns (direct plan since 3.0y ago)"). Cross-checked on live data:
median age by longest horizon is 13.6y for 10Y funds, 7.0y for 5Y, 3.8y for 3Y, 1.8y for 1Y.

Return-horizon inference is the **primary** signal and needs no external source, so the inception
enrichment is optional: if that fetch fails, the sync logs a warning and continues, and the filter
still works. Track record is also a gate in the scoring engine: under a year there is no
score, and each kind of fund needs its own minimum (five years for equity) to appear in a ranked list.

## Redemption calculator

On each fund page: pick an amount and drag a holding period from 1 to 120 months, and see what you'd
actually keep after exit load and capital gains tax.

**The expense ratio is not subtracted.** TER is deducted from NAV daily, so it is already inside
every trailing return the projection compounds from — subtracting it again would double-count.

That claim is checkable rather than assumed. Across 23 direct-plan Nifty 50 index funds (identical
index by mandate, so TER is nearly the only difference), TER ranges 0.10% to 0.87% and 1Y return
ranges +0.09% to −0.71%. A TER spread of 0.77% produces a return spread of 0.80%, correlation
**−0.92** — essentially 1:1. If returns were gross of fees, that correlation would be ~0.

So TER appears as a *counterfactual* line instead: what the holding would have reached had the fund
charged nothing. Same information, correct direction.

Other deliberate choices:

- **6M return is never used to project.** It is an absolute period return while 1Y/3Y/5Y/10Y are
  CAGRs (verified on live data: a fund showing 1Y 0.09% shows 3Y 8.9% and 10Y 12.0%, coherent only as
  CAGRs). Compounding an absolute figure would roughly double short-horizon projections.
- **Extrapolation is labelled.** Projecting 10 years off a 1Y CAGR is flagged, not silently done.
- **Slab-taxed funds show `—`, not a guess.** Debt and hybrid short-term gains need your marginal
  rate; assuming 30% would be confidently wrong for anyone in a lower bracket.
- Single lump sum only. A real SIP has a separate holding period per instalment.

### Exit load parsing

The feed gives exit load as free English prose. [`exitLoad.ts`](src/utils/exitLoad.ts) handles four
real shapes, measured against 252 distinct live strings:

| Shape | Share | Example |
| --- | --- | --- |
| Flat | 60.3% | `Exit load of 1%, if redeemed within 15 days.` |
| Free-limit | 34.1% | `Exit load for units in excess of 10% of the investment, 1% will be charged for redemption within 1 year.` |
| Graded | 4.0% | `3% if redeemed within 1 year, 2% ... within 2 year, 1% ... within 3 year.` |
| Unparsed | 1.2% | source-data typos (`wirhin`), one inverted phrasing |

The free-limit form is the one that matters: a third of schemes use it, and the first 10-25% of units
redeem **free**. Applying the headline rate to the whole redemption overstates the cost by up to 10×.

Anything unparsed returns `kind: 'unknown'` and surfaces as "check the scheme document" rather than
defaulting to zero — silently reporting "no load" on a fund that charges one is the worst available
failure. Source-data typos are deliberately **not** fuzzy-matched; edit-distance matching on keywords
invites false positives across the 249 strings that already work.

## Data pipeline

```
Groww public API ──(sync: weekly Action or local CLI)──▶ public/data/funds.json    ──▶ app
                                                     ├─▶ public/data/holdings.json ──▶ builder (lazy)
                                                     └─▶ Firestore (opt-in fallback + user data)
```

The app reads a **committed static JSON file**, not Firestore. Serving ~3,000 funds as Firestore
documents costs one read per fund per cold client, which exhausts the free tier in about a dozen
first-time visits; one CDN-cached file costs nothing. Firestore remains for user data and as a
fallback.

Read precedence in [`getAllFunds`](src/services/firebaseService.ts): IndexedDB (6h TTL) → static
dataset → Firestore.

### Refreshing the data

The sync cannot run in the browser in production (Groww's API sends no CORS headers), so it runs in
one of two places. Neither needs credentials: Firestore writes are opt-in.

**Automatically, every week.** [`refresh-data.yml`](.github/workflows/refresh-data.yml) runs on
Saturdays and on demand (Actions → *Refresh fund data* → *Run workflow*). It syncs, verifies the
result against the committed dataset, and opens a pull request with the new `public/data/*.json`. It
never pushes to `main`: this is a scrape of an undocumented API, so a person reads the summary in the
PR before it is deployed. Merging the PR triggers the deploy. An unmerged refresh is replaced in the
same PR by the next run.

It needs one repository setting: *Settings → Actions → General → Allow GitHub Actions to create and
approve pull requests*. If Groww refuses GitHub's datacenter IPs the job fails on its first request,
goes red, and commits nothing — refresh locally instead. GitHub also pauses scheduled workflows in a
repository with no activity for 60 days.

**Locally.** A full sync takes 15-20 minutes and writes both files:

```bash
pnpm sync:data
```

Then commit and push — pushing to `main` triggers the deploy:

```bash
git add public/data/funds.json public/data/holdings.json && git commit -m "chore: refresh fund data" && git push
```

#### What stops a bad scrape being published

| Guard | Default | Where |
| --- | --- | --- |
| Every Groww request retries 5xx, 429 and network errors with backoff (1s, 2s, 4s). Other 4xx fail at once. A 308 from the scheme search is Groww's "this fund was renamed" answer and is still read as a redirect. | 3 retries | [`groww/request.ts`](src/services/groww/request.ts) |
| A scheme-list page that still fails aborts the sync, rather than silently dropping 20 funds. | — | [`groww/derivedSchemes.ts`](src/services/groww/derivedSchemes.ts) |
| The sync aborts, writing nothing, once too many per-scheme requests have failed on either endpoint. Checked after every batch, so a blocked run stops in about a minute instead of retrying for twenty. | `--max-failure-rate 0.05` | [`groww/request.ts`](src/services/groww/request.ts) |
| The sync refuses to overwrite `funds.json` when the fund count has fallen sharply against the file already there, or is zero. | `--max-count-drop 0.1` | [`dataExporter.ts`](src/services/dataExporter.ts) |
| A partial run (`--limit`, `--max-schemes`) writes to the gitignored `__generated__/data/`, never `public/data/`. | — | [`syncOrchestrator.ts`](src/services/syncOrchestrator.ts) |

A healthy run loses about 1% of per-scheme requests, which is why 5% is the line. If a drop is real —
Groww delisted a block of schemes — re-run with a higher limit, for example
`pnpm sync:data --max-count-drop 0.3`.

`pnpm verify:dataset` runs in CI and fails the build if the file is missing, malformed, holds fewer
than 1,000 funds (`--min-funds`), or has a 1Y return for fewer than 75% of them — so a sample written
over the real file, or a silent fallback to Firestore, becomes a red build instead of a surprise.
Given `--baseline <dir>` it also compares against a previous dataset and fails on a fund-count drop
over 10% or a coverage drop (1Y returns, holdings) over 10 points; the refresh workflow passes the
committed files as that baseline.

A dataset older than 45 days (`--max-age-days`) fails too, except in the deploy, which passes
`--age-warn-only` and shows a warning annotation instead: old data should not stop a code fix from
shipping. The age limit is enforced by the `staleness` job in
[`refresh-data.yml`](.github/workflows/refresh-data.yml), which runs on the same weekly schedule and
stays red until a refresh is merged.

### CI and deploy

[`deploy.yml`](.github/workflows/deploy.yml) runs typecheck, lint, tests, `verify:dataset` and the
build on every pull request and on every push to `main`. Only a push to `main` or a manual run
deploys. After deploying it fetches the live page and `data/funds.json`, and fails unless both return
200 and the dataset parses with at least 1,000 funds, retrying for about two minutes while Pages
propagates.

[`dependabot.yml`](.github/dependabot.yml) opens weekly update pull requests: npm minor and patch
updates in one, GitHub Actions in another, npm majors individually.

### AMFI and NAV enrichment

Two more local commands add what Groww does not have. Each writes its own file keyed by AMFI scheme
code, so a failed run cannot damage `funds.json`, and each refuses to write if its join or coverage
falls below a floor.

```bash
pnpm sync:amfi   # ~57 requests, about a minute  → public/data/amfi.json
pnpm sync:nav    # ~2,200 requests, about 8 minutes     → public/data/nav-metrics.json, closed-funds.json
```

| File | Source | Contents |
| --- | --- | --- |
| `amfi.json` | AMFI fund performance, NAV report and TER workbook | Benchmark name and 1/3/5/10Y benchmark returns, the fund's own returns to the same date, information ratio, filed expense ratio (direct and regular), ISIN, and the scheme code of an index fund or ETF tracking the same benchmark |
| `nav-metrics.json` | mfapi.in (AMFI NAV history) | Rolling 1/3/5Y return distributions, max drawdown with dates, weekly volatility and downside deviation, trailing returns, up/down capture against the tracker |
| `closed-funds.json` | mfapi.in, scheme list from the inception-date snapshot | The same metrics for open-ended direct-growth plans that no longer publish a NAV |

Shapes are in [`src/types/enrichment.ts`](src/types/enrichment.ts). Three things to know before using
them:

- **The files are not read by the app yet.** They are published data waiting for the scoring and
  detail views to consume them.
- **Compare like with like.** `amfi.json` carries the fund's own returns as of its `reportDate`
  because `funds.json` is synced on a different day; benchmark comparisons must use that pair.
- **The benchmark for capture is investable, not the index.** NSE and BSE do not serve total-return
  index history without a browser session, so a tracker's NAV stands in. It already includes the
  tracker's costs, and hybrid and most debt benchmarks have no tracker at all.

Only derived numbers are published, not NAV series: daily NAV for the universe is about 40 MB, and
AMFI's terms of use do not permit republishing its data. The AMFI endpoints are undocumented and
were found by reading its website; columns are resolved by header name and a missing one fails the
sync.

### No dataset schema version

There deliberately is not one. The published files carry `generatedAt` and nothing
else identifying them.

A hand-maintained version number was tried and removed. Every new optional field
meant bumping it, and because both readers compared with strict equality, each
bump broke CI and made the running app silently fall back to Firestore — at one
read per fund per cold client — until a fresh ~4 MB sync was committed. That
coupled every code release to a data release and told nobody anything.

`generatedAt` already does the useful part: it changes on every sync, which is
what invalidates the browser cache. And every field is optional with readers that
handle absence, so an older file degrades rather than breaks. What CI checks
instead is the data itself — is it a dataset envelope, does it parse, is it recent,
do the fields the builder needs actually appear — which is both more honest and
more useful than a number.

### Why the sync no longer writes Firestore by default

It used to, costing ~1,541 reads (the stale-doc sweep scans the whole collection) plus ~1,541 writes
on every sync, and it was the only reason the sync needed Firebase credentials.

That fallback is close to unreachable now: CI refuses to ship a build whose `funds.json` is missing or
malformed, and Firestore reads require sign-in, so an anonymous visitor never gets there. It is also
only a *partial* fallback — `holdings.json` has no Firestore mirror, so a visitor who fell back would
lose overlap analysis regardless.

So it is opt-in:

```bash
pnpm sync:data:firebase
```

Worth running if you want the fallback warm before a risky deploy, or if something other than this app
ever needs to read the data server-side. Otherwise skip it.

Other sync modes. The sample fetches about 100 schemes to exercise the pipeline; like any partial
run it writes to `__generated__/data/` and leaves the published dataset alone:

```bash
pnpm sync:data:sample
```

```bash
pnpm sync:data:offline
```

Running `pnpm sync:data` with no arguments also offers a second option: upload the existing
`funds.json` straight to Firestore without re-fetching (~10s versus ~15-20 min).

## Who can change what

- **Writing fund data** requires a Firestore admin (email allowlist or `isAdmin: true`), and only
  happens when you explicitly run `pnpm sync:data:firebase` — see [`firestore.rules`](firestore.rules).
- **Reading fund data from Firestore** requires sign-in. Anonymous visitors get the static dataset
  instead. A world-readable collection let anyone enumerate every document and drain the read quota.
- **Deploying** needs push access to `main`. The deploy workflow holds no Firebase credentials.
- **Refreshing the dataset** in CI goes through a pull request. The refresh workflow pushes only to
  its own `data/refresh` branch and holds no credentials beyond its `GITHUB_TOKEN`.
- **Per-user data** (`users/{uid}/**`) is owner-only, with no admin read.

## Running it yourself

Usable read-only with zero setup once `public/data/funds.json` exists. Firebase is only needed for
sign-in, admin config, and the Firestore fallback.

```bash
pnpm install
```

```bash
pnpm dev
```

To point it at your own Firebase project, edit [`src/lib/firebase.ts`](src/lib/firebase.ts) and the
admin email in [`firestore.rules`](firestore.rules), then deploy the rules:

```bash
firebase deploy --only firestore:rules
```

The Firebase web API key is not a secret — Firestore rules are what protect the data. It is still
worth moving to env vars if you want separate dev and prod projects.

### Checks

```bash
pnpm check
```

Runs typecheck, lint, and tests. `pnpm test` for watch mode. Tests cover the scoring engine, tax
classification, exit load parsing, the investment builder, holdings evaluation, CSV and .xlsx reading,
statement parsing, multi-file merging, scheme-name matching, formatters, the cache TTL, the
Groww→model mapping, and the sync's guards (request retry, failure budget, fund-count and coverage
checks, and where a partial run may write). The .xlsx reader is tested against a real deflated workbook fixture rather than a
mock, since the things that break such a reader — date-styled serials, sparse rows, rich-text shared
strings — only exist in a genuine file. UI components and the sync's end-to-end path against Groww
are not unit-tested — they need integration coverage.

## Tech stack

React 18 · TypeScript (strict) · Vite · Tailwind · shadcn/ui (Radix) · TanStack Query · Recharts ·
Firebase Auth + Firestore · Vitest

## Known limitations

- **Undocumented data source.** Groww's public API is not a contract; it can change shape or block
  access without notice. `pnpm verify:dataset` is the tripwire.
- **Survivorship bias.** The fund universe is still only currently open direct plans. `pnpm sync:nav`
  now publishes NAV metrics for closed plans in `closed-funds.json`, but nothing uses them yet.
- **NAV-derived metrics are published but not used.** Rolling returns, drawdown, volatility and
  benchmark returns exist in `nav-metrics.json` and `amfi.json` (see
  [AMFI and NAV enrichment](#amfi-and-nav-enrichment)); scoring and the UI still run on the Groww
  snapshot alone.
- **No fund manager tenure.** A 5Y record under a manager who left last year is noise. `fund_manager`
  is available on the feed but not yet ingested.
- **Thematic peer groups come from a keyword table.** The feed files every theme under one label, so
  `fundKind.ts` reads the theme from the scheme name. Sixteen funds match no keyword and get no peer
  group and no score, and several themes have too few funds to rank. The fund's own benchmark index
  would be the right key.
- **Target-maturity groups are approximate.** Funds maturing in one year are split into four bond
  types by keyword, so a 70:30 and a 30:70 SDL and gilt mix share a group, and so do funds maturing
  months apart.
- **Tracking is measured against other funds, not the index.** `indexReturns` is empty in the feed, so
  a tracker's return is compared with funds on the same index rather than with the index itself.
- **Scores are not comparable across peer groups.** A score is a position inside one group. Tracking
  and cost move together, so the best tracker on an index scores in the 90s, while the three equity
  signals are nearly independent and the best active fund scores in the low 80s. A list that mixes
  groups — the dashboard's top equity funds, the builder's picks — therefore leans toward trackers.
- **The gate thresholds are judgement.** The asset floors, the costliest-quarter cut and the yield
  margin are not derived from evidence, and the index-fund gate rests on one to three trackers per
  index.
- **No credit or duration data for debt.** The feed carries neither, so yield above peers is the only
  risk screen, and it reads yields under 1% as missing because the feed mixes fractions with percentages.
- **AUM is treated as neutral above the floor.** A small-cap fund with very large AUM may be unable to execute its
  mandate.

## Roadmap

1. Rewrite the SIP tracker on real persisted data; drop the continue/pause/stop verdicts.
2. Use the ingested NAV metrics and benchmark returns in scoring and on the fund detail page.
3. Portfolio overlap between any two funds.
4. Real persistence for goals. Holdings are done — see [Evaluate Holdings](#evaluate-holdings).
5. Per-PAN long-term exemption headroom tracking across multiple accounts. Evaluate Holdings takes the
   remaining headroom as an input; nothing tracks it across accounts yet.
6. Parse a CAS PDF directly. The holdings importer reads CSV and .xlsx, so a PDF statement still needs
   an export step first.
