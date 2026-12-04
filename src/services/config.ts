import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

/** Config folder: FARMBOT_CONFIG_DIR if set (tests use a temp folder), else ~/.farmbot-agent */
function configDir(): string {
  return process.env["FARMBOT_CONFIG_DIR"] ?? join(homedir(), ".farmbot-agent");
}

export function configPath(): string {
  return join(configDir(), "config.json");
}

interface StoredConfig {
  token: string;
  server: string;
}

/** Save auth token to disk with restricted permissions (0o600) */
export function saveToken(token: string, server: string): void {
  mkdirSync(configDir(), { recursive: true, mode: 0o700 });
  const data: StoredConfig = { token, server };
  writeFileSync(configPath(), JSON.stringify(data, null, 2), { mode: 0o600 });
}

/** Load token: FARMBOT_TOKEN env var takes priority over config file */
export function loadToken(): string | null {
  const envToken = process.env["FARMBOT_TOKEN"];
  if (envToken) return envToken;

  try {
    const raw = readFileSync(configPath(), "utf-8");
    const config = JSON.parse(raw) as StoredConfig;
    return config.token ?? null;
  } catch {
    return null;
  }
}

/** Delete stored config (logout) */
export function clearConfig(): void {
  try {
    writeFileSync(configPath(), "{}", { mode: 0o600 });
  } catch {
    // ignore if file doesn't exist
  }
}
