// Server provisioning for the Bynk LSP.
//
// Resolution order, most explicit first:
//   1. `bynk.executablePath` setting (absolute path the user pinned)
//   2. `bynk-lsp` on PATH (a dev/global install), or the pre-v0.510 name
//      `bynkc-lsp` when there is no `bynk-lsp`
//   3. a previously-downloaded binary cached in the extension's global storage
//   4. download-on-activate: fetch the matching per-platform `bynk-lsp` from
//      this version's GitHub Release, verify it against the release's
//      SHA256SUMS, cache it, and use it.
//
// The download fetches the single binary (`bynk-lsp-<target>[.exe]`), not an
// archive, so the extension needs no tar/zip handling: just fetch + verify +
// chmod. A release that publishes it gzipped as well (`….gz`, about a third of
// the size) is fetched that way; an older one as it is.
//
// The same mechanism provisions the rest of the toolchain, the `bynk` driver,
// so a user needs no `cargo install` to check, test, run and deploy. Since bynk
// v0.510.34 the driver compiles in-process, so there is no separate `bynkc` to
// fetch. `bynk` lands beside the server in one versioned directory and is
// resolved the way the server is — `bynk.bynkPath`, then PATH, then that
// managed copy.

import * as path from "node:path";
import * as fs from "node:fs";
import * as cp from "node:child_process";
import * as crypto from "node:crypto";
import * as util from "node:util";
import * as zlib from "node:zlib";

import * as vscode from "vscode";

export type ResolvedServer = {
  path: string;
  source: "setting" | "path" | "cached" | "downloaded";
};

/** The compiler/server version this extension build targets, e.g. `v0.23.0`.
 *  Declared in package.json as `bynkServerVersion` so it is visible to users
 *  and bumped alongside a server release. */
export function serverVersion(context: vscode.ExtensionContext): string {
  const v = context.extension.packageJSON.bynkServerVersion as
    | string
    | undefined;
  if (!v) {
    throw new Error(
      "vscode-bynk is misconfigured: package.json is missing `bynkServerVersion`.",
    );
  }
  return v;
}

/** The repository whose GitHub Releases provision the server and toolchain:
 *  the compiler's, not this extension's. It used to be read from package.json's
 *  `repository.url`, which is only right while the extension lives in the
 *  compiler's repository. */
export const COMPILER_REPO = "bynk-lang/bynk";

/** Map the host to the Rust target triple used by the release assets, or
 *  undefined when no prebuilt server is published for this platform. */
