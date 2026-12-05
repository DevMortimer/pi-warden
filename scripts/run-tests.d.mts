/** Types for scripts/run-tests.mjs. */

/** Resolve bounded test concurrency from CPU count and optional `PI_WARDEN_TEST_CONCURRENCY` override. */
export declare function resolveTestConcurrency(cpuCount: number, envValue?: string | undefined): number;

/** Return sorted `*.test.ts` file paths directly under `testsDir`. */
export declare function discoverTestFiles(testsDir: string): string[];

/** Build `node` CLI args preserving preloads, concurrency override, and explicit or discovered test targets. */
export declare function buildNodeTestArgs(
  argv: readonly string[],
  testFiles: readonly string[],
  concurrency: number,
): string[];
