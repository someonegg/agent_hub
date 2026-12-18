import type { UserInputOption } from "../../../shared/domain.js";

const SEPARATOR = ", ";

/**
 * Splits a comma-joined multi-select answer into individual entries while
 * keeping known option labels that contain `, ` intact.
 */
export function splitMultiSelectAnswer(raw: string, options: readonly UserInputOption[]): string[] {
  if (!raw) return [];
  const labels = [...new Set(options.map((option) => option.label).filter(Boolean))].sort(
    (a, b) => b.length - a.length,
  );
  const answers: string[] = [];
  let pos = 0;
  while (pos < raw.length) {
    let matched: string | null = null;
    for (const label of labels) {
      if (!raw.startsWith(label, pos)) continue;
      const end = pos + label.length;
      if (end === raw.length || raw.startsWith(SEPARATOR, end)) {
        matched = label;
        break;
      }
    }
    if (matched !== null) {
      answers.push(matched);
      pos += matched.length + SEPARATOR.length;
      continue;
    }
    const next = raw.indexOf(SEPARATOR, pos);
    const segment = next === -1 ? raw.slice(pos) : raw.slice(pos, next);
    if (segment.length > 0) answers.push(segment);
    if (next === -1) break;
    pos = next + SEPARATOR.length;
  }
  return answers;
}
