# Golden scaffold digests

These fixtures pin what the scaffolder writes today. `../golden.test.ts` scaffolds
one app per flag set that `scaffold.test.ts` asserts on (`defaults`, `web-only`,
`prune-storage-web-only`, `package-scope-myorg`, and so on). It hashes every file
and compares the result with `<combo>.json`. A refactor of `src/scaffold.ts` can then
show that it changed nothing, or exactly which files it changed.

## Format

Each fixture maps a POSIX relative path, sorted, to one of these values:

- the sha256 hex of the file content
- `symlink:<target>` for a symlink
- `self-copy` for `packages/create-gmacko-app/`, the scaffolder package that every
  scaffold carries. Its files are not hashed. Only the files that the scaffolder
  rewrote, which no longer match the template, are listed, as `self-copy:modified`
  or `self-copy:added`. Hashing them would move every fixture on each scaffolder
  edit, and the fixtures themselves live inside that subtree.

The digest skips `node_modules`, `.git`, `.turbo` and `dist`. Before hashing, these
values are normalized:

- `scaffoldedAt` in `gmacko.integrations.json`, because it is the wall-clock time.
- In `app.lock.json` (the foundry engine's lock, written by every scaffold since
  CREA-13 P3b, decision class ENG-LOCK): the top-level `cli` version, which moves
  on every release, and every `templateRef`. The suite scaffolds from this
  checkout, a local template, so the ref is
  `npm:create-gmacko-app@<version>+sha256:<digest of the checkout>` and moves on
  every commit. The lock's per-file and per-region hashes are not normalized:
  they change exactly when the files they hash change.

Running every combo twice produced no other difference. Nothing else is
normalized.

## Running and updating

```sh
pnpm vitest run golden                  # compare
UPDATE_GOLDEN=1 pnpm vitest run golden  # rewrite every fixture
```

A mismatch lists the added, removed and changed paths. Use `git diff` on the
fixtures after an update to review the full change.

The scaffolder copies the working tree, so run the suite from a clean checkout.
Untracked or ignored files outside the skipped directories (for example a root
`.env`) end up in the scaffold and in the digest.

## Rule

**Every fixture change in a PR must be justified by an approved decision.** In the
PR description, name the decision (issue, ADR or review comment) and say which
combos and paths it explains. A template edit is a valid reason, and so is an
intended scaffolder behaviour change. Neither "the test failed" nor "the refactor
moved things" is a reason. Do not regenerate fixtures to make CI green.
