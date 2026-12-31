'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const q = require('../js/index.js');
const scanner = require('../js/scanner.js');

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

test('taker fee matches the published Polymarket fee table', () => {
  near(q.polymarketTakerFee(100, 0.5, 0.05), 1.25);
  near(q.polymarketTakerFee(100, 0.1, 0.05), 0.45);
  near(q.polymarketTakerFee(100, 0.9, 0.01), 0.09);
});

test('effective buy price adds fee, slippage and flat fee', () => {
  near(q.effectiveBuyPrice(0.5, { feeRate: 0.05 }), 0.5125);
  near(q.effectiveBuyPrice(0.5, { slippage: 0.01 }), 0.51);
  near(q.effectiveBuyPrice(0.5, { flatFeePct: 2 }), 0.51);
  assert.throws(() => q.effectiveBuyPrice(1), RangeError);
  assert.throws(() => q.effectiveBuyPrice(0), RangeError);
});

test('overround and proportional margin removal', () => {
  near(q.overround([0.5, 0.3, 0.25]), 0.05);
  near(q.overround([0.48, 0.49]), -0.03);
  const p = q.removeMarginProportional([0.5, 0.3, 0.25]);
  near(p[0], 0.5 / 1.05);
  near(p.reduce((a, b) => a + b, 0), 1);
});

test('Shin removal matches reference values', () => {
  const r = q.removeMarginShin([1 / 2.6, 1 / 2.4, 1 / 4.3]);
  [0.37299406, 0.40477941, 0.22222653].forEach((want, i) => near(r.probabilities[i], want, 1e-7));
  const two = q.removeMarginShin([0.55, 0.5]);
  near(two.probabilities[0] + two.probabilities[1], 1);
  assert.ok(two.z > 0);
  assert.ok(two.probabilities[0] > q.removeMarginProportional([0.55, 0.5])[0]);
});

test('binary Kelly known value and fractional Kelly', () => {
  const r = q.kellyBinary({ price: 0.5, probability: 0.6, bankroll: 1000 });
  near(r.fullKelly, 0.2);
  near(r.stake, 200);
  near(r.shares, 400);
  near(q.kellyBinary({ price: 0.5, probability: 0.6, bankroll: 1000, fraction: 0.25 }).stake, 50);
  assert.equal(q.kellyBinary({ price: 0.5, probability: 0.4 }).stake, 0);
  assert.ok(q.kellyBinary({ price: 0.5, probability: 0.6, feeRate: 0.05 }).fullKelly < 0.2);
});

test('multi-outcome Kelly reduces to binary Kelly', () => {
  const r = q.kellyMulti({ prices: [0.5, 0.5], probabilities: [0.6, 0.4] });
  near(r.legs[0].fullKelly, 0.2, 1e-6);
  near(r.legs[1].fullKelly, 0, 1e-6);
});

test('multi-outcome Kelly known case and fractional scaling', () => {
  const r = q.kellyMulti({ prices: [0.4, 0.35, 0.3], probabilities: [0.5, 0.3, 0.2] });
  [0.18, 0.02, 0].forEach((want, i) => near(r.legs[i].fullKelly, want, 1e-5));
  const half = q.kellyMulti({ prices: [0.5, 0.5], probabilities: [0.6, 0.4], bankroll: 1000, fraction: 0.5 });
  near(half.legs[0].stake, 100, 1e-4);
});

test('multi-outcome Kelly buys every outcome when prices sum below 1', () => {
  const prices = [0.45, 0.27, 0.18];
  const r = q.kellyMulti({ prices, probabilities: [0.5, 0.3, 0.2] });
  const f = r.legs.map((l) => l.fullKelly);
  near(f.reduce((a, b) => a + b, 0), 1, 1e-5);
  prices.forEach((p, i) => near(f[i], p / 0.9, 1e-4));
});

test('multi-outcome Kelly validates inputs', () => {
  assert.throws(() => q.kellyMulti({ prices: [0.5, 0.4], probabilities: [0.5, 0.6] }), RangeError);
  assert.throws(() => q.kellyMulti({ prices: [0.5, 0.5], probabilities: [0.5] }), RangeError);
});

test('binary arbitrage', () => {
  const r = q.binaryArbitrage({ yesAsk: 0.47, noAsk: 0.5, stake: 97 });
  assert.equal(r.isArbitrage, true);
  near(r.pairCost, 0.97);
  near(r.pairs, 100);
  near(r.netProfit, 3);
  assert.equal(q.binaryArbitrage({ yesAsk: 0.49, noAsk: 0.5, feeRate: 0.05 }).isArbitrage, false);
  assert.equal(q.binaryArbitrage({ yesAsk: 0.495, noAsk: 0.5, slippage: 0.01 }).isArbitrage, false);
  const s = q.binaryArbitrage({ yesAsk: 0.5, noAsk: 0.5, yesBid: 0.52, noBid: 0.51 });
  assert.equal(s.isSellArbitrage, true);
  near(s.effectiveSellProceeds, 1.03);
});

