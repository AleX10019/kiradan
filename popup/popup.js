(() => {
  'use strict';

  const CHECKS = ['enabled', 'showAvatar', 'showName', 'showMedia', 'showShadow', 'highlightComments', 'depthOfField', 'showComposer', 'virtualComment', 'dimOnPost', 'soundEffects', 'useTimestamps', 'showHeatmap', 'borrowLikeBar', 'borrowLikeSfx', 'extraIncludeText', 'extraIncludeTimestamps', 'extraIncludeMedia'];
  const RANGE_KEYS = ['density', 'speed', 'fontScale', 'opacity', 'area', 'maxChars', 'extraFetchLimit', 'dofBlur'];
  const COLOR_KEYS = ['heatmapColorBase', 'heatmapColorTop1', 'heatmapColorTop2', 'heatmapColorTop3'];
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
    ['lbl-extraFilter', 'extraFilterLabel'],
    ['lbl-extraIncludeText', 'extraIncludeText'],
    ['lbl-extraIncludeTimestamps', 'extraIncludeTimestamps'],
    ['lbl-extraIncludeMedia', 'extraIncludeMedia'],
    ['extraFetchLimit-hint', 'extraFetchHint'],
    ['lbl-launchAnim', 'launchAnim'],
    ['lbl-showAvatar', 'showAvatar'],
    ['lbl-showName', 'showName'],
    ['lbl-showMedia', 'showMedia'],
    ['lbl-showShadow', 'showShadow'],
    ['lbl-highlightComments', 'highlightComments'],
    ['lbl-depthOfField', 'depthOfField'],
    ['lbl-dofBlur', 'dofBlur'],
    ['lbl-showComposer', 'showComposer'],
    ['lbl-virtualComment', 'virtualComment'],
    ['lbl-dimOnPost', 'dimOnPost'],
    ['lbl-soundEffects', 'soundEffects'],
    ['lbl-useTimestamps', 'useTimestamps'],
    ['lbl-showHeatmap', 'showHeatmap'],
    ['lbl-heatmapPeakColors', 'heatmapPeakColors'],
    ['lbl-heatmapBaseLabel', 'heatmapBaseLabel'],
    ['lbl-borrowLikeBar', 'borrowLikeBar'],
    ['lbl-borrowLikeSfx', 'borrowLikeSfx'],
    ['lbl-tabSettings', 'tabSettings'],
    ['lbl-tabProfiles', 'tabProfiles'],
    ['createProfileBtn', 'btnSaveNew'],
    ['lbl-activeProfile', 'lblActiveProfile'],
    ['updateActiveProfileBtn', 'btnUpdate'],
    ['exportProfilesBtn', 'btnExportJson'],
    ['lbl-importJson', 'btnImportJson'],
    ['reset', 'reset'],
    ['lbl-tipBefore', 'tipBefore'],
    ['lbl-tipAfter', 'tipAfter'],
    ['pvAuthor3', 'previewAuthor3'],
    ['pvText3', 'previewText3'],
  ];
  const $ = (id) => document.getElementById(id);

  const PROFILES_KEY = 'ytdmProfilesStore';
  const MAX_PROFILES = 40;
  let currentLang = 'auto';
  let currentLaunchAnim = 'curved';
  let updateState = null; // null | { checking: true } | response from background
  let extraStatus = null; // null | { state: 'loading'|'done', cur, total, added, ts }
  let profilesStore = { activeProfileId: null, items: [] };
  let editingProfileId = null;
  let pendingDeleteId = null;
  let pendingDeleteTimer = 0;
  let feedbackTimer = 0;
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

  function renderExtraStatus() {
    const box = $('extraStatus');
    const txt = $('extraStatusText');
    const bar = $('extraStatusBar');
    const fill = $('extraStatusFill');
    if (!box || !txt) return;

    const st = extraStatus;
    const isFresh = st && st.ts && (Date.now() - st.ts < 20 * 60 * 1000);
    if (!st || !isFresh || (st.state !== 'loading' && st.state !== 'done')) {
      box.hidden = true;
      box.classList.remove('is-loading', 'is-done');
      return;
    }

    box.hidden = false;
    box.classList.toggle('is-loading', st.state === 'loading');
    box.classList.toggle('is-done', st.state === 'done');

    if (st.state === 'loading') {
      const cur = Math.max(0, Number(st.cur) || 0);
      const total = Math.max(1, Number(st.total) || 1);
      const added = Math.max(0, Number(st.added) || 0);
      txt.textContent = t('toastExtraLoading', { cur, total, added });
      if (bar && fill) {
        bar.hidden = false;
        const pct = Math.max(3, Math.min(100, Math.round((cur / total) * 100)));
        fill.style.width = `${pct}%`;
      }
    } else {
      const scanned = Math.max(0, Number(st.cur) || 0);
      const added = Math.max(0, Number(st.added) || 0);
      txt.textContent = t('extraStatusDone', { scanned, added });
      if (bar) bar.hidden = true;
    }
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
    const pInp = $('profileNameInput');
    if (pInp) pInp.placeholder = t('profilePlaceholder');
    const updActiveBtn = $('updateActiveProfileBtn');
    if (updActiveBtn) updActiveBtn.title = t('titleUpdateActive');
    renderLangSelect();
    renderLaunchAnimSelect();
    updateLabels();
    renderExtraStatus();
    renderProfiles();
    renderUpdateUI();
  }

  function formatRange(key, v) {
    if (key === 'density') return t('densityUnit', { n: v });
    if (key === 'speed') return `${(+v).toFixed(1)}×`;
    if (key === 'fontScale' || key === 'opacity') return `${Math.round(v * 100)}%`;
    if (key === 'area') return t('areaUnit', { n: Math.round(v * 100) });
    if (key === 'maxChars') return t('maxCharsUnit', { n: v });
    if (key === 'extraFetchLimit') return +v <= 0 ? t('extraFetchOff') : t('extraFetchUnit', { n: v });
    if (key === 'dofBlur') return `${(+v).toFixed(1)} px`;
    return String(v);
  }

  function updateLabels() {
    for (const k of RANGE_KEYS) {
      $(`${k}-out`).textContent = formatRange(k, $(k).value);
    }
    const dofOn = $('depthOfField') && $('depthOfField').checked;
    const dofWrap = $('dofBlurWrap');
    if (dofWrap) dofWrap.hidden = !dofOn;
    const hmColorsWrap = $('heatmapColorsWrap');
    if (hmColorsWrap) hmColorsWrap.hidden = !($('showHeatmap') && $('showHeatmap').checked);
    const dofVal = $('dofBlur') ? +$('dofBlur').value : 2.2;
    const d = +$('density').value;
    $('density-hint').textContent = t('densityHint', {
      m10: ytdmTargetCount(600, d),
      m60: ytdmTargetCount(3600, d),
    });

    // Xem trước: mỗi bình luận có độ sâu riêng (gần = to, nhanh, rõ; xa = nhỏ, chậm, mờ DoF)
    const showAv = $('showAvatar').checked;
    const showNm = $('showName').checked;
    const previewEl = document.querySelector('.preview');
    if (previewEl) {
      previewEl.classList.toggle('no-shadow', !$('showShadow').checked);
      previewEl.classList.toggle('no-highlight', $('highlightComments') && !$('highlightComments').checked);
    }
    document.querySelectorAll('.pv-item').forEach((item) => {
      const z = +item.dataset.z;
      const scale = 0.8 + 0.3 * z;
      item.style.setProperty('--f', `${20 * +$('fontScale').value * scale}px`);
      item.style.opacity = String(+$('opacity').value * (0.62 + 0.38 * z));
      item.style.filter = dofOn && z < 0.99 ? `blur(${((1 - z) * dofVal).toFixed(2)}px)` : '';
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
    for (const k of COLOR_KEYS) {
      const cEl = $(k);
      if (cEl) cEl.value = s[k] || YTDM_DEFAULTS[k];
    }
    applyLanguage();
  }

  function save(key, value) {
    try {
      const p = chrome.storage.sync.set({ [key]: value });
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (_) { /* ignore */ }
  }

  /* ---------- Quản lý Hồ sơ (lưu ở storage.local để không gây quá tải sync / treo YouTube) ---------- */
  function readCurrentSettingsFromUI() {
    const raw = {
      lang: currentLang,
      launchAnim: currentLaunchAnim,
    };
    for (const k of RANGE_KEYS) raw[k] = +$(k).value;
    for (const k of CHECKS) raw[k] = $(k).checked;
    for (const k of COLOR_KEYS) {
      const cEl = $(k);
      if (cEl) raw[k] = cEl.value;
    }
    return ytdmSanitizeSettings(raw);
  }

  function sanitizeProfileName(name, fallback) {
    const cleaned = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 36);
    return cleaned || fallback;
  }

  function createProfileId() {
    return 'p_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
  }

  function sanitizeProfilesStore(raw) {
    const out = { activeProfileId: null, items: [] };
    if (!raw || typeof raw !== 'object') return out;
    const seen = new Set();
    const list = Array.isArray(raw.items) ? raw.items : [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      if (out.items.length >= MAX_PROFILES) break;
      const id = (typeof item.id === 'string' && item.id.trim()) ? item.id.trim().slice(0, 48) : createProfileId();
      if (seen.has(id)) continue;
      seen.add(id);
      out.items.push({
        id,
        name: sanitizeProfileName(item.name, t('defaultProfileName', { n: out.items.length + 1 })),
        updatedAt: Number(item.updatedAt) || Date.now(),
        settings: ytdmSanitizeSettings(item.settings),
      });
    }
    if (typeof raw.activeProfileId === 'string' && seen.has(raw.activeProfileId)) {
      out.activeProfileId = raw.activeProfileId;
    }
    return out;
  }

  function persistProfilesStore() {
    try {
      chrome.storage.local.set({ [PROFILES_KEY]: profilesStore });
    } catch (_) { /* ignore */ }
  }

  function showProfileFeedback(msg, isErr = false) {
    const el = $('profileFeedback');
    if (!el) return;
    el.textContent = msg;
    el.classList.toggle('is-err', !!isErr);
    if (feedbackTimer) clearTimeout(feedbackTimer);
    feedbackTimer = setTimeout(() => {
      if (el) el.textContent = '';
    }, 3200);
  }

  function formatProfileSummary(s) {
    const clean = ytdmSanitizeSettings(s);
    const den = `${clean.density}/m`;
    const spd = `${clean.speed.toFixed(1)}×`;
    const font = `${Math.round(clean.fontScale * 100)}%`;
    const area = `${Math.round(clean.area * 100)}%`;
    return `${den} · ${spd} · ${font} · ${area}`;
  }

  function applyProfileSettings(profSettings) {
    const cur = readCurrentSettingsFromUI();
    const next = ytdmSanitizeSettings({
      ...profSettings,
      lang: cur.lang,
      enabled: cur.enabled,
    });
    fill(next);
    // Chỉ ghi đúng 1 lần các khóa thay đổi để tránh spam storage.sync
    const diff = {};
    let hasDiff = false;
    for (const k of Object.keys(YTDM_DEFAULTS)) {
      if (next[k] !== cur[k]) {
        diff[k] = next[k];
        hasDiff = true;
      }
    }
    if (hasDiff) {
      chrome.storage.sync.set(diff);
    }
  }

  function createNewProfile(rawName) {
    const name = sanitizeProfileName(rawName, t('defaultProfileName', { n: profilesStore.items.length + 1 }));
    const item = {
      id: createProfileId(),
      name,
      updatedAt: Date.now(),
      settings: readCurrentSettingsFromUI(),
    };
    profilesStore.items.unshift(item);
    if (profilesStore.items.length > MAX_PROFILES) {
      profilesStore.items.length = MAX_PROFILES;
    }
    profilesStore.activeProfileId = item.id;
    persistProfilesStore();
    renderProfiles();
    showProfileFeedback(t('msgProfileCreated', { name: item.name }));
  }

  function applyProfileById(id) {
    const prof = profilesStore.items.find((p) => p.id === id);
    if (!prof) return;
    profilesStore.activeProfileId = prof.id;
    persistProfilesStore();
    applyProfileSettings(prof.settings);
    renderProfiles();
    showProfileFeedback(t('msgProfileApplied', { name: prof.name }));
  }

  function updateProfileById(id) {
    const prof = profilesStore.items.find((p) => p.id === id);
    if (!prof) return;
    prof.settings = readCurrentSettingsFromUI();
    prof.updatedAt = Date.now();
    profilesStore.activeProfileId = prof.id;
    persistProfilesStore();
    renderProfiles();
    showProfileFeedback(t('msgProfileUpdated', { name: prof.name }));
  }

  function renameProfileById(id, nextName) {
    const prof = profilesStore.items.find((p) => p.id === id);
    editingProfileId = null;
    if (!prof) {
      renderProfiles();
      return;
    }
    const clean = sanitizeProfileName(nextName, prof.name);
    if (clean !== prof.name) {
      prof.name = clean;
      prof.updatedAt = Date.now();
      persistProfilesStore();
      showProfileFeedback(t('msgProfileRenamed', { name: clean }));
    }
    renderProfiles();
  }

  function deleteProfileById(id) {
    const idx = profilesStore.items.findIndex((p) => p.id === id);
    pendingDeleteId = null;
    if (idx < 0) return;
    const [removed] = profilesStore.items.splice(idx, 1);
    if (profilesStore.activeProfileId === id) profilesStore.activeProfileId = null;
    if (editingProfileId === id) editingProfileId = null;
    persistProfilesStore();
    renderProfiles();
    showProfileFeedback(t('msgProfileDeleted', { name: removed.name }));
  }

  function renderProfiles() {
    const listEl = $('profilesList');
    const activeBar = $('activeProfileBar');
    const activeNameEl = $('activeProfileName');
    if (!listEl) return;

    const activeProf = profilesStore.items.find((p) => p.id === profilesStore.activeProfileId) || null;
    if (activeBar && activeNameEl) {
      activeBar.hidden = !activeProf;
      if (activeProf) activeNameEl.textContent = activeProf.name;
    }

    listEl.textContent = '';
    if (!profilesStore.items.length) {
      const empty = document.createElement('div');
      empty.className = 'profile-empty';
      empty.textContent = t('profilesEmpty');
      listEl.appendChild(empty);
      return;
    }

    for (const prof of profilesStore.items) {
      const card = document.createElement('div');
      card.className = 'profile-card' + (prof.id === profilesStore.activeProfileId ? ' active' : '');

      const main = document.createElement('div');
      main.className = 'profile-main';

      if (editingProfileId === prof.id) {
        const inp = document.createElement('input');
        inp.type = 'text';
        inp.className = 'profile-rename-input';
        inp.maxLength = 36;
        inp.value = prof.name;
        inp.addEventListener('click', (e) => e.stopPropagation());
        inp.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            renameProfileById(prof.id, inp.value);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            editingProfileId = null;
            renderProfiles();
          }
        });
        inp.addEventListener('blur', () => {
          if (editingProfileId === prof.id) renameProfileById(prof.id, inp.value);
        });
        main.appendChild(inp);
        setTimeout(() => { inp.focus(); inp.select(); }, 0);
      } else {
        const title = document.createElement('div');
        title.className = 'profile-name';
        title.textContent = prof.name;
        const meta = document.createElement('div');
        meta.className = 'profile-meta';
        meta.textContent = formatProfileSummary(prof.settings);
        main.append(title, meta);
        main.title = t('titleApplyProfile');
        main.addEventListener('click', () => applyProfileById(prof.id));
      }

      const actions = document.createElement('div');
      actions.className = 'profile-actions';

      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'profile-mini-btn';
      saveBtn.textContent = t('btnCardSave');
      saveBtn.title = t('titleSaveOverwrite');
      saveBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        updateProfileById(prof.id);
      });

      const renBtn = document.createElement('button');
      renBtn.type = 'button';
      renBtn.className = 'profile-mini-btn';
      renBtn.textContent = t('btnCardRename');
      renBtn.title = t('titleRenameProfile');
      renBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        editingProfileId = editingProfileId === prof.id ? null : prof.id;
        pendingDeleteId = null;
        renderProfiles();
      });

      const isConfirm = pendingDeleteId === prof.id;
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'profile-mini-btn danger' + (isConfirm ? ' confirming' : '');
      delBtn.textContent = isConfirm ? t('btnCardConfirmDel') : '✕';
      delBtn.title = isConfirm ? t('titleConfirmDelete') : t('titleDeleteProfile');
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (pendingDeleteId === prof.id) {
          if (pendingDeleteTimer) clearTimeout(pendingDeleteTimer);
          deleteProfileById(prof.id);
        } else {
          pendingDeleteId = prof.id;
          if (pendingDeleteTimer) clearTimeout(pendingDeleteTimer);
          pendingDeleteTimer = setTimeout(() => {
            pendingDeleteId = null;
            renderProfiles();
          }, 3000);
          renderProfiles();
        }
      });

      actions.append(saveBtn, renBtn, delBtn);
      card.append(main, actions);
      listEl.appendChild(card);
    }
  }

  function exportProfilesJson() {
    const payload = {
      app: 'KiraDan',
      version: 1,
      exportedAt: new Date().toISOString(),
      currentSettings: readCurrentSettingsFromUI(),
      activeProfileId: profilesStore.activeProfileId,
      items: profilesStore.items,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'kiradan-profiles.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showProfileFeedback(t('msgProfileExported', { count: profilesStore.items.length }));
  }

  function importProfilesJson(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || '{}'));
        if (parsed && Array.isArray(parsed.items)) {
          const clean = sanitizeProfilesStore(parsed);
          const existingById = new Map(profilesStore.items.map((p) => [p.id, p]));
          let count = 0;
          for (const item of clean.items) {
            if (existingById.has(item.id)) {
              const target = existingById.get(item.id);
              target.name = item.name;
              target.settings = item.settings;
              target.updatedAt = Date.now();
            } else {
              profilesStore.items.unshift(item);
            }
            count++;
          }
          if (profilesStore.items.length > MAX_PROFILES) {
            profilesStore.items.length = MAX_PROFILES;
          }
          if (count === 0 && parsed.currentSettings && typeof parsed.currentSettings === 'object') {
            const single = ytdmSanitizeSettings(parsed.currentSettings);
            const item = {
              id: createProfileId(),
              name: sanitizeProfileName(file.name.replace(/\.json$/i, ''), t('importedProfileName')),
              updatedAt: Date.now(),
              settings: single,
            };
            profilesStore.items.unshift(item);
            profilesStore.activeProfileId = item.id;
            persistProfilesStore();
            applyProfileSettings(single);
            renderProfiles();
            showProfileFeedback(t('msgProfileImportedApplied', { name: item.name }));
            return;
          }
          persistProfilesStore();
          renderProfiles();
          showProfileFeedback(t('msgProfileImportedCount', { count }));
        } else if (parsed && typeof parsed === 'object' && ('density' in parsed || 'speed' in parsed || 'fontScale' in parsed)) {
          const single = ytdmSanitizeSettings(parsed);
          const item = {
            id: createProfileId(),
            name: sanitizeProfileName(file.name.replace(/\.json$/i, ''), t('importedProfileName')),
            updatedAt: Date.now(),
            settings: single,
          };
          profilesStore.items.unshift(item);
          if (profilesStore.items.length > MAX_PROFILES) profilesStore.items.length = MAX_PROFILES;
          profilesStore.activeProfileId = item.id;
          persistProfilesStore();
          applyProfileSettings(single);
          renderProfiles();
          showProfileFeedback(t('msgProfileImportedApplied', { name: item.name }));
        } else {
          showProfileFeedback(t('msgProfileInvalidJson'), true);
        }
      } catch (_) {
        showProfileFeedback(t('msgProfileReadError'), true);
      }
    };
    reader.readAsText(file);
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
    const colorSaveTimers = {};
    for (const k of COLOR_KEYS) {
      const cEl = $(k);
      if (!cEl) continue;
      cEl.addEventListener('input', () => {
        clearTimeout(colorSaveTimers[k]);
        colorSaveTimers[k] = setTimeout(() => {
          colorSaveTimers[k] = 0;
          save(k, cEl.value);
        }, 280);
      });
      cEl.addEventListener('change', () => {
        clearTimeout(colorSaveTimers[k]);
        colorSaveTimers[k] = 0;
        save(k, cEl.value);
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
        || 'https://github.com/AleX10019/kiradan/releases';
      chrome.tabs.create({ url });
    });

    // Chuyển tab Cài đặt / Hồ sơ
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.tab;
        document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === target));
        document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.dataset.panel === target));
      });
    });

    const pInput = $('profileNameInput');
    const createBtn = $('createProfileBtn');
    if (createBtn && pInput) {
      const doCreate = () => {
        createNewProfile(pInput.value);
        pInput.value = '';
      };
      createBtn.addEventListener('click', doCreate);
      pInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          doCreate();
        }
      });
    }
    const updActiveBtn = $('updateActiveProfileBtn');
    if (updActiveBtn) {
      updActiveBtn.addEventListener('click', () => {
        if (profilesStore.activeProfileId) updateProfileById(profilesStore.activeProfileId);
      });
    }
    const expBtn = $('exportProfilesBtn');
    if (expBtn) expBtn.addEventListener('click', exportProfilesJson);
    const impInput = $('importProfilesInput');
    if (impInput) {
      impInput.addEventListener('change', () => {
        const file = impInput.files && impInput.files[0];
        if (file) importProfilesJson(file);
        impInput.value = '';
      });
    }

    renderUpdateUI();
    requestUpdateCheck(false);

    try {
      chrome.storage.local.get({ ytdmExtraStatus: null, [PROFILES_KEY]: null }, (res) => {
        extraStatus = (res && res.ytdmExtraStatus) || null;
        profilesStore = sanitizeProfilesStore(res && res[PROFILES_KEY]);
        renderExtraStatus();
        renderProfiles();
      });
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && changes.ytdmExtraStatus) {
          extraStatus = changes.ytdmExtraStatus.newValue || null;
          renderExtraStatus();
        }
      });
    } catch (_) { /* ignore */ }
  });
})();
