import { boundedBody } from "./body.ts";
import { compareSources } from "./source.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import semver from "semver";
import { getCache, setCache, META_TTL_MS } from "./cache.ts";
import { fetchWithRetry } from "./fetch.ts";
import { installScriptsOf, MAX_PACKUMENT_BYTES, type FetchMetaOptions } from "./npm.ts";
import { authHeaders, loadNpmrc, registryFor } from "./npmrc.ts";
import { encodePkg, isValidPkgName } from "./spec.ts";

export type Risk = "none" | "medium" | "high";
export interface Release {
  from: string | null;
  baseline: "locked" | "installed" | "previous" | "explicit" | "missing";
  risk: Risk | null;
  deep?: "complete" | "unavailable";
  findings: string[];
  dependencies: { added: string[]; removed: string[]; changed: string[] };
}

interface Manifest {
  name: string;
  version: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  bin?: string | Record<string, string>;
  _npmUser?: { name?: string };
  repository?: string | { url?: string };
  dist?: { unpackedSize?: number; tarball?: string; integrity?: string };
}

type Base = Pick<Release, "from" | "baseline">;
export interface ReviewOptions extends FetchMetaOptions {
  from?: string;
  deep?: boolean;
  npmLock?: boolean;
  workspace?: string | null;
}

function localBase(name: string, opts: ReviewOptions): Base | null {
  if (opts.from) return { from: opts.from, baseline: "explicit" };
  if (!opts.cwd || opts.workspace) return null;
  if (opts.npmLock) {
    for (const file of ["npm-shrinkwrap.json", "package-lock.json"]) {
      try {
        const lock = JSON.parse(readFileSync(join(opts.cwd, file), "utf8"));
        const entry = lock.packages?.[`node_modules/${name}`] ?? lock.dependencies?.[name];
        if (semver.valid(entry?.version) && !entry.link && (!entry.name || entry.name === name))
          return { from: entry.version, baseline: "locked" };
        break;
      } catch {
        // An absent or unreadable lockfile can still have an installed baseline.
      }
    }
  }
  try {
    const file = join(opts.cwd, "node_modules", name, "package.json");
    const pkg = JSON.parse(readFileSync(file, "utf8"));
    if (pkg.name === name && semver.valid(pkg.version))
      return { from: pkg.version, baseline: "installed" };
  } catch {
    // First installation.
  }
  return null;
}

export function compareManifests(before: Manifest, after: Manifest, base: Base): Release {
  const high: string[] = [];
  const medium: string[] = [];
  const oldHooks = installScriptsOf(before);
  for (const hook of installScriptsOf(after)) {
    if (!oldHooks.includes(hook)) high.push(`new ${hook} script`);
    else if (before.scripts?.[hook] !== after.scripts?.[hook]) high.push(`changed ${hook} script`);
  }
  if (after.bin && JSON.stringify(before.bin) !== JSON.stringify(after.bin))
    medium.push("executable mapping changed");
  const publisher = before._npmUser?.name;
  if (publisher && after._npmUser?.name && publisher !== after._npmUser.name)
    medium.push("publisher changed");
  const repo = (m: Manifest) =>
    typeof m.repository === "string" ? m.repository : m.repository?.url;
  if (repo(before) && repo(before) !== repo(after)) medium.push("repository changed or removed");
  const size = before.dist?.unpackedSize;
  if (size && (after.dist?.unpackedSize ?? 0) > size * 3)
    medium.push("unpacked size more than tripled");

  const prev = { ...before.dependencies, ...before.optionalDependencies };
  const next = { ...after.dependencies, ...after.optionalDependencies };
  const added = Object.keys(next).filter((n) => !Object.hasOwn(prev, n));
  const removed = Object.keys(prev).filter((n) => !Object.hasOwn(next, n));
  const changed = Object.keys(next).filter((n) => Object.hasOwn(prev, n) && prev[n] !== next[n]);
  for (const name of [...added, ...changed]) {
    const spec = next[name]!;
    if (/[:/]/.test(spec) && !spec.startsWith("npm:")) high.push(`external dependency: ${name}`);
  }
  if (added.length >= 5) medium.push(`${added.length} new dependencies`);
  return {
    ...base,
    risk: high.length ? "high" : medium.length ? "medium" : "none",
    findings: [...high, ...medium],
    dependencies: { added, removed, changed },
  };
}

interface Review {
  release: Release;
  publishedAt: string | null;
}

export async function reviewRelease(
  name: string,
  version: string,
  opts: ReviewOptions,
): Promise<Review | null> {
  if (!isValidPkgName(name) || !semver.valid(version)) return null;
  const cfg = loadNpmrc(opts.cwd ?? process.cwd());
  const registry = registryFor(name, cfg, opts.registry);
  const candidate = localBase(name, opts);
  // A reinstall should still show how this version differs from its predecessor.
  const local = candidate?.from === version && !opts.from ? null : candidate;
  const key = JSON.stringify(["release-v2", registry, name, version, local, !!opts.deep]);
  const cached = getCache<Review>(key);
  if (cached) return cached;
  try {
    const response = await fetchWithRetry(
      `${registry}/${encodePkg(name)}`,
      { headers: { Accept: "application/json", ...authHeaders(registry, cfg, opts.registry) } },
      { timeoutMs: 4000, maxAttempts: 1 },
    );
    const body = await boundedBody(response, MAX_PACKUMENT_BYTES);
    const pack = JSON.parse(body.toString()) as {
      versions: Record<string, Manifest>;
      time?: Record<string, string>;
    };
    const after = pack.versions[version];
    if (after?.name !== name || after.version !== version) return null;
    const time = pack.time?.[version];
    const publishedAt = time && Number.isFinite(Date.parse(time)) ? time : null;
    const base: Base = local ?? {
      from: semver.maxSatisfying(Object.keys(pack.versions), `<${version}`),
      baseline: "previous",
    };
    if (!base.from) {
      return {
        publishedAt,
        release: {
          from: null,
          baseline: "missing",
          risk: null,
          findings: [],
          dependencies: { added: [], removed: [], changed: [] },
        },
      };
    }
    const before = pack.versions[base.from];
    if (before?.name !== name || before.version !== base.from) return null;
    const release = compareManifests(before, after, base);
    if (opts.deep || release.risk !== "none") {
      const delta = await compareSources(registry, before, after);
      if (!delta) return { release: { ...release, deep: "unavailable" }, publishedAt };
      release.deep = "complete";
      release.findings.unshift(...delta.findings);
      if (delta.risk === "high" || release.risk === "none") release.risk = delta.risk;
    }
    const result = { release, publishedAt };
    setCache(key, result, META_TTL_MS);
    return result;
  } catch {
    return null;
  }
}
