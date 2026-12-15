#!/usr/bin/env node
/**
 * Validate the PR release-bump invariant across a base..head commit range.
 *
 * When a PR leaves package.json's version unchanged, it passes cleanly so external contributor,
 * draft, and docs-only PRs keep working. When package.json's version changes, the final commit
 * must be a standalone `chore: version bump to X.Y.Z` commit keeping package-lock.json and
 * CHANGELOG.md in sync, and the PR must also carry at least one non-release change.
 *
 * Usage: node scripts/check-pr-release.mjs --base <sha> --head <sha> [--cwd <dir>]
 */
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const RELEASE_FILES = Object.freeze(["package.json", "package-lock.json", "CHANGELOG.md"]);
const RELEASE_FILE_SET = new Set(RELEASE_FILES);

// Matches the stable semver rule enforced by the tag-release job in .github/workflows/ci.yml.
const STABLE_SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

// Scrubbed when targeting an explicit cwd so parent git hooks cannot hijack child repo inspection.
const GIT_ENV_SCRUB_KEYS = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_PREFIX",
];

// Exceeds CHANGELOG.md / package-lock.json sizes so git show will not hit Node's 1 MiB default cap.
const MAX_GIT_BUFFER = 16 * 1024 * 1024;

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function compareSemver(a, b) {
  const partsA = a.split(".").map(Number);
  const partsB = b.split(".").map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (partsA[i] !== partsB[i]) return partsA[i] - partsB[i];
  }
  return 0;
}

export function extractChangelogNotes(changelog, version) {
  if (typeof changelog !== "string" || typeof version !== "string" || version.length === 0) return null;
  const normalized = changelog.replace(/\r\n/g, "\n");
  // Exact heading match mirrors the tag release extractor (`\n## ${version}\n`) in ci.yml.
  const heading = new RegExp(`(?:^|\\n)## ${escapeRegExp(version)}(?=\\n|$)`);
  const match = heading.exec(normalized);
  if (!match) return null;
  const afterHeading = match.index + match[0].length;
  if (afterHeading >= normalized.length) return null;
  const nextHeading = normalized.indexOf("\n## ", afterHeading);
  const section = nextHeading === -1 ? normalized.slice(afterHeading) : normalized.slice(afterHeading, nextHeading);
  // Strip HTML placeholder comments (e.g. `<!-- Empty. -->`) so an unedited template section does not count as notes.
  const notes = section.replace(/<!--[\s\S]*?-->/g, "").trim();
  return notes.length > 0 ? notes : null;
}

export function isBumpCommitSubject(subject, version) {
  if (typeof subject !== "string" || typeof version !== "string" || version.length === 0) return false;
  const pattern = new RegExp(`^chore: version bump to ${escapeRegExp(version)}(?: \\(#\\d+(?:,\\s*#\\d+)*\\))*$`);
  return pattern.test(subject);
}

