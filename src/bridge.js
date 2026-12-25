/*
 * Chạy trong MAIN world của trang YouTube.
 * Nhiệm vụ: đọc ytcfg (INNERTUBE_CONTEXT, SESSION_INDEX, DELEGATED_SESSION_ID...)
 * và thông tin player rồi trả về cho content script (isolated world) qua window.postMessage.
 */
(() => {
  'use strict';
  if (window.__ytdmBridge) return;
  window.__ytdmBridge = true;

  const cfgGet = (key) => {
    const cfg = window.ytcfg;
    if (!cfg) return undefined;
    try {
      if (typeof cfg.get === 'function') return cfg.get(key);
    } catch (_) { /* ignore */ }
    return cfg.data_ ? cfg.data_[key] : undefined;
  };

  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.__ytdm !== 'req') return;
    const { id, type, data } = e.data;
    let payload = null;
    try {
      if (type === 'config') {
        const si = cfgGet('SESSION_INDEX');
        payload = {
          context: cfgGet('INNERTUBE_CONTEXT') || null,
          apiKey: cfgGet('INNERTUBE_API_KEY') || null,
          clientVersion: cfgGet('INNERTUBE_CLIENT_VERSION') || null,
          sessionIndex: si !== undefined && si !== null ? String(si) : '0',
          delegatedSessionId: cfgGet('DELEGATED_SESSION_ID') || null,
          visitorData: cfgGet('VISITOR_DATA') || null,
          loggedIn: !!cfgGet('LOGGED_IN'),
        };
      } else if (type === 'player') {
        const p = document.getElementById('movie_player');
        if (p && typeof p.getVideoData === 'function') {
          const vd = p.getVideoData() || {};
          payload = {
            videoId: vd.video_id || null,
            isLive: !!vd.isLive,
            duration: typeof p.getDuration === 'function' ? p.getDuration() : 0,
          };
        }
      } else if (type === 'openReportDialog') {
        // Mượn trực tiếp hộp thoại "Báo cáo — Nội dung có vấn đề gì?" chính chủ của YouTube
        const app = document.querySelector('ytd-app');
        const ep = data && data.reportEndpoint;
        let opened = false;

        const dispatchReportCmd = (rawCmd) => {
          if (!rawCmd || !rawCmd.getReportFormEndpoint || !app) return false;
          const cmd = rawCmd.commandMetadata
            ? rawCmd
            : {
                commandMetadata: { webCommandMetadata: { sendPost: true, apiUrl: '/youtubei/v1/flag/get_form' } },
                getReportFormEndpoint: rawCmd.getReportFormEndpoint,
              };
          try {
            app.dispatchEvent(new CustomEvent('yt-action', {
              bubbles: true,
              composed: true,
              detail: {
                actionName: 'yt-service-request',
                args: [app, cmd],
                optionalAction: false,
                returnValue: [],
              },
            }));
            return true;
          } catch (_) { /* ignore */ }
          try {
            if (typeof app.resolveCommand === 'function') {
              app.resolveCommand(cmd);
              return true;
            }
          } catch (_) { /* ignore */ }
          return false;
        };

        // Cách 1: Dùng trực tiếp command getReportFormEndpoint lấy được từ InnerTube (không cần cuộn trang!)
        if (ep && ep.getReportFormEndpoint) {
          opened = dispatchReportCmd(ep);
        }

        // Cách 2: Quét DOM bình luận bên dưới (đọc trực tiếp data Polymer hoặc kích nút 3 chấm → Báo vi phạm)
        if (!opened && data) {
          const wantId = String(data.commentId || '');
          const wantText = String(data.text || '').trim().slice(0, 80);
          const wantAuthor = String(data.author || '').trim().toLowerCase();
          const nodes = document.querySelectorAll('ytd-comment-view-model, ytd-comment-renderer');
          for (const node of nodes) {
            const contentEl = node.querySelector('#content-text');
            const authEl = node.querySelector('#author-text, a[href*="/@"]');
            const nt = contentEl ? contentEl.textContent.trim() : '';
            const na = authEl ? authEl.textContent.trim().toLowerCase() : '';
            const idMatch = wantId && node.data && (
              node.data.commentId === wantId ||
              (node.data.commentKey && String(node.data.commentKey).includes(wantId))
            );
            const textMatch = wantText && nt.includes(wantText) && (!wantAuthor || na.includes(wantAuthor));
            if (idMatch || textMatch) {
              const menuBtn = node.querySelector('#action-menu button, ytd-menu-renderer button');
              if (menuBtn) {
                menuBtn.click();
                opened = true;
                setTimeout(() => {
                  const items = document.querySelectorAll('ytd-menu-popup-renderer ytd-menu-service-item-renderer, tp-yt-paper-listbox ytd-menu-service-item-renderer');
                  for (const it of items) {
                    const txt = (it.textContent || '').toLowerCase();
                    if (/report|báo vi phạm|báo cáo|報告|举报|신고/.test(txt)) {
                      it.click();
                      break;
                    }
                  }
                }, 140);
                break;
              }
            }
          }
        }
        payload = { ok: opened };
      }
      payload = payload ? JSON.parse(JSON.stringify(payload)) : null;
    } catch (_) {
      payload = null;
    }
    window.postMessage({ __ytdm: 'res', id, payload }, '*');
  });
})();
