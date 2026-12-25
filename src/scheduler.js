/*
 * Chọn & xếp lịch bình luận cho toàn bộ thời lượng video — kiểu TĂNG DẦN:
 * mỗi khi tải xong một trang bình luận, chúng được xếp ngay vào lịch nên
 * bình luận chạy luôn trong lúc vẫn đang tải tiếp.
 *
 *  1. Số bình luận mục tiêu N = thời lượng (phút) × mật độ → chia video thành N ô thời gian.
 *  2. Bình luận có mốc thời gian ("2:15 đoạn này hay") đặt đúng mốc đó
 *     (ưu tiên nhiều like, tối đa ~45% N, tối đa 3 bình luận / ô). Bình luận có ≥3 mốc
 *     (danh sách timeline) bị bỏ qua.
 *  3. Bình luận còn lại lấp vào ô trống theo thứ tự ưu tiên:
 *       a) các ô ngay phía trước vị trí đang xem (90 giây tới) → có bình luận chạy ngay;
 *       b) các ô còn lại theo dãy "rải đều" (van der Corput) → dù tải được bao nhiêu
 *          bình luận thì chúng cũng phủ đều cả video, không dồn một chỗ;
 *       c) các ô đã qua (dùng khi người xem tua lùi).
 *  4. Bình luận đã xếp thì giữ nguyên thời điểm → không bị nhảy khi có thêm trang mới.
 */

function ytdmHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function ytdmRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* Nghịch đảo cơ số 2 (van der Corput) — dãy rải đều trên [0, 1). */
function ytdmVdc(n) {
  let v = 0;
  let denom = 1;
  while (n > 0) {
    denom *= 2;
    v += (n & 1) / denom;
    n >>= 1;
  }
  return v;
}

/* Sắp xếp danh sách sao cho mọi đoạn đầu đều rải đều trên cả danh sách. */
function ytdmSpreadOrder(list) {
  const M = list.length;
  if (M <= 2) return list.slice();
  const used = new Uint8Array(M);
  const out = [];
  for (let k = 0; out.length < M && k < M * 4; k++) {
    const i = Math.floor(ytdmVdc(k) * M);
    if (!used[i]) { used[i] = 1; out.push(list[i]); }
  }
  for (let i = 0; i < M; i++) if (!used[i]) out.push(list[i]);
  return out;
}

const YTDM_TS_RE = /(^|[^\d:])(?:(\d{1,2}):)?(\d{1,2}):([0-5]\d)(?![\d:])/g;

function ytdmNormalizeDigits(str) {
  return String(str || '')
    .replace(/[\uFF10-\uFF19]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFF10 + 48))
    .replace(/\uFF1A/g, ':');
}

function ytdmExtractTimestamps(text) {
  const norm = ytdmNormalizeDigits(text);
  const out = [];
  YTDM_TS_RE.lastIndex = 0;
  let m;
  while ((m = YTDM_TS_RE.exec(norm))) {
    const h = m[2] ? +m[2] : 0;
    const mi = +m[3];
    const s = +m[4];
    if (m[2] && mi > 59) continue;
    out.push(h * 3600 + mi * 60 + s);
  }
  return out;
}

function ytdmCleanText(text, maxChars) {
  let t = String(text || '').normalize('NFC').replace(/\s+/g, ' ').trim();
  // Bỏ mã emoji tuỳ chỉnh của YouTube, vd ":face-blue-smiling:" ":_channelEmoji:"
  t = t.replace(/:(?=[^:\s]*[a-z])[a-z0-9_-]{2,}:/gi, '').replace(/\s+/g, ' ').trim();
  const chars = Array.from(t);
  if (chars.length > maxChars) t = chars.slice(0, Math.max(1, maxChars - 1)).join('').trimEnd() + '…';
  return t;
}

