import type { Plant, Sequence, Variable } from "./backend.js";

// ── Turning everyday words into plants ──

/** "Tomatoes" → "tomato", "Cherry Tomatoes" → "cherry tomato" */
export function singular(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .map((w) => {
      if (/(oes|shes|ches|xes|sses)$/.test(w) && w.length > 4) return w.slice(0, -2);
      if (w.endsWith("ies") && w.length > 4) return `${w.slice(0, -3)}y`;
      if (w.endsWith("s") && !w.endsWith("ss") && w.length > 3) return w.slice(0, -1);
      return w;
    })
    .join(" ");
}

const EVERYTHING = new Set([
  "everything", "all", "all plant", "every plant", "whole garden", "the whole garden",
  "garden", "the garden", "the bed", "whole bed", "the whole bed", "all of them",
]);

export type PlantMatch =
  | { kind: "none"; query: string }
  | { kind: "one"; plants: [Plant] }
  | { kind: "many"; plants: Plant[]; label: string }
  | { kind: "ambiguous"; plants: Plant[]; label: string };

/**
 * Resolve what someone typed ("the tomatoes", "all lettuce", "basil", "#102",
 * "everything") to plants in the garden.
 */
export function matchPlants(plants: Plant[], rawQuery: string): PlantMatch {
  const query = rawQuery.toLowerCase().trim().replace(/[.!?]+$/, "");
  const idMatch = query.match(/^(?:#|plant\s*#?|id\s*)?(\d+)$/);
  if (idMatch) {
    const found = plants.find((p) => p.id === Number(idMatch[1]));
    return found ? { kind: "one", plants: [found] } : { kind: "none", query: rawQuery };
  }

  const stripped = query.replace(/^(?:the|my|our)\s+/, "");
  if (EVERYTHING.has(singular(stripped)) || EVERYTHING.has(stripped)) {
    return plants.length ? { kind: "many", plants, label: "every plant" } : { kind: "none", query: rawQuery };
  }

  const explicitAll = /^(?:all|every|each|both)\s+(?:of\s+)?(?:the\s+|my\s+|our\s+)?/.test(stripped);
  const name = stripped.replace(/^(?:all|every|each|both)\s+(?:of\s+)?(?:the\s+|my\s+|our\s+)?/, "");
  const wanted = singular(name);
  const plural = wanted !== name.toLowerCase().trim();

  const matches = plants.filter((p) => {
    const plantName = singular(p.name);
    const slug = singular((p.openfarm_slug ?? "").replace(/-/g, " "));
    return (
      plantName === wanted ||
      plantName.includes(wanted) ||
      (wanted.length >= 3 && wanted.includes(plantName)) ||
      (slug !== "" && (slug === wanted || slug.includes(wanted)))
    );
  });

  if (matches.length === 0) return { kind: "none", query: rawQuery };
  const [first] = matches;
  if (matches.length === 1 && first) return { kind: "one", plants: [first] };
  const label = `all ${matches.length} ${pluralName(first?.name ?? wanted)}`;
  return explicitAll || plural
    ? { kind: "many", plants: matches, label }
    : { kind: "ambiguous", plants: matches, label };
}

// ── Saying things back in plain words ──

export function pluralName(name: string): string {
  const n = name.toLowerCase();
  if (/(o)$/.test(n)) return `${n}es`;
  if (/[^aeiou]y$/.test(n)) return `${n.slice(0, -1)}ies`;
  if (/(s|sh|ch|x)$/.test(n)) return `${n}es`;
  return `${n}s`;
}

export function where(p: { x: number; y: number }): string {
  return `${Math.round(p.x)} mm along, ${Math.round(p.y)} mm across`;
}

export function plantLabel(p: Plant): string {
  return `${p.name} #${p.id} (${where(p)})`;
}

export function shortDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function daysSince(iso: string | null | undefined, now: Date = new Date()): number | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return Math.max(0, Math.floor((now.getTime() - d.getTime()) / 86_400_000));
}

/** "3 tomatoes (2 growing, 1 sprouted), planted Oct 2–Oct 9" — one line per crop. */
export function describePlants(plants: Plant[], now: Date = new Date()): string {
  if (plants.length === 0) return "There are no plants in the garden map yet.";
  const groups = new Map<string, Plant[]>();
  for (const p of plants) {
    const key = p.name.trim() || "Unnamed plant";
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  const lines = [...groups.entries()]
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .map(([name, list]) => {
      const count = list.length === 1 ? `1 ${name.toLowerCase()}` : `${list.length} ${pluralName(name)}`;
      const stages = new Map<string, number>();
      for (const p of list) {
        const s = p.plant_stage ?? "planned";
        stages.set(s, (stages.get(s) ?? 0) + 1);
      }
      const stageText = [...stages.entries()].map(([s, n]) => (list.length === 1 ? s : `${n} ${s}`)).join(", ");
      const ages = list.map((p) => daysSince(p.planted_at, now)).filter((d): d is number => d !== null);
      const ageText = ages.length
        ? `, planted ${Math.max(...ages) === Math.min(...ages) ? `${Math.max(...ages)}` : `${Math.min(...ages)}–${Math.max(...ages)}`} days ago`
        : "";
      return `- ${count} (${stageText}${ageText})`;
    });
  return `${plants.length} plants in the garden:\n${lines.join("\n")}`;
}

export function listChoices(plants: Plant[]): string {
  return plants.map((p) => `- ${plantLabel(p)}`).join("\n");
}

// ── Finding the right sequence ──

/** The watering sequence: prefers "Water plant", else anything with "water" in the name. */
export function findSequence(seqs: Sequence[], pattern: RegExp, preferred: string): Sequence | null {
  const exact = seqs.find((s) => s.name.toLowerCase() === preferred.toLowerCase());
  if (exact) return exact;
  return seqs.find((s) => pattern.test(s.name)) ?? null;
}

/** The label of the sequence's first location variable, if it takes one. */
export function locationVariable(seq: Sequence): string | null {
  const decl = seq.args?.locals?.body?.find((b) => b.kind === "parameter_declaration");
  return decl?.args?.label ?? null;
}

export function plantVariable(label: string, plant: Plant): Variable {
  return {
    kind: "parameter_application",
    args: { label, data_value: { kind: "point", args: { pointer_type: "Plant", pointer_id: plant.id } } },
  };
}
