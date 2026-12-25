# KiraDan

Chrome / Brave / Edge extension (Manifest V3) that turns YouTube comments into **GPU-composited interactive 3D flying danmaku** across the video player — featuring click-to-inspect & reply directly on flying comments, spring-bounce drag & physics throw (persisting dropped positions across seeks), iOS 27 right-click context menu with sliding 5-language Translate, clickable blue timestamps & links, non-linear continuous seek scrubbing, 3D Depth of Field blur, monochrome Ghost Comments with self-reply, Creator Heart support, full image/GIF support, character-by-character launch + 2-frame impact flash + synced SFX for both comments and replies, saved profiles, and 5 languages.

> Tiện ích Chrome / Brave / Edge biến bình luận YouTube thành **danmaku 3D chạy trực tiếp trên luồng GPU Compositor** — bấm vào bình luận để xem thời gian, Like, Tim chủ kênh, đọc & trả lời phản hồi; kéo thả nẩy lò xo từng lớp & ném vật lý (tự ghi nhớ vị trí thả khi tua đi tua lại); chuột phải mở menu kiểu iOS 27 kèm **Dịch 5 ngôn ngữ** dạng trượt ngang, bấm mốc thời gian tua video không đóng hộp & mở link tab mới; tua phi tuyến siêu mượt chuẩn benchmark; độ sâu trường ảnh 3D (Depth of Field); Ghost Comment trắng đen có bóng ma & tự trả lời ảo; hiệu ứng bay từng chữ + chớp sáng 2 frame + âm thanh tạch tạch cho cả bình luận lẫn câu trả lời; hồ sơ tùy chỉnh và 5 ngôn ngữ.

---

## What's New in v2.1 / Có gì mới ở v2.1

### New Features / Tính năng mới
- **Sliding 5-Language Comment Translation (`Dịch ›`):** Right-click any flying comment → click **`Translate › / Dịch ›`** to slide smoothly into a 5-language selector (**Tiếng Việt, English, 日本語, 简体中文, 한국어**) with automatic offline source-language detection (`chrome.i18n.detectLanguage` + Unicode script heuristics), zero-CORS background translation with caching, **`Show original / Xem bản gốc`**, persistent translated text across video seeks, smart collision-free return when closing, and bouncy height-expand animation synced with **KiraGlass v2.3**.
- **Clickable Blue Timestamps & Links:** Inside any expanded comment, right-click menu, or replies panel (including after translation), timestamps (`0:15`, `1:23`, `1:02:03`) and URLs automatically highlight in YouTube blue (`#3ea6ff`). Clicking a link opens a new tab; clicking a timestamp seeks the video **while keeping the pinned comment / menu / replies panel frozen in place** until you click outside.
- **Non-Linear Continuous Seek Scrubbing:** Replaced fixed-duration seek timers with a continuous 2nd-order critically-damped momentum spring (`_displayVel` + distance-adaptive stiffness) — spamming `< 10s` / `> 10s` seeks or reversing direction mid-scrub glides all 3D comments smoothly along curved momentum arcs with zero stutter.
- **Dropped Position Persistence Across Seeks:** Dragging or throwing a flying comment now re-anchors its lane and timeline position `(t0, t1, y)` so seeking backward and forward replays it through the exact spot where you last dropped it.
- **Character-by-Character Reply Launch + Flash + Synced SFX:** Submitting a reply (both first inline reply and inside the Replies Panel) now launches every glowing letter from the composer bar in your chosen launch mode (**Curved Bézier** or **Straight float**) with the 2-frame incandescent white flash, 1:1 mechanical letter-tick SFX, and KiraGlass liquid shockwave.
- **iOS 27 Staggered Blur-Slide Cascades & Progressive Edge Fade:** When **KiraGlass** is active, comment context menu buttons, translate language items, and replies cascade downward with fast blur fade-in (`blur(6px) → 0px`). Long scrollable comments & reply lists feature subtle top/bottom progressive edge softening.
- **KiraGlass v2.3 Action Button Synergy:** On pinned flying comments, the **`∨ N replies`** and **Reply** buttons seamlessly adopt **KiraGlass** (Liquid Glass / Blur / Clear) with elastic drag-stretch that gently pulls the comment's avatar, name, timestamp, Like, and text along with your drag.

