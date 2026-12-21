#!/usr/bin/env node
/**
 * Run the repository check sequence (typecheck, build, test) with an O(1) dependency guard.
 *
 * Bare checkouts and linked worktrees lack `node_modules/`, causing `tsc` to either fail as not found or fall back to
 * a global `tsc` without `@types/node`. Checking `node_modules/.bin/tsc` and `node_modules/tsx/package.json` up front
 * keeps installed checkouts on the fast path while auto-bootstrapping bare checkouts via `npm ci --no-audit --no-fund`.
 *
 * The bootstrap install is bounded and assumes nothing about the checkout's machine: no warm npm cache, no
 * particular `HOME`, and no reachable registry. When it fails or hangs, or when it succeeds but leaves no
 * devDependencies (a production-only install), the run stops with one line naming the fix.
 *
 * Set `PI_WARDEN_NO_AUTO_INSTALL=1` to fail with a clear `npm ci` message instead of installing automatically.
 */
import { spawn } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const NO_AUTO_INSTALL_ENV = "PI_WARDEN_NO_AUTO_INSTALL";

/** Bounds the bootstrap `npm ci` so an unreachable registry on a remote host cannot hang the check. */
export const DEFAULT_INSTALL_TIMEOUT_MS = 600_000;

const INSTALL_FAILURE_HINT =
  "[check] the bootstrap `npm ci` failed, so node_modules still lacks tsc/tsx. Set " +
  `${NO_AUTO_INSTALL_ENV}=1 to fail here without installing, run \`npm ci\` yourself, or pin an offloaded run to this machine (\`--offload local\`).`;

const INSTALL_INCOMPLETE_HINT =
  "[check] `npm ci` exited 0 but node_modules still lacks tsc/tsx (a production-only install skips devDependencies). " +
  `Run \`npm ci --include=dev\`, or set ${NO_AUTO_INSTALL_ENV}=1 to fail here without installing.`;

const DISABLED_VALUES = new Set(["1", "true", "yes"]);

export function isAutoInstallDisabled(envValue) {
  if (typeof envValue !== "string") return false;
  return DISABLED_VALUES.has(envValue.trim().toLowerCase());
}

/**
 * Check for both `tsc` and `tsx` inside `rootDir/node_modules`.
 * Checking local paths (not PATH) catches bare checkouts even when a global `tsc` exists without local `@types/node`.
 */
export function hasCheckDeps(rootDir, platform = process.platform) {
  const tscBin = platform === "win32" ? "tsc.cmd" : "tsc";
  return (
    existsSync(join(rootDir, "node_modules", ".bin", tscBin)) &&
    existsSync(join(rootDir, "node_modules", "tsx", "package.json"))
  );
}

function resolveNpmInvocation(npmExecPath, nodeExecPath, platform) {
  const trimmed = typeof npmExecPath === "string" ? npmExecPath.trim() : "";
  if (trimmed.length > 0) {
    // npm sets `npm_execpath` to `npm-cli.js`; invoking it via `node` avoids Windows `.cmd` shell quirks.
    if (/\.[cm]?js$/i.test(trimmed)) {
      return { command: nodeExecPath, prefixArgs: [trimmed] };
    }
    return { command: trimmed, prefixArgs: [] };
  }
  return { command: platform === "win32" ? "npm.cmd" : "npm", prefixArgs: [] };
}

export function buildCheckPlan({
  hasDeps,
  noAutoInstall = false,
  npmExecPath,
  nodeExecPath = process.execPath,
  platform = process.platform,
}) {
  if (!hasDeps && noAutoInstall) {
    return {
      ok: false,
      error: `Missing local dependencies (node_modules/.bin/tsc or node_modules/tsx) and ${NO_AUTO_INSTALL_ENV} is set. Run \`npm ci\` first.`,
    };
  }

  const { command, prefixArgs } = resolveNpmInvocation(npmExecPath, nodeExecPath, platform);
  const steps = [];
  if (!hasDeps) {
    steps.push({
      label: "install",
      command,
      args: [...prefixArgs, "ci", "--no-audit", "--no-fund"],
    });
  }
  steps.push(
    { label: "typecheck", command, args: [...prefixArgs, "run", "typecheck"] },
    { label: "build", command, args: [...prefixArgs, "run", "build"] },
    { label: "test", command, args: [...prefixArgs, "test"] },
  );
  return { ok: true, steps };
}

