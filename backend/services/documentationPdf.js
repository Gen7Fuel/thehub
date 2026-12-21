const PDFDocument = require('pdfkit');
const { buffer } = require('node:stream/consumers');
const sharp = require('sharp');
const { downloadDocumentationImage } = require('./documentationImages');

const textColor = '#172334';
const timestamp = (value) => new Date(value).toISOString().replace('T', ' ').slice(0, 19) + ' UTC';

function inlineText(node) {
  if (node.type === 'text' || node.type === 'hardBreak') return [node];
  return (node.content ?? []).flatMap(inlineText);
}

function writeText(pdf, node, x, width, size = 11, heading = false) {
  const runs = inlineText(node);
  pdf.fontSize(size);
  if (!runs.length) {
    pdf.moveDown(0.6);
    return;
  }
  runs.forEach((run, index) => {
    const marks = run.marks ?? [];
    const bold = heading || marks.some((mark) => mark.type === 'bold');
    const italic = marks.some((mark) => mark.type === 'italic');
    const code = marks.some((mark) => mark.type === 'code');
    const color = marks.find((mark) => mark.type === 'textStyle')?.attrs?.color;
    const url = marks.find((mark) => mark.type === 'link')?.attrs?.href;
    const link = typeof url === 'string' && /^https?:\/\//i.test(url) ? url : null;
    const font = code ? 'Courier' : bold && italic ? 'Helvetica-BoldOblique' : bold ? 'Helvetica-Bold' : italic ? 'Helvetica-Oblique' : 'Helvetica';
    pdf.font(font).fillColor(/^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/i.test(color) ? color : textColor);
    pdf.text(run.type === 'hardBreak' ? '\n' : run.text ?? '', x, pdf.y, {
      width, continued: index < runs.length - 1, link,
      underline: Boolean(link) || marks.some((mark) => mark.type === 'underline'),
      strike: marks.some((mark) => mark.type === 'strike'),
    });
  });
  pdf.moveDown(0.45);
}

async function writeImage(pdf, attrs, x, width) {
  const result = typeof attrs?.imageId === 'string' && await downloadDocumentationImage(attrs.imageId);
  if (!result?.readableStreamBody) {
    writeText(pdf, { type: 'text', text: attrs?.alt || 'Image unavailable' }, x, width);
    return;
  }
  const source = sharp(await buffer(result.readableStreamBody));
  const { width: nativeWidth, height: nativeHeight } = await source.metadata();
  const maxHeight = pdf.page.height - pdf.page.margins.top - pdf.page.margins.bottom - 12;
  const percent = Number(attrs?.widthPercent);
  const requestedWidth = percent > 0 ? width * Math.min(percent, 100) / 100 : Math.min(width, nativeWidth);
  const scale = Math.min(requestedWidth / nativeWidth, maxHeight / nativeHeight);
  const imageWidth = nativeWidth * scale;
  const imageHeight = nativeHeight * scale;
  if (pdf.y + imageHeight > pdf.page.height - pdf.page.margins.bottom) pdf.addPage();
  const align = attrs?.alignment;
  const offset = align === 'center' ? (width - imageWidth) / 2 : align === 'right' ? width - imageWidth : 0;
  pdf.image(await source.png().toBuffer(), x + offset, pdf.y, { width: imageWidth });
  pdf.y += imageHeight + 8;
}

async function writeBlocks(pdf, blocks, x, width) {
  for (const node of blocks) {
    if (node.type === 'documentationImageUpload') continue;
    if (node.type === 'documentationImage') {
      await writeImage(pdf, node.attrs, x, width);
    } else if (node.type === 'bulletList' || node.type === 'orderedList') {
      let index = Number(node.attrs?.start) || 1;
      for (const item of node.content ?? []) {
        const marker = node.type === 'orderedList' ? `${index++}. ` : '• ';
        const [first, ...rest] = item.content ?? [];
        if (first?.type === 'paragraph') {
          writeText(pdf, { content: [{ type: 'text', text: marker }, ...(first.content ?? [])] }, x + 12, width - 12);
        } else if (first) {
          await writeBlocks(pdf, [first], x + 12, width - 12);
        }
        await writeBlocks(pdf, rest, x + 18, width - 18);
      }
    } else if (node.type === 'blockquote') {
      await writeBlocks(pdf, node.content ?? [], x + 16, width - 16);
    } else if (node.type === 'horizontalRule') {
      pdf.moveTo(x, pdf.y).lineTo(x + width, pdf.y).strokeColor('#cbd5e1').stroke().moveDown();
    } else if (node.type === 'heading') {
      writeText(pdf, node, x, width, Number(node.attrs?.level) === 1 ? 18 : 14, true);
    } else {
      writeText(pdf, node, x, width);
    }
  }
}

async function documentationPdf(guide, downloadedAt) {
  const margin = 48;
  const pdf = new PDFDocument({
    size: 'LETTER', bufferPages: true, margins: { top: margin, bottom: 64, left: margin, right: margin },
    info: { Title: guide.title },
  });
  const output = buffer(pdf);
  try {
    const width = pdf.page.width - margin * 2;
    writeText(pdf, { type: 'text', text: guide.title }, margin, width, 24, true);
    for (const section of guide.sections) {
      if (pdf.y + 44 > pdf.page.height - pdf.page.margins.bottom) pdf.addPage();
      writeText(pdf, { type: 'text', text: `${section.number}  ${section.title}` }, margin, width, 15, true);
      await writeBlocks(pdf, section.bodyJson?.content ?? [], margin, width);
      pdf.moveDown(0.65);
    }
    const range = pdf.bufferedPageRange();
    for (let page = range.start; page < range.start + range.count; page++) {
      pdf.switchToPage(page);
      const y = pdf.page.height - 23;
      const bottom = pdf.page.margins.bottom;
      pdf.page.margins.bottom = 0;
      pdf.font('Helvetica').fontSize(7).fillColor('#475569');
      pdf.text(`${guide.version} | Published ${timestamp(guide.publishedAt)}`, margin, y, { width: width / 2, lineBreak: false });
      pdf.text(`Downloaded ${timestamp(downloadedAt)}`, margin + width / 2, y, { width: width / 2, align: 'right' });
      pdf.page.margins.bottom = bottom;
    }
    pdf.end();
    return await output;
  } catch (error) {
    pdf.destroy(error);
    await output.catch(() => {});
    throw error;
  }
}

module.exports = { documentationPdf };
