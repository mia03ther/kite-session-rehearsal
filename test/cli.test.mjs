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

test('a protected schedule leaves the original exit code and blocked call visible', () => {
  const text = run(['examples/reserve-first.json']);
  assert.equal(text.status, 1);
  assert.equal(text.stderr, '');
  assert.match(text.stdout, /First block: bulletin #1/);
  assert.match(text.stdout, /First attempts reserved: 3 of 3\. Retry budget: 0\.1 USDC/);
  assert.match(text.stdout, /Worst-case retry coverage: 0 of 2 in-window retries/);
  assert.match(text.stdout, /Retries in time order: 1 admitted, 1 skipped for budget, 0 expired, 0 USDC left/);
  assert.match(text.stdout, /First skipped retry: forecast #2 at \+1s/);
  const json = run(['examples/reserve-first.json', '--json']);
  assert.equal(json.status, 1);
  assert.equal(JSON.parse(json.stdout).protectedRetries.firstSkipped.availableBefore, '0.1');
});

test('expired retries do not disappear or consume the reserved schedule balance', () => {
  const plan = JSON.parse(example);
  plan.calls[0].retryOffsetsSeconds = [3600, 3601];
  plan.calls[1].retryOffsetsSeconds = [];
  const text = run(['-'], JSON.stringify(plan));
  assert.equal(text.status, 1);
  assert.match(text.stdout, /First block: forecast #2 at \+3600s \(expired\)/);
  assert.match(text.stdout, /Retries in time order: 0 admitted, 0 skipped for budget, 2 expired, 0\.45 USDC left/);
  assert.doesNotMatch(text.stdout, /0 of 0|First skipped retry/);
});

test('plans without retries and failed baselines do not print a fictional retry schedule', () => {
  const plan = JSON.parse(example);
  for (const call of plan.calls) delete call.retryOffsetsSeconds;
  const simple = run(['-'], JSON.stringify(plan));
  assert.equal(simple.status, 0);
  assert.match(simple.stdout, /No retries scheduled/);
  assert.doesNotMatch(simple.stdout, /0 of 0|Retries in time order/);
  plan.calls[0].amount = '0.31';
  plan.calls[0].retryOffsetsSeconds = [2];
  const blocked = run(['-'], JSON.stringify(plan));
  assert.equal(blocked.status, 1);
  assert.doesNotMatch(blocked.stdout, /First attempts reserved|Retries in time order/);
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
  assert.doesNotMatch(piped.stdout, /Build a local forecast/);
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
