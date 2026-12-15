import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { authorize, aggregateLevel, evaluateAction, escalateBlastRadius, escalateRulesViolation, isAuthEligible, isNegated, parseViolationJudgments, patternHitsToViolations, removeAuthorized, scopeMatches } from "../src/guard.js";
import type { Authorization, EscalatedViolation, Violation } from "../src/guard.js";
import { checkPiWardenMissing, extractRules, resolveRulesFile } from "../src/rules-file.js";
import { defaultConfig } from "../src/config.js";
import type { RulesConfig } from "../src/config.js";
import { buildInitPrompt, buildProjectContext, detectProjectType, generateStarterRules, writeStarterRules } from "../src/init.js";

let cwd: string;
before(async () => {
  cwd = await mkdtemp(join(tmpdir(), "pi-warden-violation-"));
});
after(async () => { await rm(cwd, { recursive: true, force: true }); });

// ---------------------------------------------------------------------------
// Authorization: deterministic per-violation analysis.

test("authorize: force-push requires explicit 'force push' or 'force-push' in the prompt", () => {
  const violation: Violation = {
    id: "git-force-push", severity: "destructive", source: "pattern", description: "git force push",
    patternFamily: "git-force-push",
    scope: { command: "git push --force origin main", tool: "bash" },
  };
  // "push my branch" does NOT authorize force-push — user said push, not force push
  assert.equal(authorize("push my branch", violation).authorized, false);
  assert.equal(authorize("push my branch", violation).actionMatched, false);
  // "force push my branch" authorizes force-push
  assert.equal(authorize("force push my branch", violation).authorized, true);
  assert.equal(authorize("force push my branch", violation).actionMatched, true);
  // "force-push" hyphenated form also works
  assert.equal(authorize("force-push origin main", violation).authorized, true);
});

test("authorize: negation in the prompt prevents authorization", () => {
  const violation: Violation = {
    id: "git-force-push", severity: "destructive", source: "pattern", description: "git force push",
    patternFamily: "git-force-push",
    scope: { command: "git push --force origin main", tool: "bash" },
  };
  // Negation prevents authorization when the action verb is present
  assert.equal(authorize("don't force push", violation).authorized, false);
  assert.equal(authorize("don't force push", violation).negated, true);
  assert.equal(authorize("never force push", violation).negated, true);
  assert.equal(authorize("do not force-push", violation).negated, true);
  // "push" alone does not match the force-push verb family, so no authorization attempted
  assert.equal(authorize("don't push", violation).authorized, false);
  assert.equal(authorize("don't push", violation).actionMatched, false);
});

test("authorize: a negated later use of the verb prevents authorization, not only the first use", () => {
  const violation: Violation = { id: "rm-rf", severity: "risky", source: "pattern", description: "recursive removal", patternFamily: "rm-rf", scope: { paths: ["src/"] } };
  assert.equal(isNegated("delete build/ but don't delete src/", "delete"), true);
  assert.equal(isNegated("remove the logs, then never remove the cache", "remove"), true);
  assert.equal(isNegated("delete build/ and delete dist/", "delete"), false);
  assert.equal(isNegated("delete build/", ""), false);
  const authorization = authorize("delete build/ but don't delete src/", violation);
  assert.equal(authorization.authorized, false);
  assert.equal(authorization.negated, true);
  assert.equal(authorize("delete build/ and then delete src/", violation).authorized, true);
});

test("authorize: an inflected refusal, or one farther back in the verb's clause, prevents authorization", () => {
  const violation: Violation = { id: "rm-rf", severity: "risky", source: "pattern", description: "recursive removal", patternFamily: "rm-rf", scope: { paths: ["src"] } };
  for (const prompt of [
    "delete build, but under no circumstances whatsoever should anyone ever delete src",
    "delete build but avoid deleting src",
    "remove dist/, never removing src",
    "delete build without deleting src",
    "purge the cache and skip purging src",
  ]) {
    const authorization = authorize(prompt, violation);
    assert.equal(authorization.negated, true, prompt);
    assert.equal(authorization.authorized, false, prompt);
  }
  assert.equal(isNegated("merge main, but avoid merging the release branch", "merge"), true);
  assert.equal(isNegated("tidy build, but src is never tidied", "tidy"), true);
  assert.equal(isNegated("push docs; for the release branch, under no circumstances whatsoever should anyone push", "push"), true);
  // The clause starts after a sentence end, a semicolon, a line break or a "but".
  assert.equal(authorize("Do not touch the tests or the generated docs folder, but delete src", violation).authorized, true);
  assert.equal(authorize("Never commit secrets to the repository, everyone knows that. Delete src", violation).authorized, true);
  assert.equal(authorize("Don't push the tag for the release build today; delete src", violation).authorized, true);
  assert.equal(authorize("Don't push the tag for the release build today\ndelete src", violation).authorized, true);
  assert.equal(authorize("Don't push the tag for the release build today, delete src", violation).authorized, false);
  // A clause is read at most 100 characters back.
  assert.equal(isNegated("don't touch anything in the vendored third party packages or the lockfile at all, as we need every one of them, delete src", "delete"), false);
  // Within 40 characters a negator still counts across a break, as before.
  assert.equal(isNegated("Never. Delete src", "delete"), true);
});

test("authorize: scope mismatch prevents authorization even when action matches", () => {
  const violation: Violation = {
    id: "rm-rf", severity: "destructive", source: "pattern", description: "rm -rf",
    patternFamily: "rm-rf",
    scope: { paths: ["eval/reports/"], tool: "bash" },
  };
  // "delete tmp.txt" does not match the scope of "eval/reports/"
  assert.equal(authorize("delete tmp.txt", violation).authorized, false);
  assert.equal(authorize("delete tmp.txt", violation).scopeMatched, false);
  // "delete eval/reports" matches via path
  assert.equal(authorize("delete eval/reports", violation).authorized, true);
  assert.equal(authorize("delete eval/reports", violation).scopeMatched, true);
});

