# @cto.af/sync-extracted

- Use pnpm, Node.js >=22.12.0, and Git. Edit TypeScript in `src/`. The build generates `lib/`.
- Keep Commander 15 and argument parsing in `src/cli.ts`. The async `sync()` API in `src/index.ts` takes `SyncOptions`.
- Use `simple-git`. Preserve exact blob bytes for hashes. Git merge-file exits 1–127 count conflicts. A no-index diff exits 1 for differences.
- Merge local adaptations against the recorded upstream blob and current upstream checkout. Verify the base hash first.
- Keep review read-only. Check all destinations for local edits before applying. Only explicit update acknowledges changes. Reject uncommitted upstream contents and unresolved conflicts.
- Preserve JSON and CommonJS manifests, including `tools/lastExtract.js`. Invalidate the cache with `require.resolve()` for symlinked paths.
- CLI exits 0 on success, 1 for pending changes in check mode or merge conflicts, and 2 for errors.
- Test with `node:test` and temporary Git repositories. Run `pnpm test` for c8 coverage and `pnpm build` for full verification. Maintain 100% coverage.
