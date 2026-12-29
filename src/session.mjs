// Parse an argv vector as data. Never invoke a shell or the Passport CLI.
const flags = new Set([
  '--task-summary', '--max-amount-per-tx', '--max-total-amount',
  '--ttl', '--assets', '--payment-approach', '--output',
]);

export class PlanError extends Error {}

// Session money flags accept 30 whole digits and six fractional digits.
export const maxSessionUnits = 10n ** 36n - 1n;

export function units(value, field) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,29})(?:\.\d{1,6})?$/.test(value)) {
    throw new PlanError(field + ' requires a positive decimal string with up to six fractional digits');
  }
  const [whole, fraction = ''] = value.split('.');
  const amount = BigInt(whole + fraction.padEnd(6, '0'));
  if (amount === 0n) throw new PlanError(field + ' must be positive');
  return amount;
}

export function decimal(amount) {
  const digits = amount.toString().padStart(7, '0');
  const fraction = digits.slice(-6).replace(/0+$/, '');
  return digits.slice(0, -6) + (fraction ? '.' + fraction : '');
}

export function parseSession(argv) {
  if (!Array.isArray(argv) || argv[0] !== 'kpass' ||
      !['session', 'agent:session'].includes(argv[1]) || argv[2] !== 'create') {
    throw new PlanError('sessionArgv must start with kpass session create or kpass agent:session create');
  }
  const values = new Map();
  for (let i = 3; i < argv.length; i += 2) {
    const key = argv[i];
    const value = argv[i + 1];
    if (!flags.has(key)) throw new PlanError('Unsupported session option at argument ' + (i + 1));
    if (values.has(key)) throw new PlanError('Duplicate session option ' + key);
    if (typeof value !== 'string' || !value.trim() || value.startsWith('--')) {
      throw new PlanError('Expected one value for ' + key);
    }
    values.set(key, value);
  }

  if (values.get('--assets') !== 'USDC') throw new PlanError('Only --assets USDC is supported');
  if ((values.get('--payment-approach') ?? 'x402_http') !== 'x402_http') {
    throw new PlanError('Only the x402_http payment approach is supported');
  }
  if (values.has('--output') && values.get('--output') !== 'json') {
    throw new PlanError('Only --output json is supported');
  }
  const ttl = /^([1-9]\d*)([smh])$/.exec(values.get('--ttl') ?? '');
  if (!ttl) throw new PlanError('Expected a positive --ttl such as 30m or 2h');
  const ttlSeconds = Number(ttl[1]) * { s: 1, m: 60, h: 3600 }[ttl[2]];
  if (!Number.isSafeInteger(ttlSeconds)) throw new PlanError('Session lifetime exceeds safe seconds');

  return {
    perTransaction: units(values.get('--max-amount-per-tx'), '--max-amount-per-tx'),
    total: units(values.get('--max-total-amount'), '--max-total-amount'),
    ttlSeconds,
  };
}