test('multi-outcome arbitrage', () => {
  const r = q.multiOutcomeArbitrage({ yesAsks: [0.3, 0.3, 0.35], stake: 95 });
  assert.equal(r.buyAllYesArbitrage, true);
  near(r.sumYesAsks, 0.95);
  near(r.buyAllYesProfit, 5);
  const no = q.multiOutcomeArbitrage({ yesAsks: [0.34, 0.34, 0.34], noAsks: [0.66, 0.66, 0.66] });
  assert.equal(no.buyAllNoArbitrage, true);
  near(no.buyAllNoRoi, 2 / 1.98 - 1);
  const sell = q.multiOutcomeArbitrage({ yesAsks: [0.4, 0.4, 0.3], yesBids: [0.38, 0.36, 0.29] });
  assert.equal(sell.sellAllYesArbitrage, true);
  near(sell.sumYesBids, 1.03);
});

test('certainty yield', () => {
  const r = q.certaintyYield({ entryPrice: 0.97, daysToResolution: 3 });
  near(r.netReturn, 0.03 / 0.97);
  near(r.simpleApr, ((0.03 / 0.97) * 365) / 3);
  near(r.compoundApy, Math.pow(1 / 0.97, 365 / 3) - 1);
  near(r.breakEvenWinRate, 0.97);
  assert.ok(q.certaintyYield({ entryPrice: 0.97, daysToResolution: 3, feeRate: 0.01 }).simpleApr < r.simpleApr);
  assert.throws(() => q.certaintyYield({ entryPrice: 0.97, daysToResolution: 0 }), RangeError);
});

test('expected value and break-even', () => {
  const r = q.expectedValue({ price: 0.5, probability: 0.55, shares: 100 });
  near(r.ev, 5);
  near(r.evPerDollar, 0.1);
  near(q.breakEvenWinRate({ price: 0.5 }), 0.5);
  near(q.breakEvenWinRate({ price: 0.5, feeRate: 0.05 }), 0.5125);
});

test('Brier score, log loss and calibration', () => {
  near(q.brierScore([0.8, 0.3, 0.5], [1, 0, 1]), (0.04 + 0.09 + 0.25) / 3);
  near(q.logLoss([0.5, 0.5], [1, 0]), Math.log(2));
  assert.ok(Number.isFinite(q.logLoss([1, 0], [0, 1])));
  const rows = q.calibrationTable([0.05, 0.15, 0.85, 0.95], [0, 0, 1, 1], 10);
  assert.equal(rows.length, 10);
  assert.equal(rows[8].count, 1);
  assert.throws(() => q.brierScore([0.5], [2]), RangeError);
  assert.throws(() => q.brierScore([0.5, 0.2], [1]), RangeError);
});

// Scanner with fixture data (no network)
const NOW = new Date('2026-12-24T00:00:00Z');
function market(question, bid, ask, end, extra = {}) {
  return Object.assign({
    question, bestBid: bid, bestAsk: ask, endDate: end, active: true, closed: false, acceptingOrders: true,
    liquidity: '5000', outcomes: '["Yes", "No"]', slug: 'x', feesEnabled: true, feeSchedule: { rate: 0.01, exponent: 1 },
  }, extra);
}
const EVENTS = [
  { title: 'Binary', slug: 'binary', negRisk: false, markets: [
    market('Near certain yes', 0.965, 0.97, '2026-12-27T00:00:00Z'),
    market('Near certain no', 0.02, 0.025, '2026-12-26T00:00:00Z'),
    market('Coin flip', 0.49, 0.51, '2026-12-26T00:00:00Z'),
    market('Too far out', 0.965, 0.97, '2027-03-01T00:00:00Z'),
    market('Illiquid', 0.965, 0.97, '2026-12-26T00:00:00Z', { liquidity: '10' }),
    market('Already ended', 0.965, 0.97, '2026-12-20T00:00:00Z'),
  ] },
  { title: 'Gap event', slug: 'gap', negRisk: true, markets: [
    market('A', 0.29, 0.3, '2026-12-30T00:00:00Z'),
    market('B', 0.29, 0.3, '2026-12-30T00:00:00Z'),
    market('C', 0.33, 0.35, '2026-12-30T00:00:00Z'),
  ] },
  { title: 'Placeholder event', slug: 'ph', negRisk: true, markets: [
    market('A', 0.29, 0.3, '2026-12-30T00:00:00Z'),
    market('B', 0.29, 0.3, '2026-12-30T00:00:00Z'),
    market('Person C', 0, 0.01, '2026-12-30T00:00:00Z', { active: false }),
  ] },
  { title: 'Fair event', slug: 'fair', negRisk: true, markets: [
    market('A', 0.39, 0.4, '2026-12-30T00:00:00Z'),
    market('B', 0.34, 0.35, '2026-12-30T00:00:00Z'),
    market('C', 0.26, 0.27, '2026-12-30T00:00:00Z'),
    market('Old loser', null, null, '2026-12-30T00:00:00Z', { closed: true }),
  ] },
];

