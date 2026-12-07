import { describe, expect, it } from "vitest";
import { SpexrPreferenceContribution } from "./spexr-preferences.js";

/** Wording keys. Everything else in a property is its schema. */
const PROSE = new Set(["description", "enumDescriptions", "defaultSnippets"]);

const withoutProse = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(withoutProse);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !PROSE.has(key))
      .map(([key, inner]) => [key, withoutProse(inner)]),
  );
};

const text = { type: "string", default: "" };
const count = { type: "number", default: 0 };
const on = { type: "boolean", default: true };
const off = { type: "boolean", default: false };

const terminalStyle = Object.fromEntries(
  ["session", "agent", "editor"].flatMap((kind) =>
    Object.entries({
      fontFamily: text,
      fontSize: count,
      lineHeight: count,
      letterSpacing: count,
      cursorStyle: { type: "string", enum: ["", "block", "underline", "bar"], default: "" },
      cursorBlink: { type: "string", enum: ["", "on", "off"], default: "" },
      background: text,
      foreground: text,
    }).map(([field, schema]) => [`spexr.terminal.${kind}.${field}`, schema]),
  ),
);

const EXPECTED: Record<string, unknown> = {
  "spexr.claude.executablePath": text,
  "spexr.claude.activeProfile": text,
  "spexr.claude.launchProfiles": {
    type: "array",
    default: [],
    items: {
      type: "object",
      required: ["command", "configDir"],
      properties: {
        label: { type: "string" },
        command: { type: "string" },
        configDir: { type: "string" },
        ownsConfigDir: off,
      },
    },
  },
  "spexr.claude.launchProfilesDetected": { type: "boolean", default: false, hidden: true },
  "spexr.experts.activeId": text,
  "spexr.git.autofetch": on,
  "spexr.statusBar.resources": off,
  "spexr.search.globalIgnore.prompted": off,
  "spexr.editor.inlineDiagnostics": on,
  "spexr.terminal.commandBlocks": on,
  "spexr.search.aiDescriptions.enabled": on,
  "spexr.decisions.model": { type: "string", enum: ["kev-4b", "kev-0.6b", "off"], default: "kev-4b" },
  "spexr.search.generationModel": text,
  "spexr.search.generationModelDtype": {
    type: "string",
    enum: ["q4", "q4f16", "q8", "int8", "fp16", "fp32"],
    default: "q4",
  },
  ...terminalStyle,
};

describe("CDR-0018 preferences other than spexr.backdrop.*", () => {
  const kept = Object.fromEntries(
    Object.entries(new SpexrPreferenceContribution().schema.properties).filter(
      ([key]) => !key.startsWith("spexr.backdrop."),
    ),
  );

  it("keeps the same keys", () => {
    expect(Object.keys(kept).sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  it("keeps the same defaults and schema", () => {
    expect(withoutProse(kept)).toEqual(EXPECTED);
  });
});
