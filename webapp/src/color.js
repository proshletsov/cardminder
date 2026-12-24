// Цветовые хелперы (hex/смешивание/яркость) — чистые функции без состояния.

export function parseHexColor(value) {
  const s = String(value || '').trim();
  const m = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(s);
  if (!m) return null;
  let hex = m[1];
  if (hex.length === 3)
    hex = hex
      .split('')
      .map(function (c) {
        return c + c;
      })
      .join('');
  return {
    r: parseInt(hex.slice(0, 2), 16),
    g: parseInt(hex.slice(2, 4), 16),
    b: parseInt(hex.slice(4, 6), 16),
  };
}

export function rgbToHex(rgb) {
  const to = function (n) {
    return Math.max(0, Math.min(255, Math.round(n)))
      .toString(16)
      .padStart(2, '0');
  };
  return '#' + to(rgb.r) + to(rgb.g) + to(rgb.b);
}

export function mixHex(a, b, t) {
  const ca = parseHexColor(a) || { r: 0, g: 0, b: 0 };
  const cb = parseHexColor(b) || { r: 255, g: 255, b: 255 };
  return rgbToHex({
    r: ca.r + (cb.r - ca.r) * t,
    g: ca.g + (cb.g - ca.g) * t,
    b: ca.b + (cb.b - ca.b) * t,
  });
}

export function darkenHex(color, amount) {
  return mixHex(color, '#000000', amount);
}

export function lightenHex(color, amount) {
  return mixHex(color, '#ffffff', amount);
}

export function hexToRgba(color, alpha) {
  const c = parseHexColor(color) || { r: 0, g: 0, b: 0 };
  return 'rgba(' + c.r + ', ' + c.g + ', ' + c.b + ', ' + alpha + ')';
}

export function luminance(color) {
  const c = parseHexColor(color);
  if (!c) return 0;
  return (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b) / 255;
}
