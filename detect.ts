// What is on this server: a provider's client, or a sign-in it saved. Only checks that files exist.
import { access } from "node:fs/promises";
import { join } from "node:path";
import type { Provider } from "./health.ts";
import { findCLI } from "./local-cli.ts";
import { appData } from "./subscriptions.ts";

const clients: Partial<Record<Provider, string>> = { claude: "claude", codex: "codex", copilot: "gh", grok: "grok", gemini: "agy",
  kimi: "kimi", mistral: "vibe", cursor: "cursor-agent", kiro: "kiro-cli", droid: "droid", opencode: "opencode",
  commandcode: "commandcode", modelstudio: "bl" };

function signIns(home: string): Partial<Record<Provider, string[]>> {
  const config = appData(home, "config"), data = appData(home, "data");
  const opencode = join(home, ".local/share/opencode");
  return {
    kimi: [join(home, ".kimi-code/credentials/kimi-code.json")], mistral: [join(home, ".vibe/.env")],
    cursor: [join(config, "Cursor/User/globalStorage/state.vscdb"), join(home, ".cursor/auth.json"), join(config, "cursor/auth.json")],
    kiro: [join(data, "kiro-cli/data.sqlite3")], droid: [join(home, ".factory/auth.v2.keyring")],
    opencode: [join(opencode, "auth.json"), join(opencode, "opencode.db")], commandcode: [join(home, ".commandcode/auth.json")],
    modelstudio: [join(home, ".bailian/config.json")],
  };
}

export async function detected(id: Provider, home: string, folders?: string[]) {
  const client = clients[id];
  if (client && await findCLI(home, client, folders, id === "grok" ? [join(home, ".grok/bin")] : [])) return true;
  for (const path of signIns(home)[id] ?? []) if (await access(path).then(() => true, () => false)) return true;
  return false;
}