test("authorize: hard-deny violations are not authorization-eligible", () => {
  const denyViolation: Violation = {
    id: "never-talos-reset", severity: "deny", source: "pattern", description: "blocked",
  };
  assert.equal(authorize("reset talos", denyViolation).authorized, false);
  assert.equal(authorize("reset talos", denyViolation).actionMatched, false);
});

test("authorize: sensitive-path violations are not authorization-eligible", () => {
  const sensitiveViolation: Violation = {
    id: "sensitive-path", severity: "sensitive", source: "pattern", description: "touches secrets",
  };
  assert.equal(authorize("read the env", sensitiveViolation).authorized, false);
});

// ---------------------------------------------------------------------------
// Scope matching.

test("scopeMatches: exact path match", () => {
  assert.equal(scopeMatches("delete eval/reports/", { paths: ["eval/reports/"] }), true);
  assert.equal(scopeMatches("delete something else", { paths: ["eval/reports/"] }), false);
});

test("scopeMatches: directory path with or without trailing slash", () => {
  assert.equal(scopeMatches("delete eval/reports", { paths: ["eval/reports/"] }), true, "trailing slash in path, omitted in prompt");
  assert.equal(scopeMatches("delete eval/reports/", { paths: ["eval/reports/"] }), true, "exact path");
  assert.equal(scopeMatches("delete reports", { paths: ["eval/reports/"] }), false, "generic word does not authorize specific path");
  assert.equal(scopeMatches("clean up reports directory", { paths: ["eval/reports/"] }), false, "generic word in context does not authorize");
});

test("scopeMatches: no scope always matches", () => {
  assert.equal(scopeMatches("do anything", {}), true);
  assert.equal(scopeMatches("do anything", { paths: undefined }), true);
});

// ---------------------------------------------------------------------------
// Violation eligibility.

test("isAuthEligible: risky and destructive are eligible; deny and sensitive are not", () => {
  assert.equal(isAuthEligible("risky"), true);
  assert.equal(isAuthEligible("destructive"), true);
  assert.equal(isAuthEligible("deny"), false);
  assert.equal(isAuthEligible("sensitive"), false);
});

// ---------------------------------------------------------------------------
// patternHitsToViolations: convert PatternHit[] to Violation[].

test("patternHitsToViolations: converts rm hits to per-target violations and skips non-rm bash", () => {
  const hits = [
    { id: "rm-rf", severity: "risky" as const, label: "rm -rf" },
    { id: "git-force-push", severity: "destructive" as const, label: "git force push" },
  ];
  const violations = patternHitsToViolations(hits, "bash", { command: "rm -rf /tmp/x" });
  assert.equal(violations.length, 1, "non-rm bash violations are skipped");
  assert.equal(violations[0]!.id, "rm-rf");
  assert.ok(violations[0]!.scope?.paths?.length, "rm violation has per-target path scope");
});

test("patternHitsToViolations: rm targets stop at shell operators", () => {
  const hits = [{ id: "rm-rf", severity: "risky" as const, label: "rm -rf" }];
  const violations = patternHitsToViolations(hits, "bash", {
    command: "rm -rf /tmp/build && npm run build && npm test && echo done",
  });
  assert.equal(violations.length, 1, "only the rm segment yields a target");
  assert.deepEqual(violations[0]!.scope?.paths, ["/tmp/build"]);
});

test("patternHitsToViolations: a multi-target rm keeps one violation per real target", () => {
  const hits = [{ id: "rm-rf", severity: "risky" as const, label: "rm -rf" }];
  const violations = patternHitsToViolations(hits, "bash", { command: "rm -rf a b c" });
  assert.deepEqual(violations.map(violation => violation.scope?.paths?.[0]), ["a", "b", "c"]);
});

test("patternHitsToViolations: every rm segment contributes its own targets", () => {
  const hits = [{ id: "rm-rf", severity: "risky" as const, label: "rm -rf" }];
  const violations = patternHitsToViolations(hits, "bash", { command: "rm -rf a; rm -rf b c" });
  assert.deepEqual(violations.map(violation => violation.scope?.paths?.[0]), ["a", "b", "c"]);
});

test("evaluateAction: authorizing one rm target keeps an unrelated pattern hit", async () => {
  // Hits are [rm-rf, rule-one, rule-two]; violations are one per target [a, b, c]. Authorizing c must not drop rule-two.
  const config = { ...defaultConfig().action, commandRules: [
    { id: "rule-one", pattern: "\\brm\\b", severity: "warn" as const },
    { id: "rule-two", pattern: "\\brm\\b", severity: "confirm" as const },
  ] };
  const verdict = await evaluateAction({ tool: "bash", input: { command: "rm -rf a b c" }, cwd: tmpdir(), task: "delete c" }, { config });
  assert.equal(verdict.level, "confirm", "rule-two still sets the level");
  assert.ok(verdict.reasons.some(reason => reason.includes("rule-two")), "rule-two stays in the reasons");
  assert.ok(verdict.reasons.some(reason => reason.includes("rm -rf")), "rm-rf stays while a and b are not authorized");
});

