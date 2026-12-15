// Unit tests for the analytics core. Run: node --test test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { realizable, maxSpotForHaircut, scorePool, payoutGrade, classify, median } from './server.js';

test('realizable: tiny payout in deep pool keeps ~all value', () => {
  const r = realizable(100, 1_000_000);
  assert.ok(r.haircutPct < 0.1, `haircut ${r.haircutPct}`);
  assert.ok(r.realizableUsd > 99.9);
});
test('realizable: payout equal to half the reserve loses ~50%', () => {
  const r = realizable(50_000, 100_000); // x = half reserve -> got = half/2
  assert.ok(Math.abs(r.haircutPct - 50) < 0.01);
});
test('realizable: unknown reserve is honest null, never guessed', () => {
  assert.equal(realizable(100, null).realizableUsd, null);
  assert.equal(realizable(0, 1000), null);
});
test('maxSpotForHaircut inverts realizable', () => {
  const max = maxSpotForHaircut(200_000, 5);
  const r = realizable(max, 200_000);
  assert.ok(Math.abs(r.haircutPct - 5) < 0.01, `haircut ${r.haircutPct}`);
});
test('scorePool: deep+active small-cap beats thin dead pool on tail, lower risk', () => {
  const good = scorePool({ reserveUsd: 500_000, volume24h: 2_000_000, mcapUsd: 5_000_000, change1h: 2, change6h: 5, change24h: 20, ageHours: 24 * 30, buyPressure: 0.55 });
  const bad = scorePool({ reserveUsd: 2_000, volume24h: 500, mcapUsd: 5_000_000, change1h: -30, change6h: -60, change24h: -90, ageHours: 3, buyPressure: 0.3 });
  assert.ok(good.tailScore > bad.tailScore);
  assert.ok(good.scores.risk < bad.scores.risk);
  assert.ok(bad.flags.length >= 3);
});
test('payoutGrade ladder', () => {
  assert.equal(payoutGrade(0.5, 500_000).grade, 'A');
  assert.equal(payoutGrade(1.5, 50_000).grade, 'B');
  assert.equal(payoutGrade(3, 50_000).grade, 'C');
  assert.equal(payoutGrade(10, 50_000).grade, 'D');
  assert.equal(payoutGrade(40, 50_000).grade, 'F');
  assert.equal(payoutGrade(null, null).grade, '?');
});
test('classify + median', () => {
  assert.equal(classify(5_000_000, 'x'.repeat(40)), 'long-tail');
  assert.equal(classify(null, 'x'.repeat(40)), 'long-tail');
  assert.equal(median([1, 3, 2]), 2);
  assert.equal(median([null, 4, 6]), 5);
  assert.equal(median([]), null);
});
