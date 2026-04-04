import { randomUUID } from "node:crypto";

export interface WorkerLease {
  workerId: string;
  debugEndpoint: string;
}

export interface PlaywrightWorkerPool {
  acquire(sessionId: string): Promise<WorkerLease>;
  release(sessionId: string): Promise<void>;
}

/**
 * Browserbase-like worker pool skeleton.
 * 当前用内存 worker 模拟，后续可替换为真实 Playwright/Chromium 进程池。
 */
export class InMemoryPlaywrightWorkerPool implements PlaywrightWorkerPool {
  private readonly leases = new Map<string, WorkerLease>();

  async acquire(sessionId: string): Promise<WorkerLease> {
    const existing = this.leases.get(sessionId);
    if (existing) return existing;

    const lease: WorkerLease = {
      workerId: `pw-${randomUUID()}`,
      debugEndpoint: `ws://127.0.0.1/devtools/${sessionId}`
    };
    this.leases.set(sessionId, lease);
    return lease;
  }

  async release(sessionId: string): Promise<void> {
    this.leases.delete(sessionId);
  }
}
