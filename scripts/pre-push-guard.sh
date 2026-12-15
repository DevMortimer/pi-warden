#!/usr/bin/env bash
set -euo pipefail

# Block direct pushes to main so every change lands via a feature-branch PR with its final version bump.
remote_ref=""
while read -r _ _ remote_ref _ || [ -n "$remote_ref" ]; do
  if [ "$remote_ref" = "refs/heads/main" ]; then
    echo "ERROR [pi-warden pre-push]: Direct pushes to refs/heads/main are FORBIDDEN." >&2
    echo "Push a feature branch, finish the PR with 'chore: version bump to X.Y.Z', and squash-merge via GitHub PR." >&2
    exit 1
  fi
  remote_ref=""
done
exit 0
