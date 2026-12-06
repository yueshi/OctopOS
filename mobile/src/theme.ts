/**
 * 智总管移动端视觉令牌。
 *
 * 品牌来源：原 LOGO 的青绿 + 墨色，配暖米底。所有页面只从这里取颜色、
 * 圆角和阴影，避免再出现冷灰/品牌蓝或 Ant 色板混用。
 */
export const color = {
  canvas: "#F4F4F1",
  /** 与原生 splash / 首屏一致，登录页用它避免启动闪色。 */
  launch: "#F7F7F5",
  surface: "#FFFFFF",
  surfaceMuted: "#F1F1ED",
  ink: "#1F1F1C",
  inkSecondary: "#4B4B46",
  textSecondary: "#61615B",
  muted: "#8C8C85",
  faint: "#B4B4AD",
  disabled: "#C7C7C0",
  line: "#E9E9E3",
  lineSoft: "#F1F1EC",
  teal: "#0F766E",
  tealBright: "#2DD4BF",
  tealSoft: "#E7F4F2",
  tealWash: "#F3F8F7",
  danger: "#B42318",
  dangerSoft: "#FEF3F2",
  dangerLine: "#F2D6D2",
  warning: "#B45309",
  warningSoft: "#FFFAEB",
  success: "#2E7D32",
  white: "#FFFFFF",
} as const;

export const radius = {
  card: 16,
  row: 14,
  control: 12,
  chip: 999,
} as const;
