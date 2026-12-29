/* Cấu hình dùng chung cho content script và popup. */
const YTDM_DEFAULTS = Object.freeze({
  enabled: true,
  lang: 'auto',        // 'auto' | 'en' | 'vi' | 'ja' | 'zh' | 'ko'
  density: 100,        // số bình luận / phút video (1 – 100)
  speed: 0.9,          // hệ số tốc độ bay
  fontScale: 0.4,      // hệ số cỡ chữ (0.1 – 1.8)
  opacity: 1,          // độ mờ 0.2 – 1
  area: 1,             // tỉ lệ chiều cao player dùng để hiển thị (100%)
  maxChars: 60,        // cắt bớt bình luận quá dài
  showAvatar: true,
  showName: true,
  showMedia: true,     // bình luận có ảnh / GIF đính kèm
  showShadow: true,    // bóng đổ chữ (drop shadow) cho bình luận bay
  highlightComments: true, // làm nổi bật bình luận đặc biệt (tim tác giả phát sáng đỏ & nhãn chủ kênh)
  depthOfField: false, // độ sâu trường ảnh 3D (bình luận ở xa mờ hơn, bấm vào tiến lại gần rõ nét)
  dofBlur: 3.1,        // độ mờ tối đa cho bình luận ở xa nhất (0.5 – 6.0 px)
  showComposer: true,  // ô nhập bình luận trên thanh điều khiển
  virtualComment: false, // bình luận ảo: chỉ bay trên video, không đăng thật xuống YouTube
  dimOnPost: true,     // làm tối nền video trong lúc chạy hoạt ảnh đăng bình luận
  soundEffects: true,  // hiệu ứng âm thanh khi gửi bình luận & chữ bay vào dòng
  launchAnim: 'curved', // 'curved' (bay cong uốn lượn ngẫu nhiên) | 'float' (bay lơ lửng thẳng)
  useTimestamps: true, // bình luận có mốc "1:23" sẽ xuất hiện đúng lúc đó
  showHeatmap: true,   // bản đồ sóng nhiệt mật độ bình luận mốc thời gian ngay trên thanh tua YouTube
  pinHeatmap: false,   // luôn ghim hiển thị sóng nhiệt (kể cả khi ẩn thanh điều khiển)
  heatmapInControls: false, // đặt sóng nhiệt vào khoảng trống ngang trong thanh điều khiển khi đang bật ghim sóng nhiệt
  heatmapColorBase: '#78cfff', // màu nền đường sóng nhiệt
  heatmapColorTop1: '#ffd23f', // màu đỉnh Top 1 nhiều mốc thời gian nhất (vàng)
  heatmapColorTop2: '#b86bff', // màu đỉnh Top 2 (tím)
  heatmapColorTop3: '#ffffff', // màu đỉnh Top 3 (trắng)
  borrowLikeBar: true, // Easter Egg: mượn nút Like/Dislike biến thành thanh tiến trình tải bình luận
  borrowLikeSfx: true, // Âm thanh hiệu ứng cho Easter Egg thanh tiến trình mượn nút
  extraFetchLimit: 700, // tải thêm phụ tối đa N bình luận sau khi đủ mật độ (ưu tiên mốc thời gian)
  extraIncludeText: false,      // pha tải phụ: lấy thêm bình luận văn bản thường
  extraIncludeTimestamps: true, // pha tải phụ: lấy thêm bình luận dấu mốc thời gian
  extraIncludeMedia: false,     // pha tải phụ: lấy thêm bình luận ảnh / GIF
});

/* Các thiết lập cần chọn lại danh sách bình luận khi thay đổi. */
const YTDM_RELOAD_KEYS = [
  'density', 'maxChars', 'useTimestamps', 'showMedia',
  'extraFetchLimit', 'extraIncludeText', 'extraIncludeTimestamps', 'extraIncludeMedia',
];

const YTDM_VALID_LANGS = ['auto', 'en', 'vi', 'ja', 'zh', 'ko'];

function ytdmClampNum(v, min, max, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function ytdmSanitizeHexColor(v, fallback) {
  if (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v.trim())) {
    return v.trim().toLowerCase();
  }
  return fallback;
}

