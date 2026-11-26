export type WorkspaceTab = 'edit' | 'merge' | 'split' | 'watermark' | 'sign' | 'compress' | 'protect';

export interface PdfPermissions {
  printMode: 'high' | 'low' | 'none';
  allowCopy: boolean;
  allowModify: boolean;
  allowAnnotate: boolean;
}

export interface PdfPageInfo {
  index: number;
  widthPt: number;
  heightPt: number;
  rotation: number;
  aspectRatio: number;
}

export interface PdfDocumentInfo {
  path: string;
  name: string;
  stem: string;
  folder: string;
  sizeBytes: number;
  pageCount: number;
  title: string;
  author: string;
  subject: string;
  creator: string;
  isEncrypted?: boolean;
  needsPassword?: boolean;
  locked?: boolean;
  permissions?: PdfPermissions;
  pages: PdfPageInfo[];
}

export interface CompressionAnalysis {
  sizeBytes: number;
  pageCount: number;
  imageCount: number;
  largeImageCount: number;
  totalImageBytes: number;
  fontCount: number;
  hasMetadata: boolean;
  suggestedPreset: 'lossless' | 'high';
}

export interface CompressionOptions {
  preset: 'lossless' | 'high' | 'balanced' | 'maximum' | 'custom';
  optimizeImages: boolean;
  targetDpi: number;
  jpegQuality: number;
  grayscaleImages: boolean;
  subsetFonts: boolean;
  stripMetadata: boolean;
  useObjectStreams: boolean;
}

export interface CompressionPreviewResult {
  originalSizeBytes: number;
  newSizeBytes: number;
  savedBytes: number;
  savedPercent: number;
  imagesInspected: number;
  imagesOptimized: number;
  pageCount: number;
  lossless: boolean;
  previewDataUrl: string;
}

export interface PdfSecurityInfo {
  path: string;
  name: string;
  stem: string;
  folder: string;
  sizeBytes: number;
  isEncrypted: boolean;
  needsPassword: boolean;
  authenticated: boolean;
  authLevel: number;
  pageCount: number;
  permissions: PdfPermissions | null;
  previewDataUrl: string | null;
}

export interface PageThumbnail {
  index: number;
  widthPt: number;
  heightPt: number;
  dataUrl: string;
}

export interface RecentFile {
  path: string;
  name: string;
  sizeBytes: number;
}

export interface ExtractedTextBlock {
  id: string;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontFamily: 'helvetica' | 'times' | 'courier';
  fontSizePt: number;
  bold: boolean;
  italic: boolean;
  color: string;
}

export type AnnotationType =
  | 'text'
  | 'replace_text'
  | 'redact'
  | 'highlight'
  | 'rect'
  | 'ellipse'
  | 'line'
  | 'arrow'
  | 'ink'
  | 'image'
  | 'stamp';

export interface EditorAnnotation {
  id: string;
  type: AnnotationType;
  // Normalized [0..1] visual coordinates
  x: number;
  y: number;
  width: number;
  height: number;
  // Optional endpoints for line/arrow
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
  // Optional points for freehand ink
  points?: Array<{ x: number; y: number }>;
  // Text / Stamp fields
  text?: string;
  fontFamily?: 'helvetica' | 'times' | 'courier';
  fontSizePt?: number;
  bold?: boolean;
  italic?: boolean;
  align?: 'left' | 'center' | 'right';
  color?: string;
  bgColor?: string;
  bgOpacity?: number;
  // Shape / Ink / Redact fields
  strokeColor?: string;
  fillColor?: string;
  fillOpacity?: number;
  strokeWidthPt?: number;
  trueRedact?: boolean;
  // Image field
  dataUrl?: string;
  imageName?: string;
  keepProportion?: boolean;
  // Common transforms
  opacity: number;
  rotation: number;
}

export interface EditorPageState {
  uid: string;
  sourceIndex: number | null; // null = inserted blank page
  rotationDelta: number; // 0, 90, 180, 270
  widthPt: number;
  heightPt: number;
  annotations: EditorAnnotation[];
}

export interface SavedSignature {
  id: string;
  name: string;
  kind: 'drawn' | 'typed' | 'uploaded';
  width: number;
  height: number;
  createdAt: number;
  dataUrl: string;
}

export interface SignaturePlacement {
  id: string;
  pageIndex: number;
  kind: 'signature' | 'date' | 'text' | 'checkmark';
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  opacity: number;
  dataUrl?: string;
  text?: string;
  fontFamily?: 'helvetica' | 'times' | 'courier';
  fontSizePt?: number;
  bold?: boolean;
  color?: string;
  label?: string;
}

export interface WatermarkConfig {
  type: 'text' | 'image';
  text: string;
  fontFamily: 'helvetica' | 'times' | 'courier';
  bold: boolean;
  italic: boolean;
  fontSizePt: number;
  color: string;
  imageDataUrl: string;
  imageName: string;
  imageScalePct: number;
  removeWhiteBg: boolean;
  opacity: number;
  rotation: number;
  layer: 'over' | 'behind';
  tiled: boolean;
  position:
    | 'top-left'
    | 'top-center'
    | 'top-right'
    | 'center-left'
    | 'center'
    | 'center-right'
    | 'bottom-left'
    | 'bottom-center'
    | 'bottom-right';
  offsetX: number;
  offsetY: number;
  tileGapX: number;
  tileGapY: number;
  pageScope: 'all' | 'first' | 'last' | 'odd' | 'even' | 'custom';
  customRange: string;
}

export interface ToastNotice {
  id: string;
  kind: 'success' | 'error' | 'info';
  title: string;
  subtitle?: string;
  outputPath?: string;
  canOpenInEditor?: boolean;
}
