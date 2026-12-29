#!/bin/sh
# Proof: bounded ONNX lifecycle logs that survive a piped stdout whose reader went away. Same shape as
# judged-guards-local-warden-s1.sh (checkout-root guard, an evidence directory, one PASS line) and runs
# on synthetic weights only (no model download, no key, no spend):
#   1. an asynchronous EPIPE on the worker's piped stdout drops a lifecycle line and nothing else: the
#      request still returns 200, the worker exits on its idle timeout with code 0, metadata is removed;
#   2. a 1 KiB cap taken from the daemon rotates live, so active plus backup stay within 2 KiB and no
#      backup is missing;
#   3. only POST is lifecycle-logged: PUT and DELETE answer 405 with a ws1-<12 hex> header and no line,
#      and the shutdown line carries reason and counters but no request id;
#   4. the append helper counts UTF-8 bytes including the newline, does not rotate on an exact fit,
#      writes an oversized line whole, and creates the log owner-only.
#
# Run from the root of a pi-warden checkout: scripts/proofs/judged-guards-onnx-lifecycle-observability.sh
# It runs npm ci when node_modules is missing. Evidence goes to $PROOF_EVIDENCE_DIR, else a new
# temporary directory whose path the last line prints. Nothing is written outside build/scratch/.
set -eu