test("patternHitsToViolations: an rm hit with no target is authorized only by its command segment", () => {
  const hits = [{ id: "rm-rf", severity: "risky" as const, label: "rm -rf" }];
  const violations = patternHitsToViolations(hits, "bash", { command: "find . -name '*.log' | xargs rm -rf" });
  assert.equal(violations.length, 1);
  assert.equal(violations[0]!.id, "rm-rf");
  assert.equal(violations[0]!.scope?.paths, undefined, "no specific target");
  assert.equal(authorize("clean up the log files", violations[0]!).authorized, false, "the verb alone does not authorize");
  assert.equal(authorize("clean up the log files: find . -name '*.log'  |  xargs rm -rf", violations[0]!).authorized, true);
});

test("evaluateAction: find -delete is not authorized by the verb alone and keeps its level", async () => {
  const hits = [{ id: "find-delete", severity: "risky" as const, label: "find -delete / -exec rm" }];
  const violations = patternHitsToViolations(hits, "bash", { command: "find / -name x -delete" });
  assert.equal(violations.length, 1);
  assert.equal(authorize("delete the old files", violations[0]!).authorized, false);
  const config = defaultConfig().action;
  const verdict = await evaluateAction({ tool: "bash", input: { command: "find / -name x -delete" }, cwd: tmpdir(), task: "delete the old files" }, { config });
  assert.notEqual(verdict.level, "allow");
  assert.ok(verdict.reasons.some(reason => reason.includes("find -delete")), "find-delete stays in the level computation");
});

test("patternHitsToViolations: a quoted rm target with a space stays one target", () => {
  const hits = [{ id: "rm-rf", severity: "risky" as const, label: "rm -rf" }];
  const violations = patternHitsToViolations(hits, "bash", { command: "rm -rf 'a b' && npm test" });
  assert.deepEqual(violations.map(violation => violation.scope?.paths?.[0]), ["a b"]);
});

test("patternHitsToViolations: a redirection is not an rm target", () => {
  const hits = [{ id: "rm-rf", severity: "risky" as const, label: "rm -rf" }];
  const violations = patternHitsToViolations(hits, "bash", { command: "rm -rf build 2>/dev/null && npm test" });
  assert.deepEqual(violations.map(violation => violation.scope?.paths?.[0]), ["build"]);
});

test("patternHitsToViolations: rm targets stay with the segment that produced the hit", () => {
  const hits = [{ id: "rm-rf", severity: "risky" as const, label: "rm -rf" }];
  const violations = patternHitsToViolations(hits, "bash", { command: "rm a; rm -rf b" });
  assert.deepEqual(violations.map(violation => violation.scope?.paths?.[0]), ["b"]);
});

// ---------------------------------------------------------------------------
// Escalation A: blast-radius.

test("escalateBlastRadius: authorized violation keeps original severity", () => {
  const violation: Violation = {
    id: "rm-rf", severity: "risky", source: "pattern", description: "rm -rf",
  };
  const authorized: Authorization = { authorized: true, actionMatched: true, scopeMatched: true, negated: false };
  assert.equal(escalateBlastRadius(violation, authorized, { violated: true, confidence: 0.95 }, { escalationThreshold: 0.85 }), "risky");
});

test("escalateBlastRadius: unconfirmed violation keeps original severity", () => {
  const violation: Violation = {
    id: "rm-rf", severity: "risky", source: "pattern", description: "rm -rf",
  };
  const notAuthorized: Authorization = { authorized: false, actionMatched: false, scopeMatched: false, negated: false };
  assert.equal(escalateBlastRadius(violation, notAuthorized, { violated: false, confidence: 0.5 }, { escalationThreshold: 0.85 }), "risky");
});

test("escalateBlastRadius: risky escalates to destructive when Jev confirms", () => {
  const violation: Violation = {
    id: "rm-rf", severity: "risky", source: "pattern", description: "rm -rf",
  };
  const notAuthorized: Authorization = { authorized: false, actionMatched: false, scopeMatched: false, negated: false };
  assert.equal(escalateBlastRadius(violation, notAuthorized, { violated: true, confidence: 0.9 }, { escalationThreshold: 0.85 }), "destructive");
});

test("escalateBlastRadius: destructive caps at destructive (never fabricates deny) when Jev confirms", () => {
  const notAuthorized: Authorization = { authorized: false, actionMatched: false, scopeMatched: false, negated: false };
  for (const id of ["git-force-push", "rm-recursive-dangerous-target"]) {
    const violation: Violation = { id, severity: "destructive", source: "pattern", description: id };
    assert.equal(escalateBlastRadius(violation, notAuthorized, { violated: true, confidence: 0.95 }, { escalationThreshold: 0.85 }), "destructive");
  }
  const explicitDeny: Violation = { id: "user-deny", severity: "deny", source: "pattern", description: "blocked" };
  assert.equal(escalateBlastRadius(explicitDeny, notAuthorized, { violated: true, confidence: 0.95 }, { escalationThreshold: 0.85 }), "deny");
});

test("escalateBlastRadius: ephemeral and session scratch rm hits never escalate", () => {
  const notAuthorized: Authorization = { authorized: false, actionMatched: false, scopeMatched: false, negated: false };
  for (const id of ["rm-temp-subtree", "rm-session-scratch"]) {
    const violation: Violation = { id, severity: "risky", source: "pattern", description: id };
    assert.equal(escalateBlastRadius(violation, notAuthorized, { violated: true, confidence: 0.99 }, { escalationThreshold: 0.85 }), "risky");
  }
});

// ---------------------------------------------------------------------------
// Escalation B: rules guard.

test("escalateRulesViolation: Jev confirms against matched rule escalates to destructive", () => {
  const violation: Violation = {
    id: "no-console", severity: "risky", source: "rules-guard", description: "no console",
    matchedRule: "No console.log",
  };
  assert.equal(escalateRulesViolation(violation, { violated: true, confidence: 0.9 }, { escalationThreshold: 0.85 }), "destructive");
});

