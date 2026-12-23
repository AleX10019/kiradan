/* Cấu hình dùng chung cho content script và popup. */
const YTDM_DEFAULTS = Object.freeze({
  enabled: true,
  lang: 'auto',        // 'auto' | 'en' | 'vi' | 'ja' | 'zh' | 'ko'
  density: 8,          // số bình luận / phút video (1 – 100)
  speed: 1,            // hệ số tốc độ bay
  fontScale: 1,        // hệ số cỡ chữ (0.1 – 1.8)
  opacity: 1,          // độ mờ 0.2 – 1
  area: 0.75,          // tỉ lệ chiều cao player dùng để hiển thị
  maxChars: 70,        // cắt bớt bình luận quá dài
  showAvatar: true,
  showName: true,
  showMedia: true,     // bình luận có ảnh / GIF đính kèm
  showShadow: true,    // bóng đổ chữ (drop shadow) cho bình luận bay
  showComposer: true,  // ô nhập bình luận trên thanh điều khiển
  virtualComment: false, // bình luận ảo: chỉ bay trên video, không đăng thật xuống YouTube
  dimOnPost: true,     // làm tối nền video trong lúc chạy hoạt ảnh đăng bình luận
  launchAnim: 'curved', // 'curved' (bay cong uốn lượn ngẫu nhiên) | 'float' (bay lơ lửng thẳng)
  useTimestamps: true, // bình luận có mốc "1:23" sẽ xuất hiện đúng lúc đó
  extraFetchLimit: 2000, // tải thêm phụ tối đa N bình luận sau khi đủ mật độ (ưu tiên mốc thời gian)
});

/* Các thiết lập cần chọn lại danh sách bình luận khi thay đổi. */
const YTDM_RELOAD_KEYS = ['density', 'maxChars', 'useTimestamps', 'showMedia', 'extraFetchLimit'];

function ytdmLoadSettings() {
  return new Promise((resolve) => {
    try {
      chrome.storage.sync.get(YTDM_DEFAULTS, (s) => resolve({ ...YTDM_DEFAULTS, ...(s || {}) }));
    } catch (_) {
      resolve({ ...YTDM_DEFAULTS });
    }
  });
}

/* Số bình luận mục tiêu cho cả video, theo mật độ (bình luận/phút). */
function ytdmTargetCount(duration, density) {
  return Math.max(3, Math.min(6000, Math.round((duration / 60) * density)));
}
