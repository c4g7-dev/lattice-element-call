/*
Copyright 2023, 2024 New Vector Ltd.
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type Behavior, type ObservableScope } from "@element-hq/matrixrtc-sdk";
import { type Observable } from "rxjs";

import {
  type BaseScreenShareInputs,
  type BaseScreenShareViewModel,
  createBaseScreenShare,
} from "./ScreenShareViewModel";
import { type NamedViewer } from "../watching/watching";

export interface LocalScreenShareViewModel extends BaseScreenShareViewModel {
  local: true;
  /** Who sees our share. */
  viewers$: Behavior<NamedViewer[]>;
}

export interface LocalScreenShareInputs extends BaseScreenShareInputs {
  viewers$: Observable<NamedViewer[]>;
}

export function createLocalScreenShare(
  scope: ObservableScope,
  { viewers$, ...inputs }: LocalScreenShareInputs,
): LocalScreenShareViewModel {
  return {
    ...createBaseScreenShare(scope, inputs),
    local: true,
    viewers$: scope.behavior(viewers$, []),
  };
}
