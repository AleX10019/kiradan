/*
 * Service Worker: tự động kiểm tra bản phát hành mới trên GitHub Releases
 * cho repo AleX10019/youtube-danmaku và gắn badge "NEW" khi có bản mới.
 */
(() => {
  'use strict';

  const GITHUB_REPO = 'AleX10019/youtube-danmaku';
  const RELEASE_API = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;
  const RELEASES_PAGE = `https://github.com/${GITHUB_REPO}/releases`;
  const CACHE_KEY = 'ytdmUpdateCache';
  const ALARM_NAME = 'ytdm-check-update';
  const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 giờ

  function compareVersions(a, b) {
    const pa = String(a || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
    const pb = String(b || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i++) {
      const diff = (pa[i] || 0) - (pb[i] || 0);
      if (diff !== 0) return diff;
    }
    return 0;
  }

  function updateBadge(hasUpdate) {
    try {
      if (hasUpdate) {
        chrome.action.setBadgeText({ text: 'NEW' });
        chrome.action.setBadgeBackgroundColor({ color: '#fb7299' });
        if (chrome.action.setBadgeTextColor) {
          chrome.action.setBadgeTextColor({ color: '#ffffff' });
        }
      } else {
        chrome.action.setBadgeText({ text: '' });
      }
    } catch (_) { /* ignore */ }
  }

  function getCached() {
    return new Promise((resolve) => {
      chrome.storage.local.get({ [CACHE_KEY]: null }, (res) => {
        resolve(res ? res[CACHE_KEY] : null);
      });
    });
  }

  function setCached(data) {
    return new Promise((resolve) => {
      chrome.storage.local.set({ [CACHE_KEY]: data }, () => resolve());
    });
  }

  async function checkUpdate(force = false) {
    const currentVersion = chrome.runtime.getManifest().version;
    const cached = await getCached();
    const now = Date.now();

    if (!force && cached && cached.checkedAt && (now - cached.checkedAt) < CACHE_TTL_MS) {
      const hasUpdate = Boolean(cached.latestVersion && compareVersions(cached.latestVersion, currentVersion) > 0);
      updateBadge(hasUpdate);
      return { ...cached, currentVersion, hasUpdate };
    }

    try {
      const res = await fetch(RELEASE_API, {
        headers: { Accept: 'application/vnd.github+json' },
        cache: 'no-store',
      });

      if (res.status === 404) {
        // Chưa có bản Release nào trên GitHub
        const info = {
          ok: true,
          noRelease: true,
          currentVersion,
          latestVersion: currentVersion,
          hasUpdate: false,
          releaseUrl: RELEASES_PAGE,
          downloadUrl: RELEASES_PAGE,
          checkedAt: now,
        };
        await setCached(info);
        updateBadge(false);
        return info;
      }

      if (!res.ok) {
        throw new Error(`GitHub HTTP ${res.status}`);
      }

      const data = await res.json();
      const rawTag = String(data.tag_name || '').trim();
      const latestVersion = rawTag.replace(/^v/i, '') || currentVersion;
      const hasUpdate = compareVersions(latestVersion, currentVersion) > 0;
      const zipAsset = Array.isArray(data.assets)
        ? data.assets.find((a) => a && typeof a.name === 'string' && /\.zip$/i.test(a.name) && a.browser_download_url)
        : null;

      const info = {
        ok: true,
        noRelease: false,
        currentVersion,
        latestVersion,
        tagName: rawTag || ('v' + latestVersion),
        hasUpdate,
        releaseUrl: data.html_url || RELEASES_PAGE,
        downloadUrl: (zipAsset && zipAsset.browser_download_url) || data.html_url || RELEASES_PAGE,
        checkedAt: now,
      };
      await setCached(info);
      updateBadge(hasUpdate);
      return info;
    } catch (err) {
      return {
        ok: false,
        currentVersion,
        hasUpdate: Boolean(cached && cached.latestVersion && compareVersions(cached.latestVersion, currentVersion) > 0),
        latestVersion: cached ? cached.latestVersion : null,
        releaseUrl: (cached && cached.releaseUrl) || RELEASES_PAGE,
        downloadUrl: (cached && cached.downloadUrl) || RELEASES_PAGE,
        error: String(err && err.message ? err.message : err),
      };
    }
  }

  function ensureAlarm() {
    try {
      chrome.alarms.create(ALARM_NAME, { periodInMinutes: 720 }); // mỗi 12 giờ
    } catch (_) { /* ignore */ }
  }

  chrome.runtime.onInstalled.addListener(() => {
    ensureAlarm();
    checkUpdate(false);
  });

  chrome.runtime.onStartup.addListener(() => {
    ensureAlarm();
    checkUpdate(false);
  });

  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm && alarm.name === ALARM_NAME) {
      checkUpdate(false);
    }
  });

  const translateCache = new Map();
  let googleBlockedUntil = 0;

  function normalizeLangCode(code) {
    if (!code) return '';
    const raw = String(code).trim().toLowerCase().replace(/_/g, '-');
    if (!raw || raw === 'und' || raw === 'unknown') return '';
    if (raw === 'zh' || raw === 'zh-cn' || raw === 'zh-hans' || raw === 'zh-sg') return 'zh-CN';
    if (raw === 'zh-tw' || raw === 'zh-hant' || raw === 'zh-hk') return 'zh-TW';
    return raw.split('-')[0];
  }

  function detectLangByScript(text) {
    const s = String(text || '');
    if (/[\uAC00-\uD7AF\u1100-\u11FF\u3130-\u318F]/.test(s)) return 'ko';
    if (/[\u3040-\u309F\u30A0-\u30FF]/.test(s)) return 'ja';
    if (/[\u4E00-\u9FFF]/.test(s)) return 'zh-CN';
    if (/[ăâđêôơưĂÂĐÊÔƠƯàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/.test(s)) return 'vi';
    if (/[\u0E00-\u0E7F]/.test(s)) return 'th';
    if (/[\u0400-\u04FF]/.test(s)) return 'ru';
    if (/[\u0600-\u06FF]/.test(s)) return 'ar';
    return '';
  }

  function detectSourceLang(text) {
    return new Promise((resolve) => {
      const scriptLang = detectLangByScript(text);
      const finish = (detected) => {
        const norm = normalizeLangCode(detected);
        if (norm) return resolve(norm);
        if (scriptLang) return resolve(scriptLang);
        resolve('en');
      };
      try {
        if (chrome.i18n && typeof chrome.i18n.detectLanguage === 'function') {
          chrome.i18n.detectLanguage(String(text || '').slice(0, 1000), (res) => {
            if (chrome.runtime.lastError || !res || !Array.isArray(res.languages) || !res.languages.length) {
              return finish('');
            }
            const sorted = res.languages.slice().sort((a, b) => (b.percentage || 0) - (a.percentage || 0));
            const top = sorted[0];
            if (top && top.language && (res.isReliable || (top.percentage || 0) >= 45)) {
              return finish(top.language);
            }
            // Với bình luận ngắn (vài chữ), ưu tiên nhận diện theo bộ ký tự Unicode
            if (scriptLang) return resolve(scriptLang);
            finish(top ? top.language : '');
          });
          return;
        }
      } catch (_) { /* ignore */ }
      finish('');
    });
  }

  function splitChunks(text, maxLen = 400) {
    const lines = String(text || '').split('\n');
    const chunks = [];
    let buf = '';
    for (const line of lines) {
      const candidate = buf ? (buf + '\n' + line) : line;
      if (candidate.length <= maxLen) {
        buf = candidate;
      } else {
        if (buf) {
          chunks.push(buf);
          buf = '';
        }
        if (line.length <= maxLen) {
          buf = line;
        } else {
          for (let i = 0; i < line.length; i += maxLen) {
            chunks.push(line.slice(i, i + maxLen));
          }
        }
      }
    }
    if (buf) chunks.push(buf);
    return chunks.length ? chunks : [String(text || '').slice(0, maxLen)];
  }

  async function translateViaGoogle(clean, sl, tl) {
    if (Date.now() < googleBlockedUntil) return null;
    try {
      const url = 'https://translate.googleapis.com/translate_a/single?client=gtx&dt=t&sl='
        + encodeURIComponent(sl || 'auto')
        + '&tl=' + encodeURIComponent(tl)
        + '&q=' + encodeURIComponent(clean.slice(0, 1500));
      // redirect: 'manual' ngăn Chrome tự theo 302 sang google.com/sorry (tránh log lỗi CORS trong chrome://extensions)
      const res = await fetch(url, { cache: 'no-store', redirect: 'manual' });
      if (res.type === 'opaqueredirect' || res.status === 429 || res.status === 403 || (res.status >= 300 && res.status < 400)) {
        googleBlockedUntil = Date.now() + 10 * 60 * 1000;
        return null;
      }
      if (!res.ok) return null;
      const data = await res.json();
      const segs = Array.isArray(data && data[0]) ? data[0] : [];
      const out = segs.map((s) => (Array.isArray(s) && typeof s[0] === 'string' ? s[0] : '')).join('').trim();
      return out || null;
    } catch (_) {
      return null;
    }
  }

  async function translateViaMyMemory(clean, sl, tl) {
    const src = sl === 'zh-CN' ? 'zh-CN' : (sl || 'en');
    const dst = tl === 'zh-CN' ? 'zh-CN' : tl;
    if (src.toLowerCase() === dst.toLowerCase()) return clean;
    const chunks = splitChunks(clean, 380);
    const results = [];
    for (const ch of chunks) {
      if (!ch.trim()) {
        results.push(ch);
        continue;
      }
      const url = 'https://api.mymemory.translated.net/get?q='
        + encodeURIComponent(ch)
        + '&langpair=' + encodeURIComponent(`${src}|${dst}`);
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) return null;
      const data = await res.json();
      const t = data && data.responseData && typeof data.responseData.translatedText === 'string'
        ? data.responseData.translatedText.trim()
        : '';
      if (!t || /^PLEASE SELECT TWO DISTINCT LANGUAGES/i.test(t) || /^INVALID LANGUAGE PAIR/i.test(t) || /^MYMEMORY WARNING/i.test(t)) {
        return null;
      }
      results.push(t);
    }
    return results.join('\n').trim() || null;
  }

  async function translateText(text, targetLang) {
    const clean = String(text || '').trim();
    if (!clean) return { ok: false };
    const tl = targetLang === 'zh' ? 'zh-CN' : (targetLang || 'vi');
    const sl = await detectSourceLang(clean);
    const cacheKey = `${sl}|${tl}|${clean}`;
    if (translateCache.has(cacheKey)) {
      return { ok: true, translatedText: translateCache.get(cacheKey), sourceLang: sl, targetLang: tl };
    }
    try {
      // Nếu bình luận đã đúng ngôn ngữ đích thì trả về ngay không cần gọi mạng
      if (sl && sl.toLowerCase() === tl.toLowerCase()) {
        return { ok: true, translatedText: clean, sourceLang: sl, targetLang: tl };
      }
      // Ưu tiên MyMemory Neural MT (ổn định, hỗ trợ CORS chuẩn, không bao giờ redirect sang /sorry)
      let out = await translateViaMyMemory(clean, sl, tl);
      if (!out) {
        out = await translateViaGoogle(clean, sl, tl);
      }
      if (!out) return { ok: false };
      translateCache.set(cacheKey, out);
      if (translateCache.size > 300) translateCache.delete(translateCache.keys().next().value);
      return { ok: true, translatedText: out, sourceLang: sl, targetLang: tl };
    } catch (err) {
      return { ok: false, error: String(err && err.message ? err.message : err) };
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg) return false;
    if (msg.type === 'YTDM_CHECK_UPDATE') {
      checkUpdate(Boolean(msg.force)).then(sendResponse);
      return true;
    }
    if (msg.type === 'YTDM_TRANSLATE') {
      translateText(msg.text, msg.targetLang).then(sendResponse);
      return true;
    }
    return false;
  });
})();
