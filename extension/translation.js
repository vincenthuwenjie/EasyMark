export function needsTranslation(text, lang = '') {
  if (!text?.trim() || /^zh(?:-|$)/i.test(lang)) return false;
  const words = text.replace(/https?:\/\/\S+|@\w+|\$[A-Za-z]+/g, '').trim();
  if (!words || !/\p{L}/u.test(words)) return false;
  if (lang && !['und', 'zxx', 'qme', 'art', 'qct', 'qst'].includes(lang)) return true;
  // For unknown-language posts, Chinese prose with English product names stays intact.
  if (/\p{Script=Han}/u.test(words) && !/[\u3040-\u30ff\uac00-\ud7af]/u.test(words)) return false;
  return /\p{L}/u.test(words.replace(/\p{Script=Han}/gu, ''));
}

export function translationErrorMessage(error) {
  if (error?.name === 'TimeoutError') return '连接 Google 翻译超时，请稍后重试';
  if (error?.message === 'Failed to fetch' || error?.message === 'fetch failed') return '未能连接 Google 翻译；请检查网络或扩展访问权限';
  return error?.message || String(error);
}

export function checkTranslationManifest(manifest) {
  if (!manifest) return; // Local development page, outside the extension.
  const policy = manifest.content_security_policy?.extension_pages || '';
  if (!manifest.host_permissions?.includes('https://translate.googleapis.com/*') || !policy.includes('connect-src https://translate.googleapis.com')) {
    const error = new Error('当前加载的扩展未启用翻译访问权限。请在 chrome://extensions 重新加载 X Mark，再关闭旧收藏页并重新打开');
    error.stopQueue = true;
    throw error;
  }
}

export async function translateToChinese(text, request = fetch) {
  checkTranslationManifest(globalThis.chrome?.runtime?.getManifest?.());
  const chars = [...text];
  const output = [];
  // Bound query size, and prefer paragraph/sentence boundaries for long posts.
  while (chars.length) {
    let length = Math.min(600, chars.length);
    if (chars.length > length) {
      for (let i = length - 1; i >= 300; i--) {
        if (/[\n.!?。！？]/.test(chars[i])) {length = i + 1; break;}
      }
    }
    const chunk = chars.splice(0, length).join('');
    const query = new URLSearchParams({client: 'gtx', sl: 'auto', tl: 'zh-CN', dt: 't', q: chunk});
    const response = await request(`https://translate.googleapis.com/translate_a/single?${query}`, {
      credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      const error = new Error(response.status === 429 ? 'Google 翻译请求过多（429），请稍后再重试' : `Google 翻译返回 HTTP ${response.status}`);
      error.stopQueue = [401, 403, 429].includes(response.status);
      throw error;
    }
    const payload = await response.json();
    const translated = Array.isArray(payload?.[0]) ? payload[0].map(part => typeof part?.[0] === 'string' ? part[0] : '').join('') : '';
    if (!translated.trim()) throw new Error('翻译服务未返回译文');
    output.push(translated);
  }
  return output.join('');
}

export function createTranslationQueue({cache, persist, onChange = () => {}, translate = translateToChinese, pause = () => new Promise(resolve => setTimeout(resolve, 350))}) {
  const pending = new Map(), failed = new Map();
  let running = false, error = '', completed = 0, retrying = false;
  async function pump() {
    if (running || error) return;
    running = true;
    let consecutiveFailures = 0;
    onChange();
    try {
      while (pending.size) {
        const text = pending.keys().next().value;
        if (!Object.hasOwn(cache, text)) {
          let translated;
          try {translated = await translate(text);}
          catch (failure) {
            const message = translationErrorMessage(failure);
            failed.set(text, message);
            pending.delete(text);
            consecutiveFailures++;
            if (failure.stopQueue || consecutiveFailures >= 3) {error = message; break;}
            onChange();
            if (pending.size) await pause();
            continue;
          }
          // Storage failures stop immediately; do not report an unsaved translation as success.
          await persist(text, translated);
          Object.defineProperty(cache, text, {value: translated, enumerable: true, configurable: true, writable: true});
          completed++;
        }
        consecutiveFailures = 0;
        pending.delete(text);
        onChange();
        if (pending.size) await pause();
      }
    } catch (failure) {
      error = `译文保存未完成：${translationErrorMessage(failure)}`;
    } finally {
      if (!error && failed.size) error = [...failed.values()].at(-1);
      running = false; retrying = false; onChange();
    }
  }
  return {
    enqueue(text, lang = '', known = '') {
      if (known || pending.has(text) || failed.has(text) || Object.hasOwn(cache, text) || !needsTranslation(text, lang)) return;
      pending.set(text, true);
      queueMicrotask(pump);
    },
    retry() {
      if (running) return;
      const remaining = [...failed.keys(), ...pending.keys()];
      failed.clear(); pending.clear();
      for (const text of remaining) if (!Object.hasOwn(cache, text)) pending.set(text, true);
      error = ''; retrying = true;
      // Start synchronously so the click immediately produces visible progress.
      void pump();
    },
    failureFor(text) {return failed.get(text) || '';},
    status() {return {pending: pending.size + failed.size, failed: failed.size, running, retrying, error, completed};},
  };
}
