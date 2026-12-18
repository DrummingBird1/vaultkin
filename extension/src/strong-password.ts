import { generatePassword } from "../../src/core/password/generator";

const DEFAULT = 20;
const SHORTEST = 10;

/**
 * A password most sites accept: letters, digits and a dash, no look-alike
 * characters. 20 characters carry about 100 bits. Null if the field is too
 * short for a strong one.
 */
export function strongPassword(maxLengths: number[]): string | null {
  const length = Math.min(DEFAULT, ...maxLengths.filter((n) => n > 0));
  if (length < SHORTEST) return null;
  for (;;) {
    const chars = [...generatePassword({ length, symbols: false, excludeAmbiguous: true })];
    const dashes = length === DEFAULT ? [6, 13] : [Math.floor(length / 2)];
    for (const i of dashes) chars[i] = "-";
    const p = chars.join("");
    if (/[a-z]/.test(p) && /[A-Z]/.test(p) && /\d/.test(p)) return p;
  }
}
