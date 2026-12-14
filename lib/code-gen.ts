/** Catalogue item codes for internal mapping: RC001, NRC001, DSC001, etc. */

export type CodeCategory = "RC" | "NRC" | "DSC";

export function codeCategory(itemType: "plan" | "charge" | "discount"): CodeCategory {
  if (itemType === "plan") return "RC";
  if (itemType === "charge") return "NRC";
  return "DSC";
}

/** Validate that a code matches the category prefix. */
export function isValidCode(code: string, category: CodeCategory): boolean {
  const pattern =
    category === "RC"
      ? /^RC\d{3,}$/
      : category === "NRC"
        ? /^NRC\d{3,}$/
        : /^DSC\d{3,}$/;
  return pattern.test(code);
}

/** Generate the next free code, like RC001 or RC005. */
export function nextFreeCode(category: CodeCategory, taken: Set<number>): string {
  for (let n = 1; ; n += 1) {
    if (!taken.has(n)) {
      const prefix = category;
      return `${prefix}${String(n).padStart(3, "0")}`;
    }
  }
}

/** Extract the numeric suffix from a code like RC001 (returns 1). */
export function codeNumber(code: string): number | null {
  const match = code.match(/^(?:RC|NRC|DSC)(\d+)$/);
  return match ? Number(match[1]) : null;
}
