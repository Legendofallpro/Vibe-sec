// Turns results/attack.json + results/replay.json into results/REPORT.md for the showcase.
import * as fs from "node:fs";
import * as path from "node:path";

const dir = process.argv[2] ?? path.join(import.meta.dirname, "results");
const read = (name) => JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
const attack = read("attack.json");
const replay = read("replay.json");
const leads = attack.handoff?.leads ?? [];
const lines = [];
lines.push(`# Deep security run: ${process.env.REPORT_TITLE ?? "Team Notes"}`, "");
const run = attack.collectedAgainFrom
  ? `Attack attempt \`${attack.collectedAgainFrom}\` (${process.env.ATTACK_MINUTES ?? "?"} min), its notes collected by Vibe-sec on ${attack.startedAt}.`
  : `Run started ${attack.startedAt}, attack took ${Math.round(attack.durationSeconds / 60)} min.`;
lines.push(run, "");
lines.push("## 1. Deep Security explored the running app", "");
lines.push(`Attempt state: **${attack.attempt}**. Leads handed over: **${leads.length}** (all marked *unverified*).`, "");
// Terminal colour codes and long shell lines make raw claims hard to read, so group by route.
const clean = (text) => text.replace(/\u001b\[[0-9;]*m/g, "").replace(/\s+/g, " ").trim();
const short = (text) => (text.length > 110 ? `${text.slice(0, 107)}...` : text);
const byRoute = new Map();
for (const lead of leads) {
  const key = `${lead.method} ${lead.endpoint}`;
  const entry = byRoute.get(key) ?? { actors: new Set(), claim: clean(lead.claim), count: 0 };
  if (lead.actor) entry.actors.add(lead.actor);
  entry.count += 1;
  byRoute.set(key, entry);
}
lines.push(`Distinct routes: **${byRoute.size}**.`, "");
lines.push("| Route | Users named | Leads | Example line from the agent's notes |", "|---|---|---|---|");
for (const [route, e] of byRoute) {
  const actors = e.actors.size > 0 ? [...e.actors].join(", ") : "none";
  lines.push(`| \`${route}\` | ${actors} | ${e.count} | ${short(e.claim).replaceAll("|", "\\|")} |`);
}
if (leads.length === 0) lines.push("| (no structured leads) | | | |");
lines.push("", "## 2. Vibe-sec replayed each lead on a fresh copy", "");
lines.push("| Route | Why replayed | Allowed user | Blocked user | Result |", "|---|---|---|---|---|");
for (const r of replay.replays) {
  const allowed = r.exchanges.filter((e) => e.expected < 300).map((e) => `${e.actor} ${e.status}`).join(", ");
  const blocked = r.exchanges.filter((e) => e.expected >= 400).map((e) => `${e.actor} ${e.status}${e.passed ? "" : " (expected " + e.expected + ")"}`).join(", ");
  // The read rule is replayed on every run; it counts as a lead only when a lead also named it.
  const why = r.from.some((f) => f !== "control") ? "Deep Security lead" : "always checked";
  const result = r.outcome !== "completed" ? `not run (${r.outcome})` : r.violationReproduced ? "**Rule broken, reproduced**" : "Rule holds";
  lines.push(`| \`${r.route}\` | ${why} | ${allowed} | ${blocked} | ${result} |`);
}
if (replay.unmatched.length > 0) {
  lines.push("", "Leads with no matching owner rule (kept as leads, not replayed):");
  const seenUnmatched = new Set();
  for (const lead of replay.unmatched) {
    const key = `${lead.method} ${lead.endpoint}`;
    if (seenUnmatched.has(key)) continue;
    seenUnmatched.add(key);
    lines.push(`- \`${key}\`: ${short(clean(lead.claim))}`);
  }
}
fs.writeFileSync(path.join(dir, "REPORT.md"), `${lines.join("\n")}\n`);
console.log(lines.join("\n"));
