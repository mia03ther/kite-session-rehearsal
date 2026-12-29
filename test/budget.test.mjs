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
    const budget = rehearse(plan).retryBudget;
    assert.equal(budget.guaranteedCount, expected, 'spare cents ' + spare);
    const affordable = subsets.filter(set => set.reduce((sum, price) => sum + price, 0) <= spare);
    assert.equal(budget.maxAffordableCount, Math.max(...affordable.map(set => set.length)),
      'best case with spare cents ' + spare);
    const nextCosts = subsets.filter(set => set.length === expected + 1)
      .map(set => set.reduce((sum, price) => sum + price, 0));
    const gap = nextCosts.length ? String((Math.max(...nextCosts) - spare) / 100) : null;
    assert.equal(budget.nextGuaranteeShortfall, gap, 'spare cents ' + spare);
  }
});

test('an expired retry is excluded from the budget guarantee', () => {
  const plan = example();
  plan.calls[0].retryOffsetsSeconds.push(3600);
  const report = rehearse(plan);
  assert.equal(report.withRetries.firstBlock.reason, 'expired');
  assert.deepEqual(report.retryBudget, { headroom: '0.45', reserveFirst: { nextBudgetChange: null, acceptedCount: 2, remaining: '0', skipped: [] }, firstReserveBreach: null, inWindow: 2, expired: 1, guaranteedCount: 2, maxAffordableCount: 2, nextGuaranteeShortfall: null, nextGuaranteeRepresentable: null });
});

test('there is no retry guarantee if the original calls already fail', () => {
  const plan = example();
  plan.calls[0].amount = '0.300001';
  assert.equal(rehearse(plan).retryBudget, null);
});

test('one micro-USDC unlocks the next guarantee without counting expired retries', () => {
  const plan = example();
  const index = plan.sessionArgv.indexOf('--max-total-amount') + 1;
  plan.sessionArgv[index] = '0.999999';
  plan.calls[0].retryOffsetsSeconds.push(3600);
  const { retryBudget } = rehearse(plan);
  assert.equal(retryBudget.guaranteedCount, 1);
  assert.equal(retryBudget.nextGuaranteeShortfall, '0.000001');
  plan.sessionArgv[index] = '1';
  assert.equal(rehearse(plan).retryBudget.nextGuaranteeShortfall, null);
});

test('an expired cheap retry cannot inflate the best case or displace a first attempt', () => {
  const plan = example();
  plan.calls = [
    { id: 'large', amount: '0.3', atSeconds: 0, retryOffsetsSeconds: [1] },
    { id: 'small', amount: '0.000001', atSeconds: 3598, retryOffsetsSeconds: [1, 2] },
  ];
  const index = plan.sessionArgv.indexOf('--max-total-amount') + 1;
  plan.sessionArgv[index] = '0.300003';
  const report = rehearse(plan);
  assert.equal(report.retryBudget.expired, 1);
  assert.equal(report.retryBudget.guaranteedCount, 0);
  assert.equal(report.retryBudget.maxAffordableCount, 1);
  assert.equal(report.withRetries.firstBlock.id, 'large');
  plan.sessionArgv[index] = '0.300001';
  assert.equal(rehearse(plan).retryBudget.maxAffordableCount, 0);
});

test('the first reserve breach stays exact when later retries increase the deficit', () => {
  const plan = example();
  const index = plan.sessionArgv.indexOf('--max-total-amount') + 1;
  plan.sessionArgv[index] = '0.600001';
  plan.calls = [
    { id: 'early', amount: '0.000001', atSeconds: 0, retryOffsetsSeconds: [1, 2] },
    { id: 'later', amount: '0.3', atSeconds: 3 },
    { id: 'last', amount: '0.3', atSeconds: 4 },
  ];
  const report = rehearse(plan);
  assert.deepEqual(report.retryBudget.firstReserveBreach,
    { id: 'early', attempt: 2, atSeconds: 1, deficit: '0.000001' });
  assert.equal(report.withRetries.firstBlock.id, 'last');
  assert.equal(report.withRetries.shortfall.total, '0.000002');
});

