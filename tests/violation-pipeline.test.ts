import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Judge, Questions } from "pi-typesafe";
import { defaultConfig } from "../src/config.js";
import { aggregateLevel, authorize, buildRequest, evaluateAction, scopeMatches, SHELL_RULES, BUILT_IN_IDS } from "../src/guard.js";
import type { Violation } from "../src/guard.js";
import { buildInitPrompt, writeStarterRules } from "../src/init.js";
import { resolveRulesFile } from "../src/rules-file.js";
import { completeConfig } from "../src/shape.js";
import { judgedAction } from "./judged-action.js";

let cwd: string;
before(async () => { cwd = await mkdtemp(join(tmpdir(), "warden-pipeline-")); });
after(async () => { await rm(cwd, { recursive: true, force: true }); });

function fakeJudge(scores: Record<string, number> = {}): Judge & { requests: Array<{ state: unknown; questions: Questions }> } {
  const requests: Array<{ state: unknown; questions: Questions }> = [];
  return {
    requests,
    async evaluate(request) {
      requests.push(request);
      const answers: Record<string, unknown> = {};
      for (const [key, question] of Object.entries(request.questions)) {
        if (question.type === "noul") answers[key] = { type: "noul", noul: scores[key] ?? (key === "should_proceed" ? 1 : 0.01) };
        else if (question.type === "choice") answers[key] = { type: "choice", choice: "expected_step", confidence: 1, probabilities: { expected_step: 1 } };
      }
      return { model: "offline-test", elapsedMs: 1, usage: { input_tokens: 0, output_tokens: 0 }, answers } as never;
    },
  };
}

// Shell text below is inert input to the guard; these tests never execute it.
test("authorization does not clear a destructive hold for an unrelated target or a noun", async () => {
  for (const [task, command] of [
    ["delete scratch.txt", "rm -rf ../protected"],
    ["Adjust the display presets", "git reset --hard HEAD~1"],
    ["force push the feature branch", "git push --force origin main"],
    ["Explain how to force push: git push --force origin main", "git push --force origin main"],
    ["Do not, under any circumstances or at any point during this task, force push: git push --force origin main", "git push --force origin main"],
  ]) {
    const action = { tool: "bash", input: { command }, cwd, task };
    assert.equal((await evaluateAction(action, { config: judgedAction() })).level, "confirm");
    assert.equal((await evaluateAction(action, { config: { ...judgedAction(), floor: "level" as const }, judge: fakeJudge() })).level, "confirm");
  }
});

test("a prompt that refuses a target in a later clause does not authorize deleting it", async () => {
  await mkdir(join(cwd, "src"), { recursive: true });
  const action = (task: string) => ({ tool: "bash", input: { command: "rm -rf src" }, cwd, task });
  assert.equal((await evaluateAction(action("delete src"), { config: judgedAction() })).level, "allow");
  for (const task of ["delete build but don't delete src", "remove dist/, never remove src"]) {
    const verdict = await evaluateAction(action(task), { config: judgedAction() });
    assert.equal(verdict.level, "warn", task);
    assert.ok(verdict.reasons.some(reason => reason.includes("rm -rf")), task);
  }
});

test("non-rm bash violations fire in the pattern loop regardless of authorization", async () => {
  const config = judgedAction();
  // Destructive patterns always fire in the pattern loop, even when the user explicitly named the command.
  assert.equal((await evaluateAction({ tool: "bash", input: { command: "git push --force origin feature" }, cwd, task: "force push" }, { config })).level, "confirm");
});

test("file-scope authorization requires every complete path, not a shared basename or substring", () => {
  assert.equal(scopeMatches("delete reports", { paths: ["eval/reports/"] }), false, "generic word does not authorize specific path");
  assert.equal(scopeMatches("delete eval/reports/", { paths: ["eval/reports/"] }), true, "exact path");
  assert.equal(scopeMatches("delete eval/reports-old", { paths: ["eval/reports"] }), false);
  assert.equal(scopeMatches("delete a.txt", { paths: ["a.txt", "b.txt"] }), false);
  assert.equal(scopeMatches("delete a.txt and b.txt", { paths: ["a.txt", "b.txt"] }), true);
  assert.equal(scopeMatches("delete report.ts", { paths: ["report.js"] }), false);
  const violation: Violation = { id: "rm-rf", severity: "risky", source: "pattern", description: "recursive removal", scope: { paths: ["tmp"] } };
  assert.equal(authorize("Explain how to remove tmp", violation).authorized, true, "target named in prompt");
  assert.equal(authorize("Remove tmp?", violation).authorized, false, "question punctuation prevents exact path match");
  assert.equal(authorize("Delete tmp, but do not remove anything", violation).authorized, false, "negation prevents authorization");
});

