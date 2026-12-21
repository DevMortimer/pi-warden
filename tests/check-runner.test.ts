import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import {
  buildCheckPlan,
  hasCheckDeps,
  isAutoInstallDisabled,
  NO_AUTO_INSTALL_ENV,
  runCheck,
} from "../scripts/check.mjs";

const CHECK_SCRIPT = resolve("scripts/check.mjs");

function createFakeNpm(dir: string): { scriptPath: string; logPath: string } {
  const scriptPath = join(dir, "fake-npm.mjs");
  const logPath = join(dir, "steps.jsonl");
  const body = [
    'import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";',
    'import { join } from "node:path";',
    "const args = process.argv.slice(2);",
    `appendFileSync(${JSON.stringify(logPath)}, JSON.stringify(args) + "\\n");`,
    '// A real `npm ci` leaves tsc/tsx behind; FAKE_NPM_SEED_DEPS makes the stand-in do the same.',
    'if (process.env.FAKE_NPM_SEED_DEPS && args[0] === "ci") {',
    '  mkdirSync(join(process.cwd(), "node_modules", ".bin"), { recursive: true });',
    '  mkdirSync(join(process.cwd(), "node_modules", "tsx"), { recursive: true });',
    '  writeFileSync(join(process.cwd(), "node_modules", ".bin", process.platform === "win32" ? "tsc.cmd" : "tsc"), "");',
    '  writeFileSync(join(process.cwd(), "node_modules", "tsx", "package.json"), "{}");',
    "}",
    'const readyFile = process.env.FAKE_NPM_READY_FILE;',
    'const holdStep = process.env.FAKE_NPM_HOLD_STEP;',
    'if (holdStep && args.join(" ") === holdStep) {',
    '  if (readyFile) writeFileSync(readyFile, String(process.pid));',
    "  setTimeout(() => {}, 30_000);",
    "} else {",
    '  const failStep = process.env.FAKE_NPM_FAIL_STEP;',
    '  const failCode = Number(process.env.FAKE_NPM_FAIL_CODE ?? "1");',
    '  if (failStep && args.join(" ") === failStep) process.exit(failCode);',
    "}",
    "",
  ].join("\n");
  writeFileSync(scriptPath, body);
  return { scriptPath, logPath };
}

function readLoggedSteps(logPath: string): string[][] {
  try {
    return readFileSync(logPath, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as string[]);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
}

function seedCheckDeps(rootDir: string, platform: NodeJS.Platform = process.platform): void {
  const tscBin = platform === "win32" ? "tsc.cmd" : "tsc";
  mkdirSync(join(rootDir, "node_modules", ".bin"), { recursive: true });
  mkdirSync(join(rootDir, "node_modules", "tsx"), { recursive: true });
  writeFileSync(join(rootDir, "node_modules", ".bin", tscBin), "");
  writeFileSync(join(rootDir, "node_modules", "tsx", "package.json"), '{"name":"tsx"}\n');
}

function copyCheckScript(rootDir: string): string {
  const dest = join(rootDir, "scripts", "check.mjs");
  mkdirSync(join(rootDir, "scripts"), { recursive: true });
  copyFileSync(CHECK_SCRIPT, dest);
  return dest;
}

test("buildCheckPlan fast path omits npm ci when dependencies exist", () => {
  const plan = buildCheckPlan({
    hasDeps: true,
    noAutoInstall: false,
    npmExecPath: "/usr/lib/node_modules/npm/bin/npm-cli.js",
    nodeExecPath: "/usr/bin/node",
    platform: "linux",
  });
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.steps, [
    { label: "typecheck", command: "/usr/bin/node", args: ["/usr/lib/node_modules/npm/bin/npm-cli.js", "run", "typecheck"] },
    { label: "build", command: "/usr/bin/node", args: ["/usr/lib/node_modules/npm/bin/npm-cli.js", "run", "build"] },
    { label: "test", command: "/usr/bin/node", args: ["/usr/lib/node_modules/npm/bin/npm-cli.js", "test"] },
  ]);
});

