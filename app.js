const els = {
  fileInput: document.getElementById('fileInput'),
  titleInput: document.getElementById('titleInput'),
  authorInput: document.getElementById('authorInput'),
  convertBtn: document.getElementById('convertBtn'),
  clearBtn: document.getElementById('clearBtn'),
  status: document.getElementById('status'),
  log: document.getElementById('log'),
};

let file = null;
let ready = false;
let titleDirty = false;
let authorDirty = false;
let pandocModulePromise = null;

const CACHE = globalThis.HTML_TO_EPUB_CACHE;
if (!CACHE) {
  throw new Error('Missing cache manifest.');
}
const OFFLINE_ASSETS = [...CACHE.shellAssets, ...CACHE.heavyAssets];

function resolveAsset(asset) {
  return new URL(asset, location.href).href;
}

const log = (message, isError = false) => {
  els.log.textContent += `${message}\n`;
  els.log.classList.toggle('error', isError);
  els.log.scrollTop = els.log.scrollHeight;
};

const setStatus = (message) => {
  els.status.textContent = message;
};

const sanitizeName = (name) => (name || 'output').replace(/[^\w.\- ]+/g, '_').trim() || 'output';

async function getPandocModule() {
  if (!pandocModulePromise) {
    pandocModulePromise = import('./pandoc.js');
  }
  return pandocModulePromise;
}

function withTimeout(promise, ms, label) {
  let timer = null;
  return Promise.race([
    promise.finally(() => {
      if (timer) clearTimeout(timer);
    }),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms / 1000} seconds`)), ms);
    }),
  ]);
}

async function verifyOfflineCache() {
  if (!('caches' in window)) {
    return { ok: false, missing: ['Cache Storage unsupported'] };
  }
  const cache = await caches.open(CACHE.name);
  const missing = [];
  for (const asset of OFFLINE_ASSETS) {
    const hit = await cache.match(resolveAsset(asset), { ignoreSearch: true });
    if (!hit) missing.push(asset);
  }
  return { ok: missing.length === 0, missing };
}

async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) {
    setStatus('Service Worker not supported; offline cache disabled.');
    return;
  }
  try {
    setStatus('Caching offline files...');
    const reg = await navigator.serviceWorker.register('./sw.js');
    const activeRegistration = await withTimeout(navigator.serviceWorker.ready, 20000, 'Offline cache setup');
    const cacheState = await verifyOfflineCache();
    if (cacheState.ok) {
      ready = true;
      setStatus(`Offline cache ready. ${reg.scope}`);
    } else {
      ready = false;
      setStatus(`Offline cache incomplete: ${cacheState.missing.join(', ')}`);
      log('Service Worker registered, but the cache is missing one or more assets.', true);
    }
  } catch (err) {
    ready = false;
    setStatus(`Service Worker failed: ${err.message}`);
  }
}

function setFile(selected) {
  file = selected;
  els.convertBtn.disabled = !file;
  if (file) {
    titleDirty = false;
    authorDirty = false;
    els.titleInput.value = file.name.replace(/\.[^.]+$/, '');
    els.authorInput.value = '';
    setStatus(`Loaded ${file.name}`);
  }
}

async function fileToHtmlText(inputFile) {
  return await inputFile.text();
}

function extractArticle(html, fallbackTitle) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');
  let extracted = null;
  if (typeof Readability === 'function') {
    extracted = new Readability(doc).parse();
  }
  if (!extracted || !extracted.content) {
    return {
      title: fallbackTitle,
      html: html,
      byline: '',
      usedReadability: false,
    };
  }
  const wrapper = `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(extracted.title || fallbackTitle)}</title></head><body>${extracted.content}</body></html>`;
  return {
    title: extracted.title || fallbackTitle,
    byline: extracted.byline || extracted.siteName || '',
    html: wrapper,
    usedReadability: true,
  };
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function convertFile() {
  if (!file) return;
  els.convertBtn.disabled = true;
  els.log.textContent = '';
  try {
    setStatus('Reading HTML...');
    const originalHtml = await fileToHtmlText(file);
    const fallbackTitle = file.name.replace(/\.[^.]+$/, '');
    const extracted = extractArticle(originalHtml, fallbackTitle);
    const currentTitle = els.titleInput.value.trim();
    const title = titleDirty
      ? (currentTitle || extracted.title || fallbackTitle)
      : (currentTitle && currentTitle !== fallbackTitle ? currentTitle : extracted.title || fallbackTitle);
    const author = authorDirty
      ? els.authorInput.value.trim()
      : (els.authorInput.value.trim() || extracted.byline || '');

    if (!titleDirty && (!currentTitle || currentTitle === fallbackTitle) && extracted.title) {
      els.titleInput.value = extracted.title;
    }
    if (!authorDirty && !els.authorInput.value.trim() && author) {
      els.authorInput.value = author;
    }

    const { html, usedReadability } = extracted;
    if (usedReadability) {
      log('Readability extracted article body.');
    } else {
      log('Readability did not find a clean article body; converting original HTML.', true);
    }

    const outName = `${sanitizeName(title)}.epub`;

    setStatus('Converting to EPUB...');
    const { convert } = await getPandocModule();
    const files = { [file.name]: new Blob([html], { type: 'text/html' }) };
    const result = await convert(
      {
        from: 'html',
        to: 'epub3',
        standalone: true,
        'input-files': [file.name],
        metadata: {
          title,
          ...(author ? { author: [author] } : {}),
        },
        'output-file': outName,
      },
      null,
      files
    );

    if (result.stderr) log(result.stderr);
    if (result.warnings?.length) {
      for (const warning of result.warnings) {
        log(warning.pretty || warning.message || JSON.stringify(warning));
      }
    }

    const outputBlob = files[outName] || null;
    if (!outputBlob) {
      throw new Error('Pandoc did not return an EPUB file.');
    }
    downloadBlob(outputBlob, outName);
    setStatus(`Downloaded ${outName}`);
  } catch (err) {
    setStatus(`Conversion failed: ${err.message}`);
    log(err.stack || err.message, true);
  } finally {
    els.convertBtn.disabled = !file;
  }
}

els.fileInput.addEventListener('change', (event) => {
  setFile(event.target.files?.[0] || null);
});

els.titleInput.addEventListener('input', () => {
  titleDirty = true;
});

els.authorInput.addEventListener('input', () => {
  authorDirty = true;
});

els.convertBtn.addEventListener('click', convertFile);

els.clearBtn.addEventListener('click', () => {
  file = null;
  titleDirty = false;
  authorDirty = false;
  els.fileInput.value = '';
  els.titleInput.value = '';
  els.authorInput.value = '';
  els.log.textContent = '';
  els.convertBtn.disabled = true;
  setStatus('Cleared.');
});

window.addEventListener('error', (event) => {
  setStatus(`Error: ${event.message}`);
});

await registerServiceWorker();
if (!ready && els.status.textContent === 'Caching offline files...') {
  setStatus('Loaded.');
} else if (!ready && !els.status.textContent.includes('incomplete') && !els.status.textContent.includes('failed')) {
  setStatus('Loaded.');
}
