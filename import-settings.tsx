import { useAction, useHeld } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useRef, useState } from "react";
import { importReading, type Meter } from "./model.ts";
import { Imports } from "./contract.ts";
import type { Summary } from "./portable.ts";
import css from "./import.module.css";

type Item = Summary & { id: string; name: string; enabled: boolean; added: number };
type Preview = { id: string; summary: Summary; replace?: Item };
const chunkBytes = 96 * 1024;
const date = (time: number) => new Date(time).toLocaleDateString(undefined, { dateStyle: "medium", timeZone: "UTC" });
const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 2 });

async function encode(blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let raw = "";
  // Avoid exceeding browser limits on the number of arguments in a call.
  for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(raw);
}

function Command({ command }: { command: string }) {
  const [message, setMessage] = useState("Copy");
  async function copy() {
    try { await navigator.clipboard.writeText(command); setMessage("Copied"); }
    catch { setMessage("Select text to copy"); }
  }
  return <div className={css.command}><code>{command}</code><button type="button" onClick={() => void copy()}>{message}</button></div>;
}

function ExportHelp() {
  return <details className={css.help}><summary>How to export</summary>
    <p>On the machine with the logs, extract the standalone release. Keep both executables together (on Windows, in a folder on <code>PATH</code>), then export all supported folders or specify one directory. On Linux and macOS:</p>
    <Command command={'install -d ~/.local/bin && install -m755 roam-usage roam-usage-core ~/.local/bin/ && export PATH="$HOME/.local/bin:$PATH"'} />
    <Command command="roam-usage export --all --output usage.jsonl.gz" />
    <Command command="roam-usage export --harness codex --directory ~/.codex/sessions --output codex.jsonl.gz" />
    <p>Project names are included by default. Add <code>--anonymize-projects</code> to hide them.</p>
    <p>Or run this on your local machine, replacing <code>user@host</code> with your SSH destination:</p>
    <Command command="(umask 077; set -C; ssh user@host 'roam-usage export --all --output -' > usage.jsonl.gz)" />
    <p>Transfer the file to this device if needed. To check it before import:</p>
    <Command command="roam-usage inspect usage.jsonl.gz" />
    <p>Choose <strong>Import archive</strong> above and select the .jsonl.gz file. Imports are snapshots, not live connections. Use Replace to update one.</p>
  </details>;
}

function Totals({ data }: { data: Summary }) {
  return <div className={css.totals}>
    <span>{data.harnesses.join(" · ")}</span>
    <span><b title={data.tokens.toLocaleString()}>{compact.format(data.tokens)} tokens</b> · {data.records.toLocaleString()} records · {data.projects.toLocaleString()} projects</span>
    <span>{date(data.first)} – {date(data.last)} UTC</span>
  </div>;
}

export function ImportSettings({ owner, meters, save }: {
  owner: boolean; meters: Meter[]; save: (next: Meter[]) => Promise<boolean>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<{ error: boolean; text: string }>();
  async function read(file: File) {
    setStatus(undefined);
    try {
      if (file.size > 4096) throw new Error();
      const next = importReading(meters, JSON.parse(await file.text()), Date.now(), crypto.randomUUID());
      if (!next || !await save(next)) throw new Error();
      setStatus({ error: false, text: "Reading saved to Quotas & API budgets." });
    } catch {
      setStatus({ error: true, text: "Could not import this reading. Check the JSON format, label and reading date." });
    }
  }
  return <section className={css.archives}>
    <h3>Usage imports</h3>
    {owner && <HistoryImport />}
    <div className={css.card}>
      <div className={css.line}><strong>Provider reading</strong><span className={css.note}>.json · up to 4 KiB</span></div>
      <p className={css.note}>Save one weekly quota or API budget reading to your account.</p>
      <input hidden ref={input} type="file" aria-label="Provider reading JSON" accept=".json,application/json" onChange={(event) => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (file) void read(file);
      }} />
      <div className={css.actions}><button type="button" onClick={() => input.current?.click()}>Import reading</button></div>
      {status && <p role={status.error ? "alert" : "status"}>{status.text}</p>}
      <details className={css.help}><summary>How to save a reading</summary>
        <p>Use a signed-in client on the source machine. Save the JSON output, then select the file above.</p>
        <Command command="roam-usage claude-cli > claude.json" />
        <Command command="roam-usage codex-cli > codex.json" />
        <Command command="roam-usage openrouter > budget.json" />
      </details>
    </div>
  </section>;
}

