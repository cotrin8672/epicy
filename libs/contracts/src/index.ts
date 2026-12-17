import { randomUUID } from "node:crypto"
import type { ExtensionContext } from "@earendil-works/pi-coding-agent"

/** Identifies which session state an event belongs to (plan ch.02). */
export type Scope = { v: 1; session: string; branch: string; epoch: number; eventId: string }

/** Optional cross-plugin events on pi.events. Receivers ignore events from another scope. */
export type Events = {
  "harness.v1.jobs": Scope & { seq: number; running: number }
  "harness.v1.jobs.query": Scope & { requestId: string }
  "harness.v1.edit": Scope & { format: string; result: "ok" | "stale" | "ambiguous" | "error" }
  "harness.v1.mask": Scope & {
    mode: "shadow" | "apply"
    before: number
    saved: number
    reason: string
  }
  "harness.v1.child": Scope & { role: string; requests: number; elapsedMs: number; outcome: string }
}

// shortcut: branch = session id, because /fork and /clone already start a new session.
// Upgrade when a plugin must tell /tree branches inside one session apart.
export function scopeFrom(ctx: Pick<ExtensionContext, "sessionManager">, epoch = 0): Scope {
  const session = ctx.sessionManager.getSessionId()
  return { v: 1, session, branch: session, epoch, eventId: randomUUID() }
}

export function sameScope(a: Scope, b: Scope): boolean {
  return a.v === b.v && a.session === b.session && a.branch === b.branch && a.epoch === b.epoch
}