test('scanner certainty filters and values', () => {
  const rows = scanner.certaintyCandidates(EVENTS, { now: NOW });
  assert.deepEqual(rows.map((r) => `${r.question}|${r.side}`).sort(), ['Near certain no|No', 'Near certain yes|Yes']);
  const yes = rows.find((r) => r.side === 'Yes');
  near(yes.daysToEnd, 3);
  const eff = 0.97 + 0.01 * 0.97 * 0.03;
  near(yes.effectivePrice, eff, 1e-5);
  near(yes.simpleApr, ((1 - eff) / eff) * 365 / 3, 1e-6);
  near(rows.find((r) => r.side === 'No').ask, 0.98);
});

test('scanner mispricing flags gaps and skips placeholder events', () => {
  const rows = scanner.mispricingCandidates(EVENTS);
  const titles = rows.map((r) => r.event);
  assert.ok(titles.includes('Gap event'));
  assert.ok(!titles.includes('Placeholder event'));
  assert.equal(rows[0].event, 'Gap event');
  assert.equal(rows.find((r) => r.event === 'Gap event').buyAllYesArbitrage, true);
  const fair = rows.find((r) => r.event === 'Fair event');
  assert.equal(fair.outcomes, 3);
  assert.equal(fair.buyAllYesArbitrage, false);
});

test('CLI runs every command', async () => {
  const { execFileSync } = require('node:child_process');
  const run = (...args) => execFileSync(process.execPath, ['js/cli.js', ...args, '--json'], { encoding: 'utf8' });
  const k = JSON.parse(run('kelly', '--price', '0.5', '--prob', '0.6', '--bankroll', '1000'));
  near(k.stake, 200);
  for (const args of [
    ['kelly-multi', '--prices', '0.40,0.35,0.30', '--probs', '0.5,0.3,0.2'],
    ['margin', '--prices', '0.5,0.3,0.25'],
    ['arb', '--yes-ask', '0.47', '--no-ask', '0.50'],
    ['dutch', '--yes-asks', '0.3,0.3,0.35'],
    ['certainty', '--price', '0.97', '--days', '3'],
    ['ev', '--price', '0.5', '--prob', '0.55'],
    ['score', '--predictions', '0.8,0.3', '--outcomes', '1,0'],
  ]) JSON.parse(run(...args));
});

test('CLI scan --json emits newline-terminated valid JSON', () => {
  const { execFileSync } = require('node:child_process');
  const stub = `
    const scanner = require('./js/scanner.js');
    const cli = require('./js/cli.js');
    scanner.fetchEvents = async () => JSON.parse(process.env.PMQ_EVENTS);
    cli.main(process.argv.slice(1)).then((code) => { process.exitCode = code; });
  `;
  const runScan = (...args) => execFileSync(process.execPath, ['-e', stub, 'scan', ...args, '--json'], {
    encoding: 'utf8',
    env: { ...process.env, PMQ_EVENTS: JSON.stringify(EVENTS) },
  });

  const bothOut = runScan();
  assert.ok(bothOut.endsWith('\n'));
  const both = JSON.parse(bothOut);
  assert.equal(both.eventsFetched, EVENTS.length);
  assert.ok(Array.isArray(both.certainty));
  assert.ok(Array.isArray(both.mispricing));
  assert.equal(both.mispricing[0].event, 'Gap event');
  assert.equal(both.mispricing[0].buyAllYesArbitrage, true);

  const certOut = runScan('--mode', 'certainty');
  assert.ok(certOut.endsWith('\n'));
  const cert = JSON.parse(certOut);
  assert.equal(cert.eventsFetched, EVENTS.length);
  assert.ok(Array.isArray(cert.certainty));
  assert.equal('mispricing' in cert, false);

  const mispOut = runScan('--mode', 'mispricing');
  assert.ok(mispOut.endsWith('\n'));
  const misp = JSON.parse(mispOut);
  assert.equal(misp.eventsFetched, EVENTS.length);
  assert.ok(Array.isArray(misp.mispricing));
  assert.equal('certainty' in misp, false);
});
