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

test('duplicate JSON keys cannot hide an over-limit price, expiry or entire schedule', () => {
  const forecast = readFileSync(new URL('../examples/forecast.json', import.meta.url), 'utf8');
  for (const input of [
    forecast.replace('"amount": "0.30"', '"amount": "0.31", "a\\u006dount": "0.01"'),
    forecast.replace('"atSeconds": 0', '"atSeconds": 3600, "atSeconds": 0'),
    forecast.replace('"calls":', '"calls": [{"id":"private-fixture"}], "calls":'),
  ]) {
    const { status, stdout, stderr } = run(['-', '--json'], input);
    assert.equal(status, 2);
    assert.equal(stdout, '');
    assert.equal(stderr.trim(), 'Duplicate JSON field in plan');
  }
});

test('colons, quotes and backslashes in a label are data, and each call has its own fields', () => {
  const plan = JSON.parse(example);
  plan.sessionArgv[plan.sessionArgv.indexOf('--task-summary') + 1] = 'C:\\local "amount": "0.01"\\';
  const result = run(['-', '--json'], JSON.stringify(plan));
  assert.equal(result.status, 1);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, run(['-', '--json'], example).stdout);
});
