# GitHub Actions dependency lockfile

All workflows are onboarded to
[`.github/workflows/actions.lock`](../.github/workflows/actions.lock), generated
by the official [gh-actions-lock](https://github.com/github/gh-actions-lock)
extension. It records exact action commits, upstream references, repository and
owner IDs, and any transitive action dependencies discovered by the tool.
Never edit the lockfile by hand.

## Update workflow dependencies

Install the same extension version used by CI with an authenticated GitHub CLI:

```bash
gh extension install github/gh-actions-lock --pin v0.5.1
```

If the extension is already installed, check `gh actions-lock --version` and
explicitly upgrade or reinstall it when changing the version used by CI.

After adding or deleting a workflow, or changing any `uses:` reference, run from
the repository root:

```bash
gh actions-lock --no-interactive --no-narrow
gh actions-lock --verify-local
gh actions-lock --verify
git diff -- .github/workflows/
```

Use a full-directory run to remove entries for deleted workflows. Keep
`--no-narrow` so the tool does not rewrite full commit SHAs as tags. Adopting the
lockfile is not an action upgrade: keep the existing full-length SHA references.
Review and commit the workflow changes and regenerated lockfile together.

Review changed commits as dependency upgrades. Before merging, investigate
changes to `owner_id` or `repo_id` and any unexpected transitive dependencies.

- For an intentionally moved reference, review upstream history before running
  `gh actions-lock --relock --no-narrow`.
- If an upstream tag moves to an unrelated commit, relocking does not resolve
  `unreachable-pin`. For a direct dependency, choose one of these options:
  1. Review the upstream history and new commit, then manually run
     `gh actions-lock --accept-moved --no-narrow`. Never use `--accept-moved` in
     automation.
  2. Select a trusted new full-SHA `uses:` reference and regenerate the lockfile.

Review the resulting changes and run `gh actions-lock --verify` before committing.

The existing GitHub Actions Dependabot configuration remains enabled. GitHub
documents automatic lockfile updates for already-onboarded workflows; review
those changes and require verification to pass just like manual updates.

## Verification and enforcement

[Actions Lockfile](../.github/workflows/verify-lockfile.yml) runs on pull requests,
pushes to `main`, and manual dispatch. It uses read-only `contents` permission,
the job's built-in GitHub token, and a version-pinned verifier. No new repository
secret is needed.

- `--verify` checks coverage and provenance online without rewriting files.
- `--verify-local` checks coverage only, offline.

The CLI's bare-SHA advisory is expected and does not fail verification. Do not
replace full commit SHAs with tags to silence it.

A repository administrator can require the `verify-actions-lockfile` check in
branch protection or a ruleset. This PR does not change repository settings.

GitHub currently lists native workflow lockfile support under **GitHub
Enterprise Cloud**. Do not assume a successful CLI check enables runner-side
lockfile enforcement for this repository. Existing full-SHA `uses:` references
are retained, so unsupported accounts do not fall back to mutable tags. Without
native support, CI verification does not itself make runners enforce transitive
lockfile entries. Administrators must confirm feature availability, action
allowlists, and runner compatibility before relying on native enforcement.

## Scope and limitations

The lockfile does not lock runner images, container image tags, package installs,
downloads in `run:` steps (including the verifier installation), inputs, or
secrets. The verifier's release is version-pinned, not covered by `actions.lock`.

Remote reusable workflow calls at `jobs.<id>.uses` must still use a full commit
SHA; their action dependencies belong to the called repository's own lockfile.
A lockfile is an inventory and integrity control, not proof that an action is
safe.

References:

- [Workflow dependency lockfiles](https://docs.github.com/en/actions/concepts/security/workflow-dependency-lockfiles)
- [Lock workflow dependencies](https://docs.github.com/en/actions/how-tos/secure-your-work/lock-workflow-dependencies)
- [Enforce workflow lockfiles](https://docs.github.com/en/actions/how-tos/administer/enforce-workflow-lockfiles)
