import * as QRCode from 'qrcode'

// Part tag QR labels. The QR carries only the scan page URL with the tag id (no other data), like the WO traveler QR
// (manufacturing-orders/mo-print/mo-print-qr.ts): FRONTEND_BASE_URL is the deployed web app, so a phone opens the
// scan page (login required) straight from the printed label.
const DEFAULT_BASE_URL = 'http://localhost:5173'

export function tagScanUrl(tagId: number, base = process.env.FRONTEND_BASE_URL || DEFAULT_BASE_URL): string {
  return `${base.replace(/\/+$/, '')}/part-production/tags/${tagId}`
}

/** PNG data URL of the QR for `url`. 'M' error correction: labels are 50×30 mm and carry no logo over the code. */
export function tagQrDataUrl(url: string): Promise<string> {
  return QRCode.toDataURL(url, { type: 'image/png', margin: 1, width: 240, errorCorrectionLevel: 'M' })
}

/** P2: BU piece label → BU scan page (phone). */
export function buScanUrl(buPieceId: number, base = process.env.FRONTEND_BASE_URL || DEFAULT_BASE_URL): string {
  return `${base.replace(/\/+$/, '')}/part-production/bu/${buPieceId}`
}

/** P2: kit issue label → kit issue page. */
export function kitIssueScanUrl(issueId: number, base = process.env.FRONTEND_BASE_URL || DEFAULT_BASE_URL): string {
  return `${base.replace(/\/+$/, '')}/part-production/kit-issues/${issueId}`
}

/** Assembly piece label (D8) → scan page by project code + mark + serial, so the printed code alone identifies it. */
export function pieceScanUrl(projectCode: string, mark: string, serialNo: number, base = process.env.FRONTEND_BASE_URL || DEFAULT_BASE_URL): string {
  const q = `p=${encodeURIComponent(projectCode)}&m=${encodeURIComponent(mark.trim())}&s=${serialNo}`
  return `${base.replace(/\/+$/, '')}/part-production/assembly-pieces/scan?${q}`
}
