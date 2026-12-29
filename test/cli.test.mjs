import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const example = readFileSync(new URL('../examples/retry-storm.json', import.meta.url), 'utf8');

function run(args, input) {
  const result = spawnSync(process.execPath, ['src/cli.mjs', ...args], {
    cwd: root, encoding: 'utf8', input,
  });
  if (result.error) throw result.error;
  return result;
}

test('the passing example fits exactly and prints no session task', () => {
  const { status, stdout, stderr } = run(['examples/forecast.json']);
  assert.equal(status, 0);
  assert.equal(stderr, '');
  assert.match(stdout, /With retries \| FITS \| 5 attempts, 1 USDC/);
  assert.doesNotMatch(stdout, /Build a local forecast/);
});

test('the failing example reports the first blocked retry on stdin and by path', () => {
  const piped = run(['-', '--json'], example);
  const file = run(['examples/retry-storm.json', '--json']);
  assert.equal(piped.status, 1);
  assert.equal(file.status, 1);
  assert.equal(piped.stdout, file.stdout);
  assert.equal(piped.stderr, '');
  const report = JSON.parse(piped.stdout);
  assert.deepEqual(report.withRetries.firstBlock, {
    id: 'forecast', attempt: 3, atSeconds: 40, reason: 'total', amount: '0.3', remainingBefore: '0.1',
  });
  assert.equal(report.retryBudget.guaranteedCount, 1);
  assert.equal(report.retryBudget.maxAffordableCount, 2);
  const summary = run(['-'], example);
  assert.equal(summary.status, 1);
  assert.match(summary.stdout, /Reserve first attempts: keep 2 of 3 in-window retries/);
  assert.match(summary.stdout, /Skip forecast #3 at [+]40s/);
  assert.match(summary.stdout, /Cheapest combination fits 2 in-window retries/);
  assert.doesNotMatch(piped.stdout, /Build a local forecast/);
});

test('funding one more guaranteed retry can still leave the full plan over budget', () => {
  const plan = JSON.parse(example);
  const total = plan.sessionArgv.indexOf('--max-total-amount') + 1;
  for (const [limit, count, status] of [['1', 1, 1], ['1.15', 2, 1], ['1.30', 3, 0]]) {
    plan.sessionArgv[total] = limit;
    const input = JSON.stringify(plan);
    const text = run(['-'], input);
    const json = run(['-', '--json'], input);
    assert.equal(text.status, status);
    assert.equal(json.status, status);
    const { retryBudget } = JSON.parse(json.stdout);
    assert.equal(retryBudget.guaranteedCount, count);
    assert.equal(retryBudget.nextGuaranteeShortfall, count === 3 ? null : '0.15');
    if (count === 3) assert.doesNotMatch(text.stdout, /One more guaranteed/);
    else assert.match(text.stdout, /One more guaranteed in-window retry requires 0[.]15 USDC/);
  }
});

test('bad input exits 2, without output or an echo of the plan', () => {
  for (const input of ['{"private-fixture":', Buffer.from([0xc3, 0x28]),
    example.replace('--ttl', '--private-fixture')]) {
    const { status, stdout, stderr } = run(['-', '--json'], input);
    assert.equal(status, 2);
    assert.equal(stdout, '');
    assert.ok(stderr);
    assert.doesNotMatch(stderr, /private-fixture|Build a local forecast/);
  }
  assert.equal(run(['--help']).status, 0);
  assert.equal(run(['does-not-exist.json']).status, 2);
  assert.equal(run(['-', '--bogus'], example).status, 2);
});

test('fractional times cannot round across an expiry or underflow to zero', () => {
  for (const token of ['3599.99999999999999999999', '-1e-400']) {
    const plan = example.replace('"atSeconds": 0', '"atSeconds": ' + token);
    const result = run(['-', '--json'], plan);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /integer seconds/);
    assert.equal(result.stdout, '');
  }
});

