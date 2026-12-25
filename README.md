# KiraDan

Chrome / Edge extension (Manifest V3) that turns YouTube comments into **interactive 3D flying danmaku** across the video player — featuring click-to-inspect & reply directly on flying comments, spring-bounce drag & physics throw, iOS-style right-click context preview with native YouTube reporting, 3D Depth of Field blur, smooth seek scrub animations, monochrome Ghost Comments with self-reply, Creator Heart support, full image/GIF support, custom Web Audio sound design, saved profiles, and 5 languages.

> Tiện ích Chrome/Edge biến bình luận YouTube thành **danmaku 3D tương tác trực tiếp ngay trên video** — bấm vào bình luận đang bay để xem thời gian, thả Like, thả Tim chủ kênh, đọc & trả lời phản hồi; cầm kéo nẩy lò xo từng lớp & ném trượt vật lý; chuột phải mở hộp tùy chọn kiểu iOS kèm sao chép link & báo vi phạm gốc YouTube; độ sâu trường ảnh 3D (Depth of Field); animation tua tiến/lùi mượt; Ghost Comment trắng đen có bóng ma & tự trả lời ảo; hiệu ứng âm thanh kèm chớp sáng 2 frame; quản lý hồ sơ và hỗ trợ 5 ngôn ngữ.

---

## Features / Tính năng nổi bật

- **Interactive Flying Comments (Click, Like, Heart, Reply):**
  - **Click** any flying comment to brake it smoothly to a stop, pull it forward from 3D depth into sharp focus, and reveal its localized **timestamp**, **Like button & count** (real YouTube Like), **Creator Heart button** (when watching videos from your own channel!), **`∨ N replies`**, and **Reply** button. Click it again (or click outside — without pausing the video!) to release it smoothly back into flight.
  - **Grab, Drag & Physics Throw:** Press, hold, and drag any flying comment across the screen — its **Avatar → Name → Text → Image/Buttons** follow with **underdamped spring bounce inertia**, and releasing with momentum throws it smoothly with air friction and soft top/bottom edge bounces before merging back into the stream.
- **Top-Left Replies Panel & Dual Reply-Fly Animations:**
  - Clicking **`∨ N replies`** flies the comment's Avatar, Name, Text, and Image/GIF smoothly via staggered FLIP animation into a clean **top-left Replies Panel** showing the full uncut text, GIFs, per-reply Like/Heart/Reply (`@mention` auto-fill), and paginated **"Show more replies"** loading for threads with many replies.
  - Replying to a comment with **no replies yet** flies your reply directly underneath that comment; replying when replies already exist opens a bouncy slot inside the top-left panel and flies your reply right into it. Clicking outside flies the comment back to its original spot while **automatically avoiding collisions** with other flying comments.