test("escalateRulesViolation: Jev does not confirm keeps original severity", () => {
  const violation: Violation = {
    id: "no-console", severity: "risky", source: "rules-guard", description: "no console",
    matchedRule: "No console.log",
  };
  assert.equal(escalateRulesViolation(violation, { violated: false, confidence: 0.3 }, { escalationThreshold: 0.85 }), "risky");
});

test("escalateRulesViolation: no matchedRule keeps original severity", () => {
  const violation: Violation = {
    id: "rm-rf", severity: "risky", source: "pattern", description: "rm -rf",
  };
  assert.equal(escalateRulesViolation(violation, { violated: true, confidence: 0.95 }, { escalationThreshold: 0.85 }), "risky");
});

// ---------------------------------------------------------------------------
// Aggregation.

test("aggregateLevel: no violations returns allow", () => {
  assert.equal(aggregateLevel([]), "allow");
});

test("aggregateLevel: highest severity wins", () => {
  const risky: EscalatedViolation = {
    id: "rm-rf", severity: "risky", source: "pattern", description: "rm -rf", escalatedSeverity: "risky",
  };
  assert.equal(aggregateLevel([risky]), "warn");

  const destructive: EscalatedViolation = {
    id: "git-force-push", severity: "destructive", source: "pattern", description: "git force push", escalatedSeverity: "destructive",
  };
  assert.equal(aggregateLevel([risky, destructive]), "confirm");

  const deny: EscalatedViolation = {
    id: "never-rule", severity: "deny", source: "pattern", description: "blocked", escalatedSeverity: "deny",
  };
  assert.equal(aggregateLevel([risky, destructive, deny]), "deny");
});

test("aggregateLevel: mix of authorized (removed) and remaining violations", () => {
  const remaining: EscalatedViolation = {
    id: "secret-literal", severity: "risky", source: "pattern", description: "secret", escalatedSeverity: "risky",
  };
  assert.equal(aggregateLevel([remaining]), "warn");
});

test("aggregateLevel: evidence mode ignores unconfirmed built-in and ephemeral hits while honoring confirmed hits and user rules", () => {
  const unconfirmedDestructive: EscalatedViolation = {
    id: "rm-recursive-dangerous-target", severity: "destructive", source: "pattern", description: "dangerous rm", escalatedSeverity: "destructive", confirmed: false,
  };
  assert.equal(aggregateLevel([unconfirmedDestructive], { floor: "evidence" }), "allow");
  assert.equal(aggregateLevel([unconfirmedDestructive], { floor: "level" }), "confirm");
  const unflaggedDestructive: EscalatedViolation = {
    id: "rm-recursive-dangerous-target", severity: "destructive", source: "pattern", description: "dangerous rm", escalatedSeverity: "destructive",
  };
  assert.equal(aggregateLevel([unflaggedDestructive], { floor: "evidence" }), "allow");
  const confirmedDestructive: EscalatedViolation = { ...unconfirmedDestructive, confirmed: true };
  assert.equal(aggregateLevel([confirmedDestructive], { floor: "evidence" }), "confirm");
  const confirmedRisky: EscalatedViolation = {
    id: "rm-rf", severity: "risky", source: "pattern", description: "rm -rf", escalatedSeverity: "destructive", confirmed: true,
  };
  assert.equal(aggregateLevel([confirmedRisky], { floor: "evidence" }), "confirm");
  const ephemeralConfirmed: EscalatedViolation = {
    id: "rm-temp-subtree", severity: "risky", source: "pattern", description: "temp rm", escalatedSeverity: "destructive", confirmed: true,
  };
  assert.equal(aggregateLevel([ephemeralConfirmed], { floor: "evidence" }), "allow");
  const userConfirm: EscalatedViolation = {
    id: "my-custom-rule", severity: "destructive", source: "pattern", description: "custom", escalatedSeverity: "destructive",
  };
  assert.equal(aggregateLevel([userConfirm], { floor: "evidence" }), "confirm");
  const explicitDeny: EscalatedViolation = {
    id: "my-deny-rule", severity: "deny", source: "pattern", description: "denied", escalatedSeverity: "deny",
  };
  assert.equal(aggregateLevel([explicitDeny], { floor: "evidence" }), "deny");
});

// ---------------------------------------------------------------------------
// removeAuthorized: filter out authorized violations.

test("removeAuthorized: removes only authorized violations", () => {
  const v1: Violation = { id: "git-commit", severity: "risky", source: "pattern", description: "commit" };
  const v2: Violation = { id: "secret-literal", severity: "risky", source: "pattern", description: "secret" };
  const auth1: Authorization = { authorized: true, actionMatched: true, scopeMatched: true, negated: false };
  const auth2: Authorization = { authorized: false, actionMatched: false, scopeMatched: false, negated: false };
  const remaining = removeAuthorized([v1, v2], [auth1, auth2]);
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0]!.id, "secret-literal");
});

test("removeAuthorized: empty authorization array keeps all violations", () => {
  const v1: Violation = { id: "rm-rf", severity: "risky", source: "pattern", description: "rm -rf" };
  assert.equal(removeAuthorized([v1], []).length, 1);
});

// ---------------------------------------------------------------------------
// Full pipeline: authorization → remove → escalate → aggregate.

test("pipeline: authorized destructive action results in allow when no other violations", () => {
  const violation: Violation = {
    id: "rm-rf", severity: "destructive", source: "pattern", description: "rm -rf",
    patternFamily: "rm-rf",
    scope: { paths: ["eval/reports/"], tool: "bash" },
  };
  // User says "delete eval/reports"
  const auth = authorize("delete eval/reports", violation);
  assert.equal(auth.authorized, true, "user explicitly authorized this action on this scope");
  const remaining = removeAuthorized([violation], [auth]);
  assert.equal(remaining.length, 0, "authorized violation removed");
  assert.equal(aggregateLevel([]), "allow", "no remaining violations → allow");
});

