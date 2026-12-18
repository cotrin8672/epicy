// Stands in for the pi CLI: echoes its stdin and arguments back as one assistant message_end line.
let input = ""
process.stdin.setEncoding("utf8")
process.stdin.on("data", (chunk) => (input += chunk))
process.stdin.on("end", () => {
  if (process.argv.includes("--hang")) return setInterval(() => {}, 1000)
  const text = JSON.stringify({
    stdin: input,
    args: process.argv.slice(2),
    flag: process.env.EPICY_SUBAGENT,
  })
  process.stdout.write(
    JSON.stringify({
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text }] },
    }) + "\n",
  )
  process.exit(Number(process.env.FAKE_EXIT ?? 0))
})