function HistoryImport() {
  const hold = useHeld(Imports, {}, []);
  const plain = hold.kind === "ready" ? hold.held.plain : undefined;
  const { run, overlap, pending, error } = useAction(plain);
  const input = useRef<HTMLInputElement>(null);
  const replacement = useRef<Item | undefined>(undefined);
  const active = useRef<AbortController | undefined>(undefined);
  const [items, setItems] = useState<Item[]>();
  const [progress, setProgress] = useState<number>();
  const [preview, setPreview] = useState<Preview>();
  const [name, setName] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [problem, setProblem] = useState("");
  const [remove, setRemove] = useState("");

  useEffect(() => {
    if (!plain) return;
    let stopped = false;
    void overlap((ctx) => plain.list({}, ctx)).then((result) => {
      if (!stopped && result.kind === "done") setItems(result.value.items);
    });
    return () => { stopped = true; active.current?.abort(); };
  }, [plain, overlap]);

  // The server only stages temporary data until the user confirms the preview.
  const staged = useRef("");
  useEffect(() => () => {
    const id = staged.current;
    if (plain && id) void overlap((ctx) => plain.cancel({ id }, ctx));
    staged.current = "";
  }, [plain, overlap]);

  function choose(item?: Item) {
    setProblem("");
    setRemove("");
    replacement.current = item;
    input.current?.click();
  }
  async function upload(file: File) {
    if (!plain || pending) return;
    if (!file.size || file.size > 64 * 1024 ** 2) return setProblem("Choose a nonempty .jsonl.gz archive up to 64 MiB.");
    const replace = replacement.current;
    const controller = new AbortController();
    active.current = controller;
    setProgress(0);
    await run(async (ctx) => {
      const { id } = await plain.start({}, ctx);
      try {
        for (let offset = 0; offset < file.size; offset += chunkBytes) {
          if (controller.signal.aborted) return;
          const part = file.slice(offset, offset + chunkBytes);
          const data = await encode(part);
          if (controller.signal.aborted) return;
          const result = await plain.chunk({ id, offset, data }, ctx);
          if (result.offset !== offset + part.size) throw new Error("Upload interrupted. Select the archive again.");
          setProgress(result.offset / file.size);
        }
        if (controller.signal.aborted) return;
        const summary = await plain.preview({ id }, ctx);
        if (controller.signal.aborted) return;
        staged.current = id;
        setPreview({ id, summary, replace });
        setName(replace?.name ?? file.name.replace(/\.jsonl\.gz$/i, "").slice(0, 80));
        setEnabled(replace?.enabled ?? true);
      } finally {
        if (staged.current !== id) await plain.cancel({ id }, ctx).catch(() => {});
      }
    });
    active.current = undefined;
    setProgress(undefined);
  }
  function changed(next: Item[]) {
    setItems(next);
    setRemove("");
    setProblem("");
    window.dispatchEvent(new Event("jbcode.usage-metrics.imports-changed"));
  }
  async function finish(save: boolean) {
    if (!plain || !preview) return;
    const { id, replace } = preview;
    if (save) {
      const result = await run((ctx) => plain.save({ id, replace: replace?.id ?? "", name: name.trim(), enabled }, ctx));
      if (result.kind !== "done") return;
      changed(result.value.items);
    } else {
      await run((ctx) => plain.cancel({ id }, ctx));
    }
    staged.current = "";
    setPreview(undefined);
  }
  async function change(id: string, action: "enable" | "disable" | "remove") {
    if (!plain) return;
    const result = await run((ctx) => plain.change({ id, action }, ctx));
    if (result.kind === "done") changed(result.value.items);
  }
  const duplicate = preview && items?.find((item) => item.digest === preview.summary.digest && item.id !== preview.replace?.id);
  const busy = !plain || pending || !!preview;
  return <div className={css.card}>
    <div className={css.line}><strong>History archive</strong><span className={css.note}>.jsonl.gz · up to 64 MiB</span></div>
    <p className={css.note}>Add past sessions to your reports without changing live quotas.</p>
    <input hidden type="file" ref={input} accept=".gz,application/gzip" aria-label="Usage archive" onChange={(event) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (file) void upload(file);
    }} />
    {!preview && progress === undefined && <div className={css.actions}>
      <button type="button" disabled={busy || !items} onClick={() => choose()}>Import archive</button>
    </div>}
    {progress !== undefined && <div className={css.actions}>
      <progress max={1} value={progress} aria-label="Archive upload" />
      <span role="status">{progress === 1 ? "Validating archive…" : `Uploading ${Math.floor(progress * 100)}%`}</span>
      <button type="button" onClick={() => active.current?.abort()}>Cancel</button>
    </div>}
    {preview && <div className={css.card}>
      <strong>{preview.replace ? `Replace “${preview.replace.name}”` : "Import preview"}</strong>
      <Totals data={preview.summary} />
      {duplicate ? <p role="alert">Already imported as “{duplicate.name}”.</p> : <>
        {preview.summary.unkeyed > 0 && <p className={css.warning}>{preview.summary.unkeyed.toLocaleString()} records lack stable IDs. Overlapping sources may count them twice.</p>}
        <label className={css.name}>Archive name<input maxLength={80} value={name} disabled={pending} onChange={(e) => setName(e.target.value)} /></label>
        <label><input type="checkbox" checked={enabled} disabled={pending} onChange={(e) => setEnabled(e.target.checked)} /> Include in reports</label>
      </>}
      <div className={css.actions}>
        {!duplicate && <button type="button" disabled={!name.trim() || pending} onClick={() => void finish(true)}>{preview.replace ? "Replace archive" : "Save archive"}</button>}
        <button type="button" disabled={pending} onClick={() => void finish(false)}>Cancel</button>
      </div>
    </div>}
    {(problem || error || (!plain && hold.kind !== "loading")) && <p role="alert">{problem || error || "Usage archives unavailable."}</p>}
    <ExportHelp />
    {items?.map((item) => <div className={css.card} key={item.id}>
      <div className={css.line}><strong>{item.name}</strong><span className={css.note}>Imported {date(item.added)}</span></div>
      <Totals data={item} />
      {remove === item.id ? <div className={css.actions}>
        <span>Delete this archive from your reports and Pi storage?</span>
        <button type="button" disabled={busy} onClick={() => void change(item.id, "remove")}>Delete archive</button>
        <button type="button" disabled={busy} onClick={() => setRemove("")}>Cancel</button>
      </div> : <div className={css.line}>
        <label><input type="checkbox" disabled={busy} checked={item.enabled} onChange={() => void change(item.id, item.enabled ? "disable" : "enable")} /> Include in reports</label>
        <div className={css.actions}>
          <button type="button" disabled={busy} onClick={() => choose(item)}>Replace</button>
          <button type="button" disabled={busy} onClick={() => setRemove(item.id)}>Remove</button>
        </div>
      </div>}
    </div>)}
  </div>;
}
