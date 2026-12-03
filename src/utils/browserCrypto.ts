/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/**
 * Node's "crypto" for the tests that run in a browser (vitest.config.ts):
 * the test utilities take randomUUID from it, which a browser has itself.
 */
export const randomUUID = (): string => globalThis.crypto.randomUUID();