export function targetTriple(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string | undefined {
  switch (`${platform}-${arch}`) {
    case "win32-x64":
      return "x86_64-pc-windows-msvc";
    case "darwin-arm64":
      return "aarch64-apple-darwin";
    case "darwin-x64":
      return "x86_64-apple-darwin";
    case "linux-x64":
      return "x86_64-unknown-linux-gnu";
    case "linux-arm64":
      return "aarch64-unknown-linux-gnu";
    default:
      return undefined;
  }
}

/** The version a resolved server is judged against: the pin
 *  (`bynkServerVersion`), the `bynk` release this extension build was made and
 *  tested against, wherever the server came from (download, cache, `PATH` or
 *  the `bynk.executablePath` setting).
 *
 *  Before the extension had its own release line this was the extension's own
 *  version for a server the user supplies (#1673), since the two were built
 *  from one tree. They no longer share a version: an extension-only release
 *  is a patch of its own (`0.639.3` against `bynk` v0.639.1), so holding a
 *  server to the extension's version called every matching server "older". */
export function expectedServerVersion(pin: string): string {
  return pin.replace(/^v/, "");
}

/** The oldest server this extension works against (`bynkServerMinVersion`):
 *  older ones lack requests the extension calls. Moved by hand, unlike the pin. */
export function serverMinVersion(context: vscode.ExtensionContext): string {
  const v = context.extension.packageJSON.bynkServerMinVersion as
    | string
    | undefined;
  if (!v) {
    throw new Error(
      "vscode-bynk is misconfigured: package.json is missing `bynkServerMinVersion`.",
    );
  }
  return v;
}

/** Whether `reported` (a server's `--version` output) is older than `min`.
 *  False when either cannot be read: an unreadable version is not evidence of
 *  an incompatible server. */
export function isBelowMinVersion(reported: string, min: string): boolean {
  const r = parseVersion(reported);
  const m = parseVersion(min);
  return !!r && !!m && compareVersions(r, m) < 0;
}

/** What to tell the user about a server older than the minimum, by where it
 *  came from. A `PATH` server wins over a download on every reload
 *  (`resolveExistingServer`), so offering a download there would only hold for
 *  one session: name the binary to update instead. */
export function tooOldServerPrompt(
  source: ResolvedServer["source"],
  serverPath: string,
  reported: string,
  min: string,
): { message: string; action?: "Open Settings" | "Download Matching Server" } {
  const head = `Bynk: this extension needs a newer bynk. The language server is "${reported}" (${source}); ${min} or later is required, so it will not work properly until you update.`;
  switch (source) {
    case "setting":
      return { message: `${head} Update the server \`bynk.executablePath\` points to, or point the setting at a newer one.`, action: "Open Settings" };
    case "path":
      return { message: `${head} Update or remove that \`${path.basename(serverPath)}\` (${serverPath}); it takes precedence over a downloaded one.` };
    default:
      return { message: `${head} Download the matching server to update it.`, action: "Download Matching Server" };
  }
}

/** How a server's `--version` output compares with the version expected
 *  ({@link expectedServerVersion}). Parsed versions are compared, so
 *  `0.639.10` is not taken for `0.639.1`. Only when one side does not parse
 *  does it fall back to finding the expected text in the output: `match` if
 *  found, otherwise `unknown`. */
export function classifyServerVersion(
  reported: string,
  expected: string,
): "match" | "older" | "newer" | "unknown" {
  const r = parseVersion(reported);
  const e = parseVersion(expected);
  if (!r || !e) return reported.includes(expected) ? "match" : "unknown";
  const c = compareVersions(r, e);
  return c === 0 ? "match" : c < 0 ? "older" : "newer";
}

/** What to tell the user about a server older than the version expected, by
 *  where it came from. As in {@link tooOldServerPrompt}, a `PATH` server wins
 *  over a download on every reload (`resolveExistingServer`), so a download
 *  would last one session: name the binary to update instead. */
export function staleServerPrompt(
  source: ResolvedServer["source"],
  serverPath: string,
  reported: string,
  expected: string,
): { message: string; action?: "Open Settings" | "Download Matching Server" } {
  const tail = "It may flag valid syntax as errors.";
  switch (source) {
    case "setting":
      return {
        message: `Bynk: the language server pinned by \`bynk.executablePath\` is "${reported}", older than the ${expected} this extension expects. ${tail}`,
        action: "Open Settings",
      };
    case "path":
      return {
        message: `Bynk: language server is "${reported}" (path), older than the ${expected} this extension expects. ${tail} Update or remove that \`${path.basename(serverPath)}\` (${serverPath}); it takes precedence over a downloaded one.`,
      };
    default:
      return {
        message: `Bynk: language server is "${reported}" (${source}), older than the ${expected} this extension expects. ${tail}`,
        action: "Download Matching Server",
      };
  }
}

/** A binary the extension can provision from a release. */
export type Tool = "bynk-lsp" | "bynk";

/** The language server's binary. bynk v0.510 renamed it from `bynkc-lsp`
 *  (bynk-lang/bynk#2946), and that release still ships a `bynkc-lsp` copy as
 *  well. The pin is v0.510.2 or later, so the download always uses the new
 *  name. The old name is still looked for on PATH and in the cache. */
export const SERVER = "bynk-lsp" satisfies Tool;
/** The server's name before v0.510: an older install on PATH, or a cache filled
 *  by an extension version from before the rename. */
export const LEGACY_SERVER = "bynkc-lsp";

/** The toolchain the extension manages beside the server: the `bynk` driver,
 *  which compiles in-process since v0.510.34 (bynk-lang/bynk#2998), so no
 *  `bynkc` is fetched. */
export const TOOLCHAIN: readonly Tool[] = ["bynk"];

/** The release asset basename for the raw `tool` binary on `target`. */
export function toolAssetName(tool: Tool, target: string): string {
  const exe = target.includes("windows") ? ".exe" : "";
  return `${tool}-${target}${exe}`;
}

/** The release asset basename for the raw server binary on `target`. */
export function serverAssetName(target: string): string {
  return toolAssetName(SERVER, target);
}

export function cachedToolPath(
  context: vscode.ExtensionContext,
  version: string,
  target: string,
  tool: Tool,
): string {
  const exe = target.includes("windows") ? ".exe" : "";
  return path.join(
    context.globalStorageUri.fsPath,
    "server",
    version,
    `${tool}${exe}`,
  );
}

/** The cached server for `version`, under its current name or, from an
 *  extension version before the rename, its old one. */
function cachedServerPath(
  context: vscode.ExtensionContext,
  version: string,
  target: string,
): string | undefined {
  const current = cachedToolPath(context, version, target, SERVER);
  if (fs.existsSync(current)) return current;
  const legacy = path.join(path.dirname(current), path.basename(current).replace(SERVER, LEGACY_SERVER));
  return fs.existsSync(legacy) ? legacy : undefined;
}

function findOnPath(bin: string): string | undefined {
  const PATH = process.env.PATH ?? "";
  const sep = process.platform === "win32" ? ";" : ":";
  for (const dir of PATH.split(sep)) {
    if (!dir) continue;
    const candidate = path.join(dir, bin);
    if (fs.existsSync(candidate)) return candidate;
    if (process.platform === "win32" && fs.existsSync(candidate + ".exe")) {
      return candidate + ".exe";
    }
  }
  return undefined;
}

/** Resolve a server without downloading. Returns undefined if only a download
 *  would satisfy it (the caller decides whether to fetch). */
export function resolveExistingServer(
  context: vscode.ExtensionContext,
): ResolvedServer | undefined {
  const configured = vscode.workspace
    .getConfiguration("bynk")
    .get<string>("executablePath", "")
    .trim();
  if (configured) {
    // An explicit setting is honoured as-is: absolute path, or a name on PATH.
    if (path.isAbsolute(configured) && fs.existsSync(configured)) {
      return { path: configured, source: "setting" };
    }
    const onPath = findOnPath(configured);
    if (onPath) return { path: onPath, source: "setting" };
    // Configured but missing — surface that rather than silently downloading.
    return undefined;
  }

  const onPath = findOnPath(SERVER) ?? findOnPath(LEGACY_SERVER);
  if (onPath) return { path: onPath, source: "path" };

  const target = targetTriple();
  if (target) {
    const cached = cachedServerPath(context, serverVersion(context), target);
    if (cached) return { path: cached, source: "cached" };
  }
  return undefined;
}

/** Parse a SHA256SUMS file (`<hex>  <basename>` per line) for `basename`. */
export function expectedSha(sumsText: string, basename: string): string | undefined {
  for (const line of sumsText.split(/\r?\n/)) {
    const m = line.trim().match(/^([0-9a-f]{64})\s+\*?(.+)$/i);
    if (m && path.basename(m[2]) === basename) return m[1].toLowerCase();
  }
  return undefined;
}

/** The checksum SHA256SUMS lists for `asset`; throws when it lists none. */
function requireSha(sums: string, asset: string): string {
  const want = expectedSha(sums, asset);
  if (!want) throw new Error(`SHA256SUMS has no entry for ${asset}`);
  return want;
}

/** Throws unless `bytes` are what SHA256SUMS lists for `asset`. */
function verifySha(sums: string, asset: string, bytes: Buffer): void {
  const want = requireSha(sums, asset);
  const got = crypto.createHash("sha256").update(bytes).digest("hex");
  if (got !== want) throw new Error(`checksum mismatch for ${asset}: expected ${want}, got ${got}`);
}

const gunzip = util.promisify(zlib.gunzip) as (bytes: Buffer) => Promise<Buffer>;

/** A download is abandoned when no bytes arrive for this long: a slow but
 *  healthy transfer keeps resetting it, a stalled one doesn't. */
const STALL_TIMEOUT_MS = 60_000;

/** Thrown when the user (or a superseding start) cancels a download. */
export class DownloadCancelled extends Error {
  constructor() {
    super("download cancelled");
  }
}

async function fetchBuffer(url: string, cancel?: AbortSignal): Promise<Buffer> {
  const abort = new AbortController();
  let stalled = false;
  let timer: NodeJS.Timeout | undefined;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      stalled = true;
      abort.abort();
    }, STALL_TIMEOUT_MS);
  };
  const onCancel = () => abort.abort();
  if (cancel?.aborted) throw new DownloadCancelled();
  cancel?.addEventListener("abort", onCancel);
  arm();
  try {
    const res = await fetch(url, { redirect: "follow", signal: abort.signal });
    if (!res.ok) {
      throw new Error(`GET ${url} → ${res.status} ${res.statusText}`);
    }
    const chunks: Uint8Array[] = [];
    if (res.body) {
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        chunks.push(chunk);
        arm();
      }
    }
    return Buffer.concat(chunks);
  } catch (e) {
    if (cancel?.aborted) throw new DownloadCancelled();
    if (stalled) throw new Error(`GET ${url} stalled: no data for ${STALL_TIMEOUT_MS / 1000}s`);
    throw e;
  } finally {
    clearTimeout(timer);
    cancel?.removeEventListener("abort", onCancel);
  }
}

