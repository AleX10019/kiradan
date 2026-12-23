# YouTube Danmaku – Flying Comments

Chrome / Edge extension (Manifest V3) that turns YouTube video comments into **Bilibili / NicoNico-style flying danmaku** scrolling right-to-left across the player — with smart comment pacing, background timestamp harvesting, 3D depth parallax, GIF/image support, inline real & virtual comment composer with curved luminous launch animations, and 5 languages.

> Tiện ích Chrome/Edge hiển thị bình luận YouTube bay ngang màn hình như Bilibili / NicoNico, tự chọn mật độ hợp lý theo thời lượng video, quét thêm bình luận mốc thời gian chạy nền, hỗ trợ ảnh/GIF, hiệu ứng chiều sâu 3D, khung nhập bình luận thật & **bình luận ảo** ngay trên thanh video kèm hoạt ảnh bay chữ phát sáng, và hỗ trợ 5 ngôn ngữ.

---

## Major Highlights & What's New (`v1.5` Update)

### 👻 Virtual Comment Mode ("Bình luận ảo") — NEW in `v1.5`
- **One-Click Ghost Toggle (`👻`) on the Video Bar:** Toggle Virtual Comment mode directly inside the player's comment input bar (or in the popup settings).
- **Fly Without Posting:** When enabled, pressing `Enter` launches your comment with full glowing curved/floating animations, background dimming, and timeline seek sync across the video — **without posting a real comment** to YouTube's comment section below.

### ✨ Direct Comment Composer & Luminous Launch Animations
- **Native YouTube Bar Integration:** Built directly into YouTube's native control bar pill so it blends seamlessly with standard YouTube controls and [YouTube Liquid Glass](https://github.com/AleX10019/youtube-liquid-glass-extension).
- **Two Launch Animation Styles:** Choose between **Curved Wisps** (each character launches along its own randomized cubic Bézier arc with luminous additive flare) or **Smooth Float (Classic)**, with optional **video background dimming** while your comment ascends.
- **Quick Timestamp Button (`🕒`):** Insert the video's current timestamp (e.g. `2:15`) into your draft with a single click.

### 🚀 Smart Pacing, Timestamp Cascades & 3D Depth
- **Smart Density + Stream While Loading:** Choose from `1–100 comments/min` and `10%–180%` font size; comments start flying immediately on page 1 without waiting for the full download.
- **Background Extra Load (+2,000 Comments):** After meeting your density target, quietly fetches up to `+2,000` additional comments in the background and prioritizes timestamped comments to build exciting full-screen highlight cascades at key video moments — packed top-down with full 100% display-area support.
- **3D Parallax Depth & Resilient Sync:** Deterministic 3D depth speed/scale/opacity, exact seek/pause/playback-rate sync, crimson-red glow on creator-hearted avatars, Verified & Official Artist Channel badges, image/GIF comments, toggleable drop shadow, and automatic InnerTube retry on transient `5xx`/`429` errors.
- **5 Languages & 1-Click GitHub Updater:** Auto-detects or switches anytime between **English, Tiếng Việt, 日本語, 简体中文, 한국어**, with automatic GitHub Release update alerts (`NEW` badge) and Windows `Update.bat`.

---

## Tóm tắt các thay đổi lớn (`v1.2 → v1.5`)

- **Chế độ Bình luận ảo (`👻`) mới trên thanh nhập (`v1.5`):** Bật/tắt trực tiếp ngay trong ô nhập bình luận trên thanh video (và đồng bộ trong Popup) — khi bật, bình luận vẫn chạy full hiệu ứng bay phát sáng & lưu theo mốc thời gian khi tua video nhưng **không đăng bình luận thật** xuống dưới video.
- **Hoạt ảnh bay chữ uốn lượn & làm tối nền video:** Cho phép chọn giữa 2 kiểu hiệu ứng bay từng chữ phát sáng (*Bay cong uốn lượn ngẫu nhiên* / *Bay lơ lửng thẳng cổ điển*) kèm tùy chọn làm tối nền video khi thả bình luận.
- **Tải thêm phụ nền tối đa `+2000` bình luận & chèn mốc thời gian nhanh (`🕒`):** Tự động quét thêm bình luận nền sau khi đủ mật độ, ưu tiên gom các bình luận có mốc thời gian để phủ kín điểm highlight trên video, xếp từ trên xuống và hỗ trợ trọn 100% vùng hiển thị ngay cả ở cỡ chữ nhỏ `10%`.
- **Tăng độ ổn định & cập nhật 1 chạm:** Tự động thử lại khi YouTube InnerTube báo lỗi mạng tạm thời (`500`/`429`), không còn cảnh báo đỏ trong trang Extensions, kèm **`Update.bat`** cập nhật 1 chạm trên Windows.

---

## Installation / Cài đặt

1. Download the latest `.zip` from [**Releases**](https://github.com/AleX10019/youtube-danmaku/releases) (or click **Code → Download ZIP**) and extract it to a folder.
2. Open `chrome://extensions` (or `edge://extensions`).
3. Turn on **Developer mode** (Chế độ nhà phát triển).
4. Click **Load unpacked** (Tải tiện ích đã giải nén) and select the extracted folder (the folder containing `manifest.json`).
5. Open any YouTube video — click the **弹** button on the control bar to toggle quickly, or click the extension icon to customize settings.

## Updating / Cập nhật bản mới

When a new version is released on GitHub, the extension icon shows a **`NEW`** badge (or click **Check updates** in the popup):

- **1-Click Updater (Windows – Recommended):** Double-click **`Update.bat`** inside the extension folder → it automatically downloads the latest GitHub Release and updates all files (keeping all your settings), then just click **Reload** in `chrome://extensions`.
- **Manual (macOS / Linux / Windows):** Click **Download** in the popup, extract over the old folder, and click **Reload** in `chrome://extensions`.

---

## Releasing a New Version (For Maintainers)

1. Bump `"version"` in `manifest.json` (e.g. `1.5` → `1.6`).
2. Commit and push to `main`.
3. Create and push a matching tag (`v1.6`) — GitHub Actions (`.github/workflows/release.yml`) will automatically package the `.zip` and publish a GitHub Release.

## License

[MIT](LICENSE) © 2026 AleX10019
