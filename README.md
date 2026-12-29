# KiraDan

Chrome / Brave / Edge extension (Manifest V3) that turns YouTube comments into **GPU-composited interactive 3D flying danmaku** across the video player — featuring click-to-inspect & reply directly on flying comments, spring-bounce drag & physics throw (persisting dropped positions across seeks), iOS 27 right-click context menu with sliding 5-language Translate, clickable blue timestamps & links, non-linear continuous seek scrubbing, 3D Depth of Field blur, monochrome Ghost Comments with self-reply, Creator Heart support, full image/GIF support, character-by-character launch + 2-frame impact flash + synced SFX for both comments and replies, saved profiles, and 5 languages.

> Tiện ích Chrome / Brave / Edge biến bình luận YouTube thành **danmaku 3D chạy trực tiếp trên luồng GPU Compositor** — bấm vào bình luận để xem thời gian, Like, Tim chủ kênh, đọc & trả lời phản hồi; kéo thả nẩy lò xo từng lớp & ném vật lý (tự ghi nhớ vị trí thả khi tua đi tua lại); chuột phải mở menu kiểu iOS 27 kèm **Dịch 5 ngôn ngữ** dạng trượt ngang, bấm mốc thời gian tua video không đóng hộp & mở link tab mới; tua phi tuyến siêu mượt chuẩn benchmark; độ sâu trường ảnh 3D (Depth of Field); Ghost Comment trắng đen có bóng ma & tự trả lời ảo; hiệu ứng bay từng chữ + chớp sáng 2 frame + âm thanh tạch tạch cho cả bình luận lẫn câu trả lời; hồ sơ tùy chỉnh và 5 ngôn ngữ.

---

## What's New in v2.5 / Có gì mới ở v2.5

- **Control-Bar Docked Comment Heatmap:** Turning on **Always show heatmap / Luôn hiển thị sóng nhiệt** inside YouTube's **Settings (`⚙️`)** bounces open a nested sub-toggle to dock the comment heatmap horizontally inside the control-bar gap — automatically fitting custom button layouts and expanding across the full video width whenever unpinned controls hide.
- **4 Customizable Peak & Curve Colors:** Highlights **Top 1** timestamp peaks in gold, **Top 2** in purple, and **Top 3** in white out of the box, with 4 live color pickers in the popup (Top 1, Top 2, Top 3, and Base Curve) saved in Profiles and localized across all 5 languages.
- **Viscous Glow Trail & Star-Shine Opening Sweep:** Hovering YouTube's timeline or seeking (keyboard, center buttons, or scrubber) glides a bright white glow line across the heatmap with a delayed viscous fade trail, paired with an unclipped glowing curve sweep led by a large star-shine orb.
- **Below-Video Highlight Quotes & Clean Status Anchoring:** Shows peak highlight quotes cleanly below the video next to the status bar during Top 1–2–3 moments and timeline hover (syncing with Phase 2 overdrive vibration), while keeping status text strictly anchored below the video in normal mode without overlapping **KiraGlass** subtitles.

### Previous Highlights (v2.4)

- **Subscribe Button Comet Suction Easter Egg + Full Sound Pack:** When transitioning from Phase 1 into Phase 2 background scanning, the Subscribe button gets sucked along an accelerating curve into the progress bar's glowing comet dot (with full interaction lockout via `inert` until smoothly returned on completion), paired with 5 synthesized Web Audio sound effects (toggleable via **Easter Egg: Progress bar sound effects** in the popup).
- **2-Frame Randomized Hyperdrive Sparkle Flashes (`>= 80%`):** Sharp 2-frame white-cyan impact sparkles pop across random positions around the progress bar during final overdrive acceleration.
- **Smarter Heatmap Eligibility:** Automatically disables the highlight heatmap on videos with fewer than `10` comments or `0` timestamped comments.
- **Updated Default Profile:** Refined out-of-the-box defaults (`fontScale: 0.4`, `virtualComment: false`, `extraFetchLimit: 700`, `extraIncludeTimestamps: true`, `extraIncludeText: false`, `extraIncludeMedia: false`, `borrowLikeSfx: true`).

### Previous Highlights (v2.3)

- **Hyperdrive Overdrive & Supernova Warp Exit:** As the background extra-comment scan accelerates toward `100%`, the progress bar escalates with high-speed turbulence vibration and shifts smoothly into glowing white-cyan plasma, finishing with a 4-point anamorphic star flare, dual concentric shockwave rings, and 16 radial starburst particles.
- **Accurate Adaptive Progress Counting:** Reads the video's real total comment count (subtracting known reply counts) so videos with fewer comments than the configured density or extra-scan limit count accurately up to the actual total and synchronize the borrowed progress bar smoothly from `0%` to `100%`.
- **Instant Live Language Switching:** Switching language in the popup now immediately re-translates all active on-screen UI (live loading status, Settings heatmap toggle, composer controls & tooltips) and stays 2-way synced with **KiraGlass**.
- **Status Alignment Fix:** Expanded right-aligned status text bounds so long completion summaries never clip past the right edge of the video column.

### Previous Highlights (v2.2)