### Performance & Bug Fixes / Tối ưu hiệu năng & Sửa lỗi
- **GPU Compositor-Thread Flight (Massive CPU/GPU Drop):** Steady flying comments now run natively on Chrome's **GPU Compositor Thread** via WAAPI (`el.animate`) with smooth drift compensation (`±6%` playbackRate nudge, zero backward twitch on resume) and 0% CPU when paused. Scoped per-layer drag transforms to `.ytdm-has-lag` (cutting active GPU compositor layers by **5×**), memoized text geometry (`_geomCache`), and batched Phase-2 background loading.
- **Fixed Creator Heart Glow on Own-Channel Videos:** Added detection for YouTube's `TOOLBAR_HEART_STATE_HEARTED_EDITABLE` state so all comments you hearted on your own channel glow bright crimson red while flying.
- **Fixed GIF Comment Dragging:** Disabled native browser image ghost dragging (`draggable = false`, `-webkit-user-drag: none`) so you can drag GIF comments directly by the image.
- **Fixed Context Menu Conflicts:** Automatically dismisses YouTube's native video right-click menu before opening a comment menu, and blocks right-clicks inside the Replies Panel from opening the video menu or stealing KiraGlass's glass canvas.
- **Improved Official YouTube Report Dialog:** Extracts the full `getReportFormEndpoint` command node and dispatches `yt-service-request` cleanly without scrolling the page.

---

## Core Features / Tính năng cốt lõi

- **Interactive Flying Comments:** Click to brake smoothly and pull forward from 3D depth (shows timestamp, Like, Creator Heart, `∨ N replies`, Reply); hold & drag with underdamped spring-bounce lag across **Avatar → Name → Text → Media**; flick to throw physically across the screen.
- **Top-Left Replies Panel:** Staggered FLIP hero transition into a clean panel showing full uncut text, GIFs, per-reply Like/Heart/Reply (`@mention`), and paginated *"Show more replies"*.
- **iOS-Style Comment Right-Click Menu:** Copy text, per-URL Copy link buttons, Like, Creator Heart, **Translate › (5 languages)**, Official YouTube Report, and Reply.
- **3D Depth of Field (DoF):** Toggleable 3D depth blur (`0.5–6.0 px`) with live popup preview.
- **Ghost Comment (Virtual Mode) & Self-Reply:** Toggle **`👻`** on the video bar to launch monochrome Ghost Comments with drifting ghostly wisps and reply virtually to yourself without posting to YouTube.
- **Deep Synergy with [KiraGlass v2.3](https://github.com/AleX10019/kiraglass):** Automatically synchronizes all 3 glass styles (*Liquid Glass*, *Standard Blur*, *Clear*), spring physics, rubber-band drag/overscroll, Tilt 3D, and luminous launch shockwaves — while falling back cleanly to YouTube's native look when KiraGlass is off.
- **Smart Pacing, Profiles & 5 Languages:** Density (`1–100/min`), background highlight scanning (`+2000` extra comments), JSON Profiles Import/Export, 5 languages (**English, Tiếng Việt, 日本語, 简体中文, 한국어**), and 1-click Windows `Update.bat` with SHA-256 verification.

---

## Quick Usage Guide / Hướng dẫn sử dụng nhanh

1. **Click / Drag / Throw / Bấm, kéo & ném:** Click any flying comment to inspect, Like, Heart, or Reply; click again or click outside (never pauses the video) to release. Hold & drag to move or flick to throw — its final dropped spot is remembered when you seek!
2. **Translate & Right-Click / Dịch & Chuột phải:** Right-click any flying comment → click **`Translate › / Dịch ›`** → pick any of the 5 languages (or **`Show original / Xem bản gốc`**). Translated text stays preserved even when you seek!
3. **Timestamps & Links / Mốc thời gian & Link:** Click any blue timestamp inside an expanded comment, right-click menu, or replies panel to jump straight to that moment **without closing the comment**. Click blue links to open in a new tab.
4. **Replies & Ghost Mode / Phản hồi & Bóng ma:** Click **`∨ N replies`** to open the top-left Replies Panel; press `Enter` in the video bar to launch replies with character-by-character flash & sound. Toggle **`👻`** for monochrome Ghost Comments & virtual self-replies.

---

## Installation / Cài đặt

1. Download the latest `.zip` from [**Releases**](https://github.com/AleX10019/youtube-danmaku/releases) and extract it to a folder.
2. Open `chrome://extensions` (or `brave://extensions` / `edge://extensions`).
3. Turn on **Developer mode** (Chế độ nhà phát triển).
4. Click **Load unpacked** (Tải tiện ích đã giải nén) and select the extracted folder.
5. Open any YouTube video — click **弹** on the control bar to toggle quickly, or click the **KiraDan** icon to customize.

## Updating / Cập nhật bản mới

When a new version is available, the extension icon shows a **`NEW`** badge:

- **Windows (1-Click):** Double-click **`Update.bat`** inside the extension folder, then click **Reload** on **KiraDan** in `chrome://extensions`.
- **macOS / Linux / Manual:** Download the latest `.zip` from Releases, extract over the existing folder, and click **Reload**.

---

## License

[MIT](LICENSE) © 2026 AleX10019
