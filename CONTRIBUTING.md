# Contributing to pi-warden

Thank you. Complaints are as useful as code: a steer that annoyed you is calibration data.

## Report

- **A steer or hold was wrong.** Use the "A steer or hold was wrong" issue template. Paste the steer text (it contains no command), what you were doing, and whether you approved, ignored, or re-planned. The `/warden trace` lines for that call help.
- **A bug.** Use the "Bug" template with `/warden status` output, the Pi and pi-warden versions, and the smallest sequence that reproduces it.
- **Security.** Do not open a public issue for a way to make pi-warden leak a secret or run a held command. Email the maintainer (address in `package.json`).

## Change

1. `npm run check` (typecheck, offline tests with a mocked transport, build). It must pass before and after your change. It installs the lockfile itself when `node_modules` is missing, so a fresh clone, a linked worktree, or a checkout copied to another machine needs only Node and npm; the install is bounded, and `PI_WARDEN_NO_AUTO_INSTALL=1` skips it and fails at once instead.

   Two walls before a check. On a shared checkout whose local `main` has an unpushed merge commit, `carvel check <branch>` exits 1 trying to push `main`; pass `--base origin/main`. A Colab offload job whose VM is reaped at the 15m session cap reports exit 1 with no output; read the job log before calling it a failed check, then rerun with `--offload local` or split the job. Confirm every flag an order or proof names in `carvel <cmd> --help` (`carvel check` has no `--offload`).

   Six more walls. A pipeline ending in `head` or `tail` is refused and its output lost: write the whole output to `build/scratch/STEP.txt` and read the ranges you need. `carvel board think`, `carvel board consult` and `carvel board resume` run alone on their own line: the floor is 600 s and a full run needs `carvel job --timeout`. The carvel skills live in carvel's own `skills/<name>/SKILL.md` (e.g. `carvel-verify-maintain`), not in the agent's data directory. `carvel verify diff <voyage>` reads only that voyage's pending proposal, so read `<carvel-dir>/verify-proposals/<project-id>/<voyage>/` or a worktree's `verify-proposal/` before reporting that there is none. A recursive `grep -r` opens a FIFO and blocks forever, and the shell guard refuses the line: use `rg --no-config -uuu --no-heading -H -e PATTERN -- DIR` or `find DIR -type f -print0 | xargs -0 grep -l PATTERN`. Proof scripts take an explicit worktree scratch root (e.g. `PWV_PROOF_ROOT=$PWD/build/scratch/pwv-proof-NAME`); run the taint-injected-ticket proof with `PWV_PROOF_ROOT` under the checkout, never `/tmp`, because `/tmp` is an `action.ephemeralRoots` write and the taint hold never fires.
2. Behaviour changes come with tests in `tests/`. The fake judge in `tests/extension.test.ts` answers every question from `nextAnswers`, so a new question needs no network to test.
3. Live scripts (`npm run test:live`, `scripts/*-cases.mjs`, `scripts/calibrate-action.mjs`) send billable requests to TypeSafe. Run them on purpose, with your own key, and paste the summary line in the PR when a change touches question wording or thresholds.
4. Match the surrounding style: small functions, comments that say why, no restating the code.

## Rules the code keeps

- **A new Jev question ships with a measurement.** Add it to `scripts/action-candidates.mjs` (or the guard's `*-cases.mjs` set), run it, and put the numbers in the PR and the Calibration section of `docs/guards.md`. An unmeasured question can be merged as `extra` (recorded, never acted on), not as a rule. See `docs/guards.md` → Calibration for the method.
- **Steers never hold.** A `deny` command rule blocks outright with no dialog; `irreversible` at or above `action.irreversible.confirm` (0.9) holds; a built-in destructive pattern holds only when no judge answers, or when `action.floor` is `"level"`. Off-task, plan mismatch, slop, rules, and security notices tell the agent and let the call run.
- **Approval comes from the user's message only.** Assistant text explains a call; it cannot approve one.
- **Nothing that leaves the machine or lands in the trace carries a command, a path the user did not show, or a secret.** `redact()` before sending; reasons name patterns and scores. `docs/data-handling.md` must stay true after your change.
- **Fail open, say so.** A TypeSafe error allows the call with a warning (`failOpen`); it never crashes a hook.
- **Config is additive.** New keys get a default in `defaultConfig()`, a fallback in `shape.ts`, and one line in `docs/configuration.md`.

## Commits and pull requests

- One change per commit, with a message that says what changed and why. No tool or AI attribution lines.
- Keep a PR to one topic. Update the README or the matching `docs/` file in the same PR when behaviour or config changes.
- The last commit on every PR is a version bump. It changes only `package.json`, `package-lock.json`, and `CHANGELOG.md`: keep `package-lock.json` in sync with `package.json`, move the release notes under `## X.Y.Z`, and leave `## Unreleased` at the top. Use `chore: version bump to X.Y.Z` as the commit message. If you are unsure which version to use, leave the bump out and say so in the PR; the maintainer adds the bump commit before merging. A bump-only PR is rejected: ship the code change and the bump together.
- Do not push directly to `main`; land changes through a feature-branch pull request. Maintainers can install `scripts/pre-push-guard.sh` as `.git/hooks/pre-push` to block accidental direct pushes to `main` locally.
- GitHub Actions runs the offline gate, PR release-bump validation, and package checks. Version tags prepare a draft GitHub release; npm publishing stays manual. See [CI and continuous delivery](docs/ci-cd.md) for checks and maintainer steps.

## Where to ask

Issues here, or the Pi and TypeSafe Discord servers. Be specific and kind; critique the code, not the person.
