import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import {
  evaluatePrRelease,
  extractChangelogNotes,
  isBumpCommitSubject,
  parseCliArgs,
} from "../scripts/check-pr-release.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const PRE_PUSH_GUARD = join(REPO_ROOT, "scripts", "pre-push-guard.sh");
const CHECK_PR_RELEASE = join(REPO_ROOT, "scripts", "check-pr-release.mjs");

// Scrub inherited git environment variables so temp repos never touch the parent checkout.
const GIT_ENV_KEYS = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_PREFIX",
] as const;

function cleanGitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of GIT_ENV_KEYS) delete env[key];
  return env;
}

function makePackageJson(version: string): string {
  return `${JSON.stringify({ name: "example-pkg", version }, null, 2)}\n`;
}

function makeLockJson(rootVersion: string, packageVersion = rootVersion): string {
  return `${JSON.stringify(
    {
      name: "example-pkg",
      version: rootVersion,
      lockfileVersion: 3,
      packages: { "": { name: "example-pkg", version: packageVersion } },
    },
    null,
    2,
  )}\n`;
}

function makeChangelog(sections: readonly { heading: string; body: string }[]): string {
  const rendered = sections.map((section) => `## ${section.heading}\n\n${section.body}`).join("\n\n");
  return `# Changelog\n\n${rendered}\n`;
}

interface TempRepo {
  dir: string;
  baseSha: string;
  git: (...args: string[]) => string;
  write: (relPath: string, content: string) => void;
  commitAll: (message: string) => string;
  cleanup: () => void;
}

