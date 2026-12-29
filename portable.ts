import { createHash, randomBytes } from "node:crypto";
import { constants, createReadStream, createWriteStream, writeSync } from "node:fs";
import { link, mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";
import { formatAlias } from "./aliases.ts";
import { visitLogs } from "./logs.ts";
import { FIELDS, type Counts } from "./model.ts";
import { DEFAULT_PATHS, type Source } from "./sources.ts";

export type Summary = { records: number; tokens: number; projects: number; first: number; last: number; harnesses: string[]; unkeyed: number; digest: string };
export type Row = { type: "usage-export-v1"; harness: Source["harness"]; timestamp: number; provider: string; model: string; counts: Counts; project: string; key: string };
const compressed = 64 * 1024 ** 2, expanded = 192 * 1024 ** 2, maxLine = 8192;
const modelName = /^[\p{L}\p{N}._+@ ():\-][\p{L}\p{N}._+@ ():/\-]{0,255}$/u;
const projectName = /^[\p{L}\p{N}._+ ()@-]{0,256}$/u;
const hash = /^[a-f0-9]{64}$/;
const validTime = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= 253402300799999;
function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Invalid or incomplete usage archive");
}
function fields(obj: unknown, keys: readonly string[]) {
  return !!obj && typeof obj === "object" && !Array.isArray(obj) && Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k));
}
function validate(row: Row) {
  check(fields(row, ["type", "harness", "timestamp", "provider", "model", "counts", "project", "key"]) && row.type === "usage-export-v1");
  check(typeof row.harness === "string" && Object.hasOwn(DEFAULT_PATHS, row.harness) && validTime(row.timestamp));
  check(typeof row.key === "string" && (!row.key || hash.test(row.key)));
  check(typeof row.project === "string" && projectName.test(row.project) && ![".", ".."].includes(row.project));
  for (const s of [row.provider, row.model]) check(typeof s === "string" && modelName.test(s) && !s.includes("//") && !s.includes("..") && !s.includes(":/"));
  check(fields(row.counts, FIELDS));
  for (const k of FIELDS) {
    const n = row.counts[k];
    check(Number.isFinite(n) && n >= 0 && (k === "cost" ? n < 1e9 : Number.isSafeInteger(n) && n < 4e12));
  }
  check(row.counts.total > 0);
}

function aggregate() {
  const projects = new Set<string>(), harnesses = new Set<string>(), keys = new Set<string>();
  const digest = createHash("sha256");
  let records = 0, tokens = 0, first = Infinity, last = 0, unkeyed = 0;
  return {
    add(row: Row, line: string) {
      validate(row);
      records++;
      tokens += row.counts.total;
      check(records <= 500_000 && Number.isSafeInteger(tokens));
      if (row.key) { check(!keys.has(row.key)); keys.add(row.key); } else unkeyed++;
      if (row.project) projects.add(row.project);
      harnesses.add(row.harness);
      first = Math.min(first, row.timestamp);
      last = Math.max(last, row.timestamp);
      digest.update(line).update("\n");
    },
    finish(): Summary {
      if (!records) throw new Error("No usage records found");
      return { records, tokens, projects: projects.size, first, last, harnesses: [...harnesses].sort(), unkeyed, digest: digest.digest("hex") };
    },
  };
}

/** Only consume visitor results after this promise resolves: the footer and gzip CRC are checked last. */
export async function readPortable(path: string, visit?: (row: Row) => void): Promise<Summary> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    check(info.isFile() && info.size > 0 && info.size <= compressed);
    const stats = aggregate();
    let header = false, summary: Summary | undefined, bytes = 0, pending = "";
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const input = file.createReadStream({ autoClose: false, end: info.size - 1 });
    await pipeline(input, createGunzip(), async (stream) => {
      for await (const chunk of stream) {
        check((bytes += chunk.length) <= expanded);
        const lines = (pending + decoder.decode(chunk, { stream: true })).split("\n");
        pending = lines.pop()!;
        check(pending.length <= maxLine);
        for (const line of lines) {
          check(!summary && line.length <= maxLine);
          const value = JSON.parse(line);
          // v1 uses compact JSON so duplicate/smuggled fields cannot survive parsing.
          check(value && JSON.stringify(value) === line);
          if (!header) {
            check(fields(value, ["type", "version", "generator", "createdAt"]) && value.type === "manifest" &&
              value.version === 1 && value.generator === "roam-usage" && validTime(value.createdAt));
            header = true;
          } else if (value.type === "summary") {
            summary = stats.finish();
            check(fields(value, ["type", "digest", "records", "tokens"]) && value.records === summary.records &&
              value.tokens === summary.tokens && value.digest === summary.digest);
          } else {
            stats.add(value, line);
            visit?.(value);
          }
        }
      }
    });
    check(!pending && !decoder.decode() && summary);
    return summary;
  } catch {
    throw new Error("Invalid, unsupported or incomplete usage archive");
  } finally { await file.close(); }
}

