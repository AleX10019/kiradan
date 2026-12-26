/*
 * Giao tiếp với InnerTube API nội bộ của YouTube (/youtubei/v1/next & /youtubei/v1/comment/create_comment),
 * KHÔNG cần API key.
 *  - Tải bình luận từng trang (≈20 bình luận/trang) cho tới khi đủ mật độ đã chọn.
 *  - Hỗ trợ xác thực SAPISIDHASH bằng cookie phiên hiện tại để lấy createCommentParams
 *    và đăng bình luận thật xuống dưới video khi người dùng nhấn Enter trên thanh điều khiển.
 */
const YTDM_FALLBACK_CLIENT_VERSION = '2.20241211.07.00';
const YTDM_MAX_PAGES_PER_CALL = 420;

function ytdmSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    if (signal) {
      signal.addEventListener('abort', () => {
        clearTimeout(t);
        reject(new DOMException('Aborted', 'AbortError'));
      }, { once: true });
    }
  });
}

/* Hỏi bridge.js (MAIN world). */
function ytdmBridge(type, timeout = 1500, data = null) {
  return new Promise((resolve) => {
    const id = Math.random().toString(36).slice(2) + Date.now().toString(36);
    const onMsg = (e) => {
      if (e.source !== window || !e.data || e.data.__ytdm !== 'res' || e.data.id !== id) return;
      window.removeEventListener('message', onMsg);
      clearTimeout(timer);
      resolve(e.data.payload);
    };
    const timer = setTimeout(() => {
      window.removeEventListener('message', onMsg);
      resolve(null);
    }, timeout);
    window.addEventListener('message', onMsg);
    window.postMessage({ __ytdm: 'req', id, type, data }, '*');
  });
}

function ytdmGetCookie(name) {
  if (typeof document === 'undefined' || !document.cookie) return '';
  const parts = document.cookie.split('; ');
  for (const p of parts) {
    const eq = p.indexOf('=');
    if (eq > 0 && p.slice(0, eq) === name) {
      try { return decodeURIComponent(p.slice(eq + 1)); } catch (_) { return p.slice(eq + 1); }
    }
  }
  return '';
}

async function ytdmSha1Hex(str) {
  const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(str));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function ytdmAuthHeader() {
  if (typeof crypto === 'undefined' || !crypto.subtle) return null;
  const origin = typeof location !== 'undefined' ? location.origin : 'https://www.youtube.com';
  const ts = Math.floor(Date.now() / 1000);
  const sapisid = ytdmGetCookie('SAPISID');
  const p1 = ytdmGetCookie('__Secure-1PAPISID');
  const p3 = ytdmGetCookie('__Secure-3PAPISID');
  const pairs = [
    ['SAPISIDHASH', sapisid || p3],
    ['SAPISID1PHASH', p1],
    ['SAPISID3PHASH', p3],
  ];
  const tokens = [];
  for (const [scheme, val] of pairs) {
    if (!val) continue;
    const hash = await ytdmSha1Hex(`${ts} ${val} ${origin}`);
    tokens.push(`${scheme} ${ts}_${hash}`);
  }
  return tokens.length ? tokens.join(' ') : null;
}

function ytdmFindKey(obj, key, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 60) return undefined;
  if (Object.prototype.hasOwnProperty.call(obj, key)) return obj[key];
  for (const k in obj) {
    const v = obj[k];
    if (v && typeof v === 'object') {
      const r = ytdmFindKey(v, key, depth + 1);
      if (r !== undefined) return r;
    }
  }
  return undefined;
}

function ytdmFindNode(obj, pred, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 60) return null;
  if (!Array.isArray(obj) && pred(obj)) return obj;
  for (const k in obj) {
    const v = obj[k];
    if (v && typeof v === 'object') {
      const r = ytdmFindNode(v, pred, depth + 1);
      if (r) return r;
    }
  }
  return null;
}

function ytdmParseCount(s) {
  if (typeof s === 'number') return s;
  if (!s) return 0;
  const m = String(s).replace(/,/g, '').match(/([\d.]+)\s*([KMB])?/i);
  if (!m) return 0;
  const mult = { K: 1e3, M: 1e6, B: 1e9 }[(m[2] || '').toUpperCase()] || 1;
  return Math.round(parseFloat(m[1]) * mult) || 0;
}

function ytdmTimestampsFromRuns(runs, videoId) {
  const out = [];
  for (const r of runs || []) {
    const cmd = r && r.onTap && r.onTap.innertubeCommand;
    const we = (cmd && cmd.watchEndpoint)
      || (r && r.navigationEndpoint && r.navigationEndpoint.watchEndpoint);
    if (we && we.startTimeSeconds != null && (!we.videoId || we.videoId === videoId)) {
      const sec = Number(we.startTimeSeconds);
      if (Number.isFinite(sec) && sec >= 0) out.push(sec);
      continue;
    }
    const seek = cmd && cmd.seekToVideoTimestampCommand;
    if (seek && seek.offsetFromVideoStartMilliseconds != null) {
      const sec = Number(seek.offsetFromVideoStartMilliseconds) / 1000;
      if (Number.isFinite(sec) && sec >= 0) out.push(sec);
    }
  }
  return out;
}

/*
 * Tìm ảnh / GIF đính kèm trong bình luận (vd attachment.commentImageAttachmentViewModel.image,
 * attachmentRuns hoặc commentSurfaceEntityPayload). Bỏ qua avatar, emoji, huy hiệu và ảnh nhỏ.
 */
