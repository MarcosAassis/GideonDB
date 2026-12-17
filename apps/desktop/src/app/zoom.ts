const ZOOM_KEY = "gideondb-zoom";
const MIN_ZOOM = -8;
const MAX_ZOOM = 10;

export function clampZoom(level: number): number {
  if (!Number.isFinite(level)) return 0;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(level)));
}

export function zoomScale(level: number): number {
  return 1.1 ** clampZoom(level);
}

export function readZoom(): number {
  try {
    const raw = Number(localStorage.getItem(ZOOM_KEY));
    return clampZoom(Number.isFinite(raw) ? raw : 0);
  } catch {
    return 0;
  }
}

export function applyZoom(level: number): number {
  const next = clampZoom(level);
  try {
    localStorage.setItem(ZOOM_KEY, String(next));
  } catch {
    // O tamanho da tela continua valendo nesta sessão.
  }
  document.documentElement.style.zoom = next === 0 ? "" : String(zoomScale(next));
  return next;
}

export function zoomFromKey(event: { key: string; code: string; shiftKey: boolean }): -1 | 0 | 1 | null {
  const zoomIn = event.key === "+" || event.key === "=" || event.code === "NumpadAdd" || event.code === "Equal";
  const zoomOut = event.key === "-" || event.key === "_" || event.code === "NumpadSubtract" || event.code === "Minus";
  const reset = !event.shiftKey && (event.key === "0" || event.code === "Digit0" || event.code === "Numpad0");
  if (reset) return 0;
  if (zoomIn) return 1;
  if (zoomOut) return -1;
  return null;
}
