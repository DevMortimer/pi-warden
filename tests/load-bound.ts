/**
 * Wall-clock budgets for behavioral tests, scaled by the host's load average.
 *
 * A fixed second-budget holds only on an idle host. When the machine is saturated (a remote worker falling back to
 * this Mac, another project's build, a daemon prewarm) the scheduler stretches every timer past it and fails behavior
 * the test never meant to measure. These helpers multiply the budget by the load ratio, and above `MAX_LOAD_RATIO`
 * let the test record the measured load and skip: at that point the assertion says nothing about the code.
 *
 * Every helper takes an injected `HostLoad` so the helper's own tests can pin a load instead of provoking a real one.
 */
import assert from "node:assert/strict";
import { availableParallelism, loadavg } from "node:os";

/** The host's one-minute load average relative to its usable CPU count. */
export type HostLoad = { oneMinute: number; cpuCount: number; ratio: number };

/** Above this ratio a timing assertion proves nothing: the scheduler, not the code under test, sets the clock. */
export const MAX_LOAD_RATIO = 8;

const round = (value: number): number => Math.round(value * 100) / 100;

/** Sample the host load, or the `sample` the helper tests inject in place of a real spike. */
export function hostLoad(sample: { oneMinute?: number; cpuCount?: number } = {}): HostLoad {
  const cpuCount = Math.max(1, Math.floor(sample.cpuCount ?? availableParallelism()));
  const oneMinute = sample.oneMinute ?? loadavg()[0] ?? 0;
  return { oneMinute: round(oneMinute), cpuCount, ratio: round(oneMinute / cpuCount) };
}

/** The same budget on a loaded host: an integer multiple of `baseMs`, unchanged while the load stays under the CPUs. */
export function wallClockBound(baseMs: number, load: HostLoad = hostLoad()): number {
  return baseMs * Math.max(1, Math.ceil(load.ratio));
}

/** Whether a timing assertion can say anything here; `reason` carries the measured load into the skipped test. */
export function timingAssertionAllowed(load: HostLoad = hostLoad()): { allowed: boolean; reason: string } {
  if (load.ratio <= MAX_LOAD_RATIO) return { allowed: true, reason: "" };
  return {
    allowed: false,
    reason:
      `timing assertion skipped: host load average ${load.oneMinute} over ${load.cpuCount} CPUs ` +
      `(ratio ${load.ratio}) is past the ${MAX_LOAD_RATIO}x limit`,
  };
}

/** Assert `elapsedMs` against `baseMs` scaled for load, and report both numbers and the load when it fails. */
export function assertWallClockBound(elapsedMs: number, baseMs: number, label: string, load: HostLoad = hostLoad()): void {
  const bound = wallClockBound(baseMs, load);
  assert.ok(
    elapsedMs < bound,
    `${label}: took ${Math.round(elapsedMs)} ms, budget ${bound} ms (${baseMs} ms base at load average ` +
      `${load.oneMinute} over ${load.cpuCount} CPUs)`,
  );
}
