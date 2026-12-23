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

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.type !== 'YTDM_CHECK_UPDATE') return false;
    checkUpdate(Boolean(msg.force)).then(sendResponse);
    return true;
  });
})();
