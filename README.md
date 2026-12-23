# YouTube Danmaku – Flying Comments

Chrome / Edge extension (Manifest V3) that turns YouTube video comments into **Bilibili / NicoNico-style flying danmaku** scrolling right-to-left across the player — with smart comment pacing, 3D depth parallax, GIF/image support, direct comment posting, and 5 languages.

> Tiện ích Chrome/Edge hiển thị bình luận YouTube bay ngang màn hình như Bilibili / NicoNico, tự chọn mật độ hợp lý theo thời lượng video, hỗ trợ ảnh/GIF, hiệu ứng chiều sâu 3D, đăng bình luận trực tiếp từ thanh video và hỗ trợ 5 ngôn ngữ.

---

## Features / Tính năng nổi bật

- **Smart Comment Pacing:** Automatically picks a balanced number of comments based on video length and chosen density (1–100 comments/min) instead of loading every single comment on the video.
- **Stream While Loading:** Comments start flying as soon as the first page loads — no waiting for all comments to finish downloading.
- **3D Parallax Depth & Timeline Sync:** Each comment has deterministic depth (closer = larger, faster, brighter; farther = smaller, slower, softer) with lane collision avoidance. Seeking forward/backward, pausing, and changing playback speed stay perfectly synchronized.
- **Timestamped, Hearted & Image/GIF Comments:** Comments mentioning timestamps (e.g. `2:15`) appear at that exact moment; comments hearted by the creator display a soft crimson-red avatar glow; verified and Official Artist Channel badges appear beside commenter names; and comments with attached images/GIFs fly smoothly across multiple lanes.
- **Direct Comment Composer:** Type directly inside the YouTube player bar and press `Enter` — each character launches upward with a floating luminous glow to its target lane, eases smoothly into the comment stream, and posts to the YouTube comment section below. Integrates seamlessly with native YouTube controls and [YouTube Liquid Glass](https://github.com/AleX10019/youtube-liquid-glass-extension).
- **Custom Drop Shadow & 5 Languages:** Toggle text drop shadow on/off live, and auto-detect browser language or switch anytime between **English, Tiếng Việt, 日本語, 简体中文, 한국어**.
- **Built-in GitHub Update Checker:** Checks [GitHub Releases](https://github.com/AleX10019/youtube-danmaku/releases) automatically and displays a `NEW` badge + download button in the popup when a new version is published.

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

1. Bump `"version"` in `manifest.json` (e.g. `1.0.0` → `1.1.0`).
2. Commit and push to `main`.
3. Create and push a matching tag (`v1.1.0`) — GitHub Actions (`.github/workflows/release.yml`) will automatically package the `.zip` and publish a GitHub Release.

## License

[MIT](LICENSE) © 2026 AleX10019
