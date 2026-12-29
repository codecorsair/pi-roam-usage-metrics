import { randomUUID } from "node:crypto";
import { constants, mkdirSync, writeFileSync } from "node:fs";
import { lstat, mkdir, open, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { readPortable, type Summary } from "./portable.ts";
import { EXPORT_DIR, type Source } from "./sources.ts";

const MiB = 1024 ** 2;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
type Item = Summary & { id: string; name: string; enabled: boolean; added: number };
type Stored = { item: Item; bytes: number };
type Upload = { offset: number; seen: number; timer?: ReturnType<typeof setTimeout>; preview?: { summary: Summary; bytes: number } };
function requireValid(ok: unknown, message = "Invalid usage import"): asserts ok {
  if (!ok) throw new Error(message);
}
function harnessDir(root: string, harness: string) {
  requireValid(Object.hasOwn(EXPORT_DIR, harness));
  return join(root, EXPORT_DIR[harness as Source["harness"]]);
}

// The validator visits synchronously. Batch writes to bound memory and split below the
// scanner's 128 MiB limit. Some harnesses accept only the exact filename usage.jsonl.
async function extract(path: string, target: string) {
  const buffers = new Map<string, { text: string; size: number; part: number }>();
  let bytes = 0;
  function flush(dir: string) {
    const buf = buffers.get(dir)!;
    if (!buf.text) return;
    const sub = join(dir, String(buf.part));
    if (!buf.size) mkdirSync(sub, { recursive: true, mode: 0o700 });
    writeFileSync(join(sub, "usage.jsonl"), buf.text, { flag: buf.size ? "a" : "wx", mode: 0o600 });
    buf.size += Buffer.byteLength(buf.text);
    if (buf.size >= 120 * MiB) { buf.part++; buf.size = 0; }
    buf.text = "";
  }
  const summary = await readPortable(path, (row) => {
    const dir = harnessDir(target, row.harness);
    let buf = buffers.get(dir);
    if (!buf) { buf = { text: "", size: 0, part: 0 }; buffers.set(dir, buf); }
    const line = JSON.stringify(row) + "\n";
    bytes += Buffer.byteLength(line);
    requireValid(bytes <= 192 * MiB && line.length <= MiB);
    buf.text += line;
    if (buf.text.length >= 128 * 1024) flush(dir);
  });
  for (const dir of buffers.keys()) flush(dir);
  requireValid(bytes && summary.records);
  return { summary, bytes };
}

// One instance per Pi state directory. Serialize uploads and index edits; readers see
// only immutable folders published via atomic replacement of the private index.
export function createImports(dir: string) {
  // Node mode bits cannot verify Windows ACLs. Do not touch import storage at all
  // there; keep directory scans and the empty archive list available independently.
  const disabled = process.platform === "win32";
  const root = resolve(dir);
  const index = join(root, "index.json");
  const pending = new Map<string, Upload>();
  const stage = (id: string) => join(root, `upload-${id}`);
  const folder = (id: string) => join(root, `archive-${id}`);
  const remove = (path: string) => rm(path, { recursive: true, force: true });
  let initialized = false;
  let queue = Promise.resolve();
  function run<T>(task: () => Promise<T>): Promise<T> {
    const result = queue.then(async () => {
      try {
        requireValid(!disabled, "Usage import: private upload storage is unavailable on Windows.");
        if (!initialized) {
          await mkdir(root, { recursive: true, mode: 0o700 });
          const stat = await lstat(root);
          requireValid(stat.isDirectory() && !(stat.mode & 0o077) && stat.uid === process.getuid?.());
          const saved = await load();
          const keep = new Set(saved.map(({ item }) => `archive-${item.id}`));
          for (const file of await readdir(root)) {
            if (/^(upload|archive|index)-/.test(file) && uuid.test(file.slice(file.indexOf("-") + 1)) && !keep.has(file)) {
              await remove(join(root, file));
            }
          }
          initialized = true;
        }
        return await task();
      } catch (error) {
        if (error instanceof Error && error.message.startsWith("Usage import: ")) throw error;
        throw new Error("Could not process usage archive. Check the file and import limits.");
      }
    });
    queue = result.then(() => {}, () => {});
    return result;
  }
  async function load(): Promise<Stored[]> {
    const file = await open(index, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      .catch((e: NodeJS.ErrnoException) => { if (e.code !== "ENOENT") throw e; });
    if (!file) return [];
    try {
      const stat = await file.stat();
      requireValid(stat.isFile() && stat.size <= MiB && !(stat.mode & 0o077) && stat.uid === process.getuid?.());
      const list: Stored[] = JSON.parse(await file.readFile("utf8"));
      requireValid(Array.isArray(list) && list.length <= 16 && list.every(({ item, bytes }) =>
        typeof item.id === "string" && uuid.test(item.id) && Number.isSafeInteger(bytes) && bytes > 0));
      return list;
    } finally { await file.close(); }
  }
  const items = (list: Stored[]) => ({ items: list.map(({ item }) => item) });
  async function publish(list: Stored[]) {
    const active = list.filter(({ item }) => item.enabled);
    requireValid(active.reduce((n, entry) => n + entry.bytes, 0) <= 256 * MiB &&
      active.reduce((n, entry) => n + entry.item.records, 0) <= 500000,
      "Usage import: disable another archive first (256 MiB or 500,000 enabled records maximum).");
    const tmp = join(root, `index-${randomUUID()}`);
    try {
      await writeFile(tmp, JSON.stringify(list), { mode: 0o600, flag: "wx" });
      await rename(tmp, index);
    } catch (error) { await remove(tmp); throw error; }
  }
  async function discard(id: string) {
    const current = pending.get(id);
    if (!current) return;
    await remove(stage(id));
    clearTimeout(current.timer);
    pending.delete(id);
  }
  const ttl = 60 * 60_000;
  async function expire() {
    for (const [id, upload] of pending) if (Date.now() - upload.seen >= ttl) await discard(id);
  }
  function upload(id: string) {
    const current = pending.get(id);
    requireValid(current && Date.now() - current.seen < ttl, "Usage import: upload expired. Select the file again.");
    current.seen = Date.now();
    return current;
  }
  function scheduleExpiry(id: string) {
    const current = pending.get(id);
    if (!current) return;
    current.timer = setTimeout(() => { void run(async () => { await expire(); scheduleExpiry(id); }).catch(() => {}); },
      Math.max(1, current.seen + ttl - Date.now())).unref();
  }
  return {
    list: (_params: object = {}) => disabled ? Promise.resolve(items([])) : run(async () => items(await load())),
    start: (_params: object = {}) => run(async () => {
      await expire();
      requireValid(pending.size < 3, "Usage import: finish or cancel an existing upload first.");
      const id = randomUUID();
      await mkdir(stage(id), { mode: 0o700 });
      pending.set(id, { offset: 0, seen: Date.now() });
      scheduleExpiry(id);
      return { id };
    }),
    chunk: ({ id, offset, data }: { id: string; offset: number; data: string }) => run(async () => {
      const current = upload(id);
      requireValid(!current.preview && current.offset === offset && data.length <= 4 * Math.ceil(MiB / 3));
      const bytes = Buffer.from(data, "base64");
      requireValid(bytes.length && bytes.length <= MiB && bytes.toString("base64") === data && offset + bytes.length <= 64 * MiB);
      const file = await open(join(stage(id), "data.gz"), constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW |
        (offset ? 0 : constants.O_CREAT | constants.O_EXCL), 0o600);
      try {
        requireValid((await file.stat()).size === offset);
        await file.writeFile(bytes);
      } finally { await file.close(); }
      current.offset += bytes.length;
      return { offset: current.offset };
    }),
    preview: ({ id }: { id: string }) => run(async () => {
      const current = upload(id);
      if (!current.preview) {
        try {
          current.preview = await extract(join(stage(id), "data.gz"), join(stage(id), "rows"));
          await rm(join(stage(id), "data.gz"));
        } catch (error) { await discard(id); throw error; }
      }
      return structuredClone(current.preview.summary);
    }),
    save: ({ id, name, replace, enabled }: { id: string; name: string; replace: string; enabled: boolean }) => run(async () => {
      const preview = upload(id).preview;
      requireValid(preview && name.trim() && name.length <= 80 && !/[\x00-\x1f\x7f]/.test(name) && typeof enabled === "boolean");
      const list = await load();
      if (replace) requireValid(list.some(({ item }) => item.id === replace));
      const next = list.filter(({ item }) => item.id !== replace);
      requireValid(next.length < 16, "Usage import: maximum 16 archives.");
      requireValid(!next.some(({ item }) => item.digest === preview.summary.digest), "Usage import: archive already imported.");
      next.push({ item: { ...preview.summary, name: name.trim(), id, enabled, added: Date.now() }, bytes: preview.bytes });
      const rows = join(stage(id), "rows");
      await rename(rows, folder(id));
      try { await publish(next); } catch (error) { await rename(folder(id), rows); throw error; }
      // Publication is the commit point; leftover files are swept on the next startup.
      await discard(id).catch(() => {});
      if (replace) await remove(folder(replace)).catch(() => {});
      return items(next);
    }),
    change: ({ id, action }: { id: string; action: "enable" | "disable" | "remove" }) => run(async () => {
      const list = await load();
      const entry = list.find(({ item }) => item.id === id);
      requireValid(entry && ["enable", "disable", "remove"].includes(action));
      const next = action === "remove" ? list.filter((row) => row !== entry) : list;
      entry.item.enabled = action === "enable";
      await publish(next);
      if (action === "remove") await remove(folder(id)).catch(() => {});
      return items(next);
    }),
    cancel: ({ id }: { id: string }) => run(async () => { await discard(id); return {}; }),
    sources: () => disabled ? Promise.resolve<Source[]>([]) : run(async (): Promise<Source[]> => (await load()).flatMap(({ item }) => item.enabled
      ? item.harnesses.map((harness) => ({ harness: harness as Source["harness"], path: harnessDir(folder(item.id), harness) })) : [])),
  };
}
