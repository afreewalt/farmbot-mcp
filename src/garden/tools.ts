import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Result } from "../types/result.js";
import type { GardenBackend, Plant } from "./backend.js";
import {
  describePlants,
  findSequence,
  listChoices,
  locationVariable,
  matchPlants,
  plantLabel,
  plantVariable,
  shortDate,
  where,
} from "./words.js";

/** More plants than this in one request needs a second "yes, all of them". */
export const CONFIRM_ABOVE = 10;

type Reply = { content: Array<{ type: "text"; text: string }>; isError?: boolean };

const say = (text: string): Reply => ({ content: [{ type: "text", text }] });
const oops = (text: string): Reply => ({ content: [{ type: "text", text }], isError: true });

/** Turn an error into one sentence a gardener can act on. */
export function plainError(r: Extract<Result<unknown>, { ok: false }>): string {
  const e = r.error;
  switch (e.code) {
    case "AUTH_MISSING":
    case "AUTH_EXPIRED":
      return "I can't reach the FarmBot account: the access token is missing or expired. Someone needs to get a new token and put it in the Claude settings.";
    case "DEVICE_TIMEOUT":
      return e.retryable
        ? "The FarmBot didn't answer. Check that it is powered on and on Wi-Fi."
        : "The FarmBot is still working on that. Ask \"what is the FarmBot doing?\" in a minute to check on it.";
    case "RATE_LIMITED":
      return "That's a lot of moves in one minute, so I'm pausing to be safe. Try again shortly.";
    case "DEVICE_E_STOPPED":
      return "The FarmBot is stopped (emergency stop). Say \"resume\" once it is safe.";
    case "API_ERROR":
      return `The FarmBot web app returned an error: ${e.message}`;
    default:
      return `Something went wrong: ${e.message}${e.hint ? ` (${e.hint})` : ""}`;
  }
}

const modeNote = (b: GardenBackend): string =>
  b.kind === "sample"
    ? "\n\n(This is the built-in sample garden, not a real FarmBot.)"
    : b.kind === "dry-run"
      ? "\n\n(Dry-run mode: I read the garden but nothing on the bot moves.)"
      : "";

/** Check the bot can take an order; returns a sentence explaining why not, or null. */
async function notReady(b: GardenBackend): Promise<string | null> {
  const s = await b.status();
  if (!s.ok) return plainError(s);
  if (s.data.locked) return "The FarmBot is stopped (emergency stop). Say \"resume\" once it is safe, then try again.";
  if (s.data.busy) return "The FarmBot is busy with another job right now. Try again when it finishes.";
  return null;
}

/** Resolve plant words to plants, or a reply explaining what's unclear. */
async function resolvePlants(
  b: GardenBackend,
  query: string,
  verb: string,
): Promise<{ plants: Plant[]; label: string } | Reply> {
  const all = await b.plants();
  if (!all.ok) return oops(plainError(all));
  const m = matchPlants(all.data, query);
  switch (m.kind) {
    case "none": {
      const names = [...new Set(all.data.map((p) => p.name))].sort().join(", ");
      return say(`I couldn't find "${query}" in the garden. Plants I know about: ${names || "none yet"}.`);
    }
    case "ambiguous":
      return say(
        `There are ${m.plants.length} matches for "${query}":\n${listChoices(m.plants)}\n\nWhich one should I ${verb}? Or say "${m.label}".`,
      );
    case "one":
      return { plants: m.plants, label: plantLabel(m.plants[0]) };
    case "many":
      return { plants: m.plants, label: m.label };
  }
}

const isReply = (x: unknown): x is Reply => typeof x === "object" && x !== null && "content" in x;

