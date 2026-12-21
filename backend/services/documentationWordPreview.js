const mammoth = require('mammoth');
const yauzl = require('yauzl');
const { parseDocument } = require('htmlparser2');

const WORD_UPLOAD_LIMIT = 10 * 1024 * 1024;
const MAX_EXPANDED_BYTES = 64 * 1024 * 1024;
const MAX_ENTRIES = 2048;

function inspectPackage(buffer) {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true }, (error, archive) => {
      if (error) return reject(error);
      const parts = new Set();
      let bytes = 0;
      function fail(error) {
        archive.close();
        reject(error);
      }
      archive.on('error', fail);
      archive.on('end', () => {
        if (!parts.has('[Content_Types].xml') || !parts.has('word/document.xml')) {
          reject(new Error('The file is missing Word document data.'));
        } else resolve();
      });
      archive.on('entry', (entry) => {
        bytes += entry.uncompressedSize;
        if (parts.has(entry.fileName) || entry.fileName.toLowerCase().endsWith('/vbaproject.bin')
          || bytes > MAX_EXPANDED_BYTES) return fail(new Error('Unsupported Word package.'));
        parts.add(entry.fileName);
        if (entry.fileName.endsWith('/')) return archive.readEntry();
        archive.openReadStream(entry, (error, stream) => {
          if (error) return fail(error);
          stream.once('error', fail);
          stream.once('end', () => archive.readEntry());
          stream.resume();
        });
      });
      if (archive.entryCount > MAX_ENTRIES) fail(new Error('The Word package contains too many files.'));
      else archive.readEntry();
    });
  });
}

function textOf(node) {
  if (node.type === 'text') return node.data;
  if (node.name === 'br') return ' ';
  return (node.children ?? []).map(textOf).join('');
}

function inlineNodes(node, marks = []) {
  if (node.type === 'text') return node.data ? [{ type: 'text', text: node.data, ...(marks.length ? { marks } : {}) }] : [];
  if (node.name === 'br') return [{ type: 'hardBreak' }];
  const markNames = { b: 'bold', strong: 'bold', i: 'italic', em: 'italic', u: 'underline', s: 'strike', del: 'strike', code: 'code' };
  let mark = markNames[node.name] ? { type: markNames[node.name] } : undefined;
  if (node.name === 'a' && /^(https?:\/\/|mailto:|tel:)/i.test(node.attribs?.href ?? '')) {
    mark = { type: 'link', attrs: { href: node.attribs.href } };
  }
  const next = mark && !marks.some((item) => item.type === mark.type) ? [...marks, mark] : marks;
  return (node.children ?? []).flatMap((child) => inlineNodes(child, next));
}

function wordBlocks(node) {
  const children = node.children ?? [];
  if (node.type === 'text' && !node.data.trim()) return [];
  if (node.name === 'p' || /^h[1-6]$/.test(node.name) || node.name === 'div') {
    const blocks = [];
    let inline = [];
    for (const child of children) {
      if (child.name === 'img') {
        if (inline.length) blocks.push({ type: 'paragraph', content: inline });
        inline = [];
        blocks.push(...wordBlocks(child));
      } else {
        inline.push(...inlineNodes(child));
      }
    }
    if (inline.length || !blocks.length) blocks.push({ type: 'paragraph', content: inline });
    return blocks;
  }
  if (node.name === 'img') {
    const index = /^word-import:(\d+)$/.exec(node.attribs?.src ?? '');
    return index ? [{ type: 'wordImage', attrs: { index: Number(index[1]), alt: (node.attribs.alt ?? '').slice(0, 200) } }] : [];
  }
  if (node.name === 'ul' || node.name === 'ol') {
    const items = children.filter((child) => child.name === 'li').map((item) => {
      const content = (item.children ?? []).flatMap(wordBlocks);
      if (content[0]?.type !== 'paragraph') content.unshift({ type: 'paragraph' });
      return { type: 'listItem', content };
    });
    if (!items.length) return [];
    const start = Number(node.attribs?.start) || 1;
    return [node.name === 'ol' ? { type: 'orderedList', attrs: { start }, content: items } : { type: 'bulletList', content: items }];
  }
  if (node.name === 'table') {
    const tableRows = children.flatMap((child) => child.name === 'tr' ? [child] : (child.children ?? []).filter((row) => row.name === 'tr'));
    return tableRows.map((row) => ({
      type: 'paragraph',
      content: [{ type: 'text', text: row.children.filter((cell) => ['td', 'th'].includes(cell.name))
        .map((cell) => textOf(cell).replace(/\s+/g, ' ').trim()).join(' | ') || ' ' }],
    }));
  }
  if (node.name === 'hr') return [{ type: 'horizontalRule' }];
  const content = inlineNodes(node);
  return content.length ? [{ type: 'paragraph', content }] : [];
}

