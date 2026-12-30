import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspectOne } from "../src/inspect.ts";
import { run } from "../src/cli.ts";
import { clearIntelCache } from "../src/cache.ts";
import { clearNpmrcCache } from "../src/npmrc.ts";
import { clearPolicyCache } from "../src/policy.ts";
import { boundedBody } from "../src/body.ts";
import { compareManifests, reviewRelease } from "../src/release.ts";

const original = {
  fetch,
  cwd: process.cwd(),
  home: process.env.HOME,
  cache: process.env.NPS_CACHE_DIR,
};
const name = "release-fixture";
const old = { name, version: "1.0.0", scripts: { postinstall: "first" } };
const latest = { name, version: "1.2.0", scripts: { postinstall: "second" } };
const versions = {
  "1.0.0": old,
  "1.1.0": { ...old, version: "1.1.0" },
  "1.2.0-beta.2": { ...old, version: "1.2.0-beta.2" },
  "1.2.0": latest,
};
let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "nps-release-"));
  process.env.HOME = cwd;
  process.env.NPS_CACHE_DIR = cwd;
  process.chdir(cwd);
  clearIntelCache();
  clearNpmrcCache();
  clearPolicyCache();
  globalThis.fetch = (async (url: string) => {
    if (String(url).endsWith(`/${name}`)) return Response.json({ versions });
    if (String(url).includes(`/${name}/`)) return Response.json(latest);
    return new Response("", { status: 404 });
  }) as typeof fetch;
});

afterEach(() => {
  clearIntelCache();
  clearNpmrcCache();
  clearPolicyCache();
  globalThis.fetch = original.fetch;
  process.exitCode = 0;
  process.chdir(original.cwd);
  if (original.home === undefined) delete process.env.HOME;
  else process.env.HOME = original.home;
  if (original.cache === undefined) delete process.env.NPS_CACHE_DIR;
  else process.env.NPS_CACHE_DIR = original.cache;
  rmSync(cwd, { recursive: true, force: true });
});

test("distinguishes new and modified hooks without printing commands", () => {
  const base = { baseline: "previous" as const, from: old.version };
  const result = compareManifests(
    { ...old, dependencies: { gone: "1", same: "2", changed: "1" } },
    {
      ...latest,
      scripts: { ...latest.scripts, install: "sensitive" },
      dependencies: { same: "2", changed: "2" },
      optionalDependencies: { tool: "user/repo" },
    },
    base,
  );
  expect(result.risk).toBe("high");
  expect(result.findings).toEqual([
    "new install script",
    "changed postinstall script",
    "external dependency: tool",
  ]);
  expect(result.dependencies).toEqual({ added: ["tool"], removed: ["gone"], changed: ["changed"] });
  expect(JSON.stringify(result)).not.toContain("sensitive");
  expect(compareManifests(old, old, base).risk).toBe("none");
  expect(compareManifests(old, { ...old, bin: "bin.js" }, base).risk).toBe("medium");
});

test("selects a stable predecessor, installed version, npm lock or explicit baseline", async () => {
  const opts = { cwd, npmLock: true };
  const review = async () => (await reviewRelease(name, latest.version, opts))?.release;
  expect((await review())?.from).toBe("1.1.0");
  expect((await reviewRelease(name, old.version, opts))?.release.risk).toBeNull();
  mkdirSync(join(cwd, "node_modules", name), { recursive: true });
  writeFileSync(join(cwd, "node_modules", name, "package.json"), JSON.stringify(old));
  expect((await review())?.baseline).toBe("installed");
  writeFileSync(
    "package-lock.json",
    JSON.stringify({ packages: { [`node_modules/${name}`]: old } }),
  );
  expect((await review())?.baseline).toBe("locked");
  writeFileSync(
    "package-lock.json",
    JSON.stringify({ packages: { [`node_modules/${name}`]: latest } }),
  );
  expect((await review())?.from).toBe("1.1.0");
  expect(
    (await reviewRelease(name, latest.version, { ...opts, workspace: "app" }))?.release.baseline,
  ).toBe("previous");
  expect(await reviewRelease(name, latest.version, { ...opts, from: "5.0.0" })).toBeNull();
  expect(await reviewRelease("../name", latest.version, opts)).toBeNull();
});

