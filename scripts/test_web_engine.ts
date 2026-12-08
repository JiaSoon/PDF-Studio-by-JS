/**
 * End-to-end automated verification of the 100% In-Browser MuPDF WASM Engine
 * (`frontend/src/lib/webEngine.ts`) across all 7 workspaces.
 *
 * Run with: node scripts/test_web_engine.ts (Node 22.6+ / Node 24 native TS)
 */

import assert from 'node:assert/strict';
import * as mupdf from '../frontend/node_modules/mupdf/dist/mupdf.js';
import {
  getVirtualFile,
  registerVirtualFile,
  webAnalyzeCompression,
  webApplySignatures,
  webApplyWatermark,
  webCompressPdf,
  webExportPagesPng,
  webExtractTextBlocks,
  webInspectPdf,
  webInspectSecurity,
  webMergePdfs,
  webPreviewWatermark,
  webProtectPdf,
  webRenderPage,
  webRenderThumbnails,
  webSaveEditedPdf,
  webSplitPdf,
  webUnlockPdf,
} from '../frontend/src/lib/webEngine.ts';
import { uint8ToDataUrl } from '../frontend/src/lib/webHelpers.ts';

function makeTinyPngBytes(r = 30, g = 100, b = 220, w = 80, h = 60, richPhoto = false): Uint8Array {
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, w, h], false);
  const data = pix.getPixels();
  let seed = 123456789;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3;
      if (richPhoto) {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        const noise = (seed >>> 24) & 31;
        data[i] = Math.min(255, ((x * 220) / w) + noise);
        data[i + 1] = Math.min(255, ((y * 220) / h) + ((noise * 3) & 31));
        data[i + 2] = Math.min(255, (((x + y) * 180) / (w + h)) + ((noise * 5) & 31));
      } else {
        data[i] = (r + x * 2) & 255;
        data[i + 1] = (g + y * 3) & 255;
        data[i + 2] = (b + ((x ^ y) & 63)) & 255;
      }
    }
  }
  const bytes = new Uint8Array(pix.asPNG());
  pix.destroy();
  return bytes;
}

function createTestPdfBytes(pageCount = 3, withLargePhoto = false): Uint8Array {
  const doc = new mupdf.PDFDocument();
  const fontRef = doc.addSimpleFont(new mupdf.Font('Helvetica-Bold'), 'Latin');
  const imgBytes = withLargePhoto ? makeTinyPngBytes(20, 80, 190, 900, 600, true) : makeTinyPngBytes();
  const imgRef = doc.addImage(new mupdf.Image(imgBytes));

  for (let i = 0; i < pageCount; i++) {
    const res = doc.newDictionary();
    const fonts = doc.newDictionary();
    fonts.put('F1', fontRef);
    res.put('Font', fonts);

    let ops = `BT /F1 18 Tf 72 750 Td (Web Document Page ${i + 1}) Tj 0 -30 Td (SecretToken-${i + 1}: HIDDEN-DATA) Tj ET\n`;
    if (i === 0) {
      const xobjs = doc.newDictionary();
      xobjs.put('Im1', imgRef);
      res.put('XObject', xobjs);
      ops += 'q 200 0 0 150 72 480 cm /Im1 Do Q\n';
    }
    const pageObj = doc.addPage([0, 0, 595.28, 841.89], 0, res, ops);
    doc.insertPage(-1, pageObj);
  }
  const bytes = new Uint8Array(doc.saveToBuffer('compress').asUint8Array());
  doc.destroy();
  return bytes;
}

function getPageText(bytes: Uint8Array, pageIdx: number): string {
  const doc = mupdf.Document.openDocument(bytes, 'application/pdf').asPDF()!;
  const txt = doc.loadPage(pageIdx).toStructuredText('preserve-whitespace').asText();
  doc.destroy();
  return txt;
}

