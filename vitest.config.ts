import { defineConfig } from "vitest/config";
import { uiKitSourceAlias } from "./vitest.shared";

// Used when vitest runs from the repository root on given test paths
// (the ads test runner). Package runs use each package's own config.
export default defineConfig({
  resolve: { alias: uiKitSourceAlias },
});
