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

1. Expand attempts and sort them by time, breaking ties by call order in the input.
2. Evaluate the first attempt for each call, then independently evaluate all attempts. Both simulations start with the full session budget.
3. For each attempt, check expiry first, then the individual limit, then the remaining total. An attempt at exactly the expiry second is outside the window. An amount equal to either monetary limit fits.
4. Save the first block with its one-based attempt number and budget immediately beforehand. `totalDemand` includes every requested amount, even when blocked. It does not describe funds transferred.

If the baseline fits, subtract its total and sort in-window retry prices from highest to lowest. The largest affordable prefix gives `guaranteedCount`. Every subset of that size costs at most the prefix. If a longer prefix exists and exceeds the budget, it is a counterexample for the next size. This is a conservative bound over arbitrary subsets, independent of whether a particular retry policy can generate every subset.

Expired retries are counted separately. A blocked baseline gives `retryBudget: null`. For N attempts, time is O(N log N) and memory is O(N). Tests compare the bound against all subsets of a small schedule at every cent of headroom.

## Reserving first attempts

`protectedRetries` simulates a policy that sets aside the cost of every first attempt at the start of the session. A failed baseline gives `protectedRetries: null` because skipping every retry would still leave a blocked first attempt.

Process in-window retries in timeline order, including the usual input-order tie break. Admit a retry when its price fits the unreserved balance. Otherwise skip it and continue to the next retry. The original price already passed the per-transaction check. Attempts at or after expiry are excluded and counted in `retryBudget.expired`.

| Field | Meaning |
| --- | --- |
| `admitted` | Retries that fit in this order |
| `skippedForBudget` | In-window retries skipped to protect first attempts |
| `remaining` | USDC left after all first attempts and admitted retries |
| `firstSkipped` | First budget skip with call ID, attempt, time, price and `availableBefore` in unreserved USDC, or `null` if none |

The two counts sum to `retryBudget.inWindow`. A costly retry can use funds that would cover several cheaper retries later. The result depends on the schedule and can exceed `guaranteedCount`, which is a bound for arbitrary subsets. The comparison leaves `withRetries` and the process exit code unchanged.
