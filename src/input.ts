/**
 * Refuse an option or argument that was given explicitly but is empty.
 *
 * An empty value is almost always an unset shell variable
 * (`--slot "$SLOT"`). Letting it pass means the command quietly does
 * something other than what was asked: it falls back to a default, skips the
 * option, or sends a zero.
 *
 * Returns the value unchanged, or undefined when it was not given at all.
 */
export function given<T extends string | undefined>(value: T, label: string): T {
  if (value !== undefined && value.trim().length === 0) {
    throw new Error(`${label} must not be empty`);
  }
  return value;
}
