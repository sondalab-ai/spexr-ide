import { defineConfig } from "vitest/config";
import { uiKitSourceAlias } from "../../vitest.shared";

export default defineConfig({
  resolve: { alias: uiKitSourceAlias },
  test: {
    include: ["src/**/*.test.ts"],
    exclude: ["lib/**"],
  },
});
