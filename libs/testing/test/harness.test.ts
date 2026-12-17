import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/compat"
import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { expect, it } from "vitest"
import { createPiHarness } from "../src/index.ts"

it("runs a real Pi session with scripted replies and captures model input", async () => {
  const seen: string[] = []
  const extension = (pi: ExtensionAPI) => {
    pi.on("session_start", () => {
      seen.push("session_start")
    })
    pi.on("turn_end", (event) => {
      seen.push(`turn_end:${event.toolResults.length}`)
    })
  }
  const h = await createPiHarness({
    extensions: [extension],
    files: { "a.txt": "hello" },
    responses: [
      fauxAssistantMessage(fauxToolCall("read", { path: "a.txt" })),
      fauxAssistantMessage("done"),
    ],
  })
  try {
    await h.session.prompt("go")
    expect(seen).toEqual(["session_start", "turn_end:1", "turn_end:0"])
    expect(h.faux.state.callCount).toBe(2)
    expect(JSON.stringify(h.contexts[1])).toContain("hello")
    expect(getAgentDir()).toBe(h.dir)
    expect(h.errors).toEqual([])
  } finally {
    await h.dispose()
  }
})
