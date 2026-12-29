# Plan format and calculation

A plan is a UTF-8 JSON object with exactly two fields, `sessionArgv` and `calls`. Use a [complete example](../examples/forecast.json) as a starting point.

## Session arguments

Supply one string per token, beginning with `["kpass", "session", "create"]` or `["kpass", "agent:session", "create"]`. Follow these with flag and value pairs. Unknown or repeated flags fail validation. No quoting, command substitution or environment expansion happens inside these strings.

| Flag | Accepted by the simulator |
| --- | --- |
| `--max-amount-per-tx` | Required positive decimal string for one request |
| `--max-total-amount` | Required positive decimal string for the whole session |
| `--ttl` | Required positive integer with `s`, `m` or `h` suffix |
| `--assets` | Required, `USDC` |
| `--payment-approach` | Optional, `x402_http` |
| `--task-summary` | Optional, nonempty label ignored in calculations and reports |
| `--output` | Optional, `json`. Use the simulator's own `--json` switch to select its output format |

The simulator uses the [Kite session limits](https://docs.gokite.ai/passport/payments) and [reference flag names](https://docs.gokite.ai/reference/kpass-cli). Local input constraints do not imply that a live service will grant a given session.

## Scheduled calls

`calls` is a nonempty array. Each item has the following fields.

| Field | Meaning |
| --- | --- |
| `id` | Unique label of 1–80 ASCII letters, digits, underscores, periods or dashes |
| `amount` | USDC per attempt. Supply a quoted positive decimal with up to 30 integer and 6 fractional digits |
| `atSeconds` | Nonnegative whole seconds since the session starts |
| `retryOffsetsSeconds` | Optional array of strictly increasing positive delays from the **first** attempt |

For a call at 5 seconds, offsets `[5, 10]` create attempts at 5, 10 and 15 seconds. All times and their sums must be safe integers. The CLI checks raw numeric tokens to reject fractions and scientific notation before rounding can alter a boundary. Amounts are parsed into integer millionths with `BigInt` and emitted as normalized decimal strings.

## Reading a report

For a session that is already running, `maxStartDelaySeconds` gives the largest
whole-second delay you can add to every start time while keeping that scenario
within all limits. Retry offsets stay fixed. A value of 0 means start now.
A blocked scenario returns `null` because waiting cannot fix it. For a 60-second
session with a last call at +40s and a retry at +55s, the baseline can wait
19 seconds and the retry schedule can wait 4. This assumes fixed prices and
no other use of the session.

Both scenarios report a `shortfall` across the entire schedule, including attempts
after the first block. `perTransaction` is the excess of the largest price over
the single-payment cap. `total` is the excess of all demand over the total cap.
Both are decimal USDC strings. `ttlSeconds` measures the additional whole seconds
needed to include the final attempt. At expiry itself the gap is one second.
Each gap is zero when its limit is sufficient. These are independent diagnostics.
They do not change any limits or guarantee that a larger session is available.

Each scenario lists any required caps outside this simulator's input range in
`unrepresentableLimits`. A total above 30 whole digits exceeds `--max-total-amount`.
An attempt at the largest safe integer second requires a `--ttl` one second
beyond that range. The numerical gaps remain exact in either case. An empty
list describes format compatibility only and says nothing about live approval.

1. Expand attempts and sort them by time, breaking ties by call order in the input.
2. Evaluate the first attempt for each call, then independently evaluate all attempts. Both simulations start with the full session budget.
3. For each attempt, check expiry first, then the individual limit, then the remaining total. An attempt at exactly the expiry second is outside the window. An amount equal to either monetary limit fits.
4. Save the first block with its one-based attempt number and budget immediately beforehand. `totalDemand` includes every requested amount, even when blocked. It does not describe funds transferred.

When the baseline fits, `retryBudget.nextGuaranteeShortfall` gives the extra total budget in USDC needed to guarantee any one additional in-window retry beyond the current guaranteed count. It is null when all in-window retries fit, including when there are none. It excludes expired retries. For retry prices of 0.10, 0.07 and 0.03 with 0.15 spare, any one fits. Guaranteeing any two requires 0.02 more, even though the cheapest pair already fits. The gap is mathematical. Check `retryBudget.nextGuaranteeRepresentable` before applying it.
This field is true if the current total plus the gap fits the 30-whole-digit,
six-decimal limit, false if it exceeds that limit, and null when no additional
in-window retry remains. A single extra guarantee may still fit even when the
full schedule exceeds the format limit.

### Reserving first attempts

If the baseline fits, `retryBudget.reserveFirst` simulates reserving all initial
charges before considering retries in chronological order. Ties follow input
order. Each affordable retry reduces the remaining USDC. A skipped retry costs
nothing, so a cheaper retry can still fit later. The `skipped` list identifies
each skipped in-window attempt and the amount missing at that instant. Do not
sum these shortfalls. Expired retries are counted separately in `expired`.

With 0.30 USDC spare and retries costing 0.30, 0.15 and 0.15 in order, this
policy keeps the first retry. The cheapest combination would keep two.
The smallest additional total that changes which retries run is reported in
`reserveFirst.nextBudgetChange.increase`. Its `acceptedCount` comes from replaying
the chronological policy at that threshold. The field is null if nothing was
skipped or the new total exceeds the amount format. With 0.299999 spare and
prices 0.30, 0.10, 0.10, adding 0.000001 USDC lets the first retry use the
entire allowance. The CLI warns when this reduces the count from two to one.
This is an offline comparison. It does not change the original schedule,
the first rejection or the exit status.

When the baseline fits, `retryBudget.firstReserveBreach` identifies the first
accepted retry that leaves too little for remaining first attempts. Its
`deficit` is the USDC gap at that instant, excluding future retries. This can
precede the actual rejection in `withRetries.firstBlock`. Ties follow input
order. A rejected or expired retry never spends the reserve. The field is null
when no accepted retry crosses that boundary. The simulation does not reorder
or skip attempts.

The best-case bound `retryBudget.maxAffordableCount` counts the cheapest
in-window retries that fit after reserving every first attempt. For example,
with 0.45 USDC spare and retry prices 0.30, 0.30 and 0.15, any single retry
fits. Two fit only if one costs 0.15. The CLI highlights this difference.
This calculation does not change the scheduled order, exit status or retry policy.

If the baseline fits, subtract its total and sort in-window retry prices from highest to lowest. The largest affordable prefix gives `guaranteedCount`. Every subset of that size costs at most the prefix. If a longer prefix exists and exceeds the budget, it is a counterexample for the next size. This is a conservative bound over arbitrary subsets, independent of whether a particular retry policy can generate every subset.

Expired retries are counted separately. A blocked baseline gives `retryBudget: null`. For N attempts, time is O(N log N) and memory is O(N). Tests compare the bound against all subsets of a small schedule at every cent of headroom.
