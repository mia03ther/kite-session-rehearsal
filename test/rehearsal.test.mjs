import assert from 'node:assert/strict';
import test from 'node:test';
import { rehearse } from '../src/rehearsal.mjs';

function plan(...calls) {
  return {
    sessionArgv: [
      'kpass', 'session', 'create', '--task-summary', 'Weather',
      '--max-amount-per-tx', '0.5', '--max-total-amount', '1',
      '--ttl', '1h', '--assets', 'USDC', '--output', 'json',
    ],
    calls,
  };
}

test('retries use offsets from the first attempt and ties follow input order', () => {
  const input = plan(
    { id: 'forecast', atSeconds: 15, amount: '0.4' },
    { id: 'poll', atSeconds: 5, amount: '0.25', retryOffsetsSeconds: [5, 10, 15] },
  );
  const original = structuredClone(input);
  const { baseline, withRetries } = rehearse(input);
  assert.deepEqual(input, original);
  assert.equal(baseline.fits, true);
  assert.equal(baseline.firstBlock, null);
  assert.equal(baseline.totalDemand, '0.65');
  // At 15s the forecast fits first. The third poll then exceeds the cap.
  assert.equal(withRetries.fits, false);
  const { id, attempt, atSeconds, reason } = withRetries.firstBlock;
  assert.deepEqual({ id, attempt, atSeconds, reason },
    { id: 'poll', attempt: 3, atSeconds: 15, reason: 'total' });
  assert.equal(withRetries.totalDemand, '1.4');
});

test('exact limits fit and a single extra micro-USDC exceeds the total', () => {
  const input = plan(
    { id: 'a', atSeconds: 0, amount: '0.500000' },
    { id: 'b', atSeconds: 1, amount: '0.499999' },
    { id: 'c', atSeconds: 2, amount: '0.000001', retryOffsetsSeconds: [1] },
  );
  input.sessionArgv[1] = 'agent:session';
  input.sessionArgv.push('--payment-approach', 'x402_http');
  const { baseline, withRetries } = rehearse(input);
  assert.equal(baseline.fits, true);
  assert.equal(baseline.totalDemand, '1');
  assert.equal(withRetries.totalDemand, '1.000001');
  assert.equal(withRetries.firstBlock.reason, 'total');
});

test('checks the per-transaction cap independently of remaining budget', () => {
  const input = plan({ id: 'forecast', atSeconds: 0, amount: '0.500001' });
  assert.equal(rehearse(input).baseline.firstBlock.reason, 'per-transaction');
});

test('a retry at the exact session expiry is too late', () => {
  const input = plan({ id: 'poll', atSeconds: 3599, amount: '0.1', retryOffsetsSeconds: [1] });
  const { baseline, withRetries } = rehearse(input);
  assert.equal(baseline.fits, true);
  assert.equal(withRetries.firstBlock.reason, 'expired');
  assert.equal(withRetries.firstBlock.atSeconds, 3600);
});

test('rejects ambiguous calls and unsafe retry schedules', () => {
  const call = { id: 'a', atSeconds: 1, amount: '0.2' };
  assert.throws(() => rehearse(plan()));
  assert.throws(() => rehearse(plan(call, { ...call })));
  assert.throws(() => rehearse(plan({ ...call, amuont: '0.1' })));
  for (const amount of [0.2, '0', '-1', '0.1234567', '1e-2']) {
    assert.throws(() => rehearse(plan({ ...call, amount })));
  }
  for (const retryOffsetsSeconds of [[0], [2, 1], [1, 1], [0.5], [Number.MAX_SAFE_INTEGER]]) {
    assert.throws(() => rehearse(plan({ ...call, retryOffsetsSeconds })));
  }
});

test('invalid session arguments fail without echoing the command or task summary', () => {
  const input = plan({ id: 'a', atSeconds: 0, amount: '0.1' });
  for (const args of [
    [...input.sessionArgv, '--ttl', '2h'],
    [...input.sessionArgv, '--private-fixture', 'fixture-value'],
    input.sessionArgv.map(arg => arg === 'USDC' ? 'other' : arg),
    input.sessionArgv.map(arg => arg === '1h' ? '0h' : arg),
  ]) {
    assert.throws(() => rehearse({ ...input, sessionArgv: args }), error => {
      assert.doesNotMatch(error.message, /Weather|private-fixture|fixture-value/);
      return true;
    });
  }
});
