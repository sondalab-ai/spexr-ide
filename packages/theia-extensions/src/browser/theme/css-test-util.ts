/**
 * A test helper that reads CSS as rules, not as text: comments are dropped,
 * whitespace is normalized, and a rule is found by its selector, so a test
 * keeps passing when the stylesheet is reformatted (a selector list wrapped
 * across lines, declarations split or joined).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** One declaration of a rule: a property and its normalized value. */
export interface CssDeclaration {
  readonly property: string;
  readonly value: string;
}

/** One style rule: its normalized selectors and its declarations, in order. */
export interface CssRule {
  readonly selectors: readonly string[];
  readonly declarations: readonly CssDeclaration[];
}

/** A parsed stylesheet. */
export interface CssSheet {
  /** Every style rule, in source order, nested at-rule blocks included. */
  readonly rules: readonly CssRule[];
  /** Every distinct normalized selector, in source order. */
  readonly selectors: readonly string[];
  /** Whether some rule has this selector (compared normalized). */
  has(selector: string): boolean;
  /** The declarations of every rule with this selector, in source order; empty when there is none. */
  declarations(selector: string): CssDeclaration[];
  /**
   * The declarations of every rule with this selector, written as
   * `property: value;` joined by a space, e.g. `color: red; width: 100%;`.
   * Throws when no rule has this selector.
   */
  rule(selector: string): string;
}

/** Drops comments and collapses runs of whitespace to one space. */
export function stripComments(css: string): string {
  let out = "";
  let quote: string | null = null;
  for (let i = 0; i < css.length; i++) {
    const c = css[i]!;
    if (quote) {
      out += c;
      if (c === "\\" && i + 1 < css.length) out += css[++i]!;
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
      out += c;
    } else if (c === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      i = end < 0 ? css.length : end + 1;
      out += " ";
    } else {
      out += c;
    }
  }
  return out;
}

/** Splits `text` on `sep` where it is not inside quotes, parentheses or brackets. */
function splitTopLevel(text: string, sep: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (c === sep && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

/** Whitespace normalized outside quotes: one space between tokens, none inside parentheses' edges or before commas. */
function normalizeSpace(text: string): string {
  let out = "";
  let quote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      out += c;
      if (c === "\\" && i + 1 < text.length) out += text[++i]!;
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
      out += c;
    } else if (/\s/.test(c)) {
      if (!out.endsWith(" ")) out += " ";
    } else {
      out += c;
    }
  }
  return out
    .trim()
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")")
    .replace(/\s*,\s*/g, ", ");
}

/** A selector in a comparable form: whitespace normalized, combinators spaced as ` > `, ` + `, ` ~ `. */
export function normalizeSelector(selector: string): string {
  return normalizeSpace(stripComments(selector))
    .replace(/\s*>\s*/g, " > ")
    .replace(/\s*~\s*/g, " ~ ")
    .replace(/(^|[^\d\s(])\s*\+\s*/g, "$1 + ")
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")")
    .trim();
}

function parseDeclarations(body: string): CssDeclaration[] {
  const out: CssDeclaration[] = [];
  for (const part of splitTopLevel(body, ";")) {
    const colon = part.indexOf(":");
    if (colon < 0) continue;
    const property = part.slice(0, colon).trim().toLowerCase();
    const value = normalizeSpace(part.slice(colon + 1));
    if (property) out.push({ property, value });
  }
  return out;
}

/** Index of the brace closing the one opened just before `from`. */
function closingBrace(css: string, from: number): number {
  let depth = 1;
  let quote: string | null = null;
  for (let i = from; i < css.length; i++) {
    const c = css[i]!;
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return i;
  }
  return css.length;
}

function collectRules(css: string, into: CssRule[]): void {
  let i = 0;
  while (i < css.length) {
    const open = css.indexOf("{", i);
    if (open < 0) return;
    const prelude = css.slice(i, open);
    // A statement at-rule (`@import ...;`) before the block belongs to nothing.
    const head = prelude.slice(prelude.lastIndexOf(";") + 1).trim();
    const close = closingBrace(css, open + 1);
    const body = css.slice(open + 1, close);
    if (head.startsWith("@")) {
      if (body.includes("{")) collectRules(body, into);
    } else if (body.includes("{")) {
      // A nested rule set: only its child rules are read.
      collectRules(body, into);
    } else {
      into.push({ selectors: splitTopLevel(head, ",").map(normalizeSelector).filter(Boolean), declarations: parseDeclarations(body) });
    }
    i = close + 1;
  }
}

/** Parses CSS text into a sheet. */
export function parseCss(text: string): CssSheet {
  const rules: CssRule[] = [];
  collectRules(stripComments(text), rules);
  const selectors = [...new Set(rules.flatMap((r) => r.selectors))];
  const declarations = (selector: string): CssDeclaration[] => {
    const wanted = normalizeSelector(selector);
    return rules.filter((r) => r.selectors.includes(wanted)).flatMap((r) => r.declarations);
  };
  return {
    rules,
    selectors,
    has: (selector) => selectors.includes(normalizeSelector(selector)),
    declarations,
    rule(selector) {
      const found = declarations(selector);
      if (!selectors.includes(normalizeSelector(selector))) throw new Error(`no rule for ${normalizeSelector(selector)}`);
      return found.map((d) => `${d.property}: ${d.value};`).join(" ");
    },
  };
}

/** Reads and parses a CSS file, given as a path or a file URL (e.g. `new URL("../style/spexr.css", import.meta.url)`). */
export function readCss(file: string | URL): CssSheet {
  const path = file instanceof URL ? fileURLToPath(file) : file;
  return parseCss(readFileSync(path, "utf8"));
}
