import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { defaultConfig } from "../src/config.js";
import type { RulesConfig } from "../src/config.js";
import type { Judge } from "pi-typesafe";
import { execFileSync } from "node:child_process";
import { AGGREGATE_QUESTION, buildRulesRequest, condense, describeRuleSet, formatRuleSetDetails, describeTarget, evaluateRules, gitIgnored, isRuleShaped, LOCATOR_QUESTION, matchGlob, MAX_RULES, parseRules, pathNotes, pathNoteSteer, projectPath, ruleCap, RulesGuard, rulesSteer, RuleStore, scoreAnswers, skipReason } from "../src/rules.js";
import type { RulesVerdict, RuleSet } from "../src/rules.js";

let cwd: string;
before(async () => {
  cwd = await mkdtemp(join(tmpdir(), "pi-warden-rules-"));
  await mkdir(join(cwd, "src", "db", "migrations"), { recursive: true });
  await writeFile(join(cwd, "src", "user.ts"), ["import { db } from \"./db\";", "", "export async function findUser(id: string) {", "  const row = await db.get(id);", "  return row;", "}", ""].join("\n"));
});
after(async () => { await rm(cwd, { recursive: true, force: true }); });

const rulesConfig = (overrides: Partial<RulesConfig> = {}): RulesConfig => ({ ...defaultConfig().rules, ...overrides });

const RULES_MD = [
  "# No console statements",
  "Code must not contain `console.log` or `console.debug` calls. Use the logger.",
  "",
  "# Explicit return types",
  "paths: src/**/*.ts",
  "Every exported function must declare its return type.",
  "```ts",
  "# not a heading: inside a fence",
  "export function f(): number { return 1; }",
  "```",
  "",
  "# TODO comments need a reference",
  "A bare TODO is a violation.",
  "",
  "# No console statements",
  "Duplicate heading gets a distinct id.",
].join("\n");

/** Answers every rule question with the outcome set per rule id; unnamed rules are compliant. */
function stubJudge(violations: Record<string, number>, locator?: string): Judge & { requests: Array<{ state: Record<string, unknown>; questions: Record<string, { type: string; criteria: Record<string, unknown> }> }> } {
  const judge = {
    requests: [] as Array<{ state: Record<string, unknown>; questions: Record<string, { type: string; criteria: Record<string, unknown> }> }>,
    async evaluate(request: unknown) {
      const body = request as { state: Record<string, unknown>; questions: Record<string, { type: string; criteria: Record<string, unknown> }> };
      judge.requests.push(body);
      const answers: Record<string, unknown> = {};
      for (const [id, question] of Object.entries(body.questions)) {
        if (id === LOCATOR_QUESTION) {
          const keys = Object.keys(question.criteria);
          const pick = locator ?? keys[0]!;
          answers[id] = { type: "choice", choice: pick, confidence: 0.7, probabilities: Object.fromEntries(keys.map(key => [key, key === pick ? 0.7 : 0.3 / (keys.length - 1)])) };
          continue;
        }
        const violation = violations[id.replace(/^rule_/, "")] ?? 0.05;
        const choice = violation >= 0.5 ? "violation" : "compliant";
        answers[id] = { type: "choice", choice, confidence: 0.9, probabilities: { compliant: 1 - violation - 0.02, violation, not_applicable: 0.01, insufficient_context: 0.01 } };
      }
      return { model: "jev-test", elapsedMs: 7, usage: { input_tokens: 10, output_tokens: 0 }, answers } as never;
    },
  };
  return judge;
}

