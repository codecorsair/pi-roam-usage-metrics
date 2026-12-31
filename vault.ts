// Keys saved from settings live in Pi Roam's vault. Only the vault's opaque token is written here.
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { until, type Context, type NativeWatchable, type Reference, type ThingId } from "@earendil-works/pi-roam/v1";
import { Secrets, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import type { KeyVault } from "./collector.ts";

export function vaultKeys(secrets: Reference<typeof Secrets>, store: NativeWatchable<ThingId | "">, tokenFile: string, ctx: Context): KeyVault {
  // The plugin's own thing is made as its kind registers; secrets belong to it and go with it.
  const thing = async () => await until(store, (id) => id !== "", ctx) as ThingId;
  return {
    async load() {
      const file = await readFile(tokenFile, "utf8").catch((e: NodeJS.ErrnoException) => { if (e.code !== "ENOENT") throw e; });
      if (!file) return {};
      const request = { thing: await thing(), token: String(JSON.parse(file).token) };
      return withSecret(secrets, request, (value) => JSON.parse(new TextDecoder().decode(value)), ctx);
    },
    async save(keys) {
      const owner = await thing();
      if (!Object.keys(keys).length) {
        await secrets.keepOnly({ thing: owner }, ctx);
        await rm(tokenFile, { force: true });
        return;
      }
      const token = await secrets.put({ thing: owner, value: new TextEncoder().encode(JSON.stringify(keys)) }, ctx);
      await writeFile(`${tokenFile}.tmp`, JSON.stringify({ token }), { mode: 0o600 });
      await rename(`${tokenFile}.tmp`, tokenFile);
      // Only after the new token is on disk does the replaced value go.
      await secrets.keepOnly({ thing: owner, tokens: [token] }, ctx);
    },
  };
}