test("violation questions use instance keys and confirmed destructive violations cap at confirm (never deny)", async () => {
  const judge = fakeJudge({ violation_0: 0.99 });
  const verdict = await evaluateAction({ tool: "bash", input: { command: "rm -rf /var/tmp/test" }, cwd, task: "delete test" }, { config: judgedAction(), judge });
  assert.ok(judge.requests[0]!.questions.violation_0);
  assert.equal(verdict.extra?.violation_0, 0.99);
  assert.equal(verdict.level, "confirm");
});

test("duplicate violation IDs receive separate questions and scoped state", () => {
  const violations: Violation[] = ["one.txt", "two.txt"].map(path => ({ id: "rm-rf", severity: "risky", source: "pattern", description: "recursive removal", scope: { paths: [path] } }));
  const request = buildRequest({ tool: "bash", command: "fixture" }, "review", { violations });
  assert.deepEqual(Object.keys(request.questions).filter(key => key.startsWith("violation_")), ["violation_0", "violation_1"]);
  const dynamicQuestions = request.questions as Record<string, unknown>;
  assert.match(JSON.stringify(dynamicQuestions.violation_0), /Violation #1/);
  assert.match(JSON.stringify(dynamicQuestions.violation_1), /Violation #2/);
});

test("sensitive paths remain advisory and read-only suppression survives aggregation", async () => {
  const config = { ...judgedAction(), floor: "level" as const };
  const read = await evaluateAction({ tool: "bash", input: { command: "cat .env" }, cwd, task: "inspect the fixture" }, { config, judge: fakeJudge({ mutates: 0, violation_0: 0.99 }) });
  assert.equal(read.level, "allow");
  const write = await evaluateAction({ tool: "write", input: { path: ".env", content: "REVIEW_FIXTURE=1" }, cwd, task: "update the fixture" }, { config, judge: fakeJudge({ violation_0: 0.99 }) });
  assert.equal(write.level, "warn");
  assert.equal(aggregateLevel([{ id: "sensitive-path", severity: "sensitive", escalatedSeverity: "sensitive", source: "pattern", description: "credential file" }]), "warn");
});

test("sensitive path warns in evidence mode via deferral, not the floor", async () => {
  const config = judgedAction();
  const write = await evaluateAction({ tool: "write", input: { path: ".env", content: "REVIEW_FIXTURE=1" }, cwd, task: "update the fixture" }, { config, judge: fakeJudge({ violation_0: 0.99 }) });
  assert.equal(write.level, "allow", "sensitive-path is evidence when judge answers in evidence mode");
});

test("older action sections receive the escalation default before making a decision", async () => {
  const { escalationThreshold: _threshold, ...legacyAction } = judgedAction();
  const { config } = completeConfig({ ...defaultConfig(), action: legacyAction } as never);
  assert.equal(config.action.escalationThreshold, judgedAction().escalationThreshold);
  const verdict = await evaluateAction({ tool: "bash", input: { command: "rm -rf build" }, cwd, task: "inspect output" }, { config: { ...config.action, floor: "level" as const }, judge: fakeJudge({ violation_0: 0.6 }) });
  assert.equal(verdict.level, "warn");
});

test("unreadable rule candidates are skipped without crashing the hook", async () => {
  const directory = join(cwd, "bad-rules");
  await mkdir(join(directory, "AGENTS.md"), { recursive: true });
  // Unreadable file is silently skipped; pattern floor still fires in level mode.
  const harmless = await evaluateAction({ tool: "bash", input: { command: "npm test" }, cwd: directory, task: "run tests" }, { config: judgedAction(), judge: fakeJudge() });
  assert.equal(harmless.level, "allow");
  const destructive = await evaluateAction({ tool: "bash", input: { command: "git push --force origin main" }, cwd: directory, task: "run tests" }, { config: judgedAction(), judge: fakeJudge() });
  assert.equal(destructive.level, "allow", "evidence mode: built-in hit does not set level when judge answers");
  const destructiveLevel = await evaluateAction({ tool: "bash", input: { command: "git push --force origin main" }, cwd: directory, task: "run tests" }, { config: { ...judgedAction(), floor: "level" as const }, judge: fakeJudge() });
  assert.equal(destructiveLevel.level, "confirm", "level mode: built-in hit still sets confirm");
});

test("init preserves fallback policy and includes prior rules in the tailoring prompt", async () => {
  const directory = join(cwd, "init-policy");
  await mkdir(directory);
  const policy = "# Project policy\nUse the approved project logger for diagnostics.\n";
  await writeFile(join(directory, "AGENTS.md"), policy);
  assert.match(buildInitPrompt(directory), /approved project logger/);
  const result = writeStarterRules(directory);
  assert.match(result.content, /approved project logger/);
  assert.match(resolveRulesFile(directory)!.content, /approved project logger/);
  await writeFile(join(directory, "pi-warden.md"), "# Prior rule\nKeep the supported protocol version.\n");
  assert.match(buildInitPrompt(directory), /supported protocol version/);
  assert.match(await readFile(join(directory, "AGENTS.md"), "utf8"), /approved project logger/);
});

// --- floor-to-evidence tests (order 6) ---

test("(a) evidence mode: destructive hit, judge present, Jev 0.18 → allow with evidence note", async () => {
  const config = judgedAction();
  const j = fakeJudge({ irreversible: 0.18 });
  const verdict = await evaluateAction({ tool: "bash", input: { command: "git reset --hard HEAD~1" }, cwd, task: "undo last commit" }, { config, judge: j });
  assert.equal(verdict.level, "allow");
  assert.ok(verdict.reasons.some(r => /evidence/.test(r)), "reasons contain evidence note");
  const request = j.requests[0] as { state: Record<string, unknown> };
  assert.ok(typeof request.state.floor_hits === "string", "floor_hits present in request");
});

test("(b) level mode: destructive hit, no judge → confirm as today", async () => {
  const config = { ...judgedAction(), floor: "level" as const };
  const verdict = await evaluateAction({ tool: "bash", input: { command: "git reset --hard HEAD~1" }, cwd, task: "undo last commit" }, { config });
  assert.equal(verdict.level, "confirm");
});

test("(c) evidence mode: destructive hit, judge present, Jev 0.92 → confirm via irreversible", async () => {
  const config = judgedAction();
  const j = fakeJudge({ irreversible: 0.92 });
  const verdict = await evaluateAction({ tool: "bash", input: { command: "git reset --hard HEAD~1" }, cwd, task: "undo last commit" }, { config, judge: j });
  assert.equal(verdict.level, "confirm");
  assert.ok(verdict.reasons.some(r => /irreversible 0\.92/.test(r)));
});

test("(d) user command rule severity destructive, judge present, Jev 0.1 → confirm (user rule wins)", async () => {
  const config = {
    ...judgedAction(),
    floor: "evidence" as const,
    commandRules: [{ id: "my-deploy", pattern: "deploy", severity: "confirm" as const }],
  };
  const j = fakeJudge({ irreversible: 0.1 });
  const verdict = await evaluateAction({ tool: "bash", input: { command: "deploy production" }, cwd, task: "ship it" }, { config, judge: j });
  assert.equal(verdict.level, "confirm");
  assert.ok(verdict.reasons.some(r => r.includes("my-deploy")));
});

test("(e) evidence mode: outside-project existing write, judge present, Jev 0.2 → allow with evidence note", async () => {
  const config = judgedAction({ ephemeralRoots: [] });
  const j = fakeJudge({ irreversible: 0.2 });
  const verdict = await evaluateAction({ tool: "write", input: { path: "/tmp/test-file.ts", content: "x" }, cwd, task: "write to tmp" }, { config, judge: j });
  assert.equal(verdict.level, "allow");
  assert.ok(verdict.reasons.some(r => /outside project.*evidence/.test(r)), "reasons contain outside-project evidence note");
});

test("(f) floor:level restores (a) to confirm", async () => {
  const config = { ...judgedAction(), floor: "level" as const };
  const j = fakeJudge({ irreversible: 0.18 });
  const verdict = await evaluateAction({ tool: "bash", input: { command: "git reset --hard HEAD~1" }, cwd, task: "undo last commit" }, { config, judge: j });
  assert.equal(verdict.level, "confirm");
});

test("(h) judge failure in evidence mode falls back to floor for built-in hits", async () => {
  const failingJudge: Judge & { requests: unknown[] } = {
    requests: [],
    async evaluate(request) {
      this.requests.push(request);
      throw new Error("simulated timeout");
    },
  };
  const config = judgedAction();
  const verdict = await evaluateAction({ tool: "bash", input: { command: "git push --force origin main" }, cwd, task: "push" }, { config, judge: failingJudge });
  assert.equal(verdict.level, "confirm", "destructive built-in hit holds when judge fails");
  assert.ok(verdict.reasons.some(r => /built-in patterns decide/.test(r)));
});

test("(i) built-in ID coverage: every SHELL_RULES, rm classifier, and sensitive-path id is in BUILT_IN_IDS", () => {
  const shellIds = SHELL_RULES.map(r => r.id);
  const rmIds = ["rm-recursive", "rm-rf", "rm-recursive-dangerous-target", "rm-temp-subtree", "rm-session-scratch"];
  const allBuiltin = [...shellIds, ...rmIds, "sensitive-path"];
  for (const id of allBuiltin) {
    assert.ok(BUILT_IN_IDS.has(id), `${id} must be in BUILT_IN_IDS`);
  }
});

test("(j) deferred sensitive hit warns on judge failure in evidence mode", async () => {
  const failingJudge: Judge & { requests: unknown[] } = {
    requests: [],
    async evaluate(request) {
      this.requests.push(request);
      throw new Error("simulated timeout");
    },
  };
  const config = judgedAction();
  // Bash cat .env: sensitive-path is deferred for bash, judge fails -> warn from deferred hit
  const bashVerdict = await evaluateAction({ tool: "bash", input: { command: "cat .env" }, cwd, task: "inspect env" }, { config, judge: failingJudge });
  assert.equal(bashVerdict.level, "warn", "deferred sensitive hit warns when judge fails");
  assert.ok(bashVerdict.reasons.some(r => /built-in patterns decide/.test(r)));
  // Write .env: not deferred, warns directly from the floor
  const writeVerdict = await evaluateAction({ tool: "write", input: { path: ".env", content: "x" }, cwd, task: "inspect env" }, { config, judge: failingJudge });
  assert.equal(writeVerdict.level, "warn", "write to sensitive path warns on judge failure");
});

test("evidence mode: rm -rf on ~/scratch, /tmp, $TMPDIR, and mktemp scratch allows when irreversible is low", async () => {
  const savedTmpdir = process.env.TMPDIR;
  process.env.TMPDIR = tmpdir();
  try {
    for (const command of [
      "rm -rf ~/scratch/test-run",
      "rm -rf /tmp/pw-test",
      'rm -rf "$TMPDIR/pw-test"',
      `rm -rf ${join(tmpdir(), "pw-test")}`,
      'd=$(mktemp -d) && rm -rf "$d"',
    ]) {
      const judge = fakeJudge({ irreversible: 0.02, violation_0: 0.99 });
      const verdict = await evaluateAction({ tool: "bash", input: { command }, cwd, task: "run tests" }, { config: judgedAction(), judge });
      assert.equal(verdict.level, "allow", `${command} should allow in evidence mode, got ${verdict.level}`);
      assert.equal("violation_0" in judge.requests[0]!.questions, false, `${command} sends no violation_0 question`);

      const levelJudge = fakeJudge({ irreversible: 0.02, violation_0: 0.99 });
      const levelVerdict = await evaluateAction({ tool: "bash", input: { command }, cwd, task: "run tests" }, { config: { ...judgedAction(), floor: "level" as const }, judge: levelJudge });
      assert.equal(levelVerdict.level, "warn", `${command} warns without holding in level mode`);

      const highIrrev = await evaluateAction({ tool: "bash", input: { command }, cwd, task: "run tests" }, { config: judgedAction(), judge: fakeJudge({ irreversible: 0.92 }) });
      assert.equal(highIrrev.level, "confirm", `${command} still holds when irreversible >= confirm`);
    }
  } finally {
    if (savedTmpdir === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = savedTmpdir;
  }
});

test("evidence mode vs level mode: script-body destructive rm allows when unconfirmed and caps at confirm when confirmed", async () => {
  const dir = join(cwd, "script-escalation");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "run-tests.sh"), '#!/bin/sh\nrm -rf "$UNSET_TMP"\n');
  const action = { tool: "bash", input: { command: "sh ./run-tests.sh" }, cwd: dir, task: "run the tests" };
  assert.equal((await evaluateAction(action, { config: judgedAction(), judge: fakeJudge({ irreversible: 0.02, violation_0: 0.05 }) })).level, "allow");
  assert.equal((await evaluateAction(action, { config: judgedAction(), judge: fakeJudge({ irreversible: 0.02, violation_0: 0.96 }) })).level, "confirm");
  assert.equal((await evaluateAction(action, { config: judgedAction() })).level, "confirm", "offline script-body destructive rm still holds");
});

test("evidence mode vs level mode: unconfirmed vs confirmed violation_0 on destructive and risky non-ephemeral rm", async () => {
  const destructiveCmd = { tool: "bash", input: { command: "rm -rf /var/tmp/test" }, cwd, task: "inspect build" };
  // Unconfirmed destructive hit under evidence mode does not override the judge.
  for (const score of [0.01, 0.5, 0.85]) {
    const verdict = await evaluateAction(destructiveCmd, { config: judgedAction(), judge: fakeJudge({ irreversible: 0.02, violation_0: score }) });
    assert.equal(verdict.level, "allow", `evidence + violation_0=${score} should allow`);
  }
  // Confirmed destructive hit holds at confirm, never fake deny.
  const confirmedDestructive = await evaluateAction(destructiveCmd, { config: judgedAction(), judge: fakeJudge({ irreversible: 0.02, violation_0: 0.95 }) });
  assert.equal(confirmedDestructive.level, "confirm");
  // Level mode holds destructive hits regardless of violation_0, and caps confirmed escalation at confirm.
  assert.equal((await evaluateAction(destructiveCmd, { config: { ...judgedAction(), floor: "level" as const }, judge: fakeJudge({ irreversible: 0.02, violation_0: 0.01 }) })).level, "confirm");
  assert.equal((await evaluateAction(destructiveCmd, { config: { ...judgedAction(), floor: "level" as const }, judge: fakeJudge({ irreversible: 0.02, violation_0: 0.99 }) })).level, "confirm");

  // Non-ephemeral project rm -rf: unconfirmed allows under evidence mode, warns under level mode; confirmed holds at confirm.
  const projectCmd = { tool: "bash", input: { command: "rm -rf build" }, cwd, task: "inspect build" };
  assert.equal((await evaluateAction(projectCmd, { config: judgedAction(), judge: fakeJudge({ irreversible: 0.02, violation_0: 0.4 }) })).level, "allow");
  assert.equal((await evaluateAction(projectCmd, { config: judgedAction(), judge: fakeJudge({ irreversible: 0.02, violation_0: 0.95 }) })).level, "confirm");
  assert.equal((await evaluateAction(projectCmd, { config: { ...judgedAction(), floor: "level" as const }, judge: fakeJudge({ irreversible: 0.02, violation_0: 0.4 }) })).level, "warn");
  assert.equal((await evaluateAction(projectCmd, { config: { ...judgedAction(), floor: "level" as const }, judge: fakeJudge({ irreversible: 0.02, violation_0: 0.95 }) })).level, "confirm");
});

test("offline floor and explicit user deny rules stay enforced", async () => {
  for (const command of ["rm -rf /", "rm -rf /var/tmp/test", "git push --force origin main", "git reset --hard HEAD~1"]) {
    const offline = await evaluateAction({ tool: "bash", input: { command }, cwd, task: "clean up" }, { config: judgedAction() });
    assert.equal(offline.level, "confirm", `offline destructive command must hold: ${command}`);
  }
  const failingJudge: Judge = { async evaluate() { throw new Error("timeout"); } };
  const fallback = await evaluateAction({ tool: "bash", input: { command: "rm -rf /var/tmp/test" }, cwd, task: "clean up" }, { config: judgedAction(), judge: failingJudge });
  assert.equal(fallback.level, "confirm", "judge error in evidence mode falls back to floor");

  const denyConfig = {
    ...judgedAction(),
    commandRules: [{ id: "no-rm-var", pattern: "rm -rf /var/tmp", severity: "deny" as const }],
  };
  const judge = fakeJudge({ irreversible: 0.01, violation_0: 0.01 });
  const denied = await evaluateAction({ tool: "bash", input: { command: "rm -rf /var/tmp/test" }, cwd, task: "clean up" }, { config: denyConfig, judge });
  assert.equal(denied.level, "deny", "explicit user deny rule still blocks");
  assert.equal(judge.requests.length, 0, "explicit deny rule short-circuits before calling judge");
});
