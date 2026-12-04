import type { Farmbot, ParameterApplication } from "farmbot";
import { apiGet, apiPost } from "../services/api.js";
import { loadToken } from "../services/config.js";
import { checkMoveRateLimit } from "../services/connection.js";
import type { ConnectionManager } from "../services/connection.js";
import { readDeviceState } from "../services/device-state.js";
import type { DeviceState } from "../services/device-state.js";
import { withTimeout } from "../utils/timeout.js";
import { fail, succeed } from "../types/result.js";
import type { Result } from "../types/result.js";

// ── Data shapes (the subset of the FarmBot REST API the garden tools read) ──

export interface Plant {
  id: number;
  name: string;
  x: number;
  y: number;
  z: number;
  openfarm_slug?: string | null | undefined;
  plant_stage?: string | null | undefined;
  planted_at?: string | null | undefined;
}

export interface Weed {
  id: number;
  name?: string | null | undefined;
  x: number;
  y: number;
  created_at?: string | undefined;
}

export interface Sequence {
  id: number;
  name: string;
  args?: { locals?: { body?: Array<{ kind: string; args?: { label?: string } }> } } | undefined;
}

export interface LogEntry {
  message: string;
  type?: string | undefined;
  created_at?: number | string | undefined;
}

export interface Alert {
  problem_tag?: string | undefined;
  priority?: number | undefined;
}

export interface Image {
  id: number;
  attachment_url?: string | null | undefined;
  created_at?: string | undefined;
  meta?: { x?: number | null; y?: number | null } | undefined;
}

export interface FarmEvent {
  id: number;
  executable_id: number;
  executable_type: string;
  start_time: string;
  end_time?: string | null | undefined;
  repeat?: number | undefined;
  time_unit?: string | undefined;
}

export type Variable = ParameterApplication;

/**
 * Everything the plain-language garden tools need from a FarmBot.
 * Reads return data; actions return one plain sentence saying what happened.
 * Tests swap in a fake; dry-run wraps a real or sample backend.
 */
export interface GardenBackend {
  readonly kind: "live" | "dry-run" | "sample";
  status(): Promise<Result<DeviceState>>;
  plants(): Promise<Result<Plant[]>>;
  weeds(): Promise<Result<Weed[]>>;
  sequences(): Promise<Result<Sequence[]>>;
  logs(limit: number): Promise<Result<LogEntry[]>>;
  alerts(): Promise<Result<Alert[]>>;
  images(limit: number): Promise<Result<Image[]>>;
  farmEvents(): Promise<Result<FarmEvent[]>>;
  moveTo(target: { x: number; y: number; z: number }, why: string): Promise<Result<string>>;
  runSequence(seq: Sequence, vars: Variable[], why: string): Promise<Result<string>>;
  takePhoto(): Promise<Result<string>>;
  runFarmware(label: string, why: string): Promise<Result<string>>;
  goHome(): Promise<Result<string>>;
  stop(): Promise<Result<string>>;
  resume(): Promise<Result<string>>;
  addFarmEvent(body: Record<string, unknown>, why: string): Promise<Result<string>>;
}

const DEFAULT_TIMEOUT = 30_000;
/** How long to wait for one watering/scan sequence before reporting "still working". */
export const SEQUENCE_TIMEOUT = 120_000;

// ── Live backend: the real bot over MQTT + REST ──

