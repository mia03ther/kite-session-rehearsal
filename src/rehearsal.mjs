import { decimal, maxSessionUnits, parseSession, PlanError, units } from './session.mjs';

function checkFields(object, allowed, field) {
  if (!object || typeof object !== 'object' || Array.isArray(object) ||
      Object.keys(object).some(key => !allowed.includes(key))) {
    throw new PlanError('Invalid or unknown fields in ' + field);
  }
}

function schedule(calls) {
  if (!Array.isArray(calls) || !calls.length) throw new PlanError('Provide at least one call');
  const ids = new Set();
  const events = [];
  for (const [index, call] of calls.entries()) {
    const field = 'calls[' + index + ']';
    checkFields(call, ['id', 'atSeconds', 'amount', 'retryOffsetsSeconds'], field);
    const { id, atSeconds, retryOffsetsSeconds = [] } = call;
    if (typeof id !== 'string' || !/^[\w.-]{1,80}$/.test(id) || ids.has(id)) {
      throw new PlanError(field + '.id must be a unique short label using letters, digits, dot, dash or underscore');
    }
    ids.add(id);
    if (!Number.isSafeInteger(atSeconds) || atSeconds < 0 || !Array.isArray(retryOffsetsSeconds)) {
      throw new PlanError(field + ' needs a nonnegative integer start and an optional array of retry offsets');
    }
    const amount = units(call.amount, field + '.amount');
    events.push({ id, attempt: 1, atSeconds, amount });
    let previous = 0;
    for (const [retry, offset] of retryOffsetsSeconds.entries()) {
      if (!Number.isSafeInteger(offset) || offset <= previous || !Number.isSafeInteger(atSeconds + offset)) {
        throw new PlanError(field + ' requires increasing positive retry offsets within safe integer seconds');
      }
      events.push({ id, attempt: retry + 2, atSeconds: atSeconds + offset, amount });
      previous = offset;
    }
  }
  // Stable sorting preserves the original call order for simultaneous attempts.
  return events.sort((a, b) => a.atSeconds - b.atSeconds);
}

function evaluate(events, limits) {
  let demand = 0n;
  let largest = 0n;
  let firstBlock = null;
  for (const { id, attempt, atSeconds, amount } of events) {
    if (amount > largest) largest = amount;
    if (!firstBlock) {
      let reason;
      if (atSeconds >= limits.ttlSeconds) reason = 'expired';
      else if (amount > limits.perTransaction) reason = 'per-transaction';
      else if (demand + amount > limits.total) reason = 'total';
      if (reason) {
        firstBlock = {
          id, attempt, atSeconds, reason, amount: decimal(amount),
          remainingBefore: decimal(limits.total - demand),
        };
      }
    }
    // Demand includes every planned attempt, even after the first blocked one.
    demand += amount;
  }
  // Events are chronological. Subtract before adding one to stay within safe
  // integers even when the last attempt is at Number.MAX_SAFE_INTEGER.
  const shortfall = {
    perTransaction: decimal(largest > limits.perTransaction ? largest - limits.perTransaction : 0n),
    total: decimal(demand > limits.total ? demand - limits.total : 0n),
    ttlSeconds: Math.max(0, events.at(-1).atSeconds - limits.ttlSeconds + 1),
  };
  // An exact gap can still require a limit outside the plan format.
  const unrepresentableLimits = [];
  if (demand > maxSessionUnits) unrepresentableLimits.push('--max-total-amount');
  if (events.at(-1).atSeconds === Number.MAX_SAFE_INTEGER) unrepresentableLimits.push('--ttl');
  return {
    fits: !firstBlock, attempts: events.length, totalDemand: decimal(demand),
    firstBlock, shortfall, unrepresentableLimits,
    // Shifting every attempt equally preserves order and prices. Expiry is exclusive.
    maxStartDelaySeconds: firstBlock ? null : limits.ttlSeconds - 1 - events.at(-1).atSeconds,
  };
}