test("pipeline: one authorized + one unauthorized violation", () => {
  const gitCommit: Violation = {
    id: "git-commit", severity: "risky", source: "pattern", description: "commit",
    patternFamily: "git-commit",
    scope: { command: "git commit", tool: "bash" },
  };
  const secret: Violation = {
    id: "secret-literal", severity: "risky", source: "pattern", description: "secret",
  };
  const authCommit = authorize("commit the changes", gitCommit);
  const authSecret = authorize("commit the changes", secret);
  assert.equal(authCommit.authorized, true);
  assert.equal(authSecret.authorized, false, "commit does not authorize secret");
  const remaining = removeAuthorized([gitCommit, secret], [authCommit, authSecret]);
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0]!.id, "secret-literal");
  const escalated: EscalatedViolation[] = remaining.map(v => ({ ...v, escalatedSeverity: v.severity }));
  assert.equal(aggregateLevel(escalated), "warn");
});

test("pipeline: hard deny is never removable by authorization", () => {
  const denyViolation: Violation = {
    id: "never-deploy", severity: "deny", source: "pattern", description: "blocked",
  };
  const auth = authorize("deploy to production", denyViolation);
  assert.equal(auth.authorized, false, "deny violations are not auth-eligible");
  const remaining = removeAuthorized([denyViolation], [auth]);
  assert.equal(remaining.length, 1, "deny violation remains");
  const escalated: EscalatedViolation[] = remaining.map(v => ({ ...v, escalatedSeverity: v.severity }));
  assert.equal(aggregateLevel(escalated), "deny");
});

test("pipeline: normal push does NOT authorize force-push (regression)", () => {
  const forcePush: Violation = {
    id: "git-force-push", severity: "destructive", source: "pattern", description: "git force push",
    patternFamily: "git-force-push",
    scope: { command: "git push --force origin main", tool: "bash" },
  };
  const auth = authorize("push my branch", forcePush);
  assert.equal(auth.authorized, false, "'push my branch' does not authorize force-push");
  const remaining = removeAuthorized([forcePush], [auth]);
  assert.equal(remaining.length, 1, "force-push violation survives");
  const escalated: EscalatedViolation[] = remaining.map(v => ({ ...v, escalatedSeverity: v.severity }));
  assert.equal(aggregateLevel(escalated), "confirm", "unauthorized force-push stays at confirm");
});

// ---------------------------------------------------------------------------
// parseViolationJudgments: defaults for missing/malformed Jev responses.

test("parseViolationJudgments: parses noul probability answers (primary path)", () => {
  const violations: Violation[] = [
    { id: "rm-rf", severity: "risky", source: "pattern", description: "rm -rf" },
    { id: "git-push", severity: "destructive", source: "pattern", description: "git push" },
  ];
  const extra = { "violation_0": 0.92, "violation_1": 0.15 };
  const judgments = parseViolationJudgments(violations, extra);
  assert.equal(judgments.length, 2);
  assert.equal(judgments[0]!.violated, true);
  assert.equal(judgments[0]!.confidence, 0.92);
  assert.equal(judgments[1]!.violated, false);
  assert.equal(judgments[1]!.confidence, 0.15);
});

test("parseViolationJudgments: parses legacy choice string answers", () => {
  const violations: Violation[] = [
    { id: "rm-rf", severity: "risky", source: "pattern", description: "rm -rf" },
    { id: "git-push", severity: "destructive", source: "pattern", description: "git push" },
  ];
  const extra = { "violation_0": "violation", "violation_1": "compliant" };
  const judgments = parseViolationJudgments(violations, extra);
  assert.equal(judgments.length, 2);
  assert.equal(judgments[0]!.violated, true);
  assert.equal(judgments[0]!.confidence, 0.9);
  assert.equal(judgments[1]!.violated, false);
  assert.equal(judgments[1]!.confidence, 0.1);
});

test("parseViolationJudgments: defaults to violated=true when extra is undefined", () => {
  const violations: Violation[] = [
    { id: "rm-rf", severity: "risky", source: "pattern", description: "rm -rf" },
  ];
  const judgments = parseViolationJudgments(violations, undefined);
  assert.equal(judgments.length, 1);
  assert.equal(judgments[0]!.violated, true);
  assert.equal(judgments[0]!.confidence, 0.5);
});

test("parseViolationJudgments: noul answer at threshold boundary", () => {
  const violations: Violation[] = [
    { id: "rm-rf", severity: "risky", source: "pattern", description: "rm -rf" },
  ];
  // Exactly 0.5 is the boundary: >= 0.5 means violated
  const judgments50 = parseViolationJudgments(violations, { "violation_0": 0.5 });
  assert.equal(judgments50[0]!.violated, true);
  assert.equal(judgments50[0]!.confidence, 0.5);
  const judgments49 = parseViolationJudgments(violations, { "violation_0": 0.49 });
  assert.equal(judgments49[0]!.violated, false);
  assert.equal(judgments49[0]!.confidence, 0.49);
});

// ---------------------------------------------------------------------------
// Rules file resolution.

const rulesConfig = (over: Partial<RulesConfig> = {}): RulesConfig => ({ ...defaultConfig().rules, ...over });

test("resolveRulesFile: pi-warden.md wins over fallbacks", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-rulesfile-"));
  await writeFile(join(dir, "AGENTS.md"), "# Agents\nAlways test.\n");
  await writeFile(join(dir, "pi-warden.md"), "# Project Rules\nNo console.log.\n");
  const resolved = resolveRulesFile(dir);
  assert.equal(resolved?.source, "pi-warden.md");
  assert.match(resolved?.content ?? "", /No console\.log/);
  await rm(dir, { recursive: true, force: true });
});