export function liveBackend(connection: ConnectionManager): GardenBackend {
  async function onBot<T>(fn: (bot: Farmbot) => Promise<Result<T>>): Promise<Result<T>> {
    const conn = await connection.acquire();
    if (!conn.ok) return conn;
    return fn(conn.data);
  }

  return {
    kind: "live",
    status: () =>
      onBot(async (bot) => {
        const r = await withTimeout(bot.readStatus(), DEFAULT_TIMEOUT, "Read status");
        if (!r.ok) return r;
        return succeed(await readDeviceState(bot));
      }),
    plants: () => apiGet<Plant[]>("points?filter=Plant"),
    weeds: async () => {
      const r = await apiGet<Array<Weed & { pointer_type?: string }>>("points");
      if (!r.ok) return r;
      return succeed(r.data.filter((p) => p.pointer_type === "Weed"));
    },
    sequences: () => apiGet<Sequence[]>("sequences"),
    logs: (limit) => apiGet<LogEntry[]>(`logs?per_page=${limit}`),
    alerts: () => apiGet<Alert[]>("alerts"),
    images: async (limit) => {
      const r = await apiGet<Image[]>("images");
      if (!r.ok) return r;
      return succeed(r.data.slice(0, limit));
    },
    farmEvents: () => apiGet<FarmEvent[]>("farm_events"),
    moveTo: (t, why) => {
      const rate = checkMoveRateLimit();
      if (!rate.ok) return Promise.resolve(rate);
      return onBot(async (bot) => {
        const r = await withTimeout(bot.moveAbsolute({ ...t, speed: 100 }), DEFAULT_TIMEOUT, "Move");
        if (!r.ok) return r;
        return succeed(`Moved ${why}.`);
      });
    },
    runSequence: (seq, vars, why) =>
      onBot(async (bot) => {
        const r = await withTimeout(
          bot.execSequence(seq.id, vars.length ? vars : undefined),
          SEQUENCE_TIMEOUT,
          `Run "${seq.name}"`,
          { longRunning: true },
        );
        if (!r.ok) return r;
        return succeed(`Ran "${seq.name}" ${why}.`);
      }),
    takePhoto: () =>
      onBot(async (bot) => {
        const r = await withTimeout(bot.takePhoto(), DEFAULT_TIMEOUT, "Take photo");
        if (!r.ok) return r;
        return succeed("Took a photo. It shows up in the photo list within a minute or so.");
      }),
    runFarmware: (label, why) =>
      onBot(async (bot) => {
        const r = await withTimeout(bot.execScript(label), SEQUENCE_TIMEOUT, `Run ${label}`, {
          longRunning: true,
        });
        if (!r.ok) return r;
        return succeed(`Ran ${label} ${why}.`);
      }),
    goHome: () => {
      const rate = checkMoveRateLimit();
      if (!rate.ok) return Promise.resolve(rate);
      return onBot(async (bot) => {
        const r = await withTimeout(bot.home({ axis: "all", speed: 100 }), DEFAULT_TIMEOUT, "Go home");
        if (!r.ok) return r;
        return succeed("The FarmBot is back at its home corner.");
      });
    },
    stop: () =>
      onBot(async (bot) => {
        const r = await withTimeout(bot.emergencyLock(), 10_000, "Emergency stop");
        if (!r.ok) return r;
        return succeed("Stopped. The FarmBot is frozen and locked. Say \"resume\" when it is safe.");
      }),
    resume: () =>
      onBot(async (bot) => {
        const r = await withTimeout(bot.emergencyUnlock(), DEFAULT_TIMEOUT, "Unlock");
        if (!r.ok) return r;
        return succeed("Unlocked. The FarmBot is ready again.");
      }),
    addFarmEvent: async (body, why) => {
      const r = await apiPost<FarmEvent>("farm_events", body);
      if (!r.ok) return r;
      return succeed(`Scheduled ${why}.`);
    },
  };
}

// ── Sample garden: a pretend bed, so the tools can be demoed with no bot ──

const SAMPLE_PLANTS: Plant[] = [
  { id: 101, name: "Tomato", x: 300, y: 200, z: 0, openfarm_slug: "tomato", plant_stage: "growing", planted_at: "2026-10-02T12:00:00Z" },
  { id: 102, name: "Tomato", x: 600, y: 200, z: 0, openfarm_slug: "tomato", plant_stage: "growing", planted_at: "2026-10-02T12:00:00Z" },
  { id: 103, name: "Tomato", x: 900, y: 200, z: 0, openfarm_slug: "tomato", plant_stage: "sprouted", planted_at: "2026-10-09T12:00:00Z" },
  { id: 201, name: "Lettuce", x: 300, y: 700, z: 0, openfarm_slug: "lettuce", plant_stage: "growing", planted_at: "2026-10-15T12:00:00Z" },
  { id: 202, name: "Lettuce", x: 600, y: 700, z: 0, openfarm_slug: "lettuce", plant_stage: "planted", planted_at: "2026-11-20T12:00:00Z" },
  { id: 301, name: "Basil", x: 1200, y: 450, z: 0, openfarm_slug: "basil", plant_stage: "growing", planted_at: "2026-10-20T12:00:00Z" },
  { id: 401, name: "Carrot", x: 1500, y: 300, z: 0, openfarm_slug: "carrot", plant_stage: "sprouted", planted_at: "2026-11-01T12:00:00Z" },
  { id: 402, name: "Carrot", x: 1500, y: 500, z: 0, openfarm_slug: "carrot", plant_stage: "sprouted", planted_at: "2026-11-01T12:00:00Z" },
];

