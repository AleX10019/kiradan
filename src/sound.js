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

  /* ===== Bộ âm thanh tổng hợp Web Audio cho Easter Egg thanh tiến trình mượn nút ===== */
  _makeNoiseBuf(ctx, durSec = 0.5) {
    const len = Math.max(1, Math.floor(ctx.sampleRate * durSec));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < len; i++) ch[i] = Math.random() * 2 - 1;
    return buf;
  }

  /* 1. Nhấc nút Like/Dislike lên biến thành thanh tiến trình: tiếng pop thủy tinh đàn hồi trượt cao */
  playBorrowMorph() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    try {
      const t = ctx.currentTime + 0.005;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(250, t);
      osc.frequency.exponentialRampToValueAtTime(640, t + 0.16);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.18, t + 0.025);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.21);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.22);

      // Chạm đích nẩy nhẹ ở 0.26s
      const osc2 = ctx.createOscillator();
      const g2 = ctx.createGain();
      osc2.type = 'triangle';
      osc2.frequency.setValueAtTime(780, t + 0.22);
      osc2.frequency.exponentialRampToValueAtTime(980, t + 0.30);
      g2.gain.setValueAtTime(0.0001, t + 0.22);
      g2.gain.linearRampToValueAtTime(0.09, t + 0.235);
      g2.gain.exponentialRampToValueAtTime(0.0001, t + 0.34);
      osc2.connect(g2);
      g2.connect(ctx.destination);
      osc2.start(t + 0.22);
      osc2.stop(t + 0.35);
    } catch (_) { /* ignore */ }
  }

  /* 2. Hút nút Đăng ký theo đường cong tăng tốc vào đầu thanh tiến trình + tiếng khóa từ tính khi đáp xuống */
  playSubSuction() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    try {
      const t = ctx.currentTime + 0.005;
      // Gió hút tăng tốc bandpass (chậm lúc đầu -> vút cao sắc)
      const noise = ctx.createBufferSource();
      noise.buffer = this._makeNoiseBuf(ctx, 0.56);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.value = 3.2;
      bp.frequency.setValueAtTime(220, t);
      bp.frequency.exponentialRampToValueAtTime(2600, t + 0.48);
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.0001, t);
      ng.gain.linearRampToValueAtTime(0.14, t + 0.22);
      ng.gain.linearRampToValueAtTime(0.22, t + 0.45);
      ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.54);
      noise.connect(bp);
      bp.connect(ng);
      ng.connect(ctx.destination);
      noise.start(t);
      noise.stop(t + 0.55);

      // Tiếng zip lực hút đồng bộ quỹ đạo
      const zip = ctx.createOscillator();
      const zg = ctx.createGain();
      zip.type = 'sine';
      zip.frequency.setValueAtTime(175, t);
      zip.frequency.exponentialRampToValueAtTime(340, t + 0.24);
      zip.frequency.exponentialRampToValueAtTime(1240, t + 0.49);
      zg.gain.setValueAtTime(0.0001, t);
      zg.gain.linearRampToValueAtTime(0.14, t + 0.18);
      zg.gain.exponentialRampToValueAtTime(0.0001, t + 0.52);
      zip.connect(zg);
      zg.connect(ctx.destination);
      zip.start(t);
      zip.stop(t + 0.53);

      // Tiếng "tinh!" khóa từ tính khi chấm sao chổi đáp trúng đầu thanh ở ~0.50s
      const ping = ctx.createOscillator();
      const pg = ctx.createGain();
      ping.type = 'sine';
      ping.frequency.setValueAtTime(1320, t + 0.49);
      ping.frequency.exponentialRampToValueAtTime(1760, t + 0.59);
      pg.gain.setValueAtTime(0.0001, t + 0.49);
      pg.gain.linearRampToValueAtTime(0.16, t + 0.505);
      pg.gain.exponentialRampToValueAtTime(0.0001, t + 0.72);
      ping.connect(pg);
      pg.connect(ctx.destination);
      ping.start(t + 0.49);
      ping.stop(t + 0.73);
    } catch (_) { /* ignore */ }
  }

  /* 3. Chạm ngưỡng 80% Hyperdrive Overdrive: âm nạp plasma trắng-xanh + 3 tia spark lấp lánh */
  playHyperOverdrive() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    try {
      const t = ctx.currentTime + 0.005;
      // Nạp năng lượng plasma tăng dần
      const hum = ctx.createOscillator();
      const hg = ctx.createGain();
      hum.type = 'triangle';
      hum.frequency.setValueAtTime(392, t);
      hum.frequency.exponentialRampToValueAtTime(784, t + 0.34);
      hg.gain.setValueAtTime(0.0001, t);
      hg.gain.linearRampToValueAtTime(0.11, t + 0.14);
      hg.gain.exponentialRampToValueAtTime(0.0001, t + 0.38);
      hum.connect(hg);
      hg.connect(ctx.destination);
      hum.start(t);
      hum.stop(t + 0.39);

      // 3 tiếng spark tinh thể lấp lánh nhẹ
      const freqs = [2093, 2637, 3136];
      for (let i = 0; i < freqs.length; i++) {
        const st = t + i * 0.085;
        const sp = ctx.createOscillator();
        const sg = ctx.createGain();
        sp.type = 'sine';
        sp.frequency.setValueAtTime(freqs[i], st);
        sg.gain.setValueAtTime(0.0001, st);
        sg.gain.linearRampToValueAtTime(0.065, st + 0.012);
        sg.gain.exponentialRampToValueAtTime(0.0001, st + 0.13);
        sp.connect(sg);
        sg.connect(ctx.destination);
        sp.start(st);
        sp.stop(st + 0.14);
      }
    } catch (_) { /* ignore */ }
  }

  /* 4. Hoàn tất 100% Supernova Warp Exit: bass punch gọn + hợp âm pha lê Cmaj9 tỏa sáng + bụi sao */
  playWarpSupernova() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    try {
      const t = ctx.currentTime + 0.005;
      // Sub-punch gọn đầy uy lực
      const sub = ctx.createOscillator();
      const subG = ctx.createGain();
      sub.type = 'sine';
      sub.frequency.setValueAtTime(135, t);
      sub.frequency.exponentialRampToValueAtTime(42, t + 0.14);
      subG.gain.setValueAtTime(0.0001, t);
      subG.gain.linearRampToValueAtTime(0.26, t + 0.012);
      subG.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
      sub.connect(subG);
      subG.connect(ctx.destination);
      sub.start(t);
      sub.stop(t + 0.24);

      // Hợp âm pha lê nở rộng (C6, E6, G6, D7)
      const chord = [1046.5, 1318.5, 1568.0, 2349.3];
      for (let i = 0; i < chord.length; i++) {
        const st = t + i * 0.022;
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = i === 0 ? 'triangle' : 'sine';
        osc.frequency.setValueAtTime(chord[i], st);
        g.gain.setValueAtTime(0.0001, st);
        g.gain.linearRampToValueAtTime(0.095 - i * 0.012, st + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, st + 0.56);
        osc.connect(g);
        g.connect(ctx.destination);
        osc.start(st);
        osc.stop(st + 0.58);
      }

      // Bụi sao cao tần tung tóe
      const dust = ctx.createBufferSource();
      dust.buffer = this._makeNoiseBuf(ctx, 0.36);
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.setValueAtTime(3800, t);
      const dg = ctx.createGain();
      dg.gain.setValueAtTime(0.0001, t);
      dg.gain.linearRampToValueAtTime(0.09, t + 0.025);
      dg.gain.exponentialRampToValueAtTime(0.0001, t + 0.34);
      dust.connect(hp);
      hp.connect(dg);
      dg.connect(ctx.destination);
      dust.start(t);
      dust.stop(t + 0.36);
    } catch (_) { /* ignore */ }
  }

  /* 5. Trả nút Like (& Đăng ký) bay về đúng chỗ: trượt êm xuống + tiếng đáp đàn hồi kép */
  playBorrowReturn(hasSub = false) {
    const ctx = this._ensureContext();
    if (!ctx) return;
    try {
      const t = ctx.currentTime + 0.005;
      const swoop = ctx.createOscillator();
      const sg = ctx.createGain();
      swoop.type = 'sine';
      swoop.frequency.setValueAtTime(620, t);
      swoop.frequency.exponentialRampToValueAtTime(290, t + 0.24);
      sg.gain.setValueAtTime(0.0001, t);
      sg.gain.linearRampToValueAtTime(0.12, t + 0.03);
      sg.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
      swoop.connect(sg);
      sg.connect(ctx.destination);
      swoop.start(t);
      swoop.stop(t + 0.29);

      // Tiếng đáp đàn hồi nút Like (và nút Đăng ký lệch 65ms)
      const lands = hasSub ? [0.34, 0.41] : [0.36];
      const freqs = [520, 660];
      for (let i = 0; i < lands.length; i++) {
        const lt = t + lands[i];
        const pop = ctx.createOscillator();
        const pg = ctx.createGain();
        pop.type = 'sine';
        pop.frequency.setValueAtTime(freqs[i], lt);
        pop.frequency.exponentialRampToValueAtTime(freqs[i] * 1.25, lt + 0.055);
        pg.gain.setValueAtTime(0.0001, lt);
        pg.gain.linearRampToValueAtTime(0.13, lt + 0.012);
        pg.gain.exponentialRampToValueAtTime(0.0001, lt + 0.11);
        pop.connect(pg);
        pg.connect(ctx.destination);
        pop.start(lt);
        pop.stop(lt + 0.12);
      }
    } catch (_) { /* ignore */ }
  }
}

const ytdmSound = new YtdmSoundEngine();
