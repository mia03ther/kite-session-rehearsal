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
