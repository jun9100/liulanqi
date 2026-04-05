import { spawn } from "node:child_process";
import { rm } from "node:fs/promises";
import http from "node:http";

function waitForChildExit(child, timeoutMs = 5000) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      child.removeListener("exit", onExit);
      resolve();
    }, timeoutMs);

    const onExit = () => {
      clearTimeout(timeout);
      resolve();
    };

    child.once("exit", onExit);
  });
}

export function startBrowserService(port, apiKey, options = {}) {
  const runId = `${port}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const dataDir = `.tmp-browserbase-${runId}`;
  const child = spawn("node", ["apps/browser-service/dist/index.js"], {
    env: {
      ...process.env,
      BROWSER_SERVICE_RUNTIME: options.runtime ?? "mock",
      BROWSER_HEADLESS: options.headless ?? "true",
      BROWSER_SERVICE_PORT: String(port),
      BROWSERBASE_API_KEY: apiKey,
      BROWSERBASE_PROJECT_ID: options.projectId ?? "project-default",
      BROWSERBASE_DATA_DIR: dataDir,
      BROWSER_MAX_SESSIONS: options.maxSessions ?? "2",
      BROWSER_SESSION_TTL_MS: options.sessionTtlMs ?? "10000",
      BROWSER_CDP_MAX_MESSAGES: options.cdpMaxMessages ?? "2"
    },
    stdio: ["ignore", "pipe", "pipe"]
  });

  const ready = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("browser service start timeout")), options.startTimeoutMs ?? 5000);
    child.stdout.on("data", (chunk) => {
      const text = String(chunk);
      if (text.includes("browser service started")) {
        clearTimeout(timeout);
        resolve(undefined);
      }
    });
    child.stderr.on("data", (chunk) => {
      const text = String(chunk);
      if (text.trim()) {
        clearTimeout(timeout);
        reject(new Error(text));
      }
    });
    child.on("exit", (code) => {
      clearTimeout(timeout);
      reject(new Error(`browser service exited: ${code}`));
    });
  });

  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      await waitForChildExit(child, 5000);
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
        await waitForChildExit(child, 1000);
      }
    }
    await rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
  };

  return { child, ready, dataDir, stop };
}

export class SigningKeyAgent extends http.Agent {
  constructor(signingKey) {
    super();
    this.signingKey = signingKey;
  }

  addRequest(req, options) {
    req.setHeader("x-bb-signing-key", this.signingKey);
    super.addRequest(req, options);
  }
}