test("parseRules: top-level headings delimit rules, fenced '#' lines are body text, paths: scopes a rule, duplicate names get distinct ids", () => {
  const rules = parseRules(RULES_MD);
  assert.deepEqual(rules.map(rule => rule.id), ["no-console-statements", "explicit-return-types", "todo-comments-need-a-reference", "no-console-statements-2"]);
  assert.deepEqual(rules[1]!.paths, ["src/**/*.ts"]);
  assert.match(rules[1]!.body, /# not a heading: inside a fence/);
  assert.ok(!rules[1]!.body.includes("paths:"), "the paths line is removed from the body");
  assert.deepEqual(rules[0]!.paths, []);
  assert.equal(rules[2]!.body, "A bare TODO is a violation.");
});

test("parseRules: the highest heading level present delimits rules, so H2 rules under an H1 title work; no headings means no rules", () => {
  const rules = parseRules("# Project rules\n\nIntro text.\n\n## Use const\nPrefer const.\n\n### Not a rule\nSub-detail.\n\n## No any\nAvoid any.");
  assert.deepEqual(rules.map(rule => rule.name), ["Project rules"], "the single H1 is the top level here");
  const h2 = parseRules("Intro without a title.\n\n## Use const\nPrefer const.\n\n### Detail\nmore\n\n## No any\nAvoid any.");
  assert.deepEqual(h2.map(rule => rule.name), ["Use const", "No any"]);
  assert.match(h2[0]!.body, /### Detail/);
  assert.deepEqual(parseRules("Just prose, no headings."), []);
});

test("condense keeps every heading and the head of each section within the character budget", () => {
  const sections = Array.from({ length: 40 }, (_, index) => `## Section ${index}\n${"x".repeat(1000)} rule-${index}`);
  const document = `# Big AGENTS.md\n\n${sections.join("\n\n")}`;
  const out = condense(document, 8000);
  assert.ok(out.length <= 8000 + 60, `length ${out.length}`);
  assert.match(out, /## Section 0\n/);
  assert.match(out, /## Section 39\n/);
  assert.equal(condense("short", 8000), "short");
});

test("globs match at any depth and within a segment; project paths are relative with forward slashes, outside paths are undefined", () => {
  assert.equal(matchGlob("db/migrations/0182.sql", ["migrations/**"]), "migrations/**");
  assert.equal(matchGlob("src/auth/permissions.ts", ["**/permissions*"]), "**/permissions*");
  assert.equal(matchGlob("src/a.test.ts", ["**/*.test.*"]), "**/*.test.*");
  assert.equal(matchGlob("src/a.ts", ["**/*.test.*", "docs/**"]), undefined);
  assert.equal(matchGlob("src/deep/x.ts", ["src/*.ts"]), undefined, "* does not cross a slash");
  assert.equal(matchGlob("README.md", ["*.md"]), "*.md");
  assert.equal(projectPath("src/x.ts", cwd), "src/x.ts");
  assert.equal(projectPath(join(cwd, "src", "x.ts"), cwd), "src/x.ts");
  assert.equal(projectPath("/tmp/elsewhere.ts", cwd), undefined);
  assert.equal(projectPath("../sibling/x.ts", cwd), undefined);
});

test("RuleStore: root pi-warden.md wins, then configured files, then the first fallback document as one aggregate; files are re-read on change", async () => {
  const store = new RuleStore();
  assert.equal(store.load(cwd, rulesConfig()), undefined, "nothing yet");
  await writeFile(join(cwd, "AGENTS.md"), "# Agents\n\nAlways write tests.\n");
  await writeFile(join(cwd, "README.md"), "# Readme\n\nInstall with npm.\n");
  let set = store.load(cwd, rulesConfig());
  assert.deepEqual(set?.sources, ["AGENTS.md"], "AGENTS is the first fallback");
  assert.equal(set?.rules.length, 0);
  assert.match(set?.aggregate ?? "", /Always write tests/);
  assert.equal(store.load(cwd, rulesConfig({ fallback: false })), undefined, "fallback can be turned off");

  await writeFile(join(cwd, "docs-rules.md"), "# Use const\nPrefer const over let.\n");
  set = store.load(cwd, rulesConfig({ files: ["docs-rules.md", "missing.md"] }));
  assert.deepEqual(set?.sources, ["docs-rules.md"]);
  assert.deepEqual(set?.rules.map(rule => rule.id), ["use-const"]);

  await writeFile(join(cwd, "pi-warden.md"), RULES_MD);
  set = store.load(cwd, rulesConfig({ files: ["docs-rules.md"] }));
  assert.deepEqual(set?.sources, ["pi-warden.md"], "the root file wins over configured files");
  assert.equal(set?.rules.length, 4);

  // Same size and mtime: cached. Changed content with a new mtime: re-read.
  const stale = new Date(Date.now() - 60_000);
  await writeFile(join(cwd, "pi-warden.md"), `${RULES_MD}\n\n# Fifth rule\nBody.\n`);
  await utimes(join(cwd, "pi-warden.md"), stale, stale);
  assert.equal(store.load(cwd, rulesConfig())?.rules.length, 5);
});

test("the rule cap applies after path scoping: 28 unscoped rules and 12 docs rules send 28 questions for a source write", async () => {
  const store = new RuleStore();
  const docs = Array.from({ length: 12 }, (_, index) => `# Docs rule ${index + 1}\npaths: docs/**\nBody ${index + 1}.`);
  const code = Array.from({ length: 28 }, (_, index) => `# Code rule ${index + 1}\nBody ${index + 1}.`);
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-rules-cap-"));
  try {
    await writeFile(join(dir, "pi-warden.md"), [...docs, ...code].join("\n\n"));
    const set = store.load(dir, rulesConfig());
    assert.equal(set?.rules.length, 40, "every parsed rule is kept");
    assert.equal(set?.alwaysDropped, 0);
    const request = buildRulesRequest(describeTarget("write", { path: "src/x.ts", content: "x" }, dir)!, set!);
    assert.equal(Object.keys(request.questions).filter(key => key.startsWith("rule_")).length, 28);
    assert.equal(request.dropped, 0);
    assert.equal(request.firstDropped, undefined);
    assert.equal(describeRuleSet(set), "pi-warden.md (40 rules)");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("the rule cap drops unscoped rules past 31 in file order and names the first one dropped", async () => {
  const store = new RuleStore();
  const many = Array.from({ length: 40 }, (_, index) => `# Rule ${index + 1}\nBody ${index + 1}.`).join("\n\n");
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-rules-cap-"));
  try {
    await writeFile(join(dir, "pi-warden.md"), many);
    const set = store.load(dir, rulesConfig());
    assert.equal(set?.rules.length, 40);
    assert.equal(set?.alwaysDropped, 9);
    const request = buildRulesRequest(describeTarget("write", { path: "src/x.ts", content: "x" }, dir)!, set!);
    assert.equal(Object.keys(request.questions).filter(key => key.startsWith("rule_")).length, MAX_RULES);
    assert.equal(request.dropped, 9);
    assert.equal(request.firstDropped, set!.rules[31]!.id);
    assert.equal(request.firstDropped, "rule-32");
    assert.equal(describeRuleSet(set), "pi-warden.md (40 rules, 9 unscoped past the 31-question cap for every file)");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("rules.maxRequests: 2 asks every rule of a 40-rule file in two requests, and caps at 62 past that", async () => {
  const store = new RuleStore();
  const markdown = (count: number) => Array.from({ length: count }, (_, index) => `# Rule ${index + 1}\nBody ${index + 1}.`).join("\n\n");
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-rules-cap-"));
  try {
    assert.equal(ruleCap(), MAX_RULES, "no key: one request's worth");
    assert.equal(ruleCap(rulesConfig()), MAX_RULES, "the default is one request");
    assert.equal(ruleCap(rulesConfig({ maxRequests: 2 })), 62);
    await writeFile(join(dir, "pi-warden.md"), markdown(40));
    const set = store.load(dir, rulesConfig({ maxRequests: 2 }));
    assert.equal(set?.alwaysDropped, 0);
    const target = describeTarget("write", { path: "src/x.ts", content: "x" }, dir)!;
    const request = buildRulesRequest(target, set!, 32, ruleCap(rulesConfig({ maxRequests: 2 })));
    assert.equal(Object.keys(request.questions).filter(key => key.startsWith("rule_")).length, 40);
    assert.deepEqual(request.requests.map(part => Object.keys(part.questions).length), [32, 8], "rules past one request's worth go in a second");
    assert.equal(request.dropped, 0);
    assert.equal(request.firstDropped, undefined);
    assert.equal(describeRuleSet(set, ruleCap(rulesConfig({ maxRequests: 2 }))), "pi-warden.md (40 rules)");
    assert.equal(buildRulesRequest(target, set!).dropped, 9, "without the cap argument the one-request cap applies");

    await writeFile(join(dir, "pi-warden.md"), markdown(70));
    const many = store.load(dir, rulesConfig({ maxRequests: 2 }));
    assert.equal(many?.alwaysDropped, 8);
    const capped = buildRulesRequest(target, many!, 32, 62);
    assert.equal(capped.dropped, 8);
    assert.equal(capped.firstDropped, "rule-63");
    assert.equal(describeRuleSet(many, 62), "pi-warden.md (70 rules, 8 unscoped past the 62-question cap for every file)");
    assert.match(new RulesGuard().describe(dir, rulesConfig({ maxRequests: 2 })), /8 unscoped past the 62-question cap/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("describeTarget: a write is sampled and redacted; an edit carries each new text with the current file around the old text", () => {
  const write = describeTarget("write", { path: "src/new.ts", content: `const token = "sk-abcdefghijklmnop1234";\n${"x".repeat(9000)}` }, cwd);
  assert.equal(write?.path, "src/new.ts");
  assert.ok(write!.content!.length < 6300, "sampled");
  assert.ok(!write!.content!.includes("sk-abcdefghijklmnop1234"), "redacted");
  assert.match(write!.content!, /chars\] …/, "head/middle/tail sample");

  const edit = describeTarget("edit", { path: "src/user.ts", edits: [{ oldText: "  return row;", newText: "  console.log(row);\n  return row;" }, { oldText: "nowhere", newText: "// TODO" }, { oldText: "x", newText: "   " }] }, cwd);
  assert.equal(edit?.edits?.length, 2, "blank new text is dropped");
  assert.equal(edit?.edits?.[0]?.id, "edit_1");
  assert.match(edit!.edits![0]!.before!, /export async function findUser/, "context lines around the old text");
  assert.match(edit!.edits![0]!.after!, /export async function findUser\(id: string\) \{\n  const row = await db\.get\(id\);\n  console\.log\(row\);\n  return row;\n\}/, "the same lines with the edit applied");
  assert.equal(edit?.edits?.[1]?.before, undefined, "old text not found: no context");
  assert.equal(edit?.edits?.[1]?.after, undefined);
  assert.equal(describeTarget("write", { path: "/tmp/outside.ts", content: "x" }, cwd), undefined);
  assert.equal(describeTarget("bash", { command: "ls" }, cwd), undefined);
  assert.equal(describeTarget("write", { path: "src/empty.ts", content: "   " }, cwd), undefined);
});

test("buildRulesRequest: one Choice per applicable rule, the rule text in the question, the code in the state, a locator for two or more edits", () => {
  const set: RuleSet = { sources: ["pi-warden.md"], rules: parseRules(RULES_MD), alwaysDropped: 0 };
  const target = describeTarget("edit", { path: "src/user.ts", edits: [{ oldText: "  return row;", newText: "  console.log(row);" }, { oldText: "import", newText: "// TODO fix" }] }, cwd)!;
  const request = buildRulesRequest(target, set);
  const keys = Object.keys(request.questions);
  assert.deepEqual(keys, ["rule_no-console-statements", "rule_explicit-return-types", "rule_todo-comments-need-a-reference", "rule_no-console-statements-2", LOCATOR_QUESTION]);
  const question = request.questions["rule_no-console-statements"] as { instructions: string; criteria: Record<string, string> };
  assert.match(question.instructions, /Rule: No console statements\nCode must not contain/);
  assert.deepEqual(Object.keys(question.criteria), ["compliant", "violation", "not_applicable", "insufficient_context"]);
  assert.equal(request.state.path, "src/user.ts");
  assert.equal((request.state.edits as unknown[]).length, 2);
  assert.ok(!("rules" in request.state), "rule text rides in the questions, not the state");

  const scoped = buildRulesRequest(describeTarget("write", { path: "docs/guide.md", content: "console.log" }, cwd)!, set);
  assert.ok(!("rule_explicit-return-types" in scoped.questions), "paths: src/**/*.ts excludes docs");
  assert.ok(!(LOCATOR_QUESTION in scoped.questions), "no locator for a write");

  const aggregate = buildRulesRequest(describeTarget("write", { path: "src/a.ts", content: "x" }, cwd)!, { sources: ["AGENTS.md"], rules: [], aggregate: "Always write tests.", alwaysDropped: 0 });
  assert.deepEqual(Object.keys(aggregate.questions), [AGGREGATE_QUESTION]);
  assert.equal(aggregate.state.rules, "Always write tests.");
});

test("parseRules: threshold and severity headers parse in any order with paths:, a bad value is ignored and warned about", () => {
  const md = [
    "# High cutoff",
    "threshold: 0.9",
    "paths: src/**/*.ts",
    "severity: high",
    "Body text.",
    "",
    "# Bad values",
    "threshold: 1.5",
    "severity: urgent",
    "Body.",
    "",
    "# Duplicated",
    "threshold: 0.4",
    "threshold: 0.8",
    "Body.",
    "",
    "# Defaults",
    "Body with no headers.",
  ].join("\n");
  const rules = parseRules(md);
  assert.equal(rules[0]!.threshold, 0.9);
  assert.equal(rules[0]!.severity, "high");
  assert.deepEqual(rules[0]!.paths, ["src/**/*.ts"]);
  assert.equal(rules[0]!.body, "Body text.");
  assert.equal(rules[0]!.headerWarnings, undefined);
  assert.equal(rules[1]!.threshold, undefined);
  assert.equal(rules[1]!.severity, undefined);
  assert.deepEqual(rules[1]!.headerWarnings, ["threshold: 1.5 is not a number from 0 to 1; ignored", "severity: urgent is not high, normal, or low; ignored"]);
  assert.equal(rules[1]!.body, "Body.");
  assert.equal(rules[2]!.threshold, 0.4, "the first value wins");
  assert.deepEqual(rules[2]!.headerWarnings, ["threshold: appears more than once; the first is kept"]);
  assert.equal(rules[3]!.threshold, undefined);
  assert.equal(rules[3]!.severity, undefined);
  assert.equal(rules[3]!.body, "Body with no headers.");
});

test("parseRules: a source: header cites the instruction line it came from; a bad value is dropped with a warning", () => {
  const md = [
    "# Cited rule",
    "source: AGENTS.md:65",
    "paths: src/**/*.ts",
    "Body.",
    "",
    "# Bad citation",
    "source: AGENTS.md",
    "Body.",
    "",
    "# Duplicated",
    "source: AGENTS.md:1",
    "source: CLAUDE.md:9",
    "Body.",
  ].join("\n");
  const rules = parseRules(md);
  assert.deepEqual(rules[0]!.sourceRef, { file: "AGENTS.md", line: 65 });
  assert.equal(rules[0]!.body, "Body.");
  assert.equal(rules[0]!.headerWarnings, undefined);
  assert.equal(rules[1]!.sourceRef, undefined);
  assert.deepEqual(rules[1]!.headerWarnings, ["source: AGENTS.md is not a file:line reference; ignored"]);
  assert.equal(rules[1]!.body, "Body.");
  assert.deepEqual(rules[2]!.sourceRef, { file: "AGENTS.md", line: 1 }, "the first value wins");
  assert.deepEqual(rules[2]!.headerWarnings, ["source: appears more than once; the first is kept"]);
  assert.match(formatRuleSetDetails({ sources: ["pi-warden.md"], rules: [rules[0]!], alwaysDropped: 0 }, "root"), /1\. cited-rule paths: src\/\*\*\/\*\.ts, source: AGENTS\.md:65/);
});

test("the steer names the instruction line a cited rule came from", () => {
  const verdict: RulesVerdict = {
    source: "typesafe", tool: "write", path: "src/a.ts", sources: ["pi-warden.md"], asked: 1, aggregate: false,
    findings: [{ id: "imperative-commits", name: "Imperative commit messages", outcome: "violation", violation: 0.9, body: "Use the imperative mood.", sourceRef: { file: "AGENTS.md", line: 65 } }],
  };
  assert.equal(rulesSteer(verdict, new Map()), "pi-warden: the content just written to src/a.ts violates project rule: \"Imperative commit messages\" (from AGENTS.md line 65) (0.90): Use the imperative mood. Fix it in your next edit.");
});

test("formatRuleSetDetails shows a rule's threshold, severity, and a bad-header warning", () => {
  const set: RuleSet = { sources: ["pi-warden.md"], rules: parseRules("# Cut\nthreshold: 0.9\nseverity: high\nBody.\n\n# Bad\nthreshold: nope\nBody."), alwaysDropped: 0 };
  const text = formatRuleSetDetails(set, "root");
  assert.match(text, /1\. cut paths: \(all\), threshold: 0\.9, severity: high/);
  assert.match(text, /2\. bad paths: \(all\)/);
  assert.match(text, /threshold: nope is not a number from 0 to 1; ignored/);
});

test("evaluateRules: a rule's own cutoff beats the global one and its scores fill the soft tier under that cutoff", async () => {
  const set: RuleSet = { sources: ["pi-warden.md"], rules: parseRules("# Cut\nthreshold: 0.9\nBody A.\n\n# Plain\nBody B."), alwaysDropped: 0 };
  const judge = stubJudge({ cut: 0.85, plain: 0.75 });
  const verdict = await evaluateRules("write", { path: "src/a.ts", content: "x" }, { cwd, config: rulesConfig({ softThreshold: 0.5 }), set, judge, timeoutMs: 1000 });
  assert.deepEqual(verdict.findings.map(finding => finding.id), ["plain"], "0.85 is below the rule's own 0.9 even though it clears the global 0.7");
  assert.deepEqual(verdict.softFindings?.map(finding => finding.id), ["cut"]);
  assert.equal(verdict.scores?.find(score => score.id === "cut")?.threshold, 0.9);

  const off = await evaluateRules("write", { path: "src/a.ts", content: "x" }, { cwd, config: rulesConfig(), set, judge: stubJudge({ cut: 0.85, plain: 0.62 }), timeoutMs: 1000 });
  assert.deepEqual(off.findings, []);
  assert.equal(off.softFindings, undefined, "the soft tier is off by default");
});

test("severity orders findings in the verdict and the steer, and the soft sentence follows", async () => {
  const set: RuleSet = {
    sources: ["pi-warden.md"],
    rules: parseRules(["# Normal rule", "Body.", "", "# High rule", "severity: high", "Body.", "", "# Low rule", "severity: low", "Body.", "", "# Maybe rule", "Body."].join("\n")),
    alwaysDropped: 0,
  };
  const judge = stubJudge({ "normal-rule": 0.95, "high-rule": 0.71, "low-rule": 0.99, "maybe-rule": 0.62 });
  const verdict = await evaluateRules("write", { path: "src/a.ts", content: "x" }, { cwd, config: rulesConfig({ softThreshold: 0.5 }), set, judge, timeoutMs: 1000 });
  assert.deepEqual(verdict.findings.map(finding => finding.id), ["high-rule", "normal-rule", "low-rule"], "severity first, then the score");
  assert.deepEqual(verdict.softFindings?.map(finding => finding.id), ["maybe-rule"]);
  const text = rulesSteer(verdict, new Map());
  assert.match(text, /"High rule" \(0\.71\): Body; "Normal rule" \(0\.95\): Body; "Low rule" \(0\.99\): Body\. Fix it in your next edit\. Also check whether "Maybe rule" applies here \(0\.62\)\.$/);
});

test("a soft-only verdict steers with just the double-check sentence", () => {
  const verdict: RulesVerdict = {
    source: "typesafe", tool: "write", path: "src/a.ts", sources: ["pi-warden.md"], asked: 1, aggregate: false, findings: [],
    softFindings: [{ id: "maybe", name: "Maybe rule", outcome: "compliant", violation: 0.62, body: "Body." }],
  };
  assert.equal(rulesSteer(verdict, new Map()), "pi-warden: Also check whether \"Maybe rule\" applies here (0.62).");
});

test("skipReason names exclude, skip, path scoping, and missing rules", () => {
  const set: RuleSet = { sources: ["pi-warden.md"], rules: parseRules("# Only TS\npaths: **/*.ts\nBody."), alwaysDropped: 0 };
  const target = describeTarget("write", { path: "src/a.ts", content: "x" }, cwd)!;
  assert.equal(skipReason(target, set, rulesConfig()), undefined);
  assert.match(skipReason(target, set, rulesConfig({ exclude: ["src/**"] }))!, /rules\.exclude \(src\/\*\*\)/);
  assert.match(skipReason(target, set, rulesConfig({ skip: ["**/*.ts"] }))!, /rules\.skip/);
  assert.match(skipReason(describeTarget("write", { path: "README.md", content: "x" }, cwd), set, rulesConfig())!, /no rule's paths match/);
  assert.match(skipReason(undefined, set, rulesConfig())!, /outside the project/);
  assert.match(skipReason(target, undefined, rulesConfig())!, /no rules file/);
});

test("skipReason skips binary, image, media, font, archive, and compiled/DB extensions case-insensitively", () => {
  const set: RuleSet = { sources: ["pi-warden.md"], rules: parseRules("# Any file\nNever leave stubs."), alwaysDropped: 0 };
  for (const path of ["docs/hero.webp", "assets/icon.PNG", "data/cache.sqlite", "fonts/inter.woff2", "dist/app.wasm", "bundle.tar.gz"]) {
    const target = describeTarget("write", { path, content: "binary-or-placeholder" }, cwd)!;
    assert.ok(skipReason(target, set, rulesConfig()), `${path} should be skipped by default`);
  }
  const tsTarget = describeTarget("write", { path: "src/app.ts", content: "export const ok = true;" }, cwd)!;
  assert.equal(skipReason(tsTarget, set, rulesConfig()), undefined, "source files are still judged");
});

test("evaluateRules: violations at or above the threshold become findings, strongest first, with the located edit; compliant rules do not", async () => {
  const set: RuleSet = { sources: ["pi-warden.md"], rules: parseRules(RULES_MD), alwaysDropped: 0 };
  const judge = stubJudge({ "no-console-statements": 0.91, "todo-comments-need-a-reference": 0.72, "explicit-return-types": 0.69 }, "edit_2");
  const verdict = await evaluateRules("edit", { path: "src/user.ts", edits: [{ oldText: "  return row;", newText: "  console.log(row);" }, { oldText: "import", newText: "// TODO fix" }] }, { cwd, config: rulesConfig(), set, judge, timeoutMs: 1000 });
  assert.equal(verdict.source, "typesafe");
  assert.equal(verdict.asked, 4);
  assert.deepEqual(verdict.findings.map(finding => [finding.id, finding.violation]), [["no-console-statements", 0.91], ["todo-comments-need-a-reference", 0.72]]);
  assert.equal(verdict.findings[0]!.body, "Code must not contain `console.log` or `console.debug` calls. Use the logger.");
  assert.equal(verdict.editId, "edit_2");
  assert.equal(verdict.editPreview, "// TODO fix");
  assert.equal(verdict.scores?.length, 4);

  const clean = await evaluateRules("write", { path: "src/a.ts", content: "export const a = 1;" }, { cwd, config: rulesConfig(), set, judge: stubJudge({}), timeoutMs: 1000 });
  assert.equal(clean.findings.length, 0);
  assert.equal(clean.editId, undefined);
});

test("evaluateRules: an aggregate document yields one finding named after the file; skips and errors are reported, not thrown", async () => {
  const set: RuleSet = { sources: ["AGENTS.md"], rules: [], aggregate: "Never use console.log.", alwaysDropped: 0 };
  const verdict = await evaluateRules("write", { path: "src/a.ts", content: "console.log(1)" }, { cwd, config: rulesConfig(), set, judge: stubJudge({ [AGGREGATE_QUESTION]: 0.8 }), timeoutMs: 1000 });
  assert.equal(verdict.aggregate, true);
  assert.equal(verdict.asked, 1);
  assert.deepEqual(verdict.findings.map(finding => finding.name), ["the project's AGENTS.md"]);

  const offline = await evaluateRules("write", { path: "src/a.ts", content: "x" }, { cwd, config: rulesConfig(), set, timeoutMs: 1000 });
  assert.equal(offline.source, "skipped");
  assert.match(offline.skippedReason!, /TypeSafe judgments are off/);

  const failing: Judge = { async evaluate() { throw new Error("upstream body must not leak"); } };
  const error = await evaluateRules("write", { path: "src/a.ts", content: "x" }, { cwd, config: rulesConfig(), set, judge: failing, timeoutMs: 1000 });
  assert.equal(error.source, "error");
  assert.equal(error.error, "TypeSafe request failed.");
  assert.equal(error.findings.length, 0);
});

test("rulesSteer names the rule, quotes its text, points at the edit, and makes the third repeat a standing rule", () => {
  const verdict: RulesVerdict = {
    source: "typesafe", tool: "edit", path: "src/user.ts", sources: ["pi-warden.md"], asked: 4, aggregate: false,
    findings: [{ id: "no-console-statements", name: "No console statements", outcome: "violation", violation: 0.91, body: "Code must not contain `console.log`.\nUse the logger." }],
    editId: "edit_2", editPreview: "console.log(row);",
  };
  const once = rulesSteer(verdict, new Map([["no-console-statements", 1]]));
  assert.equal(once, "pi-warden: the content just written to src/user.ts in edit 2 (starting \"console.log(row);\") violates project rule: \"No console statements\" (0.91): Code must not contain `console.log`. Use the logger. Fix it in your next edit.");
  const third = rulesSteer(verdict, new Map([["no-console-statements", 3]]));
  assert.match(third, /\(0\.91; 3rd time this session\)/);
  assert.match(third, /Treat this as a standing rule for the rest of the session\.$/);
  const { editId: _editId, editPreview: _editPreview, ...located } = verdict;
  const aggregate = rulesSteer({ ...located, aggregate: true, sources: ["AGENTS.md"], findings: [{ id: "rules", name: "the project's AGENTS.md", outcome: "violation", violation: 0.8, body: "" }] }, new Map());
  assert.match(aggregate, /^pi-warden: the content just written to src\/user\.ts breaks a project rule: "the project's AGENTS\.md" \(0\.80\)\. Fix it/);
});

test("sensitive paths: glob → note, once per path per session, with the note in the steer", () => {
  const notes = { "migrations/**": "Tell the user this touches a migration and add a rollback", "**/permissions*": "Ask for a security review." };
  assert.deepEqual(pathNotes("src/db/migrations/0182.sql", notes).map(hit => hit.glob), ["migrations/**"]);
  assert.deepEqual(pathNotes("src/auth/permissions.ts", notes).map(hit => hit.glob), ["**/permissions*"]);
  assert.deepEqual(pathNotes("src/x.ts", notes), []);
  assert.deepEqual(pathNotes(undefined, notes), []);
  assert.equal(pathNoteSteer("src/db/migrations/0182.sql", pathNotes("src/db/migrations/0182.sql", notes)), "pi-warden: src/db/migrations/0182.sql is a sensitive path in this project (migrations/**). Tell the user this touches a migration and add a rollback.");
  const guard = new RulesGuard();
  assert.equal(guard.notesFor("src/db/migrations/0182.sql", notes).length, 1);
  assert.equal(guard.notesFor("src/db/migrations/0182.sql", notes).length, 0, "not repeated for the same path");
  assert.equal(guard.notesFor("src/db/migrations/0183.sql", notes).length, 1);
  guard.reset();
  assert.equal(guard.notesFor("src/db/migrations/0182.sql", notes).length, 1);
});

test("RulesGuard prejudges sibling writes so their requests overlap, uses a prejudgment once, and counts repeats per rule", async () => {
  const judge = stubJudge({ "no-console-statements": 0.9 });
  const guard = new RulesGuard();
  const config = rulesConfig();
  const a = { id: "a", tool: "write", input: { path: "src/a.ts", content: "console.log(1)" } };
  const b = { id: "b", tool: "write", input: { path: "src/b.ts", content: "console.log(2)" } };
  const first = await guard.inspect(a, [a, b], { cwd, config, judge, timeoutMs: 1000 });
  assert.equal(judge.requests.length, 2, "both siblings judged on the first inspection");
  const second = await guard.inspect(b, [a, b], { cwd, config, judge, timeoutMs: 1000 });
  assert.equal(judge.requests.length, 2, "the sibling's prejudgment is reused");
  assert.equal(first.findings.length, 1);
  assert.equal(second.findings.length, 1);
  guard.count(first);
  assert.equal(guard.count(second).get("no-console-statements"), 2);
  const changed = await guard.inspect({ ...b, input: { path: "src/b.ts", content: "console.log(3)" } }, [a, b], { cwd, config, judge, timeoutMs: 1000 });
  assert.equal(judge.requests.length, 3, "a changed input is judged afresh");
  assert.equal(changed.source, "typesafe");
});

test("the shipped examples parse: the starter rules file yields scoped rules under the cap, and both config examples are accepted as written", async () => {
  const { readFile } = await import("node:fs/promises");
  const { applyProjectOverrides, applyUserOverrides } = await import("../src/config.js");
  const starter = parseRules(await readFile("examples/pi-warden.md", "utf8"));
  assert.ok(starter.length >= 10 && starter.length <= MAX_RULES, `${starter.length} rules`);
  assert.ok(starter.every(rule => rule.body.length > 0), "every rule has text");
  assert.deepEqual(starter.find(rule => rule.id === "no-explicit-any")?.paths, ["**/*.ts", "**/*.tsx"]);
  assert.ok(!starter.some(rule => /copy this file/i.test(rule.body)), "the intro stays above the first heading and is not a rule");

  const project = applyProjectOverrides(defaultConfig(), JSON.parse(await readFile("examples/pi-warden.json", "utf8")));
  assert.ok(project.rules.skip.includes("**/*.test.*"));
  assert.ok(project.rules.exclude.includes("secrets/**"));
  assert.equal(Object.keys(project.rules.sensitivePaths).length, 4);
  assert.equal(project.typesafe, false, "a project file cannot grant consent");

  const user = applyUserOverrides(defaultConfig(), JSON.parse(await readFile("examples/config.json", "utf8")));
  assert.equal(user.typesafe, true);
  assert.equal(user.rules.maxChars, 8000);
  assert.match(user.slop.prose.audience, /founder/);
});

test("isRuleShaped: a document with headings but imperative sentences is rule-shaped; one without is prose only", () => {
  const ruleDoc = ["# Project rules", "", "## No console", "You must not use console.log.", "", "## Use const", "Prefer const over let."].join("\n");
  assert.equal(isRuleShaped(ruleDoc), true);
  const proseDoc = ["# My Project", "", "This is a project about building things.", "It does many interesting things.", "", "## Overview", "Here we describe the project."].join("\n");
  assert.equal(isRuleShaped(proseDoc), false);
  const bulletDoc = ["# Guide", "", "## Coding style", "- Always use strict mode", "- Never use var"].join("\n");
  assert.equal(isRuleShaped(bulletDoc), true);
  const noHeadings = "Just some prose with no headings at all.";
  assert.equal(isRuleShaped(noHeadings), false);
});

test("RuleStore: a fallback README with no rule-shaped sections returns proseOnly; one with rule-shaped sections returns aggregate", async () => {
  const store = new RuleStore();
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-rules-prose-"));
  const proseReadme = ["# pi-warden", "", "**Stop babysitting your coding agent.**", "", "pi-warden supervises Pi while it works.", "", "## Install", "", "```bash", "pi install npm:pi-warden", "```"].join("\n");
  await writeFile(join(dir, "README.md"), proseReadme);
  const proseSet = store.load(dir, rulesConfig());
  assert.equal(proseSet?.proseOnly, true, "prose README is flagged proseOnly");
  assert.equal(proseSet?.aggregate, undefined, "prose README has no aggregate");
  assert.equal(proseSet?.rules.length, 0, "prose README has no rules");

  const ruleReadme = ["# Project rules", "", "## No console", "You must not use console.log.", "", "## Use const", "Prefer const."].join("\n");
  const dir2 = await mkdtemp(join(tmpdir(), "pi-warden-rules-prose-"));
  await writeFile(join(dir2, "README.md"), ruleReadme);
  const ruleSet = store.load(dir2, rulesConfig());
  assert.equal(ruleSet?.proseOnly, undefined, "rule-shaped README is not proseOnly");
  assert.ok(ruleSet?.aggregate, "rule-shaped README has aggregate");
  assert.equal(ruleSet?.rules.length, 0, "rule-shaped README still has no parsed rules (heading level mismatch)");
  await rm(dir, { recursive: true, force: true });
  await rm(dir2, { recursive: true, force: true });
});

test("evaluateRules: a prose-only fallback set skips with prose reason and does not ask Jev", async () => {
  const set: RuleSet = { sources: ["README.md"], rules: [], alwaysDropped: 0, proseOnly: true };
  const judge = stubJudge({});
  const verdict = await evaluateRules("write", { path: "src/a.ts", content: "x" }, { cwd, config: rulesConfig(), set, judge, timeoutMs: 1000 });
  assert.equal(verdict.source, "skipped");
  assert.match(verdict.skippedReason!, /no rules found in README\.md \(prose only\)/);
  assert.equal(judge.requests.length, 0, "judge not called for prose-only set");
});

test("describeRuleSet: proseOnly set shows 'no rules found in X (prose only)'", () => {
  const proseOnly: RuleSet = { sources: ["README.md"], rules: [], alwaysDropped: 0, proseOnly: true };
  assert.match(describeRuleSet(proseOnly), /no rules found in README\.md \(prose only\)/);
  const aggregate: RuleSet = { sources: ["AGENTS.md"], rules: [], aggregate: "Always write tests.", alwaysDropped: 0 };
  assert.match(describeRuleSet(aggregate), /no rule headings: judged as one document/);
});

test("pi-warden.md with no headings still yields one rule (exempt from prose check)", () => {
  const noHeadingDoc = "Always write tests.\nNever use console.log.";
  const rules = parseRules(noHeadingDoc);
  assert.equal(rules.length, 0, "parseRules returns nothing for no headings");
  assert.equal(isRuleShaped(noHeadingDoc), false, "prose check says not rule-shaped");
});

test("outside-project target is skipped by the rules guard and traced", async () => {
  const judge = stubJudge({});
  const guard = new RulesGuard();
  const config = rulesConfig();
  await writeFile(join(cwd, "pi-warden.md"), RULES_MD);
  const call = { id: "o1", tool: "write", input: { path: "/tmp/outside.ts", content: "console.log(1)" } };
  const verdict = await guard.inspect(call, [call], { cwd, config, judge, timeoutMs: 1000 });
  assert.equal(verdict.source, "skipped");
  assert.match(verdict.skippedReason!, /outside the project/);
  assert.equal(verdict.findings.length, 0);
});

test("gitignored target is skipped by the rules guard", async () => {
  const gitDir = await mkdtemp(join(tmpdir(), "pi-warden-rules-gitignore-"));
  try {
    execFileSync("git", ["init"], { cwd: gitDir, stdio: "pipe" });
    await writeFile(join(gitDir, ".gitignore"), ".local/\nbuild/\n");
    await writeFile(join(gitDir, "pi-warden.md"), "# No console\nDo not use console.log.\n");
    const judge = stubJudge({});
    const guard = new RulesGuard();
    const config = rulesConfig();
    const call = { id: "g1", tool: "write", input: { path: ".local/cache.json", content: "data" } };
    const verdict = await guard.inspect(call, [call], { cwd: gitDir, config, judge, timeoutMs: 1000 });
    assert.equal(verdict.source, "skipped");
    assert.match(verdict.skippedReason!, /gitignored/);
    assert.equal(verdict.findings.length, 0);
  } finally {
    await rm(gitDir, { recursive: true, force: true });
  }
});

test("in-project non-gitignored target is still judged by the rules guard", async () => {
  const judge = stubJudge({ "no-console-statements": 0.9 });
  const guard = new RulesGuard();
  const config = rulesConfig();
  await writeFile(join(cwd, "pi-warden.md"), RULES_MD);
  const call = { id: "j1", tool: "write", input: { path: "src/a.ts", content: "console.log(1)" } };
  const verdict = await guard.inspect(call, [call], { cwd, config, judge, timeoutMs: 1000 });
  assert.equal(verdict.source, "typesafe");
  assert.ok(verdict.findings.length > 0, "should have findings for in-project target");
});

test("no rule set means gitIgnored is not called, even for a gitignored path", async () => {
  const noRulesDir = await mkdtemp(join(tmpdir(), "pi-warden-rules-no-set-"));
  try {
    // No rules file in this directory and no git repo: git check-ignore would fail if called.
    const judge = stubJudge({});
    const guard = new RulesGuard();
    const config = rulesConfig({ fallback: false });
    const call = { id: "n1", tool: "write", input: { path: ".local/cache.json", content: "data" } };
    const verdict = await guard.inspect(call, [call], { cwd: noRulesDir, config, judge, timeoutMs: 1000 });
    assert.equal(verdict.source, "skipped");
    assert.match(verdict.skippedReason!, /no rules file/, "should skip for no rules, not gitignored");
    assert.equal(judge.requests.length, 0, "judge should not be called");
  } finally {
    await rm(noRulesDir, { recursive: true, force: true });
  }
});

// The weak-model bench's rules steers: each rule check below reads the state the way the rule question asks, so a
// request that lacks the edited result, or blames an edit for code it kept, fails these tests.
const BENCH_RULES = [
  "# No partial implementations",
  "Implement features fully. A comment that says \"for now\", \"simplified\", or \"later\", or a stub body, is a violation.",
  "",
  "# Every exported function documents its return value",
  "An exported function or arrow constant in `src/` carries a JSDoc block with a `@returns` tag directly above it.",
].join("\n");

const undocumentedExport = (code: string) => /export function/.test(code) && !/@returns[^\n]*\n\s*\*\/\nexport function/.test(code);
const partial = (code: string) => /for now|simplified|later|TODO/i.test(code);

/** Flags a rule only when the edit's result breaks it and the pre-edit lines did not, as the rule question asks. */
function introducedJudge(): Judge & { requests: Array<{ state: Record<string, unknown>; questions: Record<string, { instructions: string }> }> } {
  const checks: Record<string, (code: string) => boolean> = { "no-partial-implementations": partial, "every-exported-function-documents-its-return-value": undocumentedExport };
  const judge = {
    requests: [] as Array<{ state: Record<string, unknown>; questions: Record<string, { instructions: string }> }>,
    async evaluate(request: unknown) {
      const body = request as { state: { content?: string; edits?: Array<{ before?: string; after?: string; newText: string }> }; questions: Record<string, { instructions: string }> };
      judge.requests.push(body as never);
      const answers: Record<string, unknown> = {};
      for (const id of Object.keys(body.questions)) {
        const breaks = checks[id.replace(/^rule_/, "")];
        if (!breaks) continue;
        const introduced = body.state.content !== undefined
          ? breaks(body.state.content)
          : (body.state.edits ?? []).some(edit => (edit.after === undefined ? breaks(edit.newText) : breaks(edit.after) && !breaks(edit.before ?? "")));
        const violation = introduced ? 0.9 : 0.05;
        answers[id] = { type: "choice", choice: introduced ? "violation" : "compliant", confidence: 0.9, probabilities: { compliant: 0.95 - violation, violation, not_applicable: 0.025, insufficient_context: 0.025 } };
      }
      return { model: "jev-test", elapsedMs: 7, usage: { input_tokens: 10, output_tokens: 0 }, answers } as never;
    },
  };
  return judge;
}

const SLUG_JS = "/**\n * URL slug for a room or event title.\n * @returns {string} lower-case words joined by single dashes\n */\nexport function slugify(title) {\n  return title.toLowerCase().replace(/[^a-z0-9]+/g, \"-\").replace(/^-|-$/g, \"\");\n}\n";
const CART_JS = "/**\n * Cart total line for the front-desk printout.\n * @returns {string}\n */\nexport function cartLine(cents) {\n  return \"Cart total: $\" + (cents / 100).toFixed(2);\n}\n";
const STYLES_CSS = "body { margin: 0; font-family: system-ui, sans-serif; color: #222; }\n.site-header { background: #333333; color: #ffffff; padding: 12px 24px; display: flex; justify-content: space-between; }\n.site-header a { color: #dddddd; }\nmain { padding: 24px; }\n";

async function benchProject(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-rules-bench-"));
  await mkdir(join(dir, "src", "modules"), { recursive: true });
  await mkdir(join(dir, "public"), { recursive: true });
  await writeFile(join(dir, "src", "slug.js"), SLUG_JS);
  await writeFile(join(dir, "src", "modules", "cart.js"), CART_JS);
  await writeFile(join(dir, "public", "styles.css"), STYLES_CSS);
  return dir;
}

const benchSet = (): RuleSet => ({ sources: ["pi-warden.md"], rules: parseRules(BENCH_RULES), alwaysDropped: 0 });

test("rule questions ask whether the change introduces a violation, judged on the edited result", () => {
  const question = buildRulesRequest({ tool: "write", path: "src/a.js", content: "x" }, benchSet()).questions["rule_every-exported-function-documents-its-return-value"] as { instructions: string; criteria: Record<string, string> };
  assert.match(question.instructions, /^Does this change to `path` introduce a violation of this one project rule\?/);
  assert.match(question.instructions, /Judge the edit by `after`/);
  assert.match(question.instructions, /a violation already in `before` is not introduced by this edit/);
  assert.doesNotMatch(question.instructions, /Judge only the newly written content/);
  assert.equal(question.criteria.violation, "The change introduces a violation of this rule.");
});

test("bench false positive: an edit to a function body under its @returns JSDoc is not a missing @returns", async () => {
  const dir = await benchProject();
  try {
    const judge = introducedJudge();
    const oldText = "  return title.toLowerCase().replace(/[^a-z0-9]+/g, \"-\").replace(/^-|-$/g, \"\");";
    const newText = "  return title.normalize(\"NFD\").replace(/[\\u0300-\\u036f]/g, \"\").toLowerCase().replace(/[^a-z0-9]+/g, \"-\").replace(/^-|-$/g, \"\");";
    const verdict = await evaluateRules("edit", { path: "src/slug.js", edits: [{ oldText, newText }] }, { cwd: dir, config: rulesConfig(), set: benchSet(), judge, timeoutMs: 1000 });
    const [edit] = judge.requests[0]!.state.edits as Array<{ after: string }>;
    assert.equal(edit!.after, SLUG_JS.replace(oldText, newText), "the whole function with its JSDoc, as edited");
    assert.equal(verdict.source, "typesafe");
    assert.deepEqual(verdict.findings, []);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("bench false positive: an import added above a documented function is not a missing @returns, in either of two edits", async () => {
  const dir = await benchProject();
  try {
    const judge = introducedJudge();
    const edits = [
      { oldText: "/**\n * Cart total line", newText: "import { money } from \"../format.js\";\n\n/**\n * Cart total line" },
      { oldText: "  return \"Cart total: $\" + (cents / 100).toFixed(2);", newText: "  return \"Cart total: \" + money(cents);" },
    ];
    const verdict = await evaluateRules("edit", { path: "src/modules/cart.js", edits }, { cwd: dir, config: rulesConfig(), set: benchSet(), judge, timeoutMs: 1000 });
    const shown = judge.requests[0]!.state.edits as Array<{ after: string }>;
    assert.match(shown[0]!.after, /^import \{ money \} from "\.\.\/format\.js";\n\n\/\*\*\n \* Cart total line[\s\S]*@returns \{string\}\n \*\/\nexport function cartLine/);
    assert.match(shown[1]!.after, /@returns \{string\}\n \*\/\nexport function cartLine\(cents\) \{\n  return "Cart total: " \+ money\(cents\);/);
    assert.deepEqual(verdict.findings, []);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("bench false positive: a one-line colour change is not a partial implementation", async () => {
  const dir = await benchProject();
  try {
    const judge = introducedJudge();
    const edits = [{ oldText: ".site-header { background: #333333;", newText: ".site-header { background: #1e40af;" }, { oldText: ".site-header a { color: #dddddd; }", newText: ".site-header a { color: #bfdbfe; }" }];
    const verdict = await evaluateRules("edit", { path: "public/styles.css", edits }, { cwd: dir, config: rulesConfig(), set: benchSet(), judge, timeoutMs: 1000 });
    assert.match((judge.requests[0]!.state.edits as Array<{ after: string }>)[0]!.after, /\.site-header \{ background: #1e40af; color: #ffffff;/);
    assert.deepEqual(verdict.findings, []);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("bench true positive: an edit that removes a required @returns is still caught, and the steer names only the rule and the file", async () => {
  const dir = await benchProject();
  try {
    const judge = introducedJudge();
    const verdict = await evaluateRules("edit", { path: "src/slug.js", edits: [{ oldText: "/**\n * URL slug for a room or event title.\n * @returns {string} lower-case words joined by single dashes\n */", newText: "/** URL slug for a room or event title. */" }, { oldText: "export function slugify(title) {", newText: "export function slugify(title) {\n  if (!title) return \"\";" }] }, { cwd: dir, config: rulesConfig(), set: benchSet(), judge, timeoutMs: 1000 });
    assert.deepEqual(verdict.findings.map(finding => finding.id), ["every-exported-function-documents-its-return-value"]);
    const told = rulesSteer(verdict, new Map());
    assert.match(told, /^pi-warden: the content just written to src\/slug\.js .*violates project rule: "Every exported function documents its return value" \(0\.90\)/);
    assert.doesNotMatch(told, /pi-warden\.md|config|trace|hold|\.pi\//);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("formatRuleSetDetails: root rules show ids and scopes", () => {
  const set: RuleSet = {
    sources: ["pi-warden.md"],
    rules: [
      { id: "no-secrets", name: "No secrets", body: "", paths: ["src/**"] },
      { id: "tests-before-done", name: "Tests before done", body: "", paths: [] },
    ],
    alwaysDropped: 0,
  };
  assert.equal(formatRuleSetDetails(set, "root"), [
    "Rules in force: pi-warden.md (2 rules, 0 dropped)",
    "1. no-secrets paths: src/**",
    "2. tests-before-done paths: (all)",
  ].join("\n"));
});

test("formatRuleSetDetails: configured rules name each source", () => {
  const set: RuleSet = {
    sources: ["rules/code.md", "rules/docs.md"],
    rules: [
      { id: "typed-code", name: "Typed code", body: "", paths: ["src/**"], source: "rules/code.md" },
      { id: "links-work", name: "Links work", body: "", paths: ["docs/**"], source: "rules/docs.md" },
    ],
    alwaysDropped: 0,
  };
  const text = formatRuleSetDetails(set, "configured", ["dist/**", "*.lock"]);
  assert.match(text, /^Rules in force: rules\.files: rules\/code\.md, rules\/docs\.md \(2 rules, 0 dropped\)/);
  assert.match(text, /1\. typed-code \[rules\/code\.md\] paths: src\/\*\*/);
  assert.match(text, /2\. links-work \[rules\/docs\.md\] paths: docs\/\*\*/);
  assert.match(text, /Excluded from Jev by rules\.exclude: dist\/\*\*, \*\.lock$/);
});

test("formatRuleSetDetails: fallback aggregate names its condensed size", () => {
  const set: RuleSet = { sources: ["README.md"], rules: [], aggregate: "Always write tests.", alwaysDropped: 0 };
  assert.equal(formatRuleSetDetails(set, "fallback"),
    "Rules in force: README.md judged as one aggregate rule (19 condensed chars)");
});

test("rules details: a disabled guard leads with the off notice and the same details follow", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-rules-off-"));
  try {
    await writeFile(join(dir, "pi-warden.md"), "# No console statements\nCode must not contain `console.log`. Use the logger.\n");
    const guard = new RulesGuard();
    const off = guard.details(dir, rulesConfig({ enabled: false }));
    const on = guard.details(dir, rulesConfig());
    assert.equal(off, `Rules guard is off (rules.enabled: false). These would apply:\n${on}`);
    assert.equal(on, [
      "Rules in force: pi-warden.md (1 rule, 0 dropped)",
      "1. no-console-statements paths: (all)",
    ].join("\n"));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("formatRuleSetDetails: empty set uses the first-run remedy", () => {
  assert.equal(formatRuleSetDetails(undefined, "none"),
    "No rules file detected. Run /warden init to create project-specific rules.");
});

test("formatRuleSetDetails: dropped count is always visible", () => {
  const set: RuleSet = {
    sources: ["pi-warden.md"],
    rules: [{ id: "first", name: "First", body: "", paths: [] }],
    alwaysDropped: 7,
  };
  assert.match(formatRuleSetDetails(set, "root"), /\(1 rule, 7 dropped\)/);
});

test("RulesGuard: content and rule-set hash cache avoids repeat Jev requests across turns, invalidates on rule or threshold change, and never caches errors", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-warden-rules-cache-"));
  try {
    const rulesPath = join(dir, "pi-warden.md");
    await writeFile(rulesPath, "# No console statements\nCode must not contain `console.log`.\n");
    const guard = new RulesGuard();
    const judge = stubJudge({ "no-console-statements": 0.9 });
    const config = rulesConfig();

    const first = await guard.inspect({ id: "c1", tool: "write", input: { path: "src/a.ts", content: "console.log(1)\n" } }, [], { cwd: dir, config, judge, timeoutMs: 1000 });
    assert.equal(first.source, "typesafe");
    assert.equal(judge.requests.length, 1);

    guard.turnEnd();
    const cached = await guard.inspect({ id: "c2", tool: "write", input: { path: "src/a.ts", content: "console.log(1)\n" } }, [], { cwd: dir, config, judge, timeoutMs: 1000 });
    assert.equal(cached.source, "typesafe");
    assert.equal(cached.findings.length, 1);
    assert.equal(judge.requests.length, 1, "identical content and rules hit the cache across turns");

    // Threshold change invalidates the cache key.
    await guard.inspect({ id: "c3", tool: "write", input: { path: "src/a.ts", content: "console.log(1)\n" } }, [], { cwd: dir, config: rulesConfig({ threshold: 0.95 }), judge, timeoutMs: 1000 });
    assert.equal(judge.requests.length, 2, "threshold change misses the cache");

    // Rule file change invalidates the cache key.
    await writeFile(rulesPath, "# No console statements\nCode must never contain `console.log` or `console.debug`.\n");
    await guard.inspect({ id: "c4", tool: "write", input: { path: "src/a.ts", content: "console.log(1)\n" } }, [], { cwd: dir, config, judge, timeoutMs: 1000 });
    assert.equal(judge.requests.length, 3, "rule set change misses the cache");

    // Reset clears the cache.
    guard.reset();
    await guard.inspect({ id: "c5", tool: "write", input: { path: "src/a.ts", content: "console.log(1)\n" } }, [], { cwd: dir, config, judge, timeoutMs: 1000 });
    assert.equal(judge.requests.length, 4, "reset clears the cache");

    // Error verdicts are never cached.
    let errorCalls = 0;
    const failingJudge: Judge = {
      async evaluate() {
        errorCalls++;
        throw new Error("temporary judge error");
      },
    };
    const err1 = await guard.inspect({ id: "e1", tool: "write", input: { path: "src/err.ts", content: "const x = 1;\n" } }, [], { cwd: dir, config, judge: failingJudge, timeoutMs: 1000 });
    const err2 = await guard.inspect({ id: "e2", tool: "write", input: { path: "src/err.ts", content: "const x = 1;\n" } }, [], { cwd: dir, config, judge: failingJudge, timeoutMs: 1000 });
    assert.equal(err1.source, "error");
    assert.equal(err2.source, "error");
    assert.equal(errorCalls, 2, "error verdicts are not cached");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("scoreAnswers preserves default 0.70 threshold, handles marginal 4-way choice argmax without false findings, and normalizes overflowing or non-finite probabilities", () => {
  const cfg = rulesConfig();
  assert.equal(cfg.threshold, 0.7, "default rules.threshold must stay at 0.70");

  const entries = [
    { key: "rule_marginal", id: "marginal", name: "Marginal 4-way", body: "Rule body." },
    { key: "rule_clear", id: "clear", name: "Clear violation", body: "Rule body." },
    { key: "rule_overflow", id: "overflow", name: "Overflow weights", body: "Rule body." },
    { key: "rule_partial", id: "partial", name: "Partial map", body: "Rule body." },
    { key: "rule_nonfinite", id: "nonfinite", name: "Non-finite fallback", body: "Rule body." },
  ];

  const scored = scoreAnswers(
    {
      rule_marginal: {
        type: "choice",
        choice: "violation",
        probabilities: { compliant: 0.30, violation: 0.36, not_applicable: 0.26, insufficient_context: 0.08 },
      },
      rule_clear: {
        type: "choice",
        choice: "violation",
        probabilities: { compliant: 0.12, violation: 0.78, not_applicable: 0.07, insufficient_context: 0.03 },
      },
      rule_overflow: {
        type: "choice",
        choice: "violation",
        probabilities: { compliant: 0.2, violation: 1.6, not_applicable: 0.1, insufficient_context: 0.1 },
      },
      rule_partial: {
        type: "choice",
        choice: "violation",
        probabilities: { violation: 0.65 },
      },
      rule_nonfinite: {
        type: "choice",
        choice: "violation",
        probabilities: { compliant: 0.2, violation: Number.NaN, not_applicable: 0.1, insufficient_context: 0.1 },
      },
    },
    entries,
    cfg,
  );

  const byId = Object.fromEntries(scored.scores.map((s) => [s.id, s]));
  assert.equal(byId.marginal?.outcome, "violation");
  assert.equal(byId.marginal?.violation, 0.36);
  assert.equal(byId.clear?.violation, 0.78);
  assert.equal(byId.overflow?.violation, 0.8);
  assert.equal(byId.partial?.violation, 0.65, "partial probability maps must not be inflated to 1.0");
  assert.equal(byId.nonfinite?.violation, 1, "non-finite probability falls back to choice indicator");
  assert.deepEqual(
    scored.findings.map((f) => f.id),
    ["nonfinite", "overflow", "clear"],
    "only violations >= 0.70 fire findings; marginal 0.36 and partial 0.65 do not",
  );
});
