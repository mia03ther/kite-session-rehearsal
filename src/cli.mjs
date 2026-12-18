#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { rehearse } from './rehearsal.mjs';
import { PlanError } from './session.mjs';

const usage = 'Usage: node src/cli.mjs <plan.json | -> [--json]';

// In valid JSON every colon outside a string separates one key from its value.
// JSON.parse keeps only the last value for each decoded key, so a duplicate
// (including one spelled with Unicode escapes) reduces the parsed field count.
function countSourceFields(text) {
  let count = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    if (inString && text[i] === '\\') i++;
    else if (text[i] === '"') inString = !inString;
    else if (!inString && text[i] === ':') count++;
  }
  return count;
}

function readPlan(file) {
  let input;
  try {
    input = readFileSync(file === '-' ? 0 : file);
  } catch {
    throw new PlanError('Could not read plan');
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(input);
    let fields = 0;
    const plan = JSON.parse(text, (_key, value, context) => {
      if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
        fields += Object.keys(value).length;
      }
      // Only seconds are numeric in this format. A fractional token can round
      // to an integer during parsing and move an attempt across the TTL.
      if (typeof value === 'number') {
        if (!context?.source) throw new PlanError('Reading a plan requires Node.js 22 or later');
        if (!/^(0|[1-9]\d*)$/.test(context.source)) {
          throw new PlanError('Use unsigned integer seconds and quoted decimal amounts');
        }
      }
      return value;
    });
    if (fields !== countSourceFields(text)) throw new PlanError('Duplicate JSON field in plan');
    return plan;
  } catch (error) {
    if (error instanceof PlanError) throw error;
    throw new PlanError('Expected a UTF-8 JSON plan');
  }
}

function summary(report) {
  const { limits, baseline, withRetries, retryBudget } = report;
  const lines = [
    'Kite Passport | offline x402 session rehearsal',
    'USDC limits: ' + limits.perTransaction + ' per transaction, ' + limits.total +
      ' total, expires at +' + limits.ttlSeconds + 's',
  ];
  for (const [label, scenario] of [['Baseline', baseline], ['With retries', withRetries]]) {
    const block = scenario.firstBlock;
    lines.push(label + ' | ' + (block ? 'BLOCKED' : 'FITS') + ' | ' + scenario.attempts +
      ' attempts, ' + scenario.totalDemand + ' USDC requested');
    if (block) {
      lines.push('  First block: ' + block.id + ' #' + block.attempt + ' at +' + block.atSeconds +
        's (' + block.reason + '), requested ' + block.amount + ', remaining ' + block.remainingBefore);
    }
  }
  if (retryBudget) {
    lines.push('After baseline: ' + retryBudget.headroom + ' USDC available. Budget covers any ' +
      retryBudget.guaranteedCount + ' of ' + retryBudget.inWindow + ' in-window retries. ' +
      retryBudget.expired + ' outside the session.');
  }
  return lines.join('\n');
}

function main(args) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
    console.log(usage);
    return;
  }
  const [file, option] = args;
  if (!file || (file !== '-' && file.startsWith('-')) ||
      args.length > 2 || (option !== undefined && option !== '--json')) {
    throw new PlanError(usage);
  }
  const report = rehearse(readPlan(file));
  console.log(option ? JSON.stringify(report, null, 2) : summary(report));
  if (!report.withRetries.fits) process.exitCode = 1;
}

try {
  main(process.argv.slice(2));
} catch (error) {
  if (!(error instanceof PlanError)) throw error;
  console.error(error.message);
  process.exitCode = 2;
}
