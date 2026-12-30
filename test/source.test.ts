import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { Header } from "tar";
import { DEFAULT_REGISTRY } from "../src/npmrc.ts";
import { compareSources } from "../src/source.ts";

const original = globalThis.fetch;
const archives = new Map<string, Buffer>();

afterEach(() => {
  globalThis.fetch = original;
  archives.clear();
});

function artifact(version: string, source: string, identity = version) {
  const name = "demo";
  const chunks: Buffer[] = [];
  const manifest = JSON.stringify({ name, version: identity });
  for (const [path, content] of Object.entries({ "package.json": manifest, "main.js": source })) {
    const block = Buffer.alloc(1024);
    new Header({ path: `package/${path}`, type: "File", size: content.length }).encode(block);
    block.write(content, 512);
    chunks.push(block);
  }
  const bytes = gzipSync(Buffer.concat([...chunks, Buffer.alloc(1024)]));
  const tarball = `${DEFAULT_REGISTRY}/demo/-/demo-${version}.tgz`;
  const integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
  archives.set(tarball, bytes);
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    if (init.redirect !== "error" || init.headers) throw new Error("unexpected fetch options");
    return new Response(new Uint8Array(archives.get(url)!));
  }) as unknown as typeof fetch;
  return { name, version, dist: { tarball, integrity } };
}

test("compares source without executing it and ignores unchanged capabilities", async () => {
  const a = artifact("1.0.0", "throw Error(); process.env.MODE");
  const b = artifact("1.0.1", "throw Error(); process.env.MODE; fetch(url)");
  const result = await compareSources(DEFAULT_REGISTRY, a, b);
  expect(result?.risk).toBe("high");
  expect(result?.findings).toEqual(["new network access in main.js"]);
  expect((await compareSources(DEFAULT_REGISTRY, b, b))?.risk).toBe("none");
  const c = artifact("1.0.2", "fetch(url)");
  const d = artifact("1.0.3", "");
  expect((await compareSources(DEFAULT_REGISTRY, d, c))?.risk).toBe("medium");
});

test("does not follow alternate hosts or trust damaged or mislabelled archives", async () => {
  const a = artifact("1.0.0", "");
  const b = artifact("1.0.1", "", "3.0.0");
  expect(await compareSources(DEFAULT_REGISTRY, a, b)).toBeNull();
  expect(await compareSources("https://private.test", a, a)).toBeNull();
  archives.set(a.dist.tarball, Buffer.from("corrupted"));
  expect(await compareSources(DEFAULT_REGISTRY, a, a)).toBeNull();
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    throw new Error("unexpected request");
  }) as unknown as typeof fetch;
  a.dist.tarball = "https://example.test/demo.tgz";
  expect(await compareSources(DEFAULT_REGISTRY, a, a)).toBeNull();
  expect(calls).toBe(0);
});
