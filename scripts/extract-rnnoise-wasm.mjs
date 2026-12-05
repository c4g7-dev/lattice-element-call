#!/usr/bin/env node
/*
Copyright 2026 Lattice contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// Takes RNNoise's WebAssembly out of @shiguredo/rnnoise-wasm, which carries it
// as base64 inside dist/rnnoise.js, and writes it to src/voice/rnnoise/. The
// result must match the checksum below; see src/voice/rnnoise/README.md.
//
//   npm pack @shiguredo/rnnoise-wasm@2025.1.5 && tar xzf shiguredo-rnnoise-wasm-2025.1.5.tgz
//   node scripts/extract-rnnoise-wasm.mjs package/dist/rnnoise.js

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const EXPECTED_SHA256 =
  "b3b67c9eae8f0791aad468c708659e0850bb37b0fb9c8a8666f2d7b0b6869bc4";

const source = process.argv[2];
if (!source) {
  console.error("usage: extract-rnnoise-wasm.mjs <path to dist/rnnoise.js>");
  process.exit(2);
}
const text = readFileSync(source, "utf8");
// "\0asm" in base64
const start = text.indexOf("AGFzbQ");
if (start < 1) throw new Error("No WebAssembly found in " + source);
const end = text.indexOf(text[start - 1], start);
const wasm = Buffer.from(text.slice(start, end), "base64");
const sha256 = createHash("sha256").update(wasm).digest("hex");
if (sha256 !== EXPECTED_SHA256)
  throw new Error(`Checksum ${sha256}, expected ${EXPECTED_SHA256}`);
const target = fileURLToPath(
  new URL("../src/voice/rnnoise/rnnoise.wasm", import.meta.url),
);
writeFileSync(target, wasm);
console.log(`Wrote ${wasm.length} bytes to ${target} (sha256 ${sha256})`);
