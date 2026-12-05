/*
Copyright 2026 Lattice contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type FrameDenoiser } from "./rnnoiseFrames";

/**
 * RNNoise 0.2 compiled to WebAssembly (`rnnoise.wasm`, taken unchanged from
 * @shiguredo/rnnoise-wasm 2025.1.5; see `rnnoise/README.md`), driven
 * without Emscripten's loader: that loader refuses to run outside a window or
 * a worker, and an AudioWorklet is neither. The few functions the module
 * imports are given here; it allocates with its own malloc and grows its own
 * memory.
 */

interface RnnoiseExports {
  memory: WebAssembly.Memory;
  malloc(size: number): number;
  free(pointer: number): void;
  rnnoise_get_frame_size?(): number;
  rnnoise_create(model: number): number;
  rnnoise_destroy(state: number): void;
  rnnoise_process_frame(state: number, out: number, input: number): number;
  emscripten_stack_init?(): void;
  __wasm_call_ctors?(): void;
}

const REQUIRED = [
  "memory",
  "malloc",
  "free",
  "rnnoise_create",
  "rnnoise_destroy",
  "rnnoise_process_frame",
];

/** A denoiser that also lets its memory go. */
export interface RnnoiseDenoiser extends FrameDenoiser {
  destroy(): void;
}

/**
 * Instantiates the module (synchronously: this runs in the audio thread,
 * where there is no event loop to wait on) and creates one denoiser.
 * @throws where the module is not the one expected
 */
export function createRnnoise(module: WebAssembly.Module): RnnoiseDenoiser {
  let memory: WebAssembly.Memory | undefined;
  const env: Record<string, (...args: number[]) => number | void> = {
    __assert_fail: () => {
      throw new Error("RNNoise: assertion failed");
    },
    emscripten_resize_heap: (requested: number): number => {
      if (!memory) return 0;
      const needed = requested >>> 0;
      const current = memory.buffer.byteLength;
      if (needed <= current) return 1;
      try {
        memory.grow(Math.ceil((needed - current) / 65536));
        return 1;
      } catch {
        return 0;
      }
    },
    emscripten_memcpy_big: (dest: number, src: number, num: number): void => {
      if (memory)
        new Uint8Array(memory.buffer).copyWithin(dest, src, src + num);
    },
    // Only ever used to print, which nothing here needs
    fd_write: () => 0,
  };
  const imports: Record<string, Record<string, unknown>> = {};
  for (const { module: name, field } of WebAssembly.Module.imports(module).map(
    (entry) => ({ module: entry.module, field: entry.name }),
  )) {
    imports[name] ??= {};
    const fn = env[field];
    if (fn === undefined)
      throw new Error(`RNNoise: unexpected import ${name}.${field}`);
    imports[name][field] = fn;
  }
  const instance = new WebAssembly.Instance(
    module,
    imports as WebAssembly.Imports,
  );
  const exports = instance.exports as unknown as RnnoiseExports;
  for (const name of REQUIRED)
    if (!(name in exports)) throw new Error(`RNNoise: no export ${name}`);
  memory = exports.memory;
  exports.emscripten_stack_init?.();
  exports.__wasm_call_ctors?.();

  const frameSize = exports.rnnoise_get_frame_size?.() ?? 480;
  const state = exports.rnnoise_create(0);
  const input = exports.malloc(frameSize * 4);
  const output = exports.malloc(frameSize * 4);
  if (!state || !input || !output) throw new Error("RNNoise: out of memory");
  let destroyed = false;

  return {
    frameSize,
    process(frame: Float32Array): number {
      if (destroyed) return 0;
      // The views are made anew each time: a grown memory has a new buffer
      new Float32Array(exports.memory.buffer, input, frameSize).set(frame);
      const vad = exports.rnnoise_process_frame(state, output, input);
      frame.set(new Float32Array(exports.memory.buffer, output, frameSize));
      return vad;
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      exports.rnnoise_destroy(state);
      exports.free(input);
      exports.free(output);
    },
  };
}