class YtdmScheduleBuilder {
  constructor(duration, opts, seedKey) {
    this.duration = duration;
    this.opts = { ...opts };
    this.rng = ytdmRng(ytdmHash(String(seedKey)));
    this.start = Math.min(2, duration * 0.03);
    this.end = Math.max(this.start + 1, duration - Math.min(5, duration * 0.04));
    this.N = ytdmTargetCount(duration, opts.density);
    this.slotLen = (this.end - this.start) / this.N;
    this.slotUse = new Uint16Array(this.N);
    this.tsBuckets = new Map(); // mỗi cửa sổ 3 giây cho phép dồn sóng highlight tối đa 60 bình luận mốc thời gian
    this.maxPerTsBucket = 60;
    this.maxTimed = 2000;
    this.timedCount = 0;
    this.filledSlots = 0;
    this.seenText = new Set();
    this.consumed = 0;
    this.items = [];
    this._sorted = null;
  }

  _slotOf(t) {
    return Math.max(0, Math.min(this.N - 1, Math.floor((t - this.start) / this.slotLen)));
  }

  _freeOrder(now) {
    const soon = now + 0.6;
    const maxNear = Math.min(6, Math.max(2, Math.round(this.opts.density / 5)));
    const near = [];
    const far = [];
    const past = [];
    for (let i = 0; i < this.N; i++) {
      if (this.slotUse[i]) continue;
      const s0 = this.start + i * this.slotLen;
      const s1 = s0 + this.slotLen;
      if (s1 <= soon) past.push(i);
      else if (near.length < maxNear) near.push(i);
      else far.push(i);
    }
    return [...near, ...ytdmSpreadOrder(far), ...ytdmSpreadOrder(past)];
  }

