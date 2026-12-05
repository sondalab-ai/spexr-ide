import { describe, expect, it } from "vitest";
import * as motion from "./motion";

describe("CDR-0006 @spexr/ui-kit/motion", () => {
  it("exports swapContent", () => {
    expect(typeof (motion as Record<string, unknown>).swapContent).toBe("function");
  });
});
