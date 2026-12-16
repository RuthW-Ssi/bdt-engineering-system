// 50 x 30 mm labels on A4, 4 columns x 9 rows (200 x 270 mm) with a 5 mm page margin (browser print, no PDF).
export const LABEL_MM = { w: 50, h: 30, cols: 4, rows: 9 }
export const labelsPerPage = LABEL_MM.cols * LABEL_MM.rows

export function chunkLabels<T>(items: T[], size = labelsPerPage): T[][] {
  const pages: T[][] = []
  for (let i = 0; i < items.length; i += size) pages.push(items.slice(i, i + size))
  return pages
}

export const PRINT_CSS = `
.pt-sheet { display: grid; grid-template-columns: repeat(${LABEL_MM.cols}, ${LABEL_MM.w}mm); grid-auto-rows: ${LABEL_MM.h}mm; width: ${LABEL_MM.w * LABEL_MM.cols}mm; margin: 0 auto 8mm; background: #fff; }
.pt-label { box-sizing: border-box; width: ${LABEL_MM.w}mm; height: ${LABEL_MM.h}mm; padding: 1.5mm; display: flex; gap: 1.5mm; border: 0.2mm dashed #ccc; overflow: hidden; font-family: Arial, sans-serif; color: #000; }
.pt-label img { width: 25mm; height: 25mm; flex: none; image-rendering: pixelated; }
.pt-text { display: flex; flex-direction: column; justify-content: space-between; min-width: 0; font-size: 7pt; line-height: 1.15; }
.pt-mark { font-size: 11pt; font-weight: 700; word-break: break-all; }
@media print {
  @page { size: A4 portrait; margin: 5mm; }
  body * { visibility: hidden; }
  .pt-print-root, .pt-print-root * { visibility: visible; }
  .pt-print-root { position: absolute; left: 0; top: 0; width: 100%; }
  .pt-noprint { display: none !important; }
  .pt-sheet { margin: 0; page-break-after: always; break-after: page; width: ${LABEL_MM.w * LABEL_MM.cols}mm; }
  .pt-sheet:last-child { page-break-after: auto; break-after: auto; }
  .pt-label { border-color: transparent; }
}
`

