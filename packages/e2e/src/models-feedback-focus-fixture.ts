export const focusFixtureScript = `(() => {
  const records = [];
  const describe = node => ({ tag: node?.tagName ?? null, id: node?.id ?? null,
    start: typeof node?.selectionStart === 'number' ? node.selectionStart : null,
    end: typeof node?.selectionEnd === 'number' ? node.selectionEnd : null });
  const sample = event => ({ at: Date.now(), url: location.href,
    type: event.type, target: describe(event.target),
    active: describe(document.activeElement) });
  for (const type of ['focus', 'blur', 'focusin', 'focusout', 'mousedown',
    'mouseup', 'keydown', 'input']) {
    document.addEventListener(type, event => {
      records.push(sample(event));
    }, true);
  }
  window.modelsFocusSnapshots = [];
  const snapshot = () => ({ url: location.href, at: Date.now(),
    active: describe(document.activeElement), records: records.slice() });
  const children = () => {
    for (const frame of document.querySelectorAll('iframe')) {
      frame.contentWindow.postMessage({ type: 'models-focus-request' },
        new URL(frame.src, location.href).origin);
    }
  };
  window.addEventListener('message', event => {
    if (!event.origin.startsWith('http://')) return;
    const origin = new URL(event.origin);
    if (!['localhost', '127.0.0.1'].includes(origin.hostname) ||
      origin.port !== location.port) return;
    const data = event.data;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'models-focus-request') {
      window.top.postMessage({ type: 'models-focus-response', value: snapshot() },
        'http://127.0.0.1:' + location.port);
      children();
    } else if (data.type === 'models-focus-response' && window === window.top &&
      typeof data.value?.url === 'string' && Array.isArray(data.value.records)) {
      window.modelsFocusSnapshots.push(data.value);
    }
  });
  window.modelsSnapshotFocus = async () => {
    window.modelsFocusSnapshots = [snapshot()];
    children();
    await new Promise(resolve => setTimeout(resolve, 50));
    return window.modelsFocusSnapshots;
  };
})();`;
