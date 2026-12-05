/** Small class helper for copied, locally-owned UI primitives. */
export function cx(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(' ');
}
