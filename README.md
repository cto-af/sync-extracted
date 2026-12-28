# @cto.af/sync-extracted

Review and merge changes from an upstream Git checkout into files you
maintain locally. Requires Node.js 22.12.0 or newer and Git.

## Setup

Install with `pnpm add -D @cto.af/sync-extracted`. Run from your project
root. Set `NODE_SOURCE` to the upstream checkout or pass `--source <dir>`.
The legacy default is `../../track/node`.

Existing projects can keep their trusted CommonJS `tools/lastExtract.js`
manifest. For a new project, create `sync.json` with paths relative to the
upstream and local roots respectively.

```json
{
  "files": [
    {"name": "lib/internal/util/inspect.js", "local": "src/inspect.js"}
  ]
}
```

Once the local files reflect the upstream revision you want as a baseline,
run `pnpm exec sync-extracted --manifest sync.json --update`. This records
the current upstream contents as reviewed. It does not copy files.
Commit the manifest and use the same manifest option on later runs.

## Review changes

```sh
pnpm exec sync-extracted --manifest sync.json
pnpm exec sync-extracted --manifest sync.json --diff
pnpm exec sync-extracted --manifest sync.json --review
pnpm exec sync-extracted --manifest sync.json --apply src/inspect.js
```

The default check reports changed upstream hashes. Diff (`-d`) shows
upstream changes. Review (`-r`) previews a three-way merge using the
recorded upstream commit as base. Apply (`-a`) writes unstaged changes
including conflict markers and refuses dirty destinations. Entries without
a local path are tracked only for checks and diffs.

Resolve conflicts, review the result and run your tests. Then acknowledge
the selected files with `--update` (`-u`). Without paths each command
selects every entry. Either local or upstream paths work.

Exit status 1 indicates pending changes during checks or conflicts during
review and apply. Errors return 2. Success returns 0.

## Development

Run `pnpm test` for the Node.js integration tests and `pnpm lint` for linting.

---
[![Build Status](https://github.com/cto-af/sync-extracted/workflows/Tests/badge.svg)](https://github.com/cto-af/sync-extracted/actions?query=workflow%3ATests)
[![codecov](https://codecov.io/gh/cto-af/sync-extracted/branch/main/graph/badge.svg?token=N7B7YLIDM4)](https://codecov.io/gh/cto-af/sync-extracted)
