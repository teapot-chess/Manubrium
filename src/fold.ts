// Search as an arbiter types it: standing up, one thumb, no accents.
// "lefevre mathis" has to find "Lefèvre, Mathis", and "van den berghe" the
// one with a comma in the middle.

/** Letters that are not a plain letter with a mark on it, so NFD leaves them alone. */
const PLAIN: Record<string, string> = { ø: "o", ł: "l", đ: "d", ð: "d", þ: "th", ß: "ss", æ: "ae", œ: "oe", ı: "i" };

/** Lower case, without accents. */
export function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[øłđðþßæœı]/g, (c) => PLAIN[c]);
}

/** Whether every word of `query` is somewhere in `fields`. An empty query matches everything. */
export function textMatches(query: string, fields: (string | number | null | undefined)[]): boolean {
  const words = fold(query).split(/[\s,]+/).filter(Boolean);
  if (words.length === 0) return true;
  const inside = fields.filter((f) => f !== null && f !== undefined).map((f) => fold(String(f)));
  return words.every((w) => inside.some((f) => f.includes(w)));
}