export function validatePrReleaseState(state) {
  const {
    baseVersion,
    mergeBaseVersion,
    headVersion,
    headParentVersion,
    headLockRootVersion,
    headLockPackageVersion,
    headChangelog,
    headCommitSubject,
    headCommitParentCount,
    headCommitFiles,
    prChangedFiles,
  } = state;

  if (typeof headVersion !== "string" || headVersion.length === 0) {
    return {
      ok: false,
      bumped: false,
      version: "",
      message: "Head package.json is missing a valid string version.",
      errors: ["package.json at head must define a non-empty string version."],
    };
  }

  if (headVersion === mergeBaseVersion) {
    return {
      ok: true,
      bumped: false,
      version: headVersion,
      message: `No version bump in package.json (${headVersion}); skipping PR release-bump checks.`,
      errors: [],
    };
  }

  const errors = [];

  if (!STABLE_SEMVER_RE.test(headVersion)) {
    errors.push(`package.json version "${headVersion}" must be stable semver X.Y.Z.`);
  } else if (headVersion === baseVersion) {
    errors.push(`package.json version "${headVersion}" matches base version "${baseVersion}"; bump to a newer version.`);
  } else if (typeof baseVersion === "string" && STABLE_SEMVER_RE.test(baseVersion) && compareSemver(headVersion, baseVersion) <= 0) {
    errors.push(`package.json version "${headVersion}" must be greater than base version "${baseVersion}".`);
  }

  if (headLockRootVersion !== headVersion) {
    errors.push(
      `package-lock.json root version (${headLockRootVersion ?? "missing"}) must equal package.json version (${headVersion}).`,
    );
  }
  if (headLockPackageVersion !== headVersion) {
    errors.push(
      `package-lock.json packages[""].version (${headLockPackageVersion ?? "missing"}) must equal package.json version (${headVersion}).`,
    );
  }

  if (headChangelog === null) {
    errors.push("CHANGELOG.md is missing at head.");
  } else if (extractChangelogNotes(headChangelog, headVersion) === null) {
    errors.push(`CHANGELOG.md must contain a non-empty "## ${headVersion}" section.`);
  }

  if (headCommitParentCount > 1) {
    errors.push("Last commit must be a non-merge version bump commit.");
  }

  if (!isBumpCommitSubject(headCommitSubject, headVersion)) {
    errors.push(
      `Last commit subject "${headCommitSubject}" must be "chore: version bump to ${headVersion}" (optional trailing "(#123)" allowed).`,
    );
  }

  const nonReleaseInHead = headCommitFiles.filter((file) => !RELEASE_FILE_SET.has(file));
  if (nonReleaseInHead.length > 0) {
    errors.push(
      `Last commit must modify only release files (${RELEASE_FILES.join(", ")}); found: ${nonReleaseInHead.join(", ")}.`,
    );
  }
  if (!headCommitFiles.includes("package.json")) {
    errors.push("Last commit must include the package.json version bump.");
  } else if (headParentVersion !== null && headParentVersion !== mergeBaseVersion) {
    errors.push(
      `package.json version changed before the last commit (parent has "${headParentVersion}", base has "${mergeBaseVersion}"); keep the version bump in the final commit only.`,
    );
  }

  const nonReleaseInPr = prChangedFiles.filter((file) => !RELEASE_FILE_SET.has(file));
  if (nonReleaseInPr.length === 0) {
    errors.push(
      `PR modifies only release files (${RELEASE_FILES.join(", ")}); ship code changes and the final version bump together in one feature-branch PR.`,
    );
  }

  return {
    ok: errors.length === 0,
    bumped: true,
    version: headVersion,
    message:
      errors.length === 0
        ? `PR release bump to ${headVersion} verified.`
        : `PR release bump check failed for ${headVersion} (${errors.length} error${errors.length === 1 ? "" : "s"}).`,
    errors,
  };
}

function buildGitEnv(scrubGitEnv) {
  if (!scrubGitEnv) return process.env;
  const env = { ...process.env };
  for (const key of GIT_ENV_SCRUB_KEYS) delete env[key];
  return env;
}

