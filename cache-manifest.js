globalThis.HTML_TO_EPUB_CACHE = Object.freeze({
  name: 'htmltoepub-runtime',
  shellAssets: Object.freeze([
    './',
    './index.html',
    './cache-manifest.js',
    './style.css',
    './app.js',
    './sw.js',
  ]),
  heavyAssets: Object.freeze([
    './pandoc.js',
    './pandoc.wasm',
    './browser_wasi_shim.bundle.mjs',
    './Readability.js',
  ]),
});
