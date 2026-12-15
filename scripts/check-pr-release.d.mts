/** Types for scripts/check-pr-release.mjs. */

export declare const RELEASE_FILES: readonly ["package.json", "package-lock.json", "CHANGELOG.md"];

export interface PrReleaseState {
  baseVersion: string;
  mergeBaseVersion: string;
  headVersion: string;
  headParentVersion: string | null;
  headLockRootVersion: string | null;
  headLockPackageVersion: string | null;
  headChangelog: string | null;
  headCommitSubject: string;
  headCommitParentCount: number;
  headCommitFiles: readonly string[];
  prChangedFiles: readonly string[];
}

export interface PrReleaseResult {
  ok: boolean;
  bumped: boolean;
  version: string;
  message: string;
  errors: string[];
}

export interface EvaluatePrReleaseOptions {
  baseRef: string;
  headRef: string;
  cwd?: string | undefined;
}

export declare function extractChangelogNotes(changelog: string, version: string): string | null;

export declare function isBumpCommitSubject(subject: string, version: string): boolean;

export declare function validatePrReleaseState(state: PrReleaseState): PrReleaseResult;

export declare function evaluatePrRelease(options: EvaluatePrReleaseOptions): PrReleaseResult;

export declare function parseCliArgs(argv: readonly string[]): EvaluatePrReleaseOptions;