[ -f package.json ] && grep -q '"name": "pi-warden"' package.json || { echo "run from the root of a pi-warden checkout" >&2; exit 2; }
repo=$(pwd -P)
evidence=${PROOF_EVIDENCE_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/pwv-onnx-log.XXXXXX")}
mkdir -p "$evidence"
drivers="$repo/build/scratch/onnx-logproof"
mkdir -p "$drivers"

log() { printf '%s\n' "$*" | tee -a "$evidence/proof.log"; }
fail() { log "FAIL: $*"; exit 1; }
run() { # NAME
	node --import tsx "$drivers/$1.mjs" >>"$evidence/$1.out" 2>&1 || fail "$1 failed (see $evidence/$1.out)"
	log "ok: $1"
}

: >"$evidence/proof.log"
if [ ! -d node_modules/tsx ]; then
	npm ci --no-audit --no-fund >"$evidence/npm-ci.log" 2>&1 || fail "npm ci failed (see $evidence/npm-ci.log)"
fi

cat >"$drivers/epipe.mjs" <<'DRIVER'
// The supplied epipe-probe, reduced to its assertions: break the worker's piped stdout, then drive it.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../../..");
const driveDir = join(root, "build/scratch/onnx-logproof/epipe-drive");
rmSync(driveDir, { recursive: true, force: true });
mkdirSync(driveDir, { recursive: true });
const stateFile = join(driveDir, "daemon.json");
const child = spawn(
  process.execPath,
  ["--import", "tsx", join(root, "src/warden-s1-onnx-worker.ts"), "--host", "127.0.0.1", "--port", "0",
    "--state-dir", driveDir, "--state-file", stateFile, "--idle-shutdown-sec", "3", "--token", "proof-token", "--mock-weights"],
  { cwd: root, stdio: ["ignore", "pipe", "pipe"] },
);
let stdoutText = "";
let stderrText = "";
let readyResolve;
const ready = new Promise((r) => (readyResolve = r));
child.stdout.on("data", (b) => {
  stdoutText += b.toString("utf8");
  const line = stdoutText.split("\n").find((l) => l.includes('"ready":true'));
  if (line && readyResolve) { readyResolve(JSON.parse(line)); readyResolve = null; }
});
child.stderr.on("data", (b) => (stderrText += b.toString("utf8")));
const exited = new Promise((r) => child.once("exit", (code) => r(code)));
const readyInfo = await Promise.race([ready, new Promise((r) => setTimeout(() => r(null), 30_000))]);
if (!readyInfo) { console.log(JSON.stringify({ error: "never_ready", stderrText })); child.kill("SIGKILL"); process.exit(1); }
child.stdout.destroy();
await new Promise((r) => setTimeout(r, 200));
let status = null;
try {
  const res = await fetch(`http://127.0.0.1:${readyInfo.port}/v1/evaluate`, {
    method: "POST",
    headers: { Authorization: "Bearer proof-token", "Content-Type": "application/json" },
    body: JSON.stringify({ state: "## Turn 0\nEPIPE proof.", questions: { ok: { type: "noul", instructions: "Healthy?" } } }),
    signal: AbortSignal.timeout(20_000),
  });
  status = res.status;
  await res.json();
} catch (err) {
  console.log(JSON.stringify({ error: String(err), stderrText }));
  child.kill("SIGKILL");
  process.exit(1);
}
const code = await Promise.race([exited, new Promise((r) => setTimeout(() => r("timeout"), 20_000))]);
const result = { status, code, metadataExists: existsSync(stateFile), unhandled: /Unhandled 'error' event/.test(stderrText) };
console.log(JSON.stringify(result));
child.kill("SIGKILL");
rmSync(driveDir, { recursive: true, force: true });
if (result.status !== 200 || result.code !== 0 || result.metadataExists || result.unhandled) {
  console.log(`EPIPE proof failed: ${JSON.stringify(result)} ${stderrText}`);
  process.exit(1);
}
DRIVER

cat >"$drivers/rotation.mjs" <<'DRIVER'
// The supplied rotation-probe, reduced to its assertions, plus where the kept lines actually landed.
import { mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { daemonEvaluate, daemonLogPath, ensureWardenS1Daemon, stopWardenS1Daemon } from "../../../src/warden-s1-daemon.js";

const root = resolve(import.meta.dirname, "../../..");
const stateDir = join(root, "build/scratch/onnx-logproof/rotation-drive", randomUUID());
mkdirSync(stateDir, { recursive: true });
const cap = 1024;
const logPath = daemonLogPath(stateDir);
const backupPath = `${logPath}.1`;
const sizeOf = (p) => { try { return statSync(p).size; } catch { return null; } };
const lines = (p) => {
  try {
    return readFileSync(p, "utf8").split("\n").filter((l) => l.trim().startsWith("{"))
      .map((l) => JSON.parse(l));
  } catch { return []; }
};
const QUESTIONS = { ok: { type: "noul", instructions: "Healthy?" } };
const ep = await ensureWardenS1Daemon({
  runtime: "onnx", mockWeights: true, stateDir, idleShutdownSec: 60,
  startupTimeoutMs: 20_000, healthTimeoutMs: 1500, logMaxBytes: cap,
});
for (let i = 0; i < 25; i++) {
  await daemonEvaluate(ep, { state: `## Turn 0\nRotation proof ${i}.`, questions: QUESTIONS }, { sessionId: "rotation" });
}
const live = { active: sizeOf(logPath), backup: sizeOf(backupPath) };
await stopWardenS1Daemon(stateDir, 5000);
const stopped = { active: sizeOf(logPath), backup: sizeOf(backupPath) };
const kept = [...lines(backupPath), ...lines(logPath)];
const result = {
  cap, live, stopped,
  rotatedLive: live.backup !== null,
  liveWithinCap: (live.active ?? 0) <= cap && (live.backup ?? 0) <= cap,
  stoppedWithinDouble: (stopped.active ?? 0) + (stopped.backup ?? 0) <= 2 * cap,
  keptLifecycleLines: kept.length,
  instanceMatches: kept.every((entry) => entry.instance_id === ep.instanceId),
  shutdownReason: kept.filter((entry) => entry.event === "shutdown").map((entry) => entry.reason),
  shutdownHasRequestId: kept.some((entry) => entry.event === "shutdown" && "request_id" in entry),
};
console.log(JSON.stringify(result));
rmSync(join(root, "build/scratch/onnx-logproof/rotation-drive"), { recursive: true, force: true });
const failed = result.rotatedLive !== true || result.liveWithinCap !== true || result.stoppedWithinDouble !== true
  || result.keptLifecycleLines < 3 || result.instanceMatches !== true
  || result.shutdownReason.length !== 1 || result.shutdownHasRequestId !== false;
if (failed) { console.log(`rotation proof failed: ${JSON.stringify(result)}`); process.exit(1); }
DRIVER

cat >"$drivers/method.mjs" <<'DRIVER'
// Only POST is logged: PUT and DELETE keep the ws1 header, emit no line, and shutdown has no request id.
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { startOnnxWorkerServer } from "../../../src/warden-s1-onnx-worker.js";

const root = resolve(import.meta.dirname, "../../..");
const dir = join(root, "build/scratch/onnx-logproof/method-drive");
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
const logPath = join(dir, "lifecycle.log");
const handle = await startOnnxWorkerServer({ mockWeights: true, idleShutdownSec: 0, logFile: logPath, logMaxBytes: 65536 });
const auth = { Authorization: `Bearer ${handle.token}`, "Content-Type": "application/json" };
const methodIds = [];
for (const method of ["PUT", "DELETE"]) {
  const res = await fetch(`${handle.url}/v1/evaluate`, { method, headers: auth, body: "{}", signal: AbortSignal.timeout(10_000) });
  methodIds.push({ method, status: res.status, headerId: res.headers.get("x-typesafe-request-id") });
  await res.json();
}
const post = await fetch(`${handle.url}/v1/evaluate`, {
  method: "POST", headers: auth,
  body: JSON.stringify({ state: "## Turn 0\nMethod proof.", questions: { ok: { type: "noul", instructions: "Healthy?" } } }),
  signal: AbortSignal.timeout(20_000),
});
const postStatus = post.status;
const postId = post.headers.get("x-typesafe-request-id");
await post.json();
await handle.close();
const events = readFileSync(logPath, "utf8").split("\n").filter((l) => l.trim().startsWith("{"))
  .map((l) => JSON.parse(l)).filter((entry) => typeof entry.event === "string");
const result = {
  put: methodIds[0], delete: methodIds[1], postStatus, postId,
  events: events.map((entry) => ({ event: entry.event, request_id: entry.request_id, route: entry.route })),
  methodIdsLogged: events.some((entry) => methodIds.some((m) => m.headerId === entry.request_id)),
  shutdownHasRequestId: events.some((entry) => entry.event === "shutdown" && "request_id" in entry),
};
console.log(JSON.stringify(result));
rmSync(dir, { recursive: true, force: true });
const failed = methodIds.some((m) => m.status !== 405 || !/^ws1-[0-9a-f]{12}$/.test(m.headerId ?? ""))
  || postStatus !== 200 || !/^ws1-[0-9a-f]{12}$/.test(postId ?? "")
  || result.methodIdsLogged !== false || result.shutdownHasRequestId !== false
  || events.filter((entry) => entry.event === "request_start" && entry.route === "/v1/evaluate").length !== 1;
if (failed) { console.log(`method proof failed: ${JSON.stringify(result)}`); process.exit(1); }
DRIVER

cat >"$drivers/bounds.mjs" <<'DRIVER'
// Byte counting including the newline: exact fit, one byte over, multibyte, oversized, owner-only.
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { appendLifecycleLine } from "../../../src/warden-s1-log.js";

const root = resolve(import.meta.dirname, "../../..");
const dir = join(root, "build/scratch/onnx-logproof/bounds-drive");
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
const cap = 1024;
const logPath = join(dir, "lifecycle.log");
const backupPath = `${logPath}.1`;
const bytes = (text) => Buffer.byteLength(`${text}\n`, "utf8");
const sizeOf = (p) => (existsSync(p) ? statSync(p).size : null);
const line = "x".repeat(200);
appendLifecycleLine(logPath, line, cap);
const mode = statSync(logPath).mode & 0o777;
writeFileSync(logPath, "f".repeat(cap - bytes(line)));
appendLifecycleLine(logPath, line, cap);
const exactFit = { active: sizeOf(logPath), backup: sizeOf(backupPath) };
writeFileSync(logPath, "f".repeat(cap - bytes(line) + 1));
appendLifecycleLine(logPath, line, cap);
const overflow = { active: sizeOf(logPath), backup: sizeOf(backupPath) };
const multibyte = `${"á".repeat(300)}→`;
rmSync(backupPath, { force: true });
writeFileSync(logPath, "f".repeat(cap - Buffer.byteLength(multibyte, "utf8") + 2));
appendLifecycleLine(logPath, multibyte, cap);
const multibyteResult = { active: sizeOf(logPath), backup: sizeOf(backupPath) !== null, expected: bytes(multibyte) };
const oversized = "o".repeat(cap + 500);
rmSync(backupPath, { force: true });
writeFileSync(logPath, "seed\n");
appendLifecycleLine(logPath, oversized, cap);
const oversizedResult = { active: sizeOf(logPath), expected: bytes(oversized), whole: readFileSync(logPath, "utf8") === `${oversized}\n` };
const result = { mode: mode.toString(8), exactFit, overflow, multibyteResult, oversizedResult };
console.log(JSON.stringify(result));
rmSync(dir, { recursive: true, force: true });
const failed = result.mode !== "600" || exactFit.backup !== null || exactFit.active !== cap
  || overflow.backup !== cap - bytes(line) + 1 || overflow.active !== bytes(line)
  || multibyteResult.backup !== true || multibyteResult.active !== multibyteResult.expected
  || oversizedResult.active !== oversizedResult.expected || oversizedResult.whole !== true;
if (failed) { console.log(`bounds proof failed: ${JSON.stringify(result)}`); process.exit(1); }
DRIVER

run epipe
run rotation
run method
run bounds

grep -q '"status":200' "$evidence/epipe.out" && log "ok: the request returned 200 across a broken stdout pipe" || fail "the EPIPE proof did not record a 200"
grep -q '"code":0' "$evidence/epipe.out" && log "ok: the worker exited 0 on its idle timeout, not from a write error" || fail "the worker still exits on a write error"
grep -q '"rotatedLive":true' "$evidence/rotation.out" && log "ok: a 1 KiB cap rotates live and keeps a backup" || fail "no live rotation"
grep -q '"shutdownHasRequestId":false' "$evidence/method.out" && log "ok: the shutdown line carries no request id" || fail "the shutdown line carries a request id"

log "PASS: ONNX lifecycle logs stay bounded, a piped stdout EPIPE drops only a line, and only POST is logged; evidence in $evidence"
