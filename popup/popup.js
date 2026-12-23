(() => {
  'use strict';

  const CHECKS = ['enabled', 'showAvatar', 'showName', 'showMedia', 'showShadow', 'showComposer', 'virtualComment', 'dimOnPost', 'useTimestamps'];
  const RANGE_KEYS = ['density', 'speed', 'fontScale', 'opacity', 'area', 'maxChars', 'extraFetchLimit'];
  const STATIC_TEXT_IDS = [
    ['lbl-subtitle', 'subtitle'],
    ['lbl-language', 'language'],
    ['lbl-density', 'density'],
    ['lbl-speed', 'speed'],
    ['lbl-fontScale', 'fontScale'],
    ['lbl-opacity', 'opacity'],
    ['lbl-area', 'area'],
    ['lbl-maxChars', 'maxChars'],
    ['lbl-extraFetchLimit', 'extraFetchLimit'],
    ['extraFetchLimit-hint', 'extraFetchHint'],
    ['lbl-launchAnim', 'launchAnim'],
    ['lbl-showAvatar', 'showAvatar'],
    ['lbl-showName', 'showName'],
    ['lbl-showMedia', 'showMedia'],
    ['lbl-showShadow', 'showShadow'],
    ['lbl-showComposer', 'showComposer'],
    ['lbl-virtualComment', 'virtualComment'],
    ['lbl-dimOnPost', 'dimOnPost'],
    ['lbl-useTimestamps', 'useTimestamps'],
    ['reset', 'reset'],
    ['lbl-tipBefore', 'tipBefore'],
    ['lbl-tipAfter', 'tipAfter'],
    ['pvAuthor3', 'previewAuthor3'],
    ['pvText3', 'previewText3'],
  ];
  const $ = (id) => document.getElementById(id);

  let currentLang = 'auto';
  let currentLaunchAnim = 'curved';
  let updateState = null; // null | { checking: true } | response from background
  const t = (key, vars) => ytdmT(currentLang, key, vars);
  const currentVer = (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.getManifest)
    ? chrome.runtime.getManifest().version
    : '1.0.0';

  function renderUpdateUI() {
    const card = $('updateCard');
    const badge = $('verBadge');
    const txt = $('updateText');
    const checkBtn = $('updateCheckBtn');
    const dlBtn = $('updateDownloadBtn');
    const hint = $('updateHint');
    if (!card) return;

    badge.textContent = 'v' + currentVer;
    checkBtn.textContent = updateState && updateState.checking ? t('updateChecking') : t('updateCheck');
    checkBtn.disabled = Boolean(updateState && updateState.checking);

    card.classList.remove('has-update');
    txt.className = 'update-text';
    dlBtn.hidden = true;
    hint.hidden = true;

    if (!updateState || updateState.checking) {
      txt.textContent = updateState && updateState.checking ? t('updateChecking') : '';
      return;
    }

    if (updateState.hasUpdate && updateState.latestVersion) {
      card.classList.add('has-update');
      txt.textContent = t('updateAvailable', { ver: updateState.latestVersion });
      dlBtn.textContent = t('updateDownload', { ver: updateState.latestVersion });
      dlBtn.hidden = false;
      hint.textContent = t('updateHint');
      hint.hidden = false;
    } else if (updateState.ok) {
      txt.textContent = t('updateUpToDate', { ver: currentVer });
      txt.classList.add('is-ok');
    } else {
      txt.textContent = t('updateError');
      txt.classList.add('is-err');
    }
  }

  function requestUpdateCheck(force) {
    if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage) return;
    if (force) {
      updateState = { checking: true };
      renderUpdateUI();
    }
    chrome.runtime.sendMessage({ type: 'YTDM_CHECK_UPDATE', force: Boolean(force) }, (res) => {
      if (chrome.runtime.lastError || !res) {
        if (force) {
          updateState = { ok: false, hasUpdate: false };
          renderUpdateUI();
        }
        return;
      }
      updateState = res;
      renderUpdateUI();
    });
  }

  function renderLangSelect() {
    const sel = $('lang');
    sel.textContent = '';
    for (const item of YTDM_LANGS) {
      const opt = document.createElement('option');
      opt.value = item.code;
      opt.textContent = item.code === 'auto' ? t('langAuto') : item.label;
      sel.appendChild(opt);
    }
    sel.value = currentLang;
  }

  function renderLaunchAnimSelect() {
    const sel = $('launchAnim');
    if (!sel) return;
    sel.textContent = '';
    const opts = [
      { value: 'curved', label: t('launchAnimCurved') },
      { value: 'float', label: t('launchAnimFloat') },
    ];
    for (const item of opts) {
      const opt = document.createElement('option');
      opt.value = item.value;
      opt.textContent = item.label;
      sel.appendChild(opt);
    }
    sel.value = currentLaunchAnim;
  }

  function applyLanguage() {
    document.documentElement.lang = ytdmResolveLang(currentLang);
    for (const [elId, key] of STATIC_TEXT_IDS) {
      const el = $(elId);
      if (el) el.textContent = t(key);
    }
    $('lbl-switch').title = t('toggleTitle');
    $('lang').setAttribute('aria-label', t('language'));
    const la = $('launchAnim');
    if (la) la.setAttribute('aria-label', t('launchAnim'));
    renderLangSelect();
    renderLaunchAnimSelect();
    updateLabels();
    renderUpdateUI();
  }

  function formatRange(key, v) {
    if (key === 'density') return t('densityUnit', { n: v });
    if (key === 'speed') return `${(+v).toFixed(1)}×`;
    if (key === 'fontScale' || key === 'opacity') return `${Math.round(v * 100)}%`;
    if (key === 'area') return t('areaUnit', { n: Math.round(v * 100) });
    if (key === 'maxChars') return t('maxCharsUnit', { n: v });
    if (key === 'extraFetchLimit') return +v <= 0 ? t('extraFetchOff') : t('extraFetchUnit', { n: v });
    return String(v);
  }

  function updateLabels() {
    for (const k of RANGE_KEYS) {
      $(`${k}-out`).textContent = formatRange(k, $(k).value);
    }
    const d = +$('density').value;
    $('density-hint').textContent = t('densityHint', {
      m10: ytdmTargetCount(600, d),
      m60: ytdmTargetCount(3600, d),
    });

    // Xem trước: mỗi bình luận có độ sâu riêng (gần = to, nhanh, rõ; xa = nhỏ, chậm, mờ)
    const showAv = $('showAvatar').checked;
    const showNm = $('showName').checked;
    const previewEl = document.querySelector('.preview');
    if (previewEl) previewEl.classList.toggle('no-shadow', !$('showShadow').checked);
    document.querySelectorAll('.pv-item').forEach((item) => {
      const z = +item.dataset.z;
      const scale = 0.8 + 0.3 * z;
      item.style.setProperty('--f', `${20 * +$('fontScale').value * scale}px`);
      item.style.opacity = String(+$('opacity').value * (0.62 + 0.38 * z));
      item.style.zIndex = String(Math.round(z * 100));
      item.style.animationDuration = `${(7 * (1.3 - 0.55 * z)) / +$('speed').value}s`;
      item.style.animationDelay = `-${item.dataset.delay}s`;
      item.querySelector('.pv-avatar').style.display = showAv ? '' : 'none';
      item.querySelector('.pv-name').style.display = showNm ? '' : 'none';
      const badge = item.querySelector('.pv-badge');
      if (badge) badge.style.display = showNm ? '' : 'none';
      item.querySelector('.pv-head').style.display = showAv || showNm ? '' : 'none';
    });
  }

  function fill(s) {
    currentLang = s.lang || 'auto';
    currentLaunchAnim = s.launchAnim === 'float' ? 'float' : 'curved';
    for (const k of RANGE_KEYS) $(k).value = s[k];
    for (const k of CHECKS) $(k).checked = !!s[k];
    applyLanguage();
  }

  function save(key, value) {
    chrome.storage.sync.set({ [key]: value });
  }

  ytdmLoadSettings().then((s) => {
    fill(s);

    $('lang').addEventListener('change', () => {
      currentLang = $('lang').value;
      applyLanguage();
      save('lang', currentLang);
    });

    $('launchAnim').addEventListener('change', () => {
      currentLaunchAnim = $('launchAnim').value === 'float' ? 'float' : 'curved';
      save('launchAnim', currentLaunchAnim);
    });

    for (const k of RANGE_KEYS) {
      const el = $(k);
      el.addEventListener('input', updateLabels);
      // Lưu khi thả thanh trượt (tránh vượt giới hạn ghi của storage.sync)
      el.addEventListener('change', () => save(k, +el.value));
    }
    for (const k of CHECKS) {
      $(k).addEventListener('change', () => {
        updateLabels();
        save(k, $(k).checked);
      });
    }
    $('reset').addEventListener('click', () => {
      const next = { ...YTDM_DEFAULTS, lang: currentLang };
      chrome.storage.sync.set(next);
      fill(next);
    });

    $('updateCheckBtn').addEventListener('click', () => requestUpdateCheck(true));
    $('updateDownloadBtn').addEventListener('click', () => {
      const url = (updateState && (updateState.downloadUrl || updateState.releaseUrl))
        || 'https://github.com/AleX10019/youtube-danmaku/releases';
      chrome.tabs.create({ url });
    });

    renderUpdateUI();
    requestUpdateCheck(false);
  });
})();
