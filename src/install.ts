// All package managers share one argv-only spawn boundary.
import semver from "semver";
import { splitSpec, isValidPkgName } from "./spec.ts";
import { spawn } from "node:child_process";
import { readFileSync, readdirSync, type Dirent } from "node:fs";
import { join } from "node:path";

import { ALL_PMS } from "./pm.ts";
import type { InstallRequest, InstallResult } from "./types.ts";

export class InstallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InstallError";
  }
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * PM-native save flags appended for binary installers (which never see the
 * wrapper's canonical -D/-P/-O tokens — pnpm's -P means --save-prod, so the
 * long forms are re-emitted to avoid cross-PM misreads).
 */
export function binarySaveFlags(
  pm: string,
  o: { dev: boolean; peer: boolean; optional: boolean },
): string[] {
  const flags: string[] = [];
  if (pm === "pnpm" || pm === "npm") {
    if (o.peer) flags.push("--save-peer");
    if (o.optional && !(pm === "npm" && o.peer)) flags.push("--save-optional");
  } else if (pm === "bun" || pm === "yarn") {
    if (o.peer) flags.push("--peer");
    if (o.optional) flags.push("--optional");
  }
  return flags;
}

function readJsonFile(path: string): Record<string, any> | null {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, any>;
  } catch {
    return null;
  }
}

/**
 * Validate `-w/--workspace <name>` against the root package.json workspaces
 * and return the matched workspace *package name* (npm matches by name or
 * by directory, so both spellings work). Only single-level `*` globs are
 * expanded; exotic patterns can't be validated locally, so the name is
 * handed to npm untouched (it warns on unknown filters instead of
 * silently installing nowhere).
 */
