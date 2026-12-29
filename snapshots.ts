import { constants } from "node:fs";
import { open, readdir } from "node:fs/promises";
import { join } from "node:path";
import { importReading, type Meter } from "./model.ts";

const MAX_FILES = 512;
const MAX_BYTES = 4096;

/** Owner-supplied, numeric probe readings. No paths or commands from the client. */
export async function readSnapshots(directory: string, now: number) {
  const files = await readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const names = files.filter((entry) => entry.isFile() && /^[a-zA-Z0-9_-]+\.json$/.test(entry.name))
    .map((entry) => entry.name).sort();
  let rejected = names.length > MAX_FILES;
  const readings: { at: number; data: unknown }[] = [];
  for (const name of names.slice(-MAX_FILES)) {
    try {
      const file = await open(join(directory, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.size > MAX_BYTES) { rejected = true; continue; }
        const buffer = Buffer.alloc(MAX_BYTES + 1);
        const { bytesRead } = await file.read(buffer);
        if (bytesRead > MAX_BYTES) { rejected = true; continue; }
        const data: unknown = JSON.parse(buffer.toString("utf8", 0, bytesRead));
        const row = importReading([], data, now, "validated")?.[0];
        if (!row) {
          // Finished weekly windows are old history, not malformed current readings.
          if (!(data && typeof data === "object" && "resets" in data && typeof data.resets === "number" && data.resets <= now)) rejected = true;
          continue;
        }
        readings.push({ at: row.kind === "api" ? row.at : row.samples[0]!.at, data });
      } finally { await file.close(); }
    } catch { rejected = true; }
  }
  let meters: Meter[] = [];
  for (const { data } of readings.sort((a, b) => a.at - b.at)) {
    const next = importReading(meters, data, now, `probe-${meters.length}`);
    if (next) meters = next;
    else rejected = true;
  }
  return { meters: JSON.stringify(meters), rejected };
}
