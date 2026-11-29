import test from "node:test";
import assert from "node:assert/strict";

import {
  countdownToNextDaily,
  dailyDate,
  dailyNumber,
  dailyParts,
  nextDailyReset,
  previousDate,
} from "../public/js/time.js";

const iso = (ms) => new Date(ms).toISOString();

test("the daily date follows Eastern time, not UTC", () => {
  // Midnight Eastern is 05:00 UTC under EST and 04:00 UTC under EDT.
  assert.equal(dailyDate(Date.parse("2026-11-30T04:59:00Z")), "2026-11-29");
  assert.equal(dailyDate(Date.parse("2026-11-30T05:00:00Z")), "2026-11-30");
  assert.equal(dailyDate(Date.parse("2026-07-04T03:59:00Z")), "2026-07-03");
  assert.equal(dailyDate(Date.parse("2026-07-04T04:00:00Z")), "2026-07-04");
});

test("the next reset is Eastern midnight on both sides of DST", () => {
  // EST: midnight is 05:00 UTC. EDT: 04:00 UTC.
  assert.equal(iso(nextDailyReset(Date.parse("2026-11-30T12:00:00Z"))), "2026-12-01T05:00:00.000Z");
  assert.equal(iso(nextDailyReset(Date.parse("2026-07-04T12:00:00Z"))), "2026-07-05T04:00:00.000Z");
  // Spring forward: the night before is still EST, the night after is EDT.
  assert.equal(iso(nextDailyReset(Date.parse("2026-03-07T12:00:00Z"))), "2026-03-08T05:00:00.000Z");
  assert.equal(iso(nextDailyReset(Date.parse("2026-03-08T12:00:00Z"))), "2026-03-09T04:00:00.000Z");
  // Fall back: the night before is EDT, the night after is EST.
  assert.equal(iso(nextDailyReset(Date.parse("2026-10-31T12:00:00Z"))), "2026-11-01T04:00:00.000Z");
  assert.equal(iso(nextDailyReset(Date.parse("2026-11-01T12:00:00Z"))), "2026-11-02T05:00:00.000Z");
});

test("the reset instant really is 00:00 Eastern", () => {
  for (const value of [
    "2026-01-15T12:00:00Z",
    "2026-03-08T12:00:00Z",
    "2026-06-15T12:00:00Z",
    "2026-11-01T12:00:00Z",
  ]) {
    const at = Date.parse(value);
    const parts = dailyParts(nextDailyReset(at));
    assert.equal(parts.hour, 0);
    assert.equal(parts.minute, 0);
    assert.equal(previousDate(parts.date), dailyDate(at), "the reset moves to the next Eastern day");
  }
});

test("the countdown ends at the Eastern reset", () => {
  // 22:30 EST on Nov 29 is 1.5 hours before midnight.
  assert.equal(countdownToNextDaily(Date.parse("2026-11-30T03:30:00Z")), "01:30");
  // 23:30 EDT on Jul 4 is 30 minutes before midnight.
  assert.equal(countdownToNextDaily(Date.parse("2026-07-05T03:30:00Z")), "00:30");
  // Right after a reset the next one is a full day away.
  assert.equal(countdownToNextDaily(Date.parse("2026-11-30T05:00:00Z")), "24:00");
});

test("daily numbers stay consecutive across DST", () => {
  // A calendar difference, not an elapsed-time difference: DST cannot skip or
  // repeat a daily number.
  assert.equal(dailyNumber("2026-03-08") - dailyNumber("2026-03-07"), 1);
  assert.equal(dailyNumber("2026-03-09") - dailyNumber("2026-03-08"), 1);
  assert.equal(dailyNumber("2026-11-01") - dailyNumber("2026-10-31"), 1);
  assert.equal(dailyNumber("2026-01-01"), 1);
});

test("previousDate is calendar arithmetic, not an instant", () => {
  assert.equal(previousDate("2026-03-09"), "2026-03-08");
  assert.equal(previousDate("2026-03-01"), "2026-02-28");
  assert.equal(previousDate("2028-03-01"), "2028-02-29");
});
