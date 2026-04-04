export interface TraceEntry {
  type: string;
  at: Date;
  detail?: Record<string, string>;
}

export interface VideoSegment {
  startedAt: Date;
  endedAt: Date;
  note: string;
}

export class SessionRecordingStore {
  private readonly traces = new Map<string, TraceEntry[]>();
  private readonly videos = new Map<string, VideoSegment[]>();

  appendTrace(sessionId: string, entry: TraceEntry): void {
    const current = this.traces.get(sessionId) ?? [];
    this.traces.set(sessionId, [...current, entry]);
  }

  listTrace(sessionId: string): TraceEntry[] {
    return this.traces.get(sessionId) ?? [];
  }

  appendVideoSegment(sessionId: string, segment: VideoSegment): void {
    const current = this.videos.get(sessionId) ?? [];
    this.videos.set(sessionId, [...current, segment]);
  }

  listVideoSegments(sessionId: string): VideoSegment[] {
    return this.videos.get(sessionId) ?? [];
  }

  clearSession(sessionId: string): void {
    this.traces.delete(sessionId);
    this.videos.delete(sessionId);
  }
}