test('the next retry can fit the format even when the whole schedule cannot', () => {
  const plan = JSON.parse(example);
  const cap = '9'.repeat(30);
  plan.sessionArgv[plan.sessionArgv.indexOf('--max-amount-per-tx') + 1] = cap + '.999999';
  for (const [fraction, possible] of [['999996', true], ['999997', false]]) {
    plan.sessionArgv[plan.sessionArgv.indexOf('--max-total-amount') + 1] =
      cap + (possible ? '.999998' : '.999999');
    plan.calls = [
      { id: 'base', amount: cap + '.' + fraction, atSeconds: 0 },
      { id: 'micro', amount: '0.000001', atSeconds: 1, retryOffsetsSeconds: [1, 2, 3] },
    ];
    const input = JSON.stringify(plan);
    const report = JSON.parse(run(['-', '--json'], input).stdout);
    assert.deepEqual(report.withRetries.unrepresentableLimits, ['--max-total-amount']);
    assert.equal(report.retryBudget.nextGuaranteeShortfall, '0.000001');
    assert.equal(report.retryBudget.nextGuaranteeRepresentable, possible);
    assert.deepEqual(report.retryBudget.reserveFirst.nextBudgetChange,
      possible ? { increase: '0.000001', acceptedCount: 2 } : null);
    const result = run(['-'], input);
    assert.equal(result.status, 1);
    assert.equal(result.stdout.includes('One more guaranteed in-window retry requires'), possible);
    assert.equal(result.stdout.includes('Next retry guarantee exceeds'), !possible);
  }
});

test('an accepted retry can consume the reserve before a later first attempt fails', () => {
  const plan = JSON.parse(example);
  const early = { id: 'early', amount: '0.3', atSeconds: 0, retryOffsetsSeconds: [5, 10] };
  const late = { id: 'late', amount: '0.2', atSeconds: 10 };
  plan.calls = [early, late];
  const report = () => JSON.parse(run(['-', '--json'], JSON.stringify(plan)).stdout);
  const result = report();
  assert.deepEqual(result.retryBudget.firstReserveBreach,
    { id: 'early', attempt: 3, atSeconds: 10, deficit: '0.1' });
  assert.equal(result.withRetries.firstBlock.id, 'late');
  assert.match(run(['-'], JSON.stringify(plan)).stdout, /Retry early #3 at [+]10s leaves later first attempts short by 0[.]1 USDC/);
  plan.calls.reverse();
  assert.equal(report().retryBudget.firstReserveBreach, null);
  assert.equal(report().withRetries.firstBlock.id, 'early');
  plan.calls.reverse();
  early.retryOffsetsSeconds = [5, 3600];
  assert.equal(report().retryBudget.firstReserveBreach, null);
  early.retryOffsetsSeconds = [5, 10];
  late.amount = '0.1';
  assert.equal(report().retryBudget.firstReserveBreach, null);
});

test('one extra micro-USDC can displace two cheaper retries', () => {
  const plan = JSON.parse(example);
  plan.calls = ['0.3', '0.1', '0.1'].map((amount, i) => ({
    id: 'c' + i, amount, atSeconds: 0, retryOffsetsSeconds: [i + 1],
  }));
  const index = plan.sessionArgv.indexOf('--max-total-amount') + 1;
  const replay = () => JSON.parse(run(['-', '--json'], JSON.stringify(plan)).stdout).retryBudget.reserveFirst;
  plan.sessionArgv[index] = '0.799999';
  const before = replay();
  assert.equal(before.acceptedCount, 2);
  assert.deepEqual(before.nextBudgetChange, { increase: '0.000001', acceptedCount: 1 });
  assert.match(run(['-'], JSON.stringify(plan)).stdout, /adding 0[.]000001 USDC reduces retries kept in time order from 2 to 1/);
  plan.sessionArgv[index] = '0.8';
  assert.equal(replay().acceptedCount, 1);
});
