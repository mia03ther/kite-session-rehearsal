# Kite Session Rehearsal

**Can an agent finish its x402 calls within a Kite Passport spending session if paid attempts repeat?**

This offline CLI reads a proposed `kpass` argument list and a timeline of calls. It shows the first attempt that would exceed a limit, the amount available just before that attempt, and how many retries the budget can always cover.

No wallet, credentials, Kite installation, network requests or third-party packages are needed. The program reads the argument list as data. It never runs `kpass`, approves a session or pays a service.

## Try both examples

Use Node.js 22 or later. Run the following from the repository root.

```sh
node --test
node src/cli.mjs examples/forecast.json
node src/cli.mjs examples/retry-storm.json --json
```

The second example intentionally exits with code 1. The plans differ by one retry scheduled 40 seconds after the first forecast request.

| Plan | First attempts | All attempts | First blocked attempt |
| --- | ---: | ---: | --- |
| [Forecast](examples/forecast.json) | 0.55 USDC | 1.00 USDC | None |
| [Retry storm](examples/retry-storm.json) | 0.55 USDC | 1.30 USDC | Forecast attempt 3 at +40s |

Both plans have a 1 USDC total limit and a 0.30 USDC per-transaction limit. In the second plan, the first four attempts request 0.90 USDC. The next forecast call needs 0.30 USDC with only 0.10 remaining. The report keeps counting demand after this point so a developer can see the full workload.

### Interpreting retry coverage

After reserving 0.55 USDC for the original calls, 0.45 remains. In the second plan, any one retry fits. A forecast retry plus a radar retry also fits, but two forecast retries need 0.60 USDC. That is why `retryBudget.guaranteedCount` is 1 even though some pairs fit. This bound only considers retries inside the session window.

### Can a retry prevent a later call from starting?

```sh
node src/cli.mjs examples/reserve-first.json
```

In [this example](examples/reserve-first.json), two early retries use up the 0.80 USDC session. The first bulletin request at +5s is blocked. Reserving 0.70 USDC for all three first attempts leaves 0.10 for retries. Skipping the 0.30 forecast retry at +1s lets the 0.10 radar retry and the bulletin both fit.

The `protectedRetries` field in the JSON report shows this alternative schedule. The CLI still exits with code 1 because the original plan exceeds the limit. No plan or session is modified.

## Use a plan

Copy either example into a local file. Keep sensitive plans in the ignored `local/` folder and use non-sensitive labels for call IDs because the report includes them.

```sh
node src/cli.mjs local/plan.json --json
```

Pass `-` as the path to read UTF-8 JSON from stdin. Diagnostics go to stderr.

| Exit | Meaning |
| --- | --- |
| 0 | All planned attempts fit |
| 1 | A limit blocks at least one planned attempt. A report is still written to stdout |
| 2 | Invalid input or command arguments. No report is emitted |

## Kite integration

The input models `kpass session create` from the [Kite Passport payments guide](https://docs.gokite.ai/passport/payments) and the `agent:session` spelling from the [kpass CLI reference](https://docs.gokite.ai/reference/kpass-cli). The planner reads the per-transaction cap, total cap, asset and lifetime, with support for the x402 HTTP payment approach. It accepts a subset of the flags in these guides.

The call timeline and retry assumptions belong to this simulator. Prices are supplied by the user. We assume every retry could be billable at the original price. Actual charges, refunds, settlement, deduplication and approval decisions are outside the model.

See [Plan format and calculation](docs/plan.md) for constraints, tie-breaking, error precedence and the retry-bound algorithm.

## License

[Apache-2.0](LICENSE). This is an independent developer tool.