test("buildCheckPlan falls back to npm or npm.cmd when npmExecPath is absent", () => {
  const posixPlan = buildCheckPlan({ hasDeps: true, noAutoInstall: false, platform: "darwin" });
  assert.equal(posixPlan.ok, true);
  assert.deepEqual(
    posixPlan.steps.map((step) => [step.command, ...step.args]),
    [
      ["npm", "run", "typecheck"],
      ["npm", "run", "build"],
      ["npm", "test"],
    ],
  );

  const winPlan = buildCheckPlan({ hasDeps: true, noAutoInstall: false, platform: "win32" });
  assert.equal(winPlan.ok, true);
  assert.deepEqual(
    winPlan.steps.map((step) => [step.command, ...step.args]),
    [
      ["npm.cmd", "run", "typecheck"],
      ["npm.cmd", "run", "build"],
      ["npm.cmd", "test"],
    ],
  );
});

test("buildCheckPlan prepends npm ci --no-audit --no-fund when dependencies are missing", () => {
  const plan = buildCheckPlan({
    hasDeps: false,
    noAutoInstall: false,
    npmExecPath: "/opt/npm/bin/npm-cli.js",
    nodeExecPath: "/opt/node/bin/node",
    platform: "linux",
  });
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.steps, [
    { label: "install", command: "/opt/node/bin/node", args: ["/opt/npm/bin/npm-cli.js", "ci", "--no-audit", "--no-fund"] },
    { label: "typecheck", command: "/opt/node/bin/node", args: ["/opt/npm/bin/npm-cli.js", "run", "typecheck"] },
    { label: "build", command: "/opt/node/bin/node", args: ["/opt/npm/bin/npm-cli.js", "run", "build"] },
    { label: "test", command: "/opt/node/bin/node", args: ["/opt/npm/bin/npm-cli.js", "test"] },
  ]);
});

test("buildCheckPlan refuses cleanly when dependencies are missing and auto-install is disabled", () => {
  const plan = buildCheckPlan({ hasDeps: false, noAutoInstall: true });
  assert.equal(plan.ok, false);
  assert.match(plan.error, /npm ci/);
  assert.match(plan.error, new RegExp(NO_AUTO_INSTALL_ENV));
  assert.doesNotMatch(plan.error, /tsc: not found/i);
});

test("isAutoInstallDisabled parses truthy opt-out env values and ignores falsy ones", () => {
  for (const truthy of ["1", " 1 ", "true", "TRUE", "yes", "Yes"]) {
    assert.equal(isAutoInstallDisabled(truthy), true, `expected true for ${JSON.stringify(truthy)}`);
  }
  for (const falsy of [undefined, "", "   ", "0", "false", "no", "off"]) {
    assert.equal(isAutoInstallDisabled(falsy), false, `expected false for ${JSON.stringify(falsy)}`);
  }
});