/** Download, verify and cache `tools` for this platform and the extension's
 *  pinned release, returning each one's path. Throws on any failure
 *  (unsupported platform, network, a release without the asset, checksum
 *  mismatch); nothing is cached for a tool unless all of them verified. */
async function downloadTools(
  context: vscode.ExtensionContext,
  output: vscode.OutputChannel,
  tools: readonly Tool[],
  what: string,
  cancel?: AbortSignal,
): Promise<Map<Tool, string>> {
  const target = targetTriple();
  if (!target) {
    throw new Error(
      `No prebuilt Bynk binaries for ${process.platform}/${process.arch}. ` +
        "Build them (`cargo build --release -p bynk -p bynk-lsp`) and set " +
        "`bynk.executablePath` / `bynk.bynkPath`.",
    );
  }
  const version = serverVersion(context);
  const base = `https://github.com/${COMPILER_REPO}/releases/download/${version}`;
  const log = tools.includes(SERVER) ? "[server]" : "[toolchain]";

  return vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: `Bynk: downloading ${what} ${version} (${target})`,
      cancellable: true,
    },
    async (_progress, token) => {
      const abort = new AbortController();
      const sub = token?.onCancellationRequested(() => abort.abort());
      const onCancel = () => abort.abort();
      if (cancel?.aborted) abort.abort();
      cancel?.addEventListener("abort", onCancel);
      const signal = abort.signal;
      try {
        output.appendLine(`${log} fetching ${base}/SHA256SUMS`);
        const sums = (await fetchBuffer(`${base}/SHA256SUMS`, signal)).toString("utf8");

        const verified: [Tool, Buffer][] = [];
        for (const tool of tools) {
          const asset = toolAssetName(tool, target);
          const packed = `${asset}.gz`;
          const fetched = expectedSha(sums, packed) ? packed : asset;
          // The plain binary is checked as well as the file it came in, so both must be listed.
          requireSha(sums, asset);
          output.appendLine(`${log} fetching ${base}/${fetched}`);
          const bytes = await fetchBuffer(`${base}/${fetched}`, signal);
          verifySha(sums, fetched, bytes);
          let bin = bytes;
          if (fetched === packed) {
            bin = await gunzip(bytes);
            verifySha(sums, asset, bin);
          }
          verified.push([tool, bin]);
        }

        const paths = new Map<Tool, string>();
        for (const [tool, bin] of verified) {
          const dest = cachedToolPath(context, version, target, tool);
          await fs.promises.mkdir(path.dirname(dest), { recursive: true });
          // Write-then-rename so a crash mid-write can't poison the cache with a
          // truncated binary (the resolvers trust an existing file).
          const tmp = `${dest}.tmp-${process.pid}-${crypto.randomUUID()}`;
          await fs.promises.writeFile(tmp, bin, { mode: 0o755 });
          await fs.promises.rename(tmp, dest);
          output.appendLine(`${log} cached at ${dest}`);
          paths.set(tool, dest);
        }
        return paths;
      } finally {
        sub?.dispose();
        cancel?.removeEventListener("abort", onCancel);
      }
    },
  );
}