function runStep(step, { cwd, env, platform, stderr, onChild, timeoutMs }) {
  return new Promise((resolveStep) => {
    // Node >=22 rejects spawning Windows `.cmd`/`.bat` directly without a shell (CVE-2024-27980).
    const useShell = platform === "win32" && /\.(?:cmd|bat)$/i.test(step.command);
    const child = spawn(step.command, step.args, {
      cwd,
      env,
      stdio: "inherit",
      shell: useShell,
    });
    onChild(child);

    let settled = false;
    let timeoutTimer = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timeoutTimer !== null) clearTimeout(timeoutTimer);
      onChild(null);
      resolveStep(result);
    };

    if (typeof timeoutMs === "number" && timeoutMs > 0) {
      timeoutTimer = setTimeout(() => {
        const limit = timeoutMs >= 1000 ? `${Math.round(timeoutMs / 1000)}s` : `${timeoutMs}ms`;
        stderr.write(`[check] ${step.label} exceeded ${limit}; stopped it\n`);
        child.kill("SIGTERM");
        // A child that ignores SIGTERM must not keep the check alive after this resolves.
        const escalate = setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        }, 5_000);
        escalate.unref?.();
        finish({ exitCode: 1, signal: null, timedOut: true });
      }, timeoutMs);
      timeoutTimer.unref?.();
    }

    child.on("error", (err) => {
      stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
      finish({ exitCode: 1, signal: null });
    });

    child.on("exit", (code, signal) => {
      if (signal !== null) {
        finish({ exitCode: null, signal });
        return;
      }
      finish({ exitCode: code ?? 1, signal: null });
    });
  });
}

export async function runCheck({
  rootDir = ROOT,
  env = process.env,
  nodeExecPath = process.execPath,
  platform = process.platform,
  stderr = process.stderr,
  installTimeoutMs = DEFAULT_INSTALL_TIMEOUT_MS,
} = {}) {
  const hasDeps = hasCheckDeps(rootDir, platform);
  const noAutoInstall = isAutoInstallDisabled(env[NO_AUTO_INSTALL_ENV]);
  const plan = buildCheckPlan({
    hasDeps,
    noAutoInstall,
    npmExecPath: env.npm_execpath,
    nodeExecPath,
    platform,
  });

  if (!plan.ok) {
    stderr.write(`${plan.error}\n`);
    return { exitCode: 1, signal: null };
  }

  let activeChild = null;
  let receivedSignal = null;

  const forwardSignal = (signal) => {
    receivedSignal = signal;
    if (activeChild !== null && activeChild.exitCode === null && activeChild.signalCode === null) {
      activeChild.kill(signal);
    }
  };
  const sigintHandler = () => forwardSignal("SIGINT");
  const sigtermHandler = () => forwardSignal("SIGTERM");
  process.on("SIGINT", sigintHandler);
  process.on("SIGTERM", sigtermHandler);

  try {
    for (const step of plan.steps) {
      if (receivedSignal !== null) {
        return { exitCode: null, signal: receivedSignal };
      }
      if (step.label === "install") {
        stderr.write("[check] node_modules missing tsc/tsx; bootstrapping with npm ci --no-audit --no-fund\n");
      }
      const result = await runStep(step, {
        cwd: rootDir,
        env,
        platform,
        stderr,
        timeoutMs: step.label === "install" ? installTimeoutMs : undefined,
        onChild: (child) => {
          activeChild = child;
        },
      });
      if (result.signal !== null) return result;
      if (receivedSignal !== null) return { exitCode: null, signal: receivedSignal };
      if (result.exitCode !== 0 || result.timedOut === true) {
        if (step.label === "install") stderr.write(`${INSTALL_FAILURE_HINT}\n`);
        return { exitCode: result.exitCode ?? 1, signal: null };
      }
      if (step.label === "install" && !hasCheckDeps(rootDir, platform)) {
        stderr.write(`${INSTALL_INCOMPLETE_HINT}\n`);
        return { exitCode: 1, signal: null };
      }
    }
    return { exitCode: 0, signal: null };
  } finally {
    process.off("SIGINT", sigintHandler);
    process.off("SIGTERM", sigtermHandler);
  }
}

function isExecutedDirectly() {
  if (process.argv[1] === undefined) return false;
  const entryPath = resolve(process.argv[1]);
  const selfPath = fileURLToPath(import.meta.url);
  if (entryPath === selfPath) return true;
  return existsSync(entryPath) && realpathSync(entryPath) === realpathSync(selfPath);
}

if (isExecutedDirectly()) {
  const result = await runCheck();
  if (result.signal !== null) {
    process.kill(process.pid, result.signal);
  } else {
    process.exitCode = result.exitCode ?? 1;
  }
}