function createTempRepo(initialVersion = "1.0.0"): TempRepo {
  const dir = mkdtempSync(join(tmpdir(), "pi-warden-release-guard-"));
  const env = cleanGitEnv();
  const git = (...args: string[]): string =>
    execFileSync(
      "git",
      ["-c", "user.name=Test User", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args],
      { cwd: dir, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    ).trim();

  const write = (relPath: string, content: string): void => {
    const full = join(dir, relPath);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content, "utf8");
  };

  const commitAll = (message: string): string => {
    git("add", "-A");
    git("commit", "-q", "-m", message);
    return git("rev-parse", "HEAD");
  };

  git("init", "-q", "-b", "main");
  write("package.json", makePackageJson(initialVersion));
  write("package-lock.json", makeLockJson(initialVersion));
  write(
    "CHANGELOG.md",
    makeChangelog([
      { heading: "Unreleased", body: "<!-- Empty. Next release starts here. -->" },
      { heading: initialVersion, body: "### Added\n\n- Initial release." },
    ]),
  );
  write("src/index.ts", "export const value = 1;\n");
  const baseSha = commitAll("chore: initial commit");

  return {
    dir,
    baseSha,
    git,
    write,
    commitAll,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function runPrePushGuard(stdin: string) {
  return spawnSync(PRE_PUSH_GUARD, [], {
    input: stdin,
    encoding: "utf8",
    env: cleanGitEnv(),
  });
}

test("pre-push-guard blocks direct pushes to refs/heads/main", () => {
  const single = runPrePushGuard("refs/heads/main 1111111 refs/heads/main 2222222\n");
  assert.equal(single.status, 1);
  assert.match(single.stderr, /refs\/heads\/main/);

  const noNewline = runPrePushGuard("refs/heads/feat/demo 1111111 refs/heads/main 2222222");
  assert.equal(noNewline.status, 1);
  assert.match(noNewline.stderr, /refs\/heads\/main/);

  const multiRef = runPrePushGuard(
    "refs/heads/feat/demo 1111111 refs/heads/feat/demo 0000000\nrefs/heads/main 3333333 refs/heads/main 2222222\n",
  );
  assert.equal(multiRef.status, 1);
});

test("pre-push-guard allows feature branches, release tags, and empty input", () => {
  const feature = runPrePushGuard("refs/heads/feat/demo 1111111 refs/heads/feat/demo 0000000\n");
  assert.equal(feature.status, 0, feature.stderr);

  const tag = runPrePushGuard("refs/tags/v2.21.4 1111111 refs/tags/v2.21.4 0000000\n");
  assert.equal(tag.status, 0, tag.stderr);

  const empty = runPrePushGuard("");
  assert.equal(empty.status, 0, empty.stderr);
});

test("pre-push-guard enforces main push block as a real git pre-push hook", () => {
  const repo = createTempRepo("1.0.0");
  const bareDir = mkdtempSync(join(tmpdir(), "pi-warden-release-bare-"));
  const env = cleanGitEnv();
  try {
    execFileSync("git", ["init", "-q", "--bare", bareDir], { env, stdio: "pipe" });
    repo.git("remote", "add", "origin", bareDir);
    repo.git("push", "-q", "origin", "main");

    const hookPath = join(repo.dir, ".git", "hooks", "pre-push");
    copyFileSync(PRE_PUSH_GUARD, hookPath);
    chmodSync(hookPath, 0o755);

    repo.write("src/index.ts", "export const value = 2;\n");
    repo.commitAll("feat: update value");

    const blockedMain = spawnSync("git", ["push", "origin", "main"], {
      cwd: repo.dir,
      env,
      encoding: "utf8",
    });
    assert.notEqual(blockedMain.status, 0);
    assert.match(blockedMain.stderr, /refs\/heads\/main/);

    repo.git("checkout", "-q", "-b", "feat/demo");
    const allowedBranch = spawnSync("git", ["push", "origin", "feat/demo"], {
      cwd: repo.dir,
      env,
      encoding: "utf8",
    });
    assert.equal(allowedBranch.status, 0, allowedBranch.stderr);

    repo.git("tag", "v2.21.4");
    const allowedTag = spawnSync("git", ["push", "origin", "v2.21.4"], {
      cwd: repo.dir,
      env,
      encoding: "utf8",
    });
    assert.equal(allowedTag.status, 0, allowedTag.stderr);
  } finally {
    repo.cleanup();
    rmSync(bareDir, { recursive: true, force: true });
  }
});

test("check-pr-release passes contributor or draft PR without a version bump", () => {
  const repo = createTempRepo("1.0.0");
  try {
    repo.git("checkout", "-q", "-b", "feat/contributor");
    repo.write("src/index.ts", "export const value = 2;\n");
    const headSha = repo.commitAll("feat: update value");

    const result = evaluatePrRelease({ baseRef: repo.baseSha, headRef: headSha, cwd: repo.dir });
    assert.equal(result.ok, true, result.errors.join("\n"));
    assert.equal(result.bumped, false);
    assert.equal(result.version, "1.0.0");
  } finally {
    repo.cleanup();
  }
});

test("check-pr-release passes feature PR with code commit and final version bump commit", () => {
  const repo = createTempRepo("1.0.0");
  try {
    repo.git("checkout", "-q", "-b", "feat/valid-bump");
    repo.write("src/index.ts", "export const value = 2;\n");
    repo.commitAll("feat: update value");

    repo.write("package.json", makePackageJson("1.0.1"));
    repo.write("package-lock.json", makeLockJson("1.0.1"));
    repo.write(
      "CHANGELOG.md",
      makeChangelog([
        { heading: "Unreleased", body: "<!-- Empty. Next release starts here. -->" },
        { heading: "1.0.1", body: "### Changed\n\n- Updated value." },
        { heading: "1.0.0", body: "### Added\n\n- Initial release." },
      ]),
    );
    const exactBumpHead = repo.commitAll("chore: version bump to 1.0.1");

    const exactResult = evaluatePrRelease({ baseRef: repo.baseSha, headRef: exactBumpHead, cwd: repo.dir });
    assert.equal(exactResult.ok, true, exactResult.errors.join("\n"));
    assert.equal(exactResult.bumped, true);
    assert.equal(exactResult.version, "1.0.1");

    repo.git("commit", "--amend", "-q", "-m", "chore: version bump to 1.0.1 (#243)");
    const suffixHead = repo.git("rev-parse", "HEAD");
    const suffixResult = evaluatePrRelease({ baseRef: repo.baseSha, headRef: suffixHead, cwd: repo.dir });
    assert.equal(suffixResult.ok, true, suffixResult.errors.join("\n"));
  } finally {
    repo.cleanup();
  }
});

test("check-pr-release rejects bump-only PR with zero non-release changes", () => {
  const repo = createTempRepo("1.0.0");
  try {
    repo.git("checkout", "-q", "-b", "chore/bump-only");
    repo.write("package.json", makePackageJson("1.0.1"));
    repo.write("package-lock.json", makeLockJson("1.0.1"));
    repo.write(
      "CHANGELOG.md",
      makeChangelog([
        { heading: "Unreleased", body: "<!-- Empty. -->" },
        { heading: "1.0.1", body: "### Fixed\n\n- Backfill release bump." },
        { heading: "1.0.0", body: "### Added\n\n- Initial release." },
      ]),
    );
    const headSha = repo.commitAll("chore: version bump to 1.0.1");

    const result = evaluatePrRelease({ baseRef: repo.baseSha, headRef: headSha, cwd: repo.dir });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((error) => /only release files/i.test(error)), result.errors.join("\n"));
  } finally {
    repo.cleanup();
  }
});

test("check-pr-release rejects code commit added after the version bump commit", () => {
  const repo = createTempRepo("1.0.0");
  try {
    repo.git("checkout", "-q", "-b", "feat/code-after-bump");
    repo.write("src/index.ts", "export const value = 2;\n");
    repo.commitAll("feat: update value");

    repo.write("package.json", makePackageJson("1.0.1"));
    repo.write("package-lock.json", makeLockJson("1.0.1"));
    repo.write(
      "CHANGELOG.md",
      makeChangelog([
        { heading: "Unreleased", body: "<!-- Empty. -->" },
        { heading: "1.0.1", body: "### Changed\n\n- Updated value." },
        { heading: "1.0.0", body: "### Added\n\n- Initial release." },
      ]),
    );
    repo.commitAll("chore: version bump to 1.0.1");

    repo.write("src/index.ts", "export const value = 3;\n");
    const headSha = repo.commitAll("fix: tweak value after bump");

    const result = evaluatePrRelease({ baseRef: repo.baseSha, headRef: headSha, cwd: repo.dir });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((error) => /subject/i.test(error)), result.errors.join("\n"));
    assert.ok(result.errors.some((error) => /only release files/i.test(error)), result.errors.join("\n"));
  } finally {
    repo.cleanup();
  }
});

