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
    this._shattering = false;
    this._shatterTimer = 0;
    this._pendingFlashIn = false;
    this.handlers = {};
    this.pinnedKey = null;
    this.repliesPanel = null;
    this._repliesPanelKey = null;
    this.ctxMenu = null;
    this._ctxMenuKey = null;
    this._lastTickTs = 0;
    this._lastVideoTime = video.currentTime || 0;
    this._displayTime = this._lastVideoTime;
    this._displayVel = 0;
    this._scrubActive = false;
    this._scrubHistory = [];
    this._scrubDelays = new Map();
    this._scrubMaxDelayMs = 0;
    this._coastActive = false;
    this._coastVel = 0;
    this._lastRawPlaying = null;
    this._keepPinnedOnSeekUntil = 0;
    this._lastGpuScanMs = 0;
    this._lastGpuPlaying = null;
    this._lastGpuRate = 1;
    this._pausedAtT = NaN;
    this._forceTickOnce = true;

    this._onSeeking = () => {
      this._forceTickOnce = true;
      if (this._coastActive) {
        this._displayVel = this._coastVel;
        this._coastActive = false;
        this._coastVel = 0;
      }
      const targetT = this.video.currentTime || 0;
      const prevT = Number.isFinite(this._displayTime) ? this._displayTime : this._lastVideoTime;
      const jump = targetT - prevT;
      const keepPinned = Boolean(this.pinnedKey && performance.now() < (this._keepPinnedOnSeekUntil || 0));
      if (!keepPinned) {
        this.closePinned(true);
      }
      let layoutDirty = false;
      for (const [key, e] of this.els) {
        if (keepPinned && key === this.pinnedKey) continue;
        this._stopGpuAnim(e, prevT, false);
        // Lưu lại vị trí thả lần cuối trước khi reset để tua đi tua lại vẫn bay đúng vị trí đó
        if (e.engaged && !e.inPanel && e.movedByUser) {
          this._commitEntryPosition(e, prevT, false);
          layoutDirty = true;
        }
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
        e._hasLag = false;
        e.el.style.removeProperty('--ytdm-lag-x');
        e.el.style.removeProperty('--ytdm-lag-y');
        e.el.classList.remove('ytdm-hovered', 'ytdm-pinned', 'ytdm-replies-open', 'ytdm-dragging', 'ytdm-in-panel', 'ytdm-jiggle', 'ytdm-has-lag');
      }
      if (layoutDirty && this.layout.length > 1) {
        this.layout.sort((a, b) => a.t0 - b.t0);
      }
      if (Math.abs(jump) >= 0.35) {
        const MAX_VISUAL_GAP = 26;
        if (Math.abs(jump) > MAX_VISUAL_GAP) {
          this._displayTime = targetT - Math.sign(jump) * MAX_VISUAL_GAP;
        }
        // Giữ nguyên vận tốc quán tính (_displayVel) để khi spam tua <10s / >10s hoặc đổi hướng đột ngột
        // các comment lướt theo đường cong non-linear liên tục không hề bị khựng hay reset!
        this._beginScrubWave(performance.now());
      } else {
        this._scrubActive = false;
        this._scrubHistory.length = 0;
        this._scrubDelays.clear();
        this._scrubMaxDelayMs = 0;
        this._displayTime = targetT;
        this._displayVel = 0;
      }
      this._lastVideoTime = targetT;
      this._heatmapPrevRatio = -1;
      this._mergeDeferred();
      this._wakeLoop();
    };
    video.addEventListener('seeking', this._onSeeking);

    this._tick = this._tick.bind(this);
    this.raf = 0;

    // Event-driven wake: cho phép vòng lặp rAF ngủ hoàn toàn (0% CPU) khi tạm dừng / tắt / tab ẩn / quảng cáo
    this._onWake = () => {
      if (!document.hidden) this._wakeLoop();
    };
    this._onLayerPointerDown = () => {
      this._wakeLoop();
    };
    this._wakeVideoEvts = ['play', 'playing', 'pause', 'seeked', 'ratechange', 'timeupdate'];
    for (const ev of this._wakeVideoEvts) {
      video.addEventListener(ev, this._onWake, { passive: true });
    }
    document.addEventListener('visibilitychange', this._onWake, { passive: true });
    this.layer.addEventListener('pointerdown', this._onLayerPointerDown, { capture: true, passive: true });
    this._adObserver = new MutationObserver(() => {
      if (!document.hidden) this._wakeLoop();
    });
    this._adObserver.observe(player, { attributes: true, attributeFilter: ['class'] });

    this.ro = new ResizeObserver(() => {
      this.measure(false);
      this._wakeLoop();
    });
    this.ro.observe(player);

    this.applySettings(settings);
    this._wakeLoop();
  }

  _wakeLoop() {
    if (this._destroyed) return;
    if (!this.raf) {
      this._lastTickTs = 0;
      this.raf = requestAnimationFrame(this._tick);
    }
  }

  applySettings(s, deferRelayout = false) {
    const prev = this.settings;
    this.settings = { ...s };
    this.layer.style.setProperty('--ytdm-opacity', String(s.opacity));
    this.layer.classList.toggle('ytdm-no-shadow', s.showShadow === false);
    this.layer.classList.toggle('ytdm-no-highlight', s.highlightComments === false);
    const dofOn = s.depthOfField !== false;
    const dofStrength = Math.max(0.5, Math.min(6, Number(s.dofBlur) || 2.2));
    this.layer.classList.toggle('ytdm-dof', dofOn);
    const heatmapTurnedOn = Boolean(prev && prev.showHeatmap === false && s.showHeatmap !== false);
    const pinTurnedOn = Boolean(prev && !prev.pinHeatmap && s.pinHeatmap);
    const dockTurnedOn = Boolean(prev && !prev.heatmapInControls && s.heatmapInControls);
    const colorsChanged = Boolean(
      prev && (
        prev.heatmapColorBase !== s.heatmapColorBase ||
        prev.heatmapColorTop1 !== s.heatmapColorTop1 ||
        prev.heatmapColorTop2 !== s.heatmapColorTop2 ||
        prev.heatmapColorTop3 !== s.heatmapColorTop3
      )
    );
    this._updateHeatmap(heatmapTurnedOn);
    if (colorsChanged) this._updateHeatmapGradients();
    if (this._heatmapWrap) {
      const isPinOn = Boolean(s.pinHeatmap);
      this._heatmapWrap.classList.toggle('is-pinned', isPinOn);
      this._syncHeatmapBounds();
      if (isPinOn) {
        this._heatmapWrap.classList.remove('is-peak-peek');
        if ((pinTurnedOn || dockTurnedOn || this._heatmapPendingSweep) && this._heatmapWrap.classList.contains('is-ready')) {
          this._playHeatmapSweep();
        }
      } else {
        if (this._heatmapSweepTimer) {
          clearTimeout(this._heatmapSweepTimer);
          this._heatmapSweepTimer = 0;
        }
        this._heatmapWrap.classList.remove('is-sweeping', 'is-docked');
      }
    }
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
    this._wakeLoop();
  }

  measure(force, skipRelayout = false) {
    const W = this.layer.clientWidth;
    const H = this.layer.clientHeight;
    if (!W || !H) return;
    this._syncHeatmapBounds();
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
    this._geomSig = `${font.toFixed(2)}|${nameSize.toFixed(2)}|${avatar.toFixed(2)}|${this.mediaH.toFixed(1)}|${s.showAvatar ? 1 : 0}|${s.showName ? 1 : 0}`;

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
      const prevLen = this.schedule.length;
      const known = new Set(this.schedule.map((x) => x.id));
      const accepted = list.filter((it) => known.has(it.id) || it.time > t + 0.5);
      this.fullSchedule = accepted.length === list.length ? null : list;
      this.schedule = accepted;
      // Nếu đợt tải nền mới chỉ chứa bình luận ở quá khứ (không thêm mục nào phía trước) → bỏ qua relayout O(N)!
      if (accepted.length === prevLen && this.layout.length > 0) {
        this._updateHeatmap();
        this._wakeLoop();
        return;
      }
    } else {
      this.schedule = list;
      this.fullSchedule = null;
    }
    this.relayout();
    this._updateHeatmap();
    this._wakeLoop();
  }

  _fmtHeatmapTime(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    return h > 0
      ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
      : `${m}:${String(r).padStart(2, '0')}`;
  }

  _syncHeatmapBounds() {
    const wrap = this._heatmapWrap;
    const barBox = this._heatmapBarBox;
    if (!wrap || !barBox || !this.player) return;
    const pr = this.player.getBoundingClientRect();
    const br = barBox.getBoundingClientRect();
    if (pr.width < 40 || br.width < 40) return;
    const leftPx = Math.max(0, br.left - pr.left);
    const barBottomPx = Math.max(32, pr.bottom - br.top - 2);
    wrap.style.setProperty('--ytdm-hm-left', `${leftPx.toFixed(1)}px`);
    wrap.style.setProperty('--ytdm-hm-width', `${br.width.toFixed(1)}px`);
    wrap.style.setProperty('--ytdm-hm-bar-bottom', `${barBottomPx.toFixed(1)}px`);

    // Tính chính xác khoảng trống giữa cụm nút trái và phải trong thanh điều khiển (tự bám theo khi sắp xếp bố cục!)
    const wantDock = Boolean(this.settings.pinHeatmap && this.settings.heatmapInControls);
    let canDock = false;
    if (wantDock) {
      const ctrlBar = this.player.querySelector('.ytp-chrome-controls');
      const leftGrp = ctrlBar && ctrlBar.querySelector('.ytp-left-controls');
      const rightGrp = ctrlBar && ctrlBar.querySelector('.ytp-right-controls');
      if (ctrlBar && leftGrp && rightGrp) {
        const cr = ctrlBar.getBoundingClientRect();
        let leftEnd = pr.left + 12;
        for (const ch of leftGrp.children) {
          const r = ch.getBoundingClientRect();
          if (r.width >= 6 && r.height >= 6 && r.right > leftEnd) leftEnd = r.right;
        }
        let rightStart = pr.right - 12;
        for (const ch of rightGrp.children) {
          const r = ch.getBoundingClientRect();
          if (r.width >= 6 && r.height >= 6 && r.left < rightStart) rightStart = r.left;
        }
        const pad = 14;
        const gapLeft = (leftEnd - pr.left) + pad;
        const gapWidth = (rightStart - leftEnd) - pad * 2;
        if (gapWidth >= 90 && cr.height >= 24) {
          const dockBottom = Math.max(8, pr.bottom - cr.bottom + Math.max(0, (cr.height - 28) * 0.5));
          wrap.style.setProperty('--ytdm-hm-dock-left', `${gapLeft.toFixed(1)}px`);
          wrap.style.setProperty('--ytdm-hm-dock-width', `${gapWidth.toFixed(1)}px`);
          wrap.style.setProperty('--ytdm-hm-dock-bottom', `${dockBottom.toFixed(1)}px`);
          canDock = true;
        }
      }
    }
    wrap.classList.toggle('is-docked', canDock);
  }

  /* Cập nhật dải màu gradient ngang cho vùng đỉnh Top 1 (vàng) / Top 2 (tím) / Top 3 (trắng) trên nền sóng xanh */
  _updateHeatmapGradients() {
    const strokeGrad = this._heatmapStrokeGrad;
    const fillGrad = this._heatmapFillGrad;
    if (!strokeGrad || !fillGrad) return;
    const NS = 'http://www.w3.org/2000/svg';
    const baseCol = this.settings.heatmapColorBase || '#78cfff';
    const baseStroke = baseCol;
    const baseFill = baseCol;
    const colors = [
      this.settings.heatmapColorTop1 || '#ffd23f',
      this.settings.heatmapColorTop2 || '#b86bff',
      this.settings.heatmapColorTop3 || '#ffffff',
    ];
    const peaks = Array.isArray(this._heatmapPeakRatios) ? this._heatmapPeakRatios : [];
    const items = [];
    for (let i = 0; i < Math.min(3, peaks.length); i++) {
      const p = Math.max(0.01, Math.min(0.99, peaks[i]));
      items.push({ pos: p, color: colors[i] });
    }
    items.sort((a, b) => a.pos - b.pos);

    const buildStops = (gradEl, baseCol) => {
      gradEl.textContent = '';
      const stops = [{ off: 0, col: baseCol }];
      const spread = 0.058;
      for (let i = 0; i < items.length; i++) {
        const { pos, color } = items[i];
        const prevEdge = i > 0 ? (items[i - 1].pos + pos) * 0.5 : 0;
        const nextEdge = i + 1 < items.length ? (pos + items[i + 1].pos) * 0.5 : 1;
        const leftOff = Math.max(prevEdge, pos - spread);
        const rightOff = Math.min(nextEdge, pos + spread);
        if (leftOff > stops[stops.length - 1].off + 0.002) {
          stops.push({ off: leftOff, col: baseCol });
        }
        stops.push({ off: pos, col: color });
        if (rightOff < nextEdge - 0.002 || i === items.length - 1) {
          stops.push({ off: rightOff, col: baseCol });
        }
      }
      if (stops[stops.length - 1].off < 1) {
        stops.push({ off: 1, col: baseCol });
      }
      for (const st of stops) {
        const el = document.createElementNS(NS, 'stop');
        el.setAttribute('offset', `${(st.off * 100).toFixed(2)}%`);
        el.setAttribute('stop-color', st.col);
        gradEl.appendChild(el);
      }
    };

    buildStops(strokeGrad, baseStroke);
    buildStops(fillGrad, baseFill);
  }

  _ensureHeatmapEl() {
    if (this._heatmapWrap && this._heatmapWrap.isConnected) {
      this._syncHeatmapBounds();
      return this._heatmapWrap;
    }
    const barBox = this.player && this.player.querySelector('.ytp-progress-bar-container');
    if (!barBox) return null;

    const NS = 'http://www.w3.org/2000/svg';
    const wrap = document.createElement('div');
    wrap.className = 'ytdm-heatmap-wrap' + (this.settings.pinHeatmap ? ' is-pinned' : '');
    wrap.setAttribute('aria-hidden', 'true');

    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'ytdm-heatmap-svg');
    svg.setAttribute('viewBox', '0 0 1000 32');
    svg.setAttribute('preserveAspectRatio', 'none');

    const defs = document.createElementNS(NS, 'defs');
    // Mặt nạ mờ dọc từ đỉnh xuống đáy cho phần tô nền sóng nhiệt
    const vMaskGrad = document.createElementNS(NS, 'linearGradient');
    vMaskGrad.setAttribute('id', 'ytdm-hm-vmask-grad');
    vMaskGrad.setAttribute('x1', '0');
    vMaskGrad.setAttribute('y1', '0');
    vMaskGrad.setAttribute('x2', '0');
    vMaskGrad.setAttribute('y2', '1');
    const vm1 = document.createElementNS(NS, 'stop');
    vm1.setAttribute('offset', '0%');
    vm1.setAttribute('stop-color', '#ffffff');
    vm1.setAttribute('stop-opacity', '0.62');
    const vm2 = document.createElementNS(NS, 'stop');
    vm2.setAttribute('offset', '58%');
    vm2.setAttribute('stop-color', '#ffffff');
    vm2.setAttribute('stop-opacity', '0.24');
    const vm3 = document.createElementNS(NS, 'stop');
    vm3.setAttribute('offset', '100%');
    vm3.setAttribute('stop-color', '#ffffff');
    vm3.setAttribute('stop-opacity', '0');
    vMaskGrad.append(vm1, vm2, vm3);

    const fillMask = document.createElementNS(NS, 'mask');
    fillMask.setAttribute('id', 'ytdm-hm-fill-mask');
    const maskRect = document.createElementNS(NS, 'rect');
    maskRect.setAttribute('x', '0');
    maskRect.setAttribute('y', '0');
    maskRect.setAttribute('width', '1000');
    maskRect.setAttribute('height', '32');
    maskRect.setAttribute('fill', 'url(#ytdm-hm-vmask-grad)');
    fillMask.appendChild(maskRect);

    // Gradient ngang tô màu riêng vùng đỉnh Top 1 (vàng) / Top 2 (tím) / Top 3 (trắng) trên nền xanh
    const fillGrad = document.createElementNS(NS, 'linearGradient');
    fillGrad.setAttribute('id', 'ytdm-hm-fill-grad');
    fillGrad.setAttribute('x1', '0');
    fillGrad.setAttribute('y1', '0');
    fillGrad.setAttribute('x2', '1');
    fillGrad.setAttribute('y2', '0');

    const strokeGrad = document.createElementNS(NS, 'linearGradient');
    strokeGrad.setAttribute('id', 'ytdm-hm-stroke-grad');
    strokeGrad.setAttribute('x1', '0');
    strokeGrad.setAttribute('y1', '0');
    strokeGrad.setAttribute('x2', '1');
    strokeGrad.setAttribute('y2', '0');

    // Gradient trực tiếp cho stroke vệt sáng nhớt (không dùng <mask> để drop-shadow tỏa mềm 100%, không bao giờ lộ đường cắt!)
    const hoverGrad = document.createElementNS(NS, 'linearGradient');
    hoverGrad.setAttribute('id', 'ytdm-hm-hover-grad');
    hoverGrad.setAttribute('gradientUnits', 'userSpaceOnUse');
    hoverGrad.setAttribute('x1', '0');
    hoverGrad.setAttribute('y1', '0');
    hoverGrad.setAttribute('x2', '1000');
    hoverGrad.setAttribute('y2', '0');
    const hoverStops = [];
    for (let i = 0; i < 5; i++) {
      const hs = document.createElementNS(NS, 'stop');
      hs.setAttribute('offset', '0%');
      hs.setAttribute('stop-color', '#ffffff');
      hs.setAttribute('stop-opacity', '0');
      hoverGrad.appendChild(hs);
      hoverStops.push(hs);
    }

    defs.append(vMaskGrad, fillMask, fillGrad, strokeGrad, hoverGrad);

    const baseGroup = document.createElementNS(NS, 'g');
    baseGroup.setAttribute('class', 'ytdm-heatmap-base-group');
    const fillPath = document.createElementNS(NS, 'path');
    fillPath.setAttribute('fill', 'url(#ytdm-hm-fill-grad)');
    fillPath.setAttribute('mask', 'url(#ytdm-hm-fill-mask)');
    const strokePath = document.createElementNS(NS, 'path');
    strokePath.setAttribute('fill', 'none');
    strokePath.setAttribute('stroke', 'url(#ytdm-hm-stroke-grad)');
    strokePath.setAttribute('stroke-width', '1.7');
    strokePath.setAttribute('vector-effect', 'non-scaling-stroke');
    baseGroup.append(fillPath, strokePath);

    const hoverGlowPath = document.createElementNS(NS, 'path');
    hoverGlowPath.setAttribute('class', 'ytdm-heatmap-hover-glow');
    hoverGlowPath.setAttribute('fill', 'none');
    hoverGlowPath.setAttribute('stroke', 'url(#ytdm-hm-hover-grad)');
    hoverGlowPath.setAttribute('stroke-width', '2.8');
    hoverGlowPath.setAttribute('stroke-linecap', 'round');
    hoverGlowPath.setAttribute('vector-effect', 'non-scaling-stroke');
    hoverGlowPath.style.display = 'none';
    svg.append(defs, baseGroup, hoverGlowPath);

    this._heatmapFillGrad = fillGrad;
    this._heatmapStrokeGrad = strokeGrad;
    this._heatmapHoverGlow = hoverGlowPath;
    this._heatmapHoverStops = hoverStops;
    this._hmHoverActive = false;
    this._hmHoverTarget = -1;
    this._hmHoverHead = -1;
    this._hmHoverTail = -1;
    this._hmHoverAlpha = 0;
    this._updateHeatmapGradients();

    // Theo dõi thay đổi bố cục thanh điều khiển (khi kéo sắp xếp nút ở KiraGlass) để sóng nhiệt luôn nằm đúng chỗ trống!
    const ctrlBar = this.player.querySelector('.ytp-chrome-controls');
    if (ctrlBar && !this._hmControlsObs) {
      this._hmControlsObs = new MutationObserver(() => {
        if (this.settings.pinHeatmap && this.settings.heatmapInControls) {
          this._syncHeatmapBounds();
        }
      });
      this._hmControlsObs.observe(ctrlBar, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class'] });
    }

    const tip = document.createElement('div');
    tip.className = 'ytdm-heatmap-tip';
    const tipMeta = document.createElement('span');
    tipMeta.className = 'ytdm-heatmap-tip-meta';
    const tipQuote = document.createElement('span');
    tipQuote.className = 'ytdm-heatmap-tip-quote';
    tip.append(tipMeta, tipQuote);

    const spark = document.createElement('div');
    spark.className = 'ytdm-heatmap-spark';
    spark.setAttribute('aria-hidden', 'true');

    const dot = document.createElement('div');
    dot.className = 'ytdm-heatmap-dot';
    dot.setAttribute('aria-hidden', 'true');

    wrap.append(svg, spark, dot);
    // Gắn trực tiếp vào #movie_player (thay vì .ytp-progress-bar-container) để khi KHÔNG cài KiraGlass
    // và thanh điều khiển YouTube tự ẩn (.ytp-autohide), sóng nhiệt vẫn nổi gọn sát mép dưới video!
    this.player.appendChild(wrap);

    this._heatmapWrap = wrap;
    this._heatmapFill = fillPath;
    this._heatmapStroke = strokePath;
    this._heatmapSpark = spark;
    this._heatmapDot = dot;
    this._lastHeatmapDotRatio = -1;
    this._heatmapTip = tip;
    this._heatmapTipMeta = tipMeta;
    this._heatmapTipQuote = tipQuote;
    this._heatmapBarBox = barBox;
    this._syncHeatmapBounds();

    this._onHeatmapEnter = () => {
      this._syncHeatmapBounds();
      wrap.classList.add('is-hovering');
      this._lastHeatmapDotRatio = -1;
      this._updateHeatmapDot(this.video ? (this.video.currentTime || 0) : 0);
      if (this._heatmapPendingSweep && wrap.classList.contains('is-ready')) {
        this._playHeatmapSweep();
      }
    };
    this._onHeatmapMove = (e) => {
      const bins = this._heatmapBins;
      if (!bins || !bins.length || !wrap.classList.contains('is-ready')) {
        tip.classList.remove('show');
        return;
      }
      if (this._heatmapPendingSweep) this._playHeatmapSweep();
      const r = barBox.getBoundingClientRect();
      if (r.width < 20) return;
      const frac = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
      // Cập nhật mục tiêu cho dải sáng trắng loang nhớt dọc đường sóng nhiệt
      this._hmHoverTarget = frac;
      if (!this._hmHoverActive || this._hmHoverHead < 0) {
        this._hmHoverHead = frac;
        this._hmHoverTail = frac;
      }
      this._hmHoverActive = true;
      this._wakeLoop();
      const idx = Math.min(bins.length - 1, Math.floor(frac * bins.length));
      // Tìm ô nổi bật nhất trong phạm vi ±1 quanh con trỏ để dễ bắt trúng đỉnh sóng
      let best = bins[idx];
      for (const off of [-1, 1]) {
        const nb = bins[idx + off];
        if (nb && nb.count > (best ? best.count : 0)) best = nb;
      }
      if (!best || best.count < 1 || best.norm < 0.16) {
        if (!this._heatmapPeakTipTimer) tip.classList.remove('show');
        return;
      }
      if (this._heatmapPeakTipTimer) {
        clearTimeout(this._heatmapPeakTipTimer);
        this._heatmapPeakTipTimer = 0;
      }
      this._showHeatmapTipForBin(best, '');
    };
    this._onHeatmapLeave = () => {
      wrap.classList.remove('is-hovering');
      tip.classList.remove('show');
      this._hmHoverActive = false;
      this._wakeLoop();
    };
    barBox.addEventListener('pointerenter', this._onHeatmapEnter, { passive: true });
    barBox.addEventListener('pointermove', this._onHeatmapMove, { passive: true });
    barBox.addEventListener('pointerleave', this._onHeatmapLeave, { passive: true });
    return wrap;
  }

  _playHeatmapSweep() {
    const wrap = this._heatmapWrap;
    if (!wrap) return;
    this._heatmapPendingSweep = false;
    if (this._heatmapSweepTimer) {
      clearTimeout(this._heatmapSweepTimer);
      this._heatmapSweepTimer = 0;
    }
    wrap.classList.remove('is-sweeping');
    void wrap.offsetWidth;
    wrap.classList.add('is-sweeping');
    this._hmSweepStartMs = performance.now();
    this._wakeLoop();
    this._heatmapSweepTimer = setTimeout(() => {
      this._heatmapSweepTimer = 0;
      if (this._heatmapWrap) this._heatmapWrap.classList.remove('is-sweeping');
    }, 1050);
  }

  markHeatmapScanComplete() {
    const firstReveal = !this._heatmapScanDone;
    this._heatmapScanDone = true;
    this._updateHeatmap(firstReveal);
  }

  _applyHeatmapSvgPath(ys) {
    if (!ys || !ys.length || !this._heatmapStroke || !this._heatmapFill) return;
    const BINS = ys.length;
    const x0Init = (0.5 / BINS) * 1000;
    let dStroke = `M 0,32 L ${x0Init.toFixed(1)},${ys[0].toFixed(1)}`;
    for (let i = 1; i < BINS; i++) {
      const x0 = ((i - 0.5) / BINS) * 1000;
      const y0 = ys[i - 1];
      const x1 = ((i + 0.5) / BINS) * 1000;
      const y1 = ys[i];
      const mx = ((x0 + x1) * 0.5).toFixed(1);
      const my = ((y0 + y1) * 0.5).toFixed(1);
      dStroke += ` Q ${x0.toFixed(1)},${y0.toFixed(1)} ${mx},${my}`;
    }
    const lastX = ((BINS - 0.5) / BINS) * 1000;
    dStroke += ` L ${lastX.toFixed(1)},${ys[BINS - 1].toFixed(1)} L 1000,32`;
    this._heatmapStroke.setAttribute('d', dStroke);
    this._heatmapFill.setAttribute('d', dStroke + ' Z');
    if (this._heatmapHoverGlow) this._heatmapHoverGlow.setAttribute('d', dStroke);
  }

  /* Hiệu ứng phát sáng trắng dọc đường sóng bám theo điểm hover timeline, chấm trượt khi tua, hoặc tia sáng trượt mở đầu */
  _stepHeatmapHoverGlow(dt) {
    const glow = this._heatmapHoverGlow;
    const stops = this._heatmapHoverStops;
    if (!glow || !stops || stops.length < 5) return false;

    // Ưu tiên 1: Animation trượt sáng mở đầu dọc chính đường cong sóng nhiệt với độ glow cao + đầu shine to rực rỡ!
    const sparkEl = this._heatmapSpark;
    if (this._hmSweepStartMs > 0) {
      const elapsed = (performance.now() - this._hmSweepStartMs) / 1000;
      if (elapsed >= 1.04) {
        this._hmSweepStartMs = 0;
        glow.classList.remove('is-sweep-glow');
        if (sparkEl && sparkEl.style.display !== 'none') sparkEl.style.display = 'none';
      } else {
        // Đường cong tốc độ khớp sát với cubic-bezier(0.38, 0, 0.08, 1) của clip-path mở đầu
        const u = Math.max(0, Math.min(1, elapsed));
        const p = 1 - Math.pow(1 - u, 3.05);
        const head = p;
        const tail = Math.max(0, p - 0.18);
        const a = u < 0.08 ? (u / 0.08) : (elapsed > 0.78 ? Math.max(0, (1.04 - elapsed) / 0.26) : 1);
        if (glow.style.display === 'none') glow.style.display = '';
        glow.classList.add('is-sweep-glow');
        const clamp01 = (v) => Math.max(0, Math.min(1, v));
        stops[0].setAttribute('offset', `${(clamp01(tail - 0.05) * 100).toFixed(2)}%`);
        stops[0].setAttribute('stop-opacity', '0');
        stops[1].setAttribute('offset', `${(clamp01(tail) * 100).toFixed(2)}%`);
        stops[1].setAttribute('stop-opacity', (0.45 * a).toFixed(3));
        stops[2].setAttribute('offset', `${(clamp01((tail + head) * 0.5) * 100).toFixed(2)}%`);
        stops[2].setAttribute('stop-opacity', (0.85 * a).toFixed(3));
        stops[3].setAttribute('offset', `${(clamp01(head) * 100).toFixed(2)}%`);
        stops[3].setAttribute('stop-opacity', a.toFixed(3));
        stops[4].setAttribute('offset', `${(clamp01(head + 0.018) * 100).toFixed(2)}%`);
        stops[4].setAttribute('stop-opacity', '0');

        // Đặt điểm đầu shine to rực rỡ bám khít đúng tọa độ (head, yCurve(head)) trên đường sóng!
        if (sparkEl && this._heatmapCurveYs && this._heatmapCurveYs.length) {
          const ys = this._heatmapCurveYs;
          const n = ys.length;
          const pos = head * n;
          let ySvg = 31;
          if (pos <= 0.5) {
            ySvg = 32 + (ys[0] - 32) * Math.max(0, pos / 0.5);
          } else if (pos >= n - 0.5) {
            ySvg = ys[n - 1] + (32 - ys[n - 1]) * Math.min(1, (pos - (n - 0.5)) / 0.5);
          } else if (pos < 1) {
            const midY = (ys[0] + ys[1]) * 0.5;
            ySvg = ys[0] + (midY - ys[0]) * ((pos - 0.5) / 0.5);
          } else if (pos >= n - 1) {
            const midY = (ys[n - 2] + ys[n - 1]) * 0.5;
            ySvg = midY + (ys[n - 1] - midY) * (pos - (n - 1));
          } else {
            const idx = Math.max(1, Math.min(n - 2, Math.floor(pos)));
            const t = pos - idx;
            const y0 = (ys[idx - 1] + ys[idx]) * 0.5;
            const y1 = ys[idx];
            const y2 = (ys[idx] + ys[idx + 1]) * 0.5;
            const inv = 1 - t;
            ySvg = inv * inv * y0 + 2 * inv * t * y1 + t * t * y2;
          }
          const sc = (0.75 + Math.sin(u * Math.PI) * 0.65).toFixed(3);
          if (sparkEl.style.display !== 'block') sparkEl.style.display = 'block';
          sparkEl.style.left = `${(head * 100).toFixed(2)}%`;
          sparkEl.style.top = `${((ySvg / 32) * 100).toFixed(2)}%`;
          sparkEl.style.opacity = a.toFixed(3);
          sparkEl.style.transform = `translate(-50%, -50%) scale(${sc})`;
        }
        return true;
      }
    }
    glow.classList.remove('is-sweep-glow');
    if (sparkEl && sparkEl.style.display !== 'none') sparkEl.style.display = 'none';

    const activeNow = Boolean(this._hmHoverActive || this._hmSeekGlow);
    const targetAlpha = activeNow ? 1 : 0;
    const alphaRate = activeNow ? 18 : 3.8;
    this._hmHoverAlpha += (targetAlpha - this._hmHoverAlpha) * (1 - Math.exp(-dt * alphaRate));

    if (!activeNow && this._hmHoverAlpha < 0.008) {
      this._hmHoverAlpha = 0;
      this._hmHoverHead = -1;
      this._hmHoverTail = -1;
      if (glow.style.display !== 'none') glow.style.display = 'none';
      return false;
    }

    const activeTarget = this._hmHoverActive ? this._hmHoverTarget : this._hmSeekGlowTarget;
    if (activeTarget >= 0) {
      if (this._hmHoverHead < 0) {
        this._hmHoverHead = activeTarget;
        this._hmHoverTail = activeTarget;
      } else {
        // Đầu sáng bám nhanh theo con trỏ / chấm trượt, đuôi nhớt kéo trễ theo sau rồi tan dần!
        const headRate = this._hmHoverActive ? 26 : 32;
        this._hmHoverHead += (activeTarget - this._hmHoverHead) * (1 - Math.exp(-dt * headRate));
        this._hmHoverTail += (this._hmHoverHead - this._hmHoverTail) * (1 - Math.exp(-dt * 4.2));
      }
    }

    if (glow.style.display === 'none') glow.style.display = '';
    const head = Math.max(0, Math.min(1, this._hmHoverHead));
    const tail = Math.max(0, Math.min(1, this._hmHoverTail));
    const a = Math.max(0, Math.min(1, this._hmHoverAlpha));
    const padHead = 0.026;
    const padTail = 0.042;
    const clamp01 = (v) => Math.max(0, Math.min(1, v));

    if (head >= tail) {
      const s0 = clamp01(tail - padTail);
      const s1 = clamp01(tail);
      const s2 = clamp01((tail + head) * 0.5);
      const s3 = clamp01(head);
      const s4 = clamp01(head + padHead);
      stops[0].setAttribute('offset', `${(s0 * 100).toFixed(2)}%`);
      stops[0].setAttribute('stop-opacity', '0');
      stops[1].setAttribute('offset', `${(s1 * 100).toFixed(2)}%`);
      stops[1].setAttribute('stop-opacity', (0.38 * a).toFixed(3));
      stops[2].setAttribute('offset', `${(s2 * 100).toFixed(2)}%`);
      stops[2].setAttribute('stop-opacity', (0.76 * a).toFixed(3));
      stops[3].setAttribute('offset', `${(s3 * 100).toFixed(2)}%`);
      stops[3].setAttribute('stop-opacity', a.toFixed(3));
      stops[4].setAttribute('offset', `${(s4 * 100).toFixed(2)}%`);
      stops[4].setAttribute('stop-opacity', '0');
    } else {
      const s0 = clamp01(head - padHead);
      const s1 = clamp01(head);
      const s2 = clamp01((tail + head) * 0.5);
      const s3 = clamp01(tail);
      const s4 = clamp01(tail + padTail);
      stops[0].setAttribute('offset', `${(s0 * 100).toFixed(2)}%`);
      stops[0].setAttribute('stop-opacity', '0');
      stops[1].setAttribute('offset', `${(s1 * 100).toFixed(2)}%`);
      stops[1].setAttribute('stop-opacity', a.toFixed(3));
      stops[2].setAttribute('offset', `${(s2 * 100).toFixed(2)}%`);
      stops[2].setAttribute('stop-opacity', (0.76 * a).toFixed(3));
      stops[3].setAttribute('offset', `${(s3 * 100).toFixed(2)}%`);
      stops[3].setAttribute('stop-opacity', (0.38 * a).toFixed(3));
      stops[4].setAttribute('offset', `${(s4 * 100).toFixed(2)}%`);
      stops[4].setAttribute('stop-opacity', '0');
    }
    return true;
  }

  _stepHeatmapMorph(dt) {
    if (!this._heatmapMorphing || !this._heatmapCurveYs || !this._heatmapTargetYs) return;
    const cur = this._heatmapCurveYs;
    const target = this._heatmapTargetYs;
    if (cur.length !== target.length) {
      this._heatmapMorphing = false;
      return;
    }
    const alpha = 1 - Math.exp(-7.5 * Math.min(0.05, Math.max(0.001, dt)));
    let maxDiff = 0;
    for (let i = 0; i < cur.length; i++) {
      const diff = target[i] - cur[i];
      const ad = Math.abs(diff);
      if (ad > maxDiff) maxDiff = ad;
      cur[i] += diff * alpha;
    }
    if (maxDiff < 0.04) {
      for (let i = 0; i < cur.length; i++) cur[i] = target[i];
      this._heatmapMorphing = false;
      this._heatmapTargetYs = null;
    }
    this._applyHeatmapSvgPath(cur);
    this._lastHeatmapDotRatio = -1;
  }

  _updateHeatmap(justCompleted = false) {
    const dur = this.video && Number.isFinite(this.video.duration) && this.video.duration > 0
      ? this.video.duration
      : 0;
    const src = this.fullSchedule || this.schedule || [];
    const want = Boolean(this.settings.enabled && this.settings.showHeatmap !== false && dur > 5);
    if (!want || !this._heatmapScanDone) {
      this._heatmapBins = null;
      this._heatmapPeakRatios = [];
      if (this._heatmapWrap) {
        this._heatmapWrap.classList.remove('is-ready', 'is-sweeping');
        if (this._heatmapTip) this._heatmapTip.classList.remove('show');
      }
      return;
    }

    const wrap = this._ensureHeatmapEl();
    if (!wrap) return;

    const BINS = 80;
    const counts = new Float32Array(BINS);
    const bestQuote = new Array(BINS).fill('');
    const bestLikes = new Float32Array(BINS).fill(-1);
    const bestTime = new Float32Array(BINS);
    let timedTotal = 0;

    for (let i = 0; i < src.length; i++) {
      const it = src[i];
      if (!it || !it.timed || !Number.isFinite(it.time)) continue;
      const bi = Math.max(0, Math.min(BINS - 1, Math.floor((it.time / dur) * BINS)));
      counts[bi] += 1;
      timedTotal += 1;
      const lk = Number(it.likes) || 0;
      if (lk > bestLikes[bi] || !bestQuote[bi]) {
        bestLikes[bi] = lk;
        bestQuote[bi] = (it.translatedText || it.text || '').replace(/\s+/g, ' ').trim();
        bestTime[bi] = it.time;
      }
    }

    // Video có dưới 10 bình luận hoặc không có bình luận dấu mốc thời gian nào → tắt hoàn toàn sóng nhiệt!
    if (src.length < 10 || timedTotal < 1) {
      this._heatmapBins = null;
      this._heatmapPeakRatios = [];
      this._heatmapCurveYs = null;
      this._heatmapTargetYs = null;
      this._heatmapMorphing = false;
      this._heatmapPendingSweep = false;
      wrap.classList.remove('is-ready', 'is-sweeping', 'is-peak-peek');
      if (this._heatmapTip) this._heatmapTip.classList.remove('show');
      return;
    }

    // Làm mượt 3-tap Gaussian [0.22, 0.56, 0.22] để sóng nhiệt mềm mại tự nhiên
    const smooth = new Float32Array(BINS);
    let maxV = 0;
    for (let i = 0; i < BINS; i++) {
      const prev = i > 0 ? counts[i - 1] : 0;
      const next = i < BINS - 1 ? counts[i + 1] : 0;
      const v = prev * 0.22 + counts[i] * 0.56 + next * 0.22;
      smooth[i] = v;
      if (v > maxV) maxV = v;
    }
    if (maxV <= 0) {
      wrap.classList.remove('is-ready', 'is-sweeping');
      return;
    }

    const pts = [];
    const binMeta = new Array(BINS);
    const curveYs = new Float32Array(BINS);
    for (let i = 0; i < BINS; i++) {
      const norm = Math.pow(smooth[i] / maxV, 0.78);
      const x = ((i + 0.5) / BINS) * 1000;
      const y = 31 - norm * 27;
      pts.push([x, y]);
      curveYs[i] = y;
      binMeta[i] = {
        count: Math.round(counts[i]),
        norm,
        peakTime: bestTime[i] || ((i + 0.5) / BINS) * dur,
        topQuote: bestQuote[i] || '',
      };
    }
    this._heatmapBins = binMeta;
    const canMorphLive = Boolean(
      !justCompleted &&
      this._heatmapCurveYs &&
      this._heatmapCurveYs.length === BINS &&
      wrap.classList.contains('is-ready')
    );
    if (canMorphLive) {
      this._heatmapTargetYs = curveYs;
      this._heatmapMorphing = true;
    } else {
      this._heatmapCurveYs = curveYs;
      this._heatmapTargetYs = null;
      this._heatmapMorphing = false;
      this._lastHeatmapDotRatio = -1;
      this._heatmapPrevRatio = -1;
    }

    // Xác định Top 3 đỉnh cao trào lớn nhất của sóng nhiệt (Top 1 - 2 - 3, mỗi đỉnh cách nhau ≥ 5 ô & cao > 22% đỉnh tối đa)
    const localMax = [];
    const minPeakVal = maxV * 0.22;
    for (let i = 0; i < BINS; i++) {
      const v = smooth[i];
      if (v <= minPeakVal) continue;
      const prev = i > 0 ? smooth[i - 1] : -1;
      const next = i < BINS - 1 ? smooth[i + 1] : -1;
      if (v >= prev && v >= next && (v > prev || v > next)) {
        localMax.push(i);
      }
    }
    localMax.sort((a, b) => smooth[b] - smooth[a]);
    const peakIndices = [];
    for (let k = 0; k < localMax.length && peakIndices.length < 3; k++) {
      const idx = localMax[k];
      if (peakIndices.every((pIdx) => Math.abs(pIdx - idx) >= 5)) {
        peakIndices.push(idx);
      }
    }
    if (!peakIndices.length) {
      let bestIdx = 0;
      for (let i = 1; i < BINS; i++) {
        if (smooth[i] > smooth[bestIdx]) bestIdx = i;
      }
      peakIndices.push(bestIdx);
    }
    // Tính tọa độ đỉnh hình học CHÍNH XÁC trên đường cong quadratic midpoint spline:
    // Đoạn cong quanh ô idx chạy x từ idx/BINS → (idx+1)/BINS với điểm đầu (y[idx-1]+y[idx])/2,
    // điểm điều khiển y[idx], điểm cuối (y[idx]+y[idx+1])/2. Cực trị hình học nằm đúng tại u* = dL / (dL + dR).
    this._heatmapPeakRatios = peakIndices.map((idx) => {
      if (idx <= 0 || idx >= BINS - 1) return (idx + 0.5) / BINS;
      const dL = Math.max(0, curveYs[idx - 1] - curveYs[idx]);
      const dR = Math.max(0, curveYs[idx + 1] - curveYs[idx]);
      const denom = dL + dR;
      const uStar = denom > 1e-6 ? Math.max(0, Math.min(1, dL / denom)) : 0.5;
      return (idx + uStar) / BINS;
    });
    if (typeof ytdmSound !== 'undefined' && this.settings.soundEffects !== false) {
      ytdmSound.warmUp();
    }

    if (!canMorphLive) {
      this._applyHeatmapSvgPath(curveYs);
    }
    this._updateHeatmapGradients();
    this._syncHeatmapBounds();
    wrap.classList.toggle('is-pinned', Boolean(this.settings.pinHeatmap));
    wrap.classList.add('is-ready');
    this._updateHeatmapDot(this.video ? (this.video.currentTime || 0) : 0);
    if (justCompleted) {
      const isPinnedHm = Boolean(this.settings.pinHeatmap);
      if (isPinnedHm || wrap.classList.contains('is-hovering') || (this._heatmapBarBox && this._heatmapBarBox.matches(':hover'))) {
        this._playHeatmapSweep();
      } else {
        this._heatmapPendingSweep = true;
      }
    }
  }

  /* Hiển thị dòng chữ trích dẫn bình luận gọn dưới mép phải video (dùng chung cho cả hover timeline lẫn khi chạm đỉnh Top 1-2-3!) */
  _showHeatmapTipForBin(best, accentColor = '') {
    const tip = this._heatmapTip;
    const tipMeta = this._heatmapTipMeta;
    const tipQuote = this._heatmapTipQuote;
    if (!tip || !tipMeta || !tipQuote || !best) return;
    const nextMeta = this._tr('heatmapPeak', {
      time: this._fmtHeatmapTime(best.peakTime),
      n: String(best.count),
    });
    const q = best.topQuote || '';
    const nextQuote = q ? `“${q.length > 38 ? q.slice(0, 37) + '…' : q}”` : '';
    const changedText = (tipMeta.textContent !== nextMeta || tipQuote.textContent !== nextQuote);
    if (changedText) {
      tipMeta.textContent = nextMeta;
      tipQuote.textContent = nextQuote;
    }
    tipMeta.style.color = accentColor || '';

    const isFs = Boolean(document.fullscreenElement);
    const above = !isFs
      ? (document.querySelector('ytd-watch-metadata #above-the-fold')
        || document.querySelector('#above-the-fold')
        || document.querySelector('ytd-watch-metadata'))
      : null;
    const host = above || this.player;
    const inPlayer = !above;
    if (above && getComputedStyle(above).position === 'static') {
      above.style.position = 'relative';
    }
    if (tip.parentElement !== host) {
      host.appendChild(tip);
    }
    tip.classList.toggle('ytdm-heatmap-tip-in-player', inPlayer);

    const toastNode = host.querySelector(':scope > .ytdm-toast');
    const toastVisible = Boolean(toastNode && toastNode.classList.contains('show'));
    if (toastVisible) {
      const tw = toastNode.getBoundingClientRect().width || 0;
      const baseRight = inPlayer ? 20 : 2;
      tip.style.right = `${Math.round(baseRight + tw + 16)}px`;
      tip.classList.toggle('is-space-flight', toastNode.classList.contains('is-space-flight'));
      tip.classList.toggle('is-hyper-mid', toastNode.classList.contains('is-hyper-mid'));
      tip.classList.toggle('is-hyper-max', toastNode.classList.contains('is-hyper-max'));
      const sh = toastNode.style.getPropertyValue('--ytdm-shake');
      if (sh) tip.style.setProperty('--ytdm-shake', sh);
    } else {
      tip.style.right = inPlayer ? '20px' : '2px';
      tip.classList.remove('is-space-flight', 'is-hyper-mid', 'is-hyper-max');
    }
    if (changedText && tip.classList.contains('show') && !tip.classList.contains('is-space-flight')) {
      tip.classList.remove('is-tip-swap');
      void tip.offsetWidth;
      tip.classList.add('is-tip-swap');
    }
    tip.classList.add('show');
  }

  _triggerHeatmapPeakFlare(peakRank = 0, peakRatio = -1) {
    const dot = this._heatmapDot;
    if (dot) {
      dot.classList.remove('is-peak-flare');
      void dot.offsetWidth;
      dot.classList.add('is-peak-flare');
      if (this._heatmapFlareTimer) clearTimeout(this._heatmapFlareTimer);
      this._heatmapFlareTimer = setTimeout(() => {
        this._heatmapFlareTimer = 0;
        if (this._heatmapDot) this._heatmapDot.classList.remove('is-peak-flare');
      }, 1500);
    }
    if (this.settings.soundEffects !== false && typeof ytdmSound !== 'undefined') {
      ytdmSound.playHeatmapPeak();
    }
    // Tự động hiển thị bình luận nổi bật của đỉnh Top 1-2-3 ngay dưới mép phải video khi chấm loé sáng!
    const bins = this._heatmapBins;
    if (bins && bins.length && peakRatio >= 0 && !this._hmHoverActive) {
      const idx = Math.max(0, Math.min(bins.length - 1, Math.floor(peakRatio * bins.length)));
      let best = bins[idx];
      for (const off of [-1, 1]) {
        const nb = bins[idx + off];
        if (nb && nb.count > (best ? best.count : 0)) best = nb;
      }
      if (best && best.count > 0) {
        const peakCols = [
          this.settings.heatmapColorTop1 || '#ffd23f',
          this.settings.heatmapColorTop2 || '#b86bff',
          this.settings.heatmapColorTop3 || '#ffffff',
        ];
        this._showHeatmapTipForBin(best, peakCols[peakRank] || '');
        if (this._heatmapPeakTipTimer) clearTimeout(this._heatmapPeakTipTimer);
        this._heatmapPeakTipTimer = setTimeout(() => {
          this._heatmapPeakTipTimer = 0;
          if (!this._hmHoverActive && this._heatmapTip) {
            this._heatmapTip.classList.remove('show');
          }
        }, 3000);
      }
    }
  }

  _updateHeatmapDot(curTime, dt = 0.016) {
    const dot = this._heatmapDot;
    const ys = this._heatmapCurveYs;
    if (!dot || !ys || !ys.length || !this._heatmapWrap || !this._heatmapWrap.classList.contains('is-ready')) return false;
    const dur = this.video && Number.isFinite(this.video.duration) && this.video.duration > 0 ? this.video.duration : 0;
    if (!dur) return false;
    const ratio = Math.max(0, Math.min(1, (curTime || 0) / dur));

    // Khi tắt luôn hiển thị sóng nhiệt (pinHeatmap = false):
    // Tự động hiện trước 5 giây khi sắp chạm bất kỳ đỉnh Top 1-2-3 nào, loé sáng tại đỉnh, rồi 3 giây sau tự ẩn lại!
    const peaks = this._heatmapPeakRatios;
    const isPinnedHm = Boolean(this.settings.pinHeatmap);
    const isPlayingNow = Boolean(this.video && !this.video.paused && !this.video.ended);
    let shouldPeek = false;
    if (!isPinnedHm && peaks && peaks.length && isPlayingNow) {
      for (let i = 0; i < peaks.length; i++) {
        const deltaSec = (curTime || 0) - peaks[i] * dur;
        if (deltaSec >= -5.0 && deltaSec <= 3.0) {
          shouldPeek = true;
          break;
        }
      }
    }
    const wasPeek = this._heatmapWrap.classList.contains('is-peak-peek');
    if (shouldPeek !== wasPeek) {
      if (shouldPeek) this._syncHeatmapBounds();
      this._heatmapWrap.classList.toggle('is-peak-peek', shouldPeek);
      if (shouldPeek && this._heatmapPendingSweep) {
        this._playHeatmapSweep();
      }
    }

    // Khi video đang phát và chấm trượt đi qua đúng đỉnh cao nhất của sóng nhiệt → phát âm thanh + loé sáng căng rồi dịu dần!
    const prevRatio = this._heatmapPrevRatio ?? -1;
    if (
      peaks && peaks.length &&
      isPlayingNow &&
      prevRatio >= 0 && ratio > prevRatio && (ratio - prevRatio) < 0.035
    ) {
      const nowMs = performance.now();
      if (nowMs - (this._heatmapLastPeakMs || 0) > 1200) {
        for (let i = 0; i < peaks.length; i++) {
          if (prevRatio < peaks[i] && ratio >= peaks[i]) {
            this._heatmapLastPeakMs = nowMs;
            this._triggerHeatmapPeakFlare(i, peaks[i]);
            break;
          }
        }
      }
    }
    this._heatmapPrevRatio = ratio;

    // Không tốn Layout + Paint cập nhật vị trí chấm trắng khi sóng nhiệt đang ẩn hoàn toàn!
    const isHeatmapVisible = isPinnedHm || shouldPeek || this._heatmapWrap.classList.contains('is-hovering');
    if (!isHeatmapVisible) {
      this._lastHeatmapDotRatio = -1;
      this._hmDotVisualRatio = ratio;
      this._hmSeekGlow = false;
      return false;
    }

    // Khi tua bằng phím / nút giữa / bấm thanh timeline đỏ:
    // Chấm trắng trượt mượt dọc theo đường cong sóng nhiệt kèm dải sáng trắng vết nhớt trễ!
    if (this._hmDotVisualRatio == null || this._hmDotVisualRatio < 0) {
      this._hmDotVisualRatio = ratio;
    }
    const diffRatio = ratio - this._hmDotVisualRatio;
    let isGliding = false;
    if (Math.abs(diffRatio) > 0.008) {
      if (!this._hmSeekGlow && !this._hmHoverActive) {
        this._hmHoverHead = this._hmDotVisualRatio;
        this._hmHoverTail = this._hmDotVisualRatio;
      }
      this._hmSeekGlow = true;
    }
    if (this._hmSeekGlow) {
      this._hmDotVisualRatio += diffRatio * (1 - Math.exp(-Math.min(0.05, dt || 0.016) * 12.5));
      this._hmSeekGlowTarget = this._hmDotVisualRatio;
      if (Math.abs(ratio - this._hmDotVisualRatio) < 0.0012) {
        this._hmDotVisualRatio = ratio;
        this._hmSeekGlowTarget = ratio;
        this._hmSeekGlow = false;
      } else {
        isGliding = true;
      }
    } else {
      this._hmDotVisualRatio = ratio;
    }

    const drawRatio = Math.max(0, Math.min(1, this._hmDotVisualRatio));
    if (!isGliding && Math.abs(drawRatio - (this._lastHeatmapDotRatio ?? -1)) < 0.0008) return false;
    this._lastHeatmapDotRatio = drawRatio;

    // Tính chiều cao Y khớp chính xác 100% với đường cong quadratic midpoint spline của SVG
    // (để chấm trắng bám khít mặt sóng và đạt điểm cao nhất đúng ngay tại _heatmapPeakRatios)
    const n = ys.length;
    const pos = drawRatio * n;
    let ySvg;
    if (pos <= 0.5) {
      const frac = Math.max(0, pos / 0.5);
      ySvg = 32 + (ys[0] - 32) * frac;
    } else if (pos >= n - 0.5) {
      const frac = Math.min(1, (pos - (n - 0.5)) / 0.5);
      ySvg = ys[n - 1] + (32 - ys[n - 1]) * frac;
    } else if (pos < 1) {
      // Đoạn nối thẳng pts[0] → midpoint(0, 1) từ x = 0.5 → 1.0
      const frac = (pos - 0.5) / 0.5;
      const midY = (ys[0] + ys[1]) * 0.5;
      ySvg = ys[0] + (midY - ys[0]) * frac;
    } else if (pos >= n - 1) {
      // Đoạn nối thẳng midpoint(n-2, n-1) → pts[n-1] từ x = n-1 → n-0.5
      const frac = (pos - (n - 1)) / 0.5;
      const midY = (ys[n - 2] + ys[n - 1]) * 0.5;
      ySvg = midY + (ys[n - 1] - midY) * frac;
    } else {
      const idx = Math.max(1, Math.min(n - 2, Math.floor(pos)));
      const u = pos - idx;
      const y0 = (ys[idx - 1] + ys[idx]) * 0.5;
      const y1 = ys[idx];
      const y2 = (ys[idx] + ys[idx + 1]) * 0.5;
      const inv = 1 - u;
      ySvg = inv * inv * y0 + 2 * inv * u * y1 + u * u * y2;
    }
    const topPct = (ySvg / 32) * 100;
    dot.style.left = (drawRatio * 100).toFixed(3) + '%';
    dot.style.top = topPct.toFixed(2) + '%';
    return isGliding;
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
    const sig = this._geomSig || '';
    if (it._geomCache && it._geomCacheSig === sig) return it._geomCache;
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
    const res = { w: Math.max(tw, hw, mw) + f * 0.25, h, mw, mh };
    it._geomCache = res;
    it._geomCacheSig = sig;
    return res;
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
    this._forceTickOnce = true;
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
    this._wakeLoop();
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
        img.draggable = false;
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

    const flyingText = (it.translatedText ? it.translatedText.replace(/\s+/g, ' ').trim() : '') || it.text;
    if (flyingText) {
      const text = document.createElement('div');
      text.className = 'ytdm-text';
      if (rec.mine && rec.intro) {
        // Tách từng ký tự để bay lơ lửng phát sáng từng chữ cái (n / i / c / e)
        for (const ch of Array.from(flyingText)) {
          const sp = document.createElement('span');
          sp.className = 'ytdm-char';
          sp.textContent = ch === ' ' ? '\u00A0' : ch;
          text.appendChild(sp);
        }
      } else {
        text.textContent = flyingText;
      }
      target.appendChild(text);
    }

    if (it.image && rec.g) {
      const img = document.createElement('img');
      img.className = 'ytdm-media';
      img.draggable = false;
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
    repBtn.setAttribute('data-yt-lg-pill', '1');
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
    replyBtn.setAttribute('data-yt-lg-pill', '1');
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
    const rawBlur = this.settings.depthOfField !== false && rec.z < 0.99
      ? (1 - rec.z) * dofStrength
      : 0;
    // Lượng tử hóa mức blur theo bậc 0.5px để GPU tái sử dụng kernel blur tối ưu hơn
    const blurVal = rawBlur >= 0.4 ? Math.round(rawBlur * 2) * 0.5 : 0;
    if (blurVal >= 0.5) {
      el.style.setProperty('--ytdm-dof-blur', blurVal.toFixed(1) + 'px');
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

    // Chặn hành vi kéo ảnh mặc định của trình duyệt để kéo trực tiếp trên ảnh/GIF vẫn kéo mượt bình luận
    el.addEventListener('dragstart', (e) => {
      e.preventDefault();
    });

    // Kéo giữ để di chuyển/ném vật lý (có hiệu ứng trễ từng lớp) + Click ngắn để dừng mượt & hiện thông tin
    let drag = null;
    const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      if (e.target && e.target.closest('button, a, input')) return;
      // Chuyển mượt từ GPU Compositor về JS chính xác từng sub-pixel ngay khoảnh khắc chạm tay
      this._stopGpuAnim(entry, this._displayTime, true);
      this._forceTickOnce = true;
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
      entry.movedByUser = true;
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
      // Neo ngay tọa độ thả vào trục thời gian (rec.t0, rec.t1, rec.y) để tua đi tua lại vẫn bay đúng chỗ vừa thả
      this._commitEntryPosition(entry, this._displayTime, true);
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

  _dismissYouTubeContextMenu() {
    const ytMenus = document.querySelectorAll('.ytp-contextmenu:not(.ytdm-ctx-menu):not(.ytdm-replies-panel)');
    let hadVisible = false;
    for (const m of ytMenus) {
      if (m.style.display !== 'none' && (m.offsetWidth > 0 || m.offsetHeight > 0)) {
        hadVisible = true;
        m.style.display = 'none';
      }
    }
    if (hadVisible) {
      try {
        document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window }));
      } catch (_) { /* ignore */ }
    }
  }

  _pinEntry(entry) {
    this._dismissYouTubeContextMenu();
    this._stopGpuAnim(entry, this._displayTime, true);
    this._forceTickOnce = true;
    if (this.pinnedKey && this.pinnedKey !== entry.rec.key) {
      this.closePinned(false);
    }
    this._ensureControlsMounted(entry);
    const it = entry.rec && entry.rec.item;
    const textEl = entry.el && entry.el.querySelector('.ytdm-text');
    if (it && textEl) {
      this._renderRichText(textEl, it.translatedText || it.fullText || it.text || '');
    }
    this.pinnedKey = entry.rec.key;
    entry.pinned = true;
    entry.engaged = true;
    // Ép reflow 1 lần ngay sau khi lazy-mount để các nút bung mượt theo curve ảnh 2
    void entry.el.offsetWidth;
    entry.el.classList.add('ytdm-hovered', 'ytdm-pinned');
    this.layer.classList.add('ytdm-has-pinned');
    this.player.classList.add('ytdm-has-pinned');
    this._notifyPinnedChange(true);
  }

  _notifyPinnedChange(active) {
    if (!this.player) return;
    try {
      this.player.dispatchEvent(new CustomEvent('yt-danmaku-pinned-change', {
        bubbles: true,
        detail: { active: !!active },
      }));
    } catch (_) { /* ignore */ }
  }

  _parseTimestampSec(token) {
    if (!token) return -1;
    const parts = String(token).split(':').map((n) => parseInt(n, 10));
    if (parts.some((n) => !Number.isFinite(n) || n < 0)) return -1;
    let sec = -1;
    if (parts.length === 2) {
      if (parts[1] >= 60) return -1;
      sec = parts[0] * 60 + parts[1];
    } else if (parts.length === 3) {
      if (parts[1] >= 60 || parts[2] >= 60) return -1;
      sec = parts[0] * 3600 + parts[1] * 60 + parts[2];
    } else {
      return -1;
    }
    const dur = this.video && Number.isFinite(this.video.duration) && this.video.duration > 0
      ? this.video.duration
      : Infinity;
    if (sec > dur + 1) return -1;
    return sec;
  }

  _seekFromComment(sec) {
    if (!this.video || !Number.isFinite(sec) || sec < 0) return;
    const dur = Number.isFinite(this.video.duration) && this.video.duration > 0
      ? this.video.duration
      : Infinity;
    const clamped = Math.max(0, Math.min(dur, sec));
    // Giữ nguyên bình luận đang ghim / hộp chuột phải / hộp phản hồi khi bấm tua mốc thời gian
    this._keepPinnedOnSeekUntil = performance.now() + 1000;
    try {
      this.video.currentTime = clamped;
    } catch (_) { /* ignore */ }
  }

  _renderRichText(container, text) {
    if (!container) return;
    const str = String(text || '');
    container.textContent = '';
    if (!str) return;

    // Nhận diện đồng thời URL (http/https) và dấu mốc thời gian (0:15, 1:23:45)
    const tokenRe = /(https?:\/\/[^\s<>"'`]+)|((?:^|[^\w:/])((?:\d{1,2}:)?\d{1,2}:\d{2})(?![\w:]))/g;
    let lastIdx = 0;
    let m;
    while ((m = tokenRe.exec(str))) {
      const fullMatch = m[0];
      const matchStart = m.index;

      if (m[1]) {
        if (matchStart > lastIdx) {
          container.appendChild(document.createTextNode(str.slice(lastIdx, matchStart)));
        }
        let rawUrl = m[1];
        let trailing = '';
        while (rawUrl.length > 8 && /[),.;!?]$/.test(rawUrl)) {
          trailing = rawUrl.slice(-1) + trailing;
          rawUrl = rawUrl.slice(0, -1);
        }
        const a = document.createElement('a');
        a.className = 'ytdm-rich-link';
        a.href = rawUrl;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = rawUrl;
        a.addEventListener('pointerdown', (e) => e.stopPropagation());
        a.addEventListener('click', (e) => e.stopPropagation());
        container.appendChild(a);
        if (trailing) container.appendChild(document.createTextNode(trailing));
        lastIdx = matchStart + fullMatch.length;
      } else if (m[3]) {
        const tsText = m[3];
        const prefixLen = fullMatch.length - tsText.length;
        const tsStart = matchStart + prefixLen;
        const sec = this._parseTimestampSec(tsText);
        if (sec >= 0) {
          if (tsStart > lastIdx) {
            container.appendChild(document.createTextNode(str.slice(lastIdx, tsStart)));
          }
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'ytdm-rich-ts';
          btn.dataset.sec = String(sec);
          btn.textContent = tsText;
          btn.addEventListener('pointerdown', (e) => e.stopPropagation());
          btn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            this._seekFromComment(sec);
          });
          container.appendChild(btn);
          lastIdx = tsStart + tsText.length;
        }
      }
    }
    if (lastIdx < str.length) {
      container.appendChild(document.createTextNode(str.slice(lastIdx)));
    }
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
    } else if (kind === 'translate') {
      const p1 = document.createElementNS(NS, 'path');
      p1.setAttribute('d', 'M4 6h9M8.5 4v2m-2.5 0c0 4 2.5 7 6 8.5M11 6c-.5 3.5-3 6.5-6.5 8.5');
      const p2 = document.createElementNS(NS, 'path');
      p2.setAttribute('d', 'M13.5 19l3.25-8L20 19m-5.4-2.5h4.3');
      svg.append(p1, p2);
    } else if (kind === 'back') {
      const p = document.createElementNS(NS, 'path');
      p.setAttribute('d', 'M15 6l-6 6 6 6');
      svg.appendChild(p);
    } else if (kind === 'reset') {
      const p = document.createElementNS(NS, 'path');
      p.setAttribute('d', 'M3 12a9 9 0 1 0 3-6.7L3 8m0-5v5h5');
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

  _wrapProgressiveScroll(scrollEl, extraClass = '') {
    const wrap = document.createElement('div');
    wrap.className = 'ytdm-pblur-wrap' + (extraClass ? ' ' + extraClass : '');
    const topEdge = document.createElement('div');
    topEdge.className = 'ytdm-pblur-edge ytdm-pblur-top';
    topEdge.setAttribute('aria-hidden', 'true');
    const botEdge = document.createElement('div');
    botEdge.className = 'ytdm-pblur-edge ytdm-pblur-bottom';
    botEdge.setAttribute('aria-hidden', 'true');

    const update = () => {
      wrap.hidden = !!scrollEl.hidden;
      if (scrollEl.hidden) {
        wrap.classList.remove('has-top', 'has-bottom');
        return;
      }
      const st = scrollEl.scrollTop;
      const ch = scrollEl.clientHeight;
      const sh = scrollEl.scrollHeight;
      const scrollable = sh > ch + 2;
      wrap.classList.toggle('has-top', scrollable && st > 2);
      wrap.classList.toggle('has-bottom', scrollable && (st + ch < sh - 2));
    };
    scrollEl._updateProgressiveBlur = () => {
      update();
      requestAnimationFrame(update);
    };
    scrollEl.addEventListener('scroll', update, { passive: true });
    wrap.append(scrollEl, topEdge, botEdge);
    return wrap;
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
    const previewTextWrap = this._wrapProgressiveScroll(previewText, 'ytdm-pblur-ctx');
    const previewMedia = document.createElement('img');
    previewMedia.className = 'ytdm-ctx-media';
    previewMedia.decoding = 'async';
    previewMedia.alt = '';
    previewMedia.hidden = true;
    header.append(meta, previewTextWrap, previewMedia);

    const viewport = document.createElement('div');
    viewport.className = 'ytdm-ctx-viewport';
    const mainList = document.createElement('div');
    mainList.className = 'ytdm-ctx-page ytdm-ctx-page-main';
    const langList = document.createElement('div');
    langList.className = 'ytdm-ctx-page ytdm-ctx-page-lang';
    viewport.append(mainList, langList);

    menu.append(header, viewport);
    this.player.appendChild(menu);
    this.ctxMenu = menu;
    return menu;
  }

  _setCtxSubmenuView(menu, isLang, animate = true) {
    if (!menu) return;
    const viewport = menu.querySelector('.ytdm-ctx-viewport');
    const mainList = menu.querySelector('.ytdm-ctx-page-main');
    const langList = menu.querySelector('.ytdm-ctx-page-lang');
    const activePage = isLang ? langList : mainList;
    if (!viewport || !activePage) return;

    if (!animate) {
      viewport.style.transition = 'none';
      if (mainList) mainList.style.transition = 'none';
      if (langList) langList.style.transition = 'none';
    }
    menu.classList.toggle('is-lang-view', !!isLang);
    const targetH = Math.max(38, activePage.scrollHeight || activePage.offsetHeight || 0);
    viewport.style.height = targetH + 'px';

    if (!animate) {
      void viewport.offsetHeight;
      viewport.style.transition = '';
      if (mainList) mainList.style.transition = '';
      if (langList) langList.style.transition = '';
    } else {
      this._notifyRepliesPanelState(true, true, isLang ? 1 : -1, 0);
      if (isLang && langList) {
        this._staggerCascadeIn(langList.querySelectorAll('.ytdm-ctx-item'), {
          dx: 14,
          dy: 0,
          blur: 5,
          staggerMs: 22,
          baseDelayMs: 16,
          duration: 320,
        });
      }
    }
  }

  _staggerCascadeIn(nodes, opts = {}) {
    if (!this._hasKiraGlass() || !nodes || !nodes.length) return;
    const dx = opts.dx || 0;
    const dy = opts.dy != null ? opts.dy : -16;
    const blur = opts.blur != null ? opts.blur : 6;
    const staggerMs = opts.staggerMs != null ? opts.staggerMs : 28;
    const baseDelayMs = opts.baseDelayMs != null ? opts.baseDelayMs : 24;
    const duration = opts.duration != null ? opts.duration : 360;
    const scale = opts.scale != null ? opts.scale : 0.96;
    const list = Array.from(nodes);
    list.forEach((el, idx) => {
      if (!el || typeof el.animate !== 'function') return;
      const delay = baseDelayMs + Math.min(idx, 9) * staggerMs;
      try {
        el.animate(
          [
            {
              opacity: 0,
              filter: `blur(${blur}px)`,
              transform: `translate3d(${dx}px, ${dy}px, 0) scale(${scale})`,
            },
            {
              opacity: 1,
              filter: 'blur(0px)',
              transform: 'translate3d(0, 0, 0) scale(1)',
            },
          ],
          {
            duration,
            delay,
            easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
            fill: 'backwards',
          },
        );
      } catch (_) { /* ignore */ }
    });
  }

  _animateCtxTextChange(previewText, renderFn) {
    if (!previewText) return;
    const wrap = previewText.parentElement && previewText.parentElement.classList.contains('ytdm-pblur-wrap')
      ? previewText.parentElement
      : previewText;
    const oldH = wrap.getBoundingClientRect().height;
    wrap.style.transition = 'none';
    wrap.style.height = '';
    renderFn();
    if (previewText._updateProgressiveBlur) previewText._updateProgressiveBlur();
    const newH = wrap.getBoundingClientRect().height;

    if (oldH > 0 && Math.abs(newH - oldH) > 2) {
      if (wrap._expandTimer) {
        clearTimeout(wrap._expandTimer);
        wrap._expandTimer = 0;
      }
      wrap.style.height = oldH.toFixed(1) + 'px';
      void wrap.offsetHeight;
      wrap.style.transition = '';
      wrap.style.height = newH.toFixed(1) + 'px';
      const expandDir = newH > oldH ? 1 : -1;
      this._notifyRepliesPanelState(true, true, 0, expandDir);
      wrap._expandTimer = setTimeout(() => {
        wrap._expandTimer = 0;
        wrap.style.height = '';
        if (previewText._updateProgressiveBlur) previewText._updateProgressiveBlur();
      }, 420);
    } else {
      wrap.style.transition = '';
      this._notifyRepliesPanelState(true, false, 0, 0);
    }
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
    this._dismissYouTubeContextMenu();
    this._stopGpuAnim(entry, this._displayTime, true);
    this._forceTickOnce = true;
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
    menu.classList.remove('is-lang-view');
    const meta = menu.querySelector('.ytdm-ctx-meta');
    const previewText = menu.querySelector('.ytdm-ctx-text');
    const list = menu.querySelector('.ytdm-ctx-page-main');
    const langList = menu.querySelector('.ytdm-ctx-page-lang');
    list.textContent = '';
    if (langList) langList.textContent = '';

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
      const fullTxt = it.translatedText || it.fullText || it.text || '';
      this._renderRichText(previewText, fullTxt);
      previewText.hidden = !fullTxt;
      previewText.scrollTop = 0;
      if (previewText._updateProgressiveBlur) previewText._updateProgressiveBlur();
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
      if (opts.chevron) {
        const chev = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        chev.setAttribute('viewBox', '0 0 24 24');
        chev.setAttribute('aria-hidden', 'true');
        chev.classList.add('ytdm-ctx-chevron');
        const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        p.setAttribute('d', 'M9.29 6.71a1 1 0 0 0 0 1.41L13.17 12l-3.88 3.88a1 1 0 1 0 1.41 1.41l4.59-4.59a1 1 0 0 0 0-1.41L10.7 6.7a1 1 0 0 0-1.41.01z');
        p.setAttribute('fill', 'currentColor');
        chev.appendChild(p);
        content.appendChild(chev);
      } else if (opts.badge) {
        content.textContent = opts.badge;
      }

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

    // 5. Dịch bình luận (trượt ngang sang menu chọn 5 ngôn ngữ của Extension)
    if (copyableText && langList) {
      const buildLangSubmenu = () => {
        langList.textContent = '';
        const addLangRow = (iconEl, labelText, onClick, opts = {}) => {
          const row = document.createElement('div');
          row.className = 'ytp-menuitem ytdm-ctx-item'
            + (opts.isBack ? ' ytdm-ctx-back' : '')
            + (opts.active ? ' is-active' : '');
          row.setAttribute('role', 'menuitem');
          row.tabIndex = 0;
          const ic = document.createElement('div');
          ic.className = 'ytp-menuitem-icon';
          if (iconEl) ic.appendChild(iconEl);
          const lbl = document.createElement('div');
          lbl.className = 'ytp-menuitem-label';
          lbl.textContent = labelText;
          const cnt = document.createElement('div');
          cnt.className = 'ytp-menuitem-content';
          if (opts.badge) cnt.textContent = opts.badge;
          row.append(ic, lbl, cnt);
          row.addEventListener('pointerdown', (e) => e.stopPropagation());
          row.addEventListener('click', (e) => {
            e.stopPropagation();
            onClick();
          });
          langList.appendChild(row);
        };

        addLangRow(this._buildCtxIcon('back'), this._tr('ctxTranslateTo'), () => {
          this._setCtxSubmenuView(menu, false, true);
        }, { isBack: true });

        const langs = [
          { code: 'vi', label: 'Tiếng Việt' },
          { code: 'en', label: 'English' },
          { code: 'ja', label: '日本語' },
          { code: 'zh', label: '简体中文' },
          { code: 'ko', label: '한국어' },
        ];
        for (const lg of langs) {
          addLangRow(
            this._buildCtxIcon('translate'),
            lg.label,
            async () => {
              this._setCtxSubmenuView(menu, false, true);
              if (!this.handlers.onTranslate) return;
              if (previewText) {
                this._animateCtxTextChange(previewText, () => {
                  previewText.textContent = this._tr('ctxTranslating');
                });
              }
              const res = await this.handlers.onTranslate(copyableText, lg.code);
              if (res && res.ok && res.translatedText) {
                it.translatedText = res.translatedText;
                it.translatedLang = lg.code;
                if (previewText && this._ctxMenuKey === entry.rec.key) {
                  this._animateCtxTextChange(previewText, () => {
                    this._renderRichText(previewText, res.translatedText);
                  });
                }
                const liveTextEl = entry.el && entry.el.querySelector('.ytdm-text');
                if (liveTextEl) {
                  if (entry.pinned && !entry.inPanel) this._renderRichText(liveTextEl, res.translatedText);
                  else liveTextEl.textContent = res.translatedText.replace(/\s+/g, ' ').trim();
                }
                this._syncEntryTranslatedMetrics(entry);
                buildLangSubmenu();
              } else if (previewText && this._ctxMenuKey === entry.rec.key) {
                this._animateCtxTextChange(previewText, () => {
                  this._renderRichText(previewText, it.translatedText || copyableText);
                });
              }
            },
            { active: it.translatedLang === lg.code, badge: it.translatedLang === lg.code ? '✓' : '' },
          );
        }

        if (it.translatedText) {
          addLangRow(this._buildCtxIcon('reset'), this._tr('ctxShowOriginal'), () => {
            it.translatedText = '';
            it.translatedLang = '';
            if (previewText) {
              this._animateCtxTextChange(previewText, () => {
                this._renderRichText(previewText, copyableText);
              });
            }
            const liveTextEl = entry.el && entry.el.querySelector('.ytdm-text');
            if (liveTextEl) {
              if (entry.pinned && !entry.inPanel) this._renderRichText(liveTextEl, it.fullText || it.text || copyableText);
              else liveTextEl.textContent = it.text || copyableText;
            }
            this._syncEntryTranslatedMetrics(entry);
            buildLangSubmenu();
            this._setCtxSubmenuView(menu, false, true);
          });
        }
      };
      buildLangSubmenu();

      addItem(
        this._buildCtxIcon('translate'),
        this._tr('ctxTranslate'),
        () => {
          this._setCtxSubmenuView(menu, true, true);
        },
        { active: !!it.translatedText, chevron: true },
      );
    }

    // 6. Báo vi phạm (mượn trực tiếp hộp thoại Báo cáo chính chủ của YouTube; ẩn với Ghost Comment ảo)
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
    this._setCtxSubmenuView(menu, false, false);
    if (previewText && previewText._updateProgressiveBlur) previewText._updateProgressiveBlur();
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
    // Hiệu ứng iOS 27 (khi bật KiraGlass): từng nút tùy chọn trượt dải từ hộp comment xuống kèm mờ blur tan nhanh
    this._staggerCascadeIn(list.querySelectorAll('.ytdm-ctx-item'), {
      dx: 0,
      dy: -16,
      blur: 6,
      staggerMs: 30,
      baseDelayMs: 34,
      duration: 360,
    });
  }

  _notifyRepliesPanelState(open, bump = false, dir = 0, expandDir = 0, originRect = null, originPoint = null) {
    if (!this.player) return;
    this.player.classList.toggle('ytdm-replies-panel-open', !!open);
    try {
      this.player.dispatchEvent(new CustomEvent(bump ? 'yt-danmaku-replies-bump' : 'yt-danmaku-replies-change', {
        bubbles: true,
        detail: { open: !!open, dir, expandDir, originRect, originPoint },
      }));
    } catch (_) { /* ignore */ }
  }

  _captureRepliesOriginRect(entry) {
    if (!entry || !entry.el) return null;
    const btnEl = entry.el.querySelector('.ytdm-replies-btn:not([hidden])')
      || entry.el.querySelector('.ytdm-reply-btn:not([hidden])')
      || entry.el.querySelector('.ytdm-card')
      || entry.el;
    if (!btnEl || typeof btnEl.getBoundingClientRect !== 'function') return null;
    const r = btnEl.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) return null;
    return {
      left: r.left,
      top: r.top,
      width: r.width,
      height: r.height,
      ts: performance.now(),
    };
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

    // Chỉ chặn click/dblclick/contextmenu để không pause/fullscreen hoặc bật menu chuột phải video đè mất kính;
    // để pointerdown bubble cho KiraGlass kéo giãn đàn hồi!
    for (const ev of ['click', 'dblclick', 'contextmenu']) {
      panel.addEventListener(ev, (e) => {
        if (ev === 'contextmenu') e.preventDefault();
        e.stopPropagation();
      });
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
    const parentTextWrap = this._wrapProgressiveScroll(parentText, 'ytdm-pblur-parent');

    const parentMedia = document.createElement('img');
    parentMedia.className = 'ytdm-rp-parent-media';
    parentMedia.decoding = 'async';
    parentMedia.alt = '';
    parentMedia.hidden = true;

    const list = document.createElement('div');
    list.className = 'ytdm-replies-list';
    const listWrap = this._wrapProgressiveScroll(list, 'ytdm-pblur-list');

    panel.append(header, parentTextWrap, parentMedia, listWrap);
    this.player.appendChild(panel);
    this.repliesPanel = panel;
    return panel;
  }

  _showRepliesPanel(originRect = null) {
    const panel = this._ensureRepliesPanel();
    if (this._rpHideTimer) {
      clearTimeout(this._rpHideTimer);
      this._rpHideTimer = 0;
    }
    if (originRect) {
      panel.dataset.ytdmOriginRect = JSON.stringify(originRect);
    } else {
      delete panel.dataset.ytdmOriginRect;
    }
    panel.style.display = 'flex';
    if (this._hasKiraGlass()) {
      panel.classList.add('is-open');
    } else {
      panel.classList.remove('is-open');
      void panel.offsetWidth;
      panel.classList.add('is-open');
    }
    this._notifyRepliesPanelState(true, false, 0, 0, originRect);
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

  _commitEntryPosition(entry, refTime = this._displayTime, resort = true) {
    if (!entry || !entry.rec || Number.isNaN(entry.x) || Number.isNaN(entry.y)) return;
    const rec = entry.rec;
    const t = Number.isFinite(refTime) ? refTime : (this.video ? (this.video.currentTime || 0) : 0);
    const minY = this.topPad || 8;
    const maxY = Math.max(minY, (this.H || 400) - 64 - (rec.h || 40));
    rec.y = Math.max(minY, Math.min(maxY, Math.round(entry.y)));
    if (rec.v > 0 && this.W > 0) {
      const dur = (this.W + (rec.w || 220)) / rec.v;
      rec.t0 = t - (this.W - entry.x) / rec.v;
      rec.t1 = rec.t0 + dur;
      if (dur > this.maxDur) this.maxDur = dur;
      if (resort && !rec.mine && this.layout.length > 1) {
        this.layout.sort((a, b) => a.t0 - b.t0);
      }
    }
  }

  _syncEntryTranslatedMetrics(entry) {
    if (!entry || !entry.el || !entry.rec) return;
    const rec = entry.rec;
    const w = Math.max(120, Math.ceil(entry.el.offsetWidth || rec.w || 220));
    const h = Math.max(32, Math.ceil(entry.el.offsetHeight || rec.h || 44));
    rec.w = w;
    rec.h = h;
    if (rec.v > 0 && this.W > 0) {
      rec.t1 = rec.t0 + (this.W + rec.w) / rec.v;
      if (rec.t1 - rec.t0 > this.maxDur) this.maxDur = rec.t1 - rec.t0;
    }
  }

  /* Kiểm tra vị trí (desiredX, desiredY) có đè vào bình luận khác đang bay không;
   * nếu có sẽ tự dò làn trống gần nhất (tránh chồng lấn theo kích thước thực kể cả sau khi dịch). */
  _findSafeReturnY(entry, desiredX, desiredY) {
    const w = Math.max(entry.el ? (entry.el.offsetWidth || 0) : 0, entry.rec.w || 220);
    const h = Math.max(entry.el ? (entry.el.offsetHeight || 0) : 0, entry.rec.h || 44);
    const padX = 24;
    const padY = 10;
    const minY = this.topPad || 8;
    const maxY = Math.max(minY, (this.H || 400) - 72 - h);

    const others = [];
    for (const other of this.els.values()) {
      if (other === entry || other.inPanel) continue;
      if (Number.isNaN(other.x)) continue;
      const ow = Math.max(other.el ? (other.el.offsetWidth || 0) : 0, other.rec.w || 220);
      const oh = Math.max(other.el ? (other.el.offsetHeight || 0) : 0, other.rec.h || 44);
      if (other.x + ow < 0 || other.x > (this.W || 1280)) continue;
      others.push({ x: other.x, y: other.y, w: ow, h: oh });
    }

    const overlapScore = (candY) => {
      let score = 0;
      for (const o of others) {
        const ox = Math.min(desiredX + w + padX, o.x + o.w + padX) - Math.max(desiredX, o.x);
        if (ox <= 0) continue;
        const oy = Math.min(candY + h + padY, o.y + o.h + padY) - Math.max(candY, o.y);
        if (oy <= 0) continue;
        score += ox * oy;
      }
      return score;
    };

    const clamped = Math.max(minY, Math.min(maxY, desiredY));
    const step = Math.max(Math.round(h * 0.65), Math.round((this.laneH || 54) * 0.65), 24);
    const candidates = [clamped];
    for (let k = 1; k <= 18; k++) {
      const down = clamped + k * step;
      if (down <= maxY) candidates.push(Math.round(down));
      const up = clamped - k * step;
      if (up >= minY) candidates.push(Math.round(up));
    }

    let bestY = clamped;
    let bestScore = Infinity;
    for (const candY of candidates) {
      const sc = overlapScore(candY);
      if (sc === 0) return candY;
      if (sc < bestScore) {
        bestScore = sc;
        bestY = candY;
      }
    }
    return bestY;
  }

  closePinned(silent = false) {
    this._forceTickOnce = true;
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
    this.layer.classList.remove('ytdm-has-pinned');
    this.player.classList.remove('ytdm-has-pinned');
    this._notifyPinnedChange(false);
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
      entry.el.classList.remove('ytdm-pinned', 'ytdm-hovered', 'ytdm-replies-open', 'ytdm-in-panel', 'ytdm-jiggle', 'yt-lg-btn-pulling');
      entry.el.style.removeProperty('--yt-lg-pull-x');
      entry.el.style.removeProperty('--yt-lg-pull-y');
      entry.el.style.removeProperty('--yt-lg-pull-sx');
      entry.el.style.removeProperty('--yt-lg-pull-sy');
      const liveTextEl = entry.el.querySelector('.ytdm-text');
      const it = entry.rec && entry.rec.item;
      if (liveTextEl && it) {
        liveTextEl.textContent = (it.translatedText ? it.translatedText.replace(/\s+/g, ' ').trim() : '') || it.text || '';
      }
      this._syncEntryTranslatedMetrics(entry);

      if (wasInCtx || wasInPanel) {
        const wNow = Math.max(entry.el.offsetWidth || 0, entry.rec.w || 220);
        const rawRetX = entry.returnX != null ? entry.returnX : entry.x;
        const maxRetX = Math.max(16, (this.W || 1280) - Math.min(wNow, (this.W || 1280) * 0.65) - 16);
        const retX = Math.max(16, Math.min(maxRetX, rawRetX));
        const retY = entry.returnY != null ? entry.returnY : entry.y;
        const safeY = this._findSafeReturnY(entry, retX, retY);
        entry.x = retX;
        entry.y = safeY;
        entry.rec.y = safeY;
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
        this._commitEntryPosition(entry, this._displayTime, true);
      } else if (entry.movedByUser) {
        this._commitEntryPosition(entry, this._displayTime, true);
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
    // Chụp tọa độ khối nút Xem phản hồi (để KiraGlass phóng dạng lỏng từ đúng nút này lên góc trên trái)
    // và tọa độ từng lớp (dùng cho fallback không có KiraGlass) trước khi ẩn bình luận gốc
    const repliesOriginRect = this._captureRepliesOriginRect(entry);
    const hasLG = this._hasKiraGlass();
    const fromHeroRects = hasLG ? null : this._captureHeroRects(entry.el, {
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
    this._showRepliesPanel(repliesOriginRect);
    if (!hasLG) {
      this._playHeroFlip(fromHeroRects, panel, {
        avatar: '.ytdm-rp-parent .ytdm-reply-avatar',
        name: '.ytdm-rp-parent .ytdm-rp-author',
        text: '.ytdm-rp-parent-text',
        media: '.ytdm-rp-parent-media',
      }, 26);
      this._staggerCascadeIn(
        panel.querySelectorAll('.ytdm-replies-list > .ytdm-reply-row, .ytdm-replies-list > .ytdm-replies-more, .ytdm-replies-list > .ytdm-replies-status'),
        { dx: 0, dy: -18, blur: 7, staggerMs: 34, baseDelayMs: 40, duration: 380 },
      );
    }

    const it = entry.rec.item;
    if (!entry.repliesLoaded && !entry.repliesLoading && it.repliesToken && this.handlers.onFetchReplies) {
      await this._loadRepliesPage(entry, it.repliesToken);
    }
  }

  async _loadRepliesPage(entry, token) {
    if (!token || entry.repliesLoading || !this.handlers.onFetchReplies) return;
    const prevCount = Array.isArray(entry.repliesList) ? entry.repliesList.length : 0;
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
        if (this.repliesPanel) {
          const allChildren = Array.from(this.repliesPanel.querySelectorAll('.ytdm-replies-list > *'));
          this._staggerCascadeIn(allChildren.slice(prevCount), {
            dx: 0,
            dy: -16,
            blur: 6.5,
            staggerMs: 32,
            baseDelayMs: 12,
            duration: 370,
          });
        }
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

      // Tạm mở overflow cho slot bọc để từng chữ cái phát sáng bay tự do từ ô nhập lên tới đúng vị trí trả lời
      const slotInner = targetEl.closest('.ytdm-reply-slot-inner');
      if (slotInner) slotInner.style.overflow = 'visible';

      const head = targetEl.querySelector('.ytdm-reply-head');
      const avatar = targetEl.querySelector('.ytdm-reply-avatar');
      const txtEl = targetEl.querySelector('.ytdm-reply-text');
      const rawText = txtEl ? (txtEl.textContent || '') : '';
      const hasLG = this._hasKiraGlass();

      // Avatar & dòng tên bay mượt từ ô nhập lên cùng lúc
      const originY = fromRect.top + fromRect.height * 0.5;
      const originBaseX = fromRect.left + 16;
      const maxOriginSpan = Math.max(20, fromRect.width - 44);
      const flyPart = (part, delayMs = 0) => {
        if (!part || typeof part.animate !== 'function') return;
        const pr = part.getBoundingClientRect();
        const pdx = (fromRect.left + fromRect.width * 0.35) - (pr.left + pr.width * 0.5);
        const pdy = originY - (pr.top + pr.height * 0.5);
        part.animate(
          [
            {
              transform: `translate3d(${pdx.toFixed(1)}px, ${pdy.toFixed(1)}px, 0) scale(0.76)`,
              opacity: 0,
              filter: 'blur(2.5px) brightness(1.3)',
            },
            {
              transform: 'translate3d(0, 0, 0) scale(1)',
              opacity: 1,
              filter: 'blur(0px) brightness(1)',
            },
          ],
          {
            duration: hasLG ? 580 : 460,
            delay: delayMs,
            easing: hasLG ? YTDM_SPRING : 'cubic-bezier(0.12, 1, 0.22, 1)',
            fill: 'backwards',
          },
        );
      };
      flyPart(avatar, 0);
      flyPart(head, 24);

      if (!txtEl || !rawText.trim()) {
        if (slotInner) setTimeout(() => { if (slotInner.isConnected) slotInner.style.overflow = ''; }, 620);
        return;
      }

      // Tách từng ký tự để bay theo đúng chế độ ('curved' Bézier / 'float' cổ điển) + flash trắng 2 frame + tiếng tạch tạch 1:1
      txtEl.textContent = '';
      const chars = [];
      for (const ch of Array.from(rawText)) {
        if (ch === '\n') {
          txtEl.appendChild(document.createElement('br'));
          continue;
        }
        const sp = document.createElement('span');
        sp.className = 'ytdm-char';
        sp.textContent = ch === ' ' ? '\u00A0' : ch;
        txtEl.appendChild(sp);
        chars.push(sp);
      }

      const isCurved = this.settings.launchAnim !== 'float';
      const stepMs = Math.max(18, Math.min(36, Math.round(720 / Math.max(12, chars.length))));
      const baseCharDur = isCurved ? 960 : 820;
      let totalMs = Math.max(0, chars.length - 1) * stepMs + baseCharDur;
      const noShadow = this.settings.showShadow === false;
      const restShadow = noShadow
        ? 'none'
        : '0 0 1px rgba(0, 0, 0, 0.95), 0 0 3px rgba(0, 0, 0, 0.75), 1px 1px 2px rgba(0, 0, 0, 0.9)';
      const restFilter = 'blur(0px) brightness(1) contrast(1) saturate(1) drop-shadow(0 0 0px rgba(255, 255, 255, 0)) drop-shadow(0 0 0px rgba(255, 255, 255, 0)) drop-shadow(0 0 0px rgba(185, 240, 255, 0))';
      const flashShadow = '0 0 2px #fff, 0 0 8px #fff, 0 0 18px #fff, 0 0 34px #fff, 0 0 58px rgba(190, 242, 255, 1)';

      const letterDelays = [];
      chars.forEach((sp, i) => {
        const cr = sp.getBoundingClientRect();
        const srcX = originBaseX + Math.min(i * 8.5, maxOriginSpan);
        const dx = srcX - (cr.left + cr.width * 0.5);
        const dy = originY - (cr.top + cr.height * 0.5);
        const hasGlyph = sp.textContent && sp.textContent.trim().length > 0;

        if (isCurved) {
          const charDur = Math.round(920 + Math.random() * 180);
          const charDelay = Math.round(i * stepMs + Math.random() * 75);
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

        const floatDelay = i * stepMs;
        if (hasGlyph) letterDelays.push(floatDelay + Math.round(baseCharDur * 0.84));
        const lift = 10 + (i % 3) * 4;
        const sway = ((i % 2 === 0 ? -1 : 1) * (5 + (i % 4) * 2));
        const tilt = (i % 2 === 0 ? -1 : 1) * 4.5;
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

      setTimeout(() => {
        if (txtEl && txtEl.isConnected) {
          this._renderRichText(txtEl, rawText);
        }
        if (slotInner && slotInner.isConnected) {
          slotInner.style.overflow = '';
        }
      }, totalMs + 120);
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
    this._renderRichText(txt, r.text || '');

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
      return;
    }

    // Trường hợp 2: Bình luận đã có phản hồi → mở khối góc trên trái, bung chỗ trống có độ nảy & bay câu trả lời vào đó!
    const wasAlreadyInPanel = entry.inPanel && this._repliesPanelKey === entry.rec.key;
    const hasLG = this._hasKiraGlass();
    const repliesOriginRect = wasAlreadyInPanel ? null : this._captureRepliesOriginRect(entry);
    const fromHeroRects = (wasAlreadyInPanel || hasLG) ? null : this._captureHeroRects(entry.el, {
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
    const panel = this._showRepliesPanel(repliesOriginRect);
    if (wasAlreadyInPanel) {
      this._notifyRepliesPanelState(true, true);
    }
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
      const displayParentText = it.translatedText || it.fullText || it.text || '';
      this._renderRichText(parentText, displayParentText);
      parentText.hidden = !displayParentText;
      parentText.scrollTop = 0;
      if (parentText._updateProgressiveBlur) parentText._updateProgressiveBlur();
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
    if (listEl._updateProgressiveBlur) listEl._updateProgressiveBlur();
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
    this.dimLayer.style.display = 'block';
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
      if (this._dimAnim === anim) {
        this._dimAnim = null;
        if (this.dimLayer) this.dimLayer.style.display = 'none';
      }
    };
  }

  _stopDim() {
    if (this._dimAnim) {
      this._dimAnim.cancel();
      this._dimAnim = null;
    }
    if (this.dimLayer) {
      this.dimLayer.style.opacity = '0';
      this.dimLayer.style.display = 'none';
    }
  }

  _removeEntry(entry) {
    if (this.pinnedKey && entry.rec && this.pinnedKey === entry.rec.key) {
      this.pinnedKey = null;
      if (this.handlers.onCloseReply) this.handlers.onCloseReply();
    }
    if (entry.gpuAnim) {
      try { entry.gpuAnim.cancel(); } catch (_) { /* ignore */ }
      entry.gpuAnim = null;
      entry.gpuSig = '';
    }
    entry.el.remove();
    if (entry.mergeTimer) clearTimeout(entry.mergeTimer);
    if (entry.flareTimer) clearTimeout(entry.flareTimer);
    if (entry.flare) entry.flare.remove();
  }

  _stopGpuAnim(entry, refT = this._displayTime, syncTransform = true) {
    if (!entry || !entry.gpuAnim) return;
    const rec = entry.rec;
    let exactX = entry.x;
    try {
      const ct = entry.gpuAnim.currentTime;
      if (rec && Number.isFinite(ct)) {
        exactX = this.W - (ct / 1000) * rec.v;
      } else if (rec && Number.isFinite(refT)) {
        exactX = this.W - (refT - rec.t0) * rec.v;
      }
      entry.gpuAnim.cancel();
    } catch (_) { /* ignore */ }
    entry.gpuAnim = null;
    entry.gpuSig = '';
    if (rec) {
      if (Number.isFinite(exactX)) entry.x = exactX;
      if (Number.isNaN(entry.y)) entry.y = rec.y;
    }
    entry._lastTx = NaN;
    if (syncTransform && !Number.isNaN(entry.x) && !Number.isNaN(entry.y)) {
      this._applyEntryTransform(entry, entry.x, entry.y);
    }
  }

  _syncGpuFlight(entry, rec, t, videoPlaying, rate) {
    if (!entry || !entry.el || typeof entry.el.animate !== 'function') return false;
    const durS = rec.t1 - rec.t0;
    if (!Number.isFinite(durS) || durS <= 0.05) return false;
    const startX = this.W;
    const endX = this.W - durS * rec.v;
    const durMs = durS * 1000;
    const y = rec.y;
    const sc = Math.round(rec.scale * 1000) * 0.001;
    const sig = `${startX}|${y}|${endX.toFixed(1)}|${durMs.toFixed(0)}|${sc}`;
    const expectedMs = Math.max(0, Math.min(durMs, (t - rec.t0) * 1000));

    if (!entry.gpuAnim || entry.gpuSig !== sig) {
      if (entry.gpuAnim) {
        try { entry.gpuAnim.cancel(); } catch (_) { /* ignore */ }
      }
      try {
        // Đẩy 100% quỹ đạo bay đều lên GPU Compositor Thread (0% style recalc trên CPU main thread!)
        entry.el.style.transform = '';
        entry._lastTx = NaN;
        const anim = entry.el.animate(
          [
            { transform: `translate3d(${startX}px, ${y}px, 0) scale(${sc})` },
            { transform: `translate3d(${endX.toFixed(1)}px, ${y}px, 0) scale(${sc})` },
          ],
          {
            duration: durMs,
            easing: 'linear',
            fill: 'both',
          },
        );
        anim.playbackRate = rate;
        anim.currentTime = expectedMs;
        if (!videoPlaying) anim.pause();
        entry.gpuAnim = anim;
        entry.gpuSig = sig;
      } catch (_) {
        entry.gpuAnim = null;
        entry.gpuSig = '';
        return false;
      }
    } else {
      const anim = entry.gpuAnim;
      const isPaused = anim.playState === 'paused';
      if (videoPlaying && isPaused) {
        anim.playbackRate = rate;
        anim.currentTime = expectedMs;
        anim.play();
      } else if (!videoPlaying && !isPaused) {
        anim.pause();
        anim.currentTime = expectedMs;
      } else if (videoPlaying) {
        // Bù sai lệch siêu mượt bằng điều chỉnh nhẹ playbackRate (±6%) thay vì giật cứng currentTime;
        // chỉ snap cứng khi lệch thực sự lớn (> 260ms, vd chuyển tab quay lại).
        const driftMs = expectedMs - (anim.currentTime || 0);
        if (Math.abs(driftMs) > 260) {
          anim.currentTime = expectedMs;
          if (anim.playbackRate !== rate) anim.playbackRate = rate;
        } else if (Math.abs(driftMs) > 24) {
          const adj = Math.max(-0.06, Math.min(0.06, driftMs / 900));
          const targetRate = Math.round(rate * (1 + adj) * 1000) / 1000;
          if (anim.playbackRate !== targetRate) anim.playbackRate = targetRate;
        } else if (anim.playbackRate !== rate) {
          anim.playbackRate = rate;
        }
      }
    }
    entry.x = this.W - (t - rec.t0) * rec.v;
    entry.y = y;
    entry.curScale = rec.scale;
    return true;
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
    this._scrubActive = false;
    this._scrubHistory.length = 0;
    this._scrubDelays.clear();
    this._scrubMaxDelayMs = 0;
    this._coastActive = false;
    this._coastVel = 0;
    this._lastRawPlaying = null;
    this._displayVel = 0;
    this._lastVideoTime = this.video ? (this.video.currentTime || 0) : 0;
    this._displayTime = this._lastVideoTime;
    this._heatmapScanDone = false;
    this._heatmapPendingSweep = false;
    this._heatmapMorphing = false;
    this._heatmapTargetYs = null;
    this._updateHeatmap();
    this._wakeLoop();
  }

  _applyEntryTransform(entry, x, y) {
    const tx = Math.round((x + (entry.xShift || 0)) * 2) * 0.5;
    const ty = Math.round((y + (entry.yShift || 0)) * 2) * 0.5;
    const sc = Math.round((entry.curScale != null ? entry.curScale : entry.rec.scale) * 1000) * 0.001;
    if (tx === entry._lastTx && ty === entry._lastTy && sc === entry._lastSc) return;
    entry._lastTx = tx;
    entry._lastTy = ty;
    entry._lastSc = sc;
    const tr = entry.rec.mine && Math.abs(sc - 1) < 0.002
      ? `translate3d(${tx}px, ${ty}px, 0)`
      : `translate3d(${tx}px, ${ty}px, 0) scale(${sc})`;
    entry.el.style.transform = tr;
    if (entry.flare) entry.flare.style.transform = `translate3d(${tx}px, ${ty}px, 0)`;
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
      if (entry.gpuAnim) this._stopGpuAnim(entry, t, false);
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
            if (entry.movedByUser) {
              this._commitEntryPosition(entry, t, true);
            }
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
        const driftRate = this._coastActive ? this._coastVel : (videoPlaying ? rate : 0);
        if (driftRate > 0 && entry.speedMul > 0) {
          entry.x -= rec.v * driftRate * entry.speedMul * dt;
        }
      }

      // Lò xo nẩy bậc 2 (underdamped spring: k = 280, c = 12.5) cho các lớp bám đuổi có độ nẩy bounce đàn hồi
      if (!Number.isNaN(entry.prevSpringX)) {
        const moveDx = entry.x - entry.prevSpringX;
        const moveDy = entry.y - entry.prevSpringY;
        // Chỉ truyền xung lực kéo/ném (trừ phần trôi ngang đều tự nhiên của danmaku)
        const driftRate = this._coastActive ? this._coastVel : (videoPlaying ? rate : 0);
        const baseDriftX = (!entry.dragging && driftRate > 0 && entry.speedMul > 0)
          ? (-rec.v * driftRate * entry.speedMul * dt)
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
        if (!entry._hasLag) {
          entry.el.classList.add('ytdm-has-lag');
          entry._hasLag = true;
        }
        entry.el.style.setProperty('--ytdm-lag-x', entry.lagX.toFixed(1) + 'px');
        entry.el.style.setProperty('--ytdm-lag-y', entry.lagY.toFixed(1) + 'px');
      } else if (entry._hasLag) {
        entry.lagX = 0;
        entry.lagY = 0;
        entry.lagVx = 0;
        entry.lagVy = 0;
        entry.el.classList.remove('ytdm-has-lag');
        entry.el.style.removeProperty('--ytdm-lag-x');
        entry.el.style.removeProperty('--ytdm-lag-y');
        entry._hasLag = false;
      }
      x = entry.x;

      // Khi bình luận đã tương tác xong hoàn toàn (không ghim/kéo/ném, tốc độ & scale 3D đã hòa mượt về chuẩn)
      // → neo lại tọa độ và bàn giao trả về GPU Compositor Thread để giải phóng CPU!
      if (!entry.pinned && !entry.dragging && !entry.throwing && !entry.inPanel && !entry._hasLag
        && !rec.mine && entry.speedMul >= 0.998 && Math.abs((entry.curScale ?? rec.scale) - rec.scale) < 0.002) {
        this._commitEntryPosition(entry, t, true);
        entry.engaged = false;
      }
    } else {
      // Bình luận bay đều bình thường (không tua phi tuyến, không giảm/tăng tốc quán tính pause/play, không phải bình luận vừa phóng) → chạy hoàn toàn trên GPU Compositor!
      const canUseGpu = !rec.mine && !this._scrubActive && !this._coastActive
        && Math.abs((entry.curScale ?? rec.scale) - rec.scale) < 0.002;
      if (canUseGpu && this._syncGpuFlight(entry, rec, t, videoPlaying, rate)) {
        return;
      }
      if (entry.gpuAnim) this._stopGpuAnim(entry, t, false);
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

  /* Khởi tạo sóng tua phi tuyến có độ trễ lần lượt 0.01s (10ms) giữa từng bình luận.
   * Nếu đang tua dở (spam tua tiến/lùi hoặc đổi hướng liên tục), giữ nguyên lịch sử quỹ đạo & delay
   * để mọi bình luận đảo chiều cực mượt theo đúng quán tính non-linear! */
  _beginScrubWave(nowMs) {
    if (!this._scrubActive) {
      this._scrubActive = true;
      this._scrubHistory = [
        { ms: nowMs - 450, t: this._displayTime },
        { ms: nowMs, t: this._displayTime },
      ];
      this._scrubDelays.clear();
      // Xáo trộn ngẫu nhiên thứ tự các bình luận đang hiển thị (mỗi bình luận lệch bậc 0.01s = 10ms)
      const active = Array.from(this.els.values())
        .filter((e) => e && e.rec && !e.inPanel);
      for (let i = active.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = active[i];
        active[i] = active[j];
        active[j] = tmp;
      }
      const STEP_MS = 10;
      const MAX_DELAY_MS = 280;
      let maxD = 0;
      for (let i = 0; i < active.length; i++) {
        const d = Math.min(MAX_DELAY_MS, i * STEP_MS);
        this._scrubDelays.set(active[i].rec.key, d);
        if (d > maxD) maxD = d;
      }
      this._scrubMaxDelayMs = maxD;
    }
  }

  _getScrubDelayMs(rec) {
    let d = this._scrubDelays.get(rec.key);
    if (d !== undefined) return d;
    // Bình luận mới bay vào trong lúc đang tua: gán delay ngẫu nhiên theo bội số 0.01s (0..210ms)
    d = Math.floor(Math.random() * 22) * 10;
    this._scrubDelays.set(rec.key, d);
    if (d > this._scrubMaxDelayMs) this._scrubMaxDelayMs = d;
    return d;
  }

  _sampleScrubTime(targetMs) {
    const hist = this._scrubHistory;
    const len = hist.length;
    if (!len) return this._displayTime;
    if (targetMs <= hist[0].ms) return hist[0].t;
    if (targetMs >= hist[len - 1].ms) return hist[len - 1].t;
    for (let i = len - 1; i >= 1; i--) {
      const b = hist[i];
      const a = hist[i - 1];
      if (targetMs >= a.ms) {
        const span = b.ms - a.ms;
        const frac = span > 0.001 ? (targetMs - a.ms) / span : 1;
        return a.t + (b.t - a.t) * frac;
      }
    }
    return hist[0].t;
  }

  _tick(now) {
    this.raf = 0;
    if (this._destroyed || document.hidden) return;
    const ts = typeof now === 'number' ? now : performance.now();
    const dt = this._lastTickTs ? Math.min(0.05, Math.max(0, (ts - this._lastTickTs) / 1000)) : 0.016;
    this._lastTickTs = ts;

    const isAd = this.player.classList.contains('ad-showing');
    const hidden = !this.settings.enabled || isAd;
    if (hidden) {
      if (!this.hiddenState) {
        this.hiddenState = true;
        this._pendingFlashIn = false;
        this._stopDim();
        if (this.dimLayer) this.dimLayer.style.display = 'none';
        if (this.flareLayer) this.flareLayer.style.display = 'none';
        if (!isAd && this.els.size > 0) {
          // Tắt KiraDan: từng class layer của mọi bình luận lần lượt lóe flash trắng-xanh (giống chữ đáp vào) rồi tan biến kèm âm thanh tạch!
          this.closePinned(true);
          this._hideContextMenu();
          this._hideRepliesPanel();
          this._shattering = true;
          if (this._shatterTimer) clearTimeout(this._shatterTimer);
          const curT = Number.isFinite(this._displayTime) ? this._displayTime : (this.video.currentTime || 0);
          const isPlayingNow = Boolean(this.video && !this.video.paused && !this.video.ended);
          const rateNow = (this.video && this.video.playbackRate) || 1;
          const ordered = Array.from(this.els.values())
            .sort((a, b) => (a.y - b.y) || (a.x - b.x));
          const allPieces = [];
          for (const e of ordered) {
            // Đảm bảo MỌI bình luận đều tiếp tục bay ngang mượt trên GPU trong lúc từng class lóe flash biến mất!
            if (isPlayingNow) {
              if (e.gpuAnim) {
                try {
                  e.gpuAnim.playbackRate = rateNow;
                  if (e.gpuAnim.playState !== 'running') e.gpuAnim.play();
                } catch (_) { /* ignore */ }
              } else if (e.rec && !e.rec.mine && !e.engaged) {
                this._syncGpuFlight(e, e.rec, curT, true, rateNow);
              } else if (e.rec && typeof e.el.animate === 'function') {
                const startX = Number.isFinite(e.x) ? e.x : (this.W - (curT - e.rec.t0) * e.rec.v);
                const startY = Number.isFinite(e.y) ? e.y : e.rec.y;
                const sc = Math.round((e.curScale != null ? e.curScale : (e.rec.scale || 1)) * 1000) * 0.001;
                const endX = startX - (e.rec.v || 160) * rateNow * 1.0;
                try {
                  e.el.style.transform = '';
                  e.gpuAnim = e.el.animate(
                    [
                      { transform: `translate3d(${startX.toFixed(1)}px, ${startY.toFixed(1)}px, 0) scale(${sc})` },
                      { transform: `translate3d(${endX.toFixed(1)}px, ${startY.toFixed(1)}px, 0) scale(${sc})` },
                    ],
                    { duration: 1000, easing: 'linear', fill: 'forwards' },
                  );
                } catch (_) { /* ignore */ }
              }
            }
            e.el.style.pointerEvents = 'none';
            const card = e.el.querySelector('.ytdm-card');
            if (card) {
              card.style.transition = 'background-color 0.18s ease, box-shadow 0.18s ease, border-color 0.18s ease';
              card.style.background = 'transparent';
              card.style.boxShadow = 'none';
              card.style.borderColor = 'transparent';
            }
            const pieces = e.el.querySelectorAll(
              '.ytdm-avatar, .ytdm-name, .ytdm-badge, .ytdm-heart, .ytdm-time, .ytdm-like-btn, .ytdm-heart-btn, .ytdm-text, .ytdm-media, .ytdm-actions-wrap'
            );
            const list = pieces.length ? pieces : [e.el];
            for (let pi = 0; pi < list.length; pi++) {
              if (list[pi] && typeof list[pi].animate === 'function') {
                allPieces.push(list[pi]);
              }
            }
          }

          // Dàn đều nhịp flash-biến-mất theo tổng số layer (gọn trong tối đa ~420ms)
          const totalPieces = allPieces.length;
          const stepMs = totalPieces > 1 ? Math.min(38, Math.max(12, 380 / (totalPieces - 1))) : 0;
          const soundDelays = [];
          let lastSoundMs = -999;
          let maxDelay = 0;

          for (let i = 0; i < totalPieces; i++) {
            const pEl = allPieces[i];
            const delayMs = Math.round(i * stepMs);
            if (delayMs > maxDelay) maxDelay = delayMs;
            if (delayMs - lastSoundMs >= 34 && soundDelays.length < 18) {
              soundDelays.push(delayMs);
              lastSoundMs = delayMs;
            }
            pEl.animate([
              {
                opacity: 1,
                transform: 'scale(1)',
                filter: 'brightness(1) drop-shadow(0 0 0px rgba(255, 255, 255, 0))',
              },
              {
                opacity: 1,
                transform: 'scale(1.08)',
                filter: 'brightness(4.2) contrast(1.15) drop-shadow(0 0 8px rgba(255, 255, 255, 1)) drop-shadow(0 0 22px rgba(175, 235, 255, 1)) drop-shadow(0 0 38px rgba(110, 210, 255, 0.9))',
                offset: 0.24,
              },
              {
                opacity: 0,
                transform: 'scale(0.93)',
                filter: 'brightness(2.8) blur(6px) drop-shadow(0 0 26px rgba(160, 230, 255, 0.95))',
              },
            ], {
              duration: 230,
              delay: delayMs,
              easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
              fill: 'forwards',
            });
          }

          if (this.settings.soundEffects !== false && typeof ytdmSound !== 'undefined' && soundDelays.length) {
            ytdmSound.scheduleLetters(soundDelays);
          }

          this._shatterTimer = setTimeout(() => {
            this._shatterTimer = 0;
            this._shattering = false;
            if (this.hiddenState) {
              this.layer.style.display = 'none';
              this.clearEls();
            }
          }, maxDelay + 240);
        } else {
          this.layer.style.display = 'none';
          this.clearEls();
        }
      }
      return;
    }
    if (this.hiddenState) {
      this.hiddenState = false;
      if (this._shatterTimer) {
        clearTimeout(this._shatterTimer);
        this._shatterTimer = 0;
      }
      if (this._shattering) {
        this._shattering = false;
        this.clearEls();
      }
      this.layer.style.display = '';
      if (this.flareLayer) this.flareLayer.style.display = '';
      this._pendingFlashIn = true;
      this._forceTickOnce = true;
      this.measure(false);
    }
    if (!this.W) {
      this.measure(true);
      if (!this.W) return;
    }

    const rawT = this.video.currentTime;
    const rawPlaying = !this.video.paused && !this.video.ended && this.video.readyState >= 2;
    // Tạm dừng các CSS animation blur nền (như hiệu ứng ma trơi) khi video đang dừng hẳn
    const isPausedVisual = !rawPlaying && !this._coastActive && !this._scrubActive;
    if (isPausedVisual !== this._wasPausedVisual) {
      this._wasPausedVisual = isPausedVisual;
      this.layer.classList.toggle('is-paused', isPausedVisual);
    }
    // Khi vừa bấm Phát tiếp từ trạng thái Tạm dừng: chờ đúng khung hình đầu tiên video.currentTime thực sự chạy
    // rồi mới thả GPU animation để không bao giờ bị giật lùi trong 0.2–0.4s đầu lúc YouTube nạp bộ đệm âm thanh!
    let videoPlaying = rawPlaying;
    if (!rawPlaying) {
      this._pausedAtT = rawT;
    } else if (!Number.isNaN(this._pausedAtT)) {
      if (Math.abs(rawT - this._pausedAtT) < 0.001) {
        videoPlaying = false;
      } else {
        this._pausedAtT = NaN;
      }
    }
    const rate = this.video.playbackRate || 1;
    if (this._heatmapMorphing) this._stepHeatmapMorph(dt);
    const hmDotGliding = this._updateHeatmapDot(rawT, dt);
    const hmHoverGlowing = this._stepHeatmapHoverGlow(dt) || hmDotGliding;

    // Nếu tua tiến/lùi đột ngột mà chưa kịp qua sự kiện seeking → vẫn kích hoạt quán tính non-linear
    const rawDelta = rawT - this._lastVideoTime;
    if (Math.abs(rawDelta) >= 0.55) {
      if (this._coastActive) {
        this._displayVel = this._coastVel;
        this._coastActive = false;
        this._coastVel = 0;
      }
      const gap = rawT - this._displayTime;
      const MAX_VISUAL_GAP = 26;
      if (Math.abs(gap) > MAX_VISUAL_GAP) {
        this._displayTime = rawT - Math.sign(gap) * MAX_VISUAL_GAP;
      }
      if (!this._scrubActive) {
        for (const e of this.els.values()) {
          if (e.gpuAnim) this._stopGpuAnim(e, this._displayTime, false);
        }
      }
      this._beginScrubWave(ts);
    } else if (!this._scrubActive && this._lastRawPlaying !== null && rawPlaying !== this._lastRawPlaying) {
      // Chuyển trạng thái Pause ↔ Play: dừng mượt dần bằng quán tính (không khựng đột ngột)
      // và khi nhấn Phát tiếp thì tăng tốc mượt dần trở lại tốc độ chuẩn (kể cả khi spam Space liên tục)
      for (const e of this.els.values()) {
        if (e.gpuAnim) this._stopGpuAnim(e, this._displayTime, false);
      }
      if (!this._coastActive) {
        this._coastVel = this._lastRawPlaying ? rate : 0;
      }
      this._coastActive = true;
      this._forceTickOnce = true;
    }
    this._lastRawPlaying = rawPlaying;
    this._lastVideoTime = rawT;

    const baseVel = videoPlaying ? rate : 0;
    let t = rawT;
    let scrubMinT = rawT;
    let scrubMaxT = rawT;
    if (this._scrubActive) {
      // Non-linear continuous critically-damped spring với tần số thích ứng khoảng cách:
      // spam tua <10s / >10s hay đảo chiều liên tục đều giữ nguyên quán tính mượt như benchmark!
      const steps = dt > 0.018 ? 2 : 1;
      const h = dt / steps;
      for (let s = 0; s < steps; s++) {
        const diff = rawT - this._displayTime;
        const omega = 8.4 + Math.min(4.6, Math.sqrt(Math.abs(diff)) * 1.15);
        const acc = omega * omega * diff - 2.0 * omega * (this._displayVel - baseVel);
        this._displayVel += acc * h;
        this._displayTime += this._displayVel * h;
      }
      this._scrubHistory.push({ ms: ts, t: this._displayTime });
      const keepSince = ts - 420;
      while (this._scrubHistory.length > 2 && this._scrubHistory[1].ms < keepSince) {
        this._scrubHistory.shift();
      }
      const tailT = this._scrubMaxDelayMs > 0
        ? this._sampleScrubTime(ts - this._scrubMaxDelayMs)
        : this._displayTime;
      scrubMinT = Math.min(this._displayTime, tailT);
      scrubMaxT = Math.max(this._displayTime, tailT);

      if (
        Math.abs(rawT - this._displayTime) < 0.012 &&
        Math.abs(rawT - tailT) < 0.012 &&
        Math.abs(this._displayVel - baseVel) < 0.06
      ) {
        this._displayTime = rawT;
        this._displayVel = baseVel;
        this._scrubActive = false;
        this._scrubHistory.length = 0;
        this._scrubDelays.clear();
        this._scrubMaxDelayMs = 0;
      }
      t = this._displayTime;
    } else if (this._coastActive) {
      // Quán tính phanh mượt khi Pause (rate → 0) & tăng tốc mượt khi Play (0 → rate)
      // Tích phân phanh (+rate/k) và tích phân tăng tốc (-rate/k) triệt tiêu nhau hoàn hảo → không lệch mốc thời gian!
      const targetVel = rawPlaying ? rate : 0;
      const k = 7.5;
      this._coastVel += (targetVel - this._coastVel) * (1 - Math.exp(-k * dt));
      this._displayTime += this._coastVel * dt;

      if (rawPlaying) {
        if (videoPlaying) {
          const frac = Math.min(1, this._coastVel / Math.max(0.1, rate));
          this._displayTime += (rawT - this._displayTime) * Math.min(1, dt * 4.0) * frac * frac;
        }
        if (
          videoPlaying &&
          Math.abs(this._coastVel - rate) < 0.015 &&
          Math.abs(rawT - this._displayTime) < 0.025
        ) {
          this._displayTime = rawT;
          this._coastVel = rate;
          this._coastActive = false;
        }
      } else if (this._coastVel < 0.012) {
        this._coastVel = 0;
        this._coastActive = false;
      }
      this._displayVel = this._coastVel;
      t = this._displayTime;
    } else {
      if (videoPlaying || Math.abs(rawT - this._displayTime) > 0.45) {
        this._displayTime = rawT;
      }
      this._displayVel = baseVel;
      t = this._displayTime;
      const playChanged = videoPlaying !== this._lastGpuPlaying || rate !== this._lastGpuRate;
      if (!this._forceTickOnce && !playChanged && !this.pinnedKey && this.userLayout.length === 0) {
        let anyEngaged = false;
        for (const e of this.els.values()) {
          if (e.engaged || !e.gpuAnim) { anyEngaged = true; break; }
        }
        if (!anyEngaged) {
          // Video đang dừng hẳn & không còn hiệu ứng: NGỦ rAF hoàn toàn (0% CPU, tự thức dậy ngay khi Play/Seek/Click)!
          if (!rawPlaying && !videoPlaying && !this._heatmapMorphing && !hmHoverGlowing && this._lastIdleT === t && this._lastIdleLayoutLen === this.layout.length) {
            return;
          }
          // Video đang phát đều: GPU Compositor tự vẽ 60-240 FPS, CPU chỉ quét spawn/dọn mỗi 60ms (~16Hz)
          if (videoPlaying && (ts - this._lastGpuScanMs) < 60) {
            this.raf = requestAnimationFrame(this._tick);
            return;
          }
        }
      }
    }
    this.raf = requestAnimationFrame(this._tick);
    this._forceTickOnce = false;
    this._lastGpuScanMs = ts;
    this._lastGpuPlaying = videoPlaying;
    this._lastGpuRate = rate;
    this._lastIdleT = (videoPlaying || this._scrubActive || this._coastActive) ? NaN : t;
    this._lastIdleLayoutLen = this.layout.length;

    const L = this.layout;
    const frame = ++this.frame;

    let lo = 0;
    let hi = L.length;
    const winMinT = this._scrubActive ? scrubMinT : t;
    const winMaxT = this._scrubActive ? scrubMaxT : t;
    const from = winMinT - this.maxDur;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (L[m].t0 < from) lo = m + 1;
      else hi = m;
    }
    for (let i = lo; i < L.length && L[i].t0 <= winMaxT; i++) {
      const rec = L[i];
      if (winMinT >= rec.t1) continue;
      const itemT = this._scrubActive ? this._sampleScrubTime(ts - this._getScrubDelayMs(rec)) : t;
      if (rec.t0 <= itemT && itemT < rec.t1) {
        this._show(rec, itemT, frame, dt, videoPlaying, rate);
      }
    }
    for (const r of this.userLayout) {
      const itemT = this._scrubActive ? this._sampleScrubTime(ts - this._getScrubDelayMs(r)) : t;
      if (r.t0 <= itemT && itemT < r.t1) {
        this._show(r, itemT, frame, dt, videoPlaying, rate);
      }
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

    // Khi vừa bật lại KiraDan: chạy hiệu ứng lóe flash trắng-xanh xuất hiện từng class layer kèm âm thanh tạch tương tự lúc tắt!
    if (this._pendingFlashIn) {
      this._pendingFlashIn = false;
      if (this.els.size > 0) {
        const ordered = Array.from(this.els.values())
          .sort((a, b) => (a.y - b.y) || (a.x - b.x));
        const allPieces = [];
        for (const e of ordered) {
          const pieces = e.el.querySelectorAll(
            '.ytdm-avatar, .ytdm-name, .ytdm-badge, .ytdm-heart, .ytdm-time, .ytdm-like-btn, .ytdm-heart-btn, .ytdm-text, .ytdm-media, .ytdm-actions-wrap'
          );
          const list = pieces.length ? pieces : [e.el];
          for (let pi = 0; pi < list.length; pi++) {
            if (list[pi] && typeof list[pi].animate === 'function') {
              allPieces.push(list[pi]);
            }
          }
        }
        const totalPieces = allPieces.length;
        const stepMs = totalPieces > 1 ? Math.min(38, Math.max(12, 380 / (totalPieces - 1))) : 0;
        const soundDelays = [];
        let lastSoundMs = -999;
        for (let i = 0; i < totalPieces; i++) {
          const pEl = allPieces[i];
          const delayMs = Math.round(i * stepMs);
          if (delayMs - lastSoundMs >= 34 && soundDelays.length < 18) {
            soundDelays.push(delayMs);
            lastSoundMs = delayMs;
          }
          pEl.animate([
            {
              opacity: 0,
              transform: 'scale(0.93)',
              filter: 'brightness(2.8) blur(6px) drop-shadow(0 0 26px rgba(160, 230, 255, 0.95))',
            },
            {
              opacity: 1,
              transform: 'scale(1.08)',
              filter: 'brightness(4.2) contrast(1.15) drop-shadow(0 0 8px rgba(255, 255, 255, 1)) drop-shadow(0 0 22px rgba(175, 235, 255, 1)) drop-shadow(0 0 38px rgba(110, 210, 255, 0.9))',
              offset: 0.32,
            },
            {
              opacity: 1,
              transform: 'scale(1)',
              filter: 'brightness(1) drop-shadow(0 0 0px rgba(255, 255, 255, 0))',
            },
          ], {
            duration: 260,
            delay: delayMs,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
            fill: 'backwards',
          });
        }
        if (this.settings.soundEffects !== false && typeof ytdmSound !== 'undefined' && soundDelays.length) {
          ytdmSound.scheduleLetters(soundDelays);
        }
      }
    }
  }

  destroy() {
    this._destroyed = true;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    if (this._shatterTimer) {
      clearTimeout(this._shatterTimer);
      this._shatterTimer = 0;
    }
    this.ro.disconnect();
    if (this._adObserver) this._adObserver.disconnect();
    if (this._hmControlsObs) this._hmControlsObs.disconnect();
    this.video.removeEventListener('seeking', this._onSeeking);
    if (this._wakeVideoEvts && this._onWake) {
      for (const ev of this._wakeVideoEvts) {
        this.video.removeEventListener(ev, this._onWake);
      }
    }
    if (this._onWake) document.removeEventListener('visibilitychange', this._onWake);
    if (this._onLayerPointerDown) {
      this.layer.removeEventListener('pointerdown', this._onLayerPointerDown, { capture: true });
    }
    this.clearEls();
    this._stopDim();
    this._hideContextMenu();
    this._hideRepliesPanel();
    if (this.ctxMenu) this.ctxMenu.remove();
    if (this.repliesPanel) this.repliesPanel.remove();
    if (this.dimLayer) this.dimLayer.remove();
    this.layer.remove();
    if (this.flareLayer) this.flareLayer.remove();
    if (this._heatmapBarBox && this._onHeatmapMove) {
      if (this._onHeatmapEnter) this._heatmapBarBox.removeEventListener('pointerenter', this._onHeatmapEnter);
      this._heatmapBarBox.removeEventListener('pointermove', this._onHeatmapMove);
      this._heatmapBarBox.removeEventListener('pointerleave', this._onHeatmapLeave);
    }
    if (this._heatmapTip) this._heatmapTip.remove();
    if (this._heatmapWrap) this._heatmapWrap.remove();
  }
}
