/*
Copyright 2026 Lattice contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import {
  bindingForKey,
  bindingForMouse,
  bindingLabel,
  matchesBinding,
  parseBinding,
  typesText,
} from "./keybind";

describe("key bindings", () => {
  it("are the key's place on the keyboard", () => {
    expect(bindingForKey({ code: "KeyV" })).toBe("KeyV");
    expect(bindingForKey({ code: "F13" })).toBe("F13");
    expect(bindingForKey({ code: "ControlLeft" })).toBe("ControlLeft");
  });

  it("are never Escape, Tab or the system key, or nothing", () => {
    for (const code of ["Escape", "Tab", "MetaLeft", "MetaRight", ""])
      expect(bindingForKey({ code })).toBeUndefined();
  });

  it("can be the middle and side mouse buttons, not the left and right ones", () => {
    expect(bindingForMouse({ button: 1 })).toBe("Mouse2");
    expect(bindingForMouse({ button: 3 })).toBe("Mouse4");
    expect(bindingForMouse({ button: 4 })).toBe("Mouse5");
    expect(bindingForMouse({ button: 0 })).toBeUndefined();
    expect(bindingForMouse({ button: 2 })).toBeUndefined();
  });

  it("match their key or button only", () => {
    expect(matchesBinding("KeyV", { code: "KeyV" })).toBe(true);
    expect(matchesBinding("KeyV", { code: "KeyB" })).toBe(false);
    expect(matchesBinding("Mouse4", { button: 3 })).toBe(true);
    expect(matchesBinding("Mouse4", { button: 4 })).toBe(false);
    expect(matchesBinding(null, { code: "KeyV" })).toBe(false);
  });

  it("are read back only where valid", () => {
    expect(parseBinding("KeyV")).toBe("KeyV");
    expect(parseBinding("Mouse5")).toBe("Mouse5");
    expect(parseBinding("Mouse1")).toBeNull();
    expect(parseBinding("Escape")).toBeNull();
    expect(parseBinding("<script>")).toBeNull();
    expect(parseBinding(42)).toBeNull();
    expect(parseBinding(null)).toBeNull();
  });

  it("know which keys type", () => {
    expect(typesText("KeyV")).toBe(true);
    expect(typesText("Space")).toBe(true);
    expect(typesText("Digit4")).toBe(true);
    expect(typesText("F13")).toBe(false);
    expect(typesText("ControlRight")).toBe(false);
    expect(typesText("Mouse4")).toBe(false);
  });

  it("are shown as people know the keys", () => {
    expect(bindingLabel("KeyV")).toBe("V");
    expect(bindingLabel("Digit4")).toBe("4");
    expect(bindingLabel("ControlLeft")).toBe("Left Ctrl");
    expect(bindingLabel("F13")).toBe("F13");
    expect(bindingLabel("Numpad0")).toBe("Num 0");
    expect(bindingLabel("Mouse4")).toBe("Mouse button 4");
    expect(bindingLabel("Space")).toBe("Space");
    // As the layout writes it, where the browser says
    expect(bindingLabel("KeyZ", new Map([["KeyZ", "y"]]))).toBe("Y");
  });
});
