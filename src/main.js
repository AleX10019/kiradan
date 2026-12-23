/* Điều phối: theo dõi chuyển trang YouTube (SPA), vừa tải vừa chạy, nhập & đăng bình luận thật. */
(() => {
  'use strict';
  if (window.__ytdmLoaded) return;
  window.__ytdmLoaded = true;

  let settings = { ...YTDM_DEFAULTS };
  let renderer = null;
  let currentVid = null;
  let scheduledVid = null;
  let loadAbort = null;
  let toastEl = null;
  let toastTimer = 0;
  let cachedProfile = { author: '', avatar: '' };
  const stores = new Map();
  const userComments = new Map(); // videoId → [{ id, text, author, avatar, time, laneFrac }]

  const t = (key, vars) => ytdmT(settings.lang, key, vars);

  const getVideoId = () => (location.pathname === '/watch'
    ? new URLSearchParams(location.search).get('v')
    : null);
  const getPlayer = () => document.querySelector('#movie_player.html5-video-player')
    || document.querySelector('.html5-video-player');

  const fmtDuration = (sec) => {
    sec = Math.round(sec);
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
  };

  function waitFor(fn, timeout, signal, interval = 300) {
    return new Promise((resolve, reject) => {
      const t0 = Date.now();
      const step = async () => {
        if (signal && signal.aborted) return reject(new DOMException('Aborted', 'AbortError'));
        let v = null;
        try { v = await fn(); } catch (_) { v = null; }
        if (v) return resolve(v);
        if (Date.now() - t0 > timeout) return resolve(null);
        setTimeout(step, interval);
      };
      step();
    });
  }

  /* ---------- Thông tin tài khoản hiện tại (avatar & tên hiển thị) ---------- */
  function loadCachedProfile() {
    try {
      chrome.storage.local.get({ ytdmProfile: null }, (res) => {
        if (res && res.ytdmProfile) {
          cachedProfile = {
            author: res.ytdmProfile.author || '',
            avatar: res.ytdmProfile.avatar || '',
          };
        }
      });
    } catch (_) { /* ignore */ }
  }

  function saveProfile(author, avatar) {
    const nextAuthor = author || cachedProfile.author;
    const nextAvatar = avatar || cachedProfile.avatar;
    if (nextAuthor === cachedProfile.author && nextAvatar === cachedProfile.avatar) return;
    cachedProfile = { author: nextAuthor, avatar: nextAvatar };
    try {
      chrome.storage.local.set({ ytdmProfile: cachedProfile });
    } catch (_) { /* ignore */ }
  }

  function getCurrentUserProfile(vid) {
    const store = vid ? stores.get(vid) : null;
    const domAvatar = (document.querySelector('#avatar-btn img, ytd-topbar-menu-button-renderer #avatar-btn img, ytd-comment-simplebox-renderer #author-thumbnail img') || {}).src || '';
    const avatar = (store && store.userAvatar) || domAvatar || cachedProfile.avatar || '';
    const author = (store && store.userAuthor) || cachedProfile.author || t('you');
    if (avatar && !cachedProfile.avatar) saveProfile('', avatar);
    return { author, avatar };
  }

  function getOrCreateStore(vid) {
    let store = stores.get(vid);
    if (!store) {
      store = new YtdmCommentStore(vid);
      stores.set(vid, store);
      if (stores.size > 15) stores.delete(stores.keys().next().value);
    }
    return store;
  }

  /* ---------- Toast ---------- */
  function toast(msg, ms = 2500) {
    const p = getPlayer();
    if (!p) return;
    if (!toastEl || !p.contains(toastEl)) {
      toastEl = document.createElement('div');
      toastEl.className = 'ytdm-toast';
      p.appendChild(toastEl);
    }
    toastEl.textContent = '💬 ' + msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    if (ms > 0) toastTimer = setTimeout(() => toastEl && toastEl.classList.remove('show'), ms);
  }
  function hideToast() {
    clearTimeout(toastTimer);
    if (toastEl) toastEl.classList.remove('show');
  }

  /* ---------- Nút bật/tắt trên thanh điều khiển ---------- */
  function buildToggleIcon() {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 36 36');
    svg.setAttribute('width', '100%');
    svg.setAttribute('height', '100%');

    const g = document.createElementNS(NS, 'g');
    g.setAttribute('class', 'ytdm-glyph');
    const rect = document.createElementNS(NS, 'rect');
    Object.entries({ x: 8, y: 9, width: 20, height: 18, rx: 4, fill: 'none', stroke: '#fff', 'stroke-width': 2 })
      .forEach(([k, v]) => rect.setAttribute(k, v));
    const text = document.createElementNS(NS, 'text');
    Object.entries({ x: 18, y: 23, 'text-anchor': 'middle', 'font-size': 12, 'font-weight': 700, fill: '#fff' })
      .forEach(([k, v]) => text.setAttribute(k, v));
    text.setAttribute('font-family', 'Microsoft YaHei, PingFang SC, Noto Sans CJK SC, sans-serif');
    text.textContent = '弹';
    g.append(rect, text);

    const slash = document.createElementNS(NS, 'line');
    Object.entries({ x1: 7, y1: 29, x2: 29, y2: 7, stroke: '#ff4e45', 'stroke-width': 2.5, 'stroke-linecap': 'round' })
      .forEach(([k, v]) => slash.setAttribute(k, v));
    slash.setAttribute('class', 'ytdm-slash');

    svg.append(g, slash);
    return svg;
  }

  function ensureToggle(player) {
    const controls = player.querySelector('.ytp-right-controls');
    if (!controls) return;
    const rcLeft = controls.querySelector(':scope > .ytp-right-controls-left');
    const host = (rcLeft && rcLeft.offsetWidth > 0) ? rcLeft : controls;
    let btn = controls.querySelector('.ytdm-toggle');
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ytp-button ytdm-toggle';
      btn.appendChild(buildToggleIcon());
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        try {
          chrome.storage.sync.set({ enabled: !settings.enabled });
        } catch (_) { /* tab cũ sau khi reload extension */ }
      });
      const composer = host.querySelector(':scope > .ytdm-composer');
      if (composer) composer.after(btn);
      else host.prepend(btn);
    }
    btn.classList.toggle('ytdm-off', !settings.enabled);
    const label = settings.enabled ? t('btnTurnOff') : t('btnTurnOn');
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.setAttribute('aria-pressed', String(!!settings.enabled));
  }

  /* ---------- Ô nhập bình luận nằm trực tiếp trong pill .ytp-right-controls gốc của YouTube ---------- */
  function buildSendIcon() {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '15');
    svg.setAttribute('height', '15');
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', 'M12 19V5M6 11l6-6 6 6');
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '2.6');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(path);
    return svg;
  }

  function buildVirtualIcon() {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '15');
    svg.setAttribute('height', '15');
    // Icon bóng ma dễ thương (bình luận ảo — chỉ bay trên video, không đăng thật)
    const body = document.createElementNS(NS, 'path');
    body.setAttribute('class', 'ytdm-ghost-body');
    Object.entries({
      d: 'M12 3.5c-4.1 0-7 3.1-7 7.3v8.4c0 .6.7.9 1.1.5l2-1.8c.4-.3.9-.3 1.3 0l1.9 1.6c.4.3 1 .3 1.4 0l1.9-1.6c.4-.3.9-.3 1.3 0l2 1.8c.4.4 1.1.1 1.1-.5v-8.4c0-4.2-2.9-7.3-7-7.3z',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': 2,
      'stroke-linejoin': 'round',
    }).forEach(([k, v]) => body.setAttribute(k, v));
    const eyeL = document.createElementNS(NS, 'circle');
    eyeL.setAttribute('class', 'ytdm-ghost-eye');
    Object.entries({ cx: 9.5, cy: 10.6, r: 1.15, fill: 'currentColor' })
      .forEach(([k, v]) => eyeL.setAttribute(k, v));
    const eyeR = document.createElementNS(NS, 'circle');
    eyeR.setAttribute('class', 'ytdm-ghost-eye');
    Object.entries({ cx: 14.5, cy: 10.6, r: 1.15, fill: 'currentColor' })
      .forEach(([k, v]) => eyeR.setAttribute(k, v));
    svg.append(body, eyeL, eyeR);
    return svg;
  }

  function buildTimestampIcon() {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '15');
    svg.setAttribute('height', '15');
    const circle = document.createElementNS(NS, 'circle');
    Object.entries({ cx: 12, cy: 12, r: 8.5, fill: 'none', stroke: 'currentColor', 'stroke-width': 2.1 })
      .forEach(([k, v]) => circle.setAttribute(k, v));
    const hands = document.createElementNS(NS, 'path');
    Object.entries({
      d: 'M12 7.5V12l3 2',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': 2.1,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    }).forEach(([k, v]) => hands.setAttribute(k, v));
    svg.append(circle, hands);
    return svg;
  }

  function ensureComposer(player) {
    const right = player.querySelector('.ytp-right-controls');
    if (!right) return;
    // Nếu YouTube chia .ytp-right-controls thành left/right group, đặt vào đầu .ytp-right-controls-left
    // để khớp cả chế độ grouped và split của các extension giao diện như Liquid Glass.
    const rcLeft = right.querySelector(':scope > .ytp-right-controls-left');
    const host = (rcLeft && rcLeft.offsetWidth > 0) ? rcLeft : right;

    let wrap = player.querySelector('.ytdm-composer');
    if (!wrap) {
      wrap = document.createElement('div');
      // Đặt class ytp-button + ytp-chapter-title bên trong .ytp-right-controls:
      //  • Nằm ngay trong pill gốc của YouTube (.ytp-right-controls)
      //  • Được các extension WebGL/CSS (như YouTube Liquid Glass) tự động đo kích thước & bọc kính
      //  • Không bị hiệu ứng vòng tròn hover 34px của nút icon
      wrap.className = 'ytp-button ytp-chapter-title ytdm-composer';

      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'ytdm-input';
      input.maxLength = 300;
      input.placeholder = t('inputPlaceholder');
      input.autocomplete = 'off';
      input.spellcheck = false;
      input.setAttribute('aria-label', t('inputAria'));

      const virtualBtn = document.createElement('button');
      virtualBtn.type = 'button';
      virtualBtn.className = 'ytdm-virtual-btn';
      virtualBtn.appendChild(buildVirtualIcon());

      const tsBtn = document.createElement('button');
      tsBtn.type = 'button';
      tsBtn.className = 'ytdm-ts-btn';
      tsBtn.title = t('tsBtnTitle');
      tsBtn.setAttribute('aria-label', t('tsBtnTitle'));
      tsBtn.appendChild(buildTimestampIcon());

      const sendBtn = document.createElement('button');
      sendBtn.type = 'button';
      sendBtn.className = 'ytdm-send';
      sendBtn.title = t('sendTitle');
      sendBtn.setAttribute('aria-label', t('sendAria'));
      sendBtn.appendChild(buildSendIcon());

      const sep = document.createElement('span');
      sep.className = 'ytdm-sep';
      sep.setAttribute('aria-hidden', 'true');

      wrap.append(input, virtualBtn, tsBtn, sendBtn, sep);

      const insertTimestamp = () => {
        const p = getPlayer();
        const video = p && (p.querySelector('video.html5-main-video') || p.querySelector('video'));
        if (!video) return;
        const stamp = fmtDuration(Math.max(0, Math.floor(video.currentTime || 0)));
        const val = input.value;
        const focused = document.activeElement === input;
        const start = focused && typeof input.selectionStart === 'number' ? input.selectionStart : val.length;
        const end = focused && typeof input.selectionEnd === 'number' ? input.selectionEnd : val.length;
        const before = val.slice(0, start);
        const after = val.slice(end);
        const lead = before.length > 0 && !/\s$/.test(before) ? ' ' : '';
        const trail = after.length === 0 || !/^\s/.test(after) ? ' ' : '';
        const ins = lead + stamp + trail;
        input.value = (before + ins + after).slice(0, input.maxLength || 300);
        const caret = Math.min(input.value.length, before.length + ins.length);
        input.focus();
        try { input.setSelectionRange(caret, caret); } catch (_) { /* ignore */ }
        wrap.classList.toggle('has-text', input.value.trim().length > 0);
      };

      const submit = async () => {
        const text = input.value.replace(/\s+/g, ' ').trim();
        if (!text) return;
        const vid = currentVid;
        const r = ensureRenderer();
        if (!r || !vid) return;

        // 1. Phóng ngay bình luận từ ô nhập lên các làn chạy phía trên (cùng giao diện)
        const profile = getCurrentUserProfile(vid);
        const rect = wrap.getBoundingClientRect();
        const it = r.addUserComment({ text, author: profile.author, avatar: profile.avatar }, rect);
        if (it) {
          let list = userComments.get(vid);
          if (!list) {
            list = [];
            userComments.set(vid, list);
          }
          list.push(it);
        }

        // Hiệu ứng nảy nhẹ khi gửi
        wrap.classList.remove('ytdm-sent');
        void wrap.offsetWidth;
        wrap.classList.add('ytdm-sent');
        input.value = '';
        wrap.classList.remove('has-text');

        // Chế độ bình luận ảo: chỉ bay trên video, không đăng xuống phần bình luận YouTube
        if (settings.virtualComment) {
          if (vid === currentVid) toast(t('toastVirtualPosted'), 2000);
          return;
        }

        // 2. Đăng bình luận thật xuống dưới video YouTube
        try {
          const store = getOrCreateStore(vid);
          const res = await store.postComment(text);
          if (res && res.ok) {
            if (res.author || res.avatar) {
              saveProfile(res.author, res.avatar);
              if (it && renderer && vid === currentVid) {
                renderer.updateUserComment(it.id, { author: res.author, avatar: res.avatar });
              }
            }
            if (vid === currentVid) toast(t('toastPosted'), 2400);
          } else if (vid === currentVid) {
            const reason = (res && res.reason) || (res && res.reasonKey ? t(res.reasonKey) : t('errUnknown'));
            toast(t('toastPostFailed', { reason }), 3500);
          }
        } catch (e) {
          console.warn('[YouTube Danmaku] postComment failed:', e);
          if (vid === currentVid) toast(t('toastPostError'), 3500);
        }
      };

      const stop = (e) => e.stopPropagation();
      for (const ev of ['click', 'mousedown', 'pointerdown', 'dblclick']) {
        wrap.addEventListener(ev, stop);
      }
      for (const ev of ['keydown', 'keyup', 'keypress']) {
        input.addEventListener(ev, stop);
      }
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.isComposing) {
          e.preventDefault();
          submit();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          input.blur();
        }
      });
      input.addEventListener('input', () => {
        wrap.classList.toggle('has-text', input.value.trim().length > 0);
      });
      input.addEventListener('focus', () => {
        wrap.classList.add('is-focused');
        const p = getPlayer();
        if (p) p.classList.add('ytdm-typing');
      });
      input.addEventListener('blur', () => {
        wrap.classList.remove('is-focused');
        const p = getPlayer();
        if (p) p.classList.remove('ytdm-typing');
      });
      virtualBtn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
      });
      virtualBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const next = !settings.virtualComment;
        settings.virtualComment = next;
        try {
          chrome.storage.sync.set({ virtualComment: next });
        } catch (_) { /* tab cũ sau khi reload extension */ }
        const p = getPlayer();
        if (p) ensureComposer(p);
        toast(t(next ? 'toastVirtualOn' : 'toastVirtualOff'), 2200);
      });
      tsBtn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
      });
      tsBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        insertTimestamp();
      });
      sendBtn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
      });
      sendBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        submit();
      });

      host.prepend(wrap);
    } else if (wrap.parentElement !== host) {
      host.prepend(wrap);
    }

    const visible = settings.enabled && settings.showComposer && !!currentVid;
    const isVirtual = !!settings.virtualComment;
    wrap.style.display = visible ? '' : 'none';
    wrap.classList.toggle('is-virtual', isVirtual);
    const inp = wrap.querySelector('.ytdm-input');
    if (inp) {
      inp.placeholder = t(isVirtual ? 'inputPlaceholderVirtual' : 'inputPlaceholder');
      inp.setAttribute('aria-label', t('inputAria'));
    }
    const vbtn = wrap.querySelector('.ytdm-virtual-btn');
    if (vbtn) {
      const vLabel = t(isVirtual ? 'virtualBtnTitleOn' : 'virtualBtnTitleOff');
      vbtn.classList.toggle('is-active', isVirtual);
      vbtn.title = vLabel;
      vbtn.setAttribute('aria-label', vLabel);
      vbtn.setAttribute('aria-pressed', String(isVirtual));
    }
    const tbtn = wrap.querySelector('.ytdm-ts-btn');
    if (tbtn) {
      tbtn.title = t('tsBtnTitle');
      tbtn.setAttribute('aria-label', t('tsBtnTitle'));
    }
    const sbtn = wrap.querySelector('.ytdm-send');
    if (sbtn) {
      sbtn.title = t(isVirtual ? 'sendTitleVirtual' : 'sendTitle');
      sbtn.setAttribute('aria-label', t('sendAria'));
    }
    if (!visible) {
      const p = getPlayer();
      if (p) p.classList.remove('ytdm-typing');
    }
  }

  function ensureRenderer() {
    const player = getPlayer();
    if (!player) return null;
    const video = player.querySelector('video.html5-main-video') || player.querySelector('video');
    if (!video) return null;
    if (renderer && (renderer.player !== player || renderer.video !== video || !renderer.layer.isConnected)) {
      renderer.destroy();
      renderer = null;
      scheduledVid = null;
    }
    if (!renderer) {
      renderer = new YtdmRenderer(player, video, settings);
      if (currentVid && userComments.has(currentVid)) {
        renderer.setUserItems(userComments.get(currentVid));
      }
    }
    ensureToggle(player);
    ensureComposer(player);
    return renderer;
  }

  /* ---------- Tải & dựng lịch (vừa tải vừa chạy luôn) ---------- */
  async function load() {
    const vid = currentVid;
    if (!vid || !settings.enabled) return;
    if (loadAbort) loadAbort.abort();
    const ac = new AbortController();
    loadAbort = ac;
    const { signal } = ac;

    try {
      const r = await waitFor(() => ensureRenderer(), 20000, signal);
      if (!r || signal.aborted) return;

      const info = await waitFor(async () => {
        const player = getPlayer();
        if (!player || player.classList.contains('ad-showing')) return null;
        const video = player.querySelector('video');
        const pd = await ytdmBridge('player', 800);
        if (pd && pd.videoId && pd.videoId !== vid) return null;
        if ((pd && pd.isLive) || (video && video.duration === Infinity)) return { live: true };
        let d = pd && pd.duration > 0 ? pd.duration : 0;
        if (!d && video && Number.isFinite(video.duration) && video.duration > 0) d = video.duration;
        return d > 0 ? { duration: d } : null;
      }, 60000, signal, 400);

      if (signal.aborted || vid !== currentVid) return;
      if (!info) return;
      if (info.live) {
        toast(t('toastLiveUnsupported'), 3000);
        return;
      }

      const duration = info.duration;
      const N = ytdmTargetCount(duration, settings.density);
      const want = Math.ceil(N * 1.4) + 15; // dư một chút để lọc trùng / quá dài

      const store = getOrCreateStore(vid);
      const builder = new YtdmScheduleBuilder(duration, settings, vid);
      r.setUserItems(userComments.get(vid) || []);

      // Nếu đã có sẵn bình luận trong bộ nhớ (đổi cài đặt hoặc xem lại): chạy ngay
      if (store.items.length) {
        builder.add(store.items, r.video.currentTime || 0);
        r.setSchedule(builder.schedule(), false);
        scheduledVid = vid;
      }

      // Tải thêm từng trang và đẩy ngay vào lịch để vừa tải vừa chạy luôn
      if (!builder.full && !store.exhausted) {
        toast(builder.items.length
          ? t('toastLoadingProgress', { cur: builder.items.length, total: N })
          : t('toastLoading'), 0);
        await store.fetchUntil(want, signal, () => {
          if (vid !== currentVid) return false;
          if (store.userAvatar || store.userAuthor) saveProfile(store.userAuthor, store.userAvatar);
          const added = builder.add(store.items, r.video.currentTime || 0);
          if (added > 0) {
            r.setSchedule(builder.schedule(), true);
            scheduledVid = vid;
          }
          toast(t('toastLoadingProgress', { cur: builder.items.length, total: N }), 0);
          if (builder.full) return false;
          return true;
        });
      }
      if (signal.aborted || vid !== currentVid) return;

      if (store.disabled || !store.items.length) {
        r.setSchedule([], false);
        scheduledVid = vid;
        toast(t('toastNoComments'), 3500);
        return;
      }

      if (builder.add(store.items, r.video.currentTime || 0) > 0 || scheduledVid !== vid) {
        r.setSchedule(builder.schedule(), scheduledVid === vid);
        scheduledVid = vid;
      }

      const schedule = builder.schedule();
      const timed = schedule.filter((x) => x.timed).length;
      const media = schedule.filter((x) => x.image).length;
      const extra = [
        timed ? t('toastTimedPart', { n: timed }) : '',
        media ? t('toastMediaPart', { n: media }) : '',
      ].filter(Boolean).join(', ');
      toast(t('toastSelected', { count: schedule.length, dur: fmtDuration(duration) })
        + (extra ? ` (${extra})` : ''), 3500);

      // Giai đoạn 2: Tải thêm phụ âm thầm tối đa `extraFetchLimit` (mặc định 2000) bình luận
      // sau khi xong giai đoạn mật độ, vừa tải thêm vừa ưu tiên ghép bình luận có mốc thời gian vào lịch.
      const extraCap = Math.min(2000, Math.max(0, Number(settings.extraFetchLimit) || 0));
      if (extraCap > 0 && !store.exhausted && !signal.aborted && vid === currentVid) {
        const extraTarget = want + extraCap;
        if (store.items.length < extraTarget) {
          try {
            await store.fetchUntil(extraTarget, signal, () => {
              if (signal.aborted || vid !== currentVid || !settings.enabled) return false;
              if (store.userAvatar || store.userAuthor) saveProfile(store.userAuthor, store.userAvatar);
              const addedExtra = builder.add(store.items, r.video.currentTime || 0, true);
              if (addedExtra > 0) {
                r.setSchedule(builder.schedule(), true);
              }
              // Nếu đã tắt đồng bộ mốc thời gian và đủ mật độ thì dừng sớm; còn khi bật thì quét đủ
              // hạn mức tải phụ (+2000) để gom trọn mọi bình luận mốc thời gian tạo điểm highlight!
              if (builder.full && !settings.useTimestamps) {
                return false;
              }
              return true;
            }, 300);
          } catch (bgErr) {
            if (bgErr && bgErr.name === 'AbortError') throw bgErr;
            // Bỏ qua lỗi mạng tạm thời ở pha tải phụ nền (pha chính đã chạy bình thường)
          }
        }
      }
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      console.debug('[YouTube Danmaku]', e);
      toast(t('toastLoadError'), 3000);
    } finally {
      if (loadAbort === ac) loadAbort = null;
    }
  }

  function onNavigate() {
    const vid = getVideoId();
    if (vid === currentVid) {
      if (vid) {
        const p = getPlayer();
        if (p) {
          ensureToggle(p);
          ensureComposer(p);
        }
      }
      return;
    }
    currentVid = vid;
    scheduledVid = null;
    if (loadAbort) { loadAbort.abort(); loadAbort = null; }
    if (renderer) {
      renderer.setSchedule([], false);
      renderer.setUserItems(vid && userComments.has(vid) ? userComments.get(vid) : []);
    }
    const p = getPlayer();
    if (p) ensureComposer(p);
    hideToast();
    if (vid) {
      waitFor(() => ensureRenderer(), 20000).then(() => {});
      load();
    }
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    const wasEnabled = settings.enabled;
    let reload = false;
    for (const [k, ch] of Object.entries(changes)) {
      if (!(k in YTDM_DEFAULTS)) continue;
      settings[k] = ch.newValue === undefined ? YTDM_DEFAULTS[k] : ch.newValue;
      if (YTDM_RELOAD_KEYS.includes(k)) reload = true;
    }
    if (renderer) renderer.applySettings(settings);
    const p = getPlayer();
    if (p && currentVid) {
      ensureToggle(p);
      ensureComposer(p);
    }

    if (!currentVid) return;
    if (settings.enabled && !wasEnabled) {
      toast(t('toastEnabled'), 1500);
      if (scheduledVid !== currentVid && !loadAbort) load();
    } else if (!settings.enabled && wasEnabled) {
      if (loadAbort) { loadAbort.abort(); loadAbort = null; }
      toast(t('toastDisabled'), 1500);
    } else if (settings.enabled && reload) {
      load();
    }
  });

  (async () => {
    loadCachedProfile();
    settings = await ytdmLoadSettings();
    document.addEventListener('yt-navigate-finish', onNavigate);
    // Dự phòng khi sự kiện SPA bị bỏ lỡ / nút bị YouTube vẽ lại
    setInterval(() => {
      onNavigate();
    }, 1500);
    onNavigate();
  })();
})();
