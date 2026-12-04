import { describe, it, expect, afterEach, beforeAll, afterAll } from "vitest";
import { saveToken, loadToken, clearConfig, configPath } from "./config.js";
import { existsSync, statSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// Never touch the real ~/.farmbot-agent: point config at a throwaway folder.
let dir = "";
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "farmbot-config-test-"));
  process.env["FARMBOT_CONFIG_DIR"] = dir;
});
afterAll(() => {
  delete process.env["FARMBOT_CONFIG_DIR"];
  rmSync(dir, { recursive: true, force: true });
});

describe("config", () => {
  afterEach(() => {
    delete process.env["FARMBOT_TOKEN"];
  });

  it("FARMBOT_TOKEN env var takes priority over config file", () => {
    process.env["FARMBOT_TOKEN"] = "env-token-123";
    saveToken("file-token-456", "https://my.farm.bot");
    expect(loadToken()).toBe("env-token-123");
  });

  it("returns null when no token is available", () => {
    delete process.env["FARMBOT_TOKEN"];
    clearConfig();
    expect(loadToken()).toBeNull();
  });

  it("saves and loads token from config file", () => {
    delete process.env["FARMBOT_TOKEN"];
    saveToken("test-token-789", "https://test.farm.bot");
    expect(loadToken()).toBe("test-token-789");
  });

  // Windows has no POSIX permission bits; Node reports 0o666 there.
  it.skipIf(process.platform === "win32")("sets restrictive file permissions on config", () => {
    saveToken("perm-test", "https://my.farm.bot");
    expect(configPath().startsWith(dir)).toBe(true);
    if (existsSync(configPath())) {
      const mode = statSync(configPath()).mode & 0o777;
      expect(mode).toBe(0o600);
    }
  });
});