test("check-pr-release rejects bump commit that mixes source code with package.json", () => {
  const repo = createTempRepo("1.0.0");
  try {
    repo.git("checkout", "-q", "-b", "feat/mixed-bump");
    repo.write("src/index.ts", "export const value = 2;\n");
    repo.write("package.json", makePackageJson("1.0.1"));
    repo.write("package-lock.json", makeLockJson("1.0.1"));
    repo.write(
      "CHANGELOG.md",
      makeChangelog([
        { heading: "Unreleased", body: "<!-- Empty. -->" },
        { heading: "1.0.1", body: "### Changed\n\n- Updated value." },
        { heading: "1.0.0", body: "### Added\n\n- Initial release." },
      ]),
    );
    const headSha = repo.commitAll("chore: version bump to 1.0.1");

    const result = evaluatePrRelease({ baseRef: repo.baseSha, headRef: headSha, cwd: repo.dir });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((error) => error.includes("src/index.ts")), result.errors.join("\n"));
  } finally {
    repo.cleanup();
  }
});

test("check-pr-release rejects bump commit when package-lock.json is out of sync", () => {
  const repo = createTempRepo("1.0.0");
  try {
    repo.git("checkout", "-q", "-b", "feat/stale-lock");
    repo.write("src/index.ts", "export const value = 2;\n");
    repo.commitAll("feat: update value");

    repo.write("package.json", makePackageJson("1.0.1"));
    repo.write("package-lock.json", makeLockJson("1.0.1", "1.0.0"));
    repo.write(
      "CHANGELOG.md",
      makeChangelog([
        { heading: "Unreleased", body: "<!-- Empty. -->" },
        { heading: "1.0.1", body: "### Changed\n\n- Updated value." },
        { heading: "1.0.0", body: "### Added\n\n- Initial release." },
      ]),
    );
    const partialLockHead = repo.commitAll("chore: version bump to 1.0.1");

    const partialResult = evaluatePrRelease({ baseRef: repo.baseSha, headRef: partialLockHead, cwd: repo.dir });
    assert.equal(partialResult.ok, false);
    assert.ok(
      partialResult.errors.some((error) => error.includes('packages[""].version')),
      partialResult.errors.join("\n"),
    );

    repo.write("package-lock.json", makeLockJson("1.0.0", "1.0.0"));
    repo.git("add", "package-lock.json");
    repo.git("commit", "--amend", "-q", "--no-edit");
    const staleLockHead = repo.git("rev-parse", "HEAD");
    const staleResult = evaluatePrRelease({ baseRef: repo.baseSha, headRef: staleLockHead, cwd: repo.dir });
    assert.equal(staleResult.ok, false);
    assert.ok(
      staleResult.errors.some((error) => error.includes("package-lock.json root version")),
      staleResult.errors.join("\n"),
    );
  } finally {
    repo.cleanup();
  }
});

