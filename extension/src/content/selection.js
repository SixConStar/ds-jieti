// 按需注入到当前网页的截图选区层。
// 在页面真实的渲染画面上直接拖动框选（不受侧边栏宽度限制），松手后把 CSS 像素坐标回传给 background。
// 整个界面放在 closed Shadow DOM 里，不继承页面样式，也不改动页面布局。

(() => {
  if (window.top !== window) return;
  if (window.__DS_SELECTION__) return;
  window.__DS_SELECTION__ = true;

  /** @type {null | {sessionId:string, destroy:(silent?:boolean)=>void, cancel:()=>void}} */
  let active = null;

  function start(sessionId) {
    if (active) active.destroy(true);
    if (!document.documentElement) {
      chrome.runtime.sendMessage({
        type: 'selection.result',
        sessionId,
        action: 'cancelled',
      });
      return;
    }

    const host = document.createElement('div');
    host.id = 'ds-selection-host';
    host.style.cssText =
      'position:fixed !important;inset:0 !important;width:100vw !important;height:100vh !important;margin:0 !important;padding:0 !important;border:0 !important;z-index:2147483647 !important;display:block !important;background:transparent !important;pointer-events:auto !important;';
    const shadow = host.attachShadow({ mode: 'closed' });
    shadow.innerHTML = [
      '<style>',
      '  :host { all: initial; }',
      '  .wrap { position: fixed; inset: 0; cursor: crosshair; user-select: none; -webkit-user-select: none; touch-action: none; background: rgba(15,17,34,0.30); font-family: "Microsoft YaHei UI","Microsoft YaHei","PingFang SC",system-ui,sans-serif; }',
      '  .wrap.selecting { background: transparent; }',
      '  .box { position: fixed; display: none; box-sizing: border-box; border: 2px solid #6c5cff; border-radius: 2px; background: rgba(255,255,255,0.06); box-shadow: 0 0 0 9999px rgba(15,17,34,0.38), inset 0 0 0 1px rgba(255,255,255,0.72); pointer-events: none; }',
      '  .hint { position: fixed; top: 20px; left: 50%; transform: translateX(-50%); box-sizing: border-box; max-width: calc(100vw - 32px); padding: 9px 16px; border-radius: 999px; background: rgba(24,22,40,0.94); color: #fff; font-size: 13px; line-height: 1.45; white-space: nowrap; text-align: center; box-shadow: 0 8px 28px rgba(8,8,20,0.28); pointer-events: none; }',
      '  .hint b { color: #c9bfff; font-weight: 600; }',
      '  .hint kbd { display: inline-block; margin: 0 2px; padding: 0 5px; border: 1px solid rgba(255,255,255,0.28); border-radius: 4px; font: inherit; font-size: 11px; line-height: 18px; color: #e1dcff; background: rgba(255,255,255,0.08); }',
      '  .size { position: fixed; display: none; padding: 3px 7px; border-radius: 6px; background: #211d38; color: #fff; font-size: 12px; line-height: 18px; font-variant-numeric: tabular-nums; white-space: nowrap; pointer-events: none; box-shadow: 0 3px 10px rgba(0,0,0,0.22); }',
      '</style>',
      '<div class="wrap" part="wrap">',
      '  <div class="box"></div>',
      '  <div class="size"></div>',
      '  <div class="hint">拖动框选题目区域 · <kbd>Esc</kbd> 取消</div>',
      '</div>',
    ].join('');

    const wrap = shadow.querySelector('.wrap');
    const box = shadow.querySelector('.box');
    const hint = shadow.querySelector('.hint');
    const size = shadow.querySelector('.size');
    let startX = 0;
    let startY = 0;
    let dragging = false;
    let pointerId = null;
    let destroyed = false;

    function updateGeometry(x1, y1, x2, y2) {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const left = Math.max(0, Math.min(vw - 1, Math.min(x1, x2)));
      const top = Math.max(0, Math.min(vh - 1, Math.min(y1, y2)));
      const right = Math.max(0, Math.min(vw, Math.max(x1, x2)));
      const bottom = Math.max(0, Math.min(vh, Math.max(y1, y2)));
      const w = Math.max(1, Math.round(right - left));
      const h = Math.max(1, Math.round(bottom - top));
      box.style.display = 'block';
      box.style.left = left + 'px';
      box.style.top = top + 'px';
      box.style.width = w + 'px';
      box.style.height = h + 'px';
      size.style.display = 'block';
      size.textContent = w + ' × ' + h;
      const labelWidth = 86;
      size.style.left = Math.max(4, Math.min(vw - labelWidth, left)) + 'px';
      size.style.top = (top > 34 ? top - 27 : Math.min(vh - 26, top + 6)) + 'px';
      return { x: Math.round(left), y: Math.round(top), w, h };
    }

    function resetDrag(message) {
      dragging = false;
      pointerId = null;
      wrap.classList.remove('selecting');
      box.style.display = 'none';
      size.style.display = 'none';
      hint.style.display = 'block';
      if (message) hint.innerHTML = message;
    }

    function sendAndClose(action, extra) {
      if (destroyed) return;
      const viewport = {
        w: window.innerWidth,
        h: window.innerHeight,
        dpr: window.devicePixelRatio || 1,
      };
      destroy(true);
      try {
        const ret = chrome.runtime.sendMessage({
          type: 'selection.result',
          sessionId,
          action,
          viewport,
          ...extra,
        });
        if (ret && typeof ret.catch === 'function') ret.catch(() => {});
      } catch {
        // 扩展上下文失效（例如扩展被重新加载）时忽略。
      }
    }

    function cancel() {
      if (destroyed) return;
      sendAndClose('cancelled');
    }

    function preventWheel(event) {
      event.preventDefault();
    }

    function onKeyDown(event) {
      if (event.key === 'Escape' || event.key === 'Esc') {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        cancel();
        return;
      }
      if (event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
      }
    }

    function onContextMenu(event) {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }

    function onPointerDown(event) {
      if (event.button === 2) {
        event.preventDefault();
        cancel();
        return;
      }
      if (event.button !== 0 || dragging) return;
      event.preventDefault();
      event.stopPropagation();
      startX = event.clientX;
      startY = event.clientY;
      dragging = true;
      pointerId = event.pointerId;
      wrap.classList.add('selecting');
      box.style.display = 'none';
      size.style.display = 'none';
      hint.style.display = 'none';
      try {
        wrap.setPointerCapture(event.pointerId);
      } catch {
        // Safari / 某些 Embedded WebView 没有 setPointerCapture，也能靠冒泡收到 move/up。
      }
    }

    function onPointerMove(event) {
      if (!dragging || event.pointerId !== pointerId) return;
      event.preventDefault();
      event.stopPropagation();
      updateGeometry(startX, startY, event.clientX, event.clientY);
    }

    function onPointerUp(event) {
      if (!dragging || event.pointerId !== pointerId) return;
      event.preventDefault();
      event.stopPropagation();
      const rect = updateGeometry(startX, startY, event.clientX, event.clientY);
      dragging = false;
      pointerId = null;
      if (rect.w < 6 || rect.h < 6) {
        resetDrag('选区太小，请重新拖动框选 · <kbd>Esc</kbd> 取消');
        return;
      }
      sendAndClose('selected', { rect });
    }

    wrap.addEventListener('pointerdown', onPointerDown, true);
    wrap.addEventListener('pointermove', onPointerMove, true);
    wrap.addEventListener('pointerup', onPointerUp, true);
    wrap.addEventListener('pointercancel', (event) => {
      if (event.pointerId === pointerId) resetDrag('拖动被中断，请重新框选 · <kbd>Esc</kbd> 取消');
    });
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('wheel', preventWheel, { capture: true, passive: false });
    window.addEventListener('contextmenu', onContextMenu, true);

    function destroy(silent = false) {
      if (destroyed) return;
      destroyed = true;
      wrap.removeEventListener('pointerdown', onPointerDown, true);
      wrap.removeEventListener('pointermove', onPointerMove, true);
      wrap.removeEventListener('pointerup', onPointerUp, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('wheel', preventWheel, true);
      window.removeEventListener('contextmenu', onContextMenu, true);
      try {
        host.remove();
      } catch {
        // ignore
      }
      if (active && active.sessionId === sessionId) active = null;
      if (!silent) {
        // 目前所有关闭路径都会先 sendAndClose，这个分支只用于以后扩展调用。
      }
    }

    active = { sessionId, destroy, cancel };
    (document.body || document.documentElement).appendChild(host);
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message !== 'object') return;
    if (message.type === 'selection.start') {
      start(String(message.sessionId || ''));
      sendResponse({ ok: true });
      return;
    }
    if (message.type === 'selection.cancel') {
      if (active) active.cancel();
      sendResponse({ ok: true });
      return;
    }
    if (message.type === 'selection.ping') {
      sendResponse({ ok: true, active: Boolean(active) });
    }
  });
})();