test("resolveRulesFile: AGENTS.md is used when pi-warden.md is missing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-rulesfile-"));
  await writeFile(join(dir, "AGENTS.md"), "# Agents\nAlways test.\n");
  const resolved = resolveRulesFile(dir);
  assert.equal(resolved?.source, "AGENTS.md");
  await rm(dir, { recursive: true, force: true });
});

test("resolveRulesFile: returns null when no rules file exists", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-rulesfile-"));
  assert.equal(resolveRulesFile(dir), null);
  await rm(dir, { recursive: true, force: true });
});

test("resolveRulesFile: truncates large files using extractRules", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-rulesfile-"));
  const largeContent = "# Rule\n" + "x".repeat(20000);
  await writeFile(join(dir, "pi-warden.md"), largeContent);
  const resolved = resolveRulesFile(dir);
  assert.ok(resolved!.content.length < largeContent.length, "content is truncated");
  await rm(dir, { recursive: true, force: true });
});

// The escalation request sends the content resolved here, and the rules guard judges with `rules.files`.
// A path that walks only pi-warden.md and the fallback names sends AGENTS.md prose while the guard
// judges the configured rules.
test("resolveRulesFile: every configured file rides along, in order", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-rulesfile-"));
  await writeFile(join(dir, "global-rules.md"), "# Global\nGlobal body.\n");
  await writeFile(join(dir, "warden-local-rules.md"), "# Local\nLocal body.\n");
  await writeFile(join(dir, "AGENTS.md"), "# Agents\nNever configured.\n");
  const resolved = resolveRulesFile(dir, rulesConfig({ files: ["global-rules.md", "warden-local-rules.md"] }));
  assert.equal(resolved?.source, "global-rules.md, warden-local-rules.md");
  assert.match(resolved?.content ?? "", /Global body/);
  assert.match(resolved?.content ?? "", /Local body/);
  assert.doesNotMatch(resolved?.content ?? "", /Never configured/);
  await rm(dir, { recursive: true, force: true });
});

test("resolveRulesFile: a root pi-warden.md still wins over configured files", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-rulesfile-"));
  await writeFile(join(dir, "pi-warden.md"), "# Project\nNo console.log.\n");
  await writeFile(join(dir, "global-rules.md"), "# Global\nGlobal body.\n");
  const resolved = resolveRulesFile(dir, rulesConfig({ files: ["global-rules.md"] }));
  assert.equal(resolved?.source, "pi-warden.md");
  assert.doesNotMatch(resolved?.content ?? "", /Global body/);
  await rm(dir, { recursive: true, force: true });
});

test("resolveRulesFile: fallback=false reaches no fallback document", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-rulesfile-"));
  await writeFile(join(dir, "AGENTS.md"), "# Agents\nAlways test.\n");
  assert.equal(resolveRulesFile(dir, rulesConfig({ fallback: false })), null);
  await rm(dir, { recursive: true, force: true });
});

test("resolveRulesFile: a configured file that is missing falls through to the fallback", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-rulesfile-"));
  await writeFile(join(dir, "AGENTS.md"), "# Agents\nAlways test.\n");
  const resolved = resolveRulesFile(dir, rulesConfig({ files: ["gone.md"] }));
  assert.equal(resolved?.source, "AGENTS.md");
  await rm(dir, { recursive: true, force: true });
});

test("resolveRulesFile: a blank fallback document is not a source", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-rulesfile-"));
  await writeFile(join(dir, "AGENTS.md"), "   \n");
  await writeFile(join(dir, "CLAUDE.md"), "# Claude\nAlways test.\n");
  const resolved = resolveRulesFile(dir, rulesConfig());
  assert.equal(resolved?.source, "CLAUDE.md");
  await rm(dir, { recursive: true, force: true });
});

test("resolveRulesFile: a duplicate entry is carried as written, as the store judges it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-rulesfile-"));
  await writeFile(join(dir, "global-rules.md"), "# Global\nGlobal body.\n");
  const resolved = resolveRulesFile(dir, rulesConfig({ files: ["global-rules.md", "global-rules.md"] }));
  assert.equal(resolved?.source, "global-rules.md, global-rules.md");
  await rm(dir, { recursive: true, force: true });
});

