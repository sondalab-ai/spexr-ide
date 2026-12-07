import { describe, expect, it } from "vitest";
import pkg from "../package.json";
import * as motion from "./motion";

describe("@spexr/ui-kit/motion", () => {
  it("re-exports the kit's motion helpers as functions", () => {
    expect(typeof motion.dissolveIn).toBe("function");
    expect(typeof motion.dissolveOut).toBe("function");
    expect(typeof motion.mountThinking).toBe("function");
    expect(typeof motion.revealBlocks).toBe("function");
    expect(typeof motion.swapContent).toBe("function");
    expect(typeof motion.closeDisclosure).toBe("function");
    expect(typeof motion.closeTooltip).toBe("function");
    expect(typeof motion.openDisclosure).toBe("function");
    expect(typeof motion.openTooltip).toBe("function");
    expect(typeof motion.toggleDisclosure).toBe("function");
  });

  it("is a subpath export with types, beside ./effects", () => {
    expect(pkg.exports["./motion"]).toEqual({
      types: "./dist/motion.d.ts",
      require: "./dist/motion.js",
      import: "./dist/motion.js",
      default: "./dist/motion.js",
    });
    expect(pkg.typesVersions["*"].motion).toEqual(["./dist/motion.d.ts"]);
  });
});
