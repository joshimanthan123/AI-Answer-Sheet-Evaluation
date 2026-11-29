export interface PadPoint {
  x: number;
  y: number;
  pressure?: number;
  time?: number;
  pointerType?: string;
}

export interface PadStroke {
  points: PadPoint[];
  color: string;
  width: number;
  order?: number;
  isEraser?: boolean;
  pressureEnabled?: boolean;
}

export interface PadPage {
  pageNumber: number;
  strokes: PadStroke[];
  redoStack?: PadStroke[];
  imageDataUrl?: string;
  updatedAt?: string;
}

export const LOGICAL_PAGE_WIDTH = 1200;
export const LOGICAL_PAGE_HEIGHT = 820;

export function isEraserStroke(stroke: PadStroke): boolean {
  if (stroke.isEraser) return true;
  const c = (stroke.color || '').trim().toLowerCase();
  return c === '#fcfeff' || c === '#ffffff' || c === '#fff' || c === 'white' || c === '#f8fafc';
}

/**
 * Renders a list of digital strokes onto a 2D canvas context using smooth quadratic
 * Bezier midpoints and optional pressure-sensitive width modulation.
 * When `useDestinationOutForEraser` is true (interactive canvas with separate paper layer),
 * eraser strokes cleanly erase ink without disturbing paper guide lines.
 * When false (opaque white export for PNG/PDF/OCR), eraser strokes paint pure white (#FFFFFF).
 */
export function renderStrokesSmooth(
  ctx: CanvasRenderingContext2D,
  strokes: PadStroke[],
  options: {
    scaleX?: number;
    scaleY?: number;
    offsetX?: number;
    offsetY?: number;
    useDestinationOutForEraser?: boolean;
    forceDarkInkForOcr?: boolean;
  } = {}
): void {
  const {
    scaleX = 1,
    scaleY = 1,
    offsetX = 0,
    offsetY = 0,
    useDestinationOutForEraser = true,
    forceDarkInkForOcr = false,
  } = options;
  const widthScale = (scaleX + scaleY) * 0.5;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  for (const stroke of strokes) {
    const pts = stroke.points || [];
    if (pts.length === 0) continue;

    const eraser = isEraserStroke(stroke);
    ctx.globalCompositeOperation =
      eraser && useDestinationOutForEraser ? 'destination-out' : 'source-over';
    const strokeColor = eraser
      ? '#FFFFFF'
      : forceDarkInkForOcr
      ? '#0F172A'
      : stroke.color || '#0F172A';
    const baseWidth = Math.max((stroke.width || 3) * widthScale, 1);
    const usePressure = !eraser && stroke.pressureEnabled !== false;

    const mapPt = (p: PadPoint) => ({
      x: p.x * scaleX + offsetX,
      y: p.y * scaleY + offsetY,
      pressure: typeof p.pressure === 'number' && p.pressure > 0 ? Math.min(1, Math.max(0.15, p.pressure)) : 0.5,
    });

    if (pts.length === 1) {
      const p0 = mapPt(pts[0]);
      const r = usePressure ? baseWidth * (0.6 + 0.8 * p0.pressure) * 0.5 : baseWidth * 0.5;
      ctx.fillStyle = strokeColor;
      ctx.beginPath();
      ctx.arc(p0.x, p0.y, Math.max(r, 0.75), 0, Math.PI * 2);
      ctx.fill();
      continue;
    }

    // Check if stroke actually has varying pressure (stylus input)
    let hasPressureVariance = false;
    if (usePressure) {
      const pFirst = pts[0].pressure ?? 0.5;
      for (let i = 1; i < pts.length; i++) {
        if (Math.abs((pts[i].pressure ?? 0.5) - pFirst) > 0.04) {
          hasPressureVariance = true;
          break;
        }
      }
    }

    ctx.strokeStyle = strokeColor;

    if (!hasPressureVariance) {
      // Single smooth quadratic Bezier path for uniform-width strokes
      ctx.lineWidth = baseWidth;
      ctx.beginPath();
      const first = mapPt(pts[0]);
      ctx.moveTo(first.x, first.y);
      if (pts.length === 2) {
        const second = mapPt(pts[1]);
        ctx.lineTo(second.x, second.y);
      } else {
        for (let i = 1; i < pts.length - 1; i++) {
          const curr = mapPt(pts[i]);
          const next = mapPt(pts[i + 1]);
          const midX = (curr.x + next.x) * 0.5;
          const midY = (curr.y + next.y) * 0.5;
          ctx.quadraticCurveTo(curr.x, curr.y, midX, midY);
        }
        const last = mapPt(pts[pts.length - 1]);
        ctx.lineTo(last.x, last.y);
      }
      ctx.stroke();
    } else {
      // Variable-width quadratic Bezier segments for pressure-sensitive stylus strokes
      let prevMid = mapPt(pts[0]);
      for (let i = 1; i < pts.length; i++) {
        const curr = mapPt(pts[i]);
        const next = i + 1 < pts.length ? mapPt(pts[i + 1]) : curr;
        const nextMid = {
          x: (curr.x + next.x) * 0.5,
          y: (curr.y + next.y) * 0.5,
          pressure: (curr.pressure + next.pressure) * 0.5,
        };
        const segPressure = (prevMid.pressure + curr.pressure + nextMid.pressure) / 3;
        ctx.lineWidth = Math.max(baseWidth * (0.55 + 0.9 * segPressure), 1);
        ctx.beginPath();
        ctx.moveTo(prevMid.x, prevMid.y);
        ctx.quadraticCurveTo(curr.x, curr.y, nextMid.x, nextMid.y);
        ctx.stroke();
        prevMid = nextMid;
      }
    }
  }

  ctx.restore();
}

