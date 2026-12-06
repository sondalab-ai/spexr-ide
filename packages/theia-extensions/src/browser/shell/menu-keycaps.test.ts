import { describe, expect, it } from "vitest";
import type { Menu } from "@theia/core/shared/@lumino/widgets";
import type { VirtualElement } from "@theia/core/shared/@lumino/virtualdom";
import { acceleratorKeys, formatShortcutCaps, shortcutCaps } from "./menu-keycaps.js";

/** A virtual element's markup, without a DOM: tag, class and text children. */
function markup(node: VirtualElement): string {
  const children = node.children.map((child) => (child.type === "text" ? child.content : markup(child))).join("");
  return `<${node.tag} class="${node.attrs.className ?? ""}">${children}</${node.tag}>`;
}

describe("acceleratorKeys", () => {
  it("splits a chord on the + Theia joins its keys with", () => {
    expect(acceleratorKeys("Ctrl+Shift+P")).toEqual(["Ctrl", "Shift", "P"]);
    expect(acceleratorKeys("F1")).toEqual(["F1"]);
    expect(acceleratorKeys("Cmd+=")).toEqual(["Cmd", "="]);
  });

  it("keeps a + that ends the chord as the key itself", () => {
    expect(acceleratorKeys("Ctrl++")).toEqual(["Ctrl", "+"]);
    expect(acceleratorKeys("Ctrl+Shift++")).toEqual(["Ctrl", "Shift", "+"]);
    expect(acceleratorKeys("+")).toEqual(["+"]);
  });
});

describe("shortcutCaps", () => {
  it("draws one kit keycap per key, with the separators kept as text for the item's name", () => {
    expect(shortcutCaps(["Ctrl+K", "Ctrl+S"]).map(markup).join("")).toBe(
      '<kbd class="sl-kbd">Ctrl</kbd><span class="spexr-key-sep">+</span><kbd class="sl-kbd">K</kbd>' +
        '<span class="spexr-key-sep spexr-key-sep--chord">, </span>' +
        '<kbd class="sl-kbd">Ctrl</kbd><span class="spexr-key-sep">+</span><kbd class="sl-kbd">S</kbd>',
    );
  });
});

describe("formatShortcutCaps", () => {
  const data = (keys?: string[]): Pick<Menu.IRenderData, "item"> => ({ item: { keyBinding: keys ? { keys } : null } }) as unknown as Pick<Menu.IRenderData, "item">;

  it("draws a shortcut's keys as keycaps, and nothing for an item without keys", () => {
    expect(formatShortcutCaps(data(["Ctrl+Shift+P"]))!.map(markup).join("")).toBe(
      '<kbd class="sl-kbd">Ctrl</kbd><span class="spexr-key-sep">+</span>' +
        '<kbd class="sl-kbd">Shift</kbd><span class="spexr-key-sep">+</span><kbd class="sl-kbd">P</kbd>',
    );
    expect(formatShortcutCaps(data())).toBeNull();
    expect(formatShortcutCaps(data([]))).toBeNull();
  });
});

// The factory's behavior is tested in menu-keycaps-factory.cdr0011.test.ts.