const YTDM_MEDIA_SKIP = /avatar|author|emoji|badge|icon|heart|creator|sponsor|toolbar|commandRuns|styleRuns|decorationRuns|channelThumbnail/i;
const YTDM_EMOJI_URL = /\/emoji\/|yt_emoji|=w(?:16|24|32|48)-h(?:16|24|32|48)|=s(?:16|24|32|48)\b/i;
const YTDM_ANIM_URL = /\.gif(\?|$)|tenor\.com|giphy\.com|animated|anim/i;

function ytdmExtractImage(...roots) {
  let best = null;
  const pick = (url, w, h) => {
    if (typeof url !== 'string' || !url || YTDM_EMOJI_URL.test(url)) return;
    if (!/^https?:|^\/\//.test(url)) return;
    w = +w || 0;
    h = +h || 0;
    if ((w && w < 64) || (h && h < 64)) return;
    const anim = YTDM_ANIM_URL.test(url) ? 1 : 0;
    const area = w * h;
    if (!best || anim > best.anim || (anim === best.anim && area > best.area)) {
      best = { url, w, h, anim, area };
    }
  };
  const consider = (list) => {
    for (const s of list) {
      if (s && typeof s.url === 'string') pick(s.url, s.width, s.height);
    }
  };
  const MEDIA_KEY = /image|attach|media|photo|gif|sticker|shared|post/i;
  const URL_KEY = /^(image|gif|animated|media|sticker|photo).*url$/i;
  const walk = (obj, depth, hit) => {
    if (!obj || typeof obj !== 'object' || depth > 12) return;
    if (Array.isArray(obj)) { for (const v of obj) walk(v, depth + 1, hit); return; }
    if (hit && Array.isArray(obj.sources)) consider(obj.sources);
    if (hit && Array.isArray(obj.thumbnails)) consider(obj.thumbnails);
    for (const k in obj) {
      if (k === 'sources' || k === 'thumbnails' || YTDM_MEDIA_SKIP.test(k)) continue;
      const v = obj[k];
      if (typeof v === 'string') {
        if (URL_KEY.test(k) || (hit && k === 'url')) pick(v, obj.width, obj.height);
      } else if (v && typeof v === 'object') {
        walk(v, depth + 1, hit || MEDIA_KEY.test(k));
      }
    }
  };
  for (const r of roots) {
    if (!r) continue;
    const known = r.attachment || r.imageAttachment || r.commentImageAttachmentViewModel || r.postImage;
    if (known) walk(known, 0, true);
  }
  if (!best) for (const r of roots) walk(r, 0, false);
  if (!best) return null;
  const url = best.url.startsWith('//') ? 'https:' + best.url : best.url;
  return { url, w: best.w, h: best.h };
}

function ytdmExtractLinks(text, commandRuns) {
  const out = [];
  const seen = new Set();
  const push = (raw) => {
    if (!raw || typeof raw !== 'string') return;
    let u = raw.trim().replace(/[),.;!?]+$/, '');
    if (!/^https?:\/\//i.test(u)) return;
    if (seen.has(u)) return;
    seen.add(u);
    out.push(u);
  };
  for (const r of commandRuns || []) {
    const cmd = r && r.onTap && r.onTap.innertubeCommand;
    const ue = (cmd && cmd.urlEndpoint) || (r && r.navigationEndpoint && r.navigationEndpoint.urlEndpoint);
    if (ue && ue.url) {
      let url = ue.url;
      // Giải mã link redirect của YouTube (/redirect?...&q=https%3A%2F%2F...)
      try {
        const parsed = new URL(url, 'https://www.youtube.com');
        if (parsed.pathname === '/redirect' && parsed.searchParams.get('q')) {
          url = parsed.searchParams.get('q');
        }
      } catch (_) { /* ignore */ }
      push(url);
    }
  }
  const re = /https?:\/\/[^\s<>"'`]+/gi;
  let m;
  while ((m = re.exec(String(text || '')))) {
    push(m[0]);
  }
  return out;
}

/* Định dạng mới: commentEntityPayload trong frameworkUpdates. */
function ytdmFromEntity(p, videoId, ...extras) {
  const props = p.properties || {};
  const content = props.content || {};
  const author = p.author || {};
  const toolbar = p.toolbar || {};
  const text = content.content || '';
  // Chỉ quét ảnh trên payload chính & viewModel (bỏ qua toolbar/surface payload rất lớn để không nghẽn main thread)
  const mediaRoots = [p];
  for (const ex of extras) {
    if (!ex || typeof ex !== 'object') continue;
    if (ex.engagementToolbarStateEntityPayload || ex.engagementToolbarSurfaceEntityPayload) continue;
    mediaRoots.push(ex);
  }
  const image = ytdmExtractImage(...mediaRoots);
  if (!text && !image) return null;
  const avatarSrc = p.avatar && p.avatar.image && p.avatar.image.sources && p.avatar.image.sources[0];

  let isHearted = false;
  let isLiked = false;
  let likeAction = null;
  let unlikeAction = null;
  let heartAction = null;
  let unheartAction = null;
  let replyCreateParams = null;
  let reportEndpoint = null;

  const isHeartedStr = (v) => {
    if (v === true) return true;
    if (typeof v !== 'string') return false;
    const u = v.toUpperCase();
    return u.includes('HEARTED') && !u.includes('UNHEARTED');
  };
  const isLikedStr = (v) => {
    if (v === true) return true;
    if (typeof v !== 'string') return false;
    const u = v.toUpperCase();
    return u.includes('LIKED') && !u.includes('DISLIKED') && !u.includes('UNLIKED') && !u.includes('INDIFFERENT');
  };

  if (isHeartedStr(toolbar.heartState) || isHeartedStr(p.heartState)) isHearted = true;
  if (isLikedStr(toolbar.likeState) || isLikedStr(p.likeState)) isLiked = true;

  for (const ex of extras) {
    if (!ex || typeof ex !== 'object') continue;
    const ts = ex.engagementToolbarStateEntityPayload;
    if (ts) {
      // YouTube trả về TOOLBAR_HEART_STATE_HEARTED (người xem) hoặc TOOLBAR_HEART_STATE_HEARTED_EDITABLE (chính chủ kênh)
      if (isHeartedStr(ts.heartState)) isHearted = true;
      if (isLikedStr(ts.likeState)) isLiked = true;
    } else if (isHeartedStr(ex.heartState)) {
      isHearted = true;
    }
    if (isLikedStr(ex.likeState)) {
      isLiked = true;
    }

    const surf = ex.engagementToolbarSurfaceEntityPayload || ex.commentSurfaceEntityPayload;
    if (surf && typeof surf === 'object') {
      if (!likeAction && surf.likeCommand) {
        const ic = surf.likeCommand.innertubeCommand;
        likeAction = (ic && ic.performCommentActionEndpoint && ic.performCommentActionEndpoint.action) || null;
      }
      if (!unlikeAction && surf.unlikeCommand) {
        const ic = surf.unlikeCommand.innertubeCommand;
        unlikeAction = (ic && ic.performCommentActionEndpoint && ic.performCommentActionEndpoint.action) || null;
      }
      if (!heartAction && surf.heartCommand) {
        const ic = surf.heartCommand.innertubeCommand;
        heartAction = (ic && ic.performCommentActionEndpoint && ic.performCommentActionEndpoint.action) || null;
      }
      if (!unheartAction && surf.unheartCommand) {
        const ic = surf.unheartCommand.innertubeCommand;
        unheartAction = (ic && ic.performCommentActionEndpoint && ic.performCommentActionEndpoint.action) || null;
      }
      if (!replyCreateParams && surf.replyCommand) {
        const rp = ytdmFindKey(surf.replyCommand, 'createReplyParams');
        if (typeof rp === 'string' && rp) replyCreateParams = rp;
      }
      // Lấy nguyên vẹn object command gốc chứa getReportFormEndpoint từ commentSurfaceEntityPayload
      if (!reportEndpoint && ex.commentSurfaceEntityPayload) {
        const repNode = ytdmFindNode(ex.commentSurfaceEntityPayload, (n) => n.getReportFormEndpoint && n.getReportFormEndpoint.params);
        if (repNode) reportEndpoint = repNode;
      }
    }
    if (!reportEndpoint && (ex.actionMenu || ex.menu)) {
      const repNode = ytdmFindNode(ex.actionMenu || ex.menu, (n) => n.getReportFormEndpoint && n.getReportFormEndpoint.params);
      if (repNode) reportEndpoint = repNode;
    }
  }
  const isArtist = !!author.isArtist;
  const isVerified = !!author.isVerified;
  const rawLikes = isLiked
    ? (toolbar.likeCountLiked || toolbar.likeCountNotliked || '')
    : (toolbar.likeCountNotliked || toolbar.likeCountLiked || '');
  const replyCount = ytdmParseCount(toolbar.replyCount || '');

  return {
    id: props.commentId || p.key || text || (image && image.url),
    text,
    image,
    author: author.displayName || '',
    avatar: author.avatarThumbnailUrl || (avatarSrc && avatarSrc.url) || '',
    likes: ytdmParseCount(rawLikes),
    isLiked,
    likeAction,
    unlikeAction,
    heartAction,
    unheartAction,
    canHeart: Boolean(heartAction || unheartAction),
    publishedTime: props.publishedTime || '',
    replyCount,
    repliesToken: null,
    replyCreateParams,
    reportEndpoint,
    links: ytdmExtractLinks(text, content.commandRuns),
    isCreator: !!author.isCreator,
    isHearted,
    isVerified,
    isArtist,
    timestamps: ytdmTimestampsFromRuns(content.commandRuns, videoId),
  };
}

/* Định dạng cũ: commentRenderer. */
function ytdmFromRenderer(r, videoId) {
  const ct = r.contentText || {};
  const text = ct.simpleText || (ct.runs || []).map((x) => x.text).join('');
  const image = ytdmExtractImage(r);
  if (!text && !image) return null;
  const thumbs = (r.authorThumbnail && r.authorThumbnail.thumbnails) || [];
  const vc = r.voteCount || {};
  const pt = r.publishedTimeText || {};
  const publishedTime = pt.simpleText || (pt.runs || []).map((x) => x.text).join('');

  const actions = r.actionButtons && r.actionButtons.commentActionButtonsRenderer;
  const heartR = actions && actions.creatorHeart && actions.creatorHeart.creatorHeartRenderer;
  const isHearted = !!(heartR && heartR.isHearted);
  const heartAction = (heartR && heartR.heartEndpoint && heartR.heartEndpoint.performCommentActionEndpoint && heartR.heartEndpoint.performCommentActionEndpoint.action) || null;
  const unheartAction = (heartR && heartR.unheartEndpoint && heartR.unheartEndpoint.performCommentActionEndpoint && heartR.unheartEndpoint.performCommentActionEndpoint.action) || null;
  const likeBtn = actions && actions.likeButton && actions.likeButton.toggleButtonRenderer;
  const likeAction = likeBtn && likeBtn.defaultServiceEndpoint
    && likeBtn.defaultServiceEndpoint.performCommentActionEndpoint
    && likeBtn.defaultServiceEndpoint.performCommentActionEndpoint.action || null;
  const unlikeAction = likeBtn && likeBtn.toggledServiceEndpoint
    && likeBtn.toggledServiceEndpoint.performCommentActionEndpoint
    && likeBtn.toggledServiceEndpoint.performCommentActionEndpoint.action || null;
  const replyCreateParams = (actions && actions.replyButton && ytdmFindKey(actions.replyButton, 'createReplyParams')) || null;
  const repEp = r.actionMenu ? ytdmFindKey(r.actionMenu, 'getReportFormEndpoint') : null;
  const reportEndpoint = repEp && repEp.params ? { getReportFormEndpoint: repEp } : null;

  let isVerified = false;
  let isArtist = false;
  for (const b of r.authorBadges || []) {
    const mb = b && b.metadataBadgeRenderer;
    if (!mb) continue;
    const st = String(mb.style || '');
    const ic = String((mb.icon && mb.icon.iconType) || '');
    if (st === 'BADGE_STYLE_TYPE_VERIFIED_ARTIST' || ic === 'OFFICIAL_ARTIST_BADGE' || ic === 'MUSIC') {
      isArtist = true;
    } else if (st === 'BADGE_STYLE_TYPE_VERIFIED' || ic === 'CHECK_CIRCLE_THICK' || ic === 'CHECK') {
      isVerified = true;
    }
  }

  return {
    id: r.commentId || text || (image && image.url),
    text,
    image,
    author: (r.authorText && (r.authorText.simpleText || (r.authorText.runs || []).map((x) => x.text).join(''))) || '',
    avatar: thumbs.length ? thumbs[thumbs.length - 1].url : '',
    likes: ytdmParseCount(vc.simpleText || (vc.runs || []).map((x) => x.text).join('')),
    isLiked: !!(r.isLiked || (likeBtn && likeBtn.isToggled)),
    likeAction,
    unlikeAction,
    heartAction,
    unheartAction,
    canHeart: Boolean(heartAction || unheartAction),
    publishedTime,
    replyCount: Number(r.replyCount) || 0,
    repliesToken: null,
    replyCreateParams: typeof replyCreateParams === 'string' ? replyCreateParams : null,
    reportEndpoint,
    links: ytdmExtractLinks(text, ct.runs),
    isCreator: !!r.authorIsChannelOwner,
    isHearted,
    isVerified,
    isArtist,
    timestamps: ytdmTimestampsFromRuns(ct.runs, videoId),
  };
}

/* Phân tích chuỗi số lượng bình luận của YouTube ("1,842 bình luận", "1.8K", "35 N", "1.8万", "1.8천") sang số nguyên. */
function ytdmParseCompactCount(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return Math.round(raw);
  if (typeof raw !== 'string') return 0;
  const s = raw.replace(/\u00A0/g, ' ').trim();
  if (!s) return 0;
  // Khớp số kèm hậu tố rút gọn đa ngôn ngữ (K/M/B, N/Tr tiếng Việt, 千/万/萬/亿/億, 천/만/억)
  const m = s.match(/(\d+(?:[.,\s]\d+)*)\s*(k|m|b|tr|n|nghìn|triệu|tỷ|천|만|억|千|万|萬|亿|億)?/i);
  if (!m) return 0;
  let numStr = m[1].replace(/\s+/g, '');
  const unit = (m[2] || '').toLowerCase();
  let mul = 1;
  if (unit === 'k' || unit === 'n' || unit === 'nghìn' || unit === '천' || unit === '千') mul = 1e3;
  else if (unit === '万' || unit === '萬' || unit === '만') mul = 1e4;
  else if (unit === 'm' || unit === 'tr' || unit === 'triệu') mul = 1e6;
  else if (unit === '亿' || unit === '億' || unit === '억') mul = 1e8;
  else if (unit === 'b' || unit === 'tỷ') mul = 1e9;

  if (mul > 1) {
    numStr = numStr.replace(',', '.');
    const val = Number.parseFloat(numStr);
    return Number.isFinite(val) && val > 0 ? Math.round(val * mul) : 0;
  }
  // Không có hậu tố: bỏ dấu phân cách hàng nghìn (dấu phẩy hoặc dấu chấm theo nhóm 3 chữ số)
  const digits = numStr.replace(/[.,]/g, '');
  const val = Number.parseInt(digits, 10);
  return Number.isFinite(val) && val > 0 ? val : 0;
}

function ytdmTextOf(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (typeof node.simpleText === 'string') return node.simpleText;
  if (Array.isArray(node.runs)) return node.runs.map((r) => (r && r.text) || '').join('');
  return '';
}

/* Trích xuất tổng số bình luận thực tế của video từ phản hồi InnerTube (ưu tiên số chính xác trong commentsHeaderRenderer). */
function ytdmExtractTotalCommentCount(data) {
  const hdr = ytdmFindKey(data, 'commentsHeaderRenderer');
  if (hdr) {
    const exactTxt = ytdmTextOf(hdr.countText) || ytdmTextOf(hdr.commentsCount);
    const n = ytdmParseCompactCount(exactTxt);
    if (n > 0) return { count: n, exact: true };
  }
  const entry = ytdmFindKey(data, 'commentsEntryPointHeaderRenderer');
  if (entry) {
    const n = ytdmParseCompactCount(ytdmTextOf(entry.commentCount));
    if (n > 0) return { count: n, exact: false };
  }
  const panel = ytdmFindNode(data, (n) => n.engagementPanelSectionListRenderer
    && n.engagementPanelSectionListRenderer.panelIdentifier === 'engagement-panel-comments-section');
  if (panel) {
    const titleHdr = ytdmFindKey(panel, 'engagementPanelTitleHeaderRenderer');
    if (titleHdr) {
      const n = ytdmParseCompactCount(ytdmTextOf(titleHdr.contextualInfo));
      if (n > 0) return { count: n, exact: false };
    }
  }
  return { count: 0, exact: false };
}

function ytdmFindCommentsToken(data) {
  const sec = ytdmFindNode(data, (n) => n.itemSectionRenderer
    && (n.itemSectionRenderer.sectionIdentifier === 'comment-item-section'
      || n.itemSectionRenderer.targetId === 'comments-section'));
  let cmd = sec && ytdmFindKey(sec, 'continuationCommand');
  if (!cmd || !cmd.token) {
    const panel = ytdmFindNode(data, (n) => n.engagementPanelSectionListRenderer
      && n.engagementPanelSectionListRenderer.panelIdentifier === 'engagement-panel-comments-section');
    cmd = panel && ytdmFindKey(panel, 'continuationCommand');
  }
  return (cmd && cmd.token) || null;
}

/* Lấy createCommentParams và ảnh đại diện người dùng hiện tại từ commentSimpleboxRenderer. */
function ytdmExtractCreateMeta(data) {
  const box = ytdmFindKey(data, 'commentSimpleboxRenderer');
  const params = (box && ytdmFindKey(box, 'createCommentParams'))
    || ytdmFindKey(data, 'createCommentParams')
    || null;
  let avatar = '';
  let author = '';
  if (box) {
    const thumbs = (box.authorThumbnail && box.authorThumbnail.thumbnails) || [];
    if (thumbs.length) avatar = thumbs[thumbs.length - 1].url || '';
    if (box.authorText) {
      author = box.authorText.simpleText || (box.authorText.runs || []).map((x) => x.text).join('');
    }
  }
  return {
    createParams: typeof params === 'string' && params ? params : null,
    avatar,
    author,
  };
}

function ytdmExtractNewestToken(data) {
  const sortMenu = ytdmFindKey(data, 'sortFilterSubMenuRenderer');
  const items = sortMenu && Array.isArray(sortMenu.subMenuItems) ? sortMenu.subMenuItems : [];
  // subMenuItems[0] = Top comments (hay bị YouTube cắt trần ~1000-1500), subMenuItems[1] = Newest first (đủ toàn bộ bình luận)
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (!it || it.selected) continue;
    const cmd = it.serviceEndpoint && it.serviceEndpoint.continuationCommand;
    if (cmd && cmd.token) return cmd.token;
  }
  return null;
}

function ytdmParsePage(data, videoId) {
  const comments = [];
  let next = null;
  const meta = ytdmExtractCreateMeta(data);
  const newestToken = ytdmExtractNewestToken(data);

  const entities = new Map();
  const allEntities = new Map();
  const mutations = (data && data.frameworkUpdates && data.frameworkUpdates.entityBatchUpdate
    && data.frameworkUpdates.entityBatchUpdate.mutations) || [];
  for (const m of mutations) {
    if (m && m.entityKey && m.payload) allEntities.set(m.entityKey, m.payload);
    const p = m && m.payload && m.payload.commentEntityPayload;
    if (!p) continue;
    if (m.entityKey) entities.set(m.entityKey, p);
    if (p.key) entities.set(p.key, p);
  }

  const endpoints = [
    ...((data && data.onResponseReceivedEndpoints) || []),
    ...((data && data.onResponseReceivedActions) || []),
  ];
  const used = new Set();
  const parseViewModel = (vm, extraObj) => {
    const key = vm && vm.commentKey;
    if (!key || !entities.has(key)) return null;
    const entity = entities.get(key);
    used.add(entity);
    const extras = [vm];
    if (extraObj) extras.push(extraObj);
    const tsKey = (entity.properties && entity.properties.toolbarStateKey)
      || entity.toolbarStateKey
      || (vm && vm.toolbarStateKey);
    if (tsKey && allEntities.has(tsKey)) extras.push(allEntities.get(tsKey));
    const surfKey = (entity.properties && entity.properties.toolbarSurfaceKey)
      || entity.toolbarSurfaceKey
      || (vm && vm.toolbarSurfaceKey)
      || (vm && vm.commentSurfaceKey);
    if (surfKey && allEntities.has(surfKey)) extras.push(allEntities.get(surfKey));
    if (vm) {
      for (const vk of Object.keys(vm)) {
        if (vk !== 'commentKey' && vk !== 'toolbarStateKey' && vk !== 'toolbarSurfaceKey' && vk.endsWith('Key')
          && typeof vm[vk] === 'string' && allEntities.has(vm[vk])) {
          extras.push(allEntities.get(vm[vk]));
        }
      }
    }
    return ytdmFromEntity(entity, videoId, ...extras);
  };

  for (const ep of endpoints) {
    const items = (ep.reloadContinuationItemsCommand && ep.reloadContinuationItemsCommand.continuationItems)
      || (ep.appendContinuationItemsAction && ep.appendContinuationItemsAction.continuationItems)
      || [];
    for (const it of items) {
      if (it.commentThreadRenderer) {
        const ctr = it.commentThreadRenderer;
        const vm = ctr.commentViewModel && ctr.commentViewModel.commentViewModel;
        let c = null;
        if (vm) {
          c = parseViewModel(vm);
        } else if (ctr.comment && ctr.comment.commentRenderer) {
          c = ytdmFromRenderer(ctr.comment.commentRenderer, videoId);
        }
        if (c) {
          if (!c.reportEndpoint) {
            const repNode = ytdmFindNode(ctr, (n) => n.getReportFormEndpoint && n.getReportFormEndpoint.params);
            if (repNode) c.reportEndpoint = repNode;
          }
          // Lấy continuation token của danh sách phản hồi (nếu bình luận có phản hồi)
          const repCont = ctr.replies && ytdmFindKey(ctr.replies, 'continuationCommand');
          if (repCont && repCont.token) c.repliesToken = repCont.token;
          if (!c.replyCount && ctr.replies && ctr.replies.commentRepliesRenderer) {
            const vmBtn = ctr.replies.commentRepliesRenderer.viewReplies;
            const txt = vmBtn && (ytdmFindKey(vmBtn, 'simpleText') || ytdmFindKey(vmBtn, 'title'));
            if (txt) {
              const parsed = ytdmParseCount(txt);
              if (parsed > 0) c.replyCount = parsed;
            }
          }
          if (!c.replyCount && c.repliesToken) c.replyCount = 1;
          comments.push(c);
        }
      } else if (it.commentViewModel) {
        // Phản hồi (reply) trong trang continuation trả trực tiếp commentViewModel
        const c = parseViewModel(it.commentViewModel);
        if (c) comments.push(c);
      } else if (it.commentRenderer) {
        const c = ytdmFromRenderer(it.commentRenderer, videoId);
        if (c) comments.push(c);
      } else if (it.continuationItemRenderer) {
        const cmd = ytdmFindKey(it.continuationItemRenderer, 'continuationCommand');
        if (cmd && cmd.token) next = cmd.token;
      }
    }
  }

  // Dự phòng: nếu cấu trúc thay đổi, dùng thẳng các entity bình luận.
  if (!comments.length && entities.size) {
    for (const p of new Set(entities.values())) {
      if (used.has(p)) continue;
      const tsKey = (p.properties && p.properties.toolbarStateKey) || p.toolbarStateKey;
      const c = ytdmFromEntity(p, videoId, tsKey ? allEntities.get(tsKey) : null);
      if (c) comments.push(c);
    }
  }
  return { comments, next, meta, newestToken };
}

/* Bộ nhớ bình luận cho 1 video, có thể tải tiếp và đăng bình luận mới. */
class YtdmCommentStore {
  constructor(videoId) {
    this.videoId = videoId;
    this.items = [];
    this.seen = new Set();
    this.token = null;
    this.newestToken = null;
    this._usedNewest = false;
    this.createParams = null;
    this.userAvatar = '';
    this.userAuthor = '';
    this.started = false;
    this.exhausted = false;
    this.disabled = false;
    this.initialized = false;
  }

  async _init() {
    if (this.initialized) return;
    const cfg = (await ytdmBridge('config')) || {};
    let rawCtx = cfg.context && typeof cfg.context === 'object' ? JSON.parse(JSON.stringify(cfg.context)) : null;
    if (!rawCtx || !rawCtx.client) {
      rawCtx = { client: { clientName: 'WEB', clientVersion: cfg.clientVersion || YTDM_FALLBACK_CLIENT_VERSION } };
    }
    const readCtx = JSON.parse(JSON.stringify(rawCtx));
    readCtx.client.hl = 'en'; // để định dạng số like ổn định (1.2K...)
    this.rawContext = rawCtx;
    this.context = readCtx;
    this.apiKey = cfg.apiKey || null;
    this.clientVersion = rawCtx.client.clientVersion || YTDM_FALLBACK_CLIENT_VERSION;
    this.sessionIndex = cfg.sessionIndex || '0';
    this.delegatedSessionId = cfg.delegatedSessionId || null;
    this.visitorData = cfg.visitorData || null;
    this.loggedIn = !!cfg.loggedIn;
    this.initialized = true;
  }

  async _headers(withAuth) {
    const headers = {
      'Content-Type': 'application/json',
      'X-YouTube-Client-Name': '1',
      'X-YouTube-Client-Version': this.clientVersion,
      'X-Origin': typeof location !== 'undefined' ? location.origin : 'https://www.youtube.com',
    };
    if (this.visitorData) headers['X-Goog-Visitor-Id'] = this.visitorData;
    if (withAuth) {
      const auth = await ytdmAuthHeader();
      if (auth) {
        headers.Authorization = auth;
        headers['X-Goog-AuthUser'] = this.sessionIndex;
        if (this.delegatedSessionId) headers['X-Goog-PageId'] = this.delegatedSessionId;
      }
    }
    return headers;
  }

  async _call(body, signal, endpoint = '/youtubei/v1/next', useRawContext = false) {
    const url = endpoint + '?prettyPrint=false' + (this.apiKey ? '&key=' + encodeURIComponent(this.apiKey) : '');
    const payload = JSON.stringify({ context: useRawContext ? this.rawContext : this.context, ...body });
    const maxAttempts = endpoint === '/youtubei/v1/next' ? 3 : 1;
    let lastStatus = 0;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const headers = await this._headers(true);
      const res = await fetch(url, {
        method: 'POST',
        credentials: 'same-origin',
        signal,
        headers,
        body: payload,
      });
      if (res.ok) return res.json();
      lastStatus = res.status;
      if ((res.status >= 500 || res.status === 429) && attempt + 1 < maxAttempts) {
        await ytdmSleep(600 * (attempt + 1), signal);
        continue;
      }
      throw new Error('InnerTube HTTP ' + res.status);
    }
    throw new Error('InnerTube HTTP ' + lastStatus);
  }

  async _ensureStarted(signal) {
    if (this.started) return;
    if (!this._startPromise) {
      this._startPromise = (async () => {
        await this._init();
        const first = await this._call({ videoId: this.videoId }, signal);
        const meta = ytdmExtractCreateMeta(first);
        if (meta.createParams) this.createParams = meta.createParams;
        if (meta.avatar) this.userAvatar = meta.avatar;
        if (meta.author) this.userAuthor = meta.author;
        const tot = ytdmExtractTotalCommentCount(first);
        if (tot.count > 0 && (!this.totalCountExact || tot.exact)) {
          this.totalCommentCount = tot.count;
          this.totalCountExact = tot.exact;
        }
        this.token = ytdmFindCommentsToken(first);
        this.started = true;
        if (!this.token) {
          this.exhausted = true;
          this.disabled = true;
        }
      })().finally(() => { this._startPromise = null; });
    }
    await this._startPromise;
  }

  _absorbPage(data) {
    const { comments, next, meta, newestToken } = ytdmParsePage(data, this.videoId);
    if (meta.createParams && !this.createParams) this.createParams = meta.createParams;
    if (meta.avatar && !this.userAvatar) this.userAvatar = meta.avatar;
    if (meta.author && !this.userAuthor) this.userAuthor = meta.author;
    if (!this.totalCountExact) {
      const tot = ytdmExtractTotalCommentCount(data);
      if (tot.count > 0 && (!this.totalCommentCount || tot.exact)) {
        this.totalCommentCount = tot.count;
        this.totalCountExact = tot.exact;
      }
    }
    if (newestToken && !this.newestToken && !this._usedNewest) {
      this.newestToken = newestToken;
    }
    for (const c of comments) {
      if (this.seen.has(c.id)) continue;
      this.seen.add(c.id);
      this.items.push(c);
    }
    if (next) {
      this.token = next;
    } else if (this.newestToken && !this._usedNewest) {
      // Hết luồng "Bình luận hàng đầu" (YouTube thường cắt trần ở ~1.000–1.500 bình luận dù video có 35k comment):
      // tự động chuyển nối tiếp sang luồng "Mới nhất xếp trước" (khử trùng bằng this.seen) để quét tiếp đủ hạn mức!
      this.token = this.newestToken;
      this.newestToken = null;
      this._usedNewest = true;
    } else {
      this.token = null;
      this.exhausted = true;
    }
  }

  /* Tải cho tới khi có ít nhất `target` bình luận (hoặc hết bình luận). */
  async fetchUntil(target, signal, onProgress, delayMs = 150, tolerateErrors = false) {
    await this._ensureStarted(signal);
    let pages = 0;
    let consecutiveErrs = 0;
    while (!this.exhausted && this.items.length < target && pages < YTDM_MAX_PAGES_PER_CALL) {
      let data;
      try {
        data = await this._call({ continuation: this.token }, signal);
        consecutiveErrs = 0;
      } catch (err) {
        if (err && err.name === 'AbortError') throw err;
        if (!tolerateErrors || ++consecutiveErrs >= 3) throw err;
        await ytdmSleep(900 * consecutiveErrs, signal);
        continue;
      }
      this._absorbPage(data);
      pages++;
      if (onProgress && onProgress(this.items.length, target) === false) break;
      if (!this.exhausted && this.items.length < target) await ytdmSleep(delayMs, signal);
    }
    return this.items;
  }

  /* Đăng bình luận thật xuống dưới video YouTube qua /youtubei/v1/comment/create_comment. */
  async postComment(commentText, signal) {
    await this._init();
    const auth = await ytdmAuthHeader();
    if (!auth) {
      return { ok: false, reasonKey: 'errNotLoggedIn' };
    }
    if (!this.createParams) {
      await this._ensureStarted(signal);
      if (!this.createParams && !this.exhausted && this.token) {
        const data = await this._call({ continuation: this.token }, signal);
        this._absorbPage(data);
      }
    }
    if (!this.createParams) {
      return {
        ok: false,
        reasonKey: this.disabled ? 'errCommentsDisabled' : 'errNoPermission',
      };
    }

    const res = await this._call(
      { commentText, createCommentParams: this.createParams },
      signal,
      '/youtubei/v1/comment/create_comment',
      true,
    );

    const status = res && res.actionResult && res.actionResult.status;
    if (status && status !== 'STATUS_SUCCEEDED') {
      const feedback = res.actionResult.feedbackText;
      const msg = feedback && (feedback.simpleText || (feedback.runs || []).map((x) => x.text).join(''));
      return msg ? { ok: false, reason: msg } : { ok: false, reasonKey: 'errRejected' };
    }

    // Trích tên hiển thị (@handle) & avatar thật từ bình luận vừa được YouTube tạo
    let author = this.userAuthor;
    let avatar = this.userAvatar;
    let commentId = null;
    const entity = ytdmFindKey(res, 'commentEntityPayload');
    if (entity) {
      const parsed = ytdmFromEntity(entity, this.videoId);
      if (parsed) {
        if (parsed.author) author = parsed.author;
        if (parsed.avatar) avatar = parsed.avatar;
        commentId = parsed.id;
      }
    } else {
      const cr = ytdmFindKey(res, 'commentRenderer');
      if (cr) {
        const parsed = ytdmFromRenderer(cr, this.videoId);
        if (parsed) {
          if (parsed.author) author = parsed.author;
          if (parsed.avatar) avatar = parsed.avatar;
          commentId = parsed.id;
        }
      }
    }
    if (author) this.userAuthor = author;
    if (avatar) this.userAvatar = avatar;
    return { ok: true, author, avatar, commentId };
  }

  /* Thích / bỏ thích bình luận thật qua /youtubei/v1/comment/perform_comment_action. */
  async toggleLike(comment, wantLike, signal) {
    await this._init();
    const auth = await ytdmAuthHeader();
    if (!auth) return { ok: false, reasonKey: 'errNotLoggedIn' };
    const action = wantLike ? comment.likeAction : comment.unlikeAction;
    if (!action) return { ok: false, reasonKey: 'errNoPermission' };
    const res = await this._call(
      { actions: [action] },
      signal,
      '/youtubei/v1/comment/perform_comment_action',
      true,
    );
    const results = (res && res.actionResults) || [];
    const failed = results.find((r) => r && r.status && r.status !== 'STATUS_SUCCEEDED');
    if (failed) return { ok: false, reasonKey: 'errRejected' };
    return { ok: true };
  }

  /* Thả tim / bỏ tim của chủ kênh (Creator Heart) qua /youtubei/v1/comment/perform_comment_action. */
  async toggleHeart(comment, wantHeart, signal) {
    await this._init();
    const auth = await ytdmAuthHeader();
    if (!auth) return { ok: false, reasonKey: 'errNotLoggedIn' };
    const action = wantHeart ? comment.heartAction : comment.unheartAction;
    if (!action) return { ok: false, reasonKey: 'errNoPermission' };
    const res = await this._call(
      { actions: [action] },
      signal,
      '/youtubei/v1/comment/perform_comment_action',
      true,
    );
    const results = (res && res.actionResults) || [];
    const failed = results.find((r) => r && r.status && r.status !== 'STATUS_SUCCEEDED');
    if (failed) return { ok: false, reasonKey: 'errRejected' };
    return { ok: true };
  }

  /* Tải từng trang phản hồi cho bình luận qua /youtubei/v1/next (hỗ trợ nhiều người trả lời). */
  async fetchReplies(token, signal) {
    await this._init();
    if (!token) return { replies: [], next: null };
    const data = await this._call({ continuation: token }, signal);
    const parsed = ytdmParsePage(data, this.videoId);
    return { replies: parsed.comments || [], next: parsed.next || null };
  }

  /* Đăng phản hồi thật cho 1 bình luận qua /youtubei/v1/comment/create_comment_reply. */
  async postReply(createReplyParams, commentText, signal) {
    await this._init();
    const auth = await ytdmAuthHeader();
    if (!auth) return { ok: false, reasonKey: 'errNotLoggedIn' };
    if (!createReplyParams) return { ok: false, reasonKey: 'errNoPermission' };
    const res = await this._call(
      { commentText, createReplyParams },
      signal,
      '/youtubei/v1/comment/create_comment_reply',
      true,
    );
    const status = res && res.actionResult && res.actionResult.status;
    if (status && status !== 'STATUS_SUCCEEDED') {
      const feedback = res.actionResult.feedbackText;
      const msg = feedback && (feedback.simpleText || (feedback.runs || []).map((x) => x.text).join(''));
      return msg ? { ok: false, reason: msg } : { ok: false, reasonKey: 'errRejected' };
    }
    let author = this.userAuthor;
    let avatar = this.userAvatar;
    let commentId = null;
    const entity = ytdmFindKey(res, 'commentEntityPayload');
    if (entity) {
      const parsed = ytdmFromEntity(entity, this.videoId);
      if (parsed) {
        if (parsed.author) author = parsed.author;
        if (parsed.avatar) avatar = parsed.avatar;
        commentId = parsed.id;
      }
    } else {
      const cr = ytdmFindKey(res, 'commentRenderer');
      if (cr) {
        const parsed = ytdmFromRenderer(cr, this.videoId);
        if (parsed) {
          if (parsed.author) author = parsed.author;
          if (parsed.avatar) avatar = parsed.avatar;
          commentId = parsed.id;
        }
      }
    }
    if (author) this.userAuthor = author;
    if (avatar) this.userAvatar = avatar;
    return { ok: true, author, avatar, commentId };
  }
}
