export function bracketDeadlineToLocalInput(instant: string | null) {
  if (!instant) return "";
  const date = new Date(instant);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function bracketDeadlineFromLocalInput(value: string) {
  return value ? new Date(value).toISOString() : null;
}
