import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  buildNodeTestArgs,
  discoverTestFiles,
  resolveTestConcurrency,
} from "../scripts/run-tests.mjs";

test("resolveTestConcurrency bounds default workers across CPU counts", () => {
  assert.equal(resolveTestConcurrency(1), 1);
  assert.equal(resolveTestConcurrency(2), 1);
  assert.equal(resolveTestConcurrency(4), 3);
  assert.equal(resolveTestConcurrency(10), 4);
  assert.equal(resolveTestConcurrency(32), 4);
});

test("resolveTestConcurrency honors valid positive integer PI_WARDEN_TEST_CONCURRENCY overrides", () => {
  assert.equal(resolveTestConcurrency(10, "1"), 1);
  assert.equal(resolveTestConcurrency(10, "2"), 2);
  assert.equal(resolveTestConcurrency(10, "6"), 6);
  assert.equal(resolveTestConcurrency(10, " 3 "), 3);
});

test("resolveTestConcurrency ignores non-positive and non-integer overrides", () => {
  for (const invalid of [undefined, "", "   ", "0", "-1", "1.5", "4px", "2e1", "abc", "Infinity", "NaN"]) {
    assert.equal(resolveTestConcurrency(10, invalid), 4, `expected default 4 for ${String(invalid)}`);
    assert.equal(resolveTestConcurrency(2, invalid), 1, `expected default 1 for ${String(invalid)}`);
  }
});

test("buildNodeTestArgs injects bounded concurrency and discovered files by default", () => {
  const files = ["tests/a.test.ts", "tests/b.test.ts"];
  assert.deepEqual(buildNodeTestArgs([], files, 4), [
    "--import",
    "tsx",
    "--import",
    "./tests/setup-env.ts",
    "--test",
    "--test-concurrency=4",
    "tests/a.test.ts",
    "tests/b.test.ts",
  ]);
});

test("buildNodeTestArgs honors explicit --test-concurrency forms without duplicating", () => {
  const files = ["tests/a.test.ts", "tests/b.test.ts"];
  assert.deepEqual(buildNodeTestArgs(["--test-concurrency=2"], files, 4), [
    "--import",
    "tsx",
    "--import",
    "./tests/setup-env.ts",
    "--test",
    "--test-concurrency=2",
    "tests/a.test.ts",
    "tests/b.test.ts",
  ]);
  assert.deepEqual(buildNodeTestArgs(["--test-concurrency", "2"], files, 4), [
    "--import",
    "tsx",
    "--import",
    "./tests/setup-env.ts",
    "--test",
    "--test-concurrency",
    "2",
    "tests/a.test.ts",
    "tests/b.test.ts",
  ]);
});

test("buildNodeTestArgs preserves value-taking flags and forwards explicit test paths", () => {
  const files = ["tests/a.test.ts", "tests/b.test.ts"];
  assert.deepEqual(buildNodeTestArgs(["--test-name-pattern", "bounded"], files, 4), [
    "--import",
    "tsx",
    "--import",
    "./tests/setup-env.ts",
    "--test",
    "--test-concurrency=4",
    "--test-name-pattern",
    "bounded",
    "tests/a.test.ts",
    "tests/b.test.ts",
  ]);
  assert.deepEqual(buildNodeTestArgs(["tests/only.test.ts"], files, 4), [
    "--import",
    "tsx",
    "--import",
    "./tests/setup-env.ts",
    "--test",
    "--test-concurrency=4",
    "tests/only.test.ts",
  ]);
  assert.deepEqual(buildNodeTestArgs(["--test-concurrency=1", "tests/only.test.ts"], files, 4), [
    "--import",
    "tsx",
    "--import",
    "./tests/setup-env.ts",
    "--test",
    "--test-concurrency=1",
    "tests/only.test.ts",
  ]);
  assert.deepEqual(buildNodeTestArgs(["--", "tests/only.test.ts"], files, 4), [
    "--import",
    "tsx",
    "--import",
    "./tests/setup-env.ts",
    "--test",
    "--test-concurrency=4",
    "--",
    "tests/only.test.ts",
  ]);
});

test("discoverTestFiles returns sorted *.test.ts files and skips non-test entries", () => {
  const dir = mkdtempSync(join(tmpdir(), "run-tests-discover-"));
  try {
    writeFileSync(join(dir, "zeta.test.ts"), "");
    writeFileSync(join(dir, "alpha.test.ts"), "");
    writeFileSync(join(dir, "setup-env.ts"), "");
    writeFileSync(join(dir, "notes.md"), "");
    mkdirSync(join(dir, "nested.test.ts"));
    mkdirSync(join(dir, "fixtures"));

    assert.deepEqual(discoverTestFiles(dir), [
      join(dir, "alpha.test.ts"),
      join(dir, "zeta.test.ts"),
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("scripts/run-tests.mjs propagates child exit code for explicit test files", () => {
  const dir = mkdtempSync(join(tmpdir(), "run-tests-exec-"));
  try {
    const passFile = join(dir, "pass.test.ts");
    const failFile = join(dir, "fail.test.ts");
    writeFileSync(
      passFile,
      'import assert from "node:assert/strict";\nimport { test } from "node:test";\ntest("passes", () => assert.equal(1, 1));\n',
    );
    writeFileSync(
      failFile,
      'import assert from "node:assert/strict";\nimport { test } from "node:test";\ntest("fails", () => assert.equal(1, 2));\n',
    );

    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    delete env.NODE_TEST_WORKER_ID;

    const passRun = spawnSync(process.execPath, ["scripts/run-tests.mjs", "--test-concurrency=1", passFile], {
      env,
      encoding: "utf8",
      timeout: 15_000,
    });
    assert.equal(passRun.status, 0, passRun.stderr);

    const failRun = spawnSync(process.execPath, ["scripts/run-tests.mjs", "--test-concurrency=1", failFile], {
      env,
      encoding: "utf8",
      timeout: 15_000,
    });
    assert.equal(failRun.status, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
