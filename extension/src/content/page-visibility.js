// 注入到 MAIN world（document_start）。DeepSeek 的思考/流式回答在高亮或分帧调度时会依赖
// requestAnimationFrame；而后台标签页里 rAF 会被浏览器暂停、document.hidden 为 true，
// 导致侧边栏一直停在“思考中”，只有切到 DeepSeek 标签页才继续渲染。
//
// 这个脚本让页面认为自己始终可见，并为后台标签页里的 rAF 提供 setTimeout 回退。
// 仅影响 chat.deepseek.com 的 MAIN world；不读取页面数据，不修改网络请求。

(() => {
  if (window.__DS_VISIBILITY_SHIM__) return;

  const docProto = Document.prototype;
  const hiddenDesc = Object.getOwnPropertyDescriptor(docProto, 'hidden');
  const visibilityDesc = Object.getOwnPropertyDescriptor(docProto, 'visibilityState');
  const nativeHiddenGetter = hiddenDesc && hiddenDesc.get;

  const reallyHidden = () => {
    try {
      return nativeHiddenGetter ? Boolean(nativeHiddenGetter.call(document)) : false;
    } catch {
      return false;
    }
  };

  // 保存原始 rAF，供真正可见时使用。
  const nativeRaf =
    typeof window.requestAnimationFrame === 'function'
      ? window.requestAnimationFrame.bind(window)
      : (cb) => setTimeout(() => cb(performance.now()), 16);
  const nativeCancelRaf =
    typeof window.cancelAnimationFrame === 'function'
      ? window.cancelAnimationFrame.bind(window)
      : (id) => clearTimeout(id);
  const rafTimers = new Map();
  let nextRafId = 1;

  try {
    window.requestAnimationFrame = function requestAnimationFrame(callback) {
      if (typeof callback !== 'function') return nativeRaf(callback);
      if (!reallyHidden()) return nativeRaf(callback);
      // 后台标签页的 rAF 被暂停：用定时器驱动，至少每轮事件循环继续推进渲染。
      const id = nextRafId++;
      const timer = setTimeout(() => {
        rafTimers.delete(id);
        try {
          callback(performance.now());
        } catch (err) {
          setTimeout(() => {
            throw err;
          }, 0);
        }
      }, 16);
      rafTimers.set(id, timer);
      return id;
    };

    window.cancelAnimationFrame = function cancelAnimationFrame(id) {
      if (rafTimers.has(id)) {
        clearTimeout(rafTimers.get(id));
        rafTimers.delete(id);
        return;
      }
      try {
        nativeCancelRaf(id);
      } catch {
        // ignore
      }
    };
  } catch {
    // 页面若冻结 rAF 属性，仍可继续走下面的 visibility 覆盖。
  }

  // requestIdleCallback 在隐藏标签页里也可能长期不触发；同样提供定时器回退。
  try {
    const nativeIdle =
      typeof window.requestIdleCallback === 'function' ? window.requestIdleCallback.bind(window) : null;
    const nativeCancelIdle =
      typeof window.cancelIdleCallback === 'function' ? window.cancelIdleCallback.bind(window) : null;
    if (nativeIdle) {
      const idleTimers = new Map();
      let nextIdleId = 1;
      window.requestIdleCallback = function requestIdleCallback(callback, options) {
        if (typeof callback !== 'function') return nativeIdle(callback, options);
        if (!reallyHidden()) return nativeIdle(callback, options);
        const id = nextIdleId++;
        const started = performance.now();
        const timer = setTimeout(() => {
          idleTimers.delete(id);
          try {
            callback({
              didTimeout: Boolean(options && options.timeout && performance.now() - started >= options.timeout),
              timeRemaining: () => Math.max(0, 50 - (performance.now() - started)),
            });
          } catch (err) {
            setTimeout(() => {
              throw err;
            }, 0);
          }
        }, 1);
        idleTimers.set(id, timer);
        return id;
      };
      window.cancelIdleCallback = function cancelIdleCallback(id) {
        if (idleTimers.has(id)) {
          clearTimeout(idleTimers.get(id));
          idleTimers.delete(id);
          return;
        }
        try {
          nativeCancelIdle?.(id);
        } catch {
          // ignore
        }
      };
    }
  } catch {
    // 没有 requestIdleCallback 或不可写时忽略。
  }

  // 让页面脚本认为始终可见；真实可见性仍由 reallyHidden() 给 rAF 回退判断。
  try {
    Object.defineProperty(docProto, 'hidden', {
      configurable: true,
      enumerable: hiddenDesc ? hiddenDesc.enumerable : true,
      get() {
        return false;
      },
    });
    Object.defineProperty(docProto, 'visibilityState', {
      configurable: true,
      enumerable: visibilityDesc ? visibilityDesc.enumerable : true,
      get() {
        return 'visible';
      },
    });
  } catch {
    // ignore
  }

  try {
    Object.defineProperty(window, '__DS_VISIBILITY_SHIM__', {
      value: Object.freeze({ reallyHidden }),
      configurable: true,
    });
  } catch {
    // ignore
  }
})();
