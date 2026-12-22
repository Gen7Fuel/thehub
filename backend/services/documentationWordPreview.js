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

function listItemBlocks(children) {
  const blocks = [];
  let inline = [];
  function flushInline() {
    if (inline.some((node) => node.type === 'hardBreak' || node.text?.trim())) {
      blocks.push({ type: 'paragraph', content: inline });
    }
    inline = [];
  }
  for (const child of children) {
    if (/^(p|div|h[1-6]|ul|ol|table|img|hr)$/.test(child.name)) {
      flushInline();
      blocks.push(...wordBlocks(child));
    } else {
      inline.push(...inlineNodes(child));
    }
  }
  flushInline();
  if (blocks[0]?.type !== 'paragraph') blocks.unshift({ type: 'paragraph' });
  return blocks;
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
      return { type: 'listItem', content: listItemBlocks(item.children ?? []) };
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

function numberedHeadings(blocks) {
  const candidates = blocks.flatMap(({ node, text }, index) => {
    const match = /^(\d+(?:\.\d+)*)(?:[.)])?\s+(\S.*)$/.exec(text);
    if (node.name !== 'p' || !match || text.length > 140) return [];
    const runs = inlineNodes(node).filter((run) => run.text?.trim());
    if (!runs.length || runs.some((run) => !run.marks?.some((mark) => mark.type === 'bold'))) return [];
    return [{ index, parts: match[1].split('.').map(Number), title: match[2] }];
  });
  const roots = candidates.filter(({ parts }) => parts.length === 1);
  if (roots.length < 2 || roots[0].parts[0] !== 1 || roots[1].parts[0] !== 2) return new Map();
  let root = 0;
  const headings = new Map();
  for (const item of candidates) {
    if (item.parts.length === 1 && item.parts[0] === root + 1) root++;
    if (root && item.parts[0] === root && item.parts.length <= 6) {
      headings.set(item.index, { level: item.parts.length, title: item.title, suggested: true });
    }
  }
  return headings;
}

function proposedSections(html, title, includeContent, overrides) {
  const rows = [];
  const parents = [];
  const elements = parseDocument(html).children;
  const blocks = elements.map((node) => ({ node, text: textOf(node).replace(/\s+/g, ' ').trim() }));
  const explicit = new Map();
  for (const [index, { node, text }] of blocks.entries()) {
    const heading = /^h([1-6])$/.exec(node.name);
    if (heading && text) explicit.set(index, { level: Number(heading[1]), title: text });
  }
  const inferred = explicit.size ? new Map() : numberedHeadings(blocks);
  const headings = new Map([...explicit, ...inferred]);
  for (const [index, level] of Object.entries(overrides)) {
    const block = blocks[Number(index)];
    if (!block?.text || !/^(p|h[1-6])$/.test(block.node.name)) {
      throw Object.assign(new Error('Choose a paragraph or heading from the Word preview.'), { status: 400 });
    }
    if (!level) headings.delete(Number(index));
    else headings.set(Number(index), { level, title: inferred.get(Number(index))?.title ?? block.text });
  }
  const hasHeadings = headings.size > 0;
  const preamble = [];
  let containsTable = false;
  let rootCount = 0;
  let current;

  function addSection(rawTitle, level, sourceIndex = null, suggested = false) {
    while (parents.length && parents.at(-1).level >= level) parents.pop();
    const parent = parents.at(-1);
    const count = parent ? ++parent.childCount : ++rootCount;
    current = {
      title: rawTitle.slice(0, 200), number: parent ? `${parent.row.number}.${count}` : String(count),
      depth: parents.length, excerpt: '', sourceIndex, level, suggested,
      ...(!includeContent ? { paragraphs: [] } : {}),
      ...(includeContent ? { bodyJson: { type: 'doc', content: [] } } : {}),
    };
    rows.push(current);
    parents.push({ level, row: current, childCount: 0 });
  }

  function append({ node, text }, index) {
    if (current.excerpt.length < 220) current.excerpt = [current.excerpt, text].filter(Boolean).join(' ').slice(0, 220);
    if (includeContent) current.bodyJson.content.push(...wordBlocks(node));
    else if (text && /^(p|h[1-6])$/.test(node.name)) current.paragraphs.push({ index, text: text.slice(0, 200) });
  }

  for (const [index, block] of blocks.entries()) {
    const { node, text } = block;
    const heading = headings.get(index);
    const hasImage = node.name === 'img' || (node.name === 'p' && node.children.some((child) => child.name === 'img'));
    if (node.name === 'table') containsTable = true;
    if (heading) {
      addSection(heading.title, heading.level, index, heading.suggested);
      for (const item of preamble.splice(0)) append(blocks[item], item);
      if (includeContent && heading.title.length > 200) current.bodyJson.content.push(...wordBlocks(node));
    } else if (text || hasImage || (includeContent && current && node.name === 'p')) {
      if (!current) {
        if (inferred.size && hasHeadings) {
          preamble.push(index);
          continue;
        }
        addSection(hasHeadings ? 'Introduction' : title, 1);
        parents.length = 0;
      }
      append(block, index);
    }
  }

  return { rows, hasHeadings, containsTable };
}

async function convertWordDocument(buffer, title, includeContent = false, overrides = {}) {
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
  const { rows, hasHeadings, containsTable } = proposedSections(converted.value, title, includeContent, overrides);
  if (!rows.length) throw Object.assign(new Error('The Word file has no headings or text to preview.'), { status: 400 });
  return {
    sections: rows,
    ...(includeContent ? { images } : {}),
    warnings: [
      ...(!hasHeadings ? ['No section headings were selected. The text is grouped into one section.'] : []),
      ...(imageCount && !includeContent ? ['Embedded PNG, JPEG, and WebP images can be imported. Images do not appear in this outline.'] : []),
      ...(includeContent && imageCount > images.length ? ['Some embedded images use unsupported formats and were skipped.'] : []),
      ...(containsTable ? ['Tables are imported as plain-text rows.'] : []),
      ...converted.messages.slice(0, 10).map(({ message }) => message.slice(0, 300)),
    ],
  };
}

module.exports = { WORD_UPLOAD_LIMIT, convertWordDocument };
