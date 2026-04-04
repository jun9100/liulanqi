export type TaskStatus = "queued" | "running" | "succeeded" | "failed";

export interface PlannedStep {
  id: string;
  instruction: string;
}

export interface Task {
  id: string;
  goal: string;
  idempotencyKey?: string;
  steps: PlannedStep[];
  status: TaskStatus;
  result?: string;
  error?: string;
  createdAt: Date;
  updatedAt: Date;
}

export type BrowserSessionStatus = "active" | "closed" | "expired";

export interface BrowserSession {
  id: string;
  currentUrl?: string;
  status: BrowserSessionStatus;
  createdAt: Date;
  lastActiveAt: Date;
  expiresAt: Date;
}

export interface BrowserSessionEvent {
  sessionId: string;
  type: "created" | "navigated" | "extracted" | "heartbeat" | "expired" | "closed";
  payload?: Record<string, string>;
  createdAt: Date;
}

export interface TaskExecutionRequest {
  goal: string;
}
