/*
 * Bộ máy âm thanh Web Audio cho KiraDan:
 *  - Phát âm thanh tức thì (0ms trễ) khi gửi bình luận ảo (posted_comment_ghost.wav)
 *    hoặc bình luận thật (posted_comment_real.wav).
 *  - Tự động hạ nhỏ âm lượng video YouTube theo đường cong sidechain ducking
 *    (hạ nhanh ~120ms xuống ~22% rồi hồi mượt trong ~600ms về âm lượng gốc).
 *  - Lên lịch phát liên tục chuỗi letter_text_01..04.wav khớp chính xác thời điểm
 *    từng chữ cái bay vào đáp xuống dòng bình luận.
 */
class YtdmSoundEngine {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.buffers = new Map();
    this._loadPromise = null;
    this._lastLetterIdx = -1;

    // Trạng thái ducking âm lượng video YouTube
    this._duckVideo = null;
    this._duckBaseVol = 1;
    this._duckLastApplied = -1;
    this._duckStart = 0;
    this._duckRaf = 0;

    this._onPageHide = () => this._restoreDuck();
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', this._onPageHide);
    }
  }

  _url(file) {
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.getURL === 'function') {
        return chrome.runtime.getURL('sounds/' + file);
      }
    } catch (_) { /* ignore */ }
    return null;
  }

  _ensureContext() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      this.ctx = new AC();
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -10;
      comp.knee.value = 12;
      comp.ratio.value = 6;
      comp.attack.value = 0.003;
      comp.release.value = 0.12;

      const master = this.ctx.createGain();
      master.gain.value = 1.0;
      master.connect(comp);
      comp.connect(this.ctx.destination);
      this.master = master;
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  /* Tải trước và giải mã toàn bộ 6 file WAV vào RAM (gọi sớm khi focus ô nhập). */
  warmUp() {
    const ctx = this._ensureContext();
    if (!ctx) return Promise.resolve();
    if (this._loadPromise) return this._loadPromise;

    const files = [
      ['ghost', 'posted_comment_ghost.wav'],
      ['real', 'posted_comment_real.wav'],
      ['peak', 'heatmap_peak.wav'],
      ['l0', 'letter_text_01.wav'],
      ['l1', 'letter_text_02.wav'],
      ['l2', 'letter_text_03.wav'],
      ['l3', 'letter_text_04.wav'],
    ];

    this._loadPromise = Promise.all(files.map(async ([key, file]) => {
      const url = this._url(file);
      if (!url) return;
      try {
        const res = await fetch(url);
        if (!res.ok) return;
        const arr = await res.arrayBuffer();
        const decoded = await ctx.decodeAudioData(arr);
        this.buffers.set(key, decoded);
      } catch (_) { /* ignore */ }
    }));

    return this._loadPromise;
  }

  _playBuffer(buf, when, gainVal = 1, playbackRate = 1) {
    if (!buf || !this.ctx || !this.master) return;
    try {
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = playbackRate;
      const g = this.ctx.createGain();
      g.gain.value = gainVal;
      src.connect(g);
      g.connect(this.master);
      src.start(Math.max(this.ctx.currentTime, when));
    } catch (_) { /* ignore */ }
  }

  /* Hạ nhỏ âm lượng video YouTube theo đường cong tự động (Attack 120ms → 22%, Release 600ms → 100%). */
  duckVideo(video) {
    if (!video || video.muted) return;
    const ATTACK_MS = 120;
    const RELEASE_MS = 600;
    const TOTAL_MS = ATTACK_MS + RELEASE_MS;
    const FLOOR = 0.22;

    if (this._duckVideo && this._duckVideo !== video) {
      this._restoreDuck();
    }

    if (!this._duckRaf) {
      const cur = Number(video.volume);
      if (!Number.isFinite(cur) || cur <= 0.005) return;
      this._duckVideo = video;
      this._duckBaseVol = cur;
      this._duckLastApplied = cur;
    } else if (this._duckLastApplied >= 0 && Math.abs(video.volume - this._duckLastApplied) > 0.025) {
      this._duckBaseVol = Math.max(0, Math.min(1, video.volume));
    }

    this._duckStart = performance.now();

    const step = (now) => {
      const v = this._duckVideo;
      if (!v || !v.isConnected) {
        this._duckRaf = 0;
        this._duckVideo = null;
        return;
      }
      // Nếu người dùng tự kéo thanh âm lượng trong lúc đang duck, tôn trọng mức mới của người dùng
      if (this._duckLastApplied >= 0 && Math.abs(v.volume - this._duckLastApplied) > 0.025) {
        this._duckBaseVol = Math.max(0, Math.min(1, v.volume));
      }

      const elapsed = now - this._duckStart;
      if (elapsed >= TOTAL_MS) {
        try { v.volume = Math.max(0, Math.min(1, this._duckBaseVol)); } catch (_) { /* ignore */ }
        this._duckRaf = 0;
        this._duckLastApplied = -1;
        this._duckVideo = null;
        return;
      }

      let factor;
      if (elapsed <= ATTACK_MS) {
        // Đường dốc hạ nhanh xuống đáy ngay tại đỉnh âm thanh đăng bình luận
        const t = elapsed / ATTACK_MS;
        factor = 1 - (1 - FLOOR) * t;
      } else {
        // Đường dốc hồi mượt về âm lượng gốc
        const t = (elapsed - ATTACK_MS) / RELEASE_MS;
        factor = FLOOR + (1 - FLOOR) * t;
      }

      const nextVol = Math.max(0, Math.min(1, this._duckBaseVol * factor));
      try {
        v.volume = nextVol;
        this._duckLastApplied = v.volume;
      } catch (_) { /* ignore */ }
      this._duckRaf = requestAnimationFrame(step);
    };

    if (this._duckRaf) cancelAnimationFrame(this._duckRaf);
    this._duckRaf = requestAnimationFrame(step);
  }

  _restoreDuck() {
    if (this._duckRaf) {
      cancelAnimationFrame(this._duckRaf);
      this._duckRaf = 0;
    }
    if (this._duckVideo && this._duckVideo.isConnected) {
      try {
        this._duckVideo.volume = Math.max(0, Math.min(1, this._duckBaseVol));
      } catch (_) { /* ignore */ }
    }
    this._duckVideo = null;
    this._duckLastApplied = -1;
  }

  /* Phát âm thanh khi nhấn Enter gửi bình luận (ảo = ghost, thật = real) kèm ducking âm thanh video. */
  playPost(isVirtual, video) {
    const key = isVirtual ? 'ghost' : 'real';
    const ctx = this._ensureContext();
    if (!ctx) return;

    const trigger = () => {
      const buf = this.buffers.get(key);
      if (!buf) return;
      this._playBuffer(buf, ctx.currentTime, 0.95, 1.0);
      if (video) this.duckVideo(video);
    };

    if (this.buffers.has(key)) {
      trigger();
    } else {
      this.warmUp().then(trigger);
    }
  }

  /* Phát liên tục từng tiếng letter_text_01..04.wav khớp với lúc từng chữ cái bay vào đáp xuống dòng bình luận. */
  scheduleLetters(delaysMs) {
    if (!Array.isArray(delaysMs) || !delaysMs.length) return;
    const ctx = this._ensureContext();
    if (!ctx) return;

    const MAX_TICKS = 42;
    let sorted = delaysMs.slice().filter((d) => Number.isFinite(d) && d >= 0).sort((a, b) => a - b);
    if (!sorted.length) return;
    if (sorted.length > MAX_TICKS) {
      const sampled = [];
      for (let i = 0; i < MAX_TICKS; i++) {
        const idx = Math.round((i * (sorted.length - 1)) / (MAX_TICKS - 1));
        sampled.push(sorted[idx]);
      }
      sorted = sampled;
    }

    const scheduleNow = () => {
      const avail = ['l0', 'l1', 'l2', 'l3'].map((k) => this.buffers.get(k)).filter(Boolean);
      if (!avail.length) return;
      const baseT = ctx.currentTime;
      let prevT = -1;
      for (let i = 0; i < sorted.length; i++) {
        let when = baseT + sorted[i] / 1000;
        // Giữ khoảng tách tối thiểu 24ms giữa 2 tiếng chữ kế tiếp để nghe tách rời giòn rõ
        if (prevT >= 0 && when < prevT + 0.024) when = prevT + 0.024;
        prevT = when;

        let idx = Math.floor(Math.random() * avail.length);
        if (avail.length > 1 && idx === this._lastLetterIdx) {
          idx = (idx + 1 + Math.floor(Math.random() * (avail.length - 1))) % avail.length;
        }
        this._lastLetterIdx = idx;

        const gain = 0.66 + Math.random() * 0.14;
        const rate = 0.96 + Math.random() * 0.09;
        this._playBuffer(avail[idx], when, gain, rate);
      }
    };

    if (this.buffers.has('l0')) {
      scheduleNow();
    } else {
      const t0 = performance.now();
      this.warmUp().then(() => {
        const spent = performance.now() - t0;
        sorted = sorted.map((d) => Math.max(0, d - spent));
        scheduleNow();
      });
    }
  }

  /* Phát âm thanh điểm cao trào nhất của sóng nhiệt Heatmap (heatmap_peak.wav). */
  playHeatmapPeak() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const trigger = () => {
      const buf = this.buffers.get('peak');
      if (buf) this._playBuffer(buf, ctx.currentTime + 0.002, 1.15, 1.0);
    };
    if (this.buffers.has('peak')) {
      trigger();
    } else {
      this.warmUp().then(trigger);
    }
  }
}

const ytdmSound = new YtdmSoundEngine();