function retryBudget(events, limits) {
  let spare = limits.total;
  let expired = 0;
  const prices = [];
  for (const event of events) {
    if (event.attempt === 1) spare -= event.amount;
    else if (event.atSeconds >= limits.ttlSeconds) expired++;
    else prices.push(event.amount);
  }
  const headroom = decimal(spare);
  // Simulate a separate policy. A skipped retry spends nothing, so a
  // cheaper retry from another call may still fit later in the window.
  let remaining = spare;
  const skipped = [];
  let nextIncrease = null;
  for (const { id, attempt, atSeconds, amount } of events) {
    if (atSeconds >= limits.ttlSeconds) break;
    if (attempt === 1) continue;
    if (amount <= remaining) remaining -= amount;
    else {
      const gap = amount - remaining;
      skipped.push({ id, attempt, atSeconds, shortfall: decimal(gap) });
      if (nextIncrease === null || gap < nextIncrease) nextIncrease = gap;
    }
  }
  // Until the smallest gap is reached every earlier decision is unchanged.
  // At that threshold a newly affordable retry can displace cheaper ones.
  let nextBudgetChange = null;
  if (nextIncrease !== null && limits.total + nextIncrease <= maxSessionUnits) {
    let funds = spare + nextIncrease;
    let acceptedCount = 0;
    for (const price of prices) {
      if (price > funds) continue;
      funds -= price;
      acceptedCount++;
    }
    nextBudgetChange = { increase: decimal(nextIncrease), acceptedCount };
  }
  const reserveFirst = {
    nextBudgetChange,
    acceptedCount: prices.length - skipped.length, remaining: decimal(remaining), skipped,
  };
  // Prices are still chronological. A retry that itself fails the total
  // check cannot consume money reserved for later first attempts.
  let firstReserveBreach = null;
  let available = spare;
  let balance = limits.total;
  for (const event of events) {
    if (event.atSeconds >= limits.ttlSeconds || event.amount > balance) break;
    balance -= event.amount;
    if (event.attempt === 1) continue;
    if (event.amount > available) {
      firstReserveBreach = {
        id: event.id, attempt: event.attempt, atSeconds: event.atSeconds,
        deficit: decimal(event.amount - available),
      };
      break;
    }
    available -= event.amount;
  }
  // If the k most expensive in-window retries fit, every k-retry subset fits.
  prices.sort((a, b) => a === b ? 0 : a > b ? -1 : 1);
  // The cheapest k retries minimize cost for a given count. Walk the same
  // sorted prices backwards without changing the chronological schedule.
  let cheapestCost = 0n;
  let maxAffordableCount = 0;
  for (let i = prices.length - 1; i >= 0; i--) {
    cheapestCost += prices[i];
    if (cheapestCost > spare) break;
    maxAffordableCount++;
  }
  let guaranteedCount = 0;
  for (const price of prices) {
    if (price > spare) break;
    spare -= price;
    guaranteedCount++;
  }
  // The first unaffordable prefix determines the next worst-case guarantee.
  const gap = guaranteedCount === prices.length ? null : prices[guaranteedCount] - spare;
  return {
    headroom, reserveFirst, firstReserveBreach, inWindow: prices.length, expired, guaranteedCount, maxAffordableCount,
    nextGuaranteeShortfall: gap === null ? null : decimal(gap),
    nextGuaranteeRepresentable: gap === null ? null : limits.total + gap <= maxSessionUnits,
  };
}

export function rehearse(plan) {
  checkFields(plan, ['sessionArgv', 'calls'], 'plan');
  const limits = parseSession(plan.sessionArgv);
  const events = schedule(plan.calls);
  const baseline = evaluate(events.filter(event => event.attempt === 1), limits);
  return {
    asset: 'USDC',
    limits: {
      perTransaction: decimal(limits.perTransaction),
      total: decimal(limits.total),
      ttlSeconds: limits.ttlSeconds,
    },
    baseline,
    withRetries: evaluate(events, limits),
    retryBudget: baseline.fits ? retryBudget(events, limits) : null,
  };
}
