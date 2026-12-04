// Starts dist/mcp.js the way Claude does (stdio) and asks it a few plain questions.
// Usage: npm run smoke            (sample garden, or dry run if FARMBOT_TOKEN is set)
//        FARMBOT_MODE=full npm run smoke
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";

const server = fileURLToPath(new URL("../dist/mcp.js", import.meta.url));
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [server],
  env: { ...process.env, FARMBOT_DRY_RUN: process.env.FARMBOT_DRY_RUN ?? "1" },
  stderr: "inherit",
});
const client = new Client({ name: "smoke", version: "0" });
await client.connect(transport);

const { tools } = await client.listTools();
console.log(`${tools.length} tools: ${tools.map((t) => t.name).join(", ")}\n`);

const asks = [
  ["garden_overview", {}],
  ["water", { plants: "the tomatoes" }],
  ["water", { plants: "lettuce" }],
  ["photo_of", { plant: "basil" }],
  ["schedule_watering", { plants: "carrots", start_time: "2026-12-05T07:00:00-05:00", repeat: "daily" }],
  ["stop", {}],
];
for (const [name, args] of asks) {
  const r = await client.callTool({ name, arguments: args });
  console.log(`── ${name} ${JSON.stringify(args)}\n${r.content.map((c) => c.text).join("\n")}\n`);
}
await client.close();
