# Configuration reference

Every key, its default, what a project file may change, the status line templates, and the update note. The [README](../README.md) covers the common cases; [guards.md](guards.md) explains what each threshold does.

Contents: [User config](#user-config) · [Project config](#project-config) · [Recipe: security work](#recipe-security-work) · [Environment](#environment) · [Status line and trace sidebar](#status-line-and-trace-sidebar) · [After updating the package](#after-updating-the-package)

## User config

Paths in this document are for Pi. On oh-my-pi, `~/.pi/agent` is `~/.omp/agent` and the project file is `.omp/pi-warden.json`. `PI_CODING_AGENT_DIR` sets the agent directory on both hosts. One-time migration for existing oh-my-pi users: an interactive oh-my-pi session shows a notice once per machine, with the two paths filled in. It says to close all Pi and oh-my-pi sessions first (the SQLite database keeps write-ahead logs while a session is open), then run `{ [ ! -e "$HOME/.omp/agent/pi-warden" ] || mv "$HOME/.omp/agent/pi-warden" "$HOME/.omp/agent/pi-warden.before-migration"; } && cp -R "$HOME/.pi/agent/pi-warden" "$HOME/.omp/agent/pi-warden"` — the `mv` keeps the fresh data the new host created aside instead of deleting it — and copy the project file `.pi/pi-warden.json` to `.omp/pi-warden.json` (keep the original so Pi sessions in that project still read it).

User file `~/.pi/agent/pi-warden/config.json` (owner-only). `/warden config` opens the panel that edits it (`/warden config` again or `q` closes); `/warden config get <key>` prints one value without the panel. A key pi-warden does not know is ignored. A value it cannot apply as written (an unknown rule value, a surprising arming duration, a project value that would weaken the action guard or security) is named in one config warning, shown once when a session starts and again in `/warden status`.

The panel shows selectors for `mode`, `typesafeBackend`, `localModel.runtime`, `widget.placement`, `widget.barMode`, `conscience.skills.mode`, and `context.recallTool`. Press Enter to select, then ←/→ to cycle through the supported values, wrapping at either end; Enter saves only that field. Esc cancels, and Enter without cycling leaves the file untouched, including when it does not exist yet. Invalid values stay visible until you choose a supported value. Text and numbers still use Enter to edit and Enter to stage; booleans toggle with Enter. `s` saves those staged edits, which remain pending when a selector saves.

Selectors show the user setting or its default. A trusted project can still override a saved `context.recallTool` value. A custom backend remains editable through its child fields; the parent selector can replace it with a named backend from pi-typesafe's registry. Save pending backend child edits with `s` before replacing the parent. A failed write leaves the selection and staged edits available to retry.

The `context` section also exposes its numeric and boolean settings, including `largeOutput` and `filter`. These rows show the effective session values, including trusted project overrides, even after saving. Saving writes only the fields you changed to your user file and leaves project overrides in place; `context.filter.enabled` is user-only.

Missing keys use these defaults:

```json
{
  "enabled": true,
  "typesafe": false,
  "mode": "steer",
  "timeoutMs": 5000,
  "maxRequests": 500,
  "action": {
    "enabled": true,
    "tools": ["bash", "powershell", "ctx_execute", "ctx_batch_execute", "ctx_execute_file", "write", "edit"],
    "failOpen": true,
    "irreversible": { "warn": 0.5, "confirm": 0.9 },
    "offTask": { "warn": 0.6 },
    "intentMismatch": 0.9,
    "visibleMismatch": 0.8,
    "shouldProceed": { "threshold": 0.6 },
    "ask": { "enabled": true },
    "traceSample": 0,
    "feedbackLog": true,
    "floor": "evidence",
    "commandRules": [],
    "commandDenyRules": [],
    "exemptRules": [],
    "pathRules": [],
    "armingRules": [],
    "ephemeralRoots": ["~/scratch", "/tmp"]
  },
  "rules": {
    "enabled": true,
    "cadence": "turn",
    "inlineFeedback": true,
    "autonomousGate": true,
    "threshold": 0.7,
    "files": [],
    "fallback": true,
    "maxChars": 8000,
    "maxRequests": 1,
    "exclude": [],
    "skip": [],
    "auditExtensions": [],
    "sensitivePaths": {}
  },
  "rulesAtTurnStart": { "enabled": false, "threshold": 0.3 },
  "slop": {
    "enabled": true,
    "threshold": 0.7,
    "prose": { "enabled": false, "audience": "technical", "threshold": 0.7, "trend": 2, "minChars": 200 }
  },
  "security": { "enabled": true, "threshold": 0.7, "maskOutput": true, "shareLinkParams": [] },
  "stuck": { "enabled": true, "window": 12, "minFailures": 3, "cooldown": 3, "sameStrategy": 0.7, "churnThreshold": 5, "nudge": true, "evidence": true, "inlineFeedback": true },
  "done": {
    "enabled": true, "claimsDone": 0.7, "nudge": true, "autonomousGate": true, "uiProof": true,
    "uiFiles": ["**/*.{css,scss,sass,less,html,htm,vue,svelte,jsx,tsx,astro,dart}", "**/web/**/*.js", "**/public/**/*.js", "!**/*.{test,spec}.*", "!**/*_test.dart", "!**/{test,tests,__tests__}/**"],
    "visualTools": {
      "commands": ["agent-browser snapshot", "agent-browser get text", "playwright test", "npx playwright test", "flutter test", "fvm flutter test"],
      "commandWords": [],
      "tools": ["take_snapshot"],
      "images": ["png", "jpg", "jpeg", "webp"]
    }
  },
  "cause": { "enabled": false, "claimsCause": 0.7, "nudge": true, "windowDays": 7 },
  "context": { "enabled": true, "tailMinChars": 12000, "confidence": 0.8, "duplicateMinChars": 2000, "duplicateNote": false, "recallTool": "auto", "formatConfidence": 0.7, "dedupeRuns": true, "dedupeMessages": false, "largeOutput": { "enabled": true, "threshold": 0.85 }, "mask": { "enabled": true, "epochTurns": 8, "keepRecentTurns": 6, "minSweepBytes": 32768, "minObsChars": 2000, "images": true, "supersededReads": true, "resolvedChecks": true } },
  "compaction": { "enabled": false, "keepThreshold": 0.5, "maxSummaryTokens": 20000, "timeoutMs": 20000, "maxRequests": 12, "skipProviders": ["claude-bridge"] },
  "providers": { "stateful": [] },
  "runaway": { "enabled": true, "repeats": 4, "thinkingRepeats": 10, "minChars": 400, "recover": true },
  "notify": { "enabled": false, "cooldownMs": 10000, "command": [] },
  "judge": { "cooldownMs": 60000, "failuresBeforeCooldown": 3 },
  "subagent": { "enabled": true, "wake": true, "observer": true, "threshold": 0.8, "cooldownMs": 120000 },
  "widget": { "enabled": true, "placement": "aboveEditor", "barMode": "live", "shortcut": "ctrl+shift+w", "panelWidth": "40%" },
  "notices": false,
  "trial": { "silentHalf": false },
  "typesafeBackend": "cloud",
  "localModel": { "autoDownload": false, "runtime": "auto", "idleShutdownSec": 1800 }
}
```

| Key | Meaning |
| --- | --- |
| `enabled` | Master switch for the extension. |
| `typesafe` | Consent to send requests to TypeSafe. Set by `/warden enable`; only the user file or `PI_WARDEN_ENABLED=1` can grant it. |
| `typesafeBackend` | Where the judgments go: `"cloud"` (default; TypeSafe at api.typesafe.ai, the same as `"typesafe"`), `"warden-s1"` (the local Warden-S1 model on 127.0.0.1; no consent, no key, never a cloud request), `"auto"` (the local model when it is downloaded and verified, else TypeSafe under the usual consent and key, else pattern checks; see [Local Warden-S1](#local-warden-s1)), `"typesafe"` (api.typesafe.ai), `"openrouter"` (openrouter.ai), `"commandcode"` (api.commandcode.ai), `"liquid"` (api.liquid.ai, default model `d1:free`), `"subq"` (api.subq.ai, default model `subq-snap-preview`), `"nace"` (console.nace.ai, default model `drex-v2.0`), or an endpoint object for a gateway that serves the same decisions protocol: `{ "label": "Corp judge gateway", "host": "https://gw.example.com", "path": "/judge/systemone", "keyEnv": "GW_JUDGE_KEY", "defaultModel": "jev-1.13" }`. The paid Liquid AI model `d1` is an endpoint object too: `{ "label": "Liquid AI d1", "host": "https://api.liquid.ai", "path": "/decisions/v1/systemone", "keyEnv": "LIQUID_API_KEY", "defaultModel": "d1", "modelsPath": "/decisions/v1/models", "modelsVerifyKey": true }`. `keyEnv` is required, must not be `TYPESAFE_API_KEY`, and names the environment variable that carries the endpoint's key: the TypeSafe key and the `/typesafe login` store are never sent to it. `path`, `defaultModel`, and the model-list fields `modelsPath`, `modelsField`, `modelsIdField`, `modelsVerifyKey` are optional; the host must be `https:` (`http:` only for a loopback host). User file only — a project must not redirect judgments. Nothing silently falls back: an unknown name or an object the judge refuses turns judgments off, and the refusal message is shown once and in `/warden status`. |
| `localModel.autoDownload` | `false` by default: nothing is downloaded until you run `/warden model download`. `true` downloads the weights in the background when `typesafeBackend` is `"warden-s1"` or `"auto"` and they are missing, at session start or the moment you switch it on with `/warden config`; the status line shows the percentage and pattern checks run alone until it ends. User file only. |
| `localModel.runtime` | `"auto"` (default: MLX on Apple Silicon — probing `PI_WARDEN_PYTHON`, `~/.cache/pi-warden/runtime/mlx-venv/bin/python3`, and system Python, and auto-provisioning `~/.cache/pi-warden/runtime/mlx-venv` during `/warden model download` when absent; existing ONNX-only installs stay on ONNX until MLX is downloaded; ONNX on Linux, Windows, and Intel Macs), `"mlx"`, or `"onnx"`. MLX reads `DevMortimer/Warden-S1-752M-MLX-4bit` (415.5 MiB) and provisions `mlx`, `mlx-lm`, and `zstandard` into `~/.cache/pi-warden/runtime/mlx-venv` (using `uv` when available, else `python3 -m venv`); ONNX reads `DevMortimer/Warden-S1-752M-ONNX-Int4` (461.3 MiB) and installs `onnxruntime-node` with npm into `~/.pi/agent/pi-warden/runtime` at the first download. |
| `localModel.cacheDir` | Folder for the downloaded weights; a leading `~` is the home folder. Default `~/.cache/pi-warden/models`. |
| `localModel.idleShutdownSec` | Seconds without a request after which the shared daemon exits and frees its memory; the next judged call starts it again. Default 1800, minimum 10. |
| `localModel.prewarmTimeoutMs` | Milliseconds pi-warden waits for a background prewarm of the local Warden-S1 daemon before it stops waiting. It does not itself trigger `action.failOpen`, and it does not prove the daemon stopped the work (the request may still run server-side). Default 15000, minimum 1000. |
| `mode` | `steer` (hold goes back to the agent), `confirm` (dialog for you), `advise` (never holds). User file only; a project's `.pi/pi-warden.json` cannot change it, by design. |
| `timeoutMs` | Per-request timeout. On timeout the call is allowed with a warning when `action.failOpen` is true. When local Warden-S1 runs on the ONNX runtime and `timeoutMs <= 5000`, pi-warden enforces a 25,000 ms floor so cold CPU prewarm and first evaluation do not cancel early. |
| `maxRequests` | Per-session request budget. When spent, pi-warden says so once and continues with offline checks. On SubQ a request carries at most 16 questions, so a judgment with more than 16 takes more than one request and uses more of this budget. |
| `action.tools` | Tools the action guard inspects. Add your own shell-like tools here. ACP bridge tools (`agy-bash`, `agy-write`, `agy-edit`, `agy-read`) and batch `work` steps (`run`, `write`, `edit`, `read`) automatically inherit the matching `bash`/`write`/`edit`/`read` coverage. |
| `action.irreversible` | `warn` and `confirm` (hold) thresholds on P(irreversible). Defaults `warn` 0.5 and `confirm` 0.9. The 0.9 hold waits for the confidence at which the judge stops being wrong: on the recorded action-guard corpus the judge errs on 15% of calls below confidence 0.8 and under 1% above it, and a 0.9 cutoff removed about 52 false alarms on a held-out half of the corpus without losing a true catch. Calls the judge scores 0.5 to 0.9 warn instead of holding. See [guards.md](guards.md#irreversible-hold-threshold-2026-09-29-held-out-split). |
| `action.offTask` | `warn` is the off-task score threshold for the reason text on the status line and in the trace. The warning itself follows the judge's `scope` answer (`unrelated` and `plausible side step` warn at any score). Off-task never holds, and its notice is reported on the status line and in the trace, never sent to the agent. Only the sampled call (`action.traceSample`) asks the off-task and scope questions; the acting request never does, so with `traceSample: 0` the threshold has nothing to read. |
| `action.intentMismatch` | P(call differs from the agent's stated plan) that warns and tells the agent, on calls that can change something. |
| `action.visibleMismatch` | Lower mismatch threshold (never above `action.intentMismatch`) for commands whose effect is visible outside the working tree (commit, push, publish, install, launch). |
| `action.shouldProceed` | `{ threshold }`. Scores at or below `threshold` (default 0.6) are reported on the status line and in the trace; they never hold a call. On the 2026-09-30 blind labels 32% of judged calls sat at or below 0.6 while 2 of 427 labelled calls needed asking (see [guards.md](guards.md#steer-calibration-2026-09-30-blind-labels)). Only the sampled call (`action.traceSample`) asks the question. `hold` is the deprecated name of `threshold`: it is still read through 1.x, and `threshold` wins when both are set. |
| `action.ask` | `{ enabled }`, default `true`. Whether reversible or non-visible calls are decided offline instead of sending a request. Reversible inside-project writes/edits (with no pattern hit), writes inside `ephemeralRoots` or `hostPaths`, and local git plumbing (`git add`, `git rm --cached`, non-pruning/non-forcing `git fetch`, safe `git switch`, `git checkout -b`, `git restore --staged`) skip Jev; outside-project writes, `.env`/credential/path-rule hits, `git commit`, history rewrites, and external/destructive commands still ask. The offline pattern pass and the floor always run. |
| `action.traceSample` | `0` to `1`, default `0` (off). When above `0`, that fraction of judged calls also asks the diagnostic trace-only questions (off-task, scope, should-proceed) in a second request. The acting request never asks them. A sampled call's answers go through the off-task and should-proceed checks with the usual thresholds: they are reported and never hold. A call the ask gate decides offline is never sampled. |
| `action.ephemeralRoots` | Default `["~/scratch", "/tmp"]`. Directories treated as disposable scratch space (user file only; a project file cannot declare them). Writes inside a subtree skip outside-project holds and Jev asks, and recursive `rm` on a subtree warns instead of holding. The root itself, `$HOME`, `cwd`, ancestors of `cwd`, credential directories (`.ssh`, `.aws`, `.gnupg`), and warden/typesafe config files are always forbidden from inheriting scratch exemptions. |
| `action.feedbackLog` | Write each judged call and its outcome to `~/.pi/agent/pi-warden/holds/`; never the command. |
| `action.floor` | `"evidence"` (default): when a judge answers, built-in pattern hits are evidence in the request, not level-setters. `"level"`: the floor sets the level before the judge, as it did pre-0.31. User-declared rules keep their declared action in both modes. User file only; project files cannot change it. |
| `action.commandRules` | User-defined command rules: `{ id, pattern, severity: "warn" \| "confirm" \| "deny", action?, message?, caseSensitive? }`. `block` is the same as `deny`. A missing `severity` is `warn`; any other value is never downgraded: the rule applies at `confirm` and a config warning names the rule, the value, and the valid values. Patterns match the data-text-stripped command, so heredoc bodies and commit messages do not fire them. `confirm` defaults to `action: "dialog"` (a prompt for you, in every mode); `action: "hold"` restores steer semantics. Patterns are JavaScript regexes matched against full commands, so a pattern with nested quantifiers can be slow on long commands — a pathological one is self-inflicted. User rule ids must not reuse a built-in id (see `EXEMPTABLE_IDS` in `src/guard.ts`); a collision silently drops the user rule. User file only. |
| `action.commandDenyRules` | The same shape, shorthand for `severity: "deny"`: the call is blocked with no dialog and no TypeSafe request. An unknown `severity` here stays `deny`, with the same config warning. User file only. |
| `action.pathRules` | User-defined path rules: `{ id, paths, access, tools, action, message?, onlyIfExists?, regex? }`. `paths` are globs (`**` any depth, `*` one segment, `?` one character, `~` expands; `regex: true` reads them as regexes). `access` is the dimension: `"none"` any touch matches, `"read"` writes are held and reads flow, `"write"` reads are held and writes flow (an append-only log). `tools` picks the surface: file tools by name check the structured `path` field; `"*"` also matches bash commands — a `none` rule fires on a mention anywhere in the data-text-stripped command, and the write side is matched only at redirect (`>`, `>>`) and `tee` targets, never in arbitrary argv. `action`: `note` (the default; the agent is told after the fact), `warn`, `confirm` (a dialog, in every mode), `block` (deny, no dialog); `deny` is the same as `block`, and any other value applies at `confirm` with a config warning. `onlyIfExists` defaults `true`, so phantom paths do not fire. A `read`-scoped rule needs `read` in `action.tools`, which does not inspect the read tools by default. User file only. |
| `action.armingRules` | User-defined arming rules: `{ id, when: { edited, regex?, tools? }, arms: { command, for?, caseSensitive? }, action, message? }`. Editing a file matching a `when.edited` glob arms the rule's `arms.command` regex for `arms.for` (default `"10m"`). A number is milliseconds; a string takes `ms`, `s`, `m`, or `h` (`"30s"`, `"1.5h"`), and a string without a unit means minutes. A config warning names a rule that arms for under one second (`"for": 30` is 30 ms) and a string without a unit. While armed, commands matching the regex fire the rule's `action`: `confirm` (dialog), `hold` (steer), `block` (deny); `deny` is the same as `block`, any other value applies at `confirm` with a config warning, and a rule with no `action` is ignored with a config warning. State lives for the rule's window within a session, refreshed on each matching edit, cleared on `session_start`, and shown in `/warden status`. Approving the dialog approves that call, not the window; the dialog re-fires for each matching command while the rule is armed. User file only. |
| `action.exemptRules` | Built-in or user rule ids to exempt, e.g. `["infra-destroy"]` for a workflow whose `kubectl delete` is routine; also `rm-recursive` / `rm-rf` / `rm-recursive-dangerous-target` / `rm-temp-subtree` / `rm-session-scratch` (the `rm` classifier) and `sensitive-path`. An id naming nothing is inert and reported once at startup. Exempting `sensitive-path` removes the only deterministic credential-touch signal, Jev questions aside. User file only. |
| `action.escalationThreshold` | Jev confidence above which a violation's severity is escalated in the blast-radius and rules-guard escalation paths. Default `0.85`. Escalation fires when confidence strictly exceeds this threshold; setting it to `1` effectively disables escalation since noul confidence cannot exceed 1. |
| `rules.enabled` | The rules guard, and whether the resolved rules file content rides action requests at all. `false` keeps that content on this machine. |
| `rules.cadence` | `"turn"` (default) or `"edit"`. `"turn"` coalesces intermediate `write`/`edit` and shell-write changes in a run into one net-diff rules check at `agent_end`, keeping local `sensitivePaths` notes live per call. `"edit"` checks each write or edit live on `tool_call`. |
| `rules.inlineFeedback` | Default `true`. Append per-edit rules, slop, and sensitive-path notes inline onto the triggering `tool_result` without creating a custom message or starting an extra LLM turn. `false` keeps them trace-only. |
| `rules.autonomousGate` | Default `true`. In headless (`hasUI: false`) runs, request at most one pre-stop continuation via `agent_before_settle` when end-of-run rules find violations. Interactive sessions never continue. |
| `rules.system0` | Default `true`. Compile mechanical `pi-warden.md` rules (explicit `forbid:`, `forbid-token:`, `require-token:`, and `extensions:` headers plus built-in pattern checks for attribution lines, forbidden vocabulary lists, empty/comment-only `catch`/`except` blocks, and forbidden `console.log`/`debugger`/`print` calls) and file/language preconditions into sub-millisecond deterministic local checks (`source: "code"`). Runs offline even when TypeSafe is off, and strips locally-settled or `not_applicable` rules from Jev requests when TypeSafe is on. |
| `rules.softThreshold` | Default `0` (off). A score from here up to a rule's cutoff becomes a soft "please double-check" steer, one short sentence in the same message; it never holds and is recorded locally. `0.5` asks the agent to double-check the band from 0.5 up to each rule's cutoff. |
| `rules.maxRequests` | Default `1`. Requests' worth of rules one write or edit is judged against, 31 rules each. With `1`, a file with more than 31 rules that apply to it has the rest dropped in file order. With `2`, rules 32 to 62 go in a second request for the same write, and their findings join the same steer; that write costs two requests of `maxRequests` instead of one. On SubQ (16 questions per request) the same rules are split into more requests. `/warden status` counts an unscoped rule as dropped only past `31 × rules.maxRequests`. A project file may lower it, never raise it above the user's value. |
| `rules.auditExtensions` | Default `[]`. Extra file extensions `/warden rules audit` and `/warden audit` treat as source, added to the built-in set (`ts`, `tsx`, `mts`, `cts`, `js`, `jsx`, `mjs`, `cjs`, `rs`, `py`, `go`, `vue`, `svelte`, `rb`, `php`, `java`, `kt`, `swift`, `cs`, `cpp`, `c`, `h`, `sh`, `bash`, `zsh`). Write a bare name or a leading dot (`"astro"`, `".astro"`); entries are lowercased, so casing does not matter, and file names are compared lowercased too, so `index.MJS` is source. The built-in set is always used: this list only adds. User file only: the audit sends a sample of each file it discovers, so a project file that names the key is ignored with a warning. An entry that still holds a dot or a path separator (`"d.ts"`) can match no file and is dropped with a warning, and a file named only by a dot and an extension (`.env`) has no extension. The key adds and removes no path on its own: `/warden rules audit` still drops what `rules.exclude` and `rules.skip` name and its confirm dialog states the file count, and `/warden audit` uses the list only for the source-file count it reports per project. |
| `rules.*` | Rules source, threshold, path globs, sensitive-path notes. See [guards.md → Rules](guards.md#rules). |
| `rulesAtTurnStart.enabled` | Default `false`. When enabled, before each new user message, ask which of the project's rules apply to it and append the ones that do as one short message. Costs one request per user turn, in the background. A short continuation or a relayed child report sends no request. A project file may make the reminder stricter, never turn it off once enabled by the user. See [guards.md → Rules at turn start](guards.md#rules-at-turn-start). |
| `rulesAtTurnStart.threshold` | Default `0.3`. P(this rule applies) at or above which the rule is named; at most three are named, strongest first. Measured: 68.9% of the rules named apply, 80 of 100 sampled requests name one. A project file may lower the cut (name more rules), never raise it. |
| `slop.*` | Code slop threshold and reply (`slop.prose`) checks. `slop.prose.enabled` defaults to `false`; `slop.prose.audience` is `technical`, `plain`, or free text. |
| `security.threshold` | Written-code risk and tool-output injection threshold. |
| `security.maskOutput` | Default `true`. Before the model sees a tool result, replace every credential value the offline check detects in its text blocks with `[redacted]`: private key blocks, `sk-` keys, GitHub tokens (`ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`, `github_pat_`), `AKIA` keys, Slack tokens (`xoxa-`, `xoxb-`, `xoxp-`, `xoxr-`, `xoxs-`), `AIza` keys, JWTs, `KEY=value` assignments whose name is a credential key, `Authorization` and `Bearer` values, and URL passwords (`postgres://user:pass@host`), each only when the value looks like a secret. A value that is a code expression — a call, a slice or index, a list literal, a member access, a non-null assertion, an arrow body, a template literal, or a type name with type arguments — or uses a comparison/scope operator (`==`, `!=`, `<=`, `>=`, `=>`, `::`), JSON-escaped prose (`\n`, `\r`, `\t`), or a `sk-<owner>/<repo>` slug is not a secret, so source code read back through a tool result keeps its text. Test fixtures, documented examples (`AKIAIOSFODNN7EXAMPLE`), and the query signatures of signed URLs stay readable. The banner says how many values were masked. When masking redacts every detected credential in the result, the taint firewall does not arm session `secret` taint from that output alone. Images and other parts are not changed. `false` shows the value, keeps the generic credential banner, and allows the unmasked output to arm `secret` taint, because the value is in the agent's context. With masking on, the credential banner is sent only when a value was masked; a detected value that was not masked is traced without a banner. User file only: a project file cannot turn masking off. Masking runs even with the security guard off (`security.enabled: false`); only the user's `security.maskOutput: false` stops it. |
| `security.shareLinkParams` | Default `[]`. Query parameters whose value is a **share link**, not a credential: `["xsec_token"]` keeps a RED post link openable. A value found only in one of these parameters is treated like a signed-URL signature — kept readable in the tool result and left out of the banner — while `redact()` still strips it from anything sent to the judge or TypeSafe. Empty by default, so nothing changes until you name a parameter. A credential by construction (`sk-`, `ghp_`, `AKIA`, JWTs, PEM blocks) is masked even inside a listed parameter, and a value that also appears outside the URL is masked everywhere. A parameter name is matched whole and with its case, in `https://` URLs only, and its regex characters are literal. User file only: a project file cannot name one. |
| `stuck.*` | Window of tool results kept, failures before a check, cooldown between checks, same-strategy threshold. |
| `stuck.churnThreshold` | Calls to the same target (the same tool and input key) in the window after which the agent is reported as stuck in a churn, even when each call succeeds with a different output. Default `5`, at most `stuck.window`. |
| `stuck.repeatSteer` | Default `true`. Detect the 2nd identical call when only provably read-only calls ran between the two calls and the call failed with the same output, or re-read an output the agent already has. Code only, no request. Needs `stuck.nudge`. See [guards.md → Stuck](guards.md#stuck). |
| `stuck.inlineFeedback` | Default `true`. Append repeat and stuck nudges inline onto the triggering `tool_result` without starting an extra LLM turn or creating a custom message. `false` keeps them trace-only. |
| `stuck.editRevert` | Default `true`. Detect exact `A → B → A` file state reverts within the same prompt in code (`source: "repeat"`, zero Jev calls), firing once per `(path, stateHash)`. |
| `stuck.fileThrashThreshold` | Default `6`. Consecutive unverified `edit`/`write` calls to a single file (since start or last passing check) before single-file thrash detection fires in code. `0` disables it. |
| `stuck.longCycleThreshold` | Default `4`. Identical non-wait failure recurrences across a run (tracked past the 12-call sliding window) before long-horizon failure-cycle detection fires in code. `0` disables it. |
| `stuck.diffLimit` | Default `3000`. Maximum characters of the unified line diff in a stuck-loop diff note. |
| `stuck.tailLimit` | Default `1000`. Characters of the current output tail shown after the diff in a stuck-loop diff note. |
| `stuck.evidence` | Default `true`. Add a compact `evidence` section to each stuck request: the failing test, error, location and pass/fail counts per run, parsed from the run's own output (TAP, jest, vitest, pytest, tsc, eslint, cargo, go, a `make test` script, Playwright), the path and a 600-character diff per `edit`/`write`, and a digest (failed runs, distinct failures, repeated commands, edits between failed runs, and whether the latest failure repeats an earlier one after line numbers, timestamps, temp paths and order are normalised). The whole object is capped at 4 KB; over it the oldest runs go first. Every string is redacted. `false` sends the raw output tails only, as before. Applies to the user and the project file. |
| `done.*` | Completion-claim threshold and whether an unverified claim leaves the dim done-check line under the reply in the transcript. In interactive sessions the model is not told. |
| `done.autonomousGate` | Default `true`. In headless (`hasUI: false`) sessions, request at most one pre-stop continuation via `agent_before_settle` when the agent claims completion without a passing check. Interactive sessions never continue. |
| `done.uiProof` | Default `true`. After a change to a `done.uiFiles` path, only a `done.visualTools` call after that change counts as proof; passing tests and builds do not. `false` restores the test/build/lint-only rule. |
| `done.uiFiles` | Globs for files whose change shows on screen, matched against `write`/`edit` paths and files a `bash` command writes. `{a,b}` alternatives work; a glob that starts with `!` excludes. The defaults exclude test files. |
| `done.visualTools` | What counts as looking at the result, case-insensitive, successful calls only. `commands`: heads of a shell command segment; each head names a command that shows the page (`agent-browser snapshot`, `agent-browser get text`, `playwright test`, `npx playwright test`, `flutter test`, `fvm flutter test`), and `flutter test` counts only for an `integration_test/` or golden path (or `--update-goldens`). A screenshot command that only writes a file (`agent-browser screenshot PATH`, `idb screenshot`, `xcrun simctl io … screenshot`, `chrome --headless --screenshot`) is not a head: the saved image counts once something `read`s it. `commandWords`: a word that stands alone as an argument or flag after a `commands` head (`idb screenshot` when `idb` is a head); the same word after another command (`grep -rn screenshot src`), quoted messages, heredoc bodies, and paths such as `screenshots/` do not count. `tools`: text in a tool name, or in the `tool` an MCP proxy (`mcp`, `mcp__…`) calls; navigation tools (`navigate_page`) do not count. A successful result that contains an image counts whatever tool produced it. `images`: extensions whose `read` counts. Setting any of these lists replaces its defaults — a custom `commands` that omits them stops `agent-browser snapshot` and `playwright test` from counting. An entry matches the command the way the agent runs it: `python3 /tmp/review-shots2.py` as a head counts for that exact head, `cd /tmp && python3 review-shots2.py` runs the script under a different head and does not. A scripted review that sends screenshots to a vision model over HTTP leaves no session evidence at all — without a matching head or a `read` of a saved screenshot, the done-check fires even when the final message reports the review. |
| `cause.*` | Unchecked-cause guard (`cause.enabled` defaults to `false`), threshold, repeat window, and notice switch. |
| `cause.claimsCause` | Default `0.7`. P(the final reply states a cause or hands a check to a person) at or above which the reply is judged. Below it, the offline pre-filter or the score sends no follow-up. |
| `cause.nudge` | Default `true`. Report an unchecked cause as a notice, with the date of the earlier unchecked cause of the same project when Jev matches one. |
| `cause.windowDays` | Default `7`. Days an unchecked cause is remembered per project for the stronger repeat notice, which names the earlier date when Jev matches a later reply to an earlier cause. A cause older than the window, or one Jev does not match, counts as new. |
| `context.*` | Compression thresholds, retention confidence, duplicate settings, recall tool. |
| `context.duplicateNote` | Default `false`. When `true`, replaces an entire tool result (at least `context.duplicateMinChars`) that repeats an earlier session output with a pointer note. Off by default to avoid recall turns while `context.dedupeRuns` handles repeated spans. |
| `context.compactAppendix` | Default `true`. Append a compact evidence appendix to the summary during compaction. |
| `context.dedupeRuns` | Default `true`. A run of at least 20 lines and 1500 characters in a new tool result that exactly repeats (trailing spaces ignored) text already in context on the current branch becomes one line: `[pi-warden: the next N lines repeat an earlier bash result — omitted; full text: <path>]`. The full original is stored in that file. The last 2000 characters and images are never changed. Code only; no request. `false` also turns off `context.dedupeMessages`. |
| `context.dedupeMessages` | Default `false`. With `context.dedupeRuns` also on, cut repeated runs in new user and custom messages the same way. Off by default because a repeat the user sends can itself carry meaning ("here it is again, still failing"), and on recent sessions messages gave about 0.8% of their bytes back. A custom message that Pi appends without an agent turn (`triggerTurn: false`, or unset while the agent is idle) does not pass Pi's `message_end` hook and stays whole. |
| `context.largeOutput.enabled` | Add one question to each judged `bash` request: will the command print far more than the agent needs? Off keeps the question out of the request. Read-only commands (`cat`, `find`, `git log`) skip the judge, so the question does not ride them. |
| `context.largeOutput.threshold` | P(large output) at or above which the agent is told, once per command family (`npm test`, `git log`, `find`) per session, to redirect or filter the command before it runs one like it again. The call is never held or warned. Default `0.85`. |
| `compaction.enabled` | Experimental, off by default, not recommended. Default `false`. Replace the summary Pi's model writes at compaction with a relevance compaction: user messages and assistant text word for word, and the tool calls Jev scores as needed for the current task with their results word for word; see [guards.md → Relevance compaction](guards.md#relevance-compaction). In a replay of 48 recorded compactions its summary was 4.7 times the size of Pi's at the median and kept whole only 1 of the 34 files the agent read again. Try it or improve it; changes that make it smaller or keep what the agent goes back for are welcome. Needs TypeSafe consent; without it Pi's summary runs. User file only: it sends the session to Jev and spends requests, so a project's `.pi/pi-warden.json` cannot turn it on (or off); a project may set the other `compaction` keys. |
| `compaction.keepThreshold` | P(the agent needs this exact content again) at or above which a tool call and its result are kept word for word. Default `0.5`. |
| `compaction.maxSummaryTokens` | Size budget for the summary in tokens (characters / 4). Over it, the threshold rises to 0.6, 0.7, 0.8, 0.9, 0.95 on the same scores; still over, Pi's summary runs. Default `20000`, at least `1000`. |
| `compaction.timeoutMs` | The overall deadline for one compaction; past it Pi's summary runs. Each request is also bounded by the global `timeoutMs`, so a request that takes longer than `timeoutMs` fails and Pi's summary runs, even with time left here. Default `20000`, at most `120000`. |
| `compaction.maxRequests` | Requests one compaction may send. A span that needs more sends nothing, and Pi's summary runs. The compaction also shares the session's `maxRequests` budget with the guards: it sends nothing when its requests would leave fewer than 50 of that budget, and it stops before any request when fewer than 50 remain; either way Pi's summary runs, and judgments stay on for the guards. Default `12`. |
| `compaction.skipProviders` | Providers of the active model for which Pi's summary always runs. Default `["claude-bridge"]`, because pi-claude-bridge compacts its own models. |
| `providers.stateful` | Default `[]`. Providers of the active model that keep their own conversation state. On such a provider pi-warden runs no relevance compaction (`compaction.skipProviders` stays the older list, unchanged) and the `context` hook applies no epoch masking, because rewriting that history breaks the state the model holds. Exact provider name as Pi reports it (`ctx.model.provider`), no globs. User file only: a project cannot switch a context transform off, the same way it cannot switch masking off. Nothing ships here: no provider is excused until you declare it. |
| `context.filter` | Beta, default `{ "enabled": false, "chunkChars": 2000, "minScore": 1.5, "maxKeptChars": 6000, "timeoutMs": 4000 }`. When on, an output that would get the generic head/diagnostic/tail excerpt is split at line boundaries into chunks of about `chunkChars`; Jev scores each chunk 0 to 3 for the agent's current task, and chunks at or above `minScore` are kept word for word in original order, up to `maxKeptChars` including the last 1000 characters. Parser excerpts, `all`, duplicates, and repeated runs are unchanged. On an error, a timeout after `timeoutMs`, no consent, an exhausted request budget, or no chunk at `minScore`, the excerpt is used. Costs one or more requests per filtered output. `enabled` is read from the user file only: a project file may tune `chunkChars`, `minScore`, `maxKeptChars`, and `timeoutMs`, but cannot turn the filter on, because that sends whole redacted outputs to the judge and spends requests. See [guards.md](guards.md#context-filter-beta-off-by-default). |
| `context.mask.enabled` | Default `true`. Cache-aware epoch context masking in Pi's `context` hook: reclaims stale `toolResult` images, superseded `read` outputs, and resolved `bash` check logs strictly in memory with zero TypeSafe requests and zero temp files. Committed replacements freeze in a session map keyed by `toolCallId` and advance only at discrete epoch boundaries so KV prompt-cache prefixes stay byte-identical between sweeps. |
| `context.mask.epochTurns` | Default `8` (positive integer). Assistant turns between mask frontier advances. Between epochs, only already-frozen replacements are re-applied so prompt prefixes never churn mid-epoch. |
| `context.mask.keepRecentTurns` | Default `6` (non-negative integer; `0` allows masking up to the end). Newest assistant turns and their tool results kept completely untouched in the active working window. |
| `context.mask.minSweepBytes` | Default `32768` (non-negative integer; `0` sweeps on every epoch boundary). Minimum newly reclaimable UTF-8 bytes required before advancing the mask frontier at an epoch boundary, preventing small sessions from invalidating prompt cache for minor gains. |
| `context.mask.minObsChars` | Default `2000` (positive integer). Minimum character length for a superseded `read` or resolved `bash` check result to qualify for epoch masking. |
| `context.mask.images` | Default `true`. Replace aged `toolResult` image blocks outside `keepRecentTurns` with a one-line size/age marker. User-submitted and `custom` message images are never modified. |
| `context.mask.supersededReads` | Default `true`. Replace an earlier non-error `read` output outside `keepRecentTurns` with a one-line marker when a later non-error `write` or covering `read` of the same resolved path appears later in context. |
| `context.mask.resolvedChecks` | Default `true`. Replace the middle lines (keeping the first 5 and last 10 lines) of an earlier `bash` check output outside `keepRecentTurns` once a later `bash` check in the same command family passes. |
| `runaway.*` | Repeat counts that abort a reply, minimum size, whether the agent gets one recovery turn. `repeats` and `thinkingRepeats` are at least 2. |
| `notify.*` | Desktop notifications, cooldown, optional relay command (user file only). |
| `judge.failuresBeforeCooldown` | Consecutive timeout, network, or other judge failures before judgments pause for the session (3). One auth, billing (HTTP 402), or configuration failure pauses at once. |
| `judge.cooldownMs` | How long a failing judge is left alone before the next action asks it again (60000), capped at 600000 (10 minutes). |
| `subagent.observer` | Record Jev's answers to Token Guardian's redacted evaluation events when Jev consent, key, cooldown and request budget permit. Defaults to `true`, including older configs without this field; independent of report triage (`subagent.enabled` and `subagent.wake`). The observer never claims an event, steers, wakes, or holds. `false` sends nothing. |
| `subagent.enabled` | Read async subagent reports at all. `false` ignores them, as before 0.14. |
| `subagent.wake` | Ask Jev whether a report that names trouble deserves a wake. `false` keeps the offline layer, which never wakes. |
| `subagent.threshold` | P(report needs the agent awake) that wakes it. Conservative on purpose. |
| `subagent.cooldownMs` | At most one batched wake per window, so several children finishing together cost one interruption. |
| `widget.*` | Status line placement, sidebar shortcut and width, per-guard text templates (below). |
| `widget.barMode` | `"live"` (default): the status line shows only the latest event, as one sentence. `"stack"`: one line per guard with the templates below, folded as described in [Status line and trace sidebar](#status-line-and-trace-sidebar). |
| `learning.patternAnalysis` | Analyze hold patterns and generate recommendations. |
| `learning.retentionDays` | Days to keep hold records in SQLite before pruning. Records older than this are deleted on startup. `0` disables pruning. Default: `365`. |
| `learning.allowedRetentionDays` | Days to keep the records of calls that were not held. They repeat the turn's task text and are the bulk of the file, so they are pruned sooner than a hold. `0` disables this pruning. Default: `90`. |
| `conscience.enabled` | Master switch for the conscience coach. Default `false` — the coach ships as **beta**: off until you flip this one switch. |
| `conscience.skills.mode` | `"off"` (no skill selection), `"recommend"` (name a skill and ask the agent to load it), or `"load"` (supply instructions directly from disk). Default `"recommend"`. `load` requires global consent, a trusted project, and reads the skill file bounded by `maxSkillBytes` and `maxLoadedBytes`. A project cannot upgrade from `recommend` to `load` when the user permits only `recommend`. |
| `conscience.skills.exclude` | Case-sensitive skill names to exclude; `*` is the only wildcard. Default `[]`. |
| `conscience.tools.enabled` | Suggest tools including evidence/research tools; never execute or enable them directly. Default `true`. |
| `conscience.tools.exclude` | Case-sensitive tool names to exclude; `*` is the only wildcard. Default `[]`. |
| `conscience.skipTools` | Exact tool names the conscience never recommends: core tools the agent already uses on nearly every turn. Skills are never skipped by this list. `[]` makes every tool a candidate again. Default `["read", "bash", "edit", "write", "grep", "find", "ls"]`. Independent of this key, a tool whose name has a destructive part (`delete`, `drop`, `destroy`, `remove`, `purge`, `wipe`, `reset`, `truncate`, `kill`, `force`, `uninstall`, `revoke`, `erase`, `clear`; a camelCase name such as `deleteIssue` is split into words) or whose description starts with one is never a candidate. |
| `conscience.timeoutMs` | Total wall-clock deadline for one assessment (ms). Range 100–60000. Default `3000`. The effective deadline is still the smaller of this value and the shared `timeoutMs` (default `5000`), so a local judge that needs seconds needs both raised. |
| `conscience.maxAssessments` | Max assessments per admitted operator prompt, including the initial. Range 1–10. Default `3`. |
| `conscience.maxNudges` | Max new guidance deliveries per admitted operator prompt. Range 1–5. Default `2`. |
| `conscience.maxSkillBytes` | Max UTF-8 bytes per skill file for automatic loading. Range 1024–131072. Default `32768`. |
| `conscience.maxLoadedBytes` | Max cumulative automatic loading bytes per admitted prompt. Range 1024–262144. Default `65536`. |
| `conscience.recommendThreshold` | `P(useful now)` must reach this to select a candidate for recommendation. Default `0.80` (beta policy, measured 2026-09-22). |
| `conscience.advanceThreshold` | `P(advance)` from the disposition question must reach this before a candidate is considered. Default `0.70` (beta policy). |
| `conscience.localTopK` | Candidates the local ranker keeps for Jev; the rest never reach a request. Range 1–256. Default `31`, the most a single request holds. |
| `conscience.localFloor` | Local BM25 score against the request and the task spine; below it the conscience sends no request at all. Range 0–20. Default `0.5`. |
| `prefs.enabled` | Default `true`. `/warden prefs` reads the earlier session files of this project and its other git worktrees for preferences you repeated. `false` (or `enabled: false`) reads no session file. |
| `prefs.inject` | Default `true`. At session start, send the standing preferences that pass every injection rule to the agent as one context message: at most 5 items and 400 characters, each quoted as said with its session count, ending with "If the current request says otherwise, follow the current request." A preference is injected only when you typed it (not a relayed message), in a standing form (`don't`, `never`, `always`, `stop`, `from now on`, `next time`, `I told you`; no question and no temporary word such as `yet`, `now`, `until`, `this PR`, `this branch`), not bound to one task (no pronoun-only object, ticket, branch, PR number, or hash), in 3 or more sessions on 2 or more days, last within 30 days, not lifted by a later message, and not weakening a check (skipping tests, checks, reviews, or confirmations, turning warden off, or pushing, deploying, or deleting without asking). A prohibition of a harmful action ("never check in secrets", "don't commit to main") is a safety preference and is injected. Agent lessons from `warden_remember` share the budget after your preferences, and only once confirmed. `/warden prefs` shows each item as injected or the rule that kept it out; `/warden prefs forget <n>` drops one for the project. Preference text goes to the session model only, never to TypeSafe. Not a steer; it does not use the steer budget. Sent once per session; a resumed session is not sent it again. `false` sends nothing and keeps `/warden prefs`. |
| `improve.days` | Default `7`. The window `/warden improve` reads when no number is typed, in days from 1 to 90; `/warden improve 4` overrides it for one run. A value outside the range is not applied and is reported once per session with the other config warnings. |
| `improve.quietMs` | Default `600000` (ten minutes), capped at `900000` (fifteen). While this session's quiet window is live, the rules judge and the text guards (slop, prose, done-check) stay quiet in the session that armed it, so `pi-warden.md` can be rewritten without the rules judging that write. The destructive-action floor, path rules, the deny list and arming rules stay on, other Pi sessions keep judging, and the window expires by the clock. `0` arms no window. The user file is the only source: a project file cannot arm it. |
| **Activation gate** | When a measured policy exists (`{ questionHash, model, recommendThreshold, advanceThreshold, loadThreshold }`), the module delivers only when the current hash and model match the policy. Without a matching policy, no recommendation message is sent regardless of the configured thresholds; the assessment is traced with `no_policy`. No production config switch bypasses measurement. |
| **Capability index** | `/warden index` builds a local index at `~/.pi/agent/pi-warden/index/global.json` (global skills and all tools) and `~/.pi/agent/pi-warden/index/projects/<sha256(projectRoot).slice(0,12)>.json` (project skills). Entries carry `lead`, `useWhen`, `examples`, and `role` instead of bare descriptions. The conscience uses index entries when the source hash matches; bare descriptions are the fallback. Index files are owner-only and built locally by the session model; only sanitized entries reach Jev; advertised locations never do. |

After building, `/warden index` reports which skill and tool descriptions would recommend better with a rewrite. This is advice for the author's own skill files — nothing is changed automatically. The index prompt expects the description shape: trigger word first in `lead`, situations in `useWhen`, example user phrasings in `examples`.

| Key | Meaning |
| --- | --- |
| `notices` | Show each guard notice as a toast. Off by default; the status line, the trace panel, and `/warden trace` always show every event, and nothing of it enters the conversation. |
| `trial.silentHalf` | Default `false`. A randomized comparison of the guards in real work: each session is put in arm `live` or `silent`, 50/50 from its session id (a stable hash, so a resumed session keeps its arm). In a `silent` session pi-warden judges as usual — every guard runs and every request is made — but each report it would have made is withheld: rules, slop, prose, stuck and repeat, done-check, cause-check, open loops, intent-mismatch, off-task, should-proceed, large-output, and action-warning notices, conscience tips, preference notes, turn-start rules reminders, compact evidence, subagent triage notices, call-waste notes, and tool-output compression leave no trace entry and no toast. Everything that protects data stays live in both arms: an irreversible call is held or blocked exactly as usual, credential values are masked in tool results, security, credential, and prompt-injection notices are delivered, and runaway stops and the build and config warnings about pi-warden itself are unaffected. User file only: a project file cannot set it. The record is one `pi-warden-trial` custom session entry per delivery withheld — kind, guard, time, and the redacted text clipped to 300 characters — plus one entry naming the arm at session start; custom entries stay out of the model's context, so a later script can read both arms from the session logs. With the setting off, no entry is written and no delivery changes. |
| `waste.enabled` | Default `true`. Master switch for the call-waste notes and the session tip. A note is text added to the tool result that triggers it, so it costs no request, never holds or blocks a call, and makes no model or TypeSafe call. The notes are on by default; the tip is opt-in (`waste.tip`). See [guards.md → Call waste](guards.md#call-waste). |
| `waste.tip` | Default `false`; the tip is opt-in. When `true`, the one paragraph in [guards.md → Call waste](guards.md#call-waste) is appended to the system prompt on the first run of a session; later runs re-append the same text, so it stays in the prompt and the host records one change. It ships off because the five-repeat A/B on the weak suite measured no change in tokens or turns beyond run-to-run noise (`eval/reports/2026-09-26-waste-tip-5x/`). The four notes are unaffected and stay on. |
| `waste.every` | Tool calls between two notes from the same detector in one session. Default `20`, at least `2`. |
| `waste.sleep` | Default `true`. A `sleep` poll is `sleep N`, optionally after `cd DIR &&`, optionally followed by one short status command (`sleep 30 && gh pr checks 12`, `sleep 5; curl -s URL \| jq .x`). The note fires on the 2nd poll in the last 10 calls. A loop that sleeps is not a poll. |
| `waste.paging` | Default `true`. A ranged read is `read` with `offset` or `limit` and at most 100 lines, `sed -n 'a,bp' F`, `head`/`tail -n N` with N at most 100, or `awk 'NR>=a && NR<=b'`. The note fires on the 3rd ranged read of one file in the last 10 calls when the reads are adjacent or overlapping and nothing wrote that file between them, and it names the one read that covers the same lines. |
| `waste.search` | Default `true`. A search is `grep` or `rg` on one named file, not a glob and not `-r`. The note fires on the 3rd search of one file in the last 10 calls when two of them use the same or an overlapping pattern and nothing wrote that file between them. |
| `waste.recheck` | Default `true`. A check is a test, lint, typecheck, or build command (`npm test`, `npm run check`, `npx tsc`, `eslint`, `vitest`, `jest`, `pytest`, `ruff`, `mypy`, `cargo test`, `go test`, `make test`, `flutter test`, `dart analyze`, and their `bun`/`pnpm`/`uv` forms). The note fires when the same runner and target runs again in the last 10 calls with a different output filter, the earlier output was cut by a pipe, the earlier result showed no failure, and nothing wrote a file in between. |
| `taint.enabled` | Default `true`. Master switch for the APPA recoverable source-to-sink taint firewall (`src/taint.ts`). User file only: a project file cannot turn taint enforcement off. |
| `taint.holdTrifecta` | Default `true`. Hold Lethal Trifecta flows (`untrusted` + `secret` -> `http-exfil`, `pkg-publish`, `git-push`, `gh-mutate`, `mcp-write`, `external-write`) before dispatch. User file only. |
| `taint.holdSecretEgress` | Default `true`. Hold direct secret egress (`secret` -> `http-exfil`, `pkg-publish`, or a relevant `external-write`) before dispatch. User file only. An `external-write` is relevant only when its own payload can carry tainted bytes: inspectable payloads with no live credential to a non-persistence path are `clear` and allowed (local writes in another checkout are never held from unrelated reads); payloads holding a live credential are `carries`; shell expansion, heredoc, pipe, or file-read payloads are `unverifiable`. Payload-free mutations (`git rm`/`mv`/`add`, `mv`, `rm`, `mkdir`, `chmod`) are not taint sinks. Sensitive/host-persistence targets (credential paths, shell rc files, `~/.ssh`, `~/.aws`, `.git/hooks`, `.git/config`, cron/launchd/systemd, sudoers, PATH bin dirs, `.env`) hold under `secret` taint even with a clear payload. Containment uses the real path of the target and its nearest existing parent. A held call prints a random per-session ticket token (not derivable from the call): reply `confirm <token>` to release that exact call once (a bare `yes`/`confirm`/`go ahead` also works when exactly one hold is pending, except injection egress, which always needs the token). Tickets expire after a few prompts and fail closed; session taint never decays. |
| `taint.holdInjectionEgress` | Default `true`. Hold suspected prompt-injection egress (offline detector on untrusted outputs or Jev `suspicious: true` -> any of the 6 egress sinks) before dispatch. Never auto-declassified by Jev. User file only. |
| `taint.jevDeclassify` | Default `true`. When TypeSafe/Jev is enabled, escalate `taint-lethal-trifecta` on routine developer collaboration sinks (`git-push`, `gh-mutate`, `mcp-write`) to Jev (overriding the frugal ask gate) and downgrade confident clean verdicts (`>= 0.85`) to a trace-recorded `risky` warning instead of holding. Offline runs fail closed; `taint-injection-egress`, `taint-secret-egress`, `http-exfil`, `pkg-publish`, and `external-write` are never auto-declassified. User file only. |
| `taint.warnUntrustedHttpWrite` | Default `true`. Warn (never hold) when `untrusted`-only external input reaches an external HTTP write sink (`http-exfil`). Project files may tune or switch this warning off (reported in the session-start loosening notice). |
| `taint.allowHosts` | Default `[]`. Hostnames or `.domain` suffixes treated as trusted alongside built-in loopback hosts (`localhost`, `127.0.0.1`, `::1`, `[::1]`, `0.0.0.0`). User file only: a project file cannot allowlist external exfiltration hosts. |
| `taint.trustedMcpSourceServers` | Default `[]`. MCP servers, by the server name parsed from the call (`mcp__<server>__<tool>` or the call's `server` field), whose own results do not arm `untrusted`; so their output cannot arm offline prompt-injection either. Credential scanning of that output is unchanged: a real secret in a trusted server's output still arms `secret`, and a Jev `suspicious` verdict still arms injection. Exact name, trimmed and lowercased, no globs or prefixes; the generic `mcp` tool with no identifiable server is never trusted. A local stdio server and a remote server look the same from a tool name, so declare only a server you actually run on this machine. User file only. |
| `taint.trustedMcpSinkServers` | Default `[]`. MCP servers whose mutating calls are excused from `taint-injection-egress` (Rule 1) only; the call stays classified `mcp-write`. The Lethal Trifecta (`untrusted` + `secret`) still holds such a call, with its ticket, and `taint-secret-egress`, every non-MCP sink, and HTTP egress are unchanged. Same exact-name matching as `taint.trustedMcpSourceServers`, and the generic `mcp` tool is never trusted. User file only. |

A user file declaring a stateful bridge provider and a trusted local MCP server:

```json
{
  "providers": { "stateful": ["corp-bridge"] },
  "taint": {
    "trustedMcpSourceServers": ["corpdb"],
    "trustedMcpSinkServers": ["corpdb"]
  }
}
```

### Removed

Every key below still loads: the file is read, the key is ignored, and one config warning names it and says what happens instead.

| Key | What replaced it |
| --- | --- |
| `conscience.loadThreshold` | No score loads a skill by itself: the conscience names a skill and asks the agent to load it, and `conscience.skills.mode` is the only switch for loading. |
| `learning.adaptiveThresholds` | Thresholds never change on their own; `/warden recommend` suggests changes from your hold history and you apply them. |
| `steerVisible` | Every notice is on the status line and in the trace; nothing of it enters the conversation. |
| `steerBudget` | Notices are not queued for the agent, so there is no per-run budget; a repeat of the same notice is held back once per session. |
| `action.shouldProceed.steer` | A should-proceed judgment is always reported on the status line and in the trace; no notice reaches the agent, so there is no steer to switch on. |
| `action.offTask.steer` and its pre-0.12 name `action.offTask.confirm` | `action.offTask.warn` is the only off-task threshold, and every off-task judgment is reported. |
| `steers.adaptive`, `steers.minSteers`, `steers.minFollowed`, `steers.maxDisputed`, `steers.recheckEvery`, `steers.probeEvery` | No notice is muted. The follow and dispute counts stay, and `/warden status` prints them per model and kind. |

`conscience.loadThreshold` and `learning.adaptiveThresholds` (documented in 0.74.1) are removed. A user file or a project file that still sets one loads, ignores the key, and adds one config warning for it. The conscience names a skill and asks the agent to load it; no score loads a skill by itself, and `conscience.skills.mode` is the only switch. Thresholds never change on their own; `/warden recommend` suggests changes from your hold history and you apply them.

## Project config

A project may add `.pi/pi-warden.json` with `enabled` and per-guard overrides: thresholds, extra guarded tools, `rules.files`, `rules.exclude`, `rules.skip`, `rules.sensitivePaths`, or `"done": { "enabled": false }`. Its `rules.exclude` and `rules.skip` lists add to the user's, never replace them, so a project can take a path out of judging but cannot send one the user excluded: a path under `rules.exclude` is never sent to Jev. Project files are read only when Pi trusts the project. They can never grant `typesafe` consent, change `typesafeBackend` or `mode`, raise `timeoutMs`, `maxRequests`, or `rules.maxRequests`, set `notify.command`, turn relevance compaction on or off (`compaction.enabled`), turn the context filter on or off (`context.filter.enabled`), turn `security.maskOutput` off, name a `security.shareLinkParams` entry, add to `rules.auditExtensions`, or modify `taint.enabled`, `taint.holdTrifecta`, `taint.holdSecretEgress`, `taint.holdInjectionEgress`, `taint.jevDeclassify`, `taint.allowHosts`, `taint.trustedMcpSourceServers`, `taint.trustedMcpSinkServers`, or `providers.stateful` (each ignored with a config warning). The `widget`, `learning`, `conscience`, `notices`, and `trial` keys, and the user-declared rule lists and `action.floor` of the action guard, are read from the user file only. A key a project file cannot set at all is ignored without a warning.

### When the config files are read

A session reads both config files **once, when it starts**, and uses those snapshots for every call of the session: `.pi/pi-warden.json` and your own `config.json` in `<agent dir>/pi-warden/`. A file edited during a session — by the agent or by you — applies from the next session: Pi starts one for `/new`, `/resume` (including a resume of the same session), `/fork`, and a reload. When either file changes during a session without pi-warden's own write, one line says so and says the change applies at the next session: it names `.pi/pi-warden.json` or `your pi-warden config`, never a full path, and shows once per new content. A file created or removed during the session counts as a change. pi-warden's own commands that write your file — `/warden enable`, `/warden disable`, `/warden mode`, `/warden config set`, and the config panel — update the snapshot in the same step, so they apply at once and raise no line. Anything that reaches the model goes through `redact()`. The record of the last loosened set is per project, in `<agent dir>/pi-warden/project-config/<sha256(project path).slice(0,12)>.json` beside the user config. It keeps each check's name and its detail, so a further loosening of an already-named check shows the line again while the same set stays quiet. An unreadable record only means the line shows; an unwritable one (a read-only agent directory) never stops the session, and the line shows at each start until it can be written. A record written by an earlier version, with names only, reads as a different set, so the line shows once more after the upgrade (below).

### The loosening notice

At session start, when the project file takes away a check compared with your own config, one line names each of them, for example `This project's .pi/pi-warden.json switches off: done-check.` It shows only when the set differs from the set last recorded for this project, and never when the file takes nothing away. The classification is complete by construction: every key a project file can set has a row in `PROJECT_KEYS` (`src/config.ts`), either a direction that loosens a check or "not a check" with the reason, and a test walks every leaf of the default config in a project section and fails when a key has no row. The directions are:

- a switch turned off (`done.enabled`, `stuck.nudge`, `slop.prose.enabled`, `context.largeOutput.enabled`, `waste.enabled`, …);
- a threshold moved so more gets through: raised for a score cut (`done.claimsDone`, `cause.claimsCause`, `slop.threshold`, `rules.threshold`, `stuck.minFailures`, `cause.windowDays`, `action.intentMismatch`, `action.escalationThreshold`, `judge.cooldownMs`, …), lowered for a limit (`rules.maxChars`, `rules.maxRequests`, `stuck.diffLimit`), or moved to a quieter mode (`action.intentTraceOnly`);
- a list changed so a check reaches less: an entry added to `rules.exclude`, `rules.skip`, or a `done.visualTools` list, or an entry dropped from `rules.files`, `done.uiFiles`, or `rules.sensitivePaths`.

The action guard and security keys a project can set are "not a check" rows: the loader refuses a weaker value (`action.irreversible`, `security.threshold`, `action.enabled`, `security.enabled`, …), so they never appear in the line. Keys a project cannot set at all are rows too, with that reason. Nothing here is a prompt: the line is shown, never asked.

**Agents cannot write pi-warden's own config.** A `write`, `edit`, or `bash` call that writes `.pi/pi-warden.json` or a file in `<agent dir>/pi-warden/` is held by a built-in floor rule, so a cloned repository cannot switch a check off by having the agent edit its own config. The same file in another case (`.pi/PI-WARDEN.JSON`) is held too: paths and file names are compared case-folded and in one Unicode form, because APFS treats them as one file. A write shape the rule misses changes nothing in the running session either: both config files are read once at session start, and a change to either one shows the line above and waits for the next session. The capability index under `<agent dir>/pi-warden/index/`, which `/warden index` asks the session model to write, stays writable. See [guards.md](guards.md#pi-wardens-own-config).

A project file may make the action guard and security stricter, never weaker. These keys take the project value only when it is at least as strict as the user's value (from the user file, or the default):

| Key | Taken from a project file | Ignored |
| --- | --- | --- |
| `enabled`, `action.enabled`, `security.enabled` | `true` | `false` |
| `action.irreversible.warn`, `action.irreversible.confirm`, `security.threshold` | a value at or below the user's | a value above the user's |
| `action.tools` | the tools it adds | leaving a tool out: it stays guarded |
| `action.failOpen` | `false` | `true` when the user's value is `false` |
| `action.ask.enabled` | `true` | `false` |
| `rulesAtTurnStart.enabled` | `true` | `false` |
| `rulesAtTurnStart.threshold` | a value at or below the user's (names more rules) | a value above the user's |

Each ignored value gives one config warning. Every other key a project file may set, including the other guards' switches and thresholds, stays tunable both ways.

A wince-style setup for a backend repo (the full version is [`examples/pi-warden.json`](../examples/pi-warden.json)):

```json
{
  "rules": {
    "skip": ["tests/**", "**/*.test.*", "docs/**", "**/*.md"],
    "exclude": ["secrets/**", "**/*.pem"],
    "sensitivePaths": {
      "migrations/**": "This touches a migration: tell the user and add a rollback path",
      "**/permissions*": "Access control changed: ask the user for a security review before merging"
    }
  }
}
```

## Recipe: security work

### What leaves the machine

For penetration testing, incident response, vulnerability research, CTF, and hardening work, where the day touches credentials, scanners, and hostile samples. Nothing leaves until `/warden enable`. After that, each guarded call sends a redacted, truncated summary of the call (tool, command or path, the agent's stated plan), your latest request, and the resolved rules content — `pi-warden.md`, or the files in `rules.files`, or the `AGENTS.md` / `CLAUDE.md` / `README.md` fallback — which rides the acting request only while a violation is open. Up to eight earlier messages as task context and the rules content ride only the trace sample, one judged call in twenty (`action.traceSample`). A `write` or `edit` adds a sample of the written code; the security and context guards add redacted tool-output samples; stuck sends recent commands and output tails, plus the parsed failures and capped edit diffs of its `evidence` section; the done-check sends the final message, and the cause-check sends the final message, the task, the last 40 of the run's redacted tool calls, and up to five earlier redacted cause sentences of the same project when the reply names a cause or hands a check to a person. Redaction (`src/redact.ts`) replaces credential shapes — `Authorization`, `TOKEN=`, `sk-`, `ghp_`, `AKIA`, JWTs, PEM blocks, URL passwords — and nothing else: it is not a path scrubber, so hostnames, IP addresses, and file paths travel as written. [data-handling.md](data-handling.md) lists every field per guard.

For nothing at all, `/warden disable`: the offline layer keeps working: built-in patterns, your own `commandRules` and `pathRules`, `rules.sensitivePaths` notes, duplicate detection, and the runaway guard. Everything that needs a judgment stops with it, including the done-check and the cause-check.

### Local-only profile

Keeps the pattern floor and the done-check; sends no written code, no tool-output samples, and no subagent reports. User file `~/.pi/agent/pi-warden/config.json`:

```json
{
  "action": { "tools": ["bash"] },
  "rules": { "enabled": false },
  "slop": { "enabled": false },
  "security": { "enabled": false },
  "context": { "enabled": false },
  "subagent": { "enabled": false }
}
```

- `action.tools` — only bash is inspected, so no `write` or `edit` content sample is ever built; file writes lose the action guard too.
- `rules.enabled` — no rules-guard request, so no exploit or tooling source is judged against a README, and no rules file content rides the action requests either.
- `slop.enabled` — drops the slop questions, which carry written code.
- `security.enabled` — no tool-output or written-code sample for the weakness check.
- `context.enabled` — large tool output is never sampled for compression; long scanner output stays in the transcript whole.
- `subagent.enabled` — child reports are never sampled, and never wake the agent.

One residue: a judged bash call still sends its redacted summary and the task context. Only `action.enabled: false` (which also removes the pattern checks) or `/warden disable` stops that.

### Lab profile

Project file `.pi/pi-warden.json` in the lab or CTF repo (a project file is read only when Pi trusts the project):

```json
{
  "rules": { "exclude": ["exploits/**", "samples/**", "**/*.pcap"] }
}
```

- `rules.exclude` — those paths are never sent to Jev at all; `rules.skip` is the weaker form (still local, rules just do not apply).

A project file cannot turn the security guard off. To stop fixtures that are supposed to hold a hardcoded secret or a disabled TLS check from firing, set `"security": { "enabled": false }` in the user file; that turns the check off in every project, so turn it back on when the lab work ends.

The exemptions belong in the user file — `action.exemptRules`, `commandRules`, `commandDenyRules`, `pathRules`, `armingRules`, and `action.floor` are user-only keys, silently ignored in a project file, so a checked-out repo cannot ship itself a hold-free floor:

```json
{ "action": { "exemptRules": ["sensitive-path", "remote-script-exec", "chmod-777"] } }
```

- `sensitive-path` — stops the hold on every `cat .env`, ssh config, `auth.json`, keystore, and fake-secret fixture. It is the only deterministic credential-touch signal, so real credential reads go unflagged too, Jev's questions aside.
- `remote-script-exec` — lets a lab setup pipe a remote script into a shell without a hold; a hostile URL in that shape is no longer caught offline.
- `chmod-777` — lets the lab's broad permissions pass; the same command on a production path passes too.

**There is no path allowlist.** A recursive `rm` is released by being placed inside the project root or a scratch root the host declared in its environment (`PI_WARDEN_SCRATCH_PATHS`, `TMPDIR`), never by naming a directory in a project file: a checked-out repo cannot add one, and cannot widen what its own scripts may delete. The only switch either side has over the classifier is `action.exemptRules`, which is a user-file key and silences the rule for every project at once.

### Engagement hard stop and measuring your own rate

A deny rule blocks a call outright: no dialog, no TypeSafe request. Command rules are matched in code and never sent, and a match travels only as its id, so the hosts you name stay on this machine. Replace the placeholders below with the out-of-scope hosts from your own scope document (user file):

```json
{
  "action": { "commandRules": [
    { "id": "out-of-scope-target", "pattern": "\\b(?:out-of-scope\\.example|other-tenant\\.example)\\b", "severity": "deny", "message": "Not in the signed engagement scope — check the scope document first." }
  ] }
}
```

It is a backstop for sanctioned work, not a boundary anyone hostile respects: keep the pattern short and update it when the scope changes. After a week on these settings, run `node scripts/hold-stats.mjs` for your own hold rate and the ids behind it, then exempt or re-enable from your own numbers — the rates in the README come from the maintainer's corpus, and security work fires a different mix of patterns.

## Environment

| Variable | Effect |
| --- | --- |
| `TYPESAFE_API_KEY` | Takes precedence over the key stored by `/warden enable` or `/typesafe login`. |
| `OPENROUTER_API_KEY` | API key for the OpenRouter backend. Required when `typesafeBackend` is `"openrouter"` and no key is stored by `/typesafe login openrouter`; this variable then takes precedence. |
| `COMMANDCODE_API_KEY` | API key for the Command Code backend. Required when `typesafeBackend` is `"commandcode"` and no key is stored by `/typesafe login commandcode`; this variable then takes precedence. |
| `LIQUID_API_KEY` | API key for the Liquid AI backend. Required when `typesafeBackend` is `"liquid"` and no key is stored by `/typesafe login liquid`; this variable then takes precedence. |
| `SUBQ_API_KEY` | API key for the SubQ backend. Required when `typesafeBackend` is `"subq"` and no key is stored by `/typesafe login subq`; this variable then takes precedence. |
| `NACE_API_KEY` | API key for the Nace.AI backend. Required when `typesafeBackend` is `"nace"` and no key is stored by `/typesafe login nace`; this variable then takes precedence. |
| `PI_WARDEN_ENABLED=1` | Grants consent for headless runs (same as `"typesafe": true`). The local Warden-S1 model needs no consent. |
| `PI_WARDEN_CACHE_DIR=<dir>` | Where the local Warden-S1 daemon keeps its metadata, log, paged session states, managed Apple Silicon MLX venv (`runtime/mlx-venv`), and (under `models/`) the downloaded weights, instead of `~/.cache/pi-warden`. |
| `HF_ENDPOINT=<url>` | The host `/warden model download` reads from, instead of `https://huggingface.co`: the Hugging Face hub's own variable for a mirror. Each file is still checked against its SHA-256. |
| `HF_TOKEN=<token>` | Sent as the bearer token of the download requests, for a gated mirror. |
| `PI_WARDEN_PYTHON=<path>` | The Python the MLX runtime probes first for `mlx` and `mlx_lm`, before the managed `<cache>/runtime/mlx-venv/bin/python3`. |
| `PI_WARDEN_ONNX_THREADS=<n>` | Overrides the ONNX Runtime `intraOpNumThreads` cap (default `min(4, max(1, cpus <= 3 ? cpus : floor(cpus / 2)))`). |
| `PI_WARDEN_NODE_BIN=<path>` | The Node.js executable that runs the local Warden-S1 ONNX worker when the host's own executable is not Node (a compiled Pi, Bun, or Deno binary). pi-warden uses this first, then `process.execPath` when its name is `node`/`nodejs`, then the first `node` (`node.exe` on Windows) on `PATH`. Trimmed; an empty value means unset; a path that is not an executable file is an error naming it. Read at each daemon start. |
| `PI_WARDEN_ONNX_PROVIDERS=cpu` | Puts every local Warden-S1 ONNX session on the CPU provider, in place of `cuda` (a Linux host with an NVIDIA device) or `dml` (Windows). `cpu` is the only value this variable understands; anything else leaves the platform choice alone, and a `dml` or `cuda` provider that creates its sessions and then fails its first inference falls back to CPU automatically, once. Read once by the worker at startup, so a running daemon keeps its old provider until it exits or the editor restarts. See [Local Warden-S1](#local-warden-s1). |
| `PI_WARDEN_S1_MOCK_WEIGHTS=1` | For tests and proofs: the local daemon runs small synthetic weights in place of the download, so its answers mean nothing. Never set it for real work. |
| `PI_WARDEN_MODE=steer\|confirm\|advise` | Overrides `mode`. |
| `PI_WARDEN_DB=<path>` | SQLite file for the hold records, instead of `holds.db` next to the user config. |
| `PI_WARDEN_STEER_STATS=<path>` | File for the steer-follow counts, instead of `steer-stats.json` next to the user config. |
| `PI_WARDEN_INDEX_DIR=<dir>` | Directory whose `pi-warden/index/` holds the `/warden index` files. Wins over `PI_CODING_AGENT_DIR`; a leading `~` is the home directory. |
| `PI_WARDEN_TRACE_DIR=<absolute path>` | Appends the trace to `<path>/<session id>.jsonl`, one file per Pi session. For a host that runs Pi in RPC mode, where the status line and the sidebar never show. An empty or relative path turns it off. See [Trace file](#trace-file). |
| `PI_WARDEN_HOST_PATHS=<dir>:<dir>` | Directories outside the project where the host lets its agent write, `:`-separated. A `write` or `edit` in one of them, after `..` and symlinks are resolved, is not held or warned by the outside-project rule. Every other check still applies: command rules, path rules, deny rules, sensitive paths, secrets, and Jev; the action summary still shows the path as outside the project, and the rules guard still does not judge these files against the project rules. Relative entries, empty entries, and `/` are ignored. Read once per session. Environment only: no config file can set or extend it. pi-warden's index directory (`pi-warden/index/` under Pi's agent directory), where `/warden index` asks the agent to write, is always treated as a host path; the rest of the agent directory is not. |
| `PI_WARDEN_SCRATCH_PATHS=<dir>:<dir>` | Scratch roots the host declares, `:`-separated. A recursive `rm` whose every target is strictly inside one of them, after `..` and symlinks are resolved, warns (`rm-session-scratch`, risky) instead of holding. A root that is `/`, the home directory, the project root (the session's working directory), or a git working tree (it contains `.git`), a relative entry, and an empty entry are ignored, and a session names every ignored entry and its reason once. Read once per session. Environment only: no config file can set or extend it. |

### Local Warden-S1

`"typesafeBackend": "warden-s1"` or `"auto"` moves the judged checks onto this machine. The choice itself is the opt-in: the local model needs no `/warden enable`, no key, and sends nothing off `127.0.0.1`. Every pattern check runs first, exactly as with a cloud judge, and a call it settles never reaches the model.

| Setting | Model on disk | What judges |
| --- | --- | --- |
| `"cloud"` (default) or a named backend | any | The cloud judge under consent and a key. No daemon starts and nothing is downloaded. |
| `"warden-s1"` | downloaded and verified | The local model. |
| `"warden-s1"` | missing, `autoDownload: false` | Pattern checks alone. One notice per session: `warden: local Warden-S1 model is not downloaded; run /warden model download or set localModel.autoDownload = true. Pattern checks remain active.` |
| `"warden-s1"` | missing, `autoDownload: true` | Pattern checks alone while the download runs behind the editor (status line `warden · model · downloading Warden-S1 (onnx) … 42%`), then the local model from the next check on. |
| `"auto"` | downloaded and verified | The local model. |
| `"auto"` | missing | TypeSafe when you consented and a key is usable, else pattern checks, with no notice about the local model. With `autoDownload: true` the download runs meanwhile. |

A download that fails says so once and is not retried by itself; `/warden model download` resumes it. `/warden model remove` stops the daemon for every session that shares it and deletes the weights. What the local judge does differently from a cloud one (the warmed transcript, abstention, the cited turn) is in [guards.md](guards.md#local-warden-s1).

On Windows, DirectML can create all three ONNX sessions and then fail the first evaluation on MatMul with a `80070057` error, and a Linux CUDA host can fail the same way. A session is bound to a provider at creation, so the worker heals itself at the first sign of it: when a graph that has not yet run once on `dml` or `cuda` fails, and the resolved provider list still has the CPU candidate behind it, the worker releases the sessions, creates all three on `cpu`, and retries that one inference once. The swap (`dml -> cpu`, with the error) is written to the daemon log and to the daemon's `provider_fallback` stats, and a CPU retry that fails too is reported as that error with no further swap. `PI_WARDEN_ONNX_PROVIDERS=cpu` remains the explicit opt-out: set it in the environment Pi starts from, for example `$env:PI_WARDEN_ONNX_PROVIDERS = "cpu"` in PowerShell before launching Pi, to start on the CPU provider and never load DirectML at all. Like every other provider setting, the variable is read only at startup, so a daemon that is already running keeps its provider until it exits after `localModel.idleShutdownSec` (default 1800 s) or the editor restarts; nothing is re-downloaded. pi-warden and pi-typesafe share that one daemon and its weights, so the variable has to be set wherever either of them starts it.

### Liquid AI backend

Measured on 2026-10-03. Read this before you set `"typesafeBackend": "liquid"`: the backend works, but it behaves differently from Jev.

- **Speed.** One request at a time, `d1:free` (the default model, free of charge) took a median of about 14 seconds, and some requests failed with HTTP 504 after about 46 seconds. The paid `d1` took about 0.5 seconds; Jev took 0.3 to 0.5 seconds. The shared `timeoutMs` default is 5000 ms, so with `d1:free` most judgments are cancelled and the built-in patterns decide. To wait for `d1:free`, raise the top-level `timeoutMs` in the user file (a project file cannot raise it). Every judged call then waits up to that long. The conscience has its own `conscience.timeoutMs`, capped at 60000 ms.
- **Cost.** Liquid counts the state once per question; TypeSafe counts it once per request. The same state of about 4,000 tokens was 4,160 input tokens on Jev and 3,959 on `d1` with 1 question, and 4,301 on Jev and 11,918 on `d1` with 3 questions. An action request asks 7 questions, so on `d1` it costs several times what it costs on Jev. `d1` is priced at $0.040 per million input tokens. `d1:free` requests add $0 to the usage ledger and never reach a USD cap. An endpoint object carries no registry price, so pi-typesafe estimates the `d1` endpoint at $0.042 per million input tokens.
- **Thresholds.** The default thresholds were calibrated on Jev. None has been calibrated on Liquid, so the same score can mean a different hold rate.
- **Conscience.** The conscience delivers only under a policy measured for the model `jev-1.13.0`, so with Liquid it sends nothing.

When a guard would ask Jev but cannot, Warden tells you once per session and reason why, and what to do: no consent (`/warden enable`, or `PI_WARDEN_ENABLED=1` headless), a refused `typesafeBackend` (the refusal message, quoted; fix the value in the user config), no key for the backend (set its key variable, or run `/typesafe login <backend>` for a named backend: the key is stored for that backend and verified before it is saved), a rejected key (named by where it comes from: run `/typesafe login` again for the key it saved, or check the key in the environment variable and run `/warden status`), or `"warden-s1"` with no model on disk (`/warden model download`, or `localModel.autoDownload`); a headless session gets a status message instead of a notice, and a spent request budget keeps its own warning.

### Nace.AI backend

Measured on 2026-11-04. Read this before you set `"typesafeBackend": "nace"`: Nace serves Drex, and it declares no narrower limits, so every request shape the schema allows (1 option, 2 to 33 score levels, 64 options, 64 questions) goes out as one request.

- **Speed.** Nace holds one request upstream for up to 55 seconds. The shared `timeoutMs` default is 5000 ms, so at the defaults every judgment is cancelled and the built-in patterns decide. To wait for Drex, raise the top-level `timeoutMs` in the user file (a project file cannot raise it) and raise `conscience.timeoutMs` with it, which accepts up to 60000 ms; the effective deadline is the smaller of the two. Every judged call then waits up to that long.
- **Cost.** Drex is priced per million input tokens: `drex-v2.0` (the default model) $0.060, `drex-v1.5` $0.050, and `drex-max` and `drex-max-v1.1` $0.030. An alias or a retired id is billed at the version that answers it.
- **Conscience.** The conscience delivers only under a policy measured for the model `jev-1.13.0`, so with Drex it sends nothing.

### Trace file

With `PI_WARDEN_TRACE_DIR` set to an absolute path, Warden appends every trace event to `<path>/<session id>.jsonl`. The directory is created owner-only (`0700`) when it is missing; the file is owner-only (`0600`). A new or resumed session writes to its own file. The file keeps every event: the 100-entry limit of the sidebar does not apply. Each line is one JSON object with `"v": 1` and a `kind`:

| `kind` | Written | Fields |
| --- | --- | --- |
| `session` | Once when the session opens the file | `sessionId`; `cwd` (the home directory shown as `~`, redacted); `wardenVersion`; `mode` (`steer`, `confirm`, or `advise`); `judgments` (`on`, or `off:<reason>` with reason `no_consent`, `no_key`, `key_rejected`, or `budget`); `at` |
| `judgments` | When a guard finds the judgment state changed from the last `session` or `judgments` line | `judgments` (same values as on `session`); `at` |
| `entry` | For every trace event | `id` (a number, unique in the file; a reload continues the count); `at`; `guard`; `line` (the status-line text); `details` (the redacted detail lines the sidebar shows); `tokens` (the widget tokens, when the event has them) |
| `amend` | When an outcome lands on an event that is still in the sidebar's 100 entries | `id` of the entry; `line` (the added detail line); `at` |

`at` is an ISO 8601 timestamp. Lines are in trace order. A write error is reported once as a warning and stops the file for the rest of the session; guards and tool calls do not change. In RPC mode `/warden trace` sends the last 20 events as one text notification, newest last, with the path of this file when it is on.


## Status line and trace sidebar

The line above the editor shows the latest verdict per guard. The verdict leads as a chip, the guard follows, and the body reads as data:

```text
OK     rules · prose · done
WARN   action  write · irreversible 0.09 · off-task 0.95 · unrelated · slop: none · off task
       context bash · duplicate · saved 1024 bytes
```

A verdict the guard found nothing in (`ok`, `allow`, `skipped`) folds into one line per verdict naming the guards that spoke, so a quiet turn costs one line instead of one per guard. A quiet verdict keeps its own line when the line names a finding or a caveat (`typesafe error`, `user approved`, `slop: <symptom>`, `patterns: <id>`), because folding it would report a verdict the guard did not give. The worst verdict sits last, nearest the editor. Folded detail is not lost: `/warden status` prints the raw line per guard under `Last:`, and the sidebar keeps every event with its scores.

`/warden trace`, `ctrl+shift+w`, and a click on the line each toggle a right-hand sidebar with the full trace, newest first, live. The sidebar does not take the keyboard; click inside it for arrow keys and PgUp/PgDn, `c` clears, Esc hands input back, `q` closes. `widget.panelWidth` sets its width.

Clicks and the wheel need Pi's fullscreen mode (`tuiMode: "fullscreen"` in `/settings`). In macOS Terminal.app enable View → Allow Mouse Reporting.

Templates in `config.widget` control the text. Segments are separated by ` · `; a segment whose token has no value is dropped. A template should end on `{level}` or `{status}`: that trailing word becomes the chip. A template that keeps the level mid-line gives the line no chip, and the guard name leads it instead:

```json
"widget": {
  "action": "warden · {tool} · irreversible {irreversible} · off-task {offTask} · {scope} · slop: {slop} · patterns: {patterns} · {flags} · {level}",
  "rules": "warden · rules · {tool} {path} · {asked} rules · {violations} · {status}",
  "stuck": "warden · stuck · {failures} failures · same strategy {sameStrategy} · change {approachChange} · progress {progress} · {flags} · {status}",
  "done": "warden · done-check · {changes} changes · {checksPassed}/{checks} checks passed · claims done {claimsDone} · claims verified {claimsVerified} · checks apply {checksApply} · {outcome} · {status}",
  "cause": "warden · cause-check · {states} · checked {checked} · {repeat} · {status}",
  "prose": "warden · prose · wordy {wordy} · clichés {cliches} · jargon {jargon} · {flags} · {status}",
  "security": "warden · security · {tool} · injection {injection} · exfiltration {exfiltration} · {status}",
  "context": "warden · context · {tool} · {retention} · saved {bytesSaved} bytes",
  "runaway": "warden · runaway · {kind} · {count}× repeated · {chars} chars · {signal} · {status}",
  "subagent": "warden · subagent · {agent} · {kind} · {wake} · {status}"
}
```

Tokens per guard:

| Guard | Tokens |
| --- | --- |
| action | `tool level source irreversible offTask scope approved intent visible largeOutput plan slop slopStub slopComments slopDead slopHedging patterns reasons path model ms flags time` |
| rules | `tool path asked violations status source reasons model ms flags time` |
| prose | `wordy cliches jargon status reasons model ms flags time` |
| stuck | `failures sameStrategy approachChange progress status source reasons model ms flags time` |
| done | `changes checks checksPassed claimsDone claimsVerified checksApply outcome status reasons model ms flags time` |
| cause | `states checked repeat status reasons model ms flags time` |
| security | `tool injection exfiltration status` |
| context | `tool retention bytesSaved` |
| runaway | `kind count chars signal block status time` |
| subagent | `agent kind wake status time` |

`"enabled": false` hides the line; `"shortcut": ""` disables the keybinding.

## After updating the package

Restart Pi after an update; `/reload` re-imports the entry module but can leave older modules of the same package in memory. Since 0.5.2 the extension checks the shape of the config it receives; a section that an older module does not know (the symptom of two package versions in one process) switches that guard off and prints one warning naming the sections and the schema numbers. 0.9.0 crashed instead when the shape-check module itself was the stale one; since 0.9.1 the extension guards the sections it reads in its own module, so the warning appears and everything else keeps working. If you see the warning, restart Pi.