/** Download, verify, cache, and return the path to the server binary for this
 *  platform and the extension's pinned server version. Throws on any failure
 *  (unsupported platform, network, checksum mismatch). */
export async function downloadServer(
  context: vscode.ExtensionContext,
  output: vscode.OutputChannel,
  cancel?: AbortSignal,
): Promise<string> {
  const paths = await downloadTools(context, output, [SERVER], "language server", cancel);
  return paths.get(SERVER)!;
}

/** Download, verify and cache the `bynk` driver beside the server, returning
 *  its path. Throws like {@link downloadServer}; a
 *  release cut before these were published has no such asset and fails with the
 *  missing-entry error. */
export async function downloadToolchain(
  context: vscode.ExtensionContext,
  output: vscode.OutputChannel,
): Promise<string> {
  const paths = await downloadTools(context, output, TOOLCHAIN, "Bynk toolchain");
  return paths.get("bynk")!;
}

/** Where the extension caches a downloaded toolchain, when the `bynk` driver
 *  is present. */
export function cachedToolchain(
  context: vscode.ExtensionContext,
): { dir: string; bynk: string } | undefined {
  const target = targetTriple();
  if (!target) return undefined;
  const version = serverVersion(context);
  const bynk = cachedToolPath(context, version, target, "bynk");
  if (!fs.existsSync(bynk)) return undefined;
  return { dir: path.dirname(bynk), bynk };
}

