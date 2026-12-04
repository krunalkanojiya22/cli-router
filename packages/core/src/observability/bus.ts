import { EventEmitter } from "node:events";
import type { LifecycleEvent } from "@agent-router/schema";

export class EventBus {
  private em = new EventEmitter().setMaxListeners(100);
  emit(e: LifecycleEvent) { this.em.emit("e", e); }
  subscribe(fn: (e: LifecycleEvent) => void) { this.em.on("e", fn); return () => this.em.off("e", fn); }
}
