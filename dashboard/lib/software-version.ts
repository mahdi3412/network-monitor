export function compareNumericVersions(current: unknown, latest: unknown): number | null {
  const parse = (value: unknown): number[] | null => {
    const text = String(value ?? "").trim();
    if (!text) return null;
    const parts = text.match(/\d+/g);
    if (!parts?.length) return null;
    const numbers = parts.slice(0, 12).map((part) => Number(part));
    return numbers.every((n) => Number.isSafeInteger(n)) ? numbers : null;
  };
  const a = parse(current), b = parse(latest);
  if (!a || !b) return null;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i++) {
    const left = a[i] ?? 0, right = b[i] ?? 0;
    if (left < right) return -1;
    if (left > right) return 1;
  }
  return 0;
}

export function isOutdatedVersion(current: unknown, latest: unknown): boolean | null {
  const comparison = compareNumericVersions(current, latest);
  return comparison == null ? null : comparison < 0;
}

export function softwareCatalogKey(name: unknown, publisher: unknown) {
  return String(name ?? "").trim().toLocaleLowerCase("en-US") + "|" +
    String(publisher ?? "").trim().toLocaleLowerCase("en-US");
}