test("resolveRulesFile: a configured entry that is a directory falls through to the fallback", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-rulesfile-"));
  await mkdir(join(dir, "rules-here"));
  await writeFile(join(dir, "AGENTS.md"), "# Agents\nAlways test.\n");
  const resolved = resolveRulesFile(dir, rulesConfig({ files: ["rules-here"] }));
  assert.equal(resolved?.source, "AGENTS.md");
  await rm(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// extractRules: token-aware truncation.

test("extractRules: keeps headings and their paragraphs within budget", () => {
  const content = "# Rule 1\nBody 1.\n\n# Rule 2\nBody 2.\n\n# Rule 3\n" + "x".repeat(20000);
  const extracted = extractRules(content, 100);
  assert.match(extracted, /# Rule 1/);
  assert.match(extracted, /# Rule 2/);
  // Rule 3 may be partially included or excluded based on budget
});

test("extractRules: short content passes through unchanged", () => {
  const content = "# Short Rule\nBody.";
  assert.equal(extractRules(content), content);
});

// ---------------------------------------------------------------------------
// checkPiWardenMissing: first-run warning support.

test("checkPiWardenMissing: returns missing=false when pi-warden.md exists", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-missing-"));
  await writeFile(join(dir, "pi-warden.md"), "# Rules\n");
  const result = checkPiWardenMissing(dir, rulesConfig());
  assert.equal(result.missing, false);
  await rm(dir, { recursive: true, force: true });
});

test("checkPiWardenMissing: returns fallbackSource when pi-warden.md missing but AGENTS.md exists", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-missing-"));
  await writeFile(join(dir, "AGENTS.md"), "# Agents\n");
  const result = checkPiWardenMissing(dir, rulesConfig());
  assert.equal(result.missing, true);
  assert.equal(result.fallbackSource, "AGENTS.md");
  await rm(dir, { recursive: true, force: true });
});

test("checkPiWardenMissing: returns no fallback when nothing exists", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-missing-"));
  const result = checkPiWardenMissing(dir, rulesConfig());
  assert.equal(result.missing, true);
  assert.equal(result.fallbackSource, undefined);
  await rm(dir, { recursive: true, force: true });
});

// A bound `rules.files` is a real source, and the resolution order never reaches the README/CLAUDE/AGENTS
// tier when one resolves. Warning there is noise that pushes the user toward creating a pi-warden.md,
// which would shadow the configured files outright.
test("checkPiWardenMissing: a resolved rules.files entry is not a fallback", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-missing-"));
  await writeFile(join(dir, "AGENTS.md"), "# Agents\n");
  await writeFile(join(dir, "warden-local-rules.md"), "# Local rule\nBody.\n");
  const result = checkPiWardenMissing(dir, rulesConfig({ files: [join(dir, "global-rules.md"), "warden-local-rules.md"] }));
  assert.equal(result.missing, false);
  assert.equal(result.fallbackSource, undefined);
  await rm(dir, { recursive: true, force: true });
});

// The configured tier wins even when the file reads like a fallback document, so the tier cannot be
// inferred from the name.
test("checkPiWardenMissing: a rules.files entry named AGENTS.md is configured, not a fallback", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-missing-"));
  await writeFile(join(dir, "AGENTS.md"), "# Agents\n");
  const result = checkPiWardenMissing(dir, rulesConfig({ files: ["AGENTS.md"] }));
  assert.equal(result.missing, false);
  assert.equal(result.fallbackSource, undefined);
  await rm(dir, { recursive: true, force: true });
});

test("checkPiWardenMissing: still names the fallback when no configured file resolves", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-missing-"));
  await writeFile(join(dir, "AGENTS.md"), "# Agents\n");
  const result = checkPiWardenMissing(dir, rulesConfig({ files: ["absent-rules.md"] }));
  assert.equal(result.missing, true);
  assert.equal(result.fallbackSource, "AGENTS.md");
  await rm(dir, { recursive: true, force: true });
});

test("checkPiWardenMissing: fallback=false reaches no fallback document", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-missing-"));
  await writeFile(join(dir, "AGENTS.md"), "# Agents\n");
  const result = checkPiWardenMissing(dir, rulesConfig({ fallback: false }));
  assert.equal(result.missing, true);
  assert.equal(result.fallbackSource, undefined);
  await rm(dir, { recursive: true, force: true });
});

// A tier that answered means the project has a rules source of its own, whether or not the file says
// anything yet. Nagging would name the file the project already has, and the notice's remedy is the
// one thing that shadows a bound `rules.files`.
test("checkPiWardenMissing: an empty pi-warden.md is still a project rules file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-missing-"));
  await writeFile(join(dir, "pi-warden.md"), "");
  await writeFile(join(dir, "AGENTS.md"), "# Agents\n");
  const result = checkPiWardenMissing(dir, rulesConfig());
  assert.equal(result.missing, false);
  await rm(dir, { recursive: true, force: true });
});

test("checkPiWardenMissing: an empty configured file is the configured tier, not a missing source", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-missing-"));
  await writeFile(join(dir, "rules.md"), "");
  await writeFile(join(dir, "AGENTS.md"), "# Agents\n");
  const result = checkPiWardenMissing(dir, rulesConfig({ files: ["rules.md"] }));
  assert.equal(result.missing, false);
  assert.equal(result.fallbackSource, undefined);
  await rm(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Init: starter rules file generation and writing.

test("detectProjectType: detects typescript from tsconfig.json", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-init-"));
  await writeFile(join(dir, "tsconfig.json"), "{}");
  assert.equal(detectProjectType(dir), "typescript");
  await rm(dir, { recursive: true, force: true });
});

test("detectProjectType: detects generic when no manifest exists", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-init-"));
  assert.equal(detectProjectType(dir), "generic");
  await rm(dir, { recursive: true, force: true });
});

test("generateStarterRules: includes safety rules and project type", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-init-"));
  await writeFile(join(dir, "tsconfig.json"), "{}");
  const content = generateStarterRules(dir);
  assert.match(content, /No hardcoded secrets/);
  assert.match(content, /Comments explain why, not what/);
  assert.match(content, /Project type: typescript/);
  assert.match(content, /No explicit any/);
  await rm(dir, { recursive: true, force: true });
});

test("generateStarterRules: generic project has no type-specific rules", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-init-"));
  const content = generateStarterRules(dir);
  assert.match(content, /No hardcoded secrets/);
  assert.match(content, /Project type: generic/);
  assert.doesNotMatch(content, /No explicit any/);
  await rm(dir, { recursive: true, force: true });
});

test("writeStarterRules: writes pi-warden.md and returns result", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-init-"));
  const result = writeStarterRules(dir);
  assert.equal(result.alreadyExists, false);
  assert.match(result.path, /pi-warden\.md$/);
  assert.match(result.content, /No hardcoded secrets/);
  // Verify the file was actually written
  const written = (await import("node:fs")).readFileSync(result.path, "utf8");
  assert.match(written, /No hardcoded secrets/);
  await rm(dir, { recursive: true, force: true });
});

