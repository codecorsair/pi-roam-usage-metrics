export const DEFAULT_PATHS = {
  "Claude Code": "~/.claude/projects",
  Codex: "~/.codex/sessions",
  Pi: "~/.pi/agent/sessions",
  OMP: "~/.omp/agent/sessions",
  "Meta Muse Code": "~/.local/share/muse/sessions",
  "Google Antigravity CLI": "~/.gemini/antigravity-cli/brain",
  "Google Gemini CLI": "~/.gemini/tmp",
};
export type Source = { harness: keyof typeof DEFAULT_PATHS; path: string };

export const EXPORT_DIR = { "Claude Code": "claude", Codex: "codex", Pi: "pi", OMP: "omp",
  "Meta Muse Code": "muse", "Google Gemini CLI": "gemini", "Google Antigravity CLI": "antigravity" };
