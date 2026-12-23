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
    const { id, type } = e.data;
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
      }
      payload = payload ? JSON.parse(JSON.stringify(payload)) : null;
    } catch (_) {
      payload = null;
    }
    window.postMessage({ __ytdm: 'res', id, payload }, '*');
  });
})();
