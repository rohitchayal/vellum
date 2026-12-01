export function pageCount(scrollWidth: number, columnWidth: number, gap: number): number {
  if (columnWidth <= 0) return 1;
  const stride = columnWidth + gap;
  return Math.max(1, Math.round((scrollWidth + gap) / stride));
}

export function pageForOffset(offset: number, chars: number, pages: number): number {
  if (pages <= 1 || chars <= 0) return 0;
  const page = Math.floor((Math.max(0, offset) / chars) * pages);
  return Math.min(pages - 1, Math.max(0, page));
}

export function bookFraction(charsBefore: number, chars: number, offset: number, total: number): number {
  if (total <= 0) return 0;
  return Math.min(1, Math.max(0, (charsBefore + Math.min(chars, Math.max(0, offset))) / total));
}
