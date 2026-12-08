export function getPriceGradeBadgeStyle(color?: string) {
  const backgroundColor = color ?? "#475569";
  const rgb = Number.parseInt(backgroundColor.slice(1), 16);
  const [red, green, blue] = [rgb >> 16, (rgb >> 8) & 255, rgb & 255].map((channel) => {
    const srgb = channel / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  return { backgroundColor, color: luminance > 0.179 ? "#000" : "#fff" };
}
