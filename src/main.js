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

  /* ---------- Toast (hiển thị tư cách phụ đề ở giữa phía dưới, đồng bộ kính KiraGlass) ---------- */
  function notifyToastState(p, visible) {
    if (!p) return;
    try {
      p.dispatchEvent(new CustomEvent('yt-danmaku-toast-change', {
        bubbles: true,
        detail: { visible: !!visible },
      }));
    } catch (_) { /* ignore */ }
  }

  function toast(msg, ms = 2500, isBackground = false) {
    if (isBackground && Date.now() < toastHoldUntil) return;
    const p = getPlayer();
    if (!p) return;
    if (!toastEl || !p.contains(toastEl)) {
      toastEl = document.createElement('div');
      toastEl.className = 'ytdm-toast';
      p.appendChild(toastEl);
    }
    toastEl.textContent = String(msg || '');
    toastEl.classList.add('show');
    notifyToastState(p, true);
    clearTimeout(toastTimer);
    if (!isBackground) {
      toastHoldUntil = ms > 0 ? Date.now() + ms : 0;
    }
    if (ms > 0) {
      toastTimer = setTimeout(() => {
        if (toastEl) toastEl.classList.remove('show');
        notifyToastState(getPlayer(), false);
      }, ms);
    }
  }
  function hideToast() {
    clearTimeout(toastTimer);
    toastHoldUntil = 0;
    if (toastEl) toastEl.classList.remove('show');
    notifyToastState(getPlayer(), false);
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

      const extraCap = Math.min(2000, Math.max(0, Number(settings.extraFetchLimit) || 0));
      const willRunExtra = extraCap > 0 && !store.exhausted && !signal.aborted && vid === currentVid
        && store.items.length < (want + extraCap);

      const schedule = builder.schedule();
      const timed = schedule.filter((x) => x.timed).length;
      const media = schedule.filter((x) => x.image).length;
      const extra = [
        timed ? t('toastTimedPart', { n: timed }) : '',
        media ? t('toastMediaPart', { n: media }) : '',
      ].filter(Boolean).join(', ');
      toast(t('toastSelected', { count: schedule.length, dur: fmtDuration(duration) })
        + (extra ? ` (${extra})` : ''), willRunExtra ? 2200 : 3500);

      // Giai đoạn 2: Tải thêm phụ âm thầm tối đa `extraFetchLimit` (mặc định 2000) bình luận
      // sau khi xong giai đoạn mật độ, vừa tải thêm vừa ưu tiên ghép bình luận mốc thời gian & bình luận nổi bật vào lịch.
      if (willRunExtra) {
        const extraTarget = want + extraCap;
        const baseCount = store.items.length;
        const planExtra = Math.max(1, extraTarget - baseCount);
        let totalAddedExtra = 0;
        let phase2Active = true;
        publishExtraStatus({
          state: 'loading',
          videoId: vid,
          cur: 0,
          total: planExtra,
          added: 0,
        }, true);
        // Sau khi toast "Đã tải X bình luận..." hết hạn (~2.25s), tự chuyển sang hiện trạng thái đang tải phụ
        const startToastTimer = setTimeout(() => {
          if (!phase2Active || signal.aborted || vid !== currentVid || !settings.enabled) return;
          const scannedNow = Math.max(0, store.items.length - baseCount);
          toast(t('toastExtraLoading', {
            cur: Math.min(scannedNow, planExtra),
            total: planExtra,
            added: totalAddedExtra,
          }), 0, true);
        }, 2250);
        let lastScheduleFlushMs = 0;
        let pendingExtraFlush = false;
        let lastToastUpdateMs = 0;
        try {
          await store.fetchUntil(extraTarget, signal, () => {
            if (signal.aborted || vid !== currentVid || !settings.enabled) return false;
            if (store.userAvatar || store.userAuthor) saveProfile(store.userAuthor, store.userAvatar);
            const addedExtra = builder.add(store.items, r.video.currentTime || 0, true);
            const nowMs = performance.now();
            if (addedExtra > 0) {
              totalAddedExtra += addedExtra;
              pendingExtraFlush = true;
              // Gom đợt relayout tối đa 1 lần / 900ms để tránh tăng vọt CPU khi đang quét 2000 bình luận nền
              if (nowMs - lastScheduleFlushMs >= 900) {
                r.setSchedule(builder.schedule(), true);
                lastScheduleFlushMs = nowMs;
                pendingExtraFlush = false;
              }
            }
            const scannedNow = Math.max(0, store.items.length - baseCount);
            const shownCur = Math.min(scannedNow, planExtra);
            publishExtraStatus({
              state: 'loading',
              videoId: vid,
              cur: shownCur,
              total: planExtra,
              added: totalAddedExtra,
            });
            // Giãn nhịp cập nhật chữ toast (~450ms) để không đánh thức WebGL toast liên tục mỗi gói mạng
            if (nowMs - lastToastUpdateMs >= 450) {
              lastToastUpdateMs = nowMs;
              toast(t('toastExtraLoading', {
                cur: shownCur,
                total: planExtra,
                added: totalAddedExtra,
              }), 0, true);
            }
            return true;
          }, 160, true);
          if (pendingExtraFlush && !signal.aborted && vid === currentVid && settings.enabled) {
            r.setSchedule(builder.schedule(), true);
            pendingExtraFlush = false;
          }
          phase2Active = false;
          clearTimeout(startToastTimer);
          const totalScanned = Math.max(0, store.items.length - baseCount);
          if (!signal.aborted && vid === currentVid && settings.enabled) {
            publishExtraStatus({
              state: 'done',
              videoId: vid,
              cur: totalScanned,
              total: planExtra,
              added: totalAddedExtra,
            }, true);
            const showFinishToast = () => {
              if (signal.aborted || vid !== currentVid || !settings.enabled) return;
              if (totalAddedExtra > 0) {
                toast(t('toastExtraAdded', { n: totalAddedExtra }), 2800);
              } else if (totalScanned > 0) {
                toast(t('toastExtraDoneNone', { scanned: totalScanned }), 2000);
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
            publishExtraStatus(null, true);
            throw bgErr;
          }
          const totalScanned = Math.max(0, store.items.length - baseCount);
          publishExtraStatus(totalScanned > 0
            ? { state: 'done', videoId: vid, cur: totalScanned, total: planExtra, added: totalAddedExtra }
            : null, true);
          if (totalAddedExtra > 0 && vid === currentVid) {
            toast(t('toastExtraAdded', { n: totalAddedExtra }), 2600);
          } else {
            hideToast();
          }
        }
      } else {
        publishExtraStatus(null, true);
      }
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      console.debug('[KiraDan]', e);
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
    hideToast();
    publishExtraStatus(null, true);
    if (vid) {
      waitFor(() => ensureRenderer(), 20000).then(() => {});
      load();
    }
  }

  function scheduleReload() {
    if (reloadTimer) clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => {
      reloadTimer = 0;
      if (settings.enabled && currentVid) load();
    }, 140);
  }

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
    let reload = false;
    for (const k of YTDM_RELOAD_KEYS) {
      if (settings[k] !== prev[k]) {
        reload = true;
        break;
      }
    }

    const willReload = Boolean(currentVid && settings.enabled && prev.enabled && reload);
    if (renderer) renderer.applySettings(settings, willReload);
    const p = getPlayer();
    if (p && currentVid) {
      ensureToggle(p);
      ensureComposer(p);
    }

    if (!currentVid) return;
    if (settings.enabled && !prev.enabled) {
      toast(t('toastEnabled'), 1500);
      if (scheduledVid !== currentVid && !loadAbort) scheduleReload();
    } else if (!settings.enabled && prev.enabled) {
      if (reloadTimer) { clearTimeout(reloadTimer); reloadTimer = 0; }
      if (loadAbort) { loadAbort.abort(); loadAbort = null; }
      toast(t('toastDisabled'), 1500);
    } else if (willReload) {
      scheduleReload();
    }
  });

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
    // Dự phòng khi sự kiện SPA bị bỏ lỡ / nút bị YouTube vẽ lại
    setInterval(() => {
      onNavigate();
    }, 1000);
    onNavigate();
  })();
})();
