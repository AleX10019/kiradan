/*
 * Vẽ bình luận bay từ phải sang trái trên player.
 *
 * • Độ sâu ngẫu nhiên cho từng bình luận (cố định theo id): gần → to, nhanh, rõ, lớp trên;
 *   xa → nhỏ, chậm, mờ → hiệu ứng thị sai 3D. Bình luận dài bay nhanh hơn một chút.
 * • Quỹ đạo tính TRƯỚC cho cả video; vị trí x = W − (t − t0) × v là hàm của video.currentTime
 *   → tua tiến/lùi, pause, đổi tốc độ phát đều hiển thị đúng.
 * • Chia làn có tính vận tốc khác nhau (không đuổi kịp nhau). Bình luận có ảnh/GIF chiếm nhiều làn.
 * • Nhận lịch tăng dần trong lúc đang tải: bình luận mới chỉ được chèn vào tương lai nên những
 *   bình luận đang bay không bị xê dịch. Bình luận rơi vào quá khứ được ghép vào ở lần tua kế tiếp.
 * • Bình luận do người dùng nhập: giao diện giống hệt các bình luận chạy phía trên (avatar + tên + chữ),
 *   bay vọt từ thanh nhập lên các làn phía trên với hiệu ứng lò xo mượt kiểu iOS rồi hoà vào dòng chạy.
 */
const YTDM_FONT_FAMILY = '"Roboto", "Segoe UI", "Noto Sans", "Noto Sans JP", "Hiragino Kaku Gothic ProN", '
  + '"Hiragino Sans", "Yu Gothic UI", "Meiryo", Arial, sans-serif';
const YTDM_MIN_SCALE = 0.8;
const YTDM_MAX_SCALE = 1.1;
const YTDM_SPRING = 'linear(0, 0.006, 0.025 2.8%, 0.101 6.1%, 0.539 18.9%, 0.721 25.3%, 0.849 31.5%,'
  + ' 0.937 38.1%, 0.968 41.8%, 0.991 45.7%, 1.006 50.1%, 1.015 55%, 1.017 63.9%, 1.001 85.2%, 1)';
const YTDM_SPRING_POP = 'linear(0, 0.009, 0.035 2.1%, 0.141, 0.281 6.7%, 0.723 12.9%, 0.938 16.7%, 1.017,'
  + ' 1.077, 1.121, 1.149 24.3%, 1.159, 1.163, 1.161, 1.154 29.9%, 1.129 32.8%, 1.051 39.6%, 1.017 43.1%,'
  + ' 0.991, 0.977 51%, 0.974 53.8%, 0.975 57.1%, 0.997 69.8%, 1.003 76.9%, 1.004 83.8%, 1)';

class YtdmRenderer {
  constructor(player, video, settings) {
    this.player = player;
    this.video = video;
    this.settings = { ...settings };

    // Lớp làm tối nền video tạm thời trong hoạt ảnh đăng bình luận (nằm dưới lớp bình luận)
    this.dimLayer = document.createElement('div');
    this.dimLayer.className = 'ytdm-dim-layer';
    this._dimAnim = null;

    this.layer = document.createElement('div');
    this.layer.className = 'ytdm-layer';
    // Lớp ánh sáng cộng (mix-blend-mode: plus-lighter) nằm cùng stacking context với video
    this.flareLayer = document.createElement('div');
    this.flareLayer.className = 'ytdm-flare-layer';
    const container = player.querySelector(':scope > .html5-video-container');
    if (container) {
      container.after(this.dimLayer);
      this.dimLayer.after(this.layer);
      this.layer.after(this.flareLayer);
    } else {
      player.appendChild(this.dimLayer);
      player.appendChild(this.layer);
      player.appendChild(this.flareLayer);
    }

    this.ctx = document.createElement('canvas').getContext('2d');
    this.schedule = [];
    this.fullSchedule = null; // lịch đầy đủ (gồm các bình luận quá khứ đang chờ ghép)
    this.layout = [];
    this.maxDur = 0;
    this.userItems = [];
    this.userLayout = [];
    this.els = new Map(); // key → { el, rec, x, y, speedMul, engaged, hovered, pinned, ... }
    this.frame = 0;
    this.W = 0;
    this.H = 0;
    this.hiddenState = false;
    this.handlers = {};
    this.pinnedKey = null;
    this.repliesPanel = null;
    this._repliesPanelKey = null;
    this.ctxMenu = null;
    this._ctxMenuKey = null;
    this._lastTickTs = 0;
    this._lastVideoTime = video.currentTime || 0;
    this._displayTime = this._lastVideoTime;
    this._seekAnim = null;

    this._onSeeking = () => {
      const targetT = this.video.currentTime || 0;
      const prevT = Number.isFinite(this._displayTime) ? this._displayTime : this._lastVideoTime;
      const jump = targetT - prevT;
      this.closePinned(true);
      for (const e of this.els.values()) {
        e.engaged = false;
        e.hovered = false;
        e.dragging = false;
        e.throwing = false;
        e.inPanel = false;
        e.throwVx = 0;
        e.throwVy = 0;
        e.lagX = 0;
        e.lagY = 0;
        e.lagVx = 0;
        e.lagVy = 0;
        e.prevSpringX = NaN;
        e.prevSpringY = NaN;
        e.speedMul = 1;
        e.curScale = e.rec ? e.rec.scale : 1;
        e.xShift = 0;
        e.yShift = 0;
        e.el.style.removeProperty('--ytdm-lag-x');
        e.el.style.removeProperty('--ytdm-lag-y');
        e.el.classList.remove('ytdm-hovered', 'ytdm-pinned', 'ytdm-replies-open', 'ytdm-dragging', 'ytdm-in-panel', 'ytdm-jiggle');
      }
      if (Math.abs(jump) >= 0.45) {
        const MAX_JUMP = 14;
        const fromT = Math.abs(jump) > MAX_JUMP
          ? targetT - Math.sign(jump) * MAX_JUMP
          : prevT;
        this._seekAnim = { fromT, toT: targetT, startMs: performance.now(), durMs: 420 };
      } else {
        this._seekAnim = null;
        this._displayTime = targetT;
      }
      this._lastVideoTime = targetT;
      this._mergeDeferred();
    };
    video.addEventListener('seeking', this._onSeeking);

    this.ro = new ResizeObserver(() => this.measure(false));
    this.ro.observe(player);

    this.applySettings(settings);
    this._tick = this._tick.bind(this);
    this.raf = requestAnimationFrame(this._tick);
  }

  applySettings(s, deferRelayout = false) {
    const prev = this.settings;
    this.settings = { ...s };
    this.layer.style.setProperty('--ytdm-opacity', String(s.opacity));
    this.layer.classList.toggle('ytdm-no-shadow', s.showShadow === false);
    const dofOn = s.depthOfField !== false;
    const dofStrength = Math.max(0.5, Math.min(6, Number(s.dofBlur) || 2.2));
    this.layer.classList.toggle('ytdm-dof', dofOn);
    for (const e of this.els.values()) {
      const blurVal = dofOn && !e.rec.mine && e.rec.z < 0.99 ? (1 - e.rec.z) * dofStrength : 0;
      if (blurVal > 0.15) {
        e.el.style.setProperty('--ytdm-dof-blur', blurVal.toFixed(2) + 'px');
        e.el.classList.add('ytdm-has-dof');
      } else {
        e.el.style.removeProperty('--ytdm-dof-blur');
        e.el.classList.remove('ytdm-has-dof');
      }
    }
    if (s.dimOnPost === false) this._stopDim();
    const changed = !prev || ['fontScale', 'area', 'speed', 'showAvatar', 'showName', 'showMedia']
      .some((k) => prev[k] !== s[k]);
    if (changed) this.clearEls();
    this.measure(changed || !this.layout.length, deferRelayout);
  }

  measure(force, skipRelayout = false) {
    const W = this.layer.clientWidth;
    const H = this.layer.clientHeight;
    if (!W || !H) return;
    if (!force && W === this.W && H === this.H) return;
    const s = this.settings;
    this.W = W;
    this.H = H;

    const safeFontScale = Math.max(0.1, Math.min(1.8, Number(s.fontScale) || 1));
    const safeArea = Math.max(0.25, Math.min(1, Number(s.area) || 0.75));
    const font = Math.max(14, Math.min(44, H * 0.048)) * safeFontScale;
    const nameSize = font * 0.6;
    const avatar = font * 0.95;
    const hasHead = s.showAvatar || s.showName;

    this.font = font;
    this.nameSize = nameSize;
    this.avatarSize = avatar;
    this.headH = hasHead ? Math.max(s.showAvatar ? avatar : 0, nameSize * 1.25) + font * 0.12 : 0;
    this.textH = font * 1.22;
    this.mediaH = Math.min(H * 0.26, Math.max(18, font * 4.2));
    this.itemH = this.headH + this.textH;
    this.laneH = this.itemH * YTDM_MAX_SCALE + font * 0.3;
    this.topPad = Math.max(6, H * 0.02);
    // Khi đặt 100% vùng hiển thị thì phủ sát toàn màn hình; mức thấp hơn chừa khoảng cho thanh điều khiển dưới
    const usableH = safeArea >= 0.99
      ? Math.max(this.topPad + this.laneH, H - 12)
      : Math.min(H * safeArea, Math.max(this.topPad + this.laneH, H - 56));
    // Giới hạn tối đa 36 làn để tránh treo trình duyệt khi cỡ chữ rất nhỏ trên màn hình 4K
    this.laneCount = Math.min(36, Math.max(1, Math.floor((usableH - this.topPad) / this.laneH)));
    this.gap = font * 1.4;

    const st = this.layer.style;
    st.setProperty('--ytdm-font', font.toFixed(2) + 'px');
    st.setProperty('--ytdm-name', nameSize.toFixed(2) + 'px');
    st.setProperty('--ytdm-avatar', avatar.toFixed(2) + 'px');
    st.setProperty('--ytdm-media', this.mediaH.toFixed(2) + 'px');

    if (skipRelayout) return;
    // Kích thước đổi thì mọi vị trí đều đổi → ghép luôn các bình luận đang chờ.
    if (this.fullSchedule) {
      this.schedule = this.fullSchedule;
      this.fullSchedule = null;
    }
    this.relayout();
  }

  /*
   * progressive = true: đang tải tăng dần. Bình luận mới có thời điểm ≤ hiện tại sẽ tạm hoãn
   * (để không làm xê dịch bình luận đang bay) và được ghép ở lần tua / đổi kích thước kế tiếp.
   */
  setSchedule(list, progressive = false) {
    list = list || [];
    if (progressive && this.schedule.length) {
      const t = this.video.currentTime || 0;
      const known = new Set(this.schedule.map((x) => x.id));
      const accepted = list.filter((it) => known.has(it.id) || it.time > t + 0.5);
      this.fullSchedule = accepted.length === list.length ? null : list;
      this.schedule = accepted;
    } else {
      this.schedule = list;
      this.fullSchedule = null;
    }
    this.relayout();
  }

  _mergeDeferred() {
    if (!this.fullSchedule) return;
    this.schedule = this.fullSchedule;
    this.fullSchedule = null;
    this.relayout();
  }

  /* ---------- Hình học ---------- */
  _baseDur() {
    const safeSpeed = Math.max(0.5, Math.min(2, Number(this.settings.speed) || 1));
    return 9 / safeSpeed;
  }

  _geom(it) {
    const s = this.settings;
    const ctx = this.ctx;
    const f = this.font;
    let tw = 0;
    if (it.text) {
      ctx.font = `500 ${f}px ${YTDM_FONT_FAMILY}`;
      tw = ctx.measureText(it.text).width + it.text.length * 0.01 * f;
    }
    let hw = 0;
    if (s.showAvatar && it.avatar) hw += this.avatarSize + f * 0.3;
    if (s.showName && it.author) {
      ctx.font = `700 ${this.nameSize}px ${YTDM_FONT_FAMILY}`;
      hw += ctx.measureText(it.author).width;
      if (it.isArtist || it.isVerified) hw += this.nameSize * 1.15;
    }
    let mw = 0;
    let mh = 0;
    if (it.image) {
      const aspect = it.image.w && it.image.h ? it.image.w / it.image.h : 16 / 9;
      mh = this.mediaH;
      mw = mh * Math.max(0.6, Math.min(2.4, aspect));
    }
    const hasHead = (s.showAvatar && it.avatar) || (s.showName && it.author);
    const h = (hasHead ? this.headH : 0) + (it.text ? this.textH : 0) + (it.image ? mh + f * 0.18 : 0);
    return { w: Math.max(tw, hw, mw) + f * 0.25, h, mw, mh };
  }

  _span(h) {
    return Math.max(1, Math.min(this.laneCount, Math.ceil((h * YTDM_MAX_SCALE + this.font * 0.3) / this.laneH)));
  }

  _laneY(lane, span, h, scale) {
    return Math.round(this.topPad + lane * this.laneH + (span * this.laneH - this.font * 0.3 - h * scale) / 2);
  }

  /* A xuất phát trước (A.t0 ≤ B.t0): B có đi sau A an toàn không? */
  _ordered(A, t0, v) {
    if ((t0 - A.t0) * A.v < A.w + this.gap) return false;
    if (v > A.v && this.W - (A.t1 - t0) * v < this.gap * 0.3) return false;
    return true;
  }

  _laneOk(L, t, v) {
    if (!L) return true;
    if (t < L.t0) return false;
    return this._ordered(L, t, v);
  }

  _collides(a, b) {
    if (a.t1 <= b.t0 || b.t1 <= a.t0) return false;
    return a.t0 <= b.t0 ? !this._ordered(a, b.t0, b.v) : !this._ordered(b, a.t0, a.v);
  }

