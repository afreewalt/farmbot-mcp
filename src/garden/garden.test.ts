import { describe, it, expect } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { succeed } from "../types/result.js";
import { dryRunBackend, sampleBackend } from "./backend.js";
import type { GardenBackend, Plant } from "./backend.js";
import { registerGardenTools } from "./tools.js";
import { describePlants, matchPlants, singular } from "./words.js";

const plant = (id: number, name: string, x = 100, y = 100): Plant => ({ id, name, x, y, z: 0 });
const PLANTS = [plant(1, "Tomato"), plant(2, "Tomato"), plant(3, "Basil"), plant(4, "Cherry Tomato"), plant(5, "Lettuce")];

describe("matchPlants", () => {
  it("handles plurals and 'all'", () => {
    expect(singular("Tomatoes")).toBe("tomato");
    expect(singular("radishes")).toBe("radish");
    expect(singular("strawberries")).toBe("strawberry");
    const m = matchPlants(PLANTS, "the tomatoes");
    expect(m.kind).toBe("many");
    if (m.kind === "many") expect(m.plants.map((p) => p.id)).toEqual([1, 2, 4]);
  });

  it("asks when a singular name matches several plants", () => {
    expect(matchPlants(PLANTS, "tomato").kind).toBe("ambiguous");
  });

  it("finds a single plant and #ids", () => {
    expect(matchPlants(PLANTS, "basil").kind).toBe("one");
    const m = matchPlants(PLANTS, "#5");
    expect(m.kind === "one" && m.plants[0].name).toBe("Lettuce");
  });

  it("understands 'everything' and reports misses", () => {
    const all = matchPlants(PLANTS, "everything");
    expect(all.kind === "many" && all.plants.length).toBe(5);
    expect(matchPlants(PLANTS, "pumpkin").kind).toBe("none");
  });

  it("describes plants by crop", () => {
    const text = describePlants([
      { ...plant(1, "Tomato"), plant_stage: "growing", planted_at: "2026-11-01T00:00:00Z" },
      { ...plant(2, "Tomato"), plant_stage: "growing", planted_at: "2026-11-01T00:00:00Z" },
    ], new Date("2026-11-11T00:00:00Z"));
    expect(text).toContain("2 tomatoes (2 growing, planted 10 days ago)");
  });
});

/** Sample garden that records every action instead of doing it. */
function recordingBackend(overrides: Partial<GardenBackend> = {}) {
  const actions: string[] = [];
  const base = sampleBackend();
  const b: GardenBackend = {
    ...base,
    kind: "live",
    runSequence: async (seq, vars, why) => {
      actions.push(`run ${seq.name} ${JSON.stringify(vars.map((v) => v.args.data_value))}`);
      return succeed(`ran ${why}`);
    },
    moveTo: async (t, why) => {
      actions.push(`move ${t.x},${t.y}`);
      return succeed(`moved ${why}`);
    },
    takePhoto: async () => {
      actions.push("photo");
      return succeed("photo taken");
    },
    stop: async () => {
      actions.push("STOP");
      return succeed("Stopped.");
    },
    addFarmEvent: async (body) => {
      actions.push(`event ${JSON.stringify(body)}`);
      return succeed("scheduled");
    },
    ...overrides,
  };
  return { b, actions };
}

async function connect(b: GardenBackend) {
  const server = new McpServer({ name: "t", version: "0" });
  const names = registerGardenTools(server, b);
  const [a, z] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), client.connect(z)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return (r.content as Array<{ text: string }>).map((c) => c.text).join("\n");
  };
  return { client, call, names };
}

describe("garden tools", () => {
  it("exposes only the plain-language tools", async () => {
    const { client } = await connect(sampleBackend());
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      ["find_plant", "garden_overview", "go_home", "list_plants", "photo_of", "recent_photos", "resume",
        "schedule_watering", "show_schedule", "stop", "water", "weeds", "what_happened"].sort(),
    );
  });

  it("waters every tomato with the plant as the sequence variable", async () => {
    const { b, actions } = recordingBackend();
    const { call } = await connect(b);
    const text = await call("water", { plants: "tomatoes" });
    expect(text).toBe("Watered all 3 tomatoes.");
    expect(actions).toHaveLength(3);
    expect(actions[0]).toContain('"pointer_id":101');
  });

  it("asks which one when the name is ambiguous, and does nothing", async () => {
    const { b, actions } = recordingBackend();
    const { call } = await connect(b);
    const text = await call("water", { plants: "lettuce" });
    expect(text).toMatch(/Which one should I water\? Or say "all 2 lettuces"/);
    expect(actions).toEqual([]);
  });

  it("refuses to act while the bot is e-stopped", async () => {
    const { b, actions } = recordingBackend({
      status: async () => succeed({ position: { x: 0, y: 0, z: 0 }, busy: false, locked: true, firmware: "", controllerVersion: "", uptime: 0, wifi: null }),
    });
    const { call } = await connect(b);
    expect(await call("water", { plants: "basil" })).toMatch(/stopped/i);
    expect(actions).toEqual([]);
  });

  it("needs confirmation for big batches", async () => {
    const many = Array.from({ length: 12 }, (_, i) => plant(i + 1, "Bean"));
    const { b, actions } = recordingBackend({ plants: async () => succeed(many) });
    const { call } = await connect(b);
    expect(await call("water", { plants: "beans" })).toMatch(/12 plants.*Should I water all of them\?/);
    expect(actions).toEqual([]);
    await call("water", { plants: "beans", confirm: true });
    expect(actions).toHaveLength(12);
  });

  it("moves then photographs a named plant", async () => {
    const { b, actions } = recordingBackend();
    const { call } = await connect(b);
    await call("photo_of", { plant: "basil" });
    expect(actions).toEqual(["move 1200,450", "photo"]);
  });

  it("schedules daily watering per plant", async () => {
    const { b, actions } = recordingBackend();
    const { call } = await connect(b);
    const text = await call("schedule_watering", { plants: "carrots", start_time: "2026-12-05T07:00:00-05:00", repeat: "daily" });
    expect(text).toMatch(/Scheduled watering for all 2 carrots: daily for 60 days/);
    expect(actions).toHaveLength(2);
    expect(actions[0]).toContain('"time_unit":"daily"');
  });

  it("dry run describes but never acts, except stop", async () => {
    const { b: real, actions } = recordingBackend();
    const { call } = await connect(dryRunBackend(real, real));
    const text = await call("water", { plants: "basil" });
    expect(text).toContain("(Dry run, nothing moved) I would run \"Water plant\" on Basil #301");
    expect(actions).toEqual([]);
    await call("stop");
    expect(actions).toEqual(["STOP"]);
  });

  it("gives a plain overview", async () => {
    const { call } = await connect(sampleBackend());
    const text = await call("garden_overview");
    expect(text).toMatch(/online and idle/);
    expect(text).toMatch(/3 tomatoes/);
    expect(text).toMatch(/sample garden/);
  });
});
