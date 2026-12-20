export function shouldIgnoreKeyEvent(
  event: KeyboardEvent,
  options?: { allowOnButtons?: boolean }
): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey) return true;
  const target = event.target as { tagName?: string; isContentEditable?: boolean } | null;
  if (!target || typeof target.tagName !== "string") return false;
  const tag = target.tagName.toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable) {
    return true;
  }
  if (
    !options?.allowOnButtons &&
    (event.key === " " || event.key === "Enter") &&
    (tag === "BUTTON" || tag === "A")
  ) {
    return true;
  }
  return false;
}
