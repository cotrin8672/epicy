/** `/hstats <TAB>`: the only argument is `clear`. */
export function statsCompletions(
  prefix: string,
): { value: string; label: string; description: string }[] | null {
  const clear = {
    value: "clear",
    label: "clear",
    description: "Delete this session's telemetry file",
  }
  return !/\s/.test(prefix) && clear.value.startsWith(prefix.toLowerCase()) ? [clear] : null
}
