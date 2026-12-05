/*
Copyright 2026 Lattice contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/**
 * The key or mouse button push to talk is held with. A key is its
 * `KeyboardEvent.code`, the place on the keyboard whatever the layout, so that
 * a binding means the same key in every layout; a mouse button is `Mouse` and
 * its number (`Mouse4` is the "back" side button). Kept as a string in the
 * settings, which the app around the call reads too (see the host's copy of
 * this in `apps/web/src/intercom/PushToTalkKey.ts`).
 */
export type KeyBinding = string;

/** The mouse buttons that can be bound: the middle one and the side buttons. Not the left and right ones. */
const BINDABLE_MOUSE_BUTTONS = new Set([1, 3, 4]);

/** What is never bound: what leaves the recording, and what the system keeps. */
const UNBINDABLE_CODES = new Set(["Escape", "Tab", "MetaLeft", "MetaRight"]);

/** The binding a key press makes, if it can be one. */
export function bindingForKey(
  event: Pick<KeyboardEvent, "code">,
): KeyBinding | undefined {
  if (!event.code || UNBINDABLE_CODES.has(event.code)) return undefined;
  return event.code;
}

/** The binding a mouse button makes, if it can be one. */
export function bindingForMouse(
  event: Pick<MouseEvent, "button">,
): KeyBinding | undefined {
  return BINDABLE_MOUSE_BUTTONS.has(event.button)
    ? `Mouse${event.button + 1}`
    : undefined;
}

/** Whether an event is the bound key or button. */
export function matchesBinding(
  binding: KeyBinding | null | undefined,
  event: Pick<KeyboardEvent, "code"> | Pick<MouseEvent, "button">,
): boolean {
  if (!binding) return false;
  if ("code" in event) return event.code === binding;
  return bindingForMouse(event) === binding;
}

/** Whether a valid binding was read from the settings. */
export function parseBinding(value: unknown): KeyBinding | null {
  if (typeof value !== "string" || value.length === 0 || value.length > 40)
    return null;
  if (/^Mouse\d$/.test(value))
    return BINDABLE_MOUSE_BUTTONS.has(Number(value.slice(5)) - 1)
      ? value
      : null;
  return /^[A-Za-z0-9]+$/.test(value) && !UNBINDABLE_CODES.has(value)
    ? value
    : null;
}

/**
 * Whether the key types something into a text field: then it is left to the
 * field while one has the focus, and push to talk is not pressed by typing.
 */
export function typesText(binding: KeyBinding): boolean {
  return /^(Key[A-Z]|Digit\d|Numpad\d|Space|Minus|Equal|Bracket(Left|Right)|Backslash|Semicolon|Quote|Backquote|Comma|Period|Slash|IntlBackslash|NumpadDecimal|NumpadAdd|NumpadSubtract|NumpadMultiply|NumpadDivide)$/.test(
    binding,
  );
}

const NAMED: Record<string, string> = {
  Space: "Space",
  Backquote: "`",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  IntlBackslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
  ControlLeft: "Left Ctrl",
  ControlRight: "Right Ctrl",
  ShiftLeft: "Left Shift",
  ShiftRight: "Right Shift",
  AltLeft: "Left Alt",
  AltRight: "Right Alt",
  CapsLock: "Caps Lock",
  ContextMenu: "Menu",
  ScrollLock: "Scroll Lock",
  Pause: "Pause",
  Insert: "Insert",
  Delete: "Delete",
  Home: "Home",
  End: "End",
  PageUp: "Page Up",
  PageDown: "Page Down",
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  Backspace: "Backspace",
  Enter: "Enter",
  NumpadEnter: "Num Enter",
  NumLock: "Num Lock",
  Mouse2: "Middle mouse button",
  Mouse4: "Mouse button 4",
  Mouse5: "Mouse button 5",
};

/**
 * How a binding is shown. A letter or digit key is shown as the keyboard's
 * layout writes it where the browser says (`layout`), otherwise as on a US
 * keyboard.
 */
export function bindingLabel(
  binding: KeyBinding,
  layout?: ReadonlyMap<string, string>,
): string {
  const fromLayout = layout?.get(binding);
  if (fromLayout && fromLayout.trim() !== "" && fromLayout.length <= 2)
    return fromLayout.toUpperCase();
  const named = NAMED[binding];
  if (named !== undefined) return named;
  const key = /^Key([A-Z])$/.exec(binding);
  if (key) return key[1];
  const digit = /^Digit(\d)$/.exec(binding);
  if (digit) return digit[1];
  const numpad = /^Numpad(.+)$/.exec(binding);
  if (numpad) return `Num ${numpad[1]}`;
  return binding;
}

let recording = false;

/**
 * While a binding is being recorded, a press of the bound key is the new
 * binding and not push to talk.
 */
export function setRecordingBinding(on: boolean): void {
  recording = on;
}

export function isRecordingBinding(): boolean {
  return recording;
}
