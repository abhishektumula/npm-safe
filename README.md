# nps — see package intel before you install

`nps` is an npm wrapper with a safety screen. Instead of blindly running
`npm install <pkg>`, run `nps install <pkg>` and see, **before anything
is written**:

- name + version, description, author, repo URL
- direct / transitive / total dependency counts
- Snyk health score `/100` with `security` / `popularity` /
  `maintenance` / `community` breakdown — when Snyk is unreachable,
  unparsable or disabled (`--no-snyk`), an **nps estimate** from the free
  structured sources (OSV advisories, weekly downloads, OpenSSF Scorecard,
  publish recency) takes its place, labelled `(nps estimate: …)`
- known advisories for that exact version (OSV.dev)
- trust facts from deps.dev: OpenSSF Scorecard, GitHub stars, verified
  build provenance, and how long ago the version was published
- red flags: deprecated, runs code on install, name close to a popular
  package (typosquat), fresh release (published under 48h ago), no source
  repository linked

…then a `[y/N]` prompt. Confirm and it installs through your project's
own package manager. 3+ packages collapse to compact rows.
(Registry name: `@hort/nps`.)

```text
$ nps check left-pad
  ◆ nps  package intel before you install
────────────────────────────────────────────────────
  ◆ left-pad v1.3.0
  String left pad
  author  azer
  repo    https://github.com/stevemao/left-pad
  deps    0 direct  0 transitive  0 total
  health  55/100 ██████░░░░
           security No known security issues  popularity Influential project
           maintenance Inactive  community Limited
  vulns   no known advisories
  ⚠ deprecated: use String.prototype.padStart()
  fetched in 412ms
────────────────────────────────────────────────────
```

**Why not just `npm audit`?** `npm audit` checks what you already have
against advisories. `nps` is the step *before* that: it screens a package
you're about to add (health, maintenance, install scripts, lookalike
names), enforces a policy in CI, and still covers existing projects with
`nps scan`. It complements `npm audit`, Snyk and Socket; it doesn't replace them.

## Install

Try it with no install (Node ≥22):

```bash
npx -y @hort/nps check express
```

Or install it globally and alias it:

```bash
npm install -g @hort/nps   # exposes the `nps` command
nps --version
nps alias                  # prints handy aliases (ni, nic, nscan)
nps completions install    # <TAB> completion for your shell (bash, zsh, fish)
```

After `nps completions install` (open a new terminal), `nps <TAB>` lists
nps's commands, with descriptions in zsh and fish, instead of file names;
flags and values like `--pm <TAB>` complete too. It adds one line to
`~/.bashrc` / `~/.zshrc` (or writes fish's `completions/nps.fish`) and is
safe to re-run. Prefer to manage it yourself? `eval "$(nps completions zsh)"`.
Completion works for the global `nps` command; when nps is only a project
devDependency, use package scripts (`"scan": "nps scan"`) instead.

Help: `nps --help` for everything, `nps help <command>` (or
`nps <command> --help`) for one command.

From source: see [CONTRIBUTING.md](CONTRIBUTING.md).

## Usage

```bash
nps install express lodash -a     # intel cards, full detail, then confirm
nps install                       # no packages: install project deps
nps i "express@5" --dry-run       # inspect only, install nothing
nps check express                 # inspect only — never installs
nps scan                          # screen this project's declared dependencies
nps doctor                        # is everything reachable and detected?
nps express lodash -y             # bare packages also mean install
nps add user/repo file:../lib    # non-registry specs skip intel + warn
nps add left-pad -w api           # same workspace target on every manager
nps run dev / test / exec …       # passthrough to your package manager
nps uninstall foo                 # passthrough, no intel screen
nps add left-pad --json           # machine-readable report
```

Non-registry specs (`user/repo`, `file:`, `link:`, tarballs) have no
registry page to inspect, so intel is skipped with a warning and they
install straight through. `-g`/`--global` is rejected on the npm/yarn
engines (local-project only) — use `--pm pnpm|bun|brew` or install
globally directly.

| Flag          | Effect                                                        |
| ------------- | ------------------------------------------------------------- |
| `-a, --all`   | Full detail: dep names, transitive sample, license, breakdown |
| `-y, --yes`   | Skip the `[y/N]` prompt                                       |
| `-D, --dev`   | Install as devDependency                                      |
| `-P, --peer`  | Install as peerDependency (`-P` means peer here)              |
| `-O, --optional` | Install as optionalDependency (both = optional peer)       |
| `-w, --workspace <name>` | Add to a workspace package (same target everywhere) |
| `-E, --save-exact` | Pin the exact version instead of a `^` range |
| `--registry <url>` | Use a private registry (`.npmrc` + `NPM_TOKEN` also work) |
| `--pm <name>` | Force manager: `npm` \| `bun` \| `pnpm` \| `yarn` \| `brew`   |
| `--min-score <n>` | Block (exit 3) when health (Snyk, else nps estimate) is below `n`/100 or unknown |
| `--dry-run`   | Show intel only, never install                                |
| `--deep` | Request published source comparison even without manifest warnings |
| `--json`      | One versioned JSON document; never prompts ([schema](docs/json-schema.md)) |
| `--verbose`   | Diagnostics on stderr: detection, cache hit/miss, timings, ignored flags |
| `--no-cache`  | Skip the intel cache for this run                             |
| `--no-color`  | Plain output (`NO_COLOR` is honored; pipes are plain automatically) |
| `-v, --version` | Print version                                               |
| `-h, --help`  | Help                                                          |

npm installs accept `--save-exact` / `-E` and `--ignore-scripts` in addition to
the wrapper flags. Other npm install flags are ignored. Yarn, pnpm, Bun and
Homebrew receive extra arguments directly. `-P` always means peer and cannot
be combined with `-D`. Use `-P -O` for an optional peer on npm.

`-w` / `--workspace <name>` selects an npm workspace, runs Yarn's workspace
command or sets `--filter` for pnpm and Bun. Use `-w` instead of `--filter`
with npm or Yarn.

## Commands

| Command | What it does |
| ------- | ------------ |
| `nps install <pkg…>` (`i`, `add`, bare names) | intel → `[y/N]` → install |
| `nps diff <pkg>` or `nps diff pkg@1.0.0 pkg@2` | compare releases without installing. Use `-a` for changed dependency names |
| `nps check <pkg…>` | intel only; same as `--dry-run`. Exits 3 if policy fails |
| `nps scan [--prod]` | intel for every dependency in `package.json` (version on disk when installed), worst first |
| `nps doctor` | manager detection, config, cache, registry / Snyk / OSV / deps.dev reachability |
| `nps cache-clear` | delete nps's intel cache (named so it can't shadow `npm cache clean`) |
| `nps completions install` | set up `<TAB>` completion for your shell (also `nps completions <bash\|zsh\|fish>` to print the script) |
| `nps help [command]` | help for nps, or for one command (= `nps <command> --help`) |
| `nps alias` | print shell aliases |
| `nps run\|test\|exec\|remove\|…` | passthrough to your package manager |