test('a blocked retry stops the simulation before a cheaper retry can consume reserves', () => {
  const plan = example();
  plan.sessionArgv[plan.sessionArgv.indexOf('--max-total-amount') + 1] = '0.5';
  plan.calls = [
    { id: 'first', amount: '0.3', atSeconds: 0, retryOffsetsSeconds: [1] },
    { id: 'cheap', amount: '0.1', atSeconds: 0, retryOffsetsSeconds: [2] },
    { id: 'later', amount: '0.1', atSeconds: 3 },
  ];
  const report = rehearse(plan);
  assert.equal(report.withRetries.firstBlock.id, 'first');
  assert.equal(report.retryBudget.firstReserveBreach, null);
});

test('reserve-first skips an expensive retry and spends the exact remainder later', () => {
  const plan = example();
  plan.calls = [
    { id: 'large', amount: '0.3', atSeconds: 0, retryOffsetsSeconds: [1, 3600] },
    { id: 'small', amount: '0.1', atSeconds: 0, retryOffsetsSeconds: [2] },
    { id: 'late', amount: '0.2', atSeconds: 3 },
  ];
  plan.sessionArgv[plan.sessionArgv.indexOf('--max-total-amount') + 1] = '0.7';
  const report = rehearse(plan);
  assert.deepEqual(report.retryBudget.reserveFirst, {
    nextBudgetChange: { increase: '0.2', acceptedCount: 1 },
    acceptedCount: 1, remaining: '0',
    skipped: [{ id: 'large', attempt: 2, atSeconds: 1, shortfall: '0.2' }],
  });
  assert.equal(report.retryBudget.expired, 1);
  assert.equal(report.withRetries.firstBlock.id, 'small');
});

test('reserve-first honors input order for ties instead of maximizing count', () => {
  const plan = example();
  plan.calls = ['0.3', '0.15', '0.15'].map((amount, i) => ({
    id: 'sensor-' + i, amount, atSeconds: 0, retryOffsetsSeconds: [1],
  }));
  plan.sessionArgv[plan.sessionArgv.indexOf('--max-total-amount') + 1] = '0.9';
  const { retryBudget } = rehearse(plan);
  assert.equal(retryBudget.reserveFirst.acceptedCount, 1);
  assert.equal(retryBudget.maxAffordableCount, 2);
  plan.calls.reverse();
  assert.equal(rehearse(plan).retryBudget.reserveFirst.acceptedCount, 2);
});

test('next budget change matches exhaustive replay at every micro-USDC step', () => {
  const plan = example();
  const index = plan.sessionArgv.indexOf('--max-total-amount') + 1;
  const amount = units => '0.' + String(units).padStart(6, '0');
  const prices = [1, 2, 3, 4];

  for (const a of prices) for (const b of prices) for (const c of prices) {
    const costs = [a, b, c];
    const baseline = a + b + c;
    plan.calls = costs.map((cost, i) => ({
      id: 'call-' + i, amount: amount(cost), atSeconds: 0, retryOffsetsSeconds: [i + 1],
    }));

    // Compare identities too: one retry may replace another without changing the count.
    const outcomes = Array.from({ length: baseline + 1 }, (_, spare) => {
      let balance = spare;
      return costs.map(cost => {
        if (cost > balance) return false;
        balance -= cost;
        return true;
      });
    });
    for (const [spare, current] of outcomes.entries()) {
      const next = outcomes.findIndex((candidate, i) =>
        i > spare && candidate.some((kept, j) => kept !== current[j]));
      plan.sessionArgv[index] = amount(baseline + spare);
      const policy = rehearse(plan).retryBudget.reserveFirst;
      const expected = next === -1 ? null : {
        increase: amount(next - spare), acceptedCount: outcomes[next].filter(Boolean).length,
      };
      assert.deepEqual(policy.nextBudgetChange, expected, JSON.stringify({ costs, spare }));
    }
  }
});
