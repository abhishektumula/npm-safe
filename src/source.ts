import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { boundedBody } from "./body.ts";
import { fetchWithRetry } from "./fetch.ts";
import { DEFAULT_REGISTRY } from "./npmrc.ts";
import type { Release } from "./release.ts";

interface Artifact {
  name: string;
  version: string;
  dist?: { tarball?: string; integrity?: string };
}

// Compare capabilities per file. A match is a review hint, not proof of execution.
const checks: [string, RegExp][] = [
  ["shell execution", /\bchild_process\b|\b(?:execSync|spawnSync)\s*\(/],
  ["dynamic execution", /\beval\s*\(|\bnew\s+Function\s*\(/],
  ["credential path", /\.(?:npmrc|ssh|aws|netrc)\b/],
  ["environment access", /\bprocess\s*\.\s*env\b/],
  ["network access", /\bfetch\s*\(|\bhttps?\.(?:request|get)\s*\(|\bWebSocket\s*\(/],
];

async function capabilities(pkg: Artifact): Promise<Map<string, Set<string>>> {
  const { tarball, integrity } = pkg.dist ?? {};
  const file = pkg.name.split("/").at(-1);
  const expected = `${DEFAULT_REGISTRY}/${pkg.name}/-/${file}-${pkg.version}.tgz`;
  if (tarball !== expected || !integrity?.startsWith("sha512-"))
    throw new Error("unsupported package source");
  const res = await fetchWithRetry(
    tarball,
    { redirect: "error" },
    { timeoutMs: 5000, maxAttempts: 1 },
  );
  const bytes = await boundedBody(res, 4_000_000);
  if (`sha512-${createHash("sha512").update(bytes).digest("base64")}` !== integrity)
    throw new Error("artifact integrity mismatch");
  const archive = gunzipSync(bytes, { maxOutputLength: 16_000_000 });
  const { Header } = await import("tar");
  const files = new Map<string, Set<string>>();
  let count = 0;
  for (let offset = 0; offset < archive.length; ) {
    const header = new Header(archive, offset);
    if (header.nullBlock) {
      if (!files.has("package/package.json") || archive.subarray(offset).some((b) => b !== 0))
        throw new Error("incomplete package");
      return files;
    }
    const { path, size, type } = header;
    count++;
    if (
      !header.cksumValid ||
      !path?.startsWith("package/") ||
      path.split("/").includes("..") ||
      files.has(path) ||
      size === undefined ||
      !Number.isSafeInteger(size) ||
      size < 0 ||
      offset + 512 + size > archive.length ||
      count > 4000
    ) {
      throw new Error("invalid or oversized archive");
    }
    const data = archive.subarray(offset + 512, offset + 512 + size);
    offset += 512 + Math.ceil(size / 512) * 512;
    if (type === "Directory") continue;
    if (type !== "File") throw new Error("unsupported archive entry");
    const hits = new Set<string>();
    files.set(path, hits);
    if (path === "package/package.json") {
      const manifest = JSON.parse(data.toString());
      if (manifest.name !== pkg.name || manifest.version !== pkg.version)
        throw new Error("package identity mismatch");
    }
    if (/\.(?:node|dll|exe|so|dylib)$/i.test(path)) hits.add("native binary");
    if (!/\.[cm]?[jt]sx?$/i.test(path) && data.subarray(0, 2).toString() !== "#!") continue;
    const source = data.toString();
    for (const [label, pattern] of checks) if (pattern.test(source)) hits.add(label);
  }
  throw new Error("truncated archive");
}

export async function compareSources(
  registry: string,
  before: Artifact,
  after: Artifact,
): Promise<Pick<Release, "risk" | "findings"> | null> {
  if (registry !== DEFAULT_REGISTRY) return null;
  try {
    const previous = await capabilities(before);
    const current = await capabilities(after);
    const findings = new Set<string>();
    let high = false;
    for (const [path, hits] of current) {
      for (const hit of hits) {
        if (previous.get(path)?.has(hit)) continue;
        if (hit !== "network access" && hit !== "environment access") high = true;
        if (hits.has("network access") && hits.has("environment access")) high = true;
        if (findings.size < 20) findings.add(`new ${hit} in ${path.slice(8)}`);
      }
    }
    return { risk: high ? "high" : findings.size ? "medium" : "none", findings: [...findings] };
  } catch {
    return null;
  }
}
