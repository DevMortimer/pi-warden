/** Types for scripts/check.mjs. */

export declare const NO_AUTO_INSTALL_ENV: "PI_WARDEN_NO_AUTO_INSTALL";

export declare const DEFAULT_INSTALL_TIMEOUT_MS: number;

export interface CheckStep {
  readonly label: string;
  readonly command: string;
  readonly args: readonly string[];
}

export interface BuildCheckPlanOptions {
  readonly hasDeps: boolean;
  readonly noAutoInstall?: boolean | undefined;
  readonly npmExecPath?: string | undefined;
  readonly nodeExecPath?: string | undefined;
  readonly platform?: NodeJS.Platform | undefined;
}

export type CheckPlan =
  | { readonly ok: true; readonly steps: readonly CheckStep[] }
  | { readonly ok: false; readonly error: string };

export interface RunCheckOptions {
  readonly rootDir?: string | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly nodeExecPath?: string | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly stderr?: Pick<NodeJS.WriteStream, "write"> | undefined;
  readonly installTimeoutMs?: number | undefined;
}

export interface RunCheckResult {
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
}

export declare function isAutoInstallDisabled(envValue?: string | undefined): boolean;
export declare function hasCheckDeps(rootDir: string, platform?: NodeJS.Platform | undefined): boolean;
export declare function buildCheckPlan(options: BuildCheckPlanOptions): CheckPlan;
export declare function runCheck(options?: RunCheckOptions | undefined): Promise<RunCheckResult>;