  /* ---------- Tính trước quỹ đạo ---------- */
  relayout() {
    this.layout = [];
    this.maxDur = 0;
    if (!this.W) return;

    const W = this.W;
    const lanes = new Array(this.laneCount).fill(null);
    const out = [];

    for (const it of this.schedule) {
      const rnd = ytdmRng(ytdmHash(String(it.id) + '|depth'));
      const z = rnd();
      const jitter = rnd();
      const scale = YTDM_MIN_SCALE + (YTDM_MAX_SCALE - YTDM_MIN_SCALE) * z;
      const g = this._geom(it);
      const w = Math.ceil(g.w * scale);
      const span = this._span(g.h);
      // ảnh/GIF bay chậm hơn một chút để kịp xem
      const dur = this._baseDur() * (1.3 - 0.55 * z) * (0.9 + 0.2 * jitter) * (it.image ? 1.15 : 1);
      const v = (W + w) / dur;

      // Luôn xếp bình luận từ làn trên cùng xuống; khi có nhiều bình luận cùng 1 mốc thời gian (highlight)
      // các làn trên đang kín nên bình luận mới sẽ tự động đè dần xuống phủ toàn bộ vùng hiển thị.
      let lane = -1;
      let t0 = it.time;
      const maxStart = lanes.length - span;
      const delayStep = this.schedule.length > 500 ? 0.4 : 0.2;
      for (let delay = 0; delay <= 4.6 && lane < 0; delay += delayStep) {
        t0 = it.time + delay;
        for (let i = 0; i <= maxStart; i++) {
          let ok = true;
          for (let j = i; j < i + span; j++) {
            if (!this._laneOk(lanes[j], t0, v)) { ok = false; break; }
          }
          if (ok) { lane = i; break; }
        }
      }
      if (lane < 0) continue;

      const rec = {
        key: String(it.id),
        item: it,
        t0,
        t1: t0 + (W + w) / v,
        v,
        w,
        z,
        scale,
        lane,
        span,
        g,
        y: this._laneY(lane, span, g.h, scale),
      };
      for (let j = lane; j < lane + span; j++) lanes[j] = rec;
      out.push(rec);
      if (rec.t1 - rec.t0 > this.maxDur) this.maxDur = rec.t1 - rec.t0;
    }

    out.sort((a, b) => a.t0 - b.t0);
    this.layout = out;
    this._layoutUser();
  }

  /* ---------- Bình luận của người dùng (cùng kiểu với bình luận phía trên) ---------- */
  setUserItems(list) {
    this.userItems = (list || []).slice();
    this._layoutUser();
  }

  _userRec(it) {
    const g = this._geom(it);
    const scale = 1;
    const w = Math.ceil(g.w * scale);
    const h = g.h;
    const v = (this.W + w) / (this._baseDur() * 1.02);
    const chars = Array.from(it.text || '');
    const stepS = Math.min(0.042, Math.max(0.014, 0.34 / Math.max(1, chars.length)));
    const isCurved = this.settings.launchAnim !== 'float';
    // Thời gian từng chữ cái bay lơ lửng tới vị trí chỉ định + thời gian tăng tốc mượt theo dòng chạy
    const arriveDur = (isCurved ? 0.92 : 0.62) + Math.min(0.45, Math.max(0, chars.length - 1) * stepS);
    const rampDur = 0.72;
    const inset = Math.min(w + this.W * 0.08, this.W * 0.48);
    const xStart = Math.max(24, this.W - inset);
    const launchT = it.time;
    const t1 = launchT + arriveDur + 0.5 * rampDur + (xStart + w) / v;
    const span = this._span(h);
    return {
      key: 'u:' + it.id,
      item: it,
      mine: true,
      t0: launchT,
      t1,
      launchT,
      arriveDur,
      rampDur,
      stepS,
      xStart,
      v,
      w,
      z: 1,
      scale,
      span,
      g,
      h,
    };
  }

  /* Toạ độ X mượt cho bình luận người dùng: đứng lơ lửng tại vị trí đích khi từng chữ bay tới,
   * sau khi hết phát sáng thì tăng tốc êm từ 0 → v rồi bay đều cùng các bình luận khác. */
  _userX(rec, t) {
    const moveStart = rec.launchT + rec.arriveDur;
    if (t <= moveStart) return rec.xStart;
    const dt = t - moveStart;
    const dist = dt < rec.rampDur
      ? 0.5 * rec.v * (dt * dt) / rec.rampDur
      : 0.5 * rec.v * rec.rampDur + rec.v * (dt - rec.rampDur);
    return rec.xStart - dist;
  }

  _pickUserLane(rec) {
    const maxLane = Math.max(0, this.laneCount - rec.span);
    const others = [...this.layout, ...this.userLayout].filter((r) => r.t1 > rec.t0 && r.t0 < rec.t1);
    let best = 0;
    let bestHits = Infinity;
    // Chọn làn từ TRÊN xuống (cùng vùng với các bình luận đang chạy phía trên)
    for (let lane = 0; lane <= maxLane; lane++) {
      let hits = 0;
      for (const r of others) {
        if (r.lane + r.span <= lane || r.lane >= lane + rec.span) continue;
        if (this._collides(r, rec)) hits++;
      }
      if (hits < bestHits) { best = lane; bestHits = hits; }
      if (hits === 0) break;
    }
    return best;
  }

  _placeUser(it) {
    if (!this.W) return null;
    const rec = this._userRec(it);
    let lane;
    if (typeof it.laneFrac === 'number') {
      lane = Math.max(0, Math.min(this.laneCount - rec.span, Math.round(it.laneFrac * this.laneCount)));
    } else {
      lane = this._pickUserLane(rec);
      it.laneFrac = lane / this.laneCount;
    }
    rec.lane = lane;
    rec.y = this._laneY(lane, rec.span, rec.h, rec.scale);
    this.userLayout.push(rec);
    this.userLayout.sort((a, b) => a.t0 - b.t0);
    return rec;
  }

  _layoutUser() {
    this.userLayout = [];
    for (const it of this.userItems) this._placeUser(it);
  }

