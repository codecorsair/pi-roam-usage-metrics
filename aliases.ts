// Shared vocabulary for report labels and portable archives.
const colors = "Amber Arctic Azure Blue Brass Cedar Cherry Cobalt Coral Copper Crimson Dusk Ember Fern Frost Gold Indigo Jade Lilac Lunar Maple Mist Moss Ocean Olive Pearl Pine Rose Silver Solar Violet Willow".split(" ");
const animals = "Badger Bear Bison Crane Deer Dove Eagle Falcon Finch Fox Gecko Hare Hawk Heron Jaguar Koala Lark Lynx Manta Marten Moose Moth Newt Otter Owl Panda Raven Seal Swift Tiger Whale Wolf".split(" ");

export function formatAlias(value: number, separator = " · ") {
  return `${colors[value & 31]} ${animals[(value >>> 5) & 31]}${separator}${(value >>> 10).toString(36).padStart(4, "0").toUpperCase()}`;
}

export function projectAlias(seed: string, id: string) {
  if (id === "other") return "Outside projects";
  // Mix the per-account random seed with a stable, opaque ID. The suffix distinguishes
  // repeated word pairs without depending on row order or other projects in a report.
  let value = 2166136261;
  for (const char of `${seed}:${id}`) value = Math.imul(value ^ char.charCodeAt(0), 16777619);
  value ^= value >>> 16;
  value = Math.imul(value, 0x7feb352d);
  value ^= value >>> 15;
  return formatAlias(value);
}
