// Владельцы/категории карт CardMinder (хранятся внутри зашифрованного сейфа).
// Формат: [{ key, label }] — key стабильный слаг, label отображаемое имя.

export const DEFAULT_OWNERS = [
  { key: 'me', label: 'Я' },
  { key: 'wife', label: 'Жена' },
  { key: 'father', label: 'Отец' },
];

export const MAX_OWNERS = 30;

export function normalizeOwnerKey(value) {
  const key = String(value == null ? '' : value)
    .trim()
    .toLowerCase();
  if (!/^[a-z0-9_-]{1,32}$/.test(key)) return null;
  return key;
}

export function normalizeOwnerLabel(value) {
  const label = String(value == null ? '' : value)
    .trim()
    .replace(/\s+/g, ' ');
  if (!label || label.length > 40) return null;
  return label;
}

export function normalizeOwners(input) {
  if (!Array.isArray(input) || !input.length || input.length > MAX_OWNERS) return null;
  const out = [];
  const seen = new Set();
  for (const item of input) {
    if (!item || typeof item !== 'object') return null;
    const key = normalizeOwnerKey(item.key);
    const label = normalizeOwnerLabel(item.label);
    if (!key || !label || seen.has(key)) return null;
    seen.add(key);
    out.push({ key, label });
  }
  return out;
}

export function ownersToMap(owners) {
  const map = {};
  for (const owner of Array.isArray(owners) ? owners : []) {
    if (owner && owner.key) map[owner.key] = owner.label;
  }
  return map;
}