- **iOS-Style Comment Right-Click Menu:** Right-click any flying comment to fly its full preview (Avatar, Name, Text, and Image/GIF) into the top of a native YouTube-styled context menu with **Copy text**, **Copy link(s)** (one button per URL), **Like / Liked**, **Creator Heart** (on your own videos), **Report** (opens YouTube's official *"Report — What's going on?"* dialog directly!), and **Reply**.
- **3D Depth of Field (DoF) & Smooth Seek Scrubbing:** Toggle **3D Depth of Field** and adjust blur strength (`0.5–6.0 px`) with live popup preview so distant comments look softly out of focus and snap crystal-clear when clicked. Seeking forward/backward smoothly glides all comments along an exponential deceleration curve.
- **Upgraded Ghost Comment (Virtual Mode) & Self-Reply:** Toggle **`👻`** on the video bar to launch monochrome **Ghost Comments** (grayscale avatar + drifting ghostly wisp trails) tagged *"Virtual comment / Comment không có thật"*. You can click, drag, throw, Like virtually, and **reply virtually to your own Ghost Comments** (virtual replies also render with monochrome ghostly styling + mini ghost badge) without posting anything to YouTube.
- **2-Frame Impact Flash & Custom Sound Design:** Both **Curved arc** and **Straight float** launch modes fire a crisp 2-frame incandescent white flash synced 1:1 with each rapid letter-tick SFX and automatic video audio ducking.
- **Subtitle-Style Status Toasts & Deep Synergy with [KiraGlass v2.2](https://github.com/AleX10019/kiraglass):** Status notifications appear cleanly as bottom-center subtitle pills. When paired with **KiraGlass**, the **Replies Panel**, **Right-Click Menu**, and **Subtitle Toasts** automatically adopt your active **Liquid Glass / Standard Blur / Clear** style, spring bounce, rubber-band drag & wheel overscroll, and Tilt 3D settings — while falling back seamlessly to YouTube's native popup look when KiraGlass is off.
- **Smart Pacing, Background Highlight Scan, Profiles & 5 Languages:** Balances density (`1–100/min`), scans up to `+2000` extra comments in the background without touching YouTube's comments DOM, lazy-mounts interactive controls for ultra-light CPU/GPU/RAM usage, supports JSON Profiles Import/Export, 5 languages (**English, Tiếng Việt, 日本語, 简体中文, 한국어**), and 1-click Windows `Update.bat` with SHA-256 verification.

---

## Quick Guide to New v2.0 Features / Hướng dẫn nhanh tính năng mới v2.0

### 1. Click, Drag & Throw Flying Comments / Bấm xem, kéo giữ & ném bình luận
- **Click** a flying comment to pause it smoothly in place, pull it forward from 3D depth, and show its posted time, **Like**, **Creator Heart** (on your own channel's videos), **`∨ N replies`**, and **Reply**. Click it again or click outside to let it fly on (clicking outside will never pause the video).
- **Hold & drag** any comment to move it around with bouncy spring lag between Avatar, Name, Text, and Media — flick to **throw** it physically across the screen.

> *Bấm vào bình luận đang bay để dừng mượt, kéo từ chiều sâu 3D tiến lại gần rõ nét và hiện thời gian, nút **Thích**, nút **Tim chủ kênh** (trên video kênh của bạn), **`∨ N phản hồi`** và nút **Trả lời**. Bấm lại vào bình luận đó hoặc bấm ra ngoài (không làm tạm dừng video) để thả bay tiếp. Nhấn giữ kéo bình luận để chơi hiệu ứng nẩy lò xo từng lớp, hoặc vẩy tay **ném trượt vật lý** cho bay tiếp.*

### 2. Read & Reply in the Top-Left Replies Panel / Đọc & trả lời phản hồi
- Click **`∨ N replies`** to fly the comment into the top-left panel and scroll through replies (with **"Show more replies"** pagination for long threads, full uncut text, and GIFs).
- Click the **Reply** arrow on the main comment or on any specific replier (auto-fills `@Username `) — the video bar comment box transforms into a reply box. Press `Enter` to launch your reply (or `Esc` / click outside to cancel and return the comment safely without overlapping other comments).

> *Bấm **`∨ N phản hồi`** để đưa bình luận gốc lên khối góc trên trái đọc toàn bộ phản hồi (có nút **Xem thêm phản hồi** khi nhiều người trả lời, hỗ trợ ảnh/GIF & Like/Tim/Trả lời từng người tự điền `@Tên`). Khi trả lời người đầu tiên, câu trả lời bay ngay cạnh dưới bình luận gốc; khi đã có phản hồi, hộp góc trên trái bung chỗ trống đón câu trả lời bay vào.*

### 3. Right-Click Menu & Official YouTube Report / Chuột phải & Báo vi phạm
- **Right-click** any flying comment to dock its full preview (including GIFs) into a native YouTube context menu with **Copy text**, **Copy link(s)** (every URL detected gets its own copy button), **Like**, **Creator Heart** (own videos), **Report** (opens YouTube's official Report dialog directly), and **Reply**.

> *Chuột phải vào bình luận bay để đưa bình luận (kèm ảnh/GIF) lên đầu hộp tùy chọn: **Sao chép văn bản**, **Sao chép từng đường link** (nếu có nhiều link), **Thích**, **Thả tim chủ kênh**, **Báo vi phạm** (mở thẳng hộp thoại Báo cáo chính chủ YouTube), và **Phản hồi**.*

### 4. 3D Depth of Field & Ghost Comment Self-Reply / Độ sâu trường ảnh 3D & Ghost Comment
- Enable/disable **3D Depth of Field** and adjust **Depth blur strength (`0.5–6.0 px`)** in the **KiraDan** popup.
- Click **`👻`** on the video bar to toggle **Ghost Comment** mode: launched comments fly in monochrome with ghostly wisp trails, show a *"Virtual comment / Comment không có thật"* tag, and let you Like or **reply virtually to yourself** without posting anything to YouTube.

---

## Installation / Cài đặt

1. Download the latest `.zip` from [**Releases**](https://github.com/AleX10019/youtube-danmaku/releases) and extract it to a folder.
2. Open `chrome://extensions` (or `edge://extensions`).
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