  addUserComment(data, fromRect) {
    const info = typeof data === 'string' ? { text: data } : (data || {});
    const it = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      text: String(info.text || '').normalize('NFC'),
      author: info.author || '',
      avatar: info.avatar || '',
      isVirtual: !!info.isVirtual,
      publishedTime: info.publishedTime || this._tr('justNow'),
      likes: 0,
      isLiked: false,
      replyCount: 0,
      time: this.video.currentTime || 0,
    };
    this.userItems.push(it);
    if (!this.W) this.measure(true);
    const rec = this._placeUser(it);
    if (rec && fromRect) rec.intro = fromRect;
    return it;
  }

  /* Cập nhật tên (@handle) / avatar thật sau khi YouTube xác nhận đăng bình luận. */
  updateUserComment(id, patch) {
    const it = this.userItems.find((x) => x.id === id);
    if (!it || !patch) return;
    if (patch.author) it.author = patch.author;
    if (patch.avatar) it.avatar = patch.avatar;
    const entry = this.els.get('u:' + id);
    if (!entry) return;
    const nameEl = entry.el.querySelector('.ytdm-name');
    if (nameEl && it.author) nameEl.textContent = it.author;
    const head = entry.el.querySelector('.ytdm-head');
    if (this.settings.showAvatar && it.avatar && head) {
      let imgEl = head.querySelector('.ytdm-avatar');
      if (!imgEl) {
        imgEl = document.createElement('img');
        imgEl.className = 'ytdm-avatar';
        imgEl.decoding = 'async';
        imgEl.alt = '';
        imgEl.onerror = () => { imgEl.style.visibility = 'hidden'; };
        head.prepend(imgEl);
      }
      imgEl.style.visibility = '';
      imgEl.src = it.avatar.startsWith('//') ? 'https:' + it.avatar : it.avatar;
    }
  }

  setHandlers(handlers) {
    this.handlers = handlers || {};
  }

  _tr(key, vars) {
    return typeof ytdmT === 'function' ? ytdmT(this.settings.lang, key, vars) : key;
  }

  _formatCount(n) {
    n = Number(n) || 0;
    if (n <= 0) return '';
    if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e4 ? 0 : 1).replace(/\.0$/, '') + 'K';
    return String(n);
  }

  _localizeTime(raw) {
    if (!raw) return '';
    const lang = typeof ytdmResolveLang === 'function' ? ytdmResolveLang(this.settings.lang) : 'en';
    if (lang === 'en') return raw;
    const edited = /\(edited\)/i.test(raw);
    const cleaned = raw.replace(/\s*\(edited\)/i, '').trim();
    const m = cleaned.match(/^(\d+)\s+(second|minute|hour|day|week|month|year)s?\s+ago$/i);
    if (!m) return raw;
    const n = m[1];
    const unit = m[2].toLowerCase();
    const map = {
      vi: { second: 'giây', minute: 'phút', hour: 'giờ', day: 'ngày', week: 'tuần', month: 'tháng', year: 'năm', tpl: '{n} {u} trước', ed: ' (đã chỉnh sửa)' },
      ja: { second: '秒', minute: '分', hour: '時間', day: '日', week: '週間', month: 'か月', year: '年', tpl: '{n}{u}前', ed: '（編集済み）' },
      zh: { second: '秒', minute: '分钟', hour: '小时', day: '天', week: '周', month: '个月', year: '年', tpl: '{n}{u}前', ed: '（已修改）' },
      ko: { second: '초', minute: '분', hour: '시간', day: '일', week: '주', month: '개월', year: '년', tpl: '{n}{u} 전', ed: ' (수정됨)' },
    }[lang];
    if (!map) return raw;
    return map.tpl.replace('{n}', n).replace('{u}', map[unit] || unit) + (edited ? map.ed : '');
  }

  _buildHeartIcon(filled = false) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'ytdm-ico ' + (filled ? 'ytdm-ico-heart-filled' : 'ytdm-ico-heart'));
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(NS, 'path');
    if (filled) {
      path.setAttribute('d', 'M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z');
      path.setAttribute('fill', 'currentColor');
    } else {
      path.setAttribute('d', 'M16.5 3c-1.74 0-3.41.81-4.5 2.09C10.91 3.81 9.24 3 7.5 3 4.42 3 2 5.42 2 8.5c0 3.78 3.4 6.86 8.55 11.54L12 21.35l1.45-1.32C18.6 15.36 22 12.28 22 8.5 22 5.42 19.58 3 16.5 3zm-4.4 15.55l-.1.1-.1-.1C7.14 14.24 4 11.39 4 8.5 4 6.5 5.5 5 7.5 5c1.54 0 3.04.99 3.57 2.36h1.87C13.46 5.99 14.96 5 16.5 5c2 0 3.5 1.5 3.5 3.5 0 2.89-3.14 5.74-7.9 10.05z');
      path.setAttribute('fill', 'currentColor');
    }
    svg.appendChild(path);
    return svg;
  }

  _buildLikeIcon() {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'ytdm-ico ytdm-ico-like');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', 'M18.77 11h-4.23l1.52-4.94C16.38 5.03 15.54 4 14.38 4c-.58 0-1.14.24-1.52.65L7 11H3v10h4h1h9.43c1.06 0 1.98-.67 2.19-1.61l1.34-6C21.23 12.15 20.18 11 18.77 11zM7 20H4v-8h3v8zm12.98-6.83-1.34 6c-.1.48-.61.83-1.21.83H8v-8.61l5.6-6.06c.19-.21.48-.33.78-.33.26 0 .5.11.63.3.07.1.15.26.09.47l-1.52 4.94L13.18 12h1.35h4.23c.41 0 .8.17 1.03.46.12.15.25.4.19.71z');
    svg.appendChild(path);
    return svg;
  }

  _buildLikeFilledIcon() {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'ytdm-ico ytdm-ico-like-filled');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', 'M3 11h3v10H3V11zm15.77 0h-4.23l1.52-4.94C16.38 5.03 15.54 4 14.38 4c-.58 0-1.14.24-1.52.65L7 11v10h10.43c1.06 0 1.98-.67 2.19-1.61l1.34-6C21.23 12.15 20.18 11 18.77 11z');
    svg.appendChild(path);
    return svg;
  }

  _buildChevronIcon() {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'ytdm-ico ytdm-ico-chevron');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', 'M6.5 9.25 12 14.75l5.5-5.5');
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '2.1');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(path);
    return svg;
  }

  _buildReplyIcon() {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'ytdm-ico ytdm-ico-reply');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', 'M9 8L4 12.5L9 17M4.5 12.5H14.5C17.54 12.5 20 14.74 20 17.5V18.5');
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '2.05');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(path);
    return svg;
  }

  _buildBadgeIcon(kind) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', 'ytdm-badge ' + (kind === 'artist' ? 'ytdm-badge-artist' : 'ytdm-badge-verified'));
    if (kind === 'artist') {
      // Nốt nhạc nghệ sĩ chính thức (Official Artist Channel)
      const note = document.createElementNS(NS, 'path');
      note.setAttribute('d', 'M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z');
      svg.appendChild(note);
    } else {
      // Tích xanh xác minh (Verified badge)
      const bg = document.createElementNS(NS, 'circle');
      bg.setAttribute('cx', '12');
      bg.setAttribute('cy', '12');
      bg.setAttribute('r', '10');
      bg.setAttribute('fill', '#3ea6ff');
      const check = document.createElementNS(NS, 'path');
      check.setAttribute('d', 'M9.8 16.6L5.6 12.4l1.5-1.5 2.7 2.7 6.9-6.9 1.5 1.5z');
      check.setAttribute('fill', '#ffffff');
      svg.append(bg, check);
    }
    return svg;
  }

  /* ---------- DOM (tối giản tuyệt đối khi đang bay để 0% nghẽn main thread / GPU;
   *   chỉ mount thời gian, nút Like, phản hồi & nút Trả lời khi người dùng bấm vào bình luận!) ---------- */
  _populateComment(target, rec) {
    const it = rec.item;
    const s = this.settings;

    if ((s.showAvatar && it.avatar) || (s.showName && it.author)) {
      const head = document.createElement('div');
      head.className = 'ytdm-head';
      if (s.showAvatar && it.avatar) {
        const img = document.createElement('img');
        img.className = 'ytdm-avatar';
        img.decoding = 'async';
        img.alt = '';
        img.src = it.avatar.startsWith('//') ? 'https:' + it.avatar : it.avatar;
        img.onerror = () => { img.style.visibility = 'hidden'; };
        head.appendChild(img);
      }
      if (s.showName && it.author) {
        const name = document.createElement('span');
        name.className = 'ytdm-name';
        name.textContent = it.author;
        head.appendChild(name);
        if (it.isArtist) head.appendChild(this._buildBadgeIcon('artist'));
        else if (it.isVerified) head.appendChild(this._buildBadgeIcon('verified'));
      }
      target.appendChild(head);
    }

    if (it.text) {
      const text = document.createElement('div');
      text.className = 'ytdm-text';
      if (rec.mine && rec.intro) {
        // Tách từng ký tự để bay lơ lửng phát sáng từng chữ cái (n / i / c / e)
        for (const ch of Array.from(it.text)) {
          const sp = document.createElement('span');
          sp.className = 'ytdm-char';
          sp.textContent = ch === ' ' ? '\u00A0' : ch;
          text.appendChild(sp);
        }
      } else {
        text.textContent = it.text;
      }
      target.appendChild(text);
    }

    if (it.image && rec.g) {
      const img = document.createElement('img');
      img.className = 'ytdm-media';
      img.decoding = 'async';
      img.alt = '';
      img.style.width = rec.g.mw.toFixed(1) + 'px';
      img.style.height = rec.g.mh.toFixed(1) + 'px';
      img.src = it.image.url;
      img.onerror = () => { img.style.visibility = 'hidden'; };
      target.appendChild(img);
    }
  }

  /* Lazy-mount các nút tương tác (thời gian, Like, ∨ N phản hồi, Trả lời) đúng lúc người dùng bấm vào bình luận */
  _ensureControlsMounted(entry) {
    if (!entry || entry._controlsMounted) return;
    entry._controlsMounted = true;
    const it = entry.rec.item;
    const card = entry.el.querySelector('.ytdm-card') || entry.el;
    let head = card.querySelector('.ytdm-head');
    if (!head) {
      head = document.createElement('div');
      head.className = 'ytdm-head';
      card.prepend(head);
    }

    if (it.publishedTime) {
      const timeEl = document.createElement('span');
      timeEl.className = 'ytdm-time';
      timeEl.textContent = this._localizeTime(it.publishedTime);
      head.appendChild(timeEl);
    }

    const likeBtn = document.createElement('button');
    likeBtn.type = 'button';
    likeBtn.className = 'ytdm-like-btn' + (it.isLiked ? ' is-liked' : '');
    likeBtn.title = this._tr('btnLike');
    likeBtn.setAttribute('aria-label', this._tr('btnLike'));
    likeBtn.setAttribute('aria-pressed', String(!!it.isLiked));
    const likeNum = document.createElement('span');
    likeNum.className = 'ytdm-like-count';
    likeNum.textContent = this._formatCount(it.likes);
    likeBtn.append(likeNum, this._buildLikeIcon(), this._buildLikeFilledIcon());
    likeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this._handleLikeClick(it, likeBtn);
    });
    head.appendChild(likeBtn);

    // Nếu video thuộc kênh của chính bạn → hiện thêm nút Thả tim (Creator Heart) ngay cạnh nút Like
    if (it.canHeart) {
      const heartBtn = document.createElement('button');
      heartBtn.type = 'button';
      heartBtn.className = 'ytdm-heart-btn' + (it.isHearted ? ' is-hearted' : '');
      heartBtn.title = this._tr(it.isHearted ? 'btnUnheart' : 'btnHeart');
      heartBtn.setAttribute('aria-label', this._tr(it.isHearted ? 'btnUnheart' : 'btnHeart'));
      heartBtn.setAttribute('aria-pressed', String(!!it.isHearted));
      heartBtn.append(this._buildHeartIcon(false), this._buildHeartIcon(true));
      heartBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._handleHeartClick(it, heartBtn, entry);
      });
      head.appendChild(heartBtn);
    }

    const actionsWrap = document.createElement('div');
    actionsWrap.className = 'ytdm-actions-wrap';
    const actions = document.createElement('div');
    actions.className = 'ytdm-actions';

    const repBtn = document.createElement('button');
    repBtn.type = 'button';
    repBtn.className = 'ytdm-replies-btn';
    const repCount = Number(it.replyCount) || 0;
    if (repCount <= 0 && !it.repliesToken) repBtn.hidden = true;
    const repLabel = document.createElement('span');
    repLabel.className = 'ytdm-replies-label';
    repLabel.textContent = this._tr('repliesCount', { n: this._formatCount(repCount) || String(repCount) });
    repBtn.append(this._buildChevronIcon(), repLabel);
    repBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this._toggleReplies(entry);
    });

    const replyBtn = document.createElement('button');
    replyBtn.type = 'button';
    replyBtn.className = 'ytdm-reply-btn';
    replyBtn.title = this._tr('btnReply');
    replyBtn.setAttribute('aria-label', this._tr('btnReply'));
    replyBtn.appendChild(this._buildReplyIcon());
    replyBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this._pinEntry(entry);
      if (this.handlers.onStartReply) {
        this.handlers.onStartReply({ item: it, key: entry.rec.key });
      }
    });

    actions.append(repBtn, replyBtn);
    if (it.isVirtual) {
      const vTag = document.createElement('span');
      vTag.className = 'ytdm-virtual-tag';
      vTag.textContent = this._tr('ghostCommentTag');
      actions.appendChild(vTag);
    }
    actionsWrap.appendChild(actions);
    card.appendChild(actionsWrap);
  }

  _createEl(rec) {
    const it = rec.item;
    const el = document.createElement('div');

    if (rec.mine) {
      el.className = 'ytdm-item ytdm-mine' + (it.isVirtual ? ' ytdm-virtual' : '');
      el.style.zIndex = '500';
      el.style.setProperty('--ytdm-depth', '1');
      const fly = document.createElement('div');
      fly.className = 'ytdm-fly ytdm-card';
      this._populateComment(fly, rec);
      el.appendChild(fly);
      this.layer.appendChild(el);
      return el;
    }

    el.className = 'ytdm-item'
      + (it.isCreator ? ' ytdm-creator' : '')
      + (it.isHearted ? ' ytdm-hearted' : '')
      + (it.image ? ' ytdm-has-media' : '');
    el.style.zIndex = String(10 + Math.round(rec.z * 100));
    el.style.setProperty('--ytdm-depth', (0.62 + 0.38 * rec.z).toFixed(3));
    const dofStrength = Math.max(0.5, Math.min(6, Number(this.settings.dofBlur) || 2.2));
    const blurVal = this.settings.depthOfField !== false && rec.z < 0.99
      ? (1 - rec.z) * dofStrength
      : 0;
    if (blurVal > 0.15) {
      el.style.setProperty('--ytdm-dof-blur', blurVal.toFixed(2) + 'px');
      el.classList.add('ytdm-has-dof');
    }
    const card = document.createElement('div');
    card.className = 'ytdm-card';
    this._populateComment(card, rec);
    el.appendChild(card);
    this.layer.appendChild(el);
    return el;
  }

  _attachInteractive(entry) {
    if (entry._bound) return;
    entry._bound = true;
    const el = entry.el;
    const it = entry.rec.item;

    // Ngăn sự kiện click/mousedown/dblclick trên bình luận tương tác làm pause/tua video YouTube
    for (const ev of ['click', 'mousedown', 'dblclick']) {
      el.addEventListener(ev, (e) => {
        e.stopPropagation();
      });
    }

    // Kéo giữ để di chuyển/ném vật lý (có hiệu ứng trễ từng lớp) + Click ngắn để dừng mượt & hiện thông tin
    let drag = null;
    const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      if (e.target && e.target.closest('button, a, input')) return;
      drag = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        lastX: e.clientX,
        lastY: e.clientY,
        lastTs: performance.now(),
        origX: Number.isNaN(entry.x) ? 0 : entry.x,
        origY: Number.isNaN(entry.y) ? entry.rec.y : entry.y,
        moved: false,
        vx: 0,
        vy: 0,
      };
      try { el.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
    });

    el.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.pointerId) return;
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      if (!drag.moved && Math.hypot(dx, dy) >= 6) {
        drag.moved = true;
        entry.dragging = true;
        entry.throwing = false;
        entry.engaged = true;
        entry.xShift = 0;
        entry.yShift = 0;
        el.classList.add('ytdm-dragging');
      }
      if (!drag.moved) return;

      const now = performance.now();
      const dtMove = Math.max(0.004, (now - drag.lastTs) / 1000);
      const ivx = clamp((e.clientX - drag.lastX) / dtMove, -2200, 2200);
      const ivy = clamp((e.clientY - drag.lastY) / dtMove, -1800, 1800);
      drag.vx = drag.vx * 0.52 + ivx * 0.48;
      drag.vy = drag.vy * 0.52 + ivy * 0.48;
      drag.lastX = e.clientX;
      drag.lastY = e.clientY;
      drag.lastTs = now;

      entry.x = drag.origX + dx;
      entry.y = drag.origY + dy;
    });

    const finishDrag = (e, cancelled = false) => {
      if (!drag || (e && e.pointerId !== drag.pointerId)) return;
      const st = drag;
      drag = null;
      try { el.releasePointerCapture(st.pointerId); } catch (_) { /* ignore */ }

      if (!st.moved) {
        // Click ngắn → toggle: nếu đang ghim thì thả bay tiếp (và lùi về chiều sâu cũ), chưa ghim thì dừng & mở rộng
        if (!cancelled && !entry.inPanel) {
          if (entry.pinned) this.closePinned(false);
          else this._pinEntry(entry);
        }
        return;
      }

      entry.dragging = false;
      el.classList.remove('ytdm-dragging');

      // Nếu đã quá 90ms kể từ lần di chuột cuối → giảm vận tốc ném (người dùng dừng tay trước khi thả)
      const idleMs = performance.now() - st.lastTs;
      const decay = idleMs > 90 ? 0.15 : 1;
      const throwVx = st.vx * decay;
      const throwVy = st.vy * decay;
      const speed = Math.hypot(throwVx, throwVy);

      if (entry.pinned && speed > 440) {
        // Ném mạnh comment đang ghim → tự gỡ ghim và trượt bay đi theo vật lý
        this.closePinned(false);
        entry.engaged = true;
      }

      if (!entry.pinned) {
        entry.throwVx = throwVx;
        entry.throwVy = throwVy;
        entry.throwing = speed > 18;
        entry.speedMul = 0; // tăng tốc dần mượt hòa vào vận tốc bay ngang sau cú trượt
      }
    };

    el.addEventListener('pointerup', (e) => finishDrag(e, false));
    el.addEventListener('pointercancel', (e) => finishDrag(e, true));

    // Chuột phải vào bình luận đang bay → dừng mượt + lắc nhẹ kiểu iOS 27 + mở hộp tùy chọn chuẩn YouTube
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this._openContextMenu(entry, e.clientX, e.clientY);
    });
  }

  async _handleLikeClick(item, btn) {
    if (btn.dataset.busy === '1') return;
    const prevLiked = !!item.isLiked;
    const prevLikes = Number(item.likes) || 0;
    const nextLiked = !prevLiked;
    const nextLikes = Math.max(0, prevLikes + (nextLiked ? 1 : -1));

    const applyUi = (liked, count) => {
      item.isLiked = liked;
      item.likes = count;
      btn.classList.toggle('is-liked', liked);
      btn.setAttribute('aria-pressed', String(liked));
      const numEl = btn.querySelector('.ytdm-like-count');
      if (numEl) numEl.textContent = this._formatCount(count);
    };

    applyUi(nextLiked, nextLikes);
    btn.classList.remove('ytdm-like-pop');
    void btn.offsetWidth;
    btn.classList.add('ytdm-like-pop');

    if (!this.handlers.onLike) return;
    btn.dataset.busy = '1';
    try {
      const res = await this.handlers.onLike(item, nextLiked);
      if (res && res.ok === false) {
        applyUi(prevLiked, prevLikes);
      }
    } catch (_) {
      applyUi(prevLiked, prevLikes);
    } finally {
      delete btn.dataset.busy;
    }
  }

  async _handleHeartClick(item, btn, ownerEntry = null) {
    if (btn && btn.dataset.busy === '1') return;
    const prevHearted = !!item.isHearted;
    const nextHearted = !prevHearted;

    const applyUi = (hearted) => {
      item.isHearted = hearted;
      if (btn) {
        btn.classList.toggle('is-hearted', hearted);
        btn.setAttribute('aria-pressed', String(hearted));
        btn.title = this._tr(hearted ? 'btnUnheart' : 'btnHeart');
        btn.setAttribute('aria-label', btn.title);
      }
      // Bật/tắt hào quang đỏ quanh avatar trên bình luận đang bay & đồng bộ nút tim ngoài màn hình
      if (ownerEntry && ownerEntry.rec && ownerEntry.rec.item === item && ownerEntry.el) {
        ownerEntry.el.classList.toggle('ytdm-hearted', hearted);
        const mainHeart = ownerEntry.el.querySelector('.ytdm-head > .ytdm-heart-btn');
        if (mainHeart && mainHeart !== btn) {
          mainHeart.classList.toggle('is-hearted', hearted);
          mainHeart.setAttribute('aria-pressed', String(hearted));
        }
      }
    };

    applyUi(nextHearted);
    if (btn) {
      btn.classList.remove('ytdm-like-pop');
      void btn.offsetWidth;
      btn.classList.add('ytdm-like-pop');
    }

    if (!this.handlers.onHeart) return;
    if (btn) btn.dataset.busy = '1';
    try {
      const res = await this.handlers.onHeart(item, nextHearted);
      if (res && res.ok === false) {
        applyUi(prevHearted);
      }
    } catch (_) {
      applyUi(prevHearted);
    } finally {
      if (btn) delete btn.dataset.busy;
    }
  }

  _pinEntry(entry) {
    if (this.pinnedKey && this.pinnedKey !== entry.rec.key) {
      this.closePinned(false);
    }
    this._ensureControlsMounted(entry);
    this.pinnedKey = entry.rec.key;
    entry.pinned = true;
    entry.engaged = true;
    // Ép reflow 1 lần ngay sau khi lazy-mount để các nút bung mượt theo curve ảnh 2
    void entry.el.offsetWidth;
    entry.el.classList.add('ytdm-hovered', 'ytdm-pinned');
    this._clampEntryViewport(entry);
  }

  _buildCtxIcon(kind) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.9');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    if (kind === 'copy') {
      const r1 = document.createElementNS(NS, 'rect');
      Object.entries({ x: 9, y: 9, width: 11, height: 11, rx: 2 }).forEach(([k, v]) => r1.setAttribute(k, v));
      const p = document.createElementNS(NS, 'path');
      p.setAttribute('d', 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1');
      svg.append(r1, p);
    } else if (kind === 'link') {
      const p1 = document.createElementNS(NS, 'path');
      p1.setAttribute('d', 'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71');
      const p2 = document.createElementNS(NS, 'path');
      p2.setAttribute('d', 'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71');
      svg.append(p1, p2);
    } else if (kind === 'flag') {
      const p1 = document.createElementNS(NS, 'path');
      p1.setAttribute('d', 'M4 21V4');
      const p2 = document.createElementNS(NS, 'path');
      p2.setAttribute('d', 'M4 4h11l-1.5 5L19 14H4');
      svg.append(p1, p2);
    } else if (kind === 'reply') {
      const p = document.createElementNS(NS, 'path');
      p.setAttribute('d', 'M9 8L4 12.5L9 17M4.5 12.5H14.5C17.54 12.5 20 14.74 20 17.5V18.5');
      svg.appendChild(p);
    }
    return svg;
  }

  _extractCommentLinks(it) {
    const out = [];
    const seen = new Set();
    const push = (u) => {
      if (!u || typeof u !== 'string') return;
      const clean = u.trim().replace(/[),.;!?]+$/, '');
      if (!/^https?:\/\//i.test(clean) || seen.has(clean)) return;
      seen.add(clean);
      out.push(clean);
    };
    if (Array.isArray(it.links)) it.links.forEach(push);
    const re = /https?:\/\/[^\s<>"'`]+/gi;
    let m;
    while ((m = re.exec(String(it.fullText || it.text || '')))) push(m[0]);
    return out;
  }

  _shortLinkLabel(url) {
    try {
      const u = new URL(url);
      const path = (u.pathname === '/' ? '' : u.pathname) + u.search;
      const s = u.host.replace(/^www\./i, '') + path;
      return s.length > 34 ? s.slice(0, 33) + '…' : s;
    } catch (_) {
      return url.length > 34 ? url.slice(0, 33) + '…' : url;
    }
  }

  _ensureContextMenu() {
    if (this.ctxMenu && this.ctxMenu.isConnected) return this.ctxMenu;
    const menu = document.createElement('div');
    // Mượn trực tiếp shape chuột phải gốc của YouTube (.ytp-popup.ytp-contextmenu)
    // → đồng bộ hoàn toàn Liquid Glass / Blur / Trong suốt + spring pop-in + kéo giãn + Tilt 3D với KiraGlass!
    menu.className = 'ytp-popup ytp-contextmenu ytdm-ctx-menu';
    menu.style.display = 'none';
    menu.setAttribute('role', 'menu');
    for (const ev of ['click', 'dblclick', 'contextmenu']) {
      menu.addEventListener(ev, (e) => {
        if (ev === 'contextmenu') e.preventDefault();
        e.stopPropagation();
      });
    }
    menu.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });

    const header = document.createElement('div');
    header.className = 'ytdm-ctx-header';
    const meta = document.createElement('div');
    meta.className = 'ytdm-ctx-meta';
    const previewText = document.createElement('div');
    previewText.className = 'ytdm-ctx-text';
    const previewMedia = document.createElement('img');
    previewMedia.className = 'ytdm-ctx-media';
    previewMedia.decoding = 'async';
    previewMedia.alt = '';
    previewMedia.hidden = true;
    header.append(meta, previewText, previewMedia);

    const list = document.createElement('div');
    list.className = 'ytp-panel-menu';
    menu.append(header, list);
    this.player.appendChild(menu);
    this.ctxMenu = menu;
    return menu;
  }

  _hideContextMenu() {
    const prevKey = this._ctxMenuKey;
    this._ctxMenuKey = null;
    if (prevKey) {
      const prevEntry = this.els.get(prevKey);
      if (prevEntry && prevEntry.el) prevEntry.el.classList.remove('ytdm-jiggle');
    }
    if (this._ctxHideTimer) {
      clearTimeout(this._ctxHideTimer);
      this._ctxHideTimer = 0;
    }
    if (this.ctxMenu) {
      const m = this.ctxMenu;
      m.classList.remove('is-open');
      if (this._hasKiraGlass()) {
        m.style.display = 'none';
      } else {
        this._ctxHideTimer = setTimeout(() => {
          this._ctxHideTimer = 0;
          if (!m.classList.contains('is-open')) m.style.display = 'none';
        }, 220);
      }
    }
    this._notifyRepliesPanelState(Boolean(this._repliesPanelKey), false);
  }

  _openContextMenu(entry, clientX, clientY) {
    if (!entry || !entry.rec) return;
    const it = entry.rec.item;

    if (this.pinnedKey && this.pinnedKey !== entry.rec.key) {
      this.closePinned(false);
    }
    if (this._ctxHideTimer) {
      clearTimeout(this._ctxHideTimer);
      this._ctxHideTimer = 0;
    }

    // Chụp tọa độ từng lớp (avatar, tên, nội dung, ảnh/GIF) trên bình luận gốc để bay gia nhập lên đầu hộp tùy chọn
    const fromHeroRects = entry.inPanel ? null : this._captureHeroRects(entry.el, {
      avatar: '.ytdm-avatar',
      name: '.ytdm-name',
      text: '.ytdm-text',
      media: '.ytdm-media',
    });

    this.pinnedKey = entry.rec.key;
    this._ctxMenuKey = entry.rec.key;
    if (!entry.inPanel) {
      entry.returnX = entry.x;
      entry.returnY = entry.y;
    }
    entry.pinned = true;
    entry.engaged = true;
    entry.inPanel = true;
    entry.inCtxMenu = true;
    entry.el.classList.add('ytdm-pinned', 'ytdm-in-panel');

    const menu = this._ensureContextMenu();
    const meta = menu.querySelector('.ytdm-ctx-meta');
    const previewText = menu.querySelector('.ytdm-ctx-text');
    const list = menu.querySelector('.ytp-panel-menu');
    list.textContent = '';

    // Dựng phần đầu hộp chuột phải: chính Avatar + Tên + Huy hiệu + Thời gian + Nội dung bình luận gốc
    if (meta) {
      meta.textContent = '';
      if (it.avatar) {
        const av = document.createElement('img');
        av.className = 'ytdm-reply-avatar';
        av.decoding = 'async';
        av.alt = '';
        av.src = it.avatar.startsWith('//') ? 'https:' + it.avatar : it.avatar;
        av.onerror = () => { av.style.visibility = 'hidden'; };
        meta.appendChild(av);
      }
      const name = document.createElement('span');
      name.className = 'ytdm-rp-author';
      name.textContent = it.author || '';
      meta.appendChild(name);
      if (it.isArtist) meta.appendChild(this._buildBadgeIcon('artist'));
      else if (it.isVerified) meta.appendChild(this._buildBadgeIcon('verified'));
      if (it.publishedTime) {
        const tm = document.createElement('span');
        tm.className = 'ytdm-reply-time';
        tm.textContent = this._localizeTime(it.publishedTime);
        meta.appendChild(tm);
      }
    }
    if (previewText) {
      const fullTxt = it.fullText || it.text || '';
      previewText.textContent = fullTxt;
      previewText.hidden = !fullTxt;
    }
    const previewMedia = menu.querySelector('.ytdm-ctx-media');
    if (previewMedia) {
      if (it.image && it.image.url) {
        previewMedia.src = it.image.url;
        previewMedia.hidden = false;
      } else {
        previewMedia.removeAttribute('src');
        previewMedia.hidden = true;
      }
    }

    const addItem = (iconEl, labelText, onClick, opts = {}) => {
      const row = document.createElement('div');
      row.className = 'ytp-menuitem ytdm-ctx-item'
        + (opts.active ? ' is-active' : '')
        + (opts.activeHeart ? ' is-active-heart' : '');
      row.setAttribute('role', 'menuitem');
      row.tabIndex = 0;
      if (opts.title) row.title = opts.title;

      const ic = document.createElement('div');
      ic.className = 'ytp-menuitem-icon';
      ic.appendChild(iconEl);

      const lbl = document.createElement('div');
      lbl.className = 'ytp-menuitem-label';
      lbl.textContent = labelText;

      const content = document.createElement('div');
      content.className = 'ytp-menuitem-content';
      if (opts.badge) content.textContent = opts.badge;

      row.append(ic, lbl, content);
      row.addEventListener('pointerdown', (e) => e.stopPropagation());
      row.addEventListener('click', (e) => {
        e.stopPropagation();
        onClick();
      });
      list.appendChild(row);
    };

    // 1. Sao chép văn bản (chỉ hiện khi bình luận có nội dung chữ)
    const copyableText = (it.fullText || it.text || '').trim();
    if (copyableText) {
      addItem(this._buildCtxIcon('copy'), this._tr('ctxCopyText'), () => {
        if (this.handlers.onCopyText) this.handlers.onCopyText(copyableText, false);
        this.closePinned(false);
      });
    }

    // 2. Các đường dẫn link nếu có (hỗ trợ nhiều link → mỗi link 1 nút sao chép riêng)
    const links = this._extractCommentLinks(it);
    for (const url of links) {
      addItem(
        this._buildCtxIcon('link'),
        this._tr('ctxCopyLink', { url: this._shortLinkLabel(url) }),
        () => {
          if (this.handlers.onCopyText) this.handlers.onCopyText(url, true);
          this.closePinned(false);
        },
        { title: url },
      );
    }

    // 3. Thích / Đã thích
    const likeIcon = it.isLiked ? this._buildLikeFilledIcon() : this._buildLikeIcon();
    addItem(
      likeIcon,
      this._tr(it.isLiked ? 'ctxLiked' : 'ctxLike'),
      async () => {
        const nextLiked = !it.isLiked;
        const prevLiked = !!it.isLiked;
        const prevLikes = Number(it.likes) || 0;
        it.isLiked = nextLiked;
        it.likes = Math.max(0, prevLikes + (nextLiked ? 1 : -1));
        const mainLike = entry.el && entry.el.querySelector('.ytdm-head > .ytdm-like-btn');
        if (mainLike) {
          mainLike.classList.toggle('is-liked', it.isLiked);
          mainLike.setAttribute('aria-pressed', String(it.isLiked));
          const mNum = mainLike.querySelector('.ytdm-like-count');
          if (mNum) mNum.textContent = this._formatCount(it.likes);
        }
        this.closePinned(false);
        if (this.handlers.onLike) {
          const res = await this.handlers.onLike(it, nextLiked);
          if (res && res.ok === false) {
            it.isLiked = prevLiked;
            it.likes = prevLikes;
          }
        }
      },
      { active: !!it.isLiked, badge: this._formatCount(it.likes) },
    );

    // 4. Thả tim / Bỏ tim của chủ kênh (chỉ hiện trên video thuộc chính kênh của bạn)
    if (it.canHeart) {
      addItem(
        this._buildHeartIcon(!!it.isHearted),
        this._tr(it.isHearted ? 'ctxUnheart' : 'ctxHeart'),
        () => {
          this.closePinned(false);
          this._handleHeartClick(it, null, entry);
        },
        { activeHeart: !!it.isHearted },
      );
    }

    // 4. Báo vi phạm (mượn trực tiếp hộp thoại Báo cáo chính chủ của YouTube; ẩn với Ghost Comment ảo)
    if (!it.isVirtual) {
      addItem(this._buildCtxIcon('flag'), this._tr('ctxReport'), () => {
        this.closePinned(false);
        if (this.handlers.onReport) this.handlers.onReport(it);
      });
    }

    // 5. Phản hồi
    addItem(this._buildCtxIcon('reply'), this._tr('ctxReply'), () => {
      const ctxRects = this._captureHeroRects(menu, {
        avatar: '.ytdm-ctx-meta .ytdm-reply-avatar',
        name: '.ytdm-ctx-meta .ytdm-rp-author',
        text: '.ytdm-ctx-text',
        media: '.ytdm-ctx-media',
      });
      this._hideContextMenu();
      entry.inPanel = false;
      entry.inCtxMenu = false;
      entry.el.classList.remove('ytdm-in-panel', 'ytdm-jiggle');
      const retX = entry.returnX != null ? entry.returnX : entry.x;
      const retY = entry.returnY != null ? entry.returnY : entry.y;
      entry.x = retX;
      entry.y = this._findSafeReturnY(entry, retX, retY);
      entry._lastTx = NaN;
      this._applyEntryTransform(entry, entry.x, entry.y);
      this._pinEntry(entry);
      if (ctxRects) {
        this._playHeroFlip(ctxRects, entry.el, {
          avatar: '.ytdm-avatar',
          name: '.ytdm-name',
          text: '.ytdm-text',
          media: '.ytdm-media',
        }, 22);
      }
      if (this.handlers.onStartReply) {
        this.handlers.onStartReply({
          item: it,
          key: entry.rec.key,
          mentionAuthor: '',
          replyCreateParams: it.replyCreateParams || null,
        });
      }
    });

    // Hiển thị & định vị gọn trong khung player tại vị trí chuột phải
    menu.style.display = 'block';
    const pr = this.player.getBoundingClientRect();
    const mw = Math.max(240, menu.offsetWidth || 280);
    const mh = Math.max(160, menu.offsetHeight || 260);
    let left = (clientX - pr.left) + 8;
    let top = (clientY - pr.top) + 6;
    if (left + mw > pr.width - 12) left = Math.max(12, (clientX - pr.left) - mw - 8);
    if (top + mh > pr.height - 58) top = Math.max(12, pr.height - mh - 58);
    menu.style.left = Math.round(left) + 'px';
    menu.style.top = Math.round(top) + 'px';

    if (this._hasKiraGlass()) {
      menu.classList.add('is-open');
    } else {
      menu.classList.remove('is-open');
      void menu.offsetWidth;
      menu.classList.add('is-open');
    }
    this._notifyRepliesPanelState(true, false);

    if (fromHeroRects) {
      this._playHeroFlip(fromHeroRects, menu, {
        avatar: '.ytdm-ctx-meta .ytdm-reply-avatar',
        name: '.ytdm-ctx-meta .ytdm-rp-author',
        text: '.ytdm-ctx-text',
        media: '.ytdm-ctx-media',
      }, 24);
    }
  }

  _notifyRepliesPanelState(open, bump = false) {
    if (!this.player) return;
    this.player.classList.toggle('ytdm-replies-panel-open', !!open);
    try {
      this.player.dispatchEvent(new CustomEvent(bump ? 'yt-danmaku-replies-bump' : 'yt-danmaku-replies-change', {
        bubbles: true,
        detail: { open: !!open },
      }));
    } catch (_) { /* ignore */ }
  }

  _hasKiraGlass() {
    return !!(this.player && this.player.classList.contains('yt-lg-active'));
  }

  _ensureRepliesPanel() {
    if (this.repliesPanel && this.repliesPanel.isConnected) return this.repliesPanel;
    const panel = document.createElement('div');
    // Mượn trực tiếp shape popup gốc của YouTube (.ytp-popup.ytp-contextmenu):
    //  • Không có KiraGlass → giữ nguyên hình dáng & chất liệu popup gốc YouTube + animation curve ảnh 2
    //  • Có KiraGlass → tự động hưởng Liquid Glass / Blur / Trong suốt + spring nẩy + kéo giãn + Tilt 3D
    panel.className = 'ytp-popup ytp-contextmenu ytdm-replies-panel';
    panel.style.display = 'none';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', this._tr('repliesCount', { n: '' }).trim());

    // Chỉ chặn click/dblclick để không pause/fullscreen video; để pointerdown bubble cho KiraGlass kéo giãn đàn hồi!
    for (const ev of ['click', 'dblclick']) {
      panel.addEventListener(ev, (e) => e.stopPropagation());
    }
    panel.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });

    const header = document.createElement('div');
    header.className = 'ytdm-rp-header';

    const parentMeta = document.createElement('div');
    parentMeta.className = 'ytdm-rp-parent';

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'ytdm-rp-close';
    closeBtn.textContent = '×';
    closeBtn.title = this._tr('replyCancel');
    closeBtn.setAttribute('aria-label', this._tr('replyCancel'));
    closeBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.closePinned(false);
    });

    header.append(parentMeta, closeBtn);

    const parentText = document.createElement('div');
    parentText.className = 'ytdm-rp-parent-text';

    const parentMedia = document.createElement('img');
    parentMedia.className = 'ytdm-rp-parent-media';
    parentMedia.decoding = 'async';
    parentMedia.alt = '';
    parentMedia.hidden = true;

    const list = document.createElement('div');
    list.className = 'ytdm-replies-list';

    panel.append(header, parentText, parentMedia, list);
    this.player.appendChild(panel);
    this.repliesPanel = panel;
    return panel;
  }

  _showRepliesPanel() {
    const panel = this._ensureRepliesPanel();
    if (this._rpHideTimer) {
      clearTimeout(this._rpHideTimer);
      this._rpHideTimer = 0;
    }
    panel.style.display = 'flex';
    if (this._hasKiraGlass()) {
      panel.classList.add('is-open');
    } else {
      panel.classList.remove('is-open');
      void panel.offsetWidth;
      panel.classList.add('is-open');
    }
    this._notifyRepliesPanelState(true, false);
    return panel;
  }

  _hideRepliesPanel() {
    this._repliesPanelKey = null;
    if (this._rpHideTimer) {
      clearTimeout(this._rpHideTimer);
      this._rpHideTimer = 0;
    }
    if (this.repliesPanel) {
      const panel = this.repliesPanel;
      panel.classList.remove('is-open');
      if (this._hasKiraGlass()) {
        panel.style.display = 'none';
      } else {
        this._rpHideTimer = setTimeout(() => {
          this._rpHideTimer = 0;
          if (!panel.classList.contains('is-open')) panel.style.display = 'none';
        }, 260);
      }
    }
    this._notifyRepliesPanelState(false, false);
  }

  _captureHeroRects(rootEl, selMap) {
    const out = {};
    if (!rootEl) return out;
    for (const [k, sel] of Object.entries(selMap)) {
      const node = rootEl.querySelector(sel);
      if (node) {
        const r = node.getBoundingClientRect();
        if (r.width > 0 || r.height > 0) out[k] = r;
      }
    }
    return out;
  }

  _playHeroFlip(fromRects, toRoot, selMap, staggerMs = 26) {
    if (!fromRects || !toRoot) return;
    const hasLG = this._hasKiraGlass();
    const keys = Object.keys(selMap);
    requestAnimationFrame(() => {
      keys.forEach((k, idx) => {
        const from = fromRects[k];
        const toEl = toRoot.querySelector(selMap[k]);
        if (!from || !toEl || typeof toEl.animate !== 'function') return;
        const to = toEl.getBoundingClientRect();
        if (!to.width && !to.height) return;
        const dx = from.left - to.left;
        const dy = from.top - to.top;
        const sx = to.width > 1 ? Math.max(0.55, Math.min(1.85, from.width / to.width)) : 1;
        const sy = to.height > 1 ? Math.max(0.55, Math.min(1.85, from.height / to.height)) : 1;
        toEl.animate(
          [
            {
              transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`,
              opacity: 0.72,
            },
            {
              transform: 'translate3d(0, 0, 0) scale(1, 1)',
              opacity: 1,
            },
          ],
          {
            duration: hasLG ? 480 : 380,
            delay: idx * staggerMs,
            easing: hasLG ? YTDM_SPRING : 'cubic-bezier(0.12, 1, 0.22, 1)',
            fill: 'backwards',
          },
        );
      });
    });
  }

  /* Kiểm tra vị trí (desiredX, desiredY) có đè vào bình luận khác đang bay không;
   * nếu có sẽ tự dò làn trống gần nhất để bình luận bay về mượt mà không chồng lấn. */
  _findSafeReturnY(entry, desiredX, desiredY) {
    const w = entry.rec.w || 220;
    const h = entry.rec.h || 44;
    const padX = 20;
    const padY = 8;
    const minY = this.topPad || 8;
    const maxY = Math.max(minY, (this.H || 400) - 72 - h);

    const others = [];
    for (const other of this.els.values()) {
      if (other === entry || other.inPanel) continue;
      if (Number.isNaN(other.x)) continue;
      const ow = other.rec.w || 220;
      const oh = other.rec.h || 44;
      if (other.x + ow < 0 || other.x > (this.W || 1280)) continue;
      others.push({ x: other.x, y: other.y, w: ow, h: oh });
    }

    const collides = (candY) => {
      for (const o of others) {
        if (desiredX < o.x + o.w + padX && desiredX + w + padX > o.x
          && candY < o.y + o.h + padY && candY + h + padY > o.y) {
          return true;
        }
      }
      return false;
    };

    const clamped = Math.max(minY, Math.min(maxY, desiredY));
    if (!collides(clamped)) return clamped;

    const step = Math.max(h + 10, (this.laneH || 54) * 0.72);
    for (let k = 1; k <= 12; k++) {
      const down = clamped + k * step;
      if (down <= maxY && !collides(down)) return Math.round(down);
      const up = clamped - k * step;
      if (up >= minY && !collides(up)) return Math.round(up);
    }
    return clamped;
  }

  closePinned(silent = false) {
    const key = this.pinnedKey;
    if (!key && !this._repliesPanelKey && !this._ctxMenuKey) return;
    const entry = key ? this.els.get(key) : null;

    // Nếu bình luận gốc đang nằm trong hộp chuột phải HOẶC khối phản hồi góc trên trái → chụp tọa độ các lớp để bay ngược về
    let panelHeroRects = null;
    const wasInCtx = !!(entry && entry.inCtxMenu && this.ctxMenu && this.ctxMenu.style.display !== 'none');
    const wasInPanel = !!(entry && entry.inPanel && !wasInCtx && this.repliesPanel && this.repliesPanel.style.display !== 'none');
    if (wasInCtx && !silent) {
      panelHeroRects = this._captureHeroRects(this.ctxMenu, {
        avatar: '.ytdm-ctx-meta .ytdm-reply-avatar',
        name: '.ytdm-ctx-meta .ytdm-rp-author',
        text: '.ytdm-ctx-text',
        media: '.ytdm-ctx-media',
      });
    } else if (wasInPanel && !silent) {
      panelHeroRects = this._captureHeroRects(this.repliesPanel, {
        avatar: '.ytdm-rp-parent .ytdm-reply-avatar',
        name: '.ytdm-rp-parent .ytdm-rp-author',
        text: '.ytdm-rp-parent-text',
        media: '.ytdm-rp-parent-media',
      });
    }

    this.pinnedKey = null;
    this._hideContextMenu();
    this._hideRepliesPanel();

    if (entry) {
      entry.pinned = false;
      entry.hovered = false;
      entry.repliesOpen = false;
      entry.inPanel = false;
      entry.inCtxMenu = false;
      entry.xShift = 0;
      entry.yShift = 0;
      entry.el.classList.remove('ytdm-pinned', 'ytdm-hovered', 'ytdm-replies-open', 'ytdm-in-panel', 'ytdm-jiggle');

      if (wasInCtx || wasInPanel) {
        const retX = entry.returnX != null ? entry.returnX : entry.x;
        const retY = entry.returnY != null ? entry.returnY : entry.y;
        const safeY = this._findSafeReturnY(entry, retX, retY);
        entry.x = retX;
        entry.y = safeY;
        entry.speedMul = 0; // tăng tốc dần mượt sau khi bay về
        entry._lastTx = NaN;
        this._applyEntryTransform(entry, entry.x, entry.y);
        if (panelHeroRects) {
          this._playHeroFlip(panelHeroRects, entry.el, {
            avatar: '.ytdm-avatar',
            name: '.ytdm-name',
            text: '.ytdm-text',
            media: '.ytdm-media',
          }, 24);
        }
      }
    }
    if (!silent && this.handlers.onCloseReply) {
      this.handlers.onCloseReply();
    }
  }

  isPointInsidePinned(target) {
    if (!target) return false;
    if (this.ctxMenu && this.ctxMenu.style.display !== 'none' && this.ctxMenu.contains(target)) {
      return true;
    }
    if (this.repliesPanel && this.repliesPanel.classList.contains('is-open') && this.repliesPanel.contains(target)) {
      return true;
    }
    if (!this.pinnedKey) return false;
    const entry = this.els.get(this.pinnedKey);
    return !!(entry && entry.el && entry.el.contains(target));
  }

  _clampEntryViewport(entry) {
    if (!entry || !entry.el || !this.W || !this.H) return;
    const apply = () => {
      if (!entry.el.isConnected || (!entry.hovered && !entry.pinned)) return;
      const lr = this.layer.getBoundingClientRect();
      const card = entry.el.querySelector('.ytdm-card') || entry.el;
      const r = card.getBoundingClientRect();
      const padX = 16;
      const padTop = 12;
      const padBottom = 66;
      let dx = 0;
      let dy = 0;
      if (r.right > lr.right - padX) dx -= (r.right - (lr.right - padX));
      if (r.left + dx < lr.left + padX) dx += (lr.left + padX - (r.left + dx));
      if (r.bottom > lr.bottom - padBottom) dy -= (r.bottom - (lr.bottom - padBottom));
      if (r.top + dy < lr.top + padTop) dy += (lr.top + padTop - (r.top + dy));
      entry.xShift = (entry.xShift || 0) + dx;
      entry.yShift = (entry.yShift || 0) + dy;
    };
    requestAnimationFrame(apply);
    setTimeout(apply, 220);
  }

  async _toggleReplies(entry) {
    if (entry.repliesOpen && this._repliesPanelKey === entry.rec.key) {
      this.closePinned(false);
      return;
    }
    // Chụp tọa độ từng lớp (avatar, tên, nội dung, ảnh/GIF) trên bình luận gốc trước khi đưa vào khối góc trên trái
    const fromHeroRects = this._captureHeroRects(entry.el, {
      avatar: '.ytdm-avatar',
      name: '.ytdm-name',
      text: '.ytdm-text',
      media: '.ytdm-media',
    });

    this._pinEntry(entry);
    entry.returnX = entry.x;
    entry.returnY = entry.y;
    entry.repliesOpen = true;
    entry.inPanel = true;
    entry.el.classList.add('ytdm-replies-open', 'ytdm-in-panel');
    this._repliesPanelKey = entry.rec.key;

    const panel = this._ensureRepliesPanel();
    this._renderRepliesUI(entry);
    this._showRepliesPanel();
    this._playHeroFlip(fromHeroRects, panel, {
      avatar: '.ytdm-rp-parent .ytdm-reply-avatar',
      name: '.ytdm-rp-parent .ytdm-rp-author',
      text: '.ytdm-rp-parent-text',
      media: '.ytdm-rp-parent-media',
    }, 26);

    const it = entry.rec.item;
    if (!entry.repliesLoaded && !entry.repliesLoading && it.repliesToken && this.handlers.onFetchReplies) {
      await this._loadRepliesPage(entry, it.repliesToken);
    }
  }

  async _loadRepliesPage(entry, token) {
    if (!token || entry.repliesLoading || !this.handlers.onFetchReplies) return;
    entry.repliesLoading = true;
    this._renderRepliesUI(entry);
    try {
      const res = await this.handlers.onFetchReplies(token);
      if (!entry.repliesList) entry.repliesList = [];
      const seen = new Set(entry.repliesList.map((r) => r.id));
      for (const r of (res && res.replies) || []) {
        if (!seen.has(r.id)) {
          seen.add(r.id);
          entry.repliesList.push(r);
        }
      }
      entry.repliesNextToken = (res && res.next) || null;
      entry.repliesLoaded = true;
    } catch (_) {
      entry.repliesError = true;
    } finally {
      entry.repliesLoading = false;
      if (this._repliesPanelKey === entry.rec.key) {
        this._renderRepliesUI(entry);
        this._notifyRepliesPanelState(true);
      }
    }
  }

  _flyElementFromComposer(targetEl, fromRect) {
    if (!targetEl || !fromRect || typeof targetEl.animate !== 'function') return;
    requestAnimationFrame(() => {
      if (!targetEl.isConnected) return;
      const tr = targetEl.getBoundingClientRect();
      if (!tr.width && !tr.height) return;
      const dx = (fromRect.left + fromRect.width * 0.35) - (tr.left + tr.width * 0.25);
      const dy = (fromRect.top + fromRect.height * 0.5) - (tr.top + tr.height * 0.5);
      const hasLG = this._hasKiraGlass();
      targetEl.animate(
        [
          {
            transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(0.86)`,
            opacity: 0.15,
            filter: 'blur(2px) brightness(1.35)',
          },
          {
            transform: 'translate3d(0, 0, 0) scale(1)',
            opacity: 1,
            filter: 'blur(0px) brightness(1)',
          },
        ],
        {
          duration: hasLG ? 560 : 440,
          easing: hasLG ? YTDM_SPRING : 'cubic-bezier(0.12, 1, 0.22, 1)',
          fill: 'backwards',
        },
      );
    });
  }

  _buildGhostMiniIcon() {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'ytdm-ico ytdm-ico-ghost-mini');
    svg.setAttribute('aria-hidden', 'true');
    const body = document.createElementNS(NS, 'path');
    body.setAttribute('d', 'M12 3.5c-4.1 0-7 3.1-7 7.3v8.4c0 .6.7.9 1.1.5l2-1.8c.4-.3.9-.3 1.3 0l1.9 1.6c.4.3 1 .3 1.4 0l1.9-1.6c.4-.3.9-.3 1.3 0l2 1.8c.4.4 1.1.1 1.1-.5v-8.4c0-4.2-2.9-7.3-7-7.3z');
    body.setAttribute('fill', 'none');
    body.setAttribute('stroke', 'currentColor');
    body.setAttribute('stroke-width', '2.1');
    body.setAttribute('stroke-linejoin', 'round');
    const e1 = document.createElementNS(NS, 'circle');
    e1.setAttribute('cx', '9.5');
    e1.setAttribute('cy', '10.6');
    e1.setAttribute('r', '1.25');
    e1.setAttribute('fill', 'currentColor');
    const e2 = document.createElementNS(NS, 'circle');
    e2.setAttribute('cx', '14.5');
    e2.setAttribute('cy', '10.6');
    e2.setAttribute('r', '1.25');
    e2.setAttribute('fill', 'currentColor');
    svg.append(body, e1, e2);
    return svg;
  }

  _buildReplyRowEl(r, parentEntry = null) {
    const row = document.createElement('div');
    row.className = 'ytdm-reply-row'
      + (r.isCreator ? ' ytdm-creator' : '')
      + (r.isVirtual ? ' ytdm-reply-virtual' : '');

    if (r.avatar) {
      const av = document.createElement('img');
      av.className = 'ytdm-reply-avatar';
      av.decoding = 'async';
      av.alt = '';
      av.src = r.avatar.startsWith('//') ? 'https:' + r.avatar : r.avatar;
      av.onerror = () => { av.style.visibility = 'hidden'; };
      row.appendChild(av);
    }

    const body = document.createElement('div');
    body.className = 'ytdm-reply-body';

    const head = document.createElement('div');
    head.className = 'ytdm-reply-head';
    const name = document.createElement('span');
    name.className = 'ytdm-reply-name';
    name.textContent = r.author || '';
    head.appendChild(name);
    if (r.isArtist) head.appendChild(this._buildBadgeIcon('artist'));
    else if (r.isVerified) head.appendChild(this._buildBadgeIcon('verified'));

    if (r.publishedTime) {
      const tm = document.createElement('span');
      tm.className = 'ytdm-reply-time';
      tm.textContent = this._localizeTime(r.publishedTime);
      head.appendChild(tm);
    }

    if (r.isVirtual) {
      const gTag = document.createElement('span');
      gTag.className = 'ytdm-reply-ghost-badge';
      gTag.title = this._tr('ghostCommentTag');
      gTag.append(this._buildGhostMiniIcon());
      head.appendChild(gTag);
    }

    const likeBtn = document.createElement('button');
    likeBtn.type = 'button';
    likeBtn.className = 'ytdm-like-btn ytdm-reply-like' + (r.isLiked ? ' is-liked' : '');
    likeBtn.setAttribute('aria-pressed', String(!!r.isLiked));
    const num = document.createElement('span');
    num.className = 'ytdm-like-count';
    num.textContent = this._formatCount(r.likes);
    likeBtn.append(num, this._buildLikeIcon(), this._buildLikeFilledIcon());
    likeBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
    likeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this._handleLikeClick(r, likeBtn);
    });
    head.appendChild(likeBtn);

    if (r.canHeart) {
      const hBtn = document.createElement('button');
      hBtn.type = 'button';
      hBtn.className = 'ytdm-heart-btn ytdm-reply-heart' + (r.isHearted ? ' is-hearted' : '');
      hBtn.title = this._tr(r.isHearted ? 'btnUnheart' : 'btnHeart');
      hBtn.setAttribute('aria-label', hBtn.title);
      hBtn.setAttribute('aria-pressed', String(!!r.isHearted));
      hBtn.append(this._buildHeartIcon(false), this._buildHeartIcon(true));
      hBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
      hBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._handleHeartClick(r, hBtn, null);
      });
      head.appendChild(hBtn);
    }

    if (parentEntry) {
      const rplBtn = document.createElement('button');
      rplBtn.type = 'button';
      rplBtn.className = 'ytdm-reply-mini-btn';
      rplBtn.title = this._tr('btnReply');
      rplBtn.setAttribute('aria-label', this._tr('btnReply'));
      rplBtn.appendChild(this._buildReplyIcon());
      rplBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
      rplBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._pinEntry(parentEntry);
        if (this.handlers.onStartReply) {
          this.handlers.onStartReply({
            item: parentEntry.rec.item,
            key: parentEntry.rec.key,
            mentionAuthor: r.author || '',
            replyCreateParams: r.replyCreateParams || parentEntry.rec.item.replyCreateParams || null,
          });
        }
      });
      head.appendChild(rplBtn);
    }

    const txt = document.createElement('div');
    txt.className = 'ytdm-reply-text';
    txt.textContent = r.text || '';

    body.append(head, txt);
    if (r.image && r.image.url) {
      const rImg = document.createElement('img');
      rImg.className = 'ytdm-reply-media';
      rImg.decoding = 'async';
      rImg.alt = '';
      rImg.src = r.image.url;
      rImg.onerror = () => { rImg.style.display = 'none'; };
      body.appendChild(rImg);
    }
    row.appendChild(body);
    return row;
  }

  appendPostedReply(key, replyObj, fromRect = null) {
    const entry = this.els.get(key);
    if (!entry || !replyObj) return;
    this._ensureControlsMounted(entry);
    const it = entry.rec.item;
    const hadRepliesBefore = (Number(it.replyCount) || 0) > 0
      || (entry.repliesList && entry.repliesList.length > 0)
      || (this._repliesPanelKey === key);

    if (!entry.repliesList) entry.repliesList = [];
    entry.repliesList.push(replyObj);
    it.replyCount = Math.max(Number(it.replyCount) || 0, entry.repliesList.length - 1) + 1;
    const repBtn = entry.el.querySelector('.ytdm-replies-btn');
    if (repBtn) {
      repBtn.hidden = false;
      const lbl = repBtn.querySelector('.ytdm-replies-label');
      if (lbl) lbl.textContent = this._tr('repliesCount', { n: this._formatCount(it.replyCount) || String(it.replyCount) });
    }

    // Trường hợp 1: Mình là người trả lời ĐẦU TIÊN → bay thẳng vào cạnh dưới bình luận gốc (không mở khối góc trên trái)
    if (!hadRepliesBefore) {
      const card = entry.el.querySelector('.ytdm-card') || entry.el;
      let inlineWrap = card.querySelector('.ytdm-inline-replies');
      if (!inlineWrap) {
        inlineWrap = document.createElement('div');
        inlineWrap.className = 'ytdm-inline-replies';
        const actionsWrap = card.querySelector('.ytdm-actions-wrap');
        if (actionsWrap) actionsWrap.before(inlineWrap);
        else card.appendChild(inlineWrap);
      }
      const slot = document.createElement('div');
      slot.className = 'ytdm-reply-slot is-entering';
      const inner = document.createElement('div');
      inner.className = 'ytdm-reply-slot-inner';
      const rowEl = this._buildReplyRowEl(replyObj, entry);
      rowEl.classList.add('ytdm-inline-reply-row');
      inner.appendChild(rowEl);
      slot.appendChild(inner);
      inlineWrap.appendChild(slot);

      void slot.offsetHeight;
      slot.classList.remove('is-entering');
      this._flyElementFromComposer(rowEl, fromRect);
      this._clampEntryViewport(entry);
      return;
    }

    // Trường hợp 2: Bình luận đã có phản hồi → mở khối góc trên trái, bung chỗ trống có độ nảy & bay câu trả lời vào đó!
    const wasAlreadyInPanel = entry.inPanel && this._repliesPanelKey === entry.rec.key;
    const fromHeroRects = wasAlreadyInPanel ? null : this._captureHeroRects(entry.el, {
      avatar: '.ytdm-avatar',
      name: '.ytdm-name',
      text: '.ytdm-text',
    });

    this._pinEntry(entry);
    if (!wasAlreadyInPanel) {
      entry.returnX = entry.x;
      entry.returnY = entry.y;
    }
    entry.repliesOpen = true;
    entry.inPanel = true;
    entry.el.classList.add('ytdm-replies-open', 'ytdm-in-panel');
    this._repliesPanelKey = entry.rec.key;

    this._ensureRepliesPanel();
    const newRowInfo = this._renderRepliesUI(entry, replyObj.id);
    const panel = this._showRepliesPanel();
    this._notifyRepliesPanelState(true, true);
    if (fromHeroRects) {
      this._playHeroFlip(fromHeroRects, panel, {
        avatar: '.ytdm-rp-parent .ytdm-reply-avatar',
        name: '.ytdm-rp-parent .ytdm-rp-author',
        text: '.ytdm-rp-parent-text',
      }, 26);
    }

    const listEl = panel.querySelector('.ytdm-replies-list');
    if (newRowInfo && newRowInfo.slot && newRowInfo.row) {
      void newRowInfo.slot.offsetHeight;
      requestAnimationFrame(() => {
        newRowInfo.slot.classList.remove('is-entering');
        if (listEl) listEl.scrollTop = listEl.scrollHeight;
        this._flyElementFromComposer(newRowInfo.row, fromRect);
      });
    } else if (listEl) {
      requestAnimationFrame(() => { listEl.scrollTop = listEl.scrollHeight; });
    }
  }

  _renderRepliesUI(entry, animateNewId = null) {
    const panel = this._ensureRepliesPanel();
    const it = entry.rec.item;
    const parentMeta = panel.querySelector('.ytdm-rp-parent');
    const parentText = panel.querySelector('.ytdm-rp-parent-text');
    const listEl = panel.querySelector('.ytdm-replies-list');
    if (!listEl) return null;

    if (parentMeta) {
      parentMeta.textContent = '';
      if (it.avatar) {
        const av = document.createElement('img');
        av.className = 'ytdm-reply-avatar';
        av.decoding = 'async';
        av.alt = '';
        av.src = it.avatar.startsWith('//') ? 'https:' + it.avatar : it.avatar;
        av.onerror = () => { av.style.visibility = 'hidden'; };
        parentMeta.appendChild(av);
      }
      const name = document.createElement('span');
      name.className = 'ytdm-rp-author';
      name.textContent = it.author || '';
      parentMeta.appendChild(name);
      if (it.publishedTime) {
        const tm = document.createElement('span');
        tm.className = 'ytdm-reply-time';
        tm.textContent = this._localizeTime(it.publishedTime);
        parentMeta.appendChild(tm);
      }

      const parentLikeBtn = document.createElement('button');
      parentLikeBtn.type = 'button';
      parentLikeBtn.className = 'ytdm-like-btn ytdm-reply-like ytdm-rp-like-btn' + (it.isLiked ? ' is-liked' : '');
      parentLikeBtn.title = this._tr('btnLike');
      parentLikeBtn.setAttribute('aria-label', this._tr('btnLike'));
      parentLikeBtn.setAttribute('aria-pressed', String(!!it.isLiked));
      const pNum = document.createElement('span');
      pNum.className = 'ytdm-like-count';
      pNum.textContent = this._formatCount(it.likes);
      parentLikeBtn.append(pNum, this._buildLikeIcon(), this._buildLikeFilledIcon());
      parentLikeBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
      parentLikeBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        await this._handleLikeClick(it, parentLikeBtn);
        // Đồng bộ trạng thái Like về nút Like trên bình luận gốc ngoài màn hình
        const mainLike = entry.el && entry.el.querySelector('.ytdm-head > .ytdm-like-btn');
        if (mainLike) {
          mainLike.classList.toggle('is-liked', !!it.isLiked);
          mainLike.setAttribute('aria-pressed', String(!!it.isLiked));
          const mNum = mainLike.querySelector('.ytdm-like-count');
          if (mNum) mNum.textContent = this._formatCount(it.likes);
        }
      });
      parentMeta.appendChild(parentLikeBtn);

      if (it.canHeart) {
        const parentHeartBtn = document.createElement('button');
        parentHeartBtn.type = 'button';
        parentHeartBtn.className = 'ytdm-heart-btn ytdm-reply-heart ytdm-rp-heart-btn' + (it.isHearted ? ' is-hearted' : '');
        parentHeartBtn.title = this._tr(it.isHearted ? 'btnUnheart' : 'btnHeart');
        parentHeartBtn.setAttribute('aria-label', parentHeartBtn.title);
        parentHeartBtn.setAttribute('aria-pressed', String(!!it.isHearted));
        parentHeartBtn.append(this._buildHeartIcon(false), this._buildHeartIcon(true));
        parentHeartBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
        parentHeartBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this._handleHeartClick(it, parentHeartBtn, entry);
        });
        parentMeta.appendChild(parentHeartBtn);
      }

      const parentReplyBtn = document.createElement('button');
      parentReplyBtn.type = 'button';
      parentReplyBtn.className = 'ytdm-reply-mini-btn ytdm-rp-reply-btn';
      parentReplyBtn.title = this._tr('btnReply');
      parentReplyBtn.setAttribute('aria-label', this._tr('btnReply'));
      parentReplyBtn.appendChild(this._buildReplyIcon());
      parentReplyBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
      parentReplyBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._pinEntry(entry);
        if (this.handlers.onStartReply) {
          this.handlers.onStartReply({
            item: it,
            key: entry.rec.key,
            mentionAuthor: '',
            replyCreateParams: it.replyCreateParams || null,
          });
        }
      });
      parentMeta.appendChild(parentReplyBtn);
    }
    if (parentText) {
      const displayParentText = it.fullText || it.text || '';
      parentText.textContent = displayParentText;
      parentText.hidden = !displayParentText;
    }
    const parentMedia = panel.querySelector('.ytdm-rp-parent-media');
    if (parentMedia) {
      if (it.image && it.image.url) {
        parentMedia.src = it.image.url;
        parentMedia.hidden = false;
      } else {
        parentMedia.removeAttribute('src');
        parentMedia.hidden = true;
      }
    }

    listEl.textContent = '';
    let animatedOut = null;

    const replies = entry.repliesList || [];
    for (const r of replies) {
      const row = this._buildReplyRowEl(r, entry);
      if (animateNewId && r.id === animateNewId) {
        const slot = document.createElement('div');
        slot.className = 'ytdm-reply-slot is-entering';
        const inner = document.createElement('div');
        inner.className = 'ytdm-reply-slot-inner';
        inner.appendChild(row);
        slot.appendChild(inner);
        listEl.appendChild(slot);
        animatedOut = { slot, row };
      } else {
        listEl.appendChild(row);
      }
    }

    if (entry.repliesLoading) {
      const loading = document.createElement('div');
      loading.className = 'ytdm-replies-status';
      loading.textContent = this._tr('repliesLoading');
      listEl.appendChild(loading);
    } else if (entry.repliesNextToken) {
      const moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'ytdm-replies-more';
      const total = Number(entry.rec.item.replyCount) || 0;
      const remain = total > replies.length ? total - replies.length : 0;
      moreBtn.textContent = remain > 0
        ? this._tr('repliesLoadMoreCount', { n: this._formatCount(remain) || String(remain) })
        : this._tr('repliesLoadMore');
      moreBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
      moreBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._loadRepliesPage(entry, entry.repliesNextToken);
      });
      listEl.appendChild(moreBtn);
    } else if (!replies.length) {
      const empty = document.createElement('div');
      empty.className = 'ytdm-replies-status';
      empty.textContent = entry.repliesError ? this._tr('repliesError') : this._tr('repliesEmpty');
      listEl.appendChild(empty);
    }
    return animatedOut;
  }

  /* Dựng quỹ đạo đường cong Bézier bậc 3 uốn lượn ngẫu nhiên (chữ S / vòng cung) cho 1 ký tự. */
  _curvedCharFrames(dx, dy, i, restShadow) {
    const spanW = Math.max(50, Math.min(160, (this.W || 960) * 0.135));
    // Xen kẽ nhẹ trái/phải để các chữ cái xoè đều cả 2 bên như dải lụa bay lên
    const side1 = (i % 2 === 0 ? 1 : -1) * (Math.random() < 0.78 ? 1 : -1);
    const isSCurve = Math.random() < 0.72;
    const side2 = isSCurve ? -side1 : side1;
    const amp1 = spanW * (0.45 + Math.random() * 0.78);
    const amp2 = spanW * (0.32 + Math.random() * 0.66);

    const p0x = dx;
    const p0y = dy;
    const p1x = dx * 0.78 + side1 * amp1;
    const p1y = dy * (0.62 + Math.random() * 0.16);
    const p2x = dx * 0.24 + side2 * amp2;
    const p2y = dy * (0.18 + Math.random() * 0.16) - (14 + Math.random() * 24);

    const STEPS = 16;
    const frames = [];
    for (let s = 0; s <= STEPS; s++) {
      const p = s / STEPS;
      // Làm chậm dần mượt dọc đường cong (cất cánh nhanh, đáp vào vị trí êm như không trọng lượng)
      const u = 1 - Math.pow(1 - p, 2.25);
      const m = 1 - u;
      const x = (m * m * m) * p0x + (3 * m * m * u) * p1x + (3 * m * u * u) * p2x;
      const y = (m * m * m) * p0y + (3 * m * m * u) * p1y + (3 * m * u * u) * p2y;

      // Tiếp tuyến X của đường cong để chữ nghiêng nhẹ theo hướng uốn rồi thẳng lại khi đáp
      const vx = 3 * m * m * (p1x - p0x) + 6 * m * u * (p2x - p1x) + 3 * u * u * (-p2x);
      const rot = p >= 0.96 ? 0 : Math.max(-18, Math.min(18, vx * 0.042)) * (1 - u);

      const scale = p < 0.35
        ? 0.48 + 0.66 * (p / 0.35)
        : 1.14 - 0.14 * Math.pow((p - 0.35) / 0.65, 1.35);
      const opacity = p < 0.13 ? (p / 0.13) : 1;
      const blur = p < 0.24 ? (1 - p / 0.24) * 2.8 : 0;

      let shadow;
      if (p >= 0.96) {
        shadow = restShadow;
      } else if (p > 0.76) {
        const k = 1 - (p - 0.76) / 0.20;
        shadow = `0 0 ${(14 * k).toFixed(1)}px rgba(255, 255, 255, ${(0.88 * k).toFixed(2)}), 0 0 ${(24 * k).toFixed(1)}px rgba(130, 210, 255, ${(0.68 * k).toFixed(2)})`;
      } else {
        shadow = '0 0 18px rgba(255, 255, 255, 0.98), 0 0 34px rgba(125, 210, 255, 0.92)';
      }

      // Bỏ điểm bước nằm đè vào cửa sổ flash 2 frame (0.892..0.96) để flash giữ trọn độ chói
      if (p > 0.885 && p < 0.99) continue;

      frames.push({
        transform: `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) scale(${scale.toFixed(3)}) rotate(${rot.toFixed(1)}deg)`,
        opacity: Number(opacity.toFixed(3)),
        filter: blur > 0.05 ? `blur(${blur.toFixed(2)}px) brightness(1)` : 'blur(0px) brightness(1)',
        textShadow: shadow,
        offset: p,
      });
    }
    // Flash chói rực đúng 2 frame (~33-36ms) ngay khoảnh khắc p = 0.90 lúc chữ đáp khớp tiếng "tạch"
    const flashShadow = '0 0 2px #fff, 0 0 8px #fff, 0 0 18px #fff, 0 0 34px #fff, 0 0 58px rgba(190, 242, 255, 1)';
    const flashFilterPeak = 'blur(0px) brightness(5.5) contrast(1.45) saturate(0.12) drop-shadow(0 0 6px #fff) drop-shadow(0 0 16px #fff) drop-shadow(0 0 32px rgba(185, 240, 255, 1))';
    const flashFilterHold = 'blur(0px) brightness(4.8) contrast(1.35) saturate(0.18) drop-shadow(0 0 5px #fff) drop-shadow(0 0 14px #fff) drop-shadow(0 0 26px rgba(185, 240, 255, 0.95))';
    const restFilter = 'blur(0px) brightness(1) contrast(1) saturate(1) drop-shadow(0 0 0px rgba(255, 255, 255, 0)) drop-shadow(0 0 0px rgba(255, 255, 255, 0)) drop-shadow(0 0 0px rgba(185, 240, 255, 0))';
    frames.push(
      {
        transform: 'translate3d(0, 0, 0) scale(1.01) rotate(0deg)',
        opacity: 1,
        filter: restFilter,
        textShadow: restShadow,
        offset: 0.892,
      },
      {
        transform: 'translate3d(0, 0, 0) scale(1.18) rotate(0deg)',
        opacity: 1,
        filter: flashFilterPeak,
        textShadow: flashShadow,
        offset: 0.90,
      },
      {
        transform: 'translate3d(0, 0, 0) scale(1.14) rotate(0deg)',
        opacity: 1,
        filter: flashFilterHold,
        textShadow: flashShadow,
        offset: 0.935,
      },
      {
        transform: 'translate3d(0, 0, 0) scale(1) rotate(0deg)',
        opacity: 1,
        filter: restFilter,
        textShadow: restShadow,
        offset: 0.96,
      },
    );
    frames.sort((a, b) => a.offset - b.offset);
    return frames;
  }

  /* Hiệu ứng từng ký tự phát sáng bay lên từ thanh nhập tới vị trí chỉ định (2 chế độ:
   * 'curved' = đường cong Bézier uốn lượn ngẫu nhiên; 'float' = bay lơ lửng thẳng cổ điển),
   * hết phát sáng rồi hoà nhập và trôi dần theo các bình luận khác. */
  _playIntro(entry, rec, x) {
    const fromRect = rec.intro;
    rec.intro = null;
    const fly = entry.el.firstChild;
    if (!fly || typeof fly.animate !== 'function') return;

    const chars = Array.from(fly.querySelectorAll('.ytdm-char'));
    const head = fly.querySelector('.ytdm-head');
    const stepMs = Math.round((rec.stepS || 0.036) * 1000);
    const isCurved = this.settings.launchAnim !== 'float';
    const baseCharDur = isCurved ? 1080 : 900;
    let totalMs = Math.max(0, chars.length - 1) * stepMs + baseCharDur;
    const noShadow = this.settings.showShadow === false;
    const restShadow = noShadow
      ? 'none'
      : '0 0 1px rgba(0, 0, 0, 0.95), 0 0 3px rgba(0, 0, 0, 0.75), 1px 1px 2px rgba(0, 0, 0, 0.9)';

    const originY = fromRect.top + fromRect.height * 0.5;
    const originBaseX = fromRect.left + 16;
    const maxOriginSpan = Math.max(20, fromRect.width - 44);

    if (chars.length) {
      const letterDelays = [];
      chars.forEach((sp, i) => {
        const cr = sp.getBoundingClientRect();
        const srcX = originBaseX + Math.min(i * 8.5, maxOriginSpan);
        const dx = srcX - (cr.left + cr.width * 0.5);
        const dy = originY - (cr.top + cr.height * 0.5);
        const hasGlyph = sp.textContent && sp.textContent.trim().length > 0;

        if (isCurved) {
          const charDur = Math.round(1040 + Math.random() * 200);
          const charDelay = Math.round(i * stepMs + Math.random() * 85);
          if (charDelay + charDur > totalMs) totalMs = charDelay + charDur;
          if (hasGlyph) letterDelays.push(charDelay + Math.round(charDur * 0.90));
          sp.animate(
            this._curvedCharFrames(dx, dy, i, restShadow),
            {
              duration: charDur,
              delay: charDelay,
              easing: 'linear',
              fill: 'backwards',
            },
          );
          return;
        }

        // Kiểu cổ điển ('float'): bay thẳng lơ lửng mượt, dùng effect-level 'linear' để offset 0.84
        // khớp tuyệt đối 1:1 theo thời gian thực với tiếng "tạch" và flash chói đúng 2 frame (~34ms)
        const floatDelay = i * stepMs;
        if (hasGlyph) letterDelays.push(floatDelay + Math.round(baseCharDur * 0.84));
        const lift = 12 + (i % 3) * 5;
        const sway = ((i % 2 === 0 ? -1 : 1) * (6 + (i % 4) * 2));
        const tilt = (i % 2 === 0 ? -1 : 1) * 5;
        const restFilter = 'blur(0px) brightness(1) contrast(1) saturate(1) drop-shadow(0 0 0px rgba(255, 255, 255, 0)) drop-shadow(0 0 0px rgba(255, 255, 255, 0)) drop-shadow(0 0 0px rgba(185, 240, 255, 0))';
        const flashShadow = '0 0 2px #fff, 0 0 8px #fff, 0 0 18px #fff, 0 0 34px #fff, 0 0 58px rgba(190, 242, 255, 1)';

        sp.animate(
          [
            {
              transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(0.55) rotate(${tilt}deg)`,
              opacity: 0,
              filter: 'blur(3px) brightness(1)',
              textShadow: '0 0 18px rgba(255, 255, 255, 1), 0 0 32px rgba(120, 205, 255, 0.95)',
              easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
              offset: 0,
            },
            {
              transform: `translate3d(${(dx * 0.42 + sway).toFixed(1)}px, ${(dy * 0.38 - lift).toFixed(1)}px, 0) scale(1.1) rotate(${(-tilt * 0.45).toFixed(1)}deg)`,
              opacity: 1,
              filter: 'blur(0.4px) brightness(1)',
              textShadow: '0 0 20px rgba(255, 255, 255, 1), 0 0 36px rgba(125, 210, 255, 0.95)',
              easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
              offset: 0.28,
            },
            {
              transform: `translate3d(${(dx * 0.08 + sway * 0.28).toFixed(1)}px, ${(-lift * 0.58).toFixed(1)}px, 0) scale(1.05) rotate(0deg)`,
              opacity: 1,
              filter: 'blur(0px) brightness(1)',
              textShadow: '0 0 14px rgba(255, 255, 255, 0.92), 0 0 26px rgba(130, 210, 255, 0.72)',
              easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
              offset: 0.58,
            },
            {
              transform: 'translate3d(0, 0, 0) scale(1.01) rotate(0deg)',
              opacity: 1,
              filter: restFilter,
              textShadow: restShadow,
              easing: 'linear',
              offset: 0.832,
            },
            {
              transform: 'translate3d(0, 0, 0) scale(1.18) rotate(0deg)',
              opacity: 1,
              filter: 'blur(0px) brightness(5.5) contrast(1.45) saturate(0.12) drop-shadow(0 0 6px #fff) drop-shadow(0 0 16px #fff) drop-shadow(0 0 32px rgba(185, 240, 255, 1))',
              textShadow: flashShadow,
              easing: 'linear',
              offset: 0.84,
            },
            {
              transform: 'translate3d(0, 0, 0) scale(1.14) rotate(0deg)',
              opacity: 1,
              filter: 'blur(0px) brightness(4.8) contrast(1.35) saturate(0.18) drop-shadow(0 0 5px #fff) drop-shadow(0 0 14px #fff) drop-shadow(0 0 26px rgba(185, 240, 255, 0.95))',
              textShadow: flashShadow,
              easing: 'linear',
              offset: 0.878,
            },
            {
              transform: 'translate3d(0, 0, 0) scale(1) rotate(0deg)',
              opacity: 1,
              filter: restFilter,
              textShadow: restShadow,
              easing: 'linear',
              offset: 0.905,
            },
            {
              transform: 'translate3d(0, 0, 0) scale(1) rotate(0deg)',
              opacity: 1,
              filter: restFilter,
              textShadow: restShadow,
              offset: 1,
            },
          ],
          {
            duration: baseCharDur,
            delay: floatDelay,
            easing: 'linear',
            fill: 'backwards',
          },
        );
      });

      if (this.settings.soundEffects !== false && letterDelays.length && typeof ytdmSound !== 'undefined') {
        ytdmSound.scheduleLetters(letterDelays);
      }

      // Sau khi các chữ đáp xong và hết phát sáng, gộp lại thành text thường cho nhẹ DOM
      entry.mergeTimer = setTimeout(() => {
        const textEl = fly.querySelector('.ytdm-text');
        if (textEl && textEl.isConnected) textEl.textContent = rec.item.text;
        entry.mergeTimer = 0;
      }, totalMs + 120);
    }

    if (head) {
      head.animate(
        [
          { transform: 'translate3d(0, 14px, 0) scale(0.88)', opacity: 0, filter: 'blur(2px) brightness(1.3)' },
          { transform: 'translate3d(0, -2px, 0) scale(1.02)', opacity: 1, filter: 'blur(0) brightness(1.15)', offset: 0.65 },
          { transform: 'translate3d(0, 0, 0) scale(1)', opacity: 1, filter: 'none' },
        ],
        { duration: 760, delay: 110, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'backwards' },
      );
    }

    if (this.settings.dimOnPost !== false) {
      this._triggerDim(Math.max(1250, totalMs + 240));
    }

    // Hào quang blend Add (plus-lighter) dịu đi dần và tắt hẳn khi bình luận bắt đầu trôi theo dòng
    if (this.flareLayer && this.flareLayer.isConnected) {
      const lr = this.layer.getBoundingClientRect();
      const dx = fromRect.left + fromRect.width / 2 - lr.left - (x + rec.w / 2);
      const dy = originY - lr.top - (rec.y + rec.h / 2);
      const flareWrap = document.createElement('div');
      flareWrap.className = 'ytdm-flare-wrap' + (rec.item && rec.item.isVirtual ? ' ytdm-flare-ghost' : '');
      flareWrap.style.width = rec.w + 'px';
      flareWrap.style.height = rec.h + 'px';
      flareWrap.style.transform = `translate3d(${x.toFixed(1)}px, ${rec.y}px, 0)`;

      const flareFly = document.createElement('div');
      flareFly.className = 'ytdm-flare-fly';

      const bloom = document.createElement('div');
      bloom.className = 'ytdm-flare-bloom';
      const core = document.createElement('div');
      core.className = 'ytdm-flare-core';
      const streak = document.createElement('div');
      streak.className = 'ytdm-flare-streak';

      flareFly.append(bloom, core, streak);
      flareWrap.appendChild(flareFly);
      this.flareLayer.appendChild(flareWrap);
      entry.flare = flareWrap;

      flareFly.animate(
        [
          { transform: `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px) scale(0.5)` },
          { transform: 'translate(0, 0) scale(1)' },
        ],
        { duration: 760, easing: YTDM_SPRING },
      );

      entry.flareTimer = setTimeout(() => {
        if (entry.flare === flareWrap) {
          flareWrap.remove();
          entry.flare = null;
          entry.flareTimer = 0;
        }
      }, Math.max(1650, totalMs + 350));
    }
  }

  _triggerDim(durationMs) {
    if (!this.dimLayer || !this.dimLayer.isConnected || typeof this.dimLayer.animate !== 'function') return;
    let startOpacity = 0;
    if (this._dimAnim) {
      try {
        startOpacity = parseFloat(getComputedStyle(this.dimLayer).opacity) || 0;
      } catch (_) {
        startOpacity = 0;
      }
      this._dimAnim.cancel();
      this._dimAnim = null;
    }
    const anim = this.dimLayer.animate(
      [
        { opacity: startOpacity, offset: 0 },
        { opacity: 1, offset: 0.18 },
        { opacity: 0.92, offset: 0.72 },
        { opacity: 0, offset: 1 },
      ],
      {
        duration: durationMs,
        easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        fill: 'none',
      },
    );
    this._dimAnim = anim;
    anim.onfinish = () => {
      if (this._dimAnim === anim) this._dimAnim = null;
    };
  }

  _stopDim() {
    if (this._dimAnim) {
      this._dimAnim.cancel();
      this._dimAnim = null;
    }
    if (this.dimLayer) this.dimLayer.style.opacity = '0';
  }

  _removeEntry(entry) {
    if (this.pinnedKey && entry.rec && this.pinnedKey === entry.rec.key) {
      this.pinnedKey = null;
      if (this.handlers.onCloseReply) this.handlers.onCloseReply();
    }
    entry.el.remove();
    if (entry.mergeTimer) clearTimeout(entry.mergeTimer);
    if (entry.flareTimer) clearTimeout(entry.flareTimer);
    if (entry.flare) entry.flare.remove();
  }

  clearEls() {
    for (const e of this.els.values()) this._removeEntry(e);
    this.els.clear();
    this.pinnedKey = null;
  }

  /* Dọn sạch toàn bộ bình luận, trạng thái kéo/ghim, khối phản hồi & animation tua khi chuyển sang video mới */
  resetForVideo() {
    this.closePinned(true);
    this._hideContextMenu();
    this._hideRepliesPanel();
    this._stopDim();
    this.clearEls();
    this.schedule = [];
    this.fullSchedule = null;
    this.layout = [];
    this.userItems = [];
    this.userLayout = [];
    this.maxDur = 0;
    this._seekAnim = null;
    this._lastVideoTime = 0;
    this._displayTime = 0;
  }

  _applyEntryTransform(entry, x, y) {
    const tx = x + (entry.xShift || 0);
    const ty = y + (entry.yShift || 0);
    const sc = entry.curScale != null ? entry.curScale : entry.rec.scale;
    if (tx === entry._lastTx && ty === entry._lastTy && sc === entry._lastSc) return;
    entry._lastTx = tx;
    entry._lastTy = ty;
    entry._lastSc = sc;
    const tr = entry.rec.mine && Math.abs(sc - 1) < 0.002
      ? `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0)`
      : `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0) scale(${sc.toFixed(3)})`;
    entry.el.style.transform = tr;
    if (entry.flare) entry.flare.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0)`;
  }

  _show(rec, t, frame, dt, videoPlaying, rate) {
    let entry = this.els.get(rec.key);
    if (!entry) {
      entry = {
        el: this._createEl(rec),
        rec,
        x: NaN,
        y: rec.y,
        curScale: rec.scale,
        xShift: 0,
        yShift: 0,
        speedMul: 1,
        engaged: false,
        hovered: false,
        pinned: false,
        dragging: false,
        throwing: false,
        inPanel: false,
        throwVx: 0,
        throwVy: 0,
        lagX: 0,
        lagY: 0,
        lagVx: 0,
        lagVy: 0,
        prevSpringX: NaN,
        prevSpringY: NaN,
        repliesOpen: false,
        repliesLoaded: false,
        repliesLoading: false,
        repliesList: null,
        repliesNextToken: null,
        flare: null,
        flareTimer: 0,
        mergeTimer: 0,
      };
      this.els.set(rec.key, entry);
      this._attachInteractive(entry);
    } else if (entry.rec !== rec) {
      entry.rec = rec;
      if (!entry.engaged) {
        entry.x = NaN;
        entry.y = rec.y;
      }
    }
    entry.stamp = frame;

    let x;
    if (entry.engaged) {
      if (Number.isNaN(entry.x)) {
        entry.x = rec.mine ? this._userX(rec, t) : (this.W - (t - rec.t0) * rec.v);
      }
      if (entry.dragging) {
        entry.speedMul = 0;
      } else {
        if (entry.throwing) {
          // Vật lý trượt quán tính sau khi ném + ma sát không khí mượt + nảy nhẹ mép trên/dưới
          entry.x += entry.throwVx * dt;
          entry.y += entry.throwVy * dt;
          const damp = Math.exp(-dt * 4.2);
          entry.throwVx *= damp;
          entry.throwVy *= damp;
          const minY = this.topPad || 8;
          const maxY = Math.max(minY, this.H - 64 - (rec.h || 40));
          if (entry.y < minY) {
            entry.y = minY;
            entry.lagVy -= Math.abs(entry.throwVy) * 0.16;
            entry.throwVy = Math.abs(entry.throwVy) * 0.35;
          } else if (entry.y > maxY) {
            entry.y = maxY;
            entry.lagVy += Math.abs(entry.throwVy) * 0.16;
            entry.throwVy = -Math.abs(entry.throwVy) * 0.35;
          }
          if (Math.abs(entry.throwVx) < 4 && Math.abs(entry.throwVy) < 4) {
            entry.throwing = false;
            entry.throwVx = 0;
            entry.throwVy = 0;
          }
        }

        if (entry.pinned) {
          // Phanh giảm tốc mượt theo đường cong exponential ease-out (giống ảnh 2)
          entry.speedMul *= Math.exp(-dt * 11.5);
          if (entry.speedMul < 0.002) entry.speedMul = 0;
        } else {
          // Tăng tốc dần mượt từ 0 → 1 để hòa lại vào dòng bay tiếp
          entry.speedMul += (1 - entry.speedMul) * (1 - Math.exp(-dt * 4.6));
          if (entry.speedMul > 0.998) entry.speedMul = 1;
        }
        if (videoPlaying && entry.speedMul > 0) {
          entry.x -= rec.v * rate * entry.speedMul * dt;
        }
      }

      // Lò xo nẩy bậc 2 (underdamped spring: k = 280, c = 12.5) cho các lớp bám đuổi có độ nẩy bounce đàn hồi
      if (!Number.isNaN(entry.prevSpringX)) {
        const moveDx = entry.x - entry.prevSpringX;
        const moveDy = entry.y - entry.prevSpringY;
        // Chỉ truyền xung lực kéo/ném (trừ phần trôi ngang đều tự nhiên của danmaku)
        const baseDriftX = (!entry.dragging && videoPlaying && entry.speedMul > 0)
          ? (-rec.v * rate * entry.speedMul * dt)
          : 0;
        const impulseX = moveDx - baseDriftX;
        const impulseY = moveDy;
        if (Math.abs(impulseX) > 0.01 || Math.abs(impulseY) > 0.01) {
          const gain = entry.dragging ? 0.56 : 0.32;
          entry.lagX = Math.max(-34, Math.min(34, entry.lagX - impulseX * gain));
          entry.lagY = Math.max(-30, Math.min(30, entry.lagY - impulseY * gain));
        }
      }
      entry.prevSpringX = entry.x;
      entry.prevSpringY = entry.y;

      const steps = dt > 0.02 ? 2 : 1;
      const h = dt / steps;
      for (let s = 0; s < steps; s++) {
        const ax = -280 * entry.lagX - 12.5 * entry.lagVx;
        const ay = -280 * entry.lagY - 12.5 * entry.lagVy;
        entry.lagVx += ax * h;
        entry.lagVy += ay * h;
        entry.lagX += entry.lagVx * h;
        entry.lagY += entry.lagVy * h;
      }

      if (Math.abs(entry.lagX) > 0.06 || Math.abs(entry.lagY) > 0.06
        || Math.abs(entry.lagVx) > 0.5 || Math.abs(entry.lagVy) > 0.5) {
        entry.el.style.setProperty('--ytdm-lag-x', entry.lagX.toFixed(2) + 'px');
        entry.el.style.setProperty('--ytdm-lag-y', entry.lagY.toFixed(2) + 'px');
        entry._hasLag = true;
      } else if (entry._hasLag) {
        entry.lagX = 0;
        entry.lagY = 0;
        entry.lagVx = 0;
        entry.lagVy = 0;
        entry.el.style.removeProperty('--ytdm-lag-x');
        entry.el.style.removeProperty('--ytdm-lag-y');
        entry._hasLag = false;
      }
      x = entry.x;
    } else {
      x = rec.mine ? this._userX(rec, t) : (this.W - (t - rec.t0) * rec.v);
      entry.x = x;
      entry.y = rec.y;
    }

    // Kéo bình luận ở xa (chiều sâu 3D) tiến lại gần nhất khi bấm vào, và trả lùi mượt về đúng độ sâu cũ khi thả ra
    const targetScale = (entry.pinned || entry.dragging)
      ? Math.max(rec.scale, 1.14)
      : rec.scale;
    if (entry.curScale == null) entry.curScale = rec.scale;
    if (Math.abs(targetScale - entry.curScale) > 0.001) {
      entry.curScale += (targetScale - entry.curScale) * (1 - Math.exp(-dt * 11));
    } else {
      entry.curScale = targetScale;
    }

    this._applyEntryTransform(entry, x, entry.y);
    if (rec.intro) this._playIntro(entry, rec, x);
  }

  _tick(now) {
    this.raf = requestAnimationFrame(this._tick);
    const ts = typeof now === 'number' ? now : performance.now();
    const dt = this._lastTickTs ? Math.min(0.05, Math.max(0, (ts - this._lastTickTs) / 1000)) : 0.016;
    this._lastTickTs = ts;

    const hidden = !this.settings.enabled || this.player.classList.contains('ad-showing');
    if (hidden) {
      if (!this.hiddenState) {
        this.hiddenState = true;
        this._stopDim();
        if (this.dimLayer) this.dimLayer.style.display = 'none';
        this.layer.style.display = 'none';
        if (this.flareLayer) this.flareLayer.style.display = 'none';
        this.clearEls();
      }
      return;
    }
    if (this.hiddenState) {
      this.hiddenState = false;
      if (this.dimLayer) this.dimLayer.style.display = '';
      this.layer.style.display = '';
      if (this.flareLayer) this.flareLayer.style.display = '';
      this.measure(false);
    }
    if (!this.W) {
      this.measure(true);
      if (!this.W) return;
    }

    const rawT = this.video.currentTime;
    const videoPlaying = !this.video.paused && !this.video.ended && this.video.readyState >= 2;
    const rate = this.video.playbackRate || 1;

    // Nếu tua tiến/lùi đột ngột mà chưa kịp qua sự kiện seeking → vẫn kích hoạt trượt mượt theo curve ảnh 2
    const rawDelta = rawT - this._lastVideoTime;
    if (Math.abs(rawDelta) >= 0.65 && !this._seekAnim) {
      const MAX_JUMP = 14;
      const fromT = Math.abs(rawDelta) > MAX_JUMP
        ? rawT - Math.sign(rawDelta) * MAX_JUMP
        : this._displayTime;
      this._seekAnim = { fromT, toT: rawT, startMs: ts, durMs: 420 };
    }
    this._lastVideoTime = rawT;

    let t = rawT;
    if (this._seekAnim) {
      this._seekAnim.toT = rawT;
      const u = Math.min(1, Math.max(0, (ts - this._seekAnim.startMs) / this._seekAnim.durMs));
      // Đường cong phóng nhanh rồi phanh êm mượt (ảnh 2: exponential/quartic ease-out)
      const eased = 1 - Math.pow(1 - u, 4.2);
      t = this._seekAnim.fromT + (this._seekAnim.toT - this._seekAnim.fromT) * eased;
      if (u >= 1) {
        t = rawT;
        this._seekAnim = null;
      }
    }
    this._displayTime = t;

    const L = this.layout;
    const frame = ++this.frame;

    let lo = 0;
    let hi = L.length;
    const from = t - this.maxDur;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (L[m].t0 < from) lo = m + 1;
      else hi = m;
    }
    for (let i = lo; i < L.length && L[i].t0 <= t; i++) {
      if (t < L[i].t1) this._show(L[i], t, frame, dt, videoPlaying, rate);
    }
    for (const r of this.userLayout) {
      if (r.t0 <= t && t < r.t1) this._show(r, t, frame, dt, videoPlaying, rate);
    }

    // Giữ lại các bình luận đã tương tác (đang kéo, đang ném trượt, đang ghim hoặc đang tăng tốc bay ra mép trái)
    // kể cả khi thời gian video đã vượt quá rec.t1 ban đầu.
    for (const [key, e] of this.els) {
      if (e.stamp === frame) continue;
      if (e.engaged && (e.dragging || e.throwing || e.pinned || (e.x + (e.rec.w || 260) > -80 && e.x < this.W + 260))) {
        this._show(e.rec, t, frame, dt, videoPlaying, rate);
      } else {
        this._removeEntry(e);
        this.els.delete(key);
      }
    }
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    this.video.removeEventListener('seeking', this._onSeeking);
    this.clearEls();
    this._stopDim();
    this._hideContextMenu();
    this._hideRepliesPanel();
    if (this.ctxMenu) this.ctxMenu.remove();
    if (this.repliesPanel) this.repliesPanel.remove();
    if (this.dimLayer) this.dimLayer.remove();
    this.layer.remove();
    if (this.flareLayer) this.flareLayer.remove();
  }
}