test("hasCheckDeps requires both local tsc binary (including win32 tsc.cmd) and tsx/package.json", () => {
  const dir = mkdtempSync(join(tmpdir(), "check-runner-deps-"));
  try {
    assert.equal(hasCheckDeps(dir, "linux"), false);
    assert.equal(hasCheckDeps(dir, "win32"), false);

    mkdirSync(join(dir, "node_modules", ".bin"), { recursive: true });
    writeFileSync(join(dir, "node_modules", ".bin", "tsc"), "");
    assert.equal(hasCheckDeps(dir, "linux"), false, "tsc alone without tsx/package.json is incomplete");

    mkdirSync(join(dir, "node_modules", "tsx"), { recursive: true });
    writeFileSync(join(dir, "node_modules", "tsx", "package.json"), "{}");
    assert.equal(hasCheckDeps(dir, "linux"), true);
    assert.equal(hasCheckDeps(dir, "darwin"), true);
    assert.equal(hasCheckDeps(dir, "win32"), false, "win32 requires tsc.cmd");

    writeFileSync(join(dir, "node_modules", ".bin", "tsc.cmd"), "");
    assert.equal(hasCheckDeps(dir, "win32"), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("scripts/check.mjs fast path skips npm ci and runs typecheck, build, test", () => {
  const dir = mkdtempSync(join(tmpdir(), "check-runner-fast-"));
  try {
    seedCheckDeps(dir);
    const script = copyCheckScript(dir);
    const { scriptPath, logPath } = createFakeNpm(dir);

    const run = spawnSync(process.execPath, [script], {
      cwd: dir,
      env: { ...process.env, npm_execpath: scriptPath, [NO_AUTO_INSTALL_ENV]: "" },
      encoding: "utf8",
      timeout: 15_000,
    });

    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stderr, "");
    assert.deepEqual(readLoggedSteps(logPath), [
      ["run", "typecheck"],
      ["run", "build"],
      ["test"],
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("scripts/check.mjs auto-bootstraps with npm ci when node_modules is missing", () => {
  const dir = mkdtempSync(join(tmpdir(), "check-runner-bootstrap-"));
  try {
    const script = copyCheckScript(dir);
    const { scriptPath, logPath } = createFakeNpm(dir);

    const run = spawnSync(process.execPath, [script], {
      cwd: dir,
      env: { ...process.env, npm_execpath: scriptPath, [NO_AUTO_INSTALL_ENV]: "", FAKE_NPM_SEED_DEPS: "1" },
      encoding: "utf8",
      timeout: 15_000,
    });

    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stderr, /npm ci --no-audit --no-fund/);
    assert.deepEqual(readLoggedSteps(logPath), [
      ["ci", "--no-audit", "--no-fund"],
      ["run", "typecheck"],
      ["run", "build"],
      ["test"],
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("scripts/check.mjs refuses cleanly when node_modules is missing and PI_WARDEN_NO_AUTO_INSTALL=1", () => {
  const dir = mkdtempSync(join(tmpdir(), "check-runner-no-install-"));
  try {
    const script = copyCheckScript(dir);
    const { scriptPath, logPath } = createFakeNpm(dir);

    const run = spawnSync(process.execPath, [script], {
      cwd: dir,
      env: { ...process.env, npm_execpath: scriptPath, [NO_AUTO_INSTALL_ENV]: "1" },
      encoding: "utf8",
      timeout: 15_000,
    });

    assert.equal(run.status, 1);
    assert.match(run.stderr, /npm ci/);
    assert.doesNotMatch(run.stderr, /tsc: not found/i);
    assert.deepEqual(readLoggedSteps(logPath), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("scripts/check.mjs stops on early step failure and preserves non-zero exit code", () => {
  const dir = mkdtempSync(join(tmpdir(), "check-runner-fail-"));
  try {
    seedCheckDeps(dir);
    const script = copyCheckScript(dir);
    const { scriptPath, logPath } = createFakeNpm(dir);

    const run = spawnSync(process.execPath, [script], {
      cwd: dir,
      env: {
        ...process.env,
        npm_execpath: scriptPath,
        [NO_AUTO_INSTALL_ENV]: "",
        FAKE_NPM_FAIL_STEP: "run typecheck",
        FAKE_NPM_FAIL_CODE: "2",
      },
      encoding: "utf8",
      timeout: 15_000,
    });

    assert.equal(run.status, 2, run.stderr);
    assert.deepEqual(readLoggedSteps(logPath), [["run", "typecheck"]]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runCheck propagates bootstrap failure without running typecheck, build, or test", async () => {
  const dir = mkdtempSync(join(tmpdir(), "check-runner-ci-fail-"));
  try {
    const { scriptPath, logPath } = createFakeNpm(dir);
    const chunks: string[] = [];
    const result = await runCheck({
      rootDir: dir,
      env: {
        ...process.env,
        npm_execpath: scriptPath,
        [NO_AUTO_INSTALL_ENV]: "",
        FAKE_NPM_FAIL_STEP: "ci --no-audit --no-fund",
        FAKE_NPM_FAIL_CODE: "7",
      },
      stderr: {
        write(chunk: string | Uint8Array): boolean {
          chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
          return true;
        },
      },
    });

    assert.deepEqual(result, { exitCode: 7, signal: null });
    assert.match(chunks.join(""), /npm ci --no-audit --no-fund/);
    assert.match(chunks.join(""), new RegExp(`${NO_AUTO_INSTALL_ENV}=1`));
    assert.match(chunks.join(""), /--offload local/);
    assert.doesNotMatch(chunks.join(""), /tsc: not found/i);
    assert.deepEqual(readLoggedSteps(logPath), [["ci", "--no-audit", "--no-fund"]]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runCheck stops when a bootstrap install exits 0 but leaves no tsc/tsx", async () => {
  const dir = mkdtempSync(join(tmpdir(), "check-runner-ci-incomplete-"));
  try {
    const { scriptPath, logPath } = createFakeNpm(dir);
    const chunks: string[] = [];
    const result = await runCheck({
      rootDir: dir,
      env: { ...process.env, npm_execpath: scriptPath, [NO_AUTO_INSTALL_ENV]: "" },
      stderr: {
        write(chunk: string | Uint8Array): boolean {
          chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
          return true;
        },
      },
    });

    assert.deepEqual(result, { exitCode: 1, signal: null });
    assert.match(chunks.join(""), /--include=dev/);
    assert.doesNotMatch(chunks.join(""), /tsc: not found/i);
    assert.deepEqual(readLoggedSteps(logPath), [["ci", "--no-audit", "--no-fund"]]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runCheck bounds the bootstrap install and reports one clear line when it hangs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "check-runner-ci-hang-"));
  try {
    const { scriptPath, logPath } = createFakeNpm(dir);
    const readyFile = join(dir, "ready.pid");
    const chunks: string[] = [];
    const started = Date.now();
    const result = await runCheck({
      rootDir: dir,
      env: {
        ...process.env,
        npm_execpath: scriptPath,
        [NO_AUTO_INSTALL_ENV]: "",
        FAKE_NPM_HOLD_STEP: "ci --no-audit --no-fund",
        FAKE_NPM_READY_FILE: readyFile,
      },
      installTimeoutMs: 500,
      stderr: {
        write(chunk: string | Uint8Array): boolean {
          chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
          return true;
        },
      },
    });

    assert.ok(Date.now() - started < 10_000, "the bounded install must not wait for the held step");
    assert.deepEqual(result, { exitCode: 1, signal: null });
    assert.match(chunks.join(""), /install exceeded 500ms/);
    assert.match(chunks.join(""), /--offload local/);
    assert.deepEqual(readLoggedSteps(logPath), [["ci", "--no-audit", "--no-fund"]]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("scripts/check.mjs forwards SIGTERM to the active step and stops remaining steps", async () => {
  const dir = mkdtempSync(join(tmpdir(), "check-runner-sigterm-"));
  try {
    seedCheckDeps(dir);
    const script = copyCheckScript(dir);
    const { scriptPath, logPath } = createFakeNpm(dir);
    const readyFile = join(dir, "ready.pid");

    const child = spawn(process.execPath, [script], {
      cwd: dir,
      env: {
        ...process.env,
        npm_execpath: scriptPath,
        [NO_AUTO_INSTALL_ENV]: "",
        FAKE_NPM_HOLD_STEP: "run typecheck",
        FAKE_NPM_READY_FILE: readyFile,
      },
      stdio: "ignore",
    });

    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveExit, rejectExit) => {
      child.once("error", rejectExit);
      child.once("exit", (code, signal) => resolveExit({ code, signal }));
    });

    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      try {
        if (readFileSync(readyFile, "utf8").trim().length > 0) break;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.ok(readFileSync(readyFile, "utf8").trim().length > 0, "fake step did not start in time");

    child.kill("SIGTERM");
    const outcome = await exited;
    assert.equal(outcome.signal, "SIGTERM");
    assert.deepEqual(readLoggedSteps(logPath), [["run", "typecheck"]]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
