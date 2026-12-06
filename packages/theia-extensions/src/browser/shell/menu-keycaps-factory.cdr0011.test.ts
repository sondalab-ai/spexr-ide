import { describe, expect, it, vi } from "vitest";
import type { Menu } from "@theia/core/shared/@lumino/widgets";

// Lumino and Theia's menu factory need a DOM to load, so they are replaced by
// minimal fakes; the factory under test is spexr's own code.
vi.mock("@theia/core/shared/inversify", () => ({ injectable: () => (target: unknown) => target }));
vi.mock("@theia/core/shared/@lumino/widgets", () => ({
  Menu: { Renderer: class {} },
}));
vi.mock("@theia/core/lib/electron-browser/menu/electron-main-menu-factory", () => ({
  ElectronMainMenuFactory: class {
    createMenuWidget(_path: unknown, _menu: unknown, _matcher: unknown, options: unknown, args?: unknown): unknown {
      return { options, args };
    }
  },
}));

const { KeycapMenuRenderer, SpexrElectronMainMenuFactory } = await import("./menu-keycaps-factory.js");

describe("the menu factory", () => {
  it("renders a shortcut with the keycaps", () => {
    const renderer = new KeycapMenuRenderer();
    const data = { item: { keyBinding: { keys: ["Ctrl+K"] } } } as unknown as Menu.IRenderData;
    const caps = renderer.formatShortcut(data) as Array<{ tag: string; attrs: { className?: string } }>;
    expect(caps.map((c) => `${c.tag}.${c.attrs.className}`)).toEqual(["kbd.sl-kbd", "span.spexr-key-sep", "kbd.sl-kbd"]);
    expect(renderer.formatShortcut({ item: { keyBinding: null } } as unknown as Menu.IRenderData)).toBeNull();
  });

  it("gives a menu it builds the keycap renderer", () => {
    const factory = new SpexrElectronMainMenuFactory();
    const built = factory.createMenuWidget(["m"], {} as never, {} as never, { rootMenuPath: ["m"] } as never, ["a"]) as unknown as {
      options: { renderer: unknown; rootMenuPath: unknown };
      args: unknown;
    };
    expect(built.options.renderer).toBeInstanceOf(KeycapMenuRenderer);
    expect(built.options.rootMenuPath).toEqual(["m"]);
    expect(built.args).toEqual(["a"]);
  });

  it("keeps the renderer the caller gave", () => {
    const own = {};
    const factory = new SpexrElectronMainMenuFactory();
    const built = factory.createMenuWidget(["m"], {} as never, {} as never, { renderer: own } as never) as unknown as { options: { renderer: unknown } };
    expect(built.options.renderer).toBe(own);
  });
});