- **Standalone Comment Highlight Heatmap:** Live-morphing density spline curve above YouTube's timeline (works with or without **KiraGlass**) with a glowing playhead dot, Top 1–2–3 peak flare + chime SFX, and an **"Always show heatmap / Luôn hiển thị sóng nhiệt"** toggle directly inside YouTube's Settings (`⚙️`). When unpinned, it auto-peeks **5s before** any Top 1–2–3 peak and hides **3s after**.
- **Up to 5,000 Extra Background Comments + Live Filters:** Automatically continues from YouTube's *Top comments* into *Newest first* to bypass YouTube's ~1,200-comment cap on huge videos, with 3 live filter chips in the popup (**Text / Timestamps / GIF**) that re-filter instantly in RAM without restarting or aborting background scans.
- **Easter Egg — Borrowed Like/Dislike Progress Bar + Cosmic Hyperdrive:** Borrows YouTube's Like/Dislike pill (toggleable in popup) into a live loading bar, upgrading during Phase 2 into a glowing comet bar with reverse speed sparks, cosmic starlight wind, zero-gravity float, and a Supernova warp-exit burst on completion.
- **Upgraded Flying Comment Physics & FX:**
  - Smooth inertial deceleration on **Pause** and acceleration on **Play** (zero snap, `0%` CPU when paused).
  - Randomized `0.01s` staggered non-linear seek waves.
  - High-energy white-cyan **Flash + mechanical tick SFX** per class layer when toggling KiraDan ON/OFF while comments keep gliding smoothly on GPU.
  - Toggleable **Highlight special comments** (creator heart glow & owner badge) and minimalist right-aligned status text with glowing live counters.
- **GPU/CPU Idle & Layer Optimization:** Event-driven `requestAnimationFrame` sleep (`0%` CPU when paused, disabled, in ads, or background tab), auto-hidden fullscreen dim & blend layers when idle, zero-layout-thrash hidden heatmap, and on-demand progressive scroll blur.
- **Refined Default Profile:** Updated out-of-the-box defaults (`fontScale: 0.6`, `maxChars: 60`, `depthOfField: false`, `virtualComment: true`, `extraFetchLimit: 1800`, `borrowLikeBar: true`).

---

## Core Features / Tính năng cốt lõi

- **Interactive Flying Comments:** Click to brake smoothly and pull forward from 3D depth (shows timestamp, Like, Creator Heart, `∨ N replies`, Reply); hold & drag with underdamped spring-bounce lag across **Avatar → Name → Text → Media**; flick to throw physically across the screen.
- **Top-Left Replies Panel:** Staggered FLIP hero transition into a clean panel showing full uncut text, GIFs, per-reply Like/Heart/Reply (`@mention`), and paginated *"Show more replies"*.
- **iOS-Style Comment Right-Click Menu:** Copy text, per-URL Copy link buttons, Like, Creator Heart, **Translate › (5 languages)**, Official YouTube Report, and Reply.
- **3D Depth of Field (DoF):** Toggleable 3D depth blur (`0.5–6.0 px`) with live popup preview.
- **Ghost Comment (Virtual Mode) & Self-Reply:** Toggle **`👻`** on the video bar to launch monochrome Ghost Comments with drifting ghostly wisps and reply virtually to yourself without posting to YouTube.
- **Deep Synergy with [KiraGlass v2.6](https://github.com/AleX10019/kiraglass):** Automatically synchronizes all 3 glass styles (*Liquid Glass*, *Standard Blur*, *Clear*), spring physics, rubber-band drag/overscroll, Tilt 3D, and luminous launch shockwaves — while falling back cleanly to YouTube's native look when KiraGlass is off.
- **Smart Pacing, Profiles & 5 Languages:** Density (`1–100/min`), background highlight scanning (`+2000` extra comments), JSON Profiles Import/Export, 5 languages (**English, Tiếng Việt, 日本語, 简体中文, 한국어**), and 1-click Windows `Update.bat` with SHA-256 verification.

---

## Quick Usage Guide / Hướng dẫn sử dụng nhanh

1. **Click / Drag / Throw / Bấm, kéo & ném:** Click any flying comment to inspect, Like, Heart, or Reply; hold & drag to move or flick to throw (its dropped position is remembered across seeks).
2. **Translate & Links / Dịch & Mốc thời gian:** Right-click any comment → **`Translate › / Dịch ›`** (5 languages). Click blue timestamps to seek without closing the panel, or click blue links to open in a new tab.
3. **Highlight Heatmap / Sóng nhiệt:** Toggle **Always show heatmap / Luôn hiển thị sóng nhiệt** (and **Dock heatmap in control bar**) in YouTube's **Settings (`⚙️`)**; customize Top 1–2–3 & curve colors in the popup, and hover the timeline to preview quotes with a glowing trail.
4. **Extra Scan & Easter Egg / Quét phụ & Easter Egg:** Open the **KiraDan** popup to adjust background scan (`0–5000`), filter **Text / Timestamps / GIF**, or toggle the **Borrowed Like Button** Easter Egg and **Ghost Mode (`👻`)**.

---

## Installation / Cài đặt

1. Download the latest `.zip` from [**Releases**](https://github.com/AleX10019/kiradan/releases) and extract it to a folder.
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

[GPL-3.0](LICENSE) © 2026 AleX10019
