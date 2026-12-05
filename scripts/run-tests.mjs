#!/usr/bin/env node
/**
 * Run the test suite with bounded file-level concurrency.
 *
 * Unbounded `node --test` spawns `availableParallelism() - 1` `tsx` workers at once; on high-core hosts that launches
 * enough nested `tsx` hook children and ONNX daemons simultaneously to push healthy tests past 3-15 s deadlines.
 *
 * Usage: node scripts/run-tests.mjs [node-test flags or test paths...]
 */
import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_MAX_CONCURRENCY = 4;
const DEFAULT_PRELOAD_ARGS = ["--import", "tsx", "--import", "./tests/setup-env.ts", "--test"];

/** Flags whose value can be passed as the next argv token instead of `--flag=value`. */
const VALUE_FLAGS = new Set([
  "--import",
  "--require",
  "-r",
  "--test-concurrency",
  "--test-coverage-branches",
  "--test-coverage-exclude",
  "--test-coverage-functions",
  "--test-coverage-include",
  "--test-coverage-lines",
  "--test-global-setup",
  "--test-isolation",
  "--test-name-pattern",
  "--test-random-seed",
  "--test-reporter",
  "--test-reporter-destination",
  "--test-rerun-failures",
  "--test-shard",
  "--test-skip-pattern",
  "--test-timeout",
  "--experimental-test-tag-filter",
]);

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Resolve worker concurrency from `PI_WARDEN_TEST_CONCURRENCY` (positive integer) or clamp the CPU default to 1..4 so
 * small CI hosts are not oversubscribed and high-core local machines avoid nested-`tsx` CPU contention.
 */
export function resolveTestConcurrency(cpuCount, envValue) {
  if (typeof envValue === "string") {
    const trimmed = envValue.trim();
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
    }
  }
  const cpus = Number.isFinite(cpuCount) ? Math.floor(cpuCount) : 1;
  return Math.max(1, Math.min(DEFAULT_MAX_CONCURRENCY, cpus - 1));
}

/** Return sorted `*.test.ts` file paths directly under `testsDir`. */
export function discoverTestFiles(testsDir) {
  if (!existsSync(testsDir)) return [];
  return readdirSync(testsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".test.ts"))
    .map((entry) => join(testsDir, entry.name))
    .sort();
}

function inspectArgv(argv) {
  let hasConcurrency = false;
  let hasTarget = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") {
      if (i + 1 < argv.length) hasTarget = true;
      break;
    }
    if (arg === "--test-concurrency" || arg.startsWith("--test-concurrency=")) {
      hasConcurrency = true;
    }
    if (arg.startsWith("-")) {
      if (!arg.includes("=") && VALUE_FLAGS.has(arg)) i += 1;
      continue;
    }
    hasTarget = true;
  }
  return { hasConcurrency, hasTarget };
}

/** Build `node` CLI args preserving required preloads, explicit concurrency overrides, and positional test targets. */
export function buildNodeTestArgs(argv, testFiles, concurrency) {
  const { hasConcurrency, hasTarget } = inspectArgv(argv);
  const args = [...DEFAULT_PRELOAD_ARGS];
  if (!hasConcurrency) args.push(`--test-concurrency=${concurrency}`);
  args.push(...argv);
  if (!hasTarget) args.push(...testFiles);
  return args;
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const argv = process.argv.slice(2);
  const concurrency = resolveTestConcurrency(availableParallelism(), process.env.PI_WARDEN_TEST_CONCURRENCY);
  const testFiles = discoverTestFiles(join(ROOT, "tests")).map((file) => relative(ROOT, file));
  const args = buildNodeTestArgs(argv, testFiles, concurrency);
  const child = spawn(process.execPath, args, { cwd: ROOT, stdio: "inherit" });

  const forwardSignal = (signal) => {
    if (child.exitCode === null && child.signalCode === null) child.kill(signal);
  };
  const sigintHandler = () => forwardSignal("SIGINT");
  const sigtermHandler = () => forwardSignal("SIGTERM");
  process.on("SIGINT", sigintHandler);
  process.on("SIGTERM", sigtermHandler);

  const cleanupSignals = () => {
    process.off("SIGINT", sigintHandler);
    process.off("SIGTERM", sigtermHandler);
  };

  child.on("error", (err) => {
    cleanupSignals();
    console.error(err);
    process.exitCode = 1;
  });

  child.on("exit", (code, signal) => {
    cleanupSignals();
    if (signal !== null) {
      process.kill(process.pid, signal);
      return;
    }
    process.exitCode = code ?? 1;
  });
}
