export interface SessionEventEnvelope {
  seq: number;
  eventType: string;
  actorId: string;
  payload: Record<string, unknown>;
  timestamp: string;
}

type Listener = (event: SessionEventEnvelope) => void;

/**
 * In-memory pub/sub used to fan out session audit events to SSE subscribers
 * (W12-2). Not a durable queue: a subscriber only sees events published while
 * it is connected. Ordering is preserved per-session because publish() is
 * synchronous and listeners are invoked in subscription order.
 */
export class SessionEventBus {
  private readonly listeners = new Map<string, Set<Listener>>();

  public subscribe(sessionId: string, listener: Listener): () => void {
    const set = this.listeners.get(sessionId) ?? new Set<Listener>();
    set.add(listener);
    this.listeners.set(sessionId, set);
    return () => {
      set.delete(listener);
      if (set.size === 0) {
        this.listeners.delete(sessionId);
      }
    };
  }

  public publish(sessionId: string, event: SessionEventEnvelope): void {
    for (const listener of this.listeners.get(sessionId) ?? []) {
      listener(event);
    }
  }
}
