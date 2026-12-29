#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { rehearse } from './rehearsal.mjs';
import { PlanError } from './session.mjs';

const usage = 'Usage: node src/cli.mjs <plan.json | -> [--json]';

function readPlan(file) {
  let input;
  try {
    input = readFileSync(file === '-' ? 0 : file);
  } catch {
    throw new PlanError('Could not read plan');
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(input);
    return JSON.parse(text, (_key, value, context) => {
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
      const gap = scenario.shortfall;
      lines.push('  Full schedule shortfall: ' + gap.perTransaction + ' USDC per transaction, ' +
        gap.total + ' USDC total, ' + gap.ttlSeconds + 's lifetime');
      if (scenario.unrepresentableLimits.length) {
        lines.push('  Required limits exceed the plan format: ' + scenario.unrepresentableLimits.join(', '));
      }
    } else {
      lines.push('  Maximum extra start delay: ' + scenario.maxStartDelaySeconds + 's');
    }
  }
  if (retryBudget) {
    lines.push('After baseline: ' + retryBudget.headroom + ' USDC available. Budget covers any ' +
      retryBudget.guaranteedCount + ' of ' + retryBudget.inWindow + ' in-window retries. ' +
      retryBudget.expired + ' outside the session.');
    const policy = retryBudget.reserveFirst;
    if (policy.skipped.length) {
      lines.push('Reserve first attempts: keep ' + policy.acceptedCount + ' of ' +
        retryBudget.inWindow + ' in-window retries, leaving ' + policy.remaining + ' USDC.');
      for (const skip of policy.skipped) {
        lines.push('  Skip ' + skip.id + ' #' + skip.attempt + ' at +' + skip.atSeconds +
          's (short by ' + skip.shortfall + ' USDC).');
      }
    }
    const change = policy.nextBudgetChange;
    if (change && change.acceptedCount < policy.acceptedCount) {
      lines.push('Budget warning: adding ' + change.increase +
        ' USDC reduces retries kept in time order from ' + policy.acceptedCount +
        ' to ' + change.acceptedCount + '.');
    }
    const breach = retryBudget.firstReserveBreach;
    if (breach) {
      lines.push('Original schedule: Retry ' + breach.id + ' #' + breach.attempt + ' at +' + breach.atSeconds +
        's leaves later first attempts short by ' + breach.deficit + ' USDC.');
    }
    if (retryBudget.maxAffordableCount > retryBudget.guaranteedCount) {
      lines.push('Cheapest combination fits ' + retryBudget.maxAffordableCount +
        ' in-window ' + (retryBudget.maxAffordableCount === 1 ? 'retry' : 'retries') + ' (best case only).');
    }
    if (retryBudget.nextGuaranteeRepresentable === false) {
      lines.push('Next retry guarantee exceeds the --max-total-amount format limit.');
    } else if (retryBudget.nextGuaranteeShortfall !== null) {
      lines.push('One more guaranteed in-window retry requires ' +
        retryBudget.nextGuaranteeShortfall + ' USDC more in total budget.');
    }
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