`scan` skips workspaces' member packages and non-registry dependencies
(`file:`, `git`, `workspace:`), and lists what it skipped. It also leaves
out nps itself (`@hort/nps`), so adding it as a devDependency for
`"scan": "nps scan"` scripts doesn't rank the scanner.

## Release comparisons

Named registry installs and checks compare the target with the npm shrinkwrap
or package-lock entry, then the installed package, then the highest lower
stable version. Workspace targets and reinstalls use the stable fallback. To choose a baseline
use `nps diff pkg@1.0.0 pkg@latest`. Use `nps install diff` for the package named diff.
Diff exits 4 when the baseline or comparison is unavailable.

Release risk is independent of health. New or modified install hooks and
external dependency sources flag high risk. Publisher or repository changes,
changed executable mappings, a more than threefold unpacked size increase or
five added runtime dependencies flag medium risk. Changes cover declared
runtime and optional dependencies, not the resolved transitive tree.
Comparisons request registry version history (10 MB limit) and cache successful
results for 24 hours. Use `--no-cache` for a fresh comparison.

Set `policy.blockReleaseRisk` to `"medium"` or `"high"` to block findings at or
above that threshold. Unavailable data stays advisory. Project installs without
names, scan and passthrough commands do not run release comparisons.

### Source comparison

A medium or high manifest finding triggers a source comparison automatically.
Use `nps diff pkg@1.0.0 pkg@1.1.0 --deep` to check a source-only change.
This sends two additional unauthenticated requests to the public npm registry
for standard tarball URLs. Redirects and other registries are refused. Each
archive must match its registry SHA-512 integrity and package identity.
nps reads regular files in memory without extraction or execution. Limits per
archive are 4 MB compressed, 16 MB expanded and 4,000 entries. Unsupported
formats, missing integrity or size limits make analysis unavailable.

The scanner looks for newly introduced patterns per JS, TS or shebang file
and new native binary paths. It can miss changes within an existing capability
and flag comments, file moves or legitimate builds. No flags is not a safety
guarantee. Set `policy.requireDeepAnalysis` to true to require a completed
comparison for each named install or check, including skipped specs. Pair it
with `blockReleaseRisk` to block specific findings. Explicit deep diffs exit 4
when source is unavailable unless blocked by policy (3).

## Policy (CI gate)

By default intel is advisory. Set a policy and violations **block**: exit
code 3, nothing installed, and `-y` does not bypass it.

```bash
nps check left-pad --min-score 70      # fails (3) if health < 70 or unknown
```

Or per project in `nps.config.json`:

```json
{
  "policy": {
    "minScore": 60,
    "blockDeprecated": true,
    "blockVulnerabilities": "high",
    "allowedLicenses": ["MIT", "ISC", "Apache-2.0"],
    "minWeeklyDownloads": 1000,
    "minReleaseAgeHours": 72
  }
}
```

`blockVulnerabilities` takes `low | moderate | high | critical` and blocks
when an advisory at or above that severity exists (advisories with no stated
severity always count). `minReleaseAgeHours` blocks versions published
more recently than that (hijacked releases are usually caught and pulled
within days); an unknown publish time passes, like unknown downloads.
`--min-score` overrides the file. A malformed file
fails open to "no policy", like the manager config below.

