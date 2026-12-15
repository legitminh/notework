export const pdfMarginSides = ['left', 'right', 'top', 'bottom'] as const;
export type PdfMarginSide = typeof pdfMarginSides[number];
export type PdfMargins = Record<PdfMarginSide, number>;
export const PDF_MARGINS_KEY = 'notework:pdf-margins';
export const defaultPdfMargins = (): PdfMargins => ({ left: 1, right: 1, top: 1, bottom: 1 });

export function normalizePdfMargins(value: unknown): PdfMargins {
  const margins = defaultPdfMargins();
  if (!value || typeof value !== 'object') return margins;
  for (const side of pdfMarginSides) {
    const candidate = (value as Partial<PdfMargins>)[side];
    if (typeof candidate === 'number' && Number.isFinite(candidate) && candidate >= 0) margins[side] = candidate;
  }
  return margins;
}

export function readPdfMargins(): PdfMargins {
  try { return normalizePdfMargins(JSON.parse(localStorage.getItem(PDF_MARGINS_KEY) ?? 'null')); }
  catch { return defaultPdfMargins(); }
}

/** How a text document exports: printed page size, where pages break, and plain-text embeds. */
export interface ExportOptions {
  pages: 'single' | 'a4' | 'letter';
  /** Start every embedded page of the document (a chapter) on a new page. */
  breakEmbeds: boolean;
  /** Start every top-level heading on a new page. */
  breakHeadings: boolean;
  /** Plain text: put each embedded page's text in place of its \page line. */
  expandEmbeds: boolean;
}
export const EXPORT_OPTIONS_KEY = 'notework:export-options';
export const defaultExportOptions = (): ExportOptions => ({ pages: 'single', breakEmbeds: false, breakHeadings: false, expandEmbeds: true });

export function readExportOptions(): ExportOptions {
  const options = defaultExportOptions();
  try {
    const saved = JSON.parse(localStorage.getItem(EXPORT_OPTIONS_KEY) ?? 'null') as Partial<ExportOptions> | null;
    if (saved && typeof saved === 'object') {
      if (saved.pages === 'a4' || saved.pages === 'letter' || saved.pages === 'single') options.pages = saved.pages;
      for (const key of ['breakEmbeds', 'breakHeadings', 'expandEmbeds'] as const) if (typeof saved[key] === 'boolean') options[key] = saved[key];
    }
  } catch { /* Defaults when storage is unavailable. */ }
  return options;
}

export function saveExportOptions(options: ExportOptions) {
  try { localStorage.setItem(EXPORT_OPTIONS_KEY, JSON.stringify(options)); }
  catch { /* Options still apply to this export. */ }
}
