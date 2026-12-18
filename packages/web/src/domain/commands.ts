export type Completion = { value: string; label: string; description: string }

const SUBCOMMANDS: readonly Completion[] = [
  {
    value: "status",
    label: "status",
    description: "Provider, authentication, availability, cache",
  },
  { value: "enable", label: "enable", description: "Turn web tools on (saved in epicy/web.json)" },
  {
    value: "disable",
    label: "disable",
    description: "Turn web tools off (saved in epicy/web.json)",
  },
  { value: "login", label: "login", description: "Exa API key, or OAuth through /mcp" },
  { value: "logout", label: "logout", description: "Remove the stored Exa credentials" },
  { value: "provider", label: "provider", description: "Show the search provider" },
  { value: "clear", label: "clear", description: "Drop cached pages, searches and references" },
]

/** `/web <TAB>`: subcommands starting with what is typed. Nothing after a complete subcommand. */
export function webCompletions(prefix: string): Completion[] | null {
  if (/\s/.test(prefix)) return null
  const found = SUBCOMMANDS.filter((item) => item.value.startsWith(prefix.toLowerCase()))
  return found.length > 0 ? [...found] : null
}
