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
    this.els = new Map(); // key → { el, rec, x }
    this.frame = 0;
    this.W = 0;
    this.H = 0;
    this.hiddenState = false;

    this._onSeeking = () => this._mergeDeferred();
    video.addEventListener('seeking', this._onSeeking);

    this.ro = new ResizeObserver(() => this.measure(false));
    this.ro.observe(player);

    this.applySettings(settings);
    this._tick = this._tick.bind(this);
    this.raf = requestAnimationFrame(this._tick);
  }

  applySettings(s) {
    const prev = this.settings;
    this.settings = { ...s };
    this.layer.style.setProperty('--ytdm-opacity', String(s.opacity));
    this.layer.classList.toggle('ytdm-no-shadow', s.showShadow === false);
    if (s.dimOnPost === false) this._stopDim();
    const changed = !prev || ['fontScale', 'area', 'speed', 'showAvatar', 'showName', 'showMedia']
      .some((k) => prev[k] !== s[k]);
    if (changed) this.clearEls();
    this.measure(changed || !this.layout.length);
  }

  measure(force) {
    const W = this.layer.clientWidth;
    const H = this.layer.clientHeight;
    if (!W || !H) return;
    if (!force && W === this.W && H === this.H) return;
    const s = this.settings;
    this.W = W;
    this.H = H;

    const font = Math.max(14, Math.min(44, H * 0.048)) * s.fontScale;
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
    const usableH = s.area >= 0.99
      ? Math.max(this.topPad + this.laneH, H - 12)
      : Math.min(H * s.area, Math.max(this.topPad + this.laneH, H - 56));
    this.laneCount = Math.max(1, Math.floor((usableH - this.topPad) / this.laneH));
    this.gap = font * 1.4;

    const st = this.layer.style;
    st.setProperty('--ytdm-font', font.toFixed(2) + 'px');
    st.setProperty('--ytdm-name', nameSize.toFixed(2) + 'px');
    st.setProperty('--ytdm-avatar', avatar.toFixed(2) + 'px');
    st.setProperty('--ytdm-media', this.mediaH.toFixed(2) + 'px');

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
    return 9 / (this.settings.speed || 1);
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
      for (let delay = 0; delay <= 4.6 && lane < 0; delay += 0.2) {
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

  /* ---------- DOM ---------- */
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

  _createEl(rec) {
    const it = rec.item;
    const el = document.createElement('div');

    if (rec.mine) {
      el.className = 'ytdm-item ytdm-mine';
      el.style.zIndex = '500';
      el.style.setProperty('--ytdm-depth', '1');
      const fly = document.createElement('div');
      fly.className = 'ytdm-fly';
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
    this._populateComment(el, rec);
    this.layer.appendChild(el);
    return el;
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
      if (p >= 0.99) {
        shadow = restShadow;
      } else if (p > 0.76) {
        const k = 1 - (p - 0.76) / 0.24;
        shadow = `0 0 ${(14 * k).toFixed(1)}px rgba(255, 255, 255, ${(0.88 * k).toFixed(2)}), 0 0 ${(24 * k).toFixed(1)}px rgba(130, 210, 255, ${(0.68 * k).toFixed(2)})`;
      } else {
        shadow = '0 0 18px rgba(255, 255, 255, 0.98), 0 0 34px rgba(125, 210, 255, 0.92)';
      }

      frames.push({
        transform: `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) scale(${scale.toFixed(3)}) rotate(${rot.toFixed(1)}deg)`,
        opacity: Number(opacity.toFixed(3)),
        filter: blur > 0.05 ? `blur(${blur.toFixed(2)}px)` : 'blur(0px)',
        textShadow: shadow,
        offset: p,
      });
    }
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
      chars.forEach((sp, i) => {
        const cr = sp.getBoundingClientRect();
        const srcX = originBaseX + Math.min(i * 8.5, maxOriginSpan);
        const dx = srcX - (cr.left + cr.width * 0.5);
        const dy = originY - (cr.top + cr.height * 0.5);

        if (isCurved) {
          const charDur = Math.round(1040 + Math.random() * 200);
          const charDelay = Math.round(i * stepMs + Math.random() * 85);
          if (charDelay + charDur > totalMs) totalMs = charDelay + charDur;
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

        // Kiểu cổ điển ('float'): bay thẳng lơ lửng mượt
        const lift = 12 + (i % 3) * 5;
        const sway = ((i % 2 === 0 ? -1 : 1) * (6 + (i % 4) * 2));
        const tilt = (i % 2 === 0 ? -1 : 1) * 5;

        sp.animate(
          [
            {
              transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(0.55) rotate(${tilt}deg)`,
              opacity: 0,
              filter: 'blur(3px)',
              textShadow: '0 0 18px rgba(255, 255, 255, 1), 0 0 32px rgba(120, 205, 255, 0.95)',
              offset: 0,
            },
            {
              transform: `translate3d(${(dx * 0.62 + sway).toFixed(1)}px, ${(dy * 0.58 - lift).toFixed(1)}px, 0) scale(1.1) rotate(${(-tilt * 0.45).toFixed(1)}deg)`,
              opacity: 1,
              filter: 'blur(0.4px)',
              textShadow: '0 0 20px rgba(255, 255, 255, 1), 0 0 36px rgba(125, 210, 255, 0.95)',
              offset: 0.28,
            },
            {
              transform: `translate3d(${(dx * 0.1 + sway * 0.35).toFixed(1)}px, ${(-lift * 0.72).toFixed(1)}px, 0) scale(1.06) rotate(0deg)`,
              opacity: 1,
              filter: 'blur(0px)',
              textShadow: '0 0 14px rgba(255, 255, 255, 0.92), 0 0 26px rgba(130, 210, 255, 0.72)',
              offset: 0.64,
            },
            {
              transform: 'translate3d(0, 0, 0) scale(1) rotate(0deg)',
              opacity: 1,
              filter: 'blur(0px)',
              textShadow: '0 0 6px rgba(255, 255, 255, 0.45), 0 0 12px rgba(130, 210, 255, 0.35)',
              offset: 0.84,
            },
            {
              transform: 'translate3d(0, 0, 0) scale(1) rotate(0deg)',
              opacity: 1,
              filter: 'blur(0px)',
              textShadow: restShadow,
              offset: 1,
            },
          ],
          {
            duration: baseCharDur,
            delay: i * stepMs,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
            fill: 'backwards',
          },
        );
      });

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
      flareWrap.className = 'ytdm-flare-wrap';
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
    entry.el.remove();
    if (entry.mergeTimer) clearTimeout(entry.mergeTimer);
    if (entry.flareTimer) clearTimeout(entry.flareTimer);
    if (entry.flare) entry.flare.remove();
  }

  clearEls() {
    for (const e of this.els.values()) this._removeEntry(e);
    this.els.clear();
  }

  _show(rec, t, frame) {
    let entry = this.els.get(rec.key);
    if (!entry) {
      entry = { el: this._createEl(rec), rec, x: NaN, flare: null, flareTimer: 0, mergeTimer: 0 };
      this.els.set(rec.key, entry);
    } else if (entry.rec !== rec) {
      entry.rec = rec;
      entry.x = NaN;
    }
    entry.stamp = frame;
    const x = rec.mine ? this._userX(rec, t) : (this.W - (t - rec.t0) * rec.v);
    if (x !== entry.x || entry.y !== rec.y) {
      entry.x = x;
      entry.y = rec.y;
      const tr = rec.mine
        ? `translate3d(${x.toFixed(1)}px, ${rec.y}px, 0)`
        : `translate3d(${x.toFixed(1)}px, ${rec.y}px, 0) scale(${rec.scale.toFixed(3)})`;
      entry.el.style.transform = tr;
      if (entry.flare) entry.flare.style.transform = `translate3d(${x.toFixed(1)}px, ${rec.y}px, 0)`;
    }
    if (rec.intro) this._playIntro(entry, rec, x);
  }

  _tick() {
    this.raf = requestAnimationFrame(this._tick);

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

    const t = this.video.currentTime;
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
      if (t < L[i].t1) this._show(L[i], t, frame);
    }
    for (const r of this.userLayout) {
      if (r.t0 <= t && t < r.t1) this._show(r, t, frame);
    }

    for (const [key, e] of this.els) {
      if (e.stamp !== frame) {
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
    if (this.dimLayer) this.dimLayer.remove();
    this.layer.remove();
    if (this.flareLayer) this.flareLayer.remove();
  }
}