/** Whether `bynk` is reachable already, without the managed copy: the
 *  `bynk.bynkPath` setting (as given), or `bynk` on PATH. */
export function userSuppliedBynk(): boolean {
  const configured = vscode.workspace
    .getConfiguration("bynk")
    .get<string>("bynkPath", "")
    .trim();
  return configured !== "" || findOnPath("bynk") !== undefined;
}

/** The server's `--version` string, or undefined if it can't be run. */
export function readServerVersion(serverPath: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    cp.execFile(serverPath, ["--version"], { timeout: 2000 }, (err, stdout) =>
      resolve(err ? undefined : stdout.trim()),
    );
  });
}

/** Pull a bare `MAJOR.MINOR.PATCH` out of a version string, tolerating a
 *  leading name and/or `v` (`"bynk-lsp 0.129.0"`, `"v0.132.1"`,
 *  `"0.132.1"`). Undefined if no such pattern is present.
 *
 * Deliberately not an unanchored `/(\d+)\.(\d+)\.(\d+)/` match: `s` is the
 * stdout of an external `bynk-lsp --version` process (untrusted input), and
 * that shape backtracks polynomially on adversarial input (CodeQL
 * js/polynomial-redos) — the same hazard the old `repoSlug` avoided. Splitting
 * on a lone `\d+` has no such ambiguity (a digit run matches only one way),
 * so scanning the alternating non-digit/digit parts it produces stays linear. */
export function parseVersion(
  s: string,
): [number, number, number] | undefined {
  const parts = s.split(/(\d+)/);
  for (let i = 1; i + 4 < parts.length; i += 2) {
    if (parts[i + 1] === "." && parts[i + 3] === ".") {
      return [Number(parts[i]), Number(parts[i + 2]), Number(parts[i + 4])];
    }
  }
  return undefined;
}

/** -1 / 0 / 1 as `a` is older / equal / newer than `b`. */
export function compareVersions(
  a: [number, number, number],
  b: [number, number, number],
): number {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}
