# `--json` output (schemaVersion 2)

`--json` prints exactly one JSON document to stdout and nothing else; human
status lines go to stderr. It never prompts: without `-y` it reports and
stops (policy still applies and sets the exit code).

```jsonc
{
  "schemaVersion": 2,            // bumped on any breaking change
  "nps": "2.0.0",
  "command": "install",          // "install" | "check" | "scan" | "diff"
  "policy": {
    "active": true,              // any policy rule configured
    "minScore": 60,              // null when unset
    "violations": [              // empty when passed
      { "query": "pkg", "rule": "min-score", "message": "pkg@1.0.0: health 30/100 is below min-score 60" }
    ],
    "passed": false              // false => exit code 3
  },
  "packages": [ /* PackageReport[] */ ]
}
```

`violations[].rule`: `min-score` | `health-unknown` | `deprecated` |
`vulnerable` | `license` | `downloads` | `release-age` | `release-risk` | `source-unavailable`.

`PackageReport` (see `src/types.ts`):

| Field | Meaning |
| ----- | ------- |
| `query` | what the user typed (`express@5`) |
| `meta` | registry data (`name`, `version`, `license`, `deprecated`, `installScripts`, …) or `null` when the lookup failed |
| `metaError` | why `meta` is `null` |
| `release` | Missing when skipped, null on error. Otherwise `{from, baseline, risk, findings, dependencies, deep?}`. Baseline is locked, installed, previous, explicit or missing. Missing means null from and risk. Risk is none, medium or high. Findings are strings. Dependencies lists added, changed and removed names. Deep is complete or unavailable, absent when skipped. |
| `health` | `{ score: 0–100 \| null, breakdown, source?, unparsed?, skipped?, stale? }`; `source: "estimate"` = nps's own score (Snyk had none: `unparsed`/`skipped` say why), absent or `"snyk"` = Snyk |
| `vulns` | `{ count, ids[≤10], worst, stale? }`; `null` = OSV unreachable; absent = not queried |
| `signals` | `{ deprecated, installScripts[], lookalike, lowDownloads?, freshRelease?, noRepo? }` |
| `publishedAt` | ISO publish time of the inspected version (deps.dev, else the registry packument); `null` = unknown |
| `downloads` | weekly npm downloads; `null` = unknown or private registry; absent = not queried |
| `project` | deps.dev `{ publishedAt, provenance, repo, repoVerified, scorecard (0–10), maintained (0–10), stars, stale? }`; `null` = unknown/unreachable or private registry; absent = not queried. `stars` belong to the *claimed* repo unless `repoVerified` (provenance built from it) |
| `directCount` / `transitiveCount` / `totalCount` | dependency counts (`scan` skips the crawl: transitive is 0) |
| `truncated` | the transitive crawl hit its budget |
| `stale` | any source answered from an expired cache (offline) |
| `isNonRegistry` | `user/repo`, `file:` … intel skipped |

## Exit codes

| Code | Meaning |
| ---- | ------- |
| 0 | ok (also: you declined the prompt) |
| 1 | error: bad flags, install failure, unsupported combination |
| 3 | blocked by policy |
| 4 | intel unavailable: every lookup failed |

Passthrough commands return the package manager's own exit code.