test("check-pr-release rejects bump commit when CHANGELOG.md omits version notes", () => {
  const repo = createTempRepo("1.0.0");
  try {
    repo.git("checkout", "-q", "-b", "feat/missing-changelog");
    repo.write("src/index.ts", "export const value = 2;\n");
    repo.commitAll("feat: update value");

    repo.write("package.json", makePackageJson("1.0.1"));
    repo.write("package-lock.json", makeLockJson("1.0.1"));
    const missingHead = repo.commitAll("chore: version bump to 1.0.1");

    const missingResult = evaluatePrRelease({ baseRef: repo.baseSha, headRef: missingHead, cwd: repo.dir });
    assert.equal(missingResult.ok, false);
    assert.ok(
      missingResult.errors.some((error) => error.includes("## 1.0.1")),
      missingResult.errors.join("\n"),
    );

    repo.write(
      "CHANGELOG.md",
      makeChangelog([
        { heading: "Unreleased", body: "<!-- Empty. -->" },
        { heading: "1.0.1", body: "<!-- Empty. -->" },
        { heading: "1.0.0", body: "### Added\n\n- Initial release." },
      ]),
    );
    repo.git("add", "CHANGELOG.md");
    repo.git("commit", "--amend", "-q", "--no-edit");
    const emptySectionHead = repo.git("rev-parse", "HEAD");
    const emptyResult = evaluatePrRelease({ baseRef: repo.baseSha, headRef: emptySectionHead, cwd: repo.dir });
    assert.equal(emptyResult.ok, false);
    assert.ok(emptyResult.errors.some((error) => error.includes("## 1.0.1")), emptyResult.errors.join("\n"));
  } finally {
    repo.cleanup();
  }
});

test("check-pr-release uses merge-base so main advancing does not break unbumped PRs and catches version collisions", () => {
  const repo = createTempRepo("1.0.0");
  try {
    repo.git("checkout", "-q", "-b", "feat/unbumped");
    repo.write("src/feature.ts", "export const feat = true;\n");
    const unbumpedHead = repo.commitAll("feat: add feature");

    repo.git("checkout", "-q", "main");
    repo.write("src/other.ts", "export const other = 1;\n");
    repo.commitAll("feat: land other change on main");
    repo.write("package.json", makePackageJson("1.0.1"));
    repo.write("package-lock.json", makeLockJson("1.0.1"));
    repo.write(
      "CHANGELOG.md",
      makeChangelog([
        { heading: "Unreleased", body: "<!-- Empty. -->" },
        { heading: "1.0.1", body: "### Added\n\n- Other change." },
        { heading: "1.0.0", body: "### Added\n\n- Initial release." },
      ]),
    );
    const advancedMain = repo.commitAll("chore: version bump to 1.0.1");

    const unbumpedResult = evaluatePrRelease({ baseRef: advancedMain, headRef: unbumpedHead, cwd: repo.dir });
    assert.equal(unbumpedResult.ok, true, unbumpedResult.errors.join("\n"));
    assert.equal(unbumpedResult.bumped, false);

    repo.git("checkout", "-q", "feat/unbumped");
    repo.write("package.json", makePackageJson("1.0.1"));
    repo.write("package-lock.json", makeLockJson("1.0.1"));
    repo.write(
      "CHANGELOG.md",
      makeChangelog([
        { heading: "Unreleased", body: "<!-- Empty. -->" },
        { heading: "1.0.1", body: "### Added\n\n- Colliding version." },
        { heading: "1.0.0", body: "### Added\n\n- Initial release." },
      ]),
    );
    const collidingHead = repo.commitAll("chore: version bump to 1.0.1");
    const collidingResult = evaluatePrRelease({ baseRef: advancedMain, headRef: collidingHead, cwd: repo.dir });
    assert.equal(collidingResult.ok, false);
    assert.ok(
      collidingResult.errors.some((error) => /matches base version/i.test(error)),
      collidingResult.errors.join("\n"),
    );
  } finally {
    repo.cleanup();
  }
});

