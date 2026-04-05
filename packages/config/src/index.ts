export interface AppConfig {
  port: number;
  workerPollMs: number;
  browserProvider: string;
  browserServiceUrl?: string;
  browserServiceAccessToken?: string;
  browserbaseApiKey?: string;
  browserbaseProjectId: string;
  browserbaseDataDir: string;
  browserServiceRuntime: string;
  browserHeadless: boolean;
  browserPatchMouseScreenXY: boolean;
  browserExecutablePath?: string;
  browserLaunchTimeoutMs: number;
  browserSessionTtlMs: number;
  browserMaxSessions: number;
  apiAuthEnabled: boolean;
  apiKeys: string[];
  apiPerKeySessionLimit: number;
}

function splitKeys(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw.split(",").map((item) => item.trim()).filter(Boolean);
}

export const config: AppConfig = {
  port: Number(process.env.PORT ?? 3000),
  workerPollMs: Number(process.env.WORKER_POLL_MS ?? 2000),
  browserProvider: process.env.BROWSER_PROVIDER ?? "mock",
  browserServiceUrl: process.env.BROWSER_SERVICE_URL,
  browserServiceAccessToken: process.env.BROWSER_SERVICE_ACCESS_TOKEN,
  browserbaseApiKey: process.env.BROWSERBASE_API_KEY ?? process.env.BROWSER_SERVICE_ACCESS_TOKEN,
  browserbaseProjectId: process.env.BROWSERBASE_PROJECT_ID ?? "local-project",
  browserbaseDataDir: process.env.BROWSERBASE_DATA_DIR ?? ".browserbase-like",
  browserServiceRuntime: process.env.BROWSER_SERVICE_RUNTIME ?? "mock",
  browserHeadless: (process.env.BROWSER_HEADLESS ?? "true") === "true",
  browserPatchMouseScreenXY: (process.env.BROWSER_PATCH_MOUSE_SCREENXY ?? "true") === "true",
  browserExecutablePath: process.env.BROWSER_EXECUTABLE_PATH,
  browserLaunchTimeoutMs: Number(process.env.BROWSER_LAUNCH_TIMEOUT_MS ?? 15000),
  browserSessionTtlMs: Number(process.env.BROWSER_SESSION_TTL_MS ?? 600000),
  browserMaxSessions: Number(process.env.BROWSER_MAX_SESSIONS ?? 5),
  apiAuthEnabled: (process.env.API_AUTH_ENABLED ?? "false") === "true",
  apiKeys: splitKeys(process.env.API_KEYS),
  apiPerKeySessionLimit: Number(process.env.API_PER_KEY_SESSION_LIMIT ?? 3)
};