### Exit codes

| Code | Meaning |
| ---- | ------- |
| 0 | ok (also: you declined the prompt) |
| 1 | error: bad flags, install failure |
| 3 | blocked by policy |
| 4 | intel unavailable: every lookup failed |

Passthrough commands return the package manager's own exit code.

## Package managers

Install the selected manager on your PATH. nps passes the reviewed exact
version to npm, Bun, pnpm and Yarn using a fixed executable name and separate
arguments without a shell. This can change how a range or tag is saved. The
manager's own overrides and workspace resolution still apply. This does not
verify the installed artifact or pin the whole transitive tree. Dry runs
show the command without starting an installer.

Auto-detected from your directory — lockfiles first
(`pnpm-lock.yaml` → `yarn.lock` → `package-lock.json` → `bun.lock`),
then the `packageManager` field, defaulting to `npm`. Override with `--pm`.

| Manager    | How nps installs                              |
| ---------- | ---------------------------------------------- |
| npm/yarn/pnpm/bun/brew | Their own binaries (argv-only spawn) |

`run`, `test`, `exec`, `remove`, … always pass straight through.

To opt out of a manager per project, add `nps.config.json` next to
`package.json` (every manager is enabled unless listed with
`"enabled": false`):

```json
{
  "packageManagers": {
    "brew": { "enabled": false }
  }
}
```

A disabled manager fails fast with `package manager "brew" is disabled`
before any intel or install — including via `--pm`. Missing, malformed,
or mistyped config fails open to all enabled.

`--dev` is a no-op for `brew`. Health under 40/100, unreachable, or
unparsable prints a warning before the prompt — never blocks.

The nps estimate weighs security 30% (OSV advisories for the exact
version; verified provenance tops it up), popularity 25% (weekly
downloads, log scale), maintenance 25% (Scorecard `Maintained`, else
publish recency) and community 20% (Scorecard overall, else stars).
Unknown parts drop out; under two known parts it stays `n/a`. A critical
advisory caps it at 25, high at 45, deprecation at 40 — popularity never
outweighs a known-bad version.

Use `--registry` or `.npmrc` for private registries. The selected manager
handles install authentication. For npm, configure a host-scoped entry such
as `//registry.example.com/:_authToken=${NPM_TOKEN}` in your user `.npmrc`.
Keep credentials out of command arguments.

For intel, `NPM_TOKEN` is only sent to registries you chose: the npmjs default,
`--registry`, `NPM_CONFIG_REGISTRY`, or hosts in `~/.npmrc`. A registry
that only a project's `.npmrc` names must opt in explicitly with
`//host/:_authToken=${NPM_TOKEN}`, so a cloned repo can't redirect your
token to its own server.

Intel is cached (memory + disk, 24h TTL) so repeat installs return in
single-digit ms with zero network — first run warms the cache. Multiple
packages fetch in parallel with shared dedup. If the network is down, an
expired entry (up to 7 days old) is used and labelled
`(offline: showing cached data)`. Disable with `--no-cache` or
`NPS_NO_CACHE=1`, override the dir with `NPS_CACHE_DIR`, wipe it with
`nps cache-clear`.

## Privacy

Inspecting a public npm package sends its name (and, for advisories, its version) to
the registry (metadata and, for source comparisons, public npm tarballs), `security.snyk.io` (health), `api.osv.dev`
(advisories), `api.npmjs.org` (download counts) and `api.deps.dev`
(Scorecard, provenance, publish date; public npm packages only). nps has no telemetry.

For other registries, nps skips public intelligence services and source
downloads. Dependency counts are marked incomplete when a dependency
would cross registries. The package manager handles installation separately
and follows its own network and authentication settings.

## Troubleshooting

| Symptom | Fix |
| ------- | --- |
| `(nps estimate: snyk unreachable)` | Snyk is down or blocked; the score comes from OSV/downloads/deps.dev instead. Run `nps doctor` |
| `(nps estimate: snyk parse failed)` | Snyk changed its page layout; the estimate stands in. Open an issue |
| `health n/a (snyk unreachable)` | Snyk *and* the free sources had too little data. Install proceeds unless a policy is set; `--min-score` treats unknown as a failure |
| `registry responded 401/403` | Private registry: add `//host/:_authToken=${NPM_TOKEN}` to `.npmrc`, or pass `--registry` |
| Prompt never appears in CI | Not a TTY: pass `-y`, or use `nps check` as a gate |
| `package manager "brew" is disabled` | `nps.config.json` disables it |
| Odd results after a layout change | `nps cache-clear` |
| Anything else | `nps doctor`, then re-run with `--verbose` |

**Platforms:** macOS and Linux (Node ≥22). Windows is not supported yet.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) (setup, tests), [AGENTS.md](AGENTS.md)
(architecture, engine rules, commit policy),
[docs/extending.md](docs/extending.md) (add a manager, source or flag),
[docs/packaging.md](docs/packaging.md) (build, publish, release),
[CHANGELOG.md](CHANGELOG.md), [SECURITY.md](SECURITY.md).