export type ExportOptions = { home: string; sources: Source[]; output: string; since?: number; until?: number; anonymize?: boolean };
/** Spool in a private directory: visitLogs is synchronous per record and cannot wait on gzip backpressure. */
export async function writePortable(options: ExportOptions) {
  const { home, sources, output, since = 0, until = Infinity, anonymize } = options;
  const temp = await mkdtemp(join(output === "-" ? tmpdir() : dirname(output), ".roam-usage-"));
  try {
    const raw = join(temp, "records"), archive = join(temp, "archive.gz");
    const file = await open(raw, "wx", 0o600);
    const stats = aggregate(), now = Date.now();
    const aliases = new Map<string, string>(), used = new Set<string>();
    function aliasFor(cwd: string) {
      const existing = aliases.get(cwd);
      if (existing) return existing;
      // A hyphen rather than the UI's middle dot keeps this valid for v1 readers.
      let name: string;
      do { name = formatAlias(randomBytes(4).readUInt32LE(), "-"); } while (used.has(name));
      used.add(name);
      aliases.set(cwd, name);
      return name;
    }
    let size = 0, buffer = "";
    function flush() {
      const data = Buffer.from(buffer);
      if ((size += data.length) > expanded) throw new Error("Archive too large; export a shorter date range");
      let offset = 0;
      while (offset < data.length) {
        const written = writeSync(file.fd, data, offset, data.length - offset);
        if (!written) throw new Error("Archive write failed");
        offset += written;
      }
      buffer = "";
    }
    const controller = new AbortController();
    let scan, summary: Summary;
    try {
      buffer = JSON.stringify({ type: "manifest", version: 1, generator: "roam-usage", createdAt: now }) + "\n";
      scan = await visitLogs(home, sources, now, (harness, usage) => {
        const { at, provider, model, counts, cwd, key } = usage;
        if (at < since || at >= until) return true;
        try {
          const name = basename(cwd.replaceAll("\\", "/"));
          const project = name && (anonymize || !projectName.test(name) || [".", ".."].includes(name))
            ? aliasFor(cwd) : name;
          const row: Row = { type: "usage-export-v1", harness, timestamp: at, provider, model, counts, project, key };
          const line = JSON.stringify(row);
          stats.add(row, line);
          buffer += line + "\n";
          if (buffer.length >= 65536) flush();
          return true;
        } catch {
          // visitLogs normally counts per-file errors as skips. A writer failure must abort the whole export.
          controller.abort(new Error("Cannot encode usage records; check metadata and archive size"));
          return false;
        }
      }, controller.signal, 8 * 1024 ** 3);
      controller.signal.throwIfAborted();
      if (scan.limited) throw new Error("Scan limit reached; export a smaller directory");
      summary = stats.finish();
      const { records, tokens, digest } = summary;
      buffer += JSON.stringify({ type: "summary", records, tokens, digest }) + "\n";
      flush();
    } finally { await file.close(); }
    await pipeline(createReadStream(raw), createGzip(), createWriteStream(archive, { flags: "wx", mode: 0o600 }));
    // Validate the actual compressed bytes before publishing anything (including stdout).
    await readPortable(archive);
    if (output === "-") await pipeline(createReadStream(archive), process.stdout, { end: false });
    else await link(archive, output); // atomic publication; never replace a user's existing file
    return { ...summary, ...scan };
  } finally { await rm(temp, { recursive: true, force: true }); }
}