  /* Thêm các bình luận mới (phần chưa xử lý của mảng `comments`).
   * - Pha chính (extraOnly = false): xếp cả bình luận mốc thời gian lẫn bình luận thường cho đủ mật độ N.
   * - Pha tải phụ nền (extraOnly = true): ưu tiên gom tối đa bình luận mốc thời gian (và bình luận được
   *   chủ kênh tim / bình luận chủ kênh) để trộn lẫn vào dòng chạy tạo cao trào highlight khắp video. */
  add(comments, now = 0, extraOnly = false) {
    const batch = comments.slice(this.consumed);
    this.consumed = comments.length;
    if (!batch.length) return 0;
    const o = this.opts;
    const allowExtraTimed = !extraOnly || o.extraIncludeTimestamps !== false;
    const allowExtraMedia = !extraOnly || o.extraIncludeMedia !== false;
    const allowExtraText = !extraOnly || o.extraIncludeText !== false;
    const timed = [];
    const untimed = [];
    const specialExtra = [];

    for (const c of batch) {
      const text = ytdmCleanText(c.text, o.maxChars);
      const image = o.showMedia && c.image ? c.image : null;
      if (!text && !image) continue;
      const key = (text || '').toLowerCase() + '|' + (image ? image.url : '');
      if (this.seenText.has(key)) continue;
      this.seenText.add(key);

      let ts = (c.timestamps && c.timestamps.length) ? c.timestamps.slice() : [];
      if (!ts.length) ts = ytdmExtractTimestamps(c.text || '');
      ts = ts.filter((t) => Number.isFinite(t) && t >= 0 && t < this.duration - 1);
      if (o.useTimestamps && ts.length >= 6) continue; // danh sách tracklist quá dài → bỏ

      const item = {
        id: c.id,
        text,
        fullText: String(c.text || '').normalize('NFC').trim() || text,
        image,
        author: c.author,
        avatar: c.avatar,
        isCreator: !!c.isCreator,
        isHearted: !!c.isHearted,
        isVerified: !!c.isVerified,
        isArtist: !!c.isArtist,
        likes: c.likes || 0,
        isLiked: !!c.isLiked,
        likeAction: c.likeAction || null,
        unlikeAction: c.unlikeAction || null,
        heartAction: c.heartAction || null,
        unheartAction: c.unheartAction || null,
        canHeart: !!c.canHeart,
        publishedTime: c.publishedTime || '',
        replyCount: Number(c.replyCount) || 0,
        repliesToken: c.repliesToken || null,
        replyCreateParams: c.replyCreateParams || null,
        reportEndpoint: c.reportEndpoint || null,
        links: Array.isArray(c.links) ? c.links.slice() : [],
        time: 0,
      };
      if (o.useTimestamps && ts.length >= 1) {
        if (!allowExtraTimed) continue;
        item.time = Math.max(0.3, ts[0] + 0.4);
        item.timed = true;
        timed.push(item);
      } else if (extraOnly && (item.isHearted || item.isCreator || item.image)) {
        const keepSpecial = item.image ? allowExtraMedia : allowExtraText;
        if (keepSpecial) specialExtra.push(item);
      } else {
        if (allowExtraText) untimed.push(item);
      }
    }

    let added = 0;
    timed.sort((a, b) => b.likes - a.likes);
    for (const it of timed) {
      if (this.timedCount >= this.maxTimed) break;
      const bucket = Math.floor(it.time / 3);
      const bCount = this.tsBuckets.get(bucket) || 0;
      if (bCount >= this.maxPerTsBucket) continue;

      // Giữ độ lệch thời gian sát nhau (0–0.55s) khi nhiều bình luận trùng cùng 1 mốc highlight
      // để chúng xuất hiện gần như đồng thời và tự động đè dần xuống các làn dưới phủ khắp màn hình
      if (bCount > 0) {
        const stagger = this.rng() * 0.55;
        it.time = Math.min(this.duration - 0.8, it.time + stagger);
      }

      const i = this._slotOf(it.time);
      this.tsBuckets.set(bucket, bCount + 1);
      if (this.slotUse[i] === 0) this.filledSlots++;
      this.slotUse[i]++;
      this.timedCount++;
      this.items.push(it);
      added++;
    }

    // Pha tải phụ nền: trộn thêm các bình luận đặc biệt (được tim / chủ kênh / ảnh GIF) vào dòng chạy
    if (extraOnly && specialExtra.length) {
      const capSpecial = Math.max(8, Math.min(48, Math.round(this.N * 0.25)));
      if (!this._specialExtraCount) this._specialExtraCount = 0;
      const soon = now + 1.2;
      for (const it of specialExtra) {
        if (this._specialExtraCount >= capSpecial) break;
        const remain = Math.max(1, this.end - Math.max(this.start, soon));
        it.time = Math.min(this.end - 0.5, Math.max(this.start, soon) + this.rng() * remain);
        this.items.push(it);
        this._specialExtraCount++;
        added++;
      }
    }

    if (untimed.length && this.filledSlots < this.N) {
      for (let i = untimed.length - 1; i > 0; i--) {
        const j = Math.floor(this.rng() * (i + 1));
        [untimed[i], untimed[j]] = [untimed[j], untimed[i]];
      }
      const order = this._freeOrder(now);
      const soon = now + 0.6;
      const n = Math.min(order.length, untimed.length);
      for (let k = 0; k < n; k++) {
        const slot = order[k];
        const it = untimed[k];
        this.slotUse[slot] = 1;
        this.filledSlots++;
        const s0 = this.start + slot * this.slotLen;
        let t = s0 + (0.1 + this.rng() * 0.8) * this.slotLen;
        if (s0 + this.slotLen > soon && t < soon) t = soon + this.rng() * 0.3;
        it.time = t;
        this.items.push(it);
        added++;
      }
    } else if (extraOnly && untimed.length) {
      // Pha tải phụ nền: lấy thêm cả bình luận văn bản thường (ưu tiên nhiều like + rải đều từng đợt quét)
      // để trộn thêm vào phần video phía trước mà không dồn hết vào vài trang đầu
      const capTextExtra = Math.max(24, Math.min(450, Math.round(this.N * 0.45)));
      if (!this._textExtraCount) this._textExtraCount = 0;
      if (this._textExtraCount < capTextExtra) {
        untimed.sort((a, b) => b.likes - a.likes);
        const perBatch = Math.min(4, untimed.length, capTextExtra - this._textExtraCount);
        const soon = now + 1.2;
        const remain = Math.max(1, this.end - Math.max(this.start, soon));
        for (let k = 0; k < perBatch; k++) {
          const it = untimed[k];
          it.time = Math.min(this.end - 0.5, Math.max(this.start, soon) + this.rng() * remain);
          this.items.push(it);
          this._textExtraCount++;
          added++;
        }
      }
    }

    if (added) this._sorted = null;
    return added;
  }

  get full() {
    return this.filledSlots >= this.N;
  }

  schedule() {
    if (!this._sorted) this._sorted = this.items.slice().sort((a, b) => a.time - b.time);
    return this._sorted;
  }
}