function runGit(args, cwd, env) {
  return execFileSync("git", args, {
    cwd,
    env,
    encoding: "utf8",
    maxBuffer: MAX_GIT_BUFFER,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function gitFailureMessage(error) {
  if (error && typeof error === "object" && "stderr" in error && typeof error.stderr === "string" && error.stderr.trim()) {
    return error.stderr.trim();
  }
  return error instanceof Error ? error.message : String(error);
}

function readGitBlob(sha, filePath, cwd, env) {
  try {
    return { exists: true, content: runGit(["show", `${sha}:${filePath}`], cwd, env) };
  } catch (error) {
    const message = gitFailureMessage(error);
    if (message.includes("does not exist in") || message.includes("exists on disk, but not in")) {
      return { exists: false, content: null };
    }
    throw error;
  }
}

function parseJsonBlob(content, label) {
  try {
    const parsed = JSON.parse(content);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, value: null, error: `${label} must be a JSON object.` };
    }
    return { ok: true, value: parsed, error: null };
  } catch (error) {
    return { ok: false, value: null, error: `Failed to parse ${label}: ${gitFailureMessage(error)}` };
  }
}

function parseNulPaths(output) {
  return output.split("\0").filter((entry) => entry.length > 0);
}

function failResult(message, errors) {
  return { ok: false, bumped: false, version: "", message, errors };
}

export function evaluatePrRelease(options) {
  const { baseRef, headRef } = options;
  const explicitCwd = options.cwd !== undefined;
  const cwd = explicitCwd ? resolve(options.cwd) : process.cwd();
  const env = buildGitEnv(explicitCwd);

  for (const [name, ref] of [
    ["baseRef", baseRef],
    ["headRef", headRef],
  ]) {
    if (typeof ref !== "string" || ref.trim().length === 0) {
      return failResult(`Missing ${name}.`, [`${name} must be a non-empty git ref or commit SHA.`]);
    }
    if (ref.startsWith("-")) {
      return failResult(`Invalid ${name}.`, [`${name} must not start with "-": "${ref}".`]);
    }
  }

  let baseSha;
  let headSha;
  let mergeBaseSha;
  try {
    baseSha = runGit(["rev-parse", "--verify", `${baseRef}^{commit}`], cwd, env).trim();
    headSha = runGit(["rev-parse", "--verify", `${headRef}^{commit}`], cwd, env).trim();
    mergeBaseSha = runGit(["merge-base", baseSha, headSha], cwd, env).trim();
  } catch (error) {
    const detail = gitFailureMessage(error);
    return failResult("Unable to resolve git commits for PR check.", [detail]);
  }

  let basePkgBlob;
  let mergeBasePkgBlob;
  let headPkgBlob;
  try {
    basePkgBlob = readGitBlob(baseSha, "package.json", cwd, env);
    mergeBasePkgBlob = mergeBaseSha === baseSha ? basePkgBlob : readGitBlob(mergeBaseSha, "package.json", cwd, env);
    headPkgBlob = readGitBlob(headSha, "package.json", cwd, env);
  } catch (error) {
    const detail = gitFailureMessage(error);
    return failResult("Unable to read package.json from git history.", [detail]);
  }

  if (!basePkgBlob.exists || !mergeBasePkgBlob.exists || !headPkgBlob.exists) {
    const missing = [];
    if (!basePkgBlob.exists) missing.push(`package.json is missing at base (${baseSha}).`);
    if (!mergeBasePkgBlob.exists && mergeBaseSha !== baseSha) {
      missing.push(`package.json is missing at merge-base (${mergeBaseSha}).`);
    }
    if (!headPkgBlob.exists) missing.push(`package.json is missing at head (${headSha}).`);
    return failResult("Missing package.json.", missing);
  }

  const basePkg = parseJsonBlob(basePkgBlob.content, `package.json at ${baseSha}`);
  const mergeBasePkg = mergeBaseSha === baseSha ? basePkg : parseJsonBlob(mergeBasePkgBlob.content, `package.json at ${mergeBaseSha}`);
  const headPkg = parseJsonBlob(headPkgBlob.content, `package.json at ${headSha}`);
  const parseErrors = [basePkg, mergeBasePkg, headPkg].filter((entry) => !entry.ok).map((entry) => entry.error);
  if (parseErrors.length > 0) {
    return failResult("Unable to parse package.json.", [...new Set(parseErrors)]);
  }

  const baseVersion = typeof basePkg.value.version === "string" ? basePkg.value.version : "";
  const mergeBaseVersion = typeof mergeBasePkg.value.version === "string" ? mergeBasePkg.value.version : "";
  const headVersion = typeof headPkg.value.version === "string" ? headPkg.value.version : "";

  if (headVersion.length > 0 && headVersion === mergeBaseVersion) {
    return validatePrReleaseState({
      baseVersion,
      mergeBaseVersion,
      headVersion,
      headParentVersion: null,
      headLockRootVersion: null,
      headLockPackageVersion: null,
      headChangelog: null,
      headCommitSubject: "",
      headCommitParentCount: 1,
      headCommitFiles: [],
      prChangedFiles: [],
    });
  }

  let parents;
  let headCommitSubject;
  let headCommitFiles;
  let prChangedFiles;
  let headParentVersion = null;
  let headLockBlob;
  let headChangelogBlob;
  try {
    const parentLine = runGit(["rev-list", "--parents", "-n", "1", headSha], cwd, env).trim();
    parents = parentLine.split(/\s+/).slice(1);
    headCommitSubject = runGit(["show", "-s", "--format=%s", headSha], cwd, env).replace(/\r?\n$/, "");
    // `git diff-tree` omits file lists for merge commits without `-m`; compare against first parent when merging.
    headCommitFiles =
      parents.length > 1
        ? parseNulPaths(runGit(["diff", "--name-only", "-z", parents[0], headSha], cwd, env))
        : parseNulPaths(runGit(["diff-tree", "--no-commit-id", "--name-only", "-r", "--root", "-z", headSha], cwd, env));
    prChangedFiles = parseNulPaths(runGit(["diff", "--name-only", "-z", mergeBaseSha, headSha], cwd, env));

    if (parents.length >= 1) {
      const parentPkgBlob = readGitBlob(parents[0], "package.json", cwd, env);
      if (parentPkgBlob.exists) {
        const parentPkg = parseJsonBlob(parentPkgBlob.content, `package.json at ${parents[0]}`);
        if (parentPkg.ok && typeof parentPkg.value.version === "string") {
          headParentVersion = parentPkg.value.version;
        }
      }
    }

    headLockBlob = readGitBlob(headSha, "package-lock.json", cwd, env);
    headChangelogBlob = readGitBlob(headSha, "CHANGELOG.md", cwd, env);
  } catch (error) {
    const detail = gitFailureMessage(error);
    return failResult("Unable to inspect PR commits in git.", [detail]);
  }

  let headLockRootVersion = null;
  let headLockPackageVersion = null;
  let lockParseError = null;
  if (headLockBlob.exists) {
    const parsedLock = parseJsonBlob(headLockBlob.content, `package-lock.json at ${headSha}`);
    if (parsedLock.ok) {
      headLockRootVersion = typeof parsedLock.value.version === "string" ? parsedLock.value.version : null;
      const rootPkg = parsedLock.value.packages?.[""];
      headLockPackageVersion =
        rootPkg && typeof rootPkg === "object" && typeof rootPkg.version === "string" ? rootPkg.version : null;
    } else {
      lockParseError = parsedLock.error;
    }
  }

  const result = validatePrReleaseState({
    baseVersion,
    mergeBaseVersion,
    headVersion,
    headParentVersion,
    headLockRootVersion,
    headLockPackageVersion,
    headChangelog: headChangelogBlob.exists ? headChangelogBlob.content : null,
    headCommitSubject,
    headCommitParentCount: parents.length,
    headCommitFiles,
    prChangedFiles,
  });

  if (lockParseError !== null) {
    const errors = [lockParseError, ...result.errors];
    return {
      ...result,
      ok: false,
      message: `PR release bump check failed for ${headVersion} (${errors.length} errors).`,
      errors,
    };
  }
  return result;
}

export function parseCliArgs(argv) {
  let baseRef;
  let headRef;
  let cwd;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--base" || arg === "--head" || arg === "--cwd") {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error(`Missing value for ${arg}.`);
      }
      if (arg === "--base") baseRef = value;
      else if (arg === "--head") headRef = value;
      else cwd = value;
      i += 1;
      continue;
    }
    if (arg.startsWith("--base=")) {
      baseRef = arg.slice("--base=".length);
      continue;
    }
    if (arg.startsWith("--head=")) {
      headRef = arg.slice("--head=".length);
      continue;
    }
    if (arg.startsWith("--cwd=")) {
      cwd = arg.slice("--cwd=".length);
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }
  if (!baseRef || !headRef) {
    throw new Error("Usage: node scripts/check-pr-release.mjs --base <sha> --head <sha> [--cwd <dir>]");
  }
  return cwd === undefined ? { baseRef, headRef } : { baseRef, headRef, cwd };
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const parsed = parseCliArgs(process.argv.slice(2));
    const result = evaluatePrRelease(parsed);
    if (result.ok) {
      console.log(`OK [check-pr-release]: ${result.message}`);
      process.exitCode = 0;
    } else {
      console.error(`ERROR [check-pr-release]: ${result.message}`);
      for (const error of result.errors) console.error(`- ${error}`);
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(`ERROR [check-pr-release]: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