export function resolveNpmWorkspace(cwd: string, name: string): string {
  const pkg = readJsonFile(join(cwd, "package.json"));
  const raw = pkg?.workspaces;
  const patterns: unknown[] = Array.isArray(raw)
    ? raw
    : Array.isArray(raw?.packages)
      ? raw.packages
      : [];
  if (patterns.length === 0) {
    throw new InstallError(`--workspace "${name}": no workspaces defined under ${cwd}`);
  }
  const found = new Map<string, string>(); // package name -> workspace dir
  let expandable = false;
  for (const pattern of patterns) {
    if (typeof pattern !== "string" || pattern.startsWith("!")) continue;
    const star = pattern.indexOf("*");
    if (star === -1) {
      const sub = readJsonFile(join(cwd, pattern, "package.json"));
      if (sub && typeof sub.name === "string") {
        found.set(sub.name, pattern);
        expandable = true;
      }
      continue;
    }
    const prefix = pattern.slice(0, star);
    const suffix = pattern.slice(star + 1);
    if (suffix.includes("*") || !/^\/?$/.test(suffix)) continue;
    expandable = true;
    let entries: Dirent[] = [];
    try {
      entries = readdirSync(join(cwd, prefix), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const dir = `${prefix}${e.name}`;
      const sub = readJsonFile(join(cwd, dir, "package.json"));
      if (sub && typeof sub.name === "string") found.set(sub.name, dir);
    }
  }
  for (const [wsName, dir] of found) {
    if (name === wsName || name === dir) return wsName;
  }
  if (!expandable || found.size === 0) return name;
  const available = [...found.keys()].sort().join(", ");
  throw new InstallError(`--workspace "${name}": no such workspace (available: ${available})`);
}

/** Human-readable engine label for status lines. */
export function engineFor(pm: string): string {
  switch (pm) {
    case "npm":
      return "npm binary";
    case "yarn":
      return "yarn binary (no programmatic API)";
    case "pnpm":
      return "pnpm binary (no programmatic API)";
    case "bun":
      return "bun binary (no programmatic API)";
    case "brew":
      return "brew binary (no programmatic API)";
    default:
      return `${pm} binary`;
  }
}

export async function performInstall(pm: string, req: InstallRequest): Promise<InstallResult> {
  if (!(ALL_PMS as readonly string[]).includes(pm))
    throw new InstallError(`unsupported package manager: ${pm}`);
  if (req.dev && (req.peer || req.optional))
    throw new InstallError("cannot combine --dev with --peer or --optional");
  if (pm !== "brew" && req.reviewed?.size) {
    const packages = req.packages.map((query) => {
      const version = req.reviewed?.get(query);
      if (version === undefined) return query;
      const { name } = splitSpec(query);
      if (
        !isValidPkgName(name) ||
        typeof version !== "string" ||
        !semver.valid(version) ||
        !/^\d/.test(version) ||
        /\s/.test(version)
      ) {
        throw new InstallError("Cannot verify the inspected package version");
      }
      return `${name}@${version}`;
    });
    req = { ...req, packages };
  }
  if (pm === "npm") return installWithNpm(req);
  return req.packages.length ? installWithBinary(pm, req) : projectInstallWithBinary(pm, req);
}

// Preserve npm's local-only flag policy. Put specs after -- so a spec cannot
// turn into an option. Credentials stay in npm's own config, never argv.
export function npmInstallFlag(arg: string): boolean {
  return arg === "--save-exact" || arg === "-E" || arg === "--ignore-scripts";
}

async function installWithNpm(req: InstallRequest): Promise<InstallResult> {
  const workspace = req.workspace
    ? [`--workspace=${resolveNpmWorkspace(req.cwd, req.workspace)}`]
    : [];
  const registry = req.registry ? [`--registry=${req.registry}`] : [];
  const args = ["install", ...workspace, ...registry];
  if (req.packages.length) {
    if (req.dev) args.push("--save-dev");
    args.push(...binarySaveFlags("npm", req));
  }
  args.push(...req.extraArgs.filter(npmInstallFlag));
  if (req.packages.length) args.push("--", ...req.packages);
  const steps = [args];
  // npm rejects --save-peer together with --save-optional. Mark the
  // installed peers optional in the selected manifest, then sync its lock.
  if (req.peer && req.optional && req.packages.length) {
    const edits = req.packages.map((spec) => {
      const { name } = splitSpec(spec);
      if (!isValidPkgName(name) || ["__proto__", "constructor", "prototype"].includes(name))
        throw new InstallError("npm optional peers need a named package spec");
      return `peerDependenciesMeta[${name}].optional=true`;
    });
    steps.push(["pkg", "set", "--json", ...workspace, ...edits]);
    steps.push(["install", "--package-lock-only", "--ignore-scripts", ...workspace, ...registry]);
  }
  const target = req.packages.length ? req.packages.join(", ") : "project dependencies";
  if (req.dryRun) {
    const plan = steps.map((step) => `npm ${step.join(" ")}`).join("; ");
    return { ok: true, message: `dry-run: would install ${target} (${plan}) — nothing executed` };
  }
  for (const [index, step] of steps.entries()) {
    const code = await spawnPm("npm", step, req.cwd, {}, req.json);
    if (code !== 0)
      throw new InstallError(
        index === 0
          ? `npm exited with code ${code}`
          : `npm installed peers but failed to update ${index === 1 ? "optional metadata" : "the lockfile"} (exit ${code})`,
      );
  }
  return { ok: true, message: `installed ${target} via npm` };
}

// --- binary: project install -------------------------------------------------

const BINARY_PROJECT_INSTALL_ARGS: Record<string, string[]> = {
  yarn: ["install"],
  bun: ["install"],
  pnpm: ["install"],
  brew: ["install"],
};

async function projectInstallWithBinary(pm: string, req: InstallRequest): Promise<InstallResult> {
  const baseArgs = BINARY_PROJECT_INSTALL_ARGS[pm];
  if (!baseArgs) throw new InstallError(`unsupported package manager: ${pm}`);
  // `yarn install` always covers the whole project — silently ignoring
  // --workspace would do the wrong thing, so fail with the way out.
  if (pm === "yarn" && req.workspace) {
    throw new InstallError(
      `--workspace "${req.workspace}": yarn cannot filter a project install — omit it or run inside the workspace`,
    );
  }
  const wsSuffix = req.workspace ? ` (workspace: ${req.workspace})` : "";
  const registryArgs =
    req.registry && (pm === "pnpm" || pm === "bun") ? ["--registry", req.registry] : [];
  const args = [
    ...baseArgs,
    ...binaryWorkspaceFlags(pm, req.workspace),
    ...registryArgs,
    ...yarnExtraArgs(pm, req.extraArgs),
  ];
  if (req.dryRun) {
    return {
      ok: true,
      message: `dry-run: would run \`${pm} ${args.join(" ")}\` — nothing executed`,
    };
  }
  const code = await spawnPm(pm, args, req.cwd, binaryRegistryEnv(pm, req.registry), req.json);
  if (code !== 0) throw new InstallError(`${pm} exited with code ${code}`);
  return { ok: true, message: `installed project dependencies via ${pm}${wsSuffix}` };
}

const BINARY_INSTALL_ARGS: Record<string, { normal: string[]; dev: string[] }> = {
  bun: { normal: ["add"], dev: ["add", "--dev"] },
  pnpm: { normal: ["add"], dev: ["add", "--save-dev"] },
  brew: { normal: ["install"], dev: ["install"] },
  yarn: { normal: ["add"], dev: ["add", "--dev"] },
};

/**
 * Workspace targeting for binary installers: pnpm/bun speak `--filter`
 * natively, so the wrapper's `-w/--workspace` is translated (same flag,
 * same target on every manager).
 */
function binaryWorkspaceFlags(pm: string, workspace: string | null): string[] {
  if (!workspace || (pm !== "pnpm" && pm !== "bun")) return [];
  return ["--filter", workspace];
}

/**
 * `--registry` for binaries without a flag: yarn reads it from the
 * environment (berry: YARN_NPM_REGISTRY_SERVER, classic: npm_config_registry),
 * so the override still wins over .yarnrc without touching project files.
 */
function binaryRegistryEnv(pm: string, registry: string | null | undefined): NodeJS.ProcessEnv {
  if (!registry || pm !== "yarn") return {};
  return { YARN_NPM_REGISTRY_SERVER: registry, npm_config_registry: registry };
}

/** yarn spells exact pinning --exact; the wrapper accepts npm's --save-exact. */
function yarnExtraArgs(pm: string, extraArgs: string[]): string[] {
  return pm === "yarn" ? extraArgs.map((a) => (a === "--save-exact" ? "--exact" : a)) : extraArgs;
}

async function installWithBinary(pm: string, req: InstallRequest): Promise<InstallResult> {
  const entry = BINARY_INSTALL_ARGS[pm];
  if (!entry) throw new InstallError(`unsupported package manager: ${pm}`);

  const wsSuffix = req.workspace ? ` (workspace: ${req.workspace})` : "";
  // --registry is native to the pnpm/bun CLIs; yarn gets it via env.
  const registryArgs =
    req.registry && (pm === "pnpm" || pm === "bun") ? ["--registry", req.registry] : [];
  // yarn targets a workspace with `yarn workspace <name> add …`.
  const yarnWorkspace = pm === "yarn" && req.workspace ? ["workspace", req.workspace] : [];
  const args = [
    ...yarnWorkspace,
    ...(req.dev ? entry.dev : entry.normal),
    ...binarySaveFlags(pm, req),
    ...req.packages,
    ...binaryWorkspaceFlags(pm, req.workspace),
    ...registryArgs,
    ...yarnExtraArgs(pm, req.extraArgs),
  ];
  if (req.dryRun) {
    return {
      ok: true,
      message: `dry-run: would run \`${pm} ${args.join(" ")}\` — nothing executed`,
    };
  }
  const code = await spawnPm(pm, args, req.cwd, binaryRegistryEnv(pm, req.registry), req.json);
  if (code !== 0) throw new InstallError(`${pm} exited with code ${code}`);
  return { ok: true, message: `installed ${req.packages.join(", ")} via ${pm}${wsSuffix}` };
}

// --- passthrough: run / test / exec / remove / … ---------------------------
// These are CLI surface with no library equivalent in any manager —
// spawned deliberately, argv only.

export async function performPassthrough(
  pm: string,
  args: string[],
  cwd: string,
  dryRun: boolean,
): Promise<number> {
  if (!(ALL_PMS as readonly string[]).includes(pm)) {
    throw new InstallError(`unsupported package manager: ${pm}`);
  }
  if (dryRun) {
    console.log(`  ◌ dry-run: would run \`${pm} ${args.join(" ")}\` — nothing executed`);
    return 0;
  }
  return spawnPm(pm, args, cwd);
}

function spawnPm(
  pm: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv = {},
  json = false,
): Promise<number> {
  // Async spawn (not spawnSync): the event loop must keep turning so the
  // dots spinner in cli.ts animates while the child runs. stdio stays
  // inherited, so the child's own progress still paints as before.
  return new Promise((resolve, reject) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(pm, args, {
        stdio: json ? ["inherit", 2, "inherit"] : "inherit",
        shell: false,
        cwd,
        env: { ...process.env, ...env },
      });
    } catch (err) {
      reject(new InstallError(`failed to start \`${pm}\` (cwd: ${cwd}): ${errMsg(err)}`));
      return;
    }
    child.on("error", (err) => {
      // ENOENT means "binary missing" or "cwd missing" interchangeably —
      // include both so the cause is diagnosable instead of a bare code.
      reject(new InstallError(`failed to start \`${pm}\` (cwd: ${cwd}): ${errMsg(err)}`));
    });
    child.on("close", (code) => {
      resolve(code ?? 1);
    });
  });
}
