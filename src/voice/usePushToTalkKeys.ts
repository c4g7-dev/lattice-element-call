/*
Copyright 2026 Lattice contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { useEffect } from "react";

import { useRootElement } from "../RootElementContext";
import { inputMode, pushToTalkKey, useSetting } from "../settings/settings";
import { isTextEntry } from "../useCallViewKeyboardShortcuts";
import {
  isRecordingBinding,
  matchesBinding,
  parseBinding,
  typesText,
} from "./keybind";
import { type VoiceEngine } from "./voiceEngine";

/**
 * Push to talk with the bound key or mouse button while the call has the
 * focus. The app around the call listens for it while it has the focus (see
 * the host's `PushToTalkKey.ts`), and the desktop app's command line while
 * neither has.
 *
 * A key that types is left to a text field that has the focus, so that
 * typing does not open the microphone. A side mouse button bound to push to
 * talk does not also go back in the page's history.
 */
export function pushToTalkListeners(
  target: EventTarget,
  binding: string,
  press: () => void,
  release: () => void,
): () => void {
  const typing = (): boolean =>
    typesText(binding) &&
    document.activeElement !== null &&
    isTextEntry(document.activeElement);
  const onKeyDown = (event: Event): void => {
    const key = event as KeyboardEvent;
    if (!matchesBinding(binding, key) || isRecordingBinding() || typing())
      return;
    key.preventDefault();
    press();
  };
  const onKeyUp = (event: Event): void => {
    if (matchesBinding(binding, event as KeyboardEvent)) release();
  };
  const onMouseDown = (event: Event): void => {
    const mouse = event as MouseEvent;
    if (!matchesBinding(binding, mouse) || isRecordingBinding()) return;
    mouse.preventDefault();
    press();
  };
  const onMouseUp = (event: Event): void => {
    const mouse = event as MouseEvent;
    if (!matchesBinding(binding, mouse)) return;
    // The back and forward buttons go back and forward on their release
    mouse.preventDefault();
    release();
  };
  const onAuxClick = (event: Event): void => {
    if (matchesBinding(binding, event as MouseEvent)) event.preventDefault();
  };
  const listeners: [string, (event: Event) => void][] = [
    ["keydown", onKeyDown],
    ["keyup", onKeyUp],
    ["mousedown", onMouseDown],
    ["mouseup", onMouseUp],
    ["auxclick", onAuxClick],
  ];
  for (const [type, listener] of listeners)
    target.addEventListener(type, listener, true);
  return (): void => {
    for (const [type, listener] of listeners)
      target.removeEventListener(type, listener, true);
  };
}

export function usePushToTalkKeys(engine: VoiceEngine): void {
  const rootElement = useRootElement();
  const [mode] = useSetting(inputMode);
  const [storedBinding] = useSetting(pushToTalkKey);
  const binding = parseBinding(storedBinding);
  useEffect(() => {
    if (mode !== "push-to-talk" || binding === null) return;
    const ptt = engine.pushToTalk;
    const stop = pushToTalkListeners(
      rootElement,
      binding,
      () => ptt.press("key"),
      () => ptt.release("key"),
    );
    // A window without the focus hears no key-up
    const onBlur = (): void => ptt.release("key");
    window.addEventListener("blur", onBlur);
    return (): void => {
      stop();
      window.removeEventListener("blur", onBlur);
      ptt.release("key");
    };
  }, [engine, rootElement, mode, binding]);
}