test("limits both declared and streamed bytes", async () => {
  await expect(
    boundedBody(new Response("x", { headers: { "content-length": "20" } }), 5),
  ).rejects.toThrow();
  await expect(boundedBody(new Response("abcdef"), 5)).rejects.toThrow();
});

async function cli(...args: string[]) {
  const lines: string[] = [];
  const { log, error } = console;
  console.log = (line) => lines.push(String(line));
  console.error = () => {};
  try {
    await run([...args, "--no-snyk", "--pm", "bun"]);
    return lines.join("\n");
  } finally {
    console.log = log;
    console.error = error;
  }
}

test("diff is read-only, validates inputs and returns one versioned report", async () => {
  const output = await cli("diff", name, "-y");
  expect(output).toContain("changed postinstall script");
  expect(output).not.toContain("would run");
  expect(await cli("diff", name, "-a")).toContain("changed postinstall script");
  expect(await cli("diff", name, "--json")).not.toContain("second");
  expect(await cli("check", name, name, name)).toContain("high release risk");
  const doc = JSON.parse(await cli("diff", `${name}@1.0.0`, name, "--json"));
  expect(doc.command).toBe("diff");
  expect(doc.packages[0].release.baseline).toBe("explicit");
  expect(doc.packages[0].release.deep).toBe("unavailable");
  expect(doc.packages[0].release.from).toBe("1.0.0");
  await cli("diff", `${name}@1.0.0`, "other");
  expect(process.exitCode).toBe(1);
  await cli("diff", `${name}@3.0.0`, name);
  expect(process.exitCode).toBe(4);
});

test("policy blocks an automatic comparison before install even with -y", async () => {
  writeFileSync("nps.config.json", JSON.stringify({ policy: { blockReleaseRisk: "high" } }));
  const doc = JSON.parse(await cli("add", name, "--json", "-y", "--dry-run"));
  expect(doc.policy.violations[0].rule).toBe("release-risk");
  expect(process.exitCode).toBe(3);
});

test("deep review is explicit on an ordinary release and required by strict policy", async () => {
  const normal = JSON.parse(await cli("diff", `${name}@1.2.0`, name, "--json"));
  expect(normal.packages[0].release.deep).toBeUndefined();
  const strict = JSON.parse(await cli("diff", `${name}@1.2.0`, name, "--deep", "--json"));
  expect(strict.packages[0].release.deep).toBe("unavailable");
  expect(process.exitCode).toBe(4);
  writeFileSync("nps.config.json", JSON.stringify({ policy: { requireDeepAnalysis: true } }));
  clearPolicyCache();
  const doc = JSON.parse(await cli("check", name, "--json", "-y"));
  expect(doc.policy.violations[0].rule).toBe("source-unavailable");
  expect(process.exitCode).toBe(3);
});

for (const scoped of [true, false]) {
  test(`private inspection avoids public services via ${scoped ? ".npmrc" : "--registry"}`, async () => {
    const registry = "https://private.example";
    if (scoped) writeFileSync(".npmrc", `@private:registry=${registry}\n`);
    const urls: string[] = [];
    const pkg = { name: "@private/demo", version: "1.0.0", dependencies: { internal: "1" } };
    globalThis.fetch = (async (url: string) => {
      urls.push(String(url));
      return Response.json({ ...pkg, versions: { "1.0.0": pkg } });
    }) as typeof fetch;
    const report = await inspectOne(pkg.name, {
      cwd,
      registry: scoped ? undefined : registry,
      review: { deep: true },
    });
    expect(report.meta?.version).toBe(pkg.version);
    expect(report.health.skipped).toBe(true);
    expect(report.vulns).toBeNull();
    expect(report.truncated).toBe(scoped);
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.every((url) => new URL(url).origin === registry)).toBe(true);
  });
}
