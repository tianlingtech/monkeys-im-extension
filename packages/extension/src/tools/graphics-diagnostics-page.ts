export function readGraphics(maxCanvases: number, scanLimit: number) {
  const viewport = { width: innerWidth, height: innerHeight, devicePixelRatio };
  const canvases: {
    index: number;
    buffer: { width: number; height: number };
    rect: { x: number; y: number; width: number; height: number };
    cssVisible: boolean;
    intersectsViewport: boolean;
    webgl: { contextLost: "unknown"; reason: "existing_context_reference_unavailable" };
  }[] = [];
  const roots: (Document | ShadowRoot)[] = [document];
  let scannedElements = 0;
  let truncated = false;
  for (let rootIndex = 0; rootIndex < roots.length; rootIndex += 1) {
    const walker = document.createTreeWalker(
      roots[rootIndex]!, NodeFilter.SHOW_ELEMENT,
    );
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (scannedElements >= scanLimit || canvases.length >= maxCanvases) {
        truncated = true;
        break;
      }
      scannedElements += 1;
      const element = node as Element;
      if (element.shadowRoot) {
        if (roots.length < 32) roots.push(element.shadowRoot);
        else truncated = true;
      }
      if (!(element instanceof HTMLCanvasElement)) continue;
      const box = element.getBoundingClientRect();
      const rect = { x: box.x, y: box.y, width: box.width, height: box.height };
      canvases.push({ index: canvases.length,
        buffer: { width: element.width, height: element.height }, rect,
        cssVisible: element.checkVisibility({ checkOpacity: true,
          checkVisibilityCSS: true }) && rect.width > 0 && rect.height > 0,
        intersectsViewport: rect.width > 0 && rect.height > 0
          && rect.x < viewport.width && rect.y < viewport.height
          && rect.x + rect.width > 0 && rect.y + rect.height > 0,
        webgl: { contextLost: "unknown",
          reason: "existing_context_reference_unavailable" },
      });
    }
    if (scannedElements >= scanLimit || canvases.length >= maxCanvases) {
      truncated = true;
      break;
    }
  }
  return { visibilityScope: "frame_local_css_and_viewport", viewport,
    canvases, scannedElements, truncated };
}