async function runTests() {
  console.log('1) Testing Inspect, Render, Thumbnails & Extract Text...');
  const sampleVf = registerVirtualFile('sample.pdf', createTestPdfBytes(4, false));
  const info = webInspectPdf(sampleVf.path);
  assert.equal(info.pageCount, 4);
  assert.equal(info.locked, false);

  const rendered = webRenderPage(sampleVf.path, 0, 600, 0);
  assert.ok(rendered.dataUrl.startsWith('data:image/png;base64,'));

  const thumbs = webRenderThumbnails(sampleVf.path, 160);
  assert.equal(thumbs.length, 4);
  assert.ok(thumbs[0].dataUrl.startsWith('data:image/jpeg;base64,'));

  const blocks = webExtractTextBlocks(sampleVf.path, 0);
  const secretBlk = blocks.find((b) => b.text.includes('SecretToken-1'));
  assert.ok(secretBlk, 'Should detect SecretToken-1 text line');

  console.log('2) Testing Edit PDF (All annotations, True Redaction, Page Ops & Rotated 90°)...');
  const stickerUrl = uint8ToDataUrl(makeTinyPngBytes(240, 60, 60, 40, 40), 'image/png');
  const editRes = await webSaveEditedPdf(
    sampleVf.path,
    'download://sample_edited.pdf',
    [
      {
        sourceIndex: 0,
        rotationDelta: 0,
        annotations: [
          {
            id: 'r1',
            type: 'replace_text',
            x: secretBlk.x,
            y: secretBlk.y,
            width: secretBlk.width + 0.08,
            height: secretBlk.height + 0.01,
            text: 'REPLACED-SAFE-VALUE',
            fontFamily: 'helvetica',
            fontSizePt: 14,
            bold: true,
            color: '#1d4ed8',
            bgColor: '#ffffff',
            trueRedact: true,
            opacity: 1,
            rotation: 0,
          },
          {
            id: 't1',
            type: 'text',
            x: 0.12,
            y: 0.45,
            width: 0.4,
            height: 0.08,
            text: 'Vector Web Note',
            fontFamily: 'times',
            fontSizePt: 16,
            color: '#111827',
            opacity: 1,
            rotation: 0,
          },
          {
            id: 'h1',
            type: 'highlight',
            x: 0.1,
            y: 0.08,
            width: 0.35,
            height: 0.04,
            color: '#fde047',
            opacity: 0.45,
            rotation: 0,
          },
          {
            id: 's1',
            type: 'stamp',
            x: 0.55,
            y: 0.12,
            width: 0.3,
            height: 0.08,
            text: 'APPROVED',
            color: '#059669',
            opacity: 0.85,
            rotation: -10,
          },
          {
            id: 'i1',
            type: 'image',
            x: 0.6,
            y: 0.72,
            width: 0.15,
            height: 0.1,
            dataUrl: stickerUrl,
            opacity: 1,
            rotation: 0,
          },
        ],
      },
      { sourceIndex: 2, rotationDelta: 90, annotations: [] },
      {
        sourceIndex: null,
        blankWidthPt: 595.28,
        blankHeightPt: 841.89,
        annotations: [
          {
            id: 'b1',
            type: 'text',
            x: 0.15,
            y: 0.2,
            width: 0.5,
            height: 0.08,
            text: 'Blank Page Content',
            fontSizePt: 18,
            color: '#111827',
            opacity: 1,
            rotation: 0,
          },
        ],
      },
    ],
    false
  );
  assert.equal(editRes.pageCount, 3);
  const editedBytes = getVirtualFile(editRes.outputPath).bytes;
  const p0Text = getPageText(editedBytes, 0);
  assert.ok(p0Text.includes('Web Document Page 1'));
  assert.ok(!p0Text.includes('HIDDEN-DATA'), 'True redaction must remove underlying secret text');
  assert.ok(p0Text.includes('REPLACED-SAFE-VALUE'));
  assert.ok(p0Text.includes('Vector Web Note'));
  assert.ok(p0Text.includes('APPROVED'));
  assert.ok(getPageText(editedBytes, 2).includes('Blank Page Content'));

  // Verify rotated page visual top-left pixel placement (0/90/180/270)
  for (const rot of [0, 90, 180, 270] as const) {
    const rdoc = new mupdf.PDFDocument();
    rdoc.insertPage(-1, rdoc.addPage([0, 0, 400, 600], rot, rdoc.newDictionary(), ''));
    const rVf = registerVirtualFile(`rot_${rot}.pdf`, new Uint8Array(rdoc.saveToBuffer('compress').asUint8Array()));
    rdoc.destroy();
    const rOut = await webSaveEditedPdf(
      rVf.path,
      `download://rot_${rot}_out.pdf`,
      [
        {
          sourceIndex: 0,
          rotationDelta: 0,
          annotations: [
            {
              id: 'box',
              type: 'rect',
              x: 0.05,
              y: 0.05,
              width: 0.25,
              height: 0.25,
              strokeColor: '#ff0000',
              fillColor: '#ff0000',
              fillOpacity: 1,
              strokeWidthPt: 1,
              opacity: 1,
              rotation: 0,
            },
          ],
        },
      ],
      false
    );
    const checkDoc = mupdf.Document.openDocument(getVirtualFile(rOut.outputPath).bytes, 'application/pdf').asPDF()!;
    const pix = checkDoc.loadPage(0).toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB, false);
    const cx = Math.floor(pix.getWidth() * 0.175);
    const cy = Math.floor(pix.getHeight() * 0.175);
    const pxl = pix.getPixels();
    const off = (cy * pix.getWidth() + cx) * 3;
    assert.ok(pxl[off] > 220 && pxl[off + 1] < 30 && pxl[off + 2] < 30, `Red pixel expected at visual top-left for rot=${rot}`);
    pix.destroy();
    checkDoc.destroy();
  }

  console.log('3) Testing Merge (Files Mode + Visual Page Interleave)...');
  const secondVf = registerVirtualFile('second.pdf', createTestPdfBytes(2, false));
  const mergeRes = webMergePdfs(
    {
      outputPath: 'download://merged.pdf',
      files: [
        { path: sampleVf.path, pageRange: '1-2' },
        { path: secondVf.path, pageRange: 'all' },
      ],
      addBookmarks: true,
    },
    false
  );
  assert.equal(mergeRes.pageCount, 4);

  const interleaveRes = webMergePdfs(
    {
      outputPath: 'download://interleaved.pdf',
      pageItems: [
        { path: secondVf.path, pageIndex: 1, rotationDelta: 90 },
        { path: sampleVf.path, pageIndex: 0, rotationDelta: 0 },
      ],
      addBookmarks: false,
    },
    false
  );
  assert.equal(interleaveRes.pageCount, 2);

  console.log('4) Testing Split (Extract, Ranges, Every N, Cut Points + ZIP)...');
  const s1 = await webSplitPdf(
    { sourcePath: sampleVf.path, mode: 'extract_combined', selectedPages: [0, 3], prefix: 'doc' },
    false
  );
  assert.equal(s1.fileCount, 1);
  assert.equal(s1.files[0].pageCount, 2);

  const s2 = await webSplitPdf(
    { sourcePath: sampleVf.path, mode: 'ranges', rangesSpec: '1-2, 3-4', prefix: 'part' },
    false
  );
  assert.equal(s2.fileCount, 2);
  assert.ok(s2.outputDir.endsWith('.zip'));

  const s3 = await webSplitPdf(
    { sourcePath: sampleVf.path, mode: 'every_n', everyN: 2, prefix: 'chunk' },
    false
  );
  assert.equal(s3.fileCount, 2);

  const s4 = await webSplitPdf(
    { sourcePath: sampleVf.path, mode: 'cut_points', cutAfterPages: [0, 2], prefix: 'cut' },
    false
  );
  assert.equal(s4.fileCount, 3);

  console.log('5) Testing Watermark (Text + Live Preview + Odd Scope)...');
  const wmConfig = {
    type: 'text' as const,
    text: 'CONFIDENTIAL WEB',
    fontFamily: 'helvetica' as const,
    bold: true,
    italic: false,
    fontSizePt: 44,
    color: '#dc2626',
    imageDataUrl: '',
    imageName: '',
    imageScalePct: 30,
    removeWhiteBg: false,
    opacity: 0.25,
    rotation: -35,
    layer: 'over' as const,
    tiled: false,
    position: 'center' as const,
    offsetX: 0,
    offsetY: 0,
    tileGapX: 160,
    tileGapY: 140,
    pageScope: 'odd' as const,
    customRange: '',
  };
  const wmPrev0 = await webPreviewWatermark(sampleVf.path, 0, wmConfig, 600);
  const wmPrev1 = await webPreviewWatermark(sampleVf.path, 1, wmConfig, 600);
  assert.equal(wmPrev0.appliedOnPage, true);
  assert.equal(wmPrev1.appliedOnPage, false);

  const wmRes = await webApplyWatermark(sampleVf.path, 'download://wm.pdf', wmConfig, false);
  assert.equal(wmRes.watermarkedPages, 2);
  const wmBytes = getVirtualFile(wmRes.outputPath).bytes;
  assert.ok(getPageText(wmBytes, 0).includes('CONFIDENTIAL WEB'));
  assert.ok(!getPageText(wmBytes, 1).includes('CONFIDENTIAL WEB'));
  assert.ok(getPageText(wmBytes, 2).includes('CONFIDENTIAL WEB'));

  console.log('6) Testing Sign PDF & PNG Export...');
  const signRes = await webApplySignatures(
    sampleVf.path,
    'download://signed.pdf',
    [
      {
        id: 'sig1',
        pageIndex: 0,
        kind: 'signature',
        x: 0.15,
        y: 0.72,
        width: 0.25,
        height: 0.08,
        rotation: 0,
        opacity: 1,
        dataUrl: stickerUrl,
      },
      {
        id: 'dt1',
        pageIndex: 0,
        kind: 'date',
        x: 0.55,
        y: 0.74,
        width: 0.25,
        height: 0.04,
        rotation: 0,
        opacity: 1,
        text: 'Dec 09, 2026',
        fontSizePt: 12,
        color: '#111827',
      },
      {
        id: 'chk1',
        pageIndex: 1,
        kind: 'checkmark',
        x: 0.1,
        y: 0.5,
        width: 0.05,
        height: 0.04,
        rotation: 0,
        opacity: 1,
        color: '#059669',
      },
    ],
    false
  );
  assert.equal(signRes.signedPages, 2);
  assert.ok(getPageText(getVirtualFile(signRes.outputPath).bytes, 0).includes('Dec 09, 2026'));

  const pngExp = await webExportPagesPng(sampleVf.path, [0], 150, false);
  assert.equal(pngExp.count, 1);

  console.log('7) Testing Smart Compression (Analyze, Lossless, Photo Optimization)...');
  const heavyVf = registerVirtualFile('heavy.pdf', createTestPdfBytes(1, true));
  const analysis = webAnalyzeCompression(heavyVf.path);
  assert.equal(analysis.imageCount, 1);
  assert.ok(analysis.totalImageBytes > 50_000);

  const compPrev = await webCompressPdf(
    heavyVf.path,
    null,
    {
      preset: 'maximum',
      optimizeImages: true,
      targetDpi: 105,
      jpegQuality: 60,
      grayscaleImages: true,
      subsetFonts: true,
      stripMetadata: true,
      useObjectStreams: true,
    },
    0,
    false
  );
  assert.ok(compPrev.savedBytes > 0, `Expected positive savings, got ${compPrev.savedBytes}`);
  assert.equal(compPrev.imagesOptimized, 1);
  assert.ok(compPrev.previewDataUrl.startsWith('data:image/png;base64,'));

  console.log('8) Testing AES-256 Password Protection, Permissions & Unlock...');
  const lockedRes = webProtectPdf(
    {
      sourcePath: sampleVf.path,
      outputPath: 'download://locked.pdf',
      userPassword: 'WebUser123!',
      ownerPassword: 'WebOwner999!',
      encryption: 'aes256',
      permissions: { printMode: 'low', allowCopy: false, allowModify: false, allowAnnotate: true },
    },
    false
  );
  assert.equal(lockedRes.encryption, 'AES-256');

  const lockedInfo = webInspectPdf(lockedRes.outputPath);
  assert.equal(lockedInfo.locked, true);
  assert.equal(lockedInfo.isEncrypted, true);

  assert.equal(webInspectSecurity(lockedRes.outputPath, 'wrong').authenticated, false);
  const secOk = webInspectSecurity(lockedRes.outputPath, 'WebUser123!');
  assert.equal(secOk.authenticated, true);
  assert.equal(secOk.pageCount, 4);
  assert.equal(secOk.permissions?.printMode, 'low');
  assert.equal(secOk.permissions?.allowCopy, false);
  assert.equal(secOk.permissions?.allowModify, false);
  assert.equal(secOk.permissions?.allowAnnotate, true);

  assert.throws(() => webUnlockPdf(lockedRes.outputPath, 'download://bad.pdf', 'wrong', false));

  const unlockedRes = webUnlockPdf(lockedRes.outputPath, 'download://unlocked.pdf', 'WebUser123!', false);
  const unlockedInfo = webInspectPdf(unlockedRes.outputPath);
  assert.equal(unlockedInfo.locked, false);
  assert.equal(unlockedInfo.isEncrypted, false);
  assert.equal(unlockedInfo.pageCount, 4);

  console.log('ALL WEB ENGINE TESTS PASSED!');
}

runTests().catch((err) => {
  console.error('WEB ENGINE TEST FAILED:', err);
  process.exit(1);
});