/* Chuẩn hoá & giới hạn toàn bộ thông số để hồ sơ / JSON nhập vào không bao giờ làm treo YouTube. */
function ytdmSanitizeSettings(raw) {
  const s = (raw && typeof raw === 'object') ? raw : {};
  const d = YTDM_DEFAULTS;
  const lang = YTDM_VALID_LANGS.includes(s.lang) ? s.lang : d.lang;
  const launchAnim = s.launchAnim === 'float' ? 'float' : 'curved';
  return {
    enabled: s.enabled === undefined ? d.enabled : Boolean(s.enabled),
    lang,
    density: Math.round(ytdmClampNum(s.density, 1, 100, d.density)),
    speed: Math.round(ytdmClampNum(s.speed, 0.5, 2, d.speed) * 10) / 10,
    fontScale: Math.round(ytdmClampNum(s.fontScale, 0.1, 1.8, d.fontScale) * 20) / 20,
    opacity: Math.round(ytdmClampNum(s.opacity, 0.2, 1, d.opacity) * 20) / 20,
    area: Math.round(ytdmClampNum(s.area, 0.25, 1, d.area) * 20) / 20,
    maxChars: Math.round(ytdmClampNum(s.maxChars, 20, 150, d.maxChars)),
    showAvatar: s.showAvatar === undefined ? d.showAvatar : Boolean(s.showAvatar),
    showName: s.showName === undefined ? d.showName : Boolean(s.showName),
    showMedia: s.showMedia === undefined ? d.showMedia : Boolean(s.showMedia),
    showShadow: s.showShadow === undefined ? d.showShadow : Boolean(s.showShadow),
    highlightComments: s.highlightComments === undefined ? d.highlightComments : Boolean(s.highlightComments),
    depthOfField: s.depthOfField === undefined ? d.depthOfField : Boolean(s.depthOfField),
    dofBlur: Math.round(ytdmClampNum(s.dofBlur, 0.5, 6, d.dofBlur) * 10) / 10,
    showComposer: s.showComposer === undefined ? d.showComposer : Boolean(s.showComposer),
    virtualComment: s.virtualComment === undefined ? d.virtualComment : Boolean(s.virtualComment),
    dimOnPost: s.dimOnPost === undefined ? d.dimOnPost : Boolean(s.dimOnPost),
    soundEffects: s.soundEffects === undefined ? d.soundEffects : Boolean(s.soundEffects),
    launchAnim,
    useTimestamps: s.useTimestamps === undefined ? d.useTimestamps : Boolean(s.useTimestamps),
    showHeatmap: s.showHeatmap === undefined ? d.showHeatmap : Boolean(s.showHeatmap),
    pinHeatmap: s.pinHeatmap === undefined ? d.pinHeatmap : Boolean(s.pinHeatmap),
    heatmapInControls: s.heatmapInControls === undefined ? d.heatmapInControls : Boolean(s.heatmapInControls),
    heatmapColorBase: ytdmSanitizeHexColor(s.heatmapColorBase, d.heatmapColorBase),
    heatmapColorTop1: ytdmSanitizeHexColor(s.heatmapColorTop1, d.heatmapColorTop1),
    heatmapColorTop2: ytdmSanitizeHexColor(s.heatmapColorTop2, d.heatmapColorTop2),
    heatmapColorTop3: ytdmSanitizeHexColor(s.heatmapColorTop3, d.heatmapColorTop3),
    borrowLikeBar: s.borrowLikeBar === undefined ? d.borrowLikeBar : Boolean(s.borrowLikeBar),
    borrowLikeSfx: s.borrowLikeSfx === undefined ? d.borrowLikeSfx : Boolean(s.borrowLikeSfx),
    extraFetchLimit: Math.round(ytdmClampNum(s.extraFetchLimit, 0, 5000, d.extraFetchLimit) / 100) * 100,
    extraIncludeText: s.extraIncludeText === undefined ? d.extraIncludeText : Boolean(s.extraIncludeText),
    extraIncludeTimestamps: s.extraIncludeTimestamps === undefined ? d.extraIncludeTimestamps : Boolean(s.extraIncludeTimestamps),
    extraIncludeMedia: s.extraIncludeMedia === undefined ? d.extraIncludeMedia : Boolean(s.extraIncludeMedia),
  };
}

function ytdmLoadSettings() {
  return new Promise((resolve) => {
    try {
      chrome.storage.sync.get(YTDM_DEFAULTS, (s) => resolve(ytdmSanitizeSettings(s)));
    } catch (_) {
      resolve({ ...YTDM_DEFAULTS });
    }
  });
}

/* Số bình luận mục tiêu cho cả video, theo mật độ (bình luận/phút). */
function ytdmTargetCount(duration, density) {
  const safeDur = Number.isFinite(duration) && duration > 0 ? duration : 60;
  const safeDen = ytdmClampNum(density, 1, 100, YTDM_DEFAULTS.density);
  return Math.max(3, Math.min(6000, Math.round((safeDur / 60) * safeDen)));
}
