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
  let reloadTimer = 0;
  let toastEl = null;
  let toastTimer = 0;
  let toastHoldUntil = 0;
  let cachedProfile = { author: '', avatar: '' };
  let lastStatusWrite = 0;
  let replyTarget = null; // { item, key } khi đang trả lời 1 bình luận đang bay
  const stores = new Map();
  const userComments = new Map(); // videoId → [{ id, text, author, avatar, time, laneFrac }]

  let lastTranslated = null;
  let activeToastI18n = null;
  const t = (key, vars) => {
    const out = ytdmT(settings.lang, key, vars);
    lastTranslated = { key, vars, text: out };
    return out;
  };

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

  /* ---------- Trạng thái tải bình luận phụ (đồng bộ cho popup) ---------- */
  function publishExtraStatus(status, force = false) {
    const now = Date.now();
    if (!force && now - lastStatusWrite < 240) return;
    lastStatusWrite = now;
    try {
      chrome.storage.local.set({
        ytdmExtraStatus: status ? { ...status, ts: now } : null,
      });
    } catch (_) { /* ignore */ }
  }

  /* ---------- Toast (chữ trạng thái tối giản dưới góc phải video, KHÔNG dùng khung phụ đề KiraGlass) ---------- */
  function notifyToastState() { /* no-op: không còn gắn tư cách phụ đề kính */ }

  let toastRelocateTimer = 0;

  function findBelowVideoHost() {
    const selectors = [
      'ytd-watch-metadata #above-the-fold',
      '#above-the-fold',
      'ytd-watch-metadata',
      '#primary-inner #below',
      '#below',
    ];
    for (const sel of selectors) {
      const nodes = document.querySelectorAll(sel);
      for (const node of nodes) {
        if (node && node.isConnected && node.offsetWidth > 60) {
          return node;
        }
      }
    }
    return null;
  }

  function getToastHost(p) {
    // Toàn màn hình: đặt gọn ở góc dưới phải bên trong player (chữ tối giản không khung)
    if (document.fullscreenElement) return { host: p, inPlayer: true };
    // Chế độ thường / rạp chiếu phim: luôn đặt ngay khoảng trống dưới góc phải video (phía trên cụm nút Like/Share/Lưu)
    const above = findBelowVideoHost();
    if (above) {
      if (getComputedStyle(above).position === 'static') {
        above.style.position = 'relative';
      }
      return { host: above, inPlayer: false };
    }
    return { host: p, inPlayer: true };
  }

  function relocateToastHost() {
    if (!toastEl || !toastEl.isConnected) return;
    const p = getPlayer();
    if (!p) return;
    const { host, inPlayer } = getToastHost(p);
    if (!host) return;
    if (toastEl.parentElement !== host) {
      host.appendChild(toastEl);
    }
    toastEl.classList.toggle('ytdm-toast-in-player', inPlayer);
  }

  document.addEventListener('fullscreenchange', () => {
    relocateToastHost();
    setTimeout(relocateToastHost, 120);
  });

  function renderToastContent(el, text, isUpdate) {
    const str = String(text || '');
    // Tách phần chữ và phần số (vd: "198/1195", "240") để giữ chữ đứng yên và cho con số phát sáng liên tục khi đang cập nhật
    const numMatch = str.match(/^(.*?)(\d[\d.,/]*)(.*)$/);
    const prefix = numMatch ? numMatch[1] : str;
    const numStr = numMatch ? numMatch[2] : '';
    const suffix = numMatch ? numMatch[3] : '';

    if (isUpdate && numStr && el.dataset.ytdmPrefix === prefix && el.dataset.ytdmSuffix === suffix) {
      const numEl = el.querySelector('.ytdm-toast-num');
      if (numEl) {
        if (numEl.textContent !== numStr) {
          numEl.textContent = numStr;
        }
        numEl.classList.add('is-glowing');
        return;
      }
    }

    el.dataset.ytdmPrefix = prefix;
    el.dataset.ytdmSuffix = suffix;
    el.textContent = '';

    // Tách từng cụm từ để chạy hiệu ứng mờ dần trượt loạt từ phải sang trái
    const buildParts = [];
    if (prefix) {
      const words = prefix.match(/\S+\s*/g) || [prefix];
      for (const w of words) buildParts.push({ text: w, isNum: false });
    }
    if (numStr) {
      buildParts.push({ text: numStr, isNum: true });
    }
    if (suffix) {
      const words = suffix.match(/\s*\S+\s*/g) || [suffix];
      for (const w of words) buildParts.push({ text: w, isNum: false });
    }

    const total = buildParts.length;
    for (let i = 0; i < total; i++) {
      const part = buildParts[i];
      const sp = document.createElement('span');
      sp.className = part.isNum ? 'ytdm-toast-tok ytdm-toast-num' : 'ytdm-toast-tok';
      if (part.isNum && numStr.includes('/')) {
        sp.classList.add('is-glowing');
      }
      // Trượt loạt từ phải sang trái: phần tử bên phải vào trước, nối đuôi sang trái mỗi 28ms
      const delayMs = Math.min(220, (total - 1 - i) * 28);
      sp.style.setProperty('--ytdm-tok-delay', `${delayMs}ms`);
      sp.textContent = part.text;
      el.appendChild(sp);
    }
  }

  function toast(msg, ms = 2500, isBackground = false) {
    if (isBackground && Date.now() < toastHoldUntil) return;
    const p = getPlayer();
    if (!p) return;
    const { host, inPlayer } = getToastHost(p);
    if (!host) return;
    if (!toastEl || toastEl.parentElement !== host) {
      if (toastEl && toastEl.parentElement) toastEl.remove();
      toastEl = document.createElement('div');
      toastEl.className = 'ytdm-toast';
      host.appendChild(toastEl);
    }
    toastEl.classList.toggle('ytdm-toast-in-player', inPlayer);
    if (inPlayer && !document.fullscreenElement) {
      clearTimeout(toastRelocateTimer);
      toastRelocateTimer = setTimeout(relocateToastHost, 320);
    }
    const wasShown = toastEl.classList.contains('show');
    const nextText = String(msg || '');
    activeToastI18n = (lastTranslated && lastTranslated.text === nextText)
      ? { key: lastTranslated.key, vars: lastTranslated.vars }
      : null;
    renderToastContent(toastEl, nextText, wasShown);

    if (!wasShown) {
      toastEl.classList.remove('ytdm-toast-hide');
      void toastEl.offsetWidth;
      toastEl.classList.add('show');
    }
    notifyToastState(p, inPlayer);
    clearTimeout(toastTimer);
    if (!isBackground) {
      toastHoldUntil = ms > 0 ? Date.now() + ms : 0;
    }
    if (ms > 0) {
      toastTimer = setTimeout(() => {
        activeToastI18n = null;
        if (toastEl) {
          toastEl.classList.remove('show');
          toastEl.classList.add('ytdm-toast-hide');
        }
        notifyToastState(getPlayer(), false);
      }, ms);
    }
  }
  function hideToast() {
    clearTimeout(toastTimer);
    toastHoldUntil = 0;
    activeToastI18n = null;
    if (toastEl) {
      toastEl.classList.remove('show');
      toastEl.classList.add('ytdm-toast-hide');
    }
    notifyToastState(getPlayer(), false);
  }

  /* ---------- "Mượn" nút Like/Dislike biến thành thanh tiến trình tải bình luận phụ + lời nhắn vui ---------- */
  let borrowState = null;
  let borrowDelayTimer = 0;
  let borrowPending = null; // { phase: 'primary'|'extra', ratio: number }
  let videoOpenTs = performance.now();
  const BORROW_START_DELAY_MS = 3000;

  function findLikeDislikeHost() {
    const above = document.querySelector('ytd-watch-metadata #above-the-fold, #above-the-fold');
    if (!above) return null;
    const likeHost = above.querySelector(
      'segmented-like-dislike-button-view-model, ytd-segmented-like-dislike-button-renderer'
    );
    if (!likeHost) return null;
    return { above, likeHost };
  }

  function findSubscribeButtonHost(above) {
    if (!above || !above.isConnected) return null;
    const btn = above.querySelector(
      '#subscribe-button button, ytd-subscribe-button-renderer button, yt-subscribe-button-view-model button'
    );
    if (!btn) return null;
    const host = btn.closest('#subscribe-button')
      || btn.closest('ytd-subscribe-button-renderer')
      || btn.closest('yt-subscribe-button-view-model')
      || btn;
    const r = host.getBoundingClientRect();
    if (r.width < 32 || r.height < 18) return null;
    return { subHost: host, subBtn: btn };
  }

  function cleanupBorrowedLikeBarNow() {
    if (borrowDelayTimer) {
      clearTimeout(borrowDelayTimer);
      borrowDelayTimer = 0;
    }
    borrowPending = null;
    if (!borrowState) return;
    const st = borrowState;
    borrowState = null;
    if (st.askTimer) clearTimeout(st.askTimer);
    if (st.subTimer) clearTimeout(st.subTimer);
    if (st.glintTimer) clearTimeout(st.glintTimer);
    if (st.returnTimer) clearTimeout(st.returnTimer);
    if (st.thanksFadeTimer) clearTimeout(st.thanksFadeTimer);
    if (st.thanksRemoveTimer) clearTimeout(st.thanksRemoveTimer);
    if (st.warpRemoveTimer) clearTimeout(st.warpRemoveTimer);
    if (st.trackRaf) cancelAnimationFrame(st.trackRaf);
    if (toastEl) toastEl.classList.remove('is-space-flight', 'is-hyper-mid', 'is-hyper-max', 'is-warp-done-pop');
    const hmTipClean = document.querySelector('.ytdm-heatmap-tip');
    if (hmTipClean) hmTipClean.classList.remove('is-space-flight', 'is-hyper-mid', 'is-hyper-max');
    if (st.above && st.above.isConnected) {
      st.above.classList.remove('ytdm-borrow-space');
    }
    if (st.likeHost && st.likeHost.isConnected) {
      st.likeHost.inert = false;
      st.likeHost.classList.remove('ytdm-like-borrowed', 'ytdm-like-returned');
    }
    if (st.subHost && st.subHost.isConnected) {
      st.subHost.inert = false;
      st.subHost.classList.remove('ytdm-like-borrowed', 'ytdm-like-returned');
    }
    if (st.subOrbEl && st.subOrbEl.parentElement) st.subOrbEl.remove();
    if (st.warpEl && st.warpEl.parentElement) st.warpEl.remove();
    if (st.barEl && st.barEl.parentElement) st.barEl.remove();
    if (st.noteEl && st.noteEl.parentElement) st.noteEl.remove();
  }

  function ensureCosmicWarpField(st) {
    if (!st || !st.above || !st.above.isConnected) return;
    if (toastEl) toastEl.classList.add('is-space-flight');
    if (st.warpEl && st.warpEl.isConnected) {
      st.warpEl.classList.remove('is-ending');
      st.warpEl.classList.add('is-active');
      return;
    }
    const field = document.createElement('div');
    field.className = 'ytdm-warp-field';
    field.setAttribute('aria-hidden', 'true');

    const nebula = document.createElement('div');
    nebula.className = 'ytdm-warp-nebula';
    field.appendChild(nebula);

    // 18 hạt & vệt gió ánh sáng bay từ phải sang trái theo 3 tầng chiều sâu vũ trụ
    const specs = [
      { y: 12, w: 38, h: 1.5, dur: 0.72, del: -0.10, op: 0.85, dot: false },
      { y: 22, w: 24, h: 1.3, dur: 0.88, del: -0.45, op: 0.72, dot: false },
      { y: 31, w: 46, h: 1.8, dur: 0.64, del: -0.22, op: 0.92, dot: false },
      { y: 40, w: 28, h: 1.4, dur: 0.82, del: -0.68, op: 0.75, dot: false },
      { y: 52, w: 34, h: 1.5, dur: 0.76, del: -0.35, op: 0.78, dot: false },
      { y: 64, w: 22, h: 1.2, dur: 0.96, del: -0.80, op: 0.62, dot: false },
      { y: 76, w: 30, h: 1.4, dur: 0.84, del: -0.18, op: 0.66, dot: false },
      { y: 17, w: 18, h: 1.2, dur: 1.12, del: -0.52, op: 0.58, dot: false },
      { y: 46, w: 42, h: 1.6, dur: 0.68, del: -0.58, op: 0.86, dot: false },
      { y: 58, w: 26, h: 1.3, dur: 0.92, del: -0.05, op: 0.68, dot: false },
      { y: 84, w: 20, h: 1.2, dur: 1.05, del: -0.62, op: 0.52, dot: false },
      { y: 26, w: 3,  h: 3,   dur: 1.25, del: -0.30, op: 0.90, dot: true },
      { y: 36, w: 2.5,h: 2.5, dur: 1.45, del: -0.88, op: 0.78, dot: true },
      { y: 49, w: 3.2,h: 3.2, dur: 1.15, del: -0.15, op: 0.92, dot: true },
      { y: 68, w: 2.4,h: 2.4, dur: 1.52, del: -0.72, op: 0.72, dot: true },
      { y: 14, w: 2.6,h: 2.6, dur: 1.38, del: -0.95, op: 0.82, dot: true },
      { y: 79, w: 2.2,h: 2.2, dur: 1.60, del: -0.40, op: 0.64, dot: true },
      { y: 33, w: 2.8,h: 2.8, dur: 1.08, del: -0.55, op: 0.88, dot: true },
    ];
    for (const s of specs) {
      const el = document.createElement('span');
      el.className = s.dot ? 'ytdm-warp-star is-dot' : 'ytdm-warp-star';
      el.style.setProperty('--wy', `${s.y}%`);
      el.style.setProperty('--ww', `${s.w}px`);
      el.style.setProperty('--wh', `${s.h}px`);
      el.style.setProperty('--wdur', `${s.dur}s`);
      el.style.setProperty('--wdel', `${s.del}s`);
      el.style.setProperty('--wop', String(s.op));
      field.appendChild(el);
    }
    st.above.prepend(field);
    st.warpEl = field;
    requestAnimationFrame(() => {
      if (st.warpEl && st.warpEl.isConnected) st.warpEl.classList.add('is-active');
    });
  }

  function spawnWarpFinishBurst(barEl) {
    if (!barEl || !barEl.isConnected) return;
    const burst = document.createElement('div');
    burst.className = 'ytdm-warp-burst';
    const ring = document.createElement('span');
    ring.className = 'ytdm-warp-ring';
    const ringOuter = document.createElement('span');
    ringOuter.className = 'ytdm-warp-ring-outer';
    const starH = document.createElement('span');
    starH.className = 'ytdm-warp-star-h';
    const starV = document.createElement('span');
    starV.className = 'ytdm-warp-star-v';
    const streak = document.createElement('span');
    streak.className = 'ytdm-warp-streak';
    burst.append(ring, ringOuter, starH, starV, streak);

    // 16 hạt sao & mảnh ánh sáng bung tỏa 360° khi thoát bước nhảy Supernova Warp!
    for (let i = 0; i < 16; i++) {
      const ang = (i / 16) * Math.PI * 2 + (Math.random() - 0.5) * 0.28;
      const isShard = i % 2 === 0;
      const dist = isShard ? (30 + Math.random() * 34) : (18 + Math.random() * 28);
      const el = document.createElement('span');
      el.className = isShard ? 'ytdm-warp-flare-shard' : 'ytdm-warp-flare-dot';
      el.style.setProperty('--bx', `${(Math.cos(ang) * dist).toFixed(1)}px`);
      el.style.setProperty('--by', `${(Math.sin(ang) * dist).toFixed(1)}px`);
      if (isShard) {
        el.style.setProperty('--bang', `${((ang * 180) / Math.PI).toFixed(1)}deg`);
      }
      burst.appendChild(el);
    }
    barEl.appendChild(burst);
  }

  /* Hút nút Đăng ký / Đăng ký có chuông bay theo đường cong tăng tốc (chậm lúc đầu -> vút nhanh vào đầu thanh tiến trình)
   * biến thành chấm sao chổi phát sáng của giai đoạn tải bình luận phụ! */
  function launchSubscribeButtonBorrow(st, fromPrimary = true) {
    if (!st || borrowState !== st || st.returning || st.subBorrowed) return;
    const activateExtra = () => {
      if (borrowState !== st || st.returning) return;
      st.barEl.classList.remove('is-primary-fade');
      st.barEl.classList.add('is-phase-extra', 'is-progressing');
      if (st.pendingExtraRatio > 0.03) {
        updateBorrowedLikeBar(st.pendingExtraRatio);
      } else {
        st.fillEl.style.setProperty('--ytdm-borrow-pct', '3%');
      }
      ensureCosmicWarpField(st);
    };

    const startSuction = () => {
      if (borrowState !== st || st.returning) return;
      // Reset fill về 0% trong khi thanh đang trống (opacity: 0)
      st.fillEl.style.setProperty('--ytdm-borrow-pct', '3%');
      const subFound = findSubscribeButtonHost(st.above);
      if (!subFound || typeof document.createElement('div').animate !== 'function') {
        activateExtra();
        return;
      }

      const { subHost, subBtn } = subFound;
      const aboveRect = st.above.getBoundingClientRect();
      const subRect = subBtn.getBoundingClientRect();
      const sLeft = subRect.left - aboveRect.left;
      const sTop = subRect.top - aboveRect.top;
      const sW = Math.max(36, subRect.width);
      const sH = Math.max(24, subRect.height);

      const barRect = st.barEl.getBoundingClientRect();
      const eLeft = (barRect.left - aboveRect.left) + 2;
      const eTop = (barRect.top - aboveRect.top) + barRect.height * 0.5 - 4;
      const eW = 12;
      const eH = 8;

      st.subHost = subHost;
      st.subBtn = subBtn;
      st.subBorrowed = true;
      subHost.inert = true;
      subHost.classList.add('ytdm-like-borrowed');
      if (settings.borrowLikeSfx !== false && typeof ytdmSound !== 'undefined') {
        ytdmSound.playSubSuction();
      }

      // Đổi lời nhắn sang "mượn nút đăng ký nốt =))" với hiệu ứng mờ nổi mượt
      if (st.noteEl && st.noteEl.isConnected && !st.isThanks) {
        st.noteEl.textContent = t('borrowSubAsk');
        st.noteEl.classList.remove('is-visible');
        void st.noteEl.offsetWidth;
        st.noteEl.classList.add('is-visible');
      }

      const orb = document.createElement('div');
      orb.className = 'ytdm-sub-orb';
      orb.style.left = `${sLeft.toFixed(1)}px`;
      orb.style.top = `${sTop.toFixed(1)}px`;
      orb.style.width = `${sW.toFixed(1)}px`;
      orb.style.height = `${sH.toFixed(1)}px`;
      st.above.appendChild(orb);
      st.subOrbEl = orb;

      // Keyframe đúng kiểu lực hút: bị hút kéo chậm sát nút Đăng ký (nhiều điểm dày) → vút tăng tốc cong nhẹ lên trên lao thẳng vào đầu thanh!
      const dx = eLeft - sLeft;
      const dy = eTop - sTop;
      const anim = orb.animate([
        {
          left: `${sLeft.toFixed(1)}px`,
          top: `${sTop.toFixed(1)}px`,
          width: `${sW.toFixed(1)}px`,
          height: `${sH.toFixed(1)}px`,
          backgroundColor: 'rgba(255, 255, 255, 0.22)',
          boxShadow: '0 0 6px rgba(255, 255, 255, 0.35)',
          transform: 'scale(1, 1)',
          offset: 0,
        },
        {
          left: `${(sLeft + dx * 0.06).toFixed(1)}px`,
          top: `${(sTop + sH * 0.28).toFixed(1)}px`,
          width: `${Math.max(18, sW * 0.36).toFixed(1)}px`,
          height: `${Math.max(12, sH * 0.44).toFixed(1)}px`,
          backgroundColor: 'rgba(255, 255, 255, 0.68)',
          boxShadow: '0 0 12px rgba(255, 255, 255, 0.8)',
          transform: 'scale(1.12, 0.86)',
          offset: 0.34,
        },
        {
          left: `${(sLeft + dx * 0.28).toFixed(1)}px`,
          top: `${(sTop + dy * 0.35 - 10).toFixed(1)}px`,
          width: '14px',
          height: '9px',
          backgroundColor: 'rgba(255, 255, 255, 0.96)',
          boxShadow: '0 0 14px 3px #ffffff, 0 0 24px 6px rgba(175, 232, 255, 0.85)',
          transform: 'scale(1.35, 0.78)',
          offset: 0.62,
        },
        {
          left: `${(sLeft + dx * 0.72).toFixed(1)}px`,
          top: `${(sTop + dy * 0.76 - 14).toFixed(1)}px`,
          width: '16px',
          height: '7px',
          backgroundColor: '#ffffff',
          boxShadow: '0 0 16px 4px #ffffff, 0 0 28px 8px rgba(155, 228, 255, 0.95)',
          transform: 'scale(1.5, 0.72)',
          offset: 0.84,
        },
        {
          left: `${eLeft.toFixed(1)}px`,
          top: `${eTop.toFixed(1)}px`,
          width: `${eW}px`,
          height: `${eH}px`,
          backgroundColor: '#ffffff',
          boxShadow: '0 0 12px 3px #ffffff, 0 0 24px 7px rgba(255, 225, 235, 0.95)',
          transform: 'scale(1, 1)',
          offset: 1,
        },
      ], {
        duration: 540,
        easing: 'cubic-bezier(0.45, 0.04, 0.22, 1)',
        fill: 'forwards',
      });

      anim.onfinish = () => {
        if (orb.parentElement) orb.remove();
        if (st.subOrbEl === orb) st.subOrbEl = null;
        activateExtra();
      };
      anim.oncancel = () => {
        if (orb.parentElement) orb.remove();
        if (st.subOrbEl === orb) st.subOrbEl = null;
      };
    };

    if (fromPrimary && st.barEl.classList.contains('is-progressing')) {
      // Đẩy đầy 100% pha 1 rồi mờ về thanh trống trước khi hút nút Đăng ký vào!
      st.fillEl.style.setProperty('--ytdm-borrow-pct', '100%');
      st.subTimer = setTimeout(() => {
        st.subTimer = 0;
        if (borrowState !== st || st.returning) return;
        st.barEl.classList.add('is-primary-fade');
        st.subTimer = setTimeout(() => {
          st.subTimer = 0;
          startSuction();
        }, 240);
      }, 140);
    } else {
      startSuction();
    }
  }

  /* Bay trả chấm sao chổi ngược từ đầu 100% thanh tiến trình về đúng nút Đăng ký với độ nẩy giống nút Like! */
  function launchSubscribeButtonReturn(st, curLeft) {
    if (!st || !st.subHost || !st.subHost.isConnected || !st.above || !st.above.isConnected) return;
    const subHost = st.subHost;
    const subBtn = (st.subBtn && st.subBtn.isConnected) ? st.subBtn : subHost;
    const aboveRect = st.above.getBoundingClientRect();
    const subRect = subBtn.getBoundingClientRect();
    const endLeft = subRect.left - aboveRect.left;
    const endTop = subRect.top - aboveRect.top;
    const endW = Math.max(36, subRect.width);
    const endH = Math.max(24, subRect.height);

    const startLeft = curLeft + st.targetW - 12;
    const startTop = st.targetTop - 1;
    const midLeft = startLeft + (endLeft - startLeft) * 0.52;
    const midTop = Math.min(startTop, endTop) - 14;

    const restoreSub = () => {
      if (subHost && subHost.isConnected) {
        subHost.inert = false;
        subHost.classList.remove('ytdm-like-borrowed');
        subHost.classList.add('ytdm-like-returned');
        setTimeout(() => {
          if (subHost && subHost.isConnected) subHost.classList.remove('ytdm-like-returned');
        }, 420);
      }
    };

    const orb = document.createElement('div');
    orb.className = 'ytdm-sub-orb';
    orb.style.left = `${startLeft.toFixed(1)}px`;
    orb.style.top = `${startTop.toFixed(1)}px`;
    orb.style.width = '12px';
    orb.style.height = '8px';
    st.above.appendChild(orb);
    st.subOrbEl = orb;

    if (typeof orb.animate === 'function') {
      const anim = orb.animate([
        {
          left: `${startLeft.toFixed(1)}px`,
          top: `${startTop.toFixed(1)}px`,
          width: '12px',
          height: '8px',
          backgroundColor: '#ffffff',
          boxShadow: '0 0 14px 3px rgba(155, 232, 255, 0.95)',
          transform: 'scale(1.15, 0.85)',
        },
        {
          left: `${midLeft.toFixed(1)}px`,
          top: `${midTop.toFixed(1)}px`,
          width: `${Math.max(22, endW * 0.45).toFixed(1)}px`,
          height: `${Math.max(14, endH * 0.52).toFixed(1)}px`,
          backgroundColor: 'rgba(255, 255, 255, 0.52)',
          boxShadow: '0 0 10px rgba(165, 230, 255, 0.65)',
          transform: 'scale(1.06, 0.94)',
          offset: 0.48,
        },
        {
          left: `${endLeft.toFixed(1)}px`,
          top: `${endTop.toFixed(1)}px`,
          width: `${endW.toFixed(1)}px`,
          height: `${endH.toFixed(1)}px`,
          backgroundColor: 'rgba(255, 255, 255, 0.16)',
          boxShadow: '0 0 0px rgba(255, 255, 255, 0)',
          transform: 'scale(1.04, 0.96)',
        },
      ], {
        duration: 460,
        easing: 'cubic-bezier(0.22, 1.24, 0.36, 1)',
        fill: 'forwards',
      });
      anim.onfinish = () => {
        if (orb.parentElement) orb.remove();
        if (st.subOrbEl === orb) st.subOrbEl = null;
        restoreSub();
      };
      anim.oncancel = () => {
        if (orb.parentElement) orb.remove();
        if (st.subOrbEl === orb) st.subOrbEl = null;
        restoreSub();
      };
    } else {
      if (orb.parentElement) orb.remove();
      restoreSub();
    }
  }

  function startBorrowedLikeBar(phase = 'primary', skipDelay = false) {
    if (settings.borrowLikeBar === false) return;
    if (borrowState && !borrowState.returning) {
      // Đã mượn sẵn từ pha tải mật độ chính → mờ thanh trắng về rỗng rồi hút luôn nút Đăng ký vào làm chấm sao chổi Pha 2!
      if (phase === 'extra' && !borrowState.subBorrowed && !borrowState.barEl.classList.contains('is-phase-extra')) {
        launchSubscribeButtonBorrow(borrowState, true);
      }
      return;
    }
    // Chờ đủ 3 giây kể từ lúc bắt đầu xem video mới chạy animation mượn nút Like thành thanh tiến trình
    if (!skipDelay) {
      const waitLeft = BORROW_START_DELAY_MS - (performance.now() - videoOpenTs);
      if (waitLeft > 30) {
        if (!borrowPending) {
          borrowPending = { phase, ratio: 0.03 };
        } else {
          if (phase === 'extra' && borrowPending.phase !== 'extra') {
            borrowPending.phase = 'extra';
            borrowPending.ratio = 0.03;
          }
        }
        if (!borrowDelayTimer) {
          borrowDelayTimer = setTimeout(() => {
            borrowDelayTimer = 0;
            const pend = borrowPending;
            borrowPending = null;
            if (!pend || settings.borrowLikeBar === false || !settings.enabled) return;
            startBorrowedLikeBar(pend.phase, true);
            if (pend.ratio > 0.03) updateBorrowedLikeBar(pend.ratio);
          }, waitLeft);
        }
        return;
      }
    }
    cleanupBorrowedLikeBarNow();
    if (document.fullscreenElement || !settings.enabled) return;
    const found = findLikeDislikeHost();
    if (!found) return;
    const { above, likeHost } = found;
    if (getComputedStyle(above).position === 'static') {
      above.style.position = 'relative';
    }
    const aboveRect = above.getBoundingClientRect();
    const likeBtnEl = likeHost.querySelector('button, .yt-spec-button-shape-next') || likeHost;
    const likeRect = likeHost.getBoundingClientRect();
    const likeBtnRect = likeBtnEl.getBoundingClientRect();
    if (aboveRect.width < 120 || likeRect.width < 40 || likeRect.height < 20) return;

    const startLeft = likeRect.left - aboveRect.left;
    const startTop = likeBtnRect.top - aboveRect.top;
    const startW = likeRect.width;
    const startH = likeBtnRect.height > 16 ? likeBtnRect.height : likeRect.height;

    // Tạo thêm khoảng đệm trên nhẹ ở #top-row để hàng trạng thái + thanh tiến trình căn cân xứng gọn gàng
    above.classList.add('ytdm-borrow-space');

    // Khớp bề rộng gọn cân xứng với dòng chữ trạng thái phía trên (210–285px), dịch xuống cân bằng giữa chữ và nút
    const toastW = (toastEl && toastEl.isConnected) ? toastEl.getBoundingClientRect().width : 0;
    const targetW = Math.max(210, Math.min(285, Math.round(toastW > 140 ? toastW : startW * 1.45)));
    const targetH = 6;
    const targetRight = 2;
    const targetLeft = Math.max(0, aboveRect.width - targetRight - targetW);
    const targetTop = 31;

    const barEl = document.createElement('div');
    barEl.className = 'ytdm-borrow-bar';
    barEl.style.left = `${targetLeft.toFixed(1)}px`;
    barEl.style.top = `${targetTop}px`;
    barEl.style.width = `${targetW}px`;
    barEl.style.height = `${targetH}px`;

    const fillEl = document.createElement('div');
    fillEl.className = 'ytdm-borrow-fill';
    fillEl.style.setProperty('--ytdm-borrow-pct', '3%');

    // 5 hạt ánh sáng tốc độ vút ngược về phía sau đầu thanh tiến trình (đuôi sao chổi)
    const sparksWrap = document.createElement('div');
    sparksWrap.className = 'ytdm-borrow-sparks';
    const sparkSpecs = [
      { sx: -30, sy0: -1, sy1: -3, sy2: -6, dur: 0.62, del: 0.0 },
      { sx: -26, sy0: 1,  sy1: 3,  sy2: 6,  dur: 0.70, del: 0.14 },
      { sx: -36, sy0: 0,  sy1: -1, sy2: -2, dur: 0.56, del: 0.28 },
      { sx: -24, sy0: -2, sy1: 1,  sy2: 4,  dur: 0.66, del: 0.42 },
      { sx: -32, sy0: 1,  sy1: -2, sy2: -4, dur: 0.60, del: 0.52 },
    ];
    for (const sp of sparkSpecs) {
      const dot = document.createElement('span');
      dot.className = 'ytdm-b-spark';
      dot.style.setProperty('--sx', `${sp.sx}px`);
      dot.style.setProperty('--sy0', `${sp.sy0}px`);
      dot.style.setProperty('--sy1', `${sp.sy1}px`);
      dot.style.setProperty('--sy2', `${sp.sy2}px`);
      dot.style.setProperty('--sdur', `${sp.dur}s`);
      dot.style.setProperty('--sdel', `${sp.del}s`);
      sparksWrap.appendChild(dot);
    }
    // Hộp chứa sparkle flash 2-frame ngẫu nhiên quanh thanh khi đạt >= 80% Hyperdrive
    const glintsWrap = document.createElement('div');
    glintsWrap.className = 'ytdm-hyper-glints';

    fillEl.appendChild(sparksWrap);
    barEl.append(fillEl, glintsWrap);
    above.appendChild(barEl);

    if (settings.borrowLikeSfx !== false && typeof ytdmSound !== 'undefined') {
      ytdmSound.playBorrowMorph();
    }

    // Ẩn mượt nút Like/Dislike thật (giữ nguyên khung chiếm chỗ để nút Chia sẻ không bị nhảy lệch)
    likeHost.classList.remove('ytdm-like-returned');
    likeHost.inert = true;
    likeHost.classList.add('ytdm-like-borrowed');

    // Hoạt ảnh nẩy FLIP: nút Like/Dislike bật vồng lên trên phải rồi thu gọn thành thanh tiến trình mảnh!
    const midLeft = startLeft + (targetLeft - startLeft) * 0.56;
    const midTop = Math.min(startTop, targetTop) - 10;
    const midW = startW + (targetW - startW) * 0.55;
    const midH = Math.max(10, startH * 0.42);
    if (typeof barEl.animate === 'function') {
      barEl.animate([
        {
          left: `${startLeft.toFixed(1)}px`,
          top: `${startTop.toFixed(1)}px`,
          width: `${startW.toFixed(1)}px`,
          height: `${startH.toFixed(1)}px`,
          backgroundColor: 'rgba(255, 255, 255, 0.14)',
          transform: 'scale(1, 1)',
        },
        {
          left: `${midLeft.toFixed(1)}px`,
          top: `${midTop.toFixed(1)}px`,
          width: `${midW.toFixed(1)}px`,
          height: `${midH.toFixed(1)}px`,
          backgroundColor: 'rgba(255, 255, 255, 0.24)',
          transform: 'scale(1.06, 0.92)',
          offset: 0.46,
        },
        {
          left: `${targetLeft.toFixed(1)}px`,
          top: `${(targetTop - 2).toFixed(1)}px`,
          width: `${targetW}px`,
          height: `${targetH}px`,
          backgroundColor: 'rgba(255, 255, 255, 0.24)',
          transform: 'scale(1.06, 0.78)',
          offset: 0.78,
        },
        {
          left: `${targetLeft.toFixed(1)}px`,
          top: `${targetTop}px`,
          width: `${targetW}px`,
          height: `${targetH}px`,
          backgroundColor: 'rgba(255, 255, 255, 0.22)',
          transform: 'scale(1, 1)',
        },
      ], {
        duration: 580,
        easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        fill: 'none',
      });
    }

    // Lời nhắn tạm thời cạnh nút Chia sẻ ("mượn xíu nha :)))"), dùng font Roboto gốc của YouTube
    const noteEl = document.createElement('div');
    noteEl.className = 'ytdm-borrow-note';
    noteEl.textContent = t('borrowAsk');
    const rightGap = Math.max(8, aboveRect.right - likeRect.right + 10);
    noteEl.style.right = `${rightGap.toFixed(1)}px`;
    noteEl.style.top = `${(startTop + 8 + startH * 0.5).toFixed(1)}px`;
    above.appendChild(noteEl);

    const st = {
      above,
      likeHost,
      subHost: null,
      subBtn: null,
      subBorrowed: false,
      subOrbEl: null,
      subTimer: 0,
      pendingExtraRatio: 0,
      barEl,
      fillEl,
      glintsWrap,
      noteEl,
      warpEl: null,
      targetLeft,
      targetTop,
      targetW,
      targetH,
      returning: false,
      isThanks: false,
      trackRaf: 0,
      askTimer: 0,
      glintTimer: 0,
      returnTimer: 0,
      thanksFadeTimer: 0,
      thanksRemoveTimer: 0,
      warpRemoveTimer: 0,
    };
    borrowState = st;

    st.askTimer = setTimeout(() => {
      st.askTimer = 0;
      if (borrowState !== st || st.returning) return;
      if (phase === 'extra') {
        noteEl.classList.add('is-visible');
        launchSubscribeButtonBorrow(st, false);
      } else {
        barEl.classList.add('is-progressing');
        noteEl.classList.add('is-visible');
      }
    }, 440);

    // Bám sát trục Y giữa ngang hàng nút Like/Chia sẻ theo thời gian thực (~10Hz để tránh layout thrash 60-240Hz)
    let lastSyncMs = 0;
    let lastTop = NaN;
    let lastRight = NaN;
    const syncNotePos = (nowMs) => {
      if (borrowState !== st || !st.noteEl || !st.noteEl.isConnected) {
        st.trackRaf = 0;
        return;
      }
      if (!lastSyncMs || (nowMs - lastSyncMs) >= 100) {
        lastSyncMs = nowMs;
        if (st.above && st.above.isConnected && st.likeHost && st.likeHost.isConnected) {
          const aR = st.above.getBoundingClientRect();
          const lR = st.likeHost.getBoundingClientRect();
          const bEl = st.likeHost.querySelector('button, .yt-spec-button-shape-next') || st.likeHost;
          const bR = bEl.getBoundingClientRect();
          const h = bR.height > 16 ? bR.height : lR.height;
          const midY = (bR.top - aR.top) + h * 0.5;
          const rightPx = st.isThanks
            ? Math.max(12, aR.right - lR.left + 12)
            : Math.max(8, aR.right - lR.right + 12);
          if (Math.abs(midY - lastTop) > 0.3 || Number.isNaN(lastTop)) {
            st.noteEl.style.top = `${midY.toFixed(1)}px`;
            lastTop = midY;
          }
          if (Math.abs(rightPx - lastRight) > 0.3 || Number.isNaN(lastRight)) {
            st.noteEl.style.right = `${rightPx.toFixed(1)}px`;
            lastRight = rightPx;
          }
        }
      }
      st.trackRaf = requestAnimationFrame(syncNotePos);
    };
    st.trackRaf = requestAnimationFrame(syncNotePos);
  }

  function updateBorrowedLikeBar(ratio) {
    if (borrowPending) {
      borrowPending.ratio = Math.max(0.03, Math.min(1, Number(ratio) || 0));
      return;
    }
    if (!borrowState || borrowState.returning) return;
    const r = Math.max(0.03, Math.min(1, Number(ratio) || 0));
    // Nếu đang chờ hoạt ảnh hút nút Đăng ký vào đầu thanh → lưu tạm tiến độ Pha 2 để bung ra ngay khi chấm đáp xuống!
    if (borrowState.subTimer || borrowState.subOrbEl) {
      borrowState.pendingExtraRatio = r;
      return;
    }
    const pct = Math.max(3, Math.min(100, Math.round(r * 1000) / 10));
    borrowState.fillEl.style.setProperty('--ytdm-borrow-pct', `${pct}%`);
    if (!borrowState.barEl.classList.contains('is-progressing') && !borrowState.askTimer) {
      borrowState.barEl.classList.add('is-progressing');
    }
    // Ở giai đoạn tải bình luận phụ: càng gần 100% càng chuyển dần sang trắng-xanh plasma + rung lắc mạnh tăng tốc Hyperdrive!
    if (borrowState.barEl.classList.contains('is-phase-extra')) {
      const od = Math.pow(Math.max(0, Math.min(1, (r - 0.18) / 0.82)), 1.3);
      const shakePx = (0.45 + od * 2.25).toFixed(2);
      const shakeRot = (0.2 + od * 0.95).toFixed(2);
      const shimDur = (1.15 - od * 0.62).toFixed(2);
      borrowState.barEl.style.setProperty('--ytdm-od', od.toFixed(3));
      borrowState.barEl.style.setProperty('--ytdm-shake', `${shakePx}px`);
      borrowState.barEl.style.setProperty('--ytdm-srot', `${shakeRot}deg`);
      borrowState.barEl.style.setProperty('--ytdm-shim-dur', `${shimDur}s`);

      const isMid = r >= 0.46 && r < 0.76;
      const isMax = r >= 0.76;
      const isSpark = r >= 0.80;
      borrowState.barEl.classList.toggle('is-hyper-mid', isMid);
      borrowState.barEl.classList.toggle('is-hyper-max', isMax);
      borrowState.barEl.classList.toggle('is-hyper-spark', isSpark);
      if (isSpark && !borrowState.glintTimer && borrowState.glintsWrap) {
        const stRef = borrowState;
        const spawnRandomGlint = () => {
          stRef.glintTimer = 0;
          if (borrowState !== stRef || stRef.returning || !stRef.glintsWrap || !stRef.glintsWrap.isConnected) return;
          if (!stRef.barEl.classList.contains('is-hyper-spark')) return;
          const gl = document.createElement('span');
          gl.className = 'ytdm-h-glint';
          // Ngẫu nhiên trên phạm vi rộng quanh thanh tiến trình (cả trên, dưới và hai đầu thanh)
          const gx = (Math.random() * 106 - 3).toFixed(1);
          const gy = (Math.random() * 100).toFixed(1);
          const gsc = (0.78 + Math.random() * 0.72).toFixed(2);
          const grot = (Math.random() * 38 - 19).toFixed(1);
          gl.style.setProperty('--gx', `${gx}%`);
          gl.style.setProperty('--gy', `${gy}%`);
          gl.style.setProperty('--gsc', gsc);
          gl.style.setProperty('--grot', `${grot}deg`);
          stRef.glintsWrap.appendChild(gl);
          setTimeout(() => { if (gl.parentElement) gl.remove(); }, 150);
          const nextDelay = 115 + Math.round(Math.random() * 135);
          stRef.glintTimer = setTimeout(spawnRandomGlint, nextDelay);
        };
        spawnRandomGlint();
      }
      if (isSpark && !borrowState.hyperSfxPlayed) {
        borrowState.hyperSfxPlayed = true;
        if (settings.borrowLikeSfx !== false && typeof ytdmSound !== 'undefined') {
          ytdmSound.playHyperOverdrive();
        }
      }
      if (toastEl && toastEl.isConnected) {
        const tShake = `${(0.35 + od * 1.45).toFixed(2)}px`;
        toastEl.style.setProperty('--ytdm-shake', tShake);
        toastEl.classList.toggle('is-hyper-mid', isMid);
        toastEl.classList.toggle('is-hyper-max', isMax);
        const hmTip = document.querySelector('.ytdm-heatmap-tip');
        if (hmTip) {
          hmTip.style.setProperty('--ytdm-shake', tShake);
          hmTip.classList.toggle('is-space-flight', toastEl.classList.contains('is-space-flight'));
          hmTip.classList.toggle('is-hyper-mid', isMid);
          hmTip.classList.toggle('is-hyper-max', isMax);
        }
      }
      if (borrowState.warpEl && borrowState.warpEl.isConnected) {
        borrowState.warpEl.classList.toggle('is-hyper-max', isMax);
      }
    }
  }

  function finishBorrowedLikeBar(immediate = false) {
    if (borrowDelayTimer) {
      clearTimeout(borrowDelayTimer);
      borrowDelayTimer = 0;
    }
    borrowPending = null;
    if (!borrowState) return;
    if (immediate) {
      cleanupBorrowedLikeBarNow();
      return;
    }
    const st = borrowState;
    if (st.returning) return;
    st.returning = true;
    if (st.askTimer) { clearTimeout(st.askTimer); st.askTimer = 0; }
    if (st.subTimer) { clearTimeout(st.subTimer); st.subTimer = 0; }
    if (st.glintTimer) { clearTimeout(st.glintTimer); st.glintTimer = 0; }
    if (st.subOrbEl && st.subOrbEl.parentElement) { st.subOrbEl.remove(); st.subOrbEl = null; }
    st.barEl.classList.remove('is-primary-fade');

    // Đẩy sáng đầy 100% + hiệu ứng "Supernova Warp Exit" (loé trắng-xanh + sao 4 cánh + vòng xung kích kép + 16 tia sao!)
    const wasExtra = st.barEl.classList.contains('is-phase-extra');
    st.barEl.classList.remove('is-hyper-mid', 'is-hyper-max', 'is-hyper-spark');
    st.barEl.classList.add('is-progressing');
    st.barEl.style.setProperty('--ytdm-od', '1');
    st.fillEl.style.setProperty('--ytdm-borrow-pct', '100%');
    if (toastEl) {
      toastEl.classList.remove('is-space-flight', 'is-hyper-mid', 'is-hyper-max');
      const hmTipEnd = document.querySelector('.ytdm-heatmap-tip');
      if (hmTipEnd) hmTipEnd.classList.remove('is-space-flight', 'is-hyper-mid', 'is-hyper-max');
      if (wasExtra) {
        toastEl.classList.remove('is-warp-done-pop');
        void toastEl.offsetWidth;
        toastEl.classList.add('is-warp-done-pop');
      }
    }
    if (wasExtra) {
      st.barEl.classList.add('is-warp-finish');
      spawnWarpFinishBurst(st.barEl);
      if (settings.borrowLikeSfx !== false && typeof ytdmSound !== 'undefined') {
        ytdmSound.playWarpSupernova();
      }
    }
    if (st.warpEl && st.warpEl.isConnected) {
      st.warpEl.classList.add('is-ending');
      st.warpRemoveTimer = setTimeout(() => {
        st.warpRemoveTimer = 0;
        if (st.warpEl && st.warpEl.parentElement) st.warpEl.remove();
      }, 480);
    }

    st.returnTimer = setTimeout(() => {
      st.returnTimer = 0;
      if (borrowState !== st) return;
      if (!st.above || !st.above.isConnected || !st.likeHost || !st.likeHost.isConnected) {
        cleanupBorrowedLikeBarNow();
        return;
      }

      const aboveRect = st.above.getBoundingClientRect();
      const likeBtnEl = st.likeHost.querySelector('button, .yt-spec-button-shape-next') || st.likeHost;
      const likeRect = st.likeHost.getBoundingClientRect();
      const likeBtnRect = likeBtnEl.getBoundingClientRect();
      const endLeft = likeRect.left - aboveRect.left;
      const endTop = likeBtnRect.top - aboveRect.top;
      const endW = Math.max(40, likeRect.width);
      const endH = Math.max(20, likeBtnRect.height > 16 ? likeBtnRect.height : likeRect.height);

      // Cập nhật lại vị trí neo của thanh tiến trình phòng trường hợp vừa resize
      const curLeft = Math.max(0, aboveRect.width - 2 - st.targetW);
      st.barEl.style.left = `${curLeft.toFixed(1)}px`;
      st.barEl.classList.remove('is-progressing');

      // Bay trả nút Đăng ký song song với thanh tiến trình bay về nút Like!
      if (st.subBorrowed && st.subHost) {
        launchSubscribeButtonReturn(st, curLeft);
      }
      if (settings.borrowLikeSfx !== false && typeof ytdmSound !== 'undefined') {
        ytdmSound.playBorrowReturn(Boolean(st.subBorrowed));
      }

      const midLeft = curLeft + (endLeft - curLeft) * 0.48;
      const midTop = Math.min(st.targetTop, endTop) - 8;
      const midW = st.targetW + (endW - st.targetW) * 0.52;
      const midH = Math.max(12, endH * 0.56);

      const finishRestore = () => {
        if (borrowState !== st) return;
        if (st.barEl && st.barEl.parentElement) st.barEl.remove();
        if (st.above && st.above.isConnected) {
          st.above.classList.remove('ytdm-borrow-space');
        }
        if (st.likeHost && st.likeHost.isConnected) {
          st.likeHost.inert = false;
          st.likeHost.classList.remove('ytdm-like-borrowed');
          st.likeHost.classList.add('ytdm-like-returned');
          setTimeout(() => {
            if (st.likeHost && st.likeHost.isConnected) {
              st.likeHost.classList.remove('ytdm-like-returned');
            }
          }, 420);
        }
        // Đặt chữ "cảm ơn nha" bám theo trục Y ngang hàng nút Like vừa khôi phục rồi mờ dần biến mất!
        if (st.noteEl && st.noteEl.isConnected) {
          st.isThanks = true;
          st.noteEl.textContent = t('borrowThanks');
          st.noteEl.classList.remove('is-visible', 'is-fading-out');
          void st.noteEl.offsetWidth;
          st.noteEl.classList.add('is-thanks');

          st.thanksFadeTimer = setTimeout(() => {
            st.thanksFadeTimer = 0;
            if (borrowState !== st) return;
            if (st.noteEl) st.noteEl.classList.add('is-fading-out');
            st.thanksRemoveTimer = setTimeout(() => {
              st.thanksRemoveTimer = 0;
              if (borrowState === st) {
                if (st.trackRaf) { cancelAnimationFrame(st.trackRaf); st.trackRaf = 0; }
                if (st.noteEl && st.noteEl.parentElement) st.noteEl.remove();
                borrowState = null;
              }
            }, 420);
          }, 1450);
        } else {
          if (st.trackRaf) { cancelAnimationFrame(st.trackRaf); st.trackRaf = 0; }
          borrowState = null;
        }
      };

      if (typeof st.barEl.animate === 'function') {
        const anim = st.barEl.animate([
          {
            left: `${curLeft.toFixed(1)}px`,
            top: `${st.targetTop}px`,
            width: `${st.targetW}px`,
            height: `${st.targetH}px`,
            backgroundColor: 'rgba(255, 255, 255, 0.22)',
            transform: 'scale(1, 1)',
          },
          {
            left: `${midLeft.toFixed(1)}px`,
            top: `${midTop.toFixed(1)}px`,
            width: `${midW.toFixed(1)}px`,
            height: `${midH.toFixed(1)}px`,
            backgroundColor: 'rgba(255, 255, 255, 0.20)',
            transform: 'scale(0.96, 1.06)',
            offset: 0.45,
          },
          {
            left: `${endLeft.toFixed(1)}px`,
            top: `${endTop.toFixed(1)}px`,
            width: `${endW.toFixed(1)}px`,
            height: `${endH.toFixed(1)}px`,
            backgroundColor: 'rgba(255, 255, 255, 0.14)',
            transform: 'scale(1.06, 0.93)',
            offset: 0.82,
          },
          {
            left: `${endLeft.toFixed(1)}px`,
            top: `${endTop.toFixed(1)}px`,
            width: `${endW.toFixed(1)}px`,
            height: `${endH.toFixed(1)}px`,
            backgroundColor: 'rgba(255, 255, 255, 0.12)',
            transform: 'scale(1, 1)',
          },
        ], {
          duration: 540,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          fill: 'forwards',
        });
        anim.onfinish = finishRestore;
      } else {
        finishRestore();
      }
    }, 240);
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

  function resolveControlHost(player) {
    const chromeControls = player.querySelector('.ytp-chrome-controls') || player;
    const right = chromeControls.querySelector('.ytp-right-controls');
    if (!right) return null;
    const rcLeft = chromeControls.querySelector('.ytp-right-controls-left');
    if (rcLeft && window.getComputedStyle(rcLeft).display !== 'none') {
      return rcLeft;
    }
    return right;
  }

  let settingsMenuObs = null;
  let observedSettingsNode = null;

  function syncHeatmapSettingsMenuItem(player) {
    if (!player) return;
    const settingsEl = player.querySelector('.ytp-popup.ytp-settings-menu');
    if (!settingsEl) return;
    if (observedSettingsNode !== settingsEl) {
      if (settingsMenuObs) settingsMenuObs.disconnect();
      observedSettingsNode = settingsEl;
      settingsMenuObs = new MutationObserver(() => {
        syncHeatmapSettingsMenuItem(player);
      });
      settingsMenuObs.observe(settingsEl, { attributes: true, attributeFilter: ['style', 'class'] });
    }
    const mainPanels = settingsEl.querySelectorAll('.ytp-panel');
    let mainMenu = null;
    for (const p of mainPanels) {
      if (p.querySelector('.ytp-panel-header')) continue;
      const m = p.querySelector('.ytp-panel-menu');
      if (m && m.querySelector('.ytp-menuitem')) {
        mainMenu = m;
        break;
      }
    }
    if (!mainMenu) return;
    let row = mainMenu.querySelector(':scope > .ytdm-heatmap-pin-menuitem');
    let dockRow = mainMenu.querySelector(':scope > .ytdm-heatmap-dock-menuitem');
    const visible = Boolean(settings.enabled && settings.showHeatmap !== false);
    if (!visible) {
      if (row) row.remove();
      if (dockRow) dockRow.remove();
      return;
    }
    if (!row) {
      row = document.createElement('div');
      row.className = 'ytp-menuitem ytdm-heatmap-pin-menuitem';
      row.setAttribute('role', 'menuitemcheckbox');
      row.tabIndex = 0;

      const iconDiv = document.createElement('div');
      iconDiv.className = 'ytp-menuitem-icon';
      iconDiv.innerHTML =
        '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<path d="M3 17.5 C6 17.5 7.5 14 9.5 9.8 C10.8 7 12.2 7 13.6 10.2 C15 13.2 16.8 11.4 18.4 13.4 C19.6 15 20.4 17.5 21 17.5"/>' +
        '<circle cx="11.5" cy="7.9" r="1.9" fill="currentColor" stroke="none"/>' +
        '</svg>';

      const labelDiv = document.createElement('div');
      labelDiv.className = 'ytp-menuitem-label';

      const contentDiv = document.createElement('div');
      contentDiv.className = 'ytp-menuitem-content';
      const toggleBox = document.createElement('div');
      toggleBox.className = 'ytp-menuitem-toggle-checkbox';
      contentDiv.appendChild(toggleBox);

      row.append(iconDiv, labelDiv, contentDiv);

      const onTogglePin = (e) => {
        e.preventDefault();
        e.stopPropagation();
        try {
          chrome.storage.sync.set({ pinHeatmap: !settings.pinHeatmap });
        } catch (_) { /* ignore */ }
      };
      row.addEventListener('click', onTogglePin);
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') onTogglePin(e);
      });
      mainMenu.appendChild(row);
    }
    const labelEl = row.querySelector('.ytp-menuitem-label');
    if (labelEl) labelEl.textContent = t('settingsPinHeatmap');
    row.setAttribute('aria-checked', settings.pinHeatmap ? 'true' : 'false');

    // Khi bật "Luôn hiển thị sóng nhiệt": tự bật nẩy thêm mục con "Đặt sóng nhiệt trong thanh điều khiển" ngay bên dưới!
    if (settings.pinHeatmap) {
      if (!dockRow) {
        dockRow = document.createElement('div');
        dockRow.className = 'ytp-menuitem ytdm-heatmap-dock-menuitem ytdm-hm-sub-pop';
        dockRow.setAttribute('role', 'menuitemcheckbox');
        dockRow.tabIndex = 0;

        const dIcon = document.createElement('div');
        dIcon.className = 'ytp-menuitem-icon';
        dIcon.innerHTML =
          '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
          '<rect x="2.5" y="13.5" width="4" height="5" rx="2"/>' +
          '<rect x="17.5" y="13.5" width="4" height="5" rx="2"/>' +
          '<path d="M8 17.5 C9.5 17.5 10.4 13.5 12 12 C13.6 13.5 14.5 17.5 16 17.5"/>' +
          '</svg>';

        const dLabel = document.createElement('div');
        dLabel.className = 'ytp-menuitem-label';

        const dContent = document.createElement('div');
        dContent.className = 'ytp-menuitem-content';
        const dToggle = document.createElement('div');
        dToggle.className = 'ytp-menuitem-toggle-checkbox';
        dContent.appendChild(dToggle);

        dockRow.append(dIcon, dLabel, dContent);

        const onToggleDock = (e) => {
          e.preventDefault();
          e.stopPropagation();
          try {
            chrome.storage.sync.set({ heatmapInControls: !settings.heatmapInControls });
          } catch (_) { /* ignore */ }
        };
        dockRow.addEventListener('click', onToggleDock);
        dockRow.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') onToggleDock(e);
        });
        row.after(dockRow);
      } else if (row.nextElementSibling !== dockRow) {
        row.after(dockRow);
      }
      const dLbl = dockRow.querySelector('.ytp-menuitem-label');
      if (dLbl) dLbl.textContent = t('settingsHeatmapInControls');
      dockRow.setAttribute('aria-checked', settings.heatmapInControls ? 'true' : 'false');
    } else if (dockRow) {
      dockRow.remove();
    }
  }

  function ensureToggle(player) {
    const host = resolveControlHost(player);
    if (!host) return;
    // Khử trùng lặp tuyệt đối mọi nút .ytdm-toggle nếu có (kể cả khi kéo nhóm nút giữa trái ↔ phải)
    const allBtns = Array.from(player.querySelectorAll('.ytdm-toggle'));
    let btn = allBtns[0] || null;
    for (let i = 1; i < allBtns.length; i++) allBtns[i].remove();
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
    } else if (btn.parentElement !== host) {
      const composer = host.querySelector(':scope > .ytdm-composer');
      if (composer) composer.after(btn);
      else host.prepend(btn);
    }
    btn.classList.toggle('ytdm-off', !settings.enabled);
    const label = settings.enabled ? t('btnTurnOff') : t('btnTurnOn');
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.setAttribute('aria-pressed', String(!!settings.enabled));

    // Dọn bỏ nút icon sóng nhiệt trên thanh điều khiển (đã đặt gọn trong Hộp Cài đặt YouTube)
    for (const oldPin of player.querySelectorAll('.ytdm-heatmap-pin-btn')) {
      oldPin.remove();
    }

    syncHeatmapSettingsMenuItem(player);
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
    const host = resolveControlHost(player);
    if (!host) return;

    const visible = settings.enabled && settings.showComposer && !!currentVid;
    const allWraps = Array.from(player.querySelectorAll('.ytdm-composer'));
    let wrap = allWraps[0] || null;
    for (let i = 1; i < allWraps.length; i++) allWraps[i].remove();
    if (!wrap) {
      if (!visible) return;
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

      const replyCancelBtn = document.createElement('button');
      replyCancelBtn.type = 'button';
      replyCancelBtn.className = 'ytdm-reply-cancel';
      replyCancelBtn.textContent = '×';
      replyCancelBtn.hidden = true;
      replyCancelBtn.title = t('replyCancel');
      replyCancelBtn.setAttribute('aria-label', t('replyCancel'));

      const sep = document.createElement('span');
      sep.className = 'ytdm-sep';
      sep.setAttribute('aria-hidden', 'true');

      wrap.append(replyCancelBtn, input, virtualBtn, tsBtn, sendBtn, sep);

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

        // Chế độ trả lời bình luận đang ghim
        if (replyTarget) {
          const target = replyTarget;
          if (settings.soundEffects !== false && typeof ytdmSound !== 'undefined') {
            ytdmSound.playPost(!!settings.virtualComment, r.video);
          }
          // Kích hoạt sóng xung kích ánh sáng trên thanh điều khiển KiraGlass giống lúc đăng bình luận thường
          try {
            const p = getPlayer();
            if (p) {
              p.dispatchEvent(new CustomEvent('yt-danmaku-launch', {
                bubbles: true,
                detail: { x: fromRect.left + fromRect.width * 0.5, y: fromRect.top + fromRect.height * 0.5 },
              }));
            }
          } catch (_) { /* ignore */ }
          wrap.classList.remove('ytdm-sent');
          void wrap.offsetWidth;
          wrap.classList.add('ytdm-sent');
          input.value = '';
          wrap.classList.remove('has-text');

          const profile = getCurrentUserProfile(vid);
          const fromRect = wrap.getBoundingClientRect();
          const isVirtualReply = !!settings.virtualComment || !!(target.item && target.item.isVirtual);
          if (isVirtualReply) {
            r.appendPostedReply(target.key, {
              id: 'vr-' + Date.now(),
              author: profile.author,
              avatar: profile.avatar,
              text,
              publishedTime: t('justNow'),
              likes: 0,
              isLiked: false,
              isVirtual: true,
            }, fromRect);
            clearReplyTarget(false);
            if (vid === currentVid) toast(t('toastReplyVirtual'), 2000);
            return;
          }

          try {
            const store = getOrCreateStore(vid);
            const params = target.replyCreateParams || (target.item && target.item.replyCreateParams);
            const res = await store.postReply(params, text);
            if (res && res.ok) {
              if (res.author || res.avatar) saveProfile(res.author, res.avatar);
              if (renderer && vid === currentVid) {
                renderer.appendPostedReply(target.key, {
                  id: res.commentId || ('r-' + Date.now()),
                  author: (res && res.author) || profile.author,
                  avatar: (res && res.avatar) || profile.avatar,
                  text,
                  publishedTime: t('justNow'),
                  likes: 0,
                  isLiked: false,
                }, fromRect);
              }
              clearReplyTarget(false);
              if (vid === currentVid) toast(t('toastReplyPosted'), 2400);
            } else if (vid === currentVid) {
              const reason = (res && res.reason) || (res && res.reasonKey ? t(res.reasonKey) : t('errUnknown'));
              toast(t('toastReplyFailed', { reason }), 3500);
            }
          } catch (e) {
            console.warn('[KiraDan] postReply failed:', e);
            if (vid === currentVid) toast(t('toastReplyError'), 3500);
          }
          return;
        }

        // 1. Phóng ngay bình luận từ ô nhập lên các làn chạy phía trên (cùng giao diện)
        if (settings.soundEffects !== false && typeof ytdmSound !== 'undefined') {
          ytdmSound.playPost(!!settings.virtualComment, r.video);
        }
        const profile = getCurrentUserProfile(vid);
        const rect = wrap.getBoundingClientRect();
        const it = r.addUserComment({
          text,
          author: profile.author,
          avatar: profile.avatar,
          isVirtual: !!settings.virtualComment,
          publishedTime: t('justNow'),
        }, rect);
        if (it) {
          let list = userComments.get(vid);
          if (!list) {
            list = [];
            userComments.set(vid, list);
          }
          list.push(it);
        }

        // Phát tín hiệu đồng bộ hiệu ứng gợn sóng ánh sáng cho YouTube Liquid Glass (nếu đang bật)
        try {
          const p = getPlayer();
          (p || window).dispatchEvent(new CustomEvent('yt-danmaku-launch', {
            bubbles: true,
            detail: {
              x: rect.left + rect.width * 0.5,
              y: rect.top + rect.height * 0.5,
              width: rect.width,
              height: rect.height,
              virtual: !!settings.virtualComment,
            },
          }));
        } catch (_) { /* ignore */ }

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
          console.warn('[KiraDan] postComment failed:', e);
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
          if (replyTarget) clearReplyTarget(true);
          input.blur();
        }
      });
      replyCancelBtn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
      });
      replyCancelBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        clearReplyTarget(true);
      });
      input.addEventListener('input', () => {
        wrap.classList.toggle('has-text', input.value.trim().length > 0);
      });
      input.addEventListener('focus', () => {
        wrap.classList.add('is-focused');
        const p = getPlayer();
        if (p) p.classList.add('ytdm-typing');
        if (settings.soundEffects !== false && typeof ytdmSound !== 'undefined') {
          ytdmSound.warmUp();
        }
      });
      input.addEventListener('blur', () => {
        wrap.classList.remove('is-focused');
        const p = getPlayer();
        if (p && !replyTarget) p.classList.remove('ytdm-typing');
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

    const isVirtual = !!settings.virtualComment;
    const inpEl = wrap.querySelector('.ytdm-input');
    if (inpEl) inpEl.setAttribute('aria-label', t('inputAria'));
    const tsEl = wrap.querySelector('.ytdm-ts-btn');
    if (tsEl) {
      const tsLbl = t('tsBtnTitle');
      tsEl.title = tsLbl;
      tsEl.setAttribute('aria-label', tsLbl);
    }
    const sendEl = wrap.querySelector('.ytdm-send');
    if (sendEl) {
      sendEl.title = t('sendTitle');
      sendEl.setAttribute('aria-label', t('sendAria'));
    }
    const cancelEl = wrap.querySelector('.ytdm-reply-cancel');
    if (cancelEl) {
      const cLbl = t('replyCancel');
      cancelEl.title = cLbl;
      cancelEl.setAttribute('aria-label', cLbl);
    }
    const prevVis = wrap._ytdmVisible;
    wrap._ytdmVisible = visible;

    if (wrap._ytdmHideTimer) {
      clearTimeout(wrap._ytdmHideTimer);
      wrap._ytdmHideTimer = 0;
    }

    if (prevVis === undefined) {
      // Initial mount (e.g. F5): apply immediately with zero flash
      wrap.classList.remove('ytdm-collapsing');
      wrap.hidden = !visible;
      wrap.classList.toggle('ytdm-hidden', !visible);
      if (visible) {
        wrap.style.removeProperty('display');
      } else {
        wrap.style.setProperty('display', 'none', 'important');
      }
    } else if (prevVis !== visible) {
      // Animated push-collapse / push-expand when toggling KiraDan ON/OFF!
      const p = getPlayer();
      if (p) {
        p.dispatchEvent(new CustomEvent('yt-danmaku-toggle', { detail: { visible } }));
      }
      if (visible) {
        wrap.hidden = false;
        wrap.classList.remove('ytdm-hidden');
        wrap.style.removeProperty('display');
        wrap.classList.add('ytdm-collapsing');
        void wrap.offsetWidth;
        requestAnimationFrame(() => {
          if (wrap.isConnected && wrap._ytdmVisible) {
            wrap.classList.remove('ytdm-collapsing');
          }
        });
      } else {
        wrap.classList.remove('is-focused');
        wrap.classList.add('ytdm-collapsing');
        wrap._ytdmHideTimer = setTimeout(() => {
          wrap._ytdmHideTimer = 0;
          if (!wrap.isConnected || wrap._ytdmVisible) return;
          wrap.hidden = true;
          wrap.classList.add('ytdm-hidden');
          wrap.classList.remove('ytdm-collapsing');
          wrap.style.setProperty('display', 'none', 'important');
        }, 320);
      }
    }
    wrap.classList.toggle('is-virtual', isVirtual);
    wrap.classList.toggle('is-replying', !!replyTarget);
    const rCancel = wrap.querySelector('.ytdm-reply-cancel');
    if (rCancel) {
      rCancel.hidden = !replyTarget;
      rCancel.title = t('replyCancel');
      rCancel.setAttribute('aria-label', t('replyCancel'));
    }
    const inp = wrap.querySelector('.ytdm-input');
    if (inp) {
      const targetAuthor = replyTarget
        ? (replyTarget.mentionAuthor || (replyTarget.item && replyTarget.item.author) || '')
        : '';
      inp.placeholder = replyTarget
        ? t('replyPlaceholder', { author: targetAuthor })
        : t(isVirtual ? 'inputPlaceholderVirtual' : 'inputPlaceholder');
      inp.setAttribute('aria-label', t('inputAria'));
      if (!visible && document.activeElement === inp) inp.blur();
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

  function updateComposerReplyUI() {
    const p = getPlayer();
    if (!p) return;
    ensureComposer(p);
    if (replyTarget) {
      p.classList.add('ytdm-typing');
    } else {
      const inp = p.querySelector('.ytdm-composer .ytdm-input');
      if (!inp || document.activeElement !== inp) p.classList.remove('ytdm-typing');
    }
  }

  function startReply(target) {
    replyTarget = target;
    updateComposerReplyUI();
    const p = getPlayer();
    const comp = p && p.querySelector('.ytdm-composer');
    const inp = comp && comp.querySelector('.ytdm-input');
    if (inp) {
      // Nếu bấm trả lời một người cụ thể trong danh sách phản hồi → tự điền @Tên vào đầu giống YouTube
      const mention = target && target.mentionAuthor ? String(target.mentionAuthor).trim() : '';
      if (mention) {
        const prefix = (mention.startsWith('@') ? mention : '@' + mention) + ' ';
        const cur = inp.value.replace(/^@\S+\s+/, '');
        inp.value = (prefix + cur).slice(0, inp.maxLength || 300);
        if (comp) comp.classList.toggle('has-text', inp.value.trim().length > 0);
      }
      try {
        inp.focus();
        inp.setSelectionRange(inp.value.length, inp.value.length);
      } catch (_) { /* ignore */ }
    }
  }

  function clearReplyTarget(closeCard = false) {
    const had = !!replyTarget;
    replyTarget = null;
    if (had) updateComposerReplyUI();
    if (closeCard && renderer) renderer.closePinned(true);
  }

  // Click ra ngoài bình luận đang ghim / hộp chuột phải / hộp phản hồi → thu gọn mượt,
  // cho bay tiếp, trả hộp về bình luận thường và CHẶN không cho click đóng đó làm tạm dừng video!
  let suppressNextPlayerClickUntil = 0;
  document.addEventListener('pointerdown', (e) => {
    if (!renderer || !renderer.pinnedKey) return;
    const tEl = e.target;
    if (renderer.isPointInsidePinned(tEl)) return;
    const p = getPlayer();
    const comp = p && p.querySelector('.ytdm-composer');
    if (comp && comp.contains(tEl)) return;
    if (p && p.contains(tEl) && !(tEl.closest && tEl.closest('.ytp-chrome-bottom'))) {
      suppressNextPlayerClickUntil = Date.now() + 400;
    }
    renderer.closePinned(false);
  }, true);

  document.addEventListener('click', (e) => {
    if (!suppressNextPlayerClickUntil) return;
    if (Date.now() > suppressNextPlayerClickUntil) {
      suppressNextPlayerClickUntil = 0;
      return;
    }
    const p = getPlayer();
    if (p && p.contains(e.target) && !(e.target.closest && e.target.closest('.ytp-chrome-bottom'))) {
      suppressNextPlayerClickUntil = 0;
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);

  function ensureRenderer() {
    const player = getPlayer();
    if (!player) return null;
    const video = player.querySelector('video.html5-main-video') || player.querySelector('video');
    if (!video) return null;
    if (renderer && (renderer.player !== player || renderer.video !== video || !renderer.layer.isConnected)) {
      renderer.destroy();
      renderer = null;
      scheduledVid = null;
      clearReplyTarget(false);
    }
    if (!renderer) {
      renderer = new YtdmRenderer(player, video, settings);
      renderer.setHandlers({
        onLike: async (item, wantLike) => {
          // Chế độ Ghost Comment hoặc bình luận ảo / vừa đăng chưa có endpoint → Like ảo cục bộ, không gửi lên YouTube
          if (settings.virtualComment || (item && item.isVirtual) || !(item && (wantLike ? item.likeAction : item.unlikeAction))) {
            return { ok: true };
          }
          const vid = currentVid;
          if (!vid) return { ok: false };
          try {
            const store = getOrCreateStore(vid);
            const res = await store.toggleLike(item, wantLike);
            if (res && !res.ok && vid === currentVid) {
              const reason = res.reason || (res.reasonKey ? t(res.reasonKey) : t('errUnknown'));
              toast(t('toastLikeFailed', { reason }), 2600);
            }
            return res;
          } catch (err) {
            console.warn('[KiraDan] toggleLike failed:', err);
            if (vid === currentVid) toast(t('toastLikeError'), 2600);
            return { ok: false };
          }
        },
        onHeart: async (item, wantHeart) => {
          if (settings.virtualComment || (item && item.isVirtual) || !(item && (wantHeart ? item.heartAction : item.unheartAction))) {
            return { ok: true };
          }
          const vid = currentVid;
          if (!vid) return { ok: false };
          try {
            const store = getOrCreateStore(vid);
            const res = await store.toggleHeart(item, wantHeart);
            if (res && !res.ok && vid === currentVid) {
              const reason = res.reason || (res.reasonKey ? t(res.reasonKey) : t('errUnknown'));
              toast(t('toastHeartFailed', { reason }), 2600);
            }
            return res;
          } catch (err) {
            console.warn('[KiraDan] toggleHeart failed:', err);
            if (vid === currentVid) toast(t('toastHeartError'), 2600);
            return { ok: false };
          }
        },
        onFetchReplies: async (token) => {
          const vid = currentVid;
          if (!vid || !token) return { replies: [], next: null };
          const store = getOrCreateStore(vid);
          return store.fetchReplies(token);
        },
        onStartReply: (target) => startReply(target),
        onCloseReply: () => clearReplyTarget(false),
        onCopyText: async (txt, isLink) => {
          if (!txt) return;
          let ok = false;
          try {
            if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
              await navigator.clipboard.writeText(txt);
              ok = true;
            }
          } catch (_) { /* fallback below */ }
          if (!ok) {
            try {
              const ta = document.createElement('textarea');
              ta.value = txt;
              ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none;';
              document.body.appendChild(ta);
              ta.select();
              ok = document.execCommand('copy');
              ta.remove();
            } catch (_) { /* ignore */ }
          }
          if (ok) toast(t(isLink ? 'toastCopiedLink' : 'toastCopiedText'), 1800);
        },
        onReport: async (item) => {
          if (!item) return;
          const res = await ytdmBridge('openReportDialog', 1800, {
            commentId: item.id || '',
            reportEndpoint: item.reportEndpoint || null,
            text: item.fullText || item.text || '',
            author: item.author || '',
          });
          if (!res || !res.ok) {
            toast(t('toastReportFallback'), 2800);
          }
        },
        onTranslate: (text, targetLang) => new Promise((resolve) => {
          try {
            chrome.runtime.sendMessage({ type: 'YTDM_TRANSLATE', text, targetLang }, (res) => {
              if (chrome.runtime.lastError || !res || !res.ok) {
                toast(t('toastTranslateError'), 2400);
                return resolve({ ok: false });
              }
              resolve(res);
            });
          } catch (_) {
            toast(t('toastTranslateError'), 2400);
            resolve({ ok: false });
          }
        }),
      });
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
      activeDuration = duration;
      activeBaseCount = 0;
      activeBuilder = new YtdmScheduleBuilder(duration, settings, vid);
      r.setUserItems(userComments.get(vid) || []);

      // Nếu đã có sẵn bình luận trong bộ nhớ (đổi cài đặt hoặc xem lại): chạy ngay
      const hasCachedComments = store.items.length > 0;
      if (hasCachedComments) {
        activeBuilder.add(store.items, r.video.currentTime || 0);
        r.setSchedule(activeBuilder.schedule(), false);
        scheduledVid = vid;
      }

      // Hẹn 3 giây sau khi bắt đầu tải bình luận chính sẽ chạy animation trượt sáng hiện Heatmap,
      // rồi tiếp tục uốn biến đổi đường cong mượt theo thời gian thực khi gom thêm bình luận dấu mốc!
      let heatmapRevealTimer = 0;
      if (hasCachedComments && (activeBuilder.full || store.exhausted)) {
        r.markHeatmapScanComplete();
      } else {
        heatmapRevealTimer = setTimeout(() => {
          heatmapRevealTimer = 0;
          if (!signal.aborted && vid === currentVid && settings.enabled) {
            r.markHeatmapScanComplete();
          }
        }, 3000);
        signal.addEventListener('abort', () => {
          if (heatmapRevealTimer) { clearTimeout(heatmapRevealTimer); heatmapRevealTimer = 0; }
        }, { once: true });
      }

      // Tính mẫu số mục tiêu thực tế cho pha mật độ chính (không hiển thị 85/400 nếu video chỉ có 85 bình luận!)
      const getEffectiveMainTotal = (curCount) => {
        const tot = store.totalCommentCount || 0;
        if (tot > 0 && tot < N) {
          let knownReplies = 0;
          for (let i = 0; i < store.items.length; i++) knownReplies += (store.items[i].replyCount || 0);
          const estThreads = Math.max(curCount, tot - knownReplies);
          return Math.max(1, Math.min(N, estThreads));
        }
        return Math.max(1, N);
      };

      // Tải thêm từng trang và đẩy ngay vào lịch để vừa tải vừa chạy luôn
      if (!activeBuilder.full && !store.exhausted) {
        startBorrowedLikeBar('primary');
        const initMainTotal = getEffectiveMainTotal(activeBuilder.items.length);
        if (settings.enabled) {
          toast(activeBuilder.items.length
            ? t('toastLoadingProgress', { cur: Math.min(activeBuilder.items.length, initMainTotal), total: initMainTotal })
            : t('toastLoading'), 0);
        }
        await store.fetchUntil(want, signal, () => {
          if (vid !== currentVid) return false;
          if (store.userAvatar || store.userAuthor) saveProfile(store.userAuthor, store.userAvatar);
          const added = activeBuilder.add(store.items, r.video.currentTime || 0);
          if (added > 0) {
            r.setSchedule(activeBuilder.schedule(), true);
            scheduledVid = vid;
          }
          const effMainTotal = getEffectiveMainTotal(activeBuilder.items.length);
          const curMain = Math.min(activeBuilder.items.length, effMainTotal);
          updateBorrowedLikeBar(curMain / Math.max(1, effMainTotal));
          if (settings.enabled) {
            toast(t('toastLoadingProgress', { cur: curMain, total: effMainTotal }), 0);
          }
          if (activeBuilder.full) return false;
          return true;
        });
      }
      if (signal.aborted || vid !== currentVid) return;

      if (store.disabled || !store.items.length) {
        if (heatmapRevealTimer) { clearTimeout(heatmapRevealTimer); heatmapRevealTimer = 0; }
        finishBorrowedLikeBar(true);
        r.setSchedule([], false);
        scheduledVid = vid;
        if (settings.enabled) toast(t('toastNoComments'), 3500);
        return;
      }

      if (activeBuilder.add(store.items, r.video.currentTime || 0) > 0 || scheduledVid !== vid) {
        r.setSchedule(activeBuilder.schedule(), scheduledVid === vid);
        scheduledVid = vid;
      }

      const extraCap = Math.min(5000, Math.max(0, Number(settings.extraFetchLimit) || 0));
      const baseCount = store.items.length;
      activeBaseCount = baseCount;
      const extraTarget = baseCount + extraCap;
      const willRunExtra = extraCap > 0 && !store.exhausted && !signal.aborted && vid === currentVid;

      const schedule = activeBuilder.schedule();
      const timed = schedule.filter((x) => x.timed).length;
      const media = schedule.filter((x) => x.image).length;
      if (settings.enabled) {
        if (store.exhausted) {
          // Video ít bình luận → đã tải hết sạch toàn bộ bình luận ngay trong pha đầu
          toast(t('toastAllLoaded', { total: store.items.length, timed, media }), 3800);
        } else {
          const extra = [
            timed ? t('toastTimedPart', { n: timed }) : '',
            media ? t('toastMediaPart', { n: media }) : '',
          ].filter(Boolean).join(', ');
          toast(t('toastSelected', { count: schedule.length, dur: fmtDuration(duration) })
            + (extra ? ` (${extra})` : ''), willRunExtra ? 2200 : 3500);
        }
      }

      // Giai đoạn 2: Tải thêm phụ âm thầm tối đa `extraFetchLimit` (tối đa 5000) bình luận
      // Không bị hủy ngang khi người dùng tích/bỏ tích lọc hay bật/tắt tính năng trong popup!
      if (willRunExtra) {
        // Tính mẫu số mục tiêu thực tế cho pha bình luận phụ:
        // Nếu video có ít bình luận hơn giới hạn đặt (vd 1.8k < 5000), tự trừ số phản hồi đã biết (replyCount)
        // để mẫu số hội tụ chính xác theo số bình luận gốc thực tế của video và thanh tiến trình chạy chuẩn 0% -> 100%!
        const getEffectiveExtraTotal = (scannedNow) => {
          const cap = Math.max(1, extraCap);
          const tot = store.totalCommentCount || 0;
          if (tot > 0) {
            let knownReplies = 0;
            for (let i = 0; i < store.items.length; i++) knownReplies += (store.items[i].replyCount || 0);
            const estExtra = Math.max(scannedNow, tot - baseCount - knownReplies);
            if (estExtra < cap) return Math.max(1, estExtra);
          }
          return cap;
        };
        const initExtraTotal = getEffectiveExtraTotal(0);
        let totalAddedExtra = 0;
        let phase2Active = true;
        startBorrowedLikeBar('extra');
        publishExtraStatus({
          state: 'loading',
          videoId: vid,
          cur: 0,
          total: initExtraTotal,
          added: 0,
        }, true);
        // Sau khi toast "Đã tải X bình luận..." hết hạn (~2.25s), tự chuyển sang hiện trạng thái đang tải phụ
        const startToastTimer = setTimeout(() => {
          if (!phase2Active || signal.aborted || vid !== currentVid || !settings.enabled) return;
          const scannedNow = Math.max(0, store.items.length - baseCount);
          const effExtra = getEffectiveExtraTotal(scannedNow);
          toast(t('toastExtraLoading', {
            cur: Math.min(scannedNow, effExtra),
            total: effExtra,
            added: totalAddedExtra,
          }), 0, true);
        }, 2250);
        let lastScheduleFlushMs = 0;
        let pendingExtraFlush = false;
        let lastToastUpdateMs = 0;
        try {
          await store.fetchUntil(extraTarget, signal, () => {
            if (signal.aborted || vid !== currentVid) return false;
            if (store.userAvatar || store.userAuthor) saveProfile(store.userAuthor, store.userAvatar);
            const addedExtra = activeBuilder ? activeBuilder.add(store.items, r.video.currentTime || 0, true) : 0;
            const nowMs = performance.now();
            if (addedExtra > 0) {
              totalAddedExtra += addedExtra;
              pendingExtraFlush = true;
              // Gom đợt relayout tối đa 1 lần / 900ms để tránh tăng vọt CPU khi đang quét bình luận nền
              if (nowMs - lastScheduleFlushMs >= 900 && activeBuilder) {
                r.setSchedule(activeBuilder.schedule(), true);
                lastScheduleFlushMs = nowMs;
                pendingExtraFlush = false;
              }
            }
            const scannedNow = Math.max(0, store.items.length - baseCount);
            const effExtra = getEffectiveExtraTotal(scannedNow);
            const shownCur = Math.min(scannedNow, effExtra);
            updateBorrowedLikeBar(shownCur / Math.max(1, effExtra));
            publishExtraStatus({
              state: 'loading',
              videoId: vid,
              cur: shownCur,
              total: effExtra,
              added: totalAddedExtra,
            });
            // Giãn nhịp cập nhật chữ toast (~450ms) để không đánh thức WebGL toast liên tục mỗi gói mạng
            if (settings.enabled && nowMs - lastToastUpdateMs >= 450) {
              lastToastUpdateMs = nowMs;
              toast(t('toastExtraLoading', {
                cur: shownCur,
                total: effExtra,
                added: totalAddedExtra,
              }), 0, true);
            }
            return true;
          }, 160, true);
          if (pendingExtraFlush && !signal.aborted && vid === currentVid && activeBuilder) {
            r.setSchedule(activeBuilder.schedule(), true);
            pendingExtraFlush = false;
          }
          if (!signal.aborted && vid === currentVid && settings.enabled) {
            r.markHeatmapScanComplete();
          }
          phase2Active = false;
          clearTimeout(startToastTimer);
          finishBorrowedLikeBar(false);
          const totalScanned = Math.max(0, store.items.length - baseCount);
          const finalExtraTotal = store.exhausted ? Math.max(1, totalScanned) : Math.max(1, extraCap);
          if (!signal.aborted && vid === currentVid) {
            publishExtraStatus({
              state: 'done',
              videoId: vid,
              cur: totalScanned,
              total: finalExtraTotal,
              added: totalAddedExtra,
            }, true);
            const showFinishToast = () => {
              if (signal.aborted || vid !== currentVid || !settings.enabled) return;
              if (store.exhausted) {
                // Đã quét hết sạch toàn bộ bình luận của video (ít hơn giới hạn đã đặt)
                const finalSched = activeBuilder ? activeBuilder.schedule() : [];
                const allTimed = finalSched.filter((x) => x.timed).length;
                const allMedia = finalSched.filter((x) => x.image).length;
                toast(t('toastAllLoaded', {
                  total: store.items.length,
                  timed: allTimed,
                  media: allMedia,
                }), 3800);
              } else if (totalAddedExtra > 0) {
                // Video nhiều bình luận hơn giới hạn → báo đã quét xong đúng mức giới hạn người dùng đặt
                toast(t('toastExtraLimitDone', {
                  limit: Math.min(totalScanned, finalExtraTotal) || finalExtraTotal,
                  added: totalAddedExtra,
                }), 3200);
              } else if (totalScanned > 0) {
                toast(t('toastExtraDoneNone', { scanned: Math.min(totalScanned, finalExtraTotal) || finalExtraTotal }), 2400);
              } else {
                hideToast();
              }
            };
            const waitMs = Math.max(0, toastHoldUntil - Date.now());
            if (waitMs > 0) setTimeout(showFinishToast, waitMs + 40);
            else showFinishToast();
          }
        } catch (bgErr) {
          phase2Active = false;
          clearTimeout(startToastTimer);
          if (bgErr && bgErr.name === 'AbortError') {
            finishBorrowedLikeBar(true);
            publishExtraStatus(null, true);
            throw bgErr;
          }
          finishBorrowedLikeBar(false);
          const totalScanned = Math.max(0, store.items.length - baseCount);
          const fallbackTotal = Math.max(1, extraCap);
          publishExtraStatus(totalScanned > 0
            ? { state: 'done', videoId: vid, cur: totalScanned, total: fallbackTotal, added: totalAddedExtra }
            : null, true);
          if (totalAddedExtra > 0 && vid === currentVid) {
            toast(t('toastExtraAdded', { n: totalAddedExtra }), 2600);
          } else {
            hideToast();
          }
          if (vid === currentVid && settings.enabled) r.markHeatmapScanComplete();
        }
      } else {
        finishBorrowedLikeBar(false);
        publishExtraStatus(null, true);
        if (!signal.aborted && vid === currentVid && settings.enabled) {
          r.markHeatmapScanComplete();
        }
      }
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      console.debug('[KiraDan]', e);
      if (!store || !store.items || !store.items.length) {
        toast(t('toastLoadError'), 3000);
      }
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
    videoOpenTs = performance.now();
    scheduledVid = null;
    activeBuilder = null;
    activeDuration = 0;
    activeBaseCount = 0;
    clearReplyTarget(false);
    if (reloadTimer) { clearTimeout(reloadTimer); reloadTimer = 0; }
    if (loadAbort) { loadAbort.abort(); loadAbort = null; }
    if (renderer) {
      renderer.resetForVideo();
      if (vid && userComments.has(vid)) {
        renderer.setUserItems(userComments.get(vid));
      }
    }
    const p = getPlayer();
    if (p) ensureComposer(p);
    cleanupBorrowedLikeBarNow();
    hideToast();
    publishExtraStatus(null, true);
    if (vid) {
      waitFor(() => ensureRenderer(), 20000).then(() => {});
      load();
    }
  }

  let activeBuilder = null;
  let activeDuration = 0;
  let activeBaseCount = 0;

  function rebuildScheduleInPlace() {
    if (!currentVid || !renderer || !activeDuration) return;
    const store = stores.get(currentVid);
    if (!store || !store.items.length) return;
    const nextBuilder = new YtdmScheduleBuilder(activeDuration, settings, currentVid);
    const curT = renderer.video ? (renderer.video.currentTime || 0) : 0;
    if (activeBaseCount > 0 && activeBaseCount < store.items.length) {
      nextBuilder.add(store.items.slice(0, activeBaseCount), curT, false);
      nextBuilder.add(store.items, curT, true);
    } else {
      nextBuilder.add(store.items, curT, false);
    }
    activeBuilder = nextBuilder;
    renderer.setSchedule(nextBuilder.schedule(), false);
  }

  function scheduleReload() {
    if (reloadTimer) clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => {
      reloadTimer = 0;
      if (settings.enabled && currentVid) load();
    }, 140);
  }

  let suppressKiraLangSync = false;

  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    const prev = { ...settings };
    const rawNext = { ...settings };
    let anyRelevant = false;
    for (const [k, ch] of Object.entries(changes)) {
      if (!(k in YTDM_DEFAULTS)) continue;
      rawNext[k] = ch.newValue === undefined ? YTDM_DEFAULTS[k] : ch.newValue;
      anyRelevant = true;
    }
    if (!anyRelevant) return;

    settings = ytdmSanitizeSettings(rawNext);
    if (settings.borrowLikeBar === false && prev.borrowLikeBar !== false) {
      cleanupBorrowedLikeBarNow();
    }
    let needsRefilter = false;
    for (const k of YTDM_RELOAD_KEYS) {
      if (settings[k] !== prev[k]) {
        needsRefilter = true;
        break;
      }
    }

    if (renderer) renderer.applySettings(settings, false);
    const p = getPlayer();
    if (p && currentVid) {
      ensureToggle(p);
      ensureComposer(p);
    }
    if (settings.lang !== prev.lang) {
      if (p) syncHeatmapSettingsMenuItem(p);
      if (borrowState && borrowState.noteEl && borrowState.noteEl.isConnected) {
        borrowState.noteEl.textContent = t(
          borrowState.isThanks ? 'borrowThanks' : (borrowState.subBorrowed ? 'borrowSubAsk' : 'borrowAsk')
        );
      }
      if (toastEl && toastEl.classList.contains('show') && activeToastI18n) {
        renderToastContent(toastEl, t(activeToastI18n.key, activeToastI18n.vars), false);
      }
      if (!suppressKiraLangSync) {
        try {
          window.dispatchEvent(new CustomEvent('yt-kira-lang-sync', {
            detail: { lang: settings.lang, source: 'kiradan' }
          }));
        } catch (_) { /* ignore */ }
      }
    }

    if (!currentVid) return;
    if (settings.enabled && !prev.enabled) {
      toast(t('toastEnabled'), 1500);
      if (scheduledVid !== currentVid && !loadAbort) scheduleReload();
    } else if (!settings.enabled && prev.enabled) {
      // KHÔNG hủy tiến trình quét bình luận phụ đang chạy nền khi tạm tắt KiraDan!
      toast(t('toastDisabled'), 1500);
    } else if (needsRefilter) {
      // Lọc & xếp lịch lại trực tiếp từ bộ nhớ RAM đã tải — KHÔNG hủy hay tải lại pha quét phụ!
      rebuildScheduleInPlace();
    }
  });
  }

  (async () => {
    loadCachedProfile();
    settings = await ytdmLoadSettings();
    document.addEventListener('yt-navigate-start', () => {
      // Dọn sạch ngay khoảnh khắc vừa bấm chuyển sang video khác (trước khi video mới bắt đầu phát)
      if (renderer) renderer.resetForVideo();
      clearReplyTarget(false);
      if (loadAbort) { loadAbort.abort(); loadAbort = null; }
    });
    document.addEventListener('yt-navigate-finish', onNavigate);
    document.addEventListener('yt-page-data-updated', onNavigate);
    window.addEventListener('popstate', onNavigate);
    // Đồng bộ ngôn ngữ tức thì 2 chiều giữa KiraDan ↔ KiraGlass
    window.addEventListener('yt-kira-lang-sync', (ev) => {
      const d = ev && ev.detail;
      if (!d || d.source === 'kiradan' || !d.lang) return;
      if (!['vi', 'en', 'ja', 'zh', 'ko'].includes(d.lang)) return;
      if (settings.lang === d.lang) return;
      suppressKiraLangSync = true;
      try {
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.sync) {
          chrome.storage.sync.set({ lang: d.lang });
        }
      } catch (_) { /* ignore */ }
      setTimeout(() => { suppressKiraLangSync = false; }, 120);
    });
    // Dự phòng khi sự kiện SPA bị bỏ lỡ / nút bị YouTube vẽ lại (bỏ qua hoàn toàn khi tab đang ẩn)
    setInterval(() => {
      if (document.hidden) return;
      onNavigate();
    }, 2500);
    onNavigate();
  })();
})();