export function registerGardenTools(server: McpServer, b: GardenBackend): string[] {
  const names: string[] = [];
  const reg = server.registerTool.bind(server) as McpServer["registerTool"];
  const add: McpServer["registerTool"] = (name, config, cb) => {
    names.push(name);
    return reg(name, config, cb);
  };

  const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
  const acts = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };

  add(
    "garden_overview",
    {
      title: "How is the garden?",
      description:
        "A plain-language summary: is the FarmBot online, busy or stopped, where it is, what's planted, weeds spotted, and any alerts. Use for \"how's the garden?\", \"is the FarmBot OK?\", \"what's going on?\".",
      inputSchema: {},
      annotations: readOnly,
    },
    async () => {
      const [status, plants, weeds, alerts] = await Promise.all([b.status(), b.plants(), b.weeds(), b.alerts()]);
      const parts: string[] = [];
      if (status.ok) {
        const s = status.data;
        const state = s.locked ? "STOPPED (emergency stop is on)" : s.busy ? "busy working" : "online and idle";
        parts.push(`The FarmBot is ${state}, at ${where(s.position)}.`);
      } else {
        parts.push(plainError(status));
      }
      parts.push(plants.ok ? describePlants(plants.data) : plainError(plants));
      if (weeds.ok) parts.push(weeds.data.length ? `${weeds.data.length} weed(s) marked on the map.` : "No weeds marked.");
      if (alerts.ok && alerts.data.length) {
        parts.push(`Alerts: ${alerts.data.map((a) => (a.problem_tag ?? "alert").replace(/\./g, " ")).join("; ")}.`);
      }
      return say(parts.join("\n\n") + modeNote(b));
    },
  );

  add(
    "list_plants",
    {
      title: "What's growing?",
      description:
        "List what's planted, grouped by crop with growth stage and age. Set show_each=true to list every plant with its number and position (useful when someone needs to pick one).",
      inputSchema: {
        show_each: z.boolean().optional().describe("List every individual plant with its #number and position"),
      },
      annotations: readOnly,
    },
    async ({ show_each }) => {
      const r = await b.plants();
      if (!r.ok) return oops(plainError(r));
      const body = show_each ? `${describePlants(r.data)}\n\nEach plant:\n${listChoices(r.data)}` : describePlants(r.data);
      return say(body + modeNote(b));
    },
  );

  add(
    "find_plant",
    {
      title: "Find a plant",
      description:
        "Find where a plant is, from everyday words: \"tomato\", \"the lettuces\", \"#102\". Returns each match with its number, position, stage and planting date.",
      inputSchema: { plant: z.string().describe("Plant name in plain words, or #number") },
      annotations: readOnly,
    },
    async ({ plant }) => {
      const all = await b.plants();
      if (!all.ok) return oops(plainError(all));
      const m = matchPlants(all.data, plant);
      if (m.kind === "none") return say(`I couldn't find "${plant}" in the garden.`);
      const lines = m.plants.map((p) => {
        const planted = shortDate(p.planted_at);
        return `- ${plantLabel(p)}, ${p.plant_stage ?? "planned"}${planted ? `, planted ${planted}` : ""}`;
      });
      return say(`${m.plants.length === 1 ? "Found it" : `Found ${m.plants.length}`}:\n${lines.join("\n")}`);
    },
  );

  add(
    "water",
    {
      title: "Water plants",
      description: `Water plants by name: "the tomatoes", "basil", "#102", or "everything".
Uses the garden's watering sequence (named like "Water plant"). If a name matches several plants and the person didn't say "all", this asks which one. Watering more than ${CONFIRM_ABOVE} plants needs confirm=true after the person says yes.`,
      inputSchema: {
        plants: z.string().describe("Which plants, in plain words (\"tomatoes\", \"all lettuce\", \"#102\", \"everything\")"),
        confirm: z.boolean().optional().describe(`Set true only after the person confirms watering more than ${CONFIRM_ABOVE} plants`),
      },
      annotations: acts,
    },
    async ({ plants, confirm }) => {
      const target = await resolvePlants(b, plants, "water");
      if (isReply(target)) return target;
      if (target.plants.length > CONFIRM_ABOVE && !confirm) {
        return say(`That's ${target.plants.length} plants (${target.label}). Should I water all of them?`);
      }
      const seqs = await b.sequences();
      if (!seqs.ok) return oops(plainError(seqs));
      const seq = findSequence(seqs.data, /water/i, "Water plant");
      if (!seq) {
        return say(
          "There's no watering sequence set up yet. In the FarmBot web app, create a sequence named \"Water plant\" with a location variable, then ask again.",
        );
      }
      const blocked = await notReady(b);
      if (blocked) return say(blocked);

      const variable = locationVariable(seq);
      const done: string[] = [];
      for (const p of target.plants) {
        let r: Result<string>;
        if (variable) {
          r = await b.runSequence(seq, [plantVariable(variable, p)], `on ${plantLabel(p)}`);
        } else {
          const moved = await b.moveTo({ x: p.x, y: p.y, z: 0 }, `over ${plantLabel(p)}`);
          r = moved.ok ? await b.runSequence(seq, [], `over ${plantLabel(p)}`) : moved;
        }
        if (!r.ok) {
          const left = target.plants.length - done.length;
          return say(
            `${done.length ? `Watered ${done.length} so far. ` : ""}Stopped at ${plantLabel(p)}: ${plainError(r)}${left > 1 ? ` (${left} not done yet.)` : ""}`,
          );
        }
        done.push(r.data);
      }
      const summary =
        b.kind === "live"
          ? `Watered ${target.label}.`
          : `Here's what would happen for ${target.label}:\n${done.map((d) => `- ${d}`).join("\n")}`;
      return say(summary + modeNote(b));
    },
  );

  add(
    "photo_of",
    {
      title: "Take a photo",
      description:
        "Move the camera over a plant (or the current spot if no plant is given) and take a photo. Use recent_photos afterwards to get the picture link.",
      inputSchema: { plant: z.string().optional().describe("Which plant, in plain words. Leave empty for the current spot.") },
      annotations: acts,
    },
    async ({ plant }) => {
      const blocked = await notReady(b);
      if (blocked) return say(blocked);
      const steps: string[] = [];
      if (plant) {
        const target = await resolvePlants(b, plant, "photograph");
        if (isReply(target)) return target;
        if (target.plants.length > 1) {
          return say(`Which one? I can photograph one plant at a time:\n${listChoices(target.plants)}`);
        }
        const p = target.plants[0] as Plant;
        const moved = await b.moveTo({ x: p.x, y: p.y, z: 0 }, `over ${plantLabel(p)}`);
        if (!moved.ok) return say(plainError(moved));
        steps.push(moved.data);
      }
      const shot = await b.takePhoto();
      if (!shot.ok) return say(plainError(shot));
      steps.push(shot.data);
      return say(steps.join(" ") + modeNote(b));
    },
  );

  add(
    "recent_photos",
    {
      title: "Recent photos",
      description: "List the latest garden photos with links, when and where each was taken.",
      inputSchema: { how_many: z.number().int().min(1).max(20).optional().describe("How many photos (default 5)") },
      annotations: readOnly,
    },
    async ({ how_many }) => {
      const r = await b.images(how_many ?? 5);
      if (!r.ok) return oops(plainError(r));
      if (!r.data.length) return say("No photos yet." + modeNote(b));
      const lines = r.data.map((img) => {
        const when = img.created_at ? new Date(img.created_at).toLocaleString("en-US") : "unknown time";
        const at = img.meta && typeof img.meta.x === "number" && typeof img.meta.y === "number"
          ? ` at ${where({ x: img.meta.x, y: img.meta.y })}`
          : "";
        return `- ${when}${at}: ${img.attachment_url ?? "(still uploading)"}`;
      });
      return say(lines.join("\n"));
    },
  );

  add(
    "weeds",
    {
      title: "Weeds",
      description:
        "Report weeds marked on the garden map. Set scan=true to have the FarmBot photograph the bed and look for new weeds first (runs the garden's weed-detection sequence; takes several minutes).",
      inputSchema: { scan: z.boolean().optional().describe("Run a new weed scan first") },
      annotations: { ...acts, readOnlyHint: false },
    },
    async ({ scan }) => {
      const notes: string[] = [];
      if (scan) {
        const blocked = await notReady(b);
        if (blocked) return say(blocked);
        const seqs = await b.sequences();
        if (!seqs.ok) return oops(plainError(seqs));
        const seq = findSequence(seqs.data, /weed/i, "Weed Detection Grid");
        const r = seq
          ? await b.runSequence(seq, [], "to scan the bed for weeds")
          : await b.runFarmware("plant-detection", "on the latest photo");
        if (!r.ok) return say(plainError(r));
        notes.push(r.data);
      }
      const w = await b.weeds();
      if (!w.ok) return oops(plainError(w));
      notes.push(
        w.data.length
          ? `${w.data.length} weed(s) on the map:\n${w.data.map((x) => `- weed #${x.id} at ${where(x)}`).join("\n")}`
          : "No weeds on the map.",
      );
      return say(notes.join("\n\n") + modeNote(b));
    },
  );

  add(
    "what_happened",
    {
      title: "What has the FarmBot been doing?",
      description: "Recent FarmBot activity in plain words: what it did, any warnings or errors. Also says if it is busy right now.",
      inputSchema: { how_many: z.number().int().min(1).max(50).optional().describe("How many recent entries (default 10)") },
      annotations: readOnly,
    },
    async ({ how_many }) => {
      const [logs, status] = await Promise.all([b.logs(how_many ?? 10), b.status()]);
      if (!logs.ok) return oops(plainError(logs));
      const now = status.ok
        ? status.data.locked ? "Right now: STOPPED (emergency stop on)." : status.data.busy ? "Right now: busy working." : "Right now: idle."
        : "";
      const lines = logs.data.map((l) => {
        const t = l.created_at === undefined ? "" : new Date(typeof l.created_at === "number" ? l.created_at * 1000 : l.created_at)
          .toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
        const flag = l.type === "error" ? "⚠ " : l.type === "warn" ? "! " : "";
        return `- ${t ? `${t}: ` : ""}${flag}${l.message}`;
      });
      return say(`${now}\n${lines.length ? lines.join("\n") : "No recent activity."}`.trim() + modeNote(b));
    },
  );

  add(
    "schedule_watering",
    {
      title: "Schedule watering",
      description: `Set up automatic watering for plants: e.g. "water the tomatoes every day at 7am".
start_time must be an ISO date-time including the garden's UTC offset (Ohio: -05:00 in winter, -04:00 in summer), e.g. 2026-12-05T07:00:00-05:00. Repeating schedules end after \`for_days\` days (default 60).`,
      inputSchema: {
        plants: z.string().describe("Which plants, in plain words"),
        start_time: z.string().describe("First watering, ISO 8601 with offset"),
        repeat: z.enum(["once", "daily", "every_other_day", "weekly"]).describe("How often"),
        for_days: z.number().int().min(1).max(365).optional().describe("How long the schedule lasts (default 60 days)"),
        confirm: z.boolean().optional().describe(`Set true only after the person confirms scheduling more than ${CONFIRM_ABOVE} plants`),
      },
      annotations: acts,
    },
    async ({ plants, start_time, repeat, for_days, confirm }) => {
      const start = new Date(start_time);
      if (Number.isNaN(start.getTime())) return say(`I couldn't read the start time "${start_time}".`);
      const target = await resolvePlants(b, plants, "water");
      if (isReply(target)) return target;
      if (target.plants.length > CONFIRM_ABOVE && !confirm) {
        return say(`That's ${target.plants.length} plants (${target.label}). Should I schedule all of them?`);
      }
      const seqs = await b.sequences();
      if (!seqs.ok) return oops(plainError(seqs));
      const seq = findSequence(seqs.data, /water/i, "Water plant");
      if (!seq) return say("There's no watering sequence set up yet, so there's nothing to schedule.");
      const variable = locationVariable(seq);
      if (!variable) {
        return say(
          `"${seq.name}" doesn't take a plant, so I can't aim it at ${target.label}. Add a location variable to it in the FarmBot web app first.`,
        );
      }

      const days = for_days ?? 60;
      const end = new Date(start.getTime() + days * 86_400_000);
      const timing =
        repeat === "once" ? { repeat: 1, time_unit: "never" }
        : repeat === "daily" ? { repeat: 1, time_unit: "daily" }
        : repeat === "every_other_day" ? { repeat: 2, time_unit: "daily" }
        : { repeat: 1, time_unit: "weekly" };
      const howOften = repeat === "once" ? "once" : `${repeat.replace(/_/g, " ")} for ${days} days`;
      const when = start.toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

      const done: string[] = [];
      for (const p of target.plants) {
        const body = {
          executable_id: seq.id,
          executable_type: "Sequence",
          start_time: start.toISOString(),
          end_time: end.toISOString(),
          ...timing,
          body: [plantVariable(variable, p)],
        };
        const r = await b.addFarmEvent(body, `watering ${plantLabel(p)} ${howOften}, starting ${when}`);
        if (!r.ok) return say(`${done.length ? `Scheduled ${done.length}. ` : ""}${plainError(r)}`);
        done.push(r.data);
      }
      return say(
        (b.kind === "live"
          ? `Scheduled watering for ${target.label}: ${howOften}, starting ${when}.`
          : done.map((d) => `- ${d}`).join("\n")) + modeNote(b),
      );
    },
  );

  add(
    "show_schedule",
    {
      title: "What's scheduled?",
      description: "List upcoming automatic jobs (watering and other sequences) in plain words.",
      inputSchema: {},
      annotations: readOnly,
    },
    async () => {
      const [events, seqs] = await Promise.all([b.farmEvents(), b.sequences()]);
      if (!events.ok) return oops(plainError(events));
      const names = new Map((seqs.ok ? seqs.data : []).map((s) => [s.id, s.name]));
      if (!events.data.length) return say("Nothing is scheduled." + modeNote(b));
      const lines = events.data.map((e) => {
        const what = e.executable_type === "Sequence" ? (names.get(e.executable_id) ?? `sequence ${e.executable_id}`) : `${e.executable_type} ${e.executable_id}`;
        const often = !e.time_unit || e.time_unit === "never" ? "once" : `every ${e.repeat && e.repeat > 1 ? `${e.repeat} ` : ""}${e.time_unit.replace(/ly$/, "").replace("dai", "day")}`;
        return `- "${what}" ${often}, from ${shortDate(e.start_time) ?? e.start_time}${e.end_time ? ` until ${shortDate(e.end_time)}` : ""}`;
      });
      return say(lines.join("\n") + modeNote(b));
    },
  );

  add(
    "go_home",
    {
      title: "Send the FarmBot home",
      description: "Send the FarmBot back to its home corner (parking spot).",
      inputSchema: {},
      annotations: acts,
    },
    async () => {
      const blocked = await notReady(b);
      if (blocked) return say(blocked);
      const r = await b.goHome();
      return r.ok ? say(r.data + modeNote(b)) : say(plainError(r));
    },
  );

  add(
    "stop",
    {
      title: "STOP the FarmBot",
      description:
        "EMERGENCY STOP. Freezes the FarmBot immediately and locks it. Use whenever someone says stop, halt, wait, something looks wrong, or a person/animal/object is in the way. Do not ask first.",
      inputSchema: {},
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      const r = await b.stop();
      return r.ok ? say(r.data) : oops(`I could not confirm the stop: ${plainError(r)} If the bot is still moving, switch off its power.`);
    },
  );

  add(
    "resume",
    {
      title: "Resume after a stop",
      description:
        "Unlock the FarmBot after an emergency stop. Only use when the person says it is safe to continue (nothing in the way).",
      inputSchema: {},
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      const r = await b.resume();
      return r.ok ? say(r.data) : say(plainError(r));
    },
  );

  return names;
}

export const GARDEN_INSTRUCTIONS = `You are helping people at a community garden run a FarmBot (a robot that waters, photographs and weeds a raised bed) by talking normally.

- Answer in short, plain sentences. No JSON. Mention positions only when someone asks where something is.
- Refer to plants by name ("the 3 tomatoes"), not IDs, unless someone has to pick one.
- If a request is about specific plants and the name matches several, ask which (or whether they mean all of them) before acting.
- STOP comes first: if anyone says stop, wait, halt, or describes something unsafe, call the stop tool immediately without asking.
- Only call resume when the person says it is safe.
- For anything the garden tools don't cover (calibration, firmware settings, building sequences), say it needs the FarmBot web app or the garden's tech lead.`;
