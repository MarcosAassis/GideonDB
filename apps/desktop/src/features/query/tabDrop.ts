export type DropZone = "left" | "right" | "up" | "down" | "center";

export function dropZone(
  rect: { left: number; top: number; width: number; height: number },
  x: number,
  y: number,
): DropZone {
  if (rect.width <= 0 || rect.height <= 0) return "center";
  const rx = (x - rect.left) / rect.width;
  const ry = (y - rect.top) / rect.height;
  if (rx < 0 || rx > 1 || ry < 0 || ry > 1) return "center";
  const horizontal = Math.min(rx, 1 - rx);
  const vertical = Math.min(ry, 1 - ry);
  if (horizontal > 0.22 && vertical > 0.22) return "center";
  if (horizontal <= vertical) return rx < 0.5 ? "left" : "right";
  return ry < 0.5 ? "up" : "down";
}
