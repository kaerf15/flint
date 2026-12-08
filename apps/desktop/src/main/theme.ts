/** Foxmail-style --plane-1 for each theme; the window shows it before the renderer paints. */
export const PLANE_1_DARK = "#1b1f27";
export const PLANE_1_LIGHT = "#FFFFFF";

export function planeBackground(dark: boolean): string {
  return dark ? PLANE_1_DARK : PLANE_1_LIGHT;
}
