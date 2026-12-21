import assert from "node:assert/strict";
import { test } from "node:test";
import { assertWallClockBound, hostLoad, MAX_LOAD_RATIO, timingAssertionAllowed, wallClockBound } from "./load-bound.js";

test("an idle host keeps the strict bound", () => {
  const idle = hostLoad({ oneMinute: 2.5, cpuCount: 10 });
  assert.equal(idle.ratio, 0.25);
  assert.equal(wallClockBound(3000, idle), 3000);
  assert.deepEqual(timingAssertionAllowed(idle), { allowed: true, reason: "" });
});

test("load at the CPU count leaves the bound alone and load above it scales by the whole ratio", () => {
  assert.equal(wallClockBound(5000, hostLoad({ oneMinute: 10, cpuCount: 10 })), 5000);
  assert.equal(wallClockBound(5000, hostLoad({ oneMinute: 30, cpuCount: 10 })), 15_000);
  // A fractional ratio rounds up, so the scaled budget never lands below the strict one.
  assert.equal(wallClockBound(5000, hostLoad({ oneMinute: 32, cpuCount: 10 })), 20_000);
});

test("the load ratio is the one-minute average over the usable CPUs", () => {
  assert.deepEqual(hostLoad({ oneMinute: 559, cpuCount: 8 }), { oneMinute: 559, cpuCount: 8, ratio: 69.88 });
  assert.deepEqual(hostLoad({ oneMinute: 0, cpuCount: 1 }), { oneMinute: 0, cpuCount: 1, ratio: 0 });
});

test("the limit is inclusive and extreme load yields the skip predicate with the measured load", () => {
  assert.equal(timingAssertionAllowed(hostLoad({ oneMinute: MAX_LOAD_RATIO, cpuCount: 1 })).allowed, true);
  const extreme = hostLoad({ oneMinute: 559, cpuCount: 8 });
  const verdict = timingAssertionAllowed(extreme);
  assert.equal(verdict.allowed, false);
  assert.match(verdict.reason, /load average 559 over 8 CPUs \(ratio 69\.88\)/);
  assert.match(verdict.reason, new RegExp(`${MAX_LOAD_RATIO}x limit`));
});

test("the FIFO <3s assertion scales on a loaded host and skips at extreme load instead of failing", () => {
  const loaded = hostLoad({ oneMinute: 40, cpuCount: 8 });
  assert.equal(wallClockBound(3000, loaded), 15_000);
  assert.doesNotThrow(() => assertWallClockBound(9000, 3000, "the FIFO read returns without blocking", loaded));

  const extreme = hostLoad({ oneMinute: 559, cpuCount: 8 });
  assert.equal(timingAssertionAllowed(extreme).allowed, false);
  // The scaled budget at that ratio is meaningless, which is why the test skips instead of asserting.
  assert.ok(wallClockBound(3000, extreme) > 60_000);
});

test("a failed bound names the elapsed time, the budget, and the load that set it", () => {
  const idle = hostLoad({ oneMinute: 1, cpuCount: 8 });
  assert.throws(
    () => assertWallClockBound(4000, 3000, "the FIFO read returns without blocking", idle),
    /the FIFO read returns without blocking: took 4000 ms, budget 3000 ms \(3000 ms base at load average 1 over 8 CPUs\)/,
  );
});

test("without an injected sample the helper reads the real host", () => {
  const real = hostLoad();
  assert.ok(real.cpuCount >= 1);
  assert.ok(real.oneMinute >= 0);
  assert.ok(wallClockBound(1000, real) >= 1000);
});