const SAMPLE_SEQUENCES: Sequence[] = [
  { id: 11, name: "Water plant", args: { locals: { body: [{ kind: "parameter_declaration", args: { label: "parent" } }] } } },
  { id: 12, name: "Weed Detection Grid" },
  { id: 13, name: "Mount watering nozzle" },
];

export function sampleBackend(): GardenBackend {
  const say = (s: string) => Promise.resolve(succeed(`(Sample garden) ${s}`));
  return {
    kind: "sample",
    status: () =>
      Promise.resolve(
        succeed({
          position: { x: 0, y: 0, z: 0 },
          busy: false,
          locked: false,
          firmware: "sample",
          controllerVersion: "sample",
          uptime: 0,
          wifi: null,
        }),
      ),
    plants: () => Promise.resolve(succeed(SAMPLE_PLANTS)),
    weeds: () => Promise.resolve(succeed([{ id: 901, name: "Weed", x: 750, y: 450 }])),
    sequences: () => Promise.resolve(succeed(SAMPLE_SEQUENCES)),
    logs: () =>
      Promise.resolve(
        succeed([
          { message: "Watered Tomato at (300, 200)", type: "success", created_at: "2026-12-04T11:00:00Z" },
          { message: "Took a photo", type: "info", created_at: "2026-12-04T10:30:00Z" },
        ]),
      ),
    alerts: () => Promise.resolve(succeed([])),
    images: () => Promise.resolve(succeed([])),
    farmEvents: () => Promise.resolve(succeed([])),
    moveTo: (_t, why) => say(`I would move ${why}.`),
    runSequence: (seq, _v, why) => say(`I would run "${seq.name}" ${why}.`),
    takePhoto: () => say("I would take a photo here."),
    runFarmware: (label, why) => say(`I would run ${label} ${why}.`),
    goHome: () => say("I would send the FarmBot back to its home corner."),
    stop: () => say("I would stop and lock the FarmBot right away."),
    resume: () => say("I would unlock the FarmBot."),
    addFarmEvent: (_b, why) => say(`I would schedule ${why}.`),
  };
}

// ── Dry run: read the real garden (when there is a token), but never act ──

export function dryRunBackend(reads: GardenBackend, realStop: GardenBackend | null): GardenBackend {
  const would = (s: string) => Promise.resolve(succeed(`(Dry run, nothing moved) I would ${s}.`));
  return {
    ...reads,
    kind: "dry-run",
    moveTo: (_t, why) => would(`move ${why}`),
    runSequence: (seq, _v, why) => would(`run "${seq.name}" ${why}`),
    takePhoto: () => would("take a photo here"),
    runFarmware: (label, why) => would(`run ${label} ${why}`),
    goHome: () => would("send the FarmBot back to its home corner"),
    // Stopping is the one action that is always real when a bot is connected.
    stop: () => (realStop ? realStop.stop() : would("stop and lock the FarmBot right away")),
    resume: () => would("unlock the FarmBot"),
    addFarmEvent: (_b, why) => would(`schedule ${why}`),
  };
}

/** Pick the backend from env: no token → sample; FARMBOT_DRY_RUN=1 → dry run; else live. */
export function chooseBackend(connection: ConnectionManager): GardenBackend {
  const hasToken = loadToken() !== null;
  const dry = /^(1|true|yes|on)$/i.test(process.env["FARMBOT_DRY_RUN"] ?? "");
  if (!hasToken) return sampleBackend(); // nothing real to read or move
  const live = liveBackend(connection);
  return dry ? dryRunBackend(live, live) : live;
}

export function notFound(what: string): Result<never> {
  return fail({ code: "RESOURCE_NOT_FOUND", message: what, retryable: false });
}