test("check-pr-release CLI exits 0 on pass, 1 on failure, and rejects missing arguments", () => {
  const repo = createTempRepo("1.0.0");
  const env = cleanGitEnv();
  try {
    repo.git("checkout", "-q", "-b", "feat/cli");
    repo.write("src/index.ts", "export const value = 2;\n");
    const unbumpedHead = repo.commitAll("feat: update value");

    const passRun = spawnSync(
      process.execPath,
      [CHECK_PR_RELEASE, "--base", repo.baseSha, "--head", unbumpedHead, "--cwd", repo.dir],
      { env, encoding: "utf8" },
    );
    assert.equal(passRun.status, 0, passRun.stderr);
    assert.match(passRun.stdout, /OK \[check-pr-release\]/);

    repo.git("checkout", "-q", "-b", "chore/cli-bump-only", repo.baseSha);
    repo.write("package.json", makePackageJson("1.0.1"));
    repo.write("package-lock.json", makeLockJson("1.0.1"));
    repo.write(
      "CHANGELOG.md",
      makeChangelog([
        { heading: "Unreleased", body: "<!-- Empty. -->" },
        { heading: "1.0.1", body: "### Fixed\n\n- Release only." },
        { heading: "1.0.0", body: "### Added\n\n- Initial release." },
      ]),
    );
    const bumpOnlyHead = repo.commitAll("chore: version bump to 1.0.1");

    const failRun = spawnSync(
      process.execPath,
      [CHECK_PR_RELEASE, "--base", repo.baseSha, "--head", bumpOnlyHead, "--cwd", repo.dir],
      { env, encoding: "utf8" },
    );
    assert.equal(failRun.status, 1);
    assert.match(failRun.stderr, /ERROR \[check-pr-release\]/);

    const badArgsRun = spawnSync(process.execPath, [CHECK_PR_RELEASE, "--base", repo.baseSha], {
      env,
      encoding: "utf8",
    });
    assert.equal(badArgsRun.status, 1);
    assert.match(badArgsRun.stderr, /Usage:/);
  } finally {
    repo.cleanup();
  }
});

test("pure helpers validate changelog sections, bump commit subjects, and CLI flags", () => {
  assert.equal(extractChangelogNotes("## 1.0.1\n## 1.0.0\n\n- Old\n", "1.0.1"), null);
  assert.equal(extractChangelogNotes("## 1.0.10\n\n- Wrong version\n", "1.0.1"), null);
  assert.equal(extractChangelogNotes("## 1.0.1\n\n- Good note\n\n## 1.0.0\n\n- Old\n", "1.0.1"), "- Good note");

  assert.equal(isBumpCommitSubject("chore: version bump to 2.21.4", "2.21.4"), true);
  assert.equal(isBumpCommitSubject("chore: version bump to 2.21.4 (#243)", "2.21.4"), true);
  assert.equal(isBumpCommitSubject("chore: version bump to 2.21.4 (#242, #244) (#247)", "2.21.4"), true);
  assert.equal(isBumpCommitSubject("chore: version bump to 2.21.3", "2.21.4"), false);
  assert.equal(isBumpCommitSubject("feat: add feature", "2.21.4"), false);

  assert.deepEqual(parseCliArgs(["--base", "abc", "--head=def"]), { baseRef: "abc", headRef: "def" });
  assert.throws(() => parseCliArgs(["--base", "--head", "def"]), /Missing value/);
});
