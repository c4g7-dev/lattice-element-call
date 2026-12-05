# RNNoise for the microphone's _Strong_ noise suppression

`rnnoise.wasm` is [RNNoise](https://github.com/xiph/rnnoise) 0.2 (Jean-Marc Valin, Xiph.Org,
Mozilla, Amazon; BSD-3-Clause) compiled to WebAssembly by Shiguredo
([@shiguredo/rnnoise-wasm](https://github.com/shiguredo/rnnoise-wasm) 2025.1.5, Apache-2.0),
unchanged. The package carries it as base64 inside `dist/rnnoise.js`, together with Emscripten's
loader, which is not needed here; `scripts/extract-rnnoise-wasm.mjs` takes the binary out and
checks it, the app compiles it once and hands the module to the voice worker, and
`../rnnoiseWasm.ts` drives it there without the loader.

- Package: `@shiguredo/rnnoise-wasm@2025.1.5`, tarball SHA-256
  `8e0690aee3f83fd80f45fbe69a5a243808f7a5bd42e0e28501f34dbe14700bb1`, git head
  `318dfdecdc2ddf3b33fe01a89ed8273ba0374ddc`
- `rnnoise.wasm`: 3,600,944 bytes, SHA-256
  `b3b67c9eae8f0791aad468c708659e0850bb37b0fb9c8a8666f2d7b0b6869bc4`

Why this build: it is the only packaged build of RNNoise **0.2**, whose model (three GRU layers,
trained on far more data) keeps a voice's high frequencies where 0.1 dulls them. Measured on
recorded speech at 48 kHz with pink noise at 10 dB SNR, 0.1 (as in @jitsi/rnnoise-wasm and
@sapphi-red/web-noise-suppressor) took 3–10 dB off the speech above 4 kHz, 0.2 under 0.5 dB up to
12 kHz and 2–4 dB above. 0.2 costs more: about 0.7–1.2 ms per 10 ms frame on one core of a desktop
CPU (7–12 %; about 10 % in the browser test `voiceProcessing.browser.test.tsx`), against
0.1–0.15 ms. It adds its own 20 ms of delay (0.1: 10 ms) and nothing more: Chromium hands the
microphone over in frames of 10 ms, which at 48 kHz are RNNoise's 480 samples, so nothing is
collected ahead of it. Only _Strong_ pays this: without it, the voice worker sends each frame as
it comes (0.2 ms later, measured in the same test). At another rate than 48 kHz _Strong_ does not
start and the browser's own suppression runs instead.

Licences: the BSD-3-Clause terms of RNNoise and the Apache-2.0 terms of the build are in
`LICENSE.txt`, which is shipped next to the binary. Both are compatible with the AGPL-3.0.
