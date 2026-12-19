import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { rehearse } from '../src/rehearsal.mjs';

function example() {
  return JSON.parse(readFileSync(new URL('../examples/forecast.json', import.meta.url), 'utf8'));
}

test('budget guarantee agrees with every subset of a small retry schedule', () => {
  const plan = example();
  const cents = [7, 3, 10];
  const amount = value => '0.' + String(value).padStart(2, '0');
  plan.calls = cents.map((price, i) => ({
    id: 'sensor-' + i, atSeconds: 0, amount: amount(price), retryOffsetsSeconds: [1],
  }));
  const subsets = cents.reduce(
    (sets, value) => sets.concat(sets.map(set => [...set, value])), [[]],
  );
  const totalIndex = plan.sessionArgv.indexOf('--max-total-amount') + 1;
  for (let spare = 0; spare <= 20; spare++) {
    plan.sessionArgv[totalIndex] = amount(20 + spare);
    const blockedSizes = subsets
      .filter(set => set.reduce((sum, price) => sum + price, 0) > spare)
      .map(set => set.length);
    const expected = blockedSizes.length ? Math.min(...blockedSizes) - 1 : cents.length;
    assert.equal(rehearse(plan).retryBudget.guaranteedCount, expected, 'spare cents ' + spare);
  }
});

test('an expired retry is excluded from the budget guarantee', () => {
  const plan = example();
  plan.calls[0].retryOffsetsSeconds.push(3600);
  const report = rehearse(plan);
  assert.equal(report.withRetries.firstBlock.reason, 'expired');
  assert.deepEqual(report.retryBudget, { headroom: '0.45', inWindow: 2, expired: 1, guaranteedCount: 2 });
});

test('there is no retry guarantee if the original calls already fail', () => {
  const plan = example();
  plan.calls[0].amount = '0.300001';
  assert.equal(rehearse(plan).retryBudget, null);
});

test('reserving first attempts skips an expensive retry and still admits a cheaper one', () => {
  const plan = JSON.parse(readFileSync(new URL('../examples/reserve-first.json', import.meta.url), 'utf8'));
  const report = rehearse(plan);
  assert.equal(report.withRetries.firstBlock.id, 'bulletin');
  assert.equal(report.withRetries.firstBlock.attempt, 1);
  assert.equal(report.retryBudget.guaranteedCount, 0);
  assert.deepEqual(report.protectedRetries, {
    admitted: 1, skippedForBudget: 1, remaining: '0',
    firstSkipped: { id: 'forecast', attempt: 2, atSeconds: 1, amount: '0.3', availableBefore: '0.1' },
  });
});

test('simultaneous retries use input order, expiry is separate and each run starts fresh', () => {
  const plan = example();
  const expensive = { id: 'a', atSeconds: 0, amount: '0.30', retryOffsetsSeconds: [1] };
  const cheap = { id: 'b', atSeconds: 0, amount: '0.10', retryOffsetsSeconds: [1, 2, 3, 3600] };
  const later = { id: 'c', atSeconds: 9, amount: '0.30' };
  plan.calls = [expensive, cheap, later];
  const first = rehearse(plan);
  assert.equal(first.protectedRetries.admitted, 1);
  assert.equal(first.protectedRetries.skippedForBudget, 3);
  assert.equal(first.protectedRetries.firstSkipped.id, 'b');
  assert.equal(first.retryBudget.expired, 1);
  plan.calls = [cheap, expensive, later];
  const second = rehearse(plan);
  assert.equal(second.protectedRetries.admitted, 3);
  assert.equal(second.protectedRetries.skippedForBudget, 1);
  assert.equal(second.protectedRetries.firstSkipped.id, 'a');
  assert.equal(second.protectedRetries.remaining, '0');
  assert.equal(first.retryBudget.guaranteedCount, second.retryBudget.guaranteedCount);
});

test('a single micro-USDC of headroom is usable and a failed baseline disables protection', () => {
  const plan = example();
  plan.sessionArgv[plan.sessionArgv.indexOf('--max-total-amount') + 1] = '0.300002';
  plan.calls = [
    { id: 'small', atSeconds: 0, amount: '0.000001', retryOffsetsSeconds: [1, 3600] },
    { id: 'later', atSeconds: 2, amount: '0.30' },
  ];
  assert.deepEqual(rehearse(plan).protectedRetries, {
    admitted: 1, skippedForBudget: 0, remaining: '0', firstSkipped: null,
  });
  plan.calls[1].atSeconds = 3600;
  assert.equal(rehearse(plan).protectedRetries, null);
});