function proposedSections(html, title, includeContent) {
  const rows = [];
  const parents = [];
  const elements = parseDocument(html).children;
  const hasHeadings = elements.some((node) => /^h[1-6]$/.test(node.name));
  let containsTable = false;
  let rootCount = 0;
  let current;

  function addSection(rawTitle, level) {
    while (parents.length && parents.at(-1).level >= level) parents.pop();
    const parent = parents.at(-1);
    const count = parent ? ++parent.childCount : ++rootCount;
    current = {
      title: rawTitle.slice(0, 200), number: parent ? `${parent.row.number}.${count}` : String(count),
      depth: parents.length, excerpt: '',
      ...(includeContent ? { bodyJson: { type: 'doc', content: [] } } : {}),
    };
    rows.push(current);
    parents.push({ level, row: current, childCount: 0 });
  }

  for (const node of elements) {
    const text = textOf(node).replace(/\s+/g, ' ').trim();
    const heading = /^h([1-6])$/.exec(node.name);
    const hasImage = node.name === 'img' || (node.name === 'p' && node.children.some((child) => child.name === 'img'));
    if (heading && text) {
      addSection(text, Number(heading[1]));
    } else if (text || hasImage || (includeContent && current && node.name === 'p')) {
      if (!current) {
        addSection(hasHeadings ? 'Introduction' : title, 1);
        parents.length = 0;
      }
      if (current.excerpt.length < 220) current.excerpt = [current.excerpt, text].filter(Boolean).join(' ').slice(0, 220);
      if (includeContent) current.bodyJson.content.push(...wordBlocks(node));
    }
    if (node.name === 'table') containsTable = true;
  }

  return { rows, hasHeadings, containsTable };
}

async function convertWordDocument(buffer, title, includeContent = false) {
  const images = [];
  let imageCount = 0;
  let converted;
  try {
    await inspectPackage(buffer);
    converted = await mammoth.convertToHtml({ buffer }, {
      externalFileAccess: false,
      styleMap: ['u => u'],
      convertImage: mammoth.images.imgElement(async (image) => {
        imageCount++;
        if (!includeContent || !['image/png', 'image/jpeg', 'image/webp'].includes(image.contentType)) return {};
        const index = images.length;
        images.push(undefined);
        images[index] = await image.readAsBuffer();
        return { src: `word-import:${index}` };
      }),
    });
  } catch {
    throw Object.assign(new Error('Could not read this Word file. Upload a valid, unencrypted .docx file within the size limit.'), { status: 400 });
  }
  const { rows, hasHeadings, containsTable } = proposedSections(converted.value, title, includeContent);
  if (!rows.length) throw Object.assign(new Error('The Word file has no headings or text to preview.'), { status: 400 });
  return {
    sections: rows,
    ...(includeContent ? { images } : {}),
    warnings: [
      ...(!hasHeadings ? ['No Word heading styles were found. The text is grouped into one section.'] : []),
      ...(imageCount && !includeContent ? ['Embedded PNG, JPEG, and WebP images can be imported. Images do not appear in this outline.'] : []),
      ...(includeContent && imageCount > images.length ? ['Some embedded images use unsupported formats and were skipped.'] : []),
      ...(containsTable ? ['Tables are imported as plain-text rows.'] : []),
      ...converted.messages.slice(0, 10).map(({ message }) => message.slice(0, 300)),
    ],
  };
}

module.exports = { WORD_UPLOAD_LIMIT, convertWordDocument };
