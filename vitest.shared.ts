import { fileURLToPath } from "node:url";

const uiKitSrc = fileURLToPath(new URL("./packages/ui-kit/src/", import.meta.url));

/**
 * Resolves the script entry points of @spexr/ui-kit to its TypeScript source.
 * Without it, tests need packages/ui-kit/dist, which only a build creates:
 * a fresh checkout that runs vitest on one file fails with "Cannot find package".
 * The CSS entry points already point at src/ in package.json, so they stay as they are.
 */
export const uiKitSourceAlias = [
  { find: /^@spexr\/ui-kit$/, replacement: `${uiKitSrc}index.ts` },
  { find: /^@spexr\/ui-kit\/themes$/, replacement: `${uiKitSrc}themes/index.ts` },
  { find: /^@spexr\/ui-kit\/(art|effects|halftone|motion)$/, replacement: `${uiKitSrc}$1.ts` },
];