/**
 * Renders a single Digital Pad page onto an offscreen high-resolution canvas (default 2x = 2400x1640)
 * on a crisp pure-white background suitable for OCR (Amazon Textract / PaddleOCR) and PNG/PDF export.
 */
export function renderPageToHighResDataUrl(
  strokes: PadStroke[],
  options: {
    logicalWidth?: number;
    logicalHeight?: number;
    scale?: number;
    mimeType?: 'image/png' | 'image/jpeg';
    quality?: number;
    headerLabel?: string;
    forceDarkInkForOcr?: boolean;
  } = {}
): string {
  const {
    logicalWidth = LOGICAL_PAGE_WIDTH,
    logicalHeight = LOGICAL_PAGE_HEIGHT,
    scale = 2,
    mimeType = 'image/png',
    quality = 0.95,
    headerLabel,
    forceDarkInkForOcr = false,
  } = options;

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(logicalWidth * scale);
  canvas.height = Math.round(logicalHeight * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  // Pure white background for optimal OCR contrast
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  if (headerLabel) {
    ctx.save();
    ctx.fillStyle = '#475569';
    ctx.font = `600 ${Math.round(13 * scale)}px system-ui, -apple-system, sans-serif`;
    ctx.fillText(headerLabel, 24 * scale, 26 * scale);
    ctx.strokeStyle = '#E2E8F0';
    ctx.lineWidth = Math.max(1, scale * 0.75);
    ctx.beginPath();
    ctx.moveTo(24 * scale, 36 * scale);
    ctx.lineTo(canvas.width - 24 * scale, 36 * scale);
    ctx.stroke();
    ctx.restore();
  }

  renderStrokesSmooth(ctx, strokes, {
    scaleX: scale,
    scaleY: scale,
    useDestinationOutForEraser: false,
    forceDarkInkForOcr,
  });

  return canvas.toDataURL(mimeType, quality);
}

/**
 * Downloads a single Digital Pad page as a high-resolution PNG file.
 */
export function downloadPageAsPNG(
  strokes: PadStroke[],
  filename: string,
  options?: { logicalWidth?: number; logicalHeight?: number; scale?: number; headerLabel?: string }
): void {
  const dataUrl = renderPageToHighResDataUrl(strokes, {
    ...options,
    scale: options?.scale ?? 2,
    mimeType: 'image/png',
  });
  if (!dataUrl) return;
  const link = document.createElement('a');
  link.href = dataUrl;
  link.download = filename.endsWith('.png') ? filename : `${filename}.png`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Pure TypeScript zero-dependency multi-page PDF 1.4 builder.
 * Embeds each Digital Pad page as a high-resolution JPEG XObject on an A4-landscape PDF page
 * and triggers a browser download.
 */
export function exportPagesToMultiPagePDF(
  pages: Array<{ strokes: PadStroke[]; label?: string }>,
  filename: string,
  options: { logicalWidth?: number; logicalHeight?: number; scale?: number } = {}
): void {
  if (!pages.length) return;

  const logicalW = options.logicalWidth || LOGICAL_PAGE_WIDTH;
  const logicalH = options.logicalHeight || LOGICAL_PAGE_HEIGHT;
  const scale = options.scale || 2;
  const imgW = Math.round(logicalW * scale);
  const imgH = Math.round(logicalH * scale);

  // Landscape A4 in PDF points (72 dpi): 841.89 x 595.28
  const pagePtW = 842;
  const pagePtH = Math.round((842 * imgH) / imgW);

  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [0]; // object 0 is free head
  let byteLength = 0;

  const pushStr = (s: string) => {
    const b = encoder.encode(s);
    chunks.push(b);
    byteLength += b.length;
  };
  const pushBytes = (b: Uint8Array) => {
    chunks.push(b);
    byteLength += b.length;
  };

  pushStr('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');

  // Object allocation:
  // 1 = Catalog
  // 2 = Pages
  // For each page i (0..N-1):
  //   pageObjId    = 3 + i * 3
  //   contentObjId = 4 + i * 3
  //   imageObjId   = 5 + i * 3
  const pageCount = pages.length;
  const pageIds: number[] = [];
  for (let i = 0; i < pageCount; i++) {
    pageIds.push(3 + i * 3);
  }

  // Obj 1: Catalog
  offsets.push(byteLength);
  pushStr('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  // Obj 2: Pages tree
  offsets.push(byteLength);
  pushStr(`2 0 obj\n<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageCount} >>\nendobj\n`);

  for (let i = 0; i < pageCount; i++) {
    const pageObjId = 3 + i * 3;
    const contentObjId = 4 + i * 3;
    const imageObjId = 5 + i * 3;

    const jpegDataUrl = renderPageToHighResDataUrl(pages[i].strokes, {
      logicalWidth: logicalW,
      logicalHeight: logicalH,
      scale,
      mimeType: 'image/jpeg',
      quality: 0.92,
      headerLabel: pages[i].label,
    });
    const base64Part = jpegDataUrl.split(',')[1] || '';
    const jpegBytes = base64ToUint8Array(base64Part);

    // Page object
    offsets.push(byteLength);
    pushStr(
      `${pageObjId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pagePtW} ${pagePtH}] ` +
        `/Resources << /XObject << /Im${i} ${imageObjId} 0 R >> >> /Contents ${contentObjId} 0 R >>\nendobj\n`
    );

    // Content stream drawing the JPEG across the page
    const contentCmd = `q\n${pagePtW} 0 0 ${pagePtH} 0 0 cm\n/Im${i} Do\nQ\n`;
    offsets.push(byteLength);
    pushStr(
      `${contentObjId} 0 obj\n<< /Length ${contentCmd.length} >>\nstream\n${contentCmd}endstream\nendobj\n`
    );

    // JPEG Image XObject
    offsets.push(byteLength);
    pushStr(
      `${imageObjId} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${imgW} /Height ${imgH} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`
    );
    pushBytes(jpegBytes);
    pushStr('\nendstream\nendobj\n');
  }

  const xrefOffset = byteLength;
  const totalObjects = offsets.length;
  pushStr(`xref\n0 ${totalObjects}\n`);
  pushStr('0000000000 65535 f \n');
  for (let i = 1; i < totalObjects; i++) {
    pushStr(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  pushStr(`trailer\n<< /Size ${totalObjects} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  const blob = new Blob(chunks as BlobPart[], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename.endsWith('.pdf') ? filename : `${filename}.pdf`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