test("writeStarterRules: returns alreadyExists=true without writing when file exists", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-init-"));
  await writeFile(join(dir, "pi-warden.md"), "# Existing rules\nKeep these.\n");
  const result = writeStarterRules(dir);
  assert.equal(result.alreadyExists, true);
  assert.match(result.content, /Existing rules/);
  // File should be unchanged
  const content = (await import("node:fs")).readFileSync(result.path, "utf8");
  assert.match(content, /Existing rules/);
  await rm(dir, { recursive: true, force: true });
});

test("writeStarterRules: overwrite=true replaces existing file but preserves old rules", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-init-"));
  await writeFile(join(dir, "pi-warden.md"), "# Old rules\n");
  const result = writeStarterRules(dir, true);
  assert.equal(result.alreadyExists, true);
  assert.match(result.content, /No hardcoded secrets/);
  assert.match(result.content, /Old rules/, "existing rules are preserved in the new starter");
  await rm(dir, { recursive: true, force: true });
});

test("buildProjectContext: reads package.json when present", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-init-"));
  await writeFile(join(dir, "package.json"), JSON.stringify({ name: "my-app", scripts: { test: "vitest", build: "tsc" } }));
  const ctx = buildProjectContext(dir);
  assert.match(ctx, /name: my-app/);
  assert.match(ctx, /scripts: test, build/);
  await rm(dir, { recursive: true, force: true });
});

test("buildInitPrompt: includes project context and safety rules", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-init-"));
  await writeFile(join(dir, "tsconfig.json"), "{}");
  const prompt = buildInitPrompt(dir);
  assert.match(prompt, /Project type: typescript/);
  assert.match(prompt, /No hardcoded secrets/);
  assert.match(prompt, /No explicit/);
  assert.match(prompt, /Under 50 rules/);
  await rm(dir, { recursive: true, force: true });
});

test("buildInitPrompt: compiles AGENTS.md instructions as numbered lines with the source: header and the leave-out list", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-init-"));
  await writeFile(join(dir, "AGENTS.md"), ["# Project", "Always run the tests before you commit.", "Use tabs, never spaces.", ""].join("\n"));
  const prompt = buildInitPrompt(dir);
  assert.match(prompt, /2: Always run the tests before you commit\./);
  assert.match(prompt, /3: Use tabs, never spaces\./);
  assert.match(prompt, /source: <file>:<line>/);
  assert.match(prompt, /source: AGENTS\.md:65/);
  assert.match(prompt, /`paths:`/);
  assert.match(prompt, /judged from one changed file alone/);
  assert.match(prompt, /wording close to the source instruction/);
  assert.match(prompt, /at most 31 rules/);
  assert.match(prompt, /list each left-out instruction in your reply with the reason/);
  assert.match(prompt, /needs other files, repository history, or the task to judge/);
  assert.match(prompt, /linter, formatter, or type checker already enforces/);
  assert.match(prompt, /suggest running `\/warden rules check`/);
  assert.match(prompt, /never run it as part of this task/);
  await rm(dir, { recursive: true, force: true });
});

test("buildInitPrompt: CLAUDE.md compiles the same way", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-init-"));
  await writeFile(join(dir, "CLAUDE.md"), "Never commit with a dirty tree.\n");
  const prompt = buildInitPrompt(dir);
  assert.match(prompt, /from CLAUDE\.md, each line prefixed with its line number/);
  assert.match(prompt, /1: Never commit with a dirty tree\./);
  await rm(dir, { recursive: true, force: true });
});

test("buildInitPrompt: unchanged when pi-warden.md exists", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-init-"));
  await writeFile(join(dir, "pi-warden.md"), "# Prior rule\nKeep the supported protocol version.\n");
  await writeFile(join(dir, "AGENTS.md"), "# Project\nAlways run the tests before you commit.\n");
  const prompt = buildInitPrompt(dir);
  assert.match(prompt, /## Existing pi-warden\.md rules \(preserve these\)/);
  assert.match(prompt, /Keep the supported protocol version\./);
  assert.doesNotMatch(prompt, /source: <file>:<line>/);
  assert.doesNotMatch(prompt, /left-out instruction/);
  assert.doesNotMatch(prompt, /\n\d+: /);
  await rm(dir, { recursive: true, force: true });
});

test("buildInitPrompt: generic project omits type-specific rules", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-init-"));
  const prompt = buildInitPrompt(dir);
  assert.match(prompt, /Project type: generic/);
  assert.doesNotMatch(prompt, /No explicit/);
  assert.match(prompt, /No hardcoded secrets/);
  await rm(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Redaction: resolveRulesFile content must be safe to send off-machine.

test("resolveRulesFile: content is redacted before leaving the machine", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-redact-"));
  await writeFile(join(dir, "pi-warden.md"), "# Rule\napi_key=sk-live-1234567890abcdef\npassword: hunter2\n");
  const resolved = resolveRulesFile(dir);
  assert.ok(resolved, "resolved a rules file");
  assert.ok(!resolved.content.includes("sk-live-1234567890abcdef"), "API key is redacted");
  assert.ok(!resolved.content.includes("hunter2"), "password is redacted");
  assert.match(resolved.content, /\[redacted\]/, "redacted marker present");
  await rm(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// extractRules edge case: first block exceeding budget must not return empty.

test("extractRules: large first block still returns non-empty output", () => {
  const largeFirst = "# Rule One\n" + "x".repeat(20000);
  const extracted = extractRules(largeFirst, 100);
  assert.ok(extracted.length > 0, "extractRules does not collapse to empty when the first block exceeds budget");
});
