(function (root) {
  const SCRIPT_URLS = {
    zip: 'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js',
    pdf: 'https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js',
  };
  const scriptPromises = new Map();
  const FORMATS = {
    pdf: { extension: 'pdf', mime: 'application/pdf' },
    docx: { extension: 'docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
    txt: { extension: 'txt', mime: 'text/plain;charset=utf-8' },
    odt: { extension: 'odt', mime: 'application/vnd.oasis.opendocument.text' },
    rtf: { extension: 'rtf', mime: 'application/rtf' },
  };

  function escapeXml(value) {
    return String(value || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  function isHeading(line) {
    return line.length >= 2 && line.length <= 80 && /^[A-Z0-9][A-Z0-9 /&(),.'-]*$/.test(line);
  }

  function textParagraphs(text) {
    return String(text || '').replace(/\r/g, '').split('\n');
  }

  function buildDocxXml(title, text) {
    const paragraphs = [
      `<w:p><w:pPr><w:keepNext/></w:pPr><w:r><w:rPr><w:b/><w:sz w:val="32"/></w:rPr><w:t xml:space="preserve">${escapeXml(title)}</w:t></w:r></w:p>`,
      ...textParagraphs(text).map((line) => {
        if (!line) return '<w:p/>';
        const heading = isHeading(line);
        const style = heading ? '<w:rPr><w:b/><w:sz w:val="26"/></w:rPr>' : '';
        return `<w:p><w:r>${style}<w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r></w:p>`;
      }),
    ].join('');
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${paragraphs}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr></w:body>
</w:document>`;
  }

  function buildOdtXml(title, text) {
    const paragraphs = [
      `<text:h text:outline-level="1">${escapeXml(title)}</text:h>`,
      ...textParagraphs(text).map((line) => {
        if (!line) return '<text:p/>';
        return isHeading(line)
          ? `<text:h text:outline-level="2">${escapeXml(line)}</text:h>`
          : `<text:p xml:space="preserve">${escapeXml(line)}</text:p>`;
      }),
    ].join('');
    return `<?xml version="1.0" encoding="UTF-8"?>
<office:document-content
  xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
  xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"
  office:version="1.3">
  <office:body><office:text>${paragraphs}</office:text></office:body>
</office:document-content>`;
  }

  function buildRtf(title, text) {
    const escapeRtf = (value) => Array.from(String(value || '')).map((character) => {
      if (character === '\\' || character === '{' || character === '}') return `\\${character}`;
      const codePoint = character.codePointAt(0);
      if (codePoint > 127) {
        if (codePoint <= 0xffff) return `\\u${codePoint > 32767 ? codePoint - 65536 : codePoint}?`;
        const adjusted = codePoint - 0x10000;
        const high = 0xd800 + (adjusted >> 10);
        const low = 0xdc00 + (adjusted & 0x3ff);
        return `\\u${high - 65536}?\\u${low - 65536}?`;
      }
      return character;
    }).join('');
    const paragraphs = [
      `{\\pard\\sa240\\b\\fs32 ${escapeRtf(title)}\\b0\\fs22\\par}`,
      ...textParagraphs(text).map((line) => {
        if (!line) return '\\par';
        const content = escapeRtf(line);
        return isHeading(line) ? `{\\pard\\sa120\\b ${content}\\b0\\par}` : `{\\pard ${content}\\par}`;
      }),
    ];
    return `{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Arial;}}\\viewkind4\\uc1\\f0\\fs22 ${paragraphs.join('')}}`;
  }

  function loadScript(name, globalName) {
    if (root[globalName]) return Promise.resolve(root[globalName]);
    if (scriptPromises.has(name)) return scriptPromises.get(name);
    if (!root.document) return Promise.reject(new Error('File export requires a browser.'));

    const promise = new Promise((resolve, reject) => {
      const script = root.document.createElement('script');
      script.src = SCRIPT_URLS[name];
      script.async = true;
      script.crossOrigin = 'anonymous';
      script.onload = () => root[globalName]
        ? resolve(root[globalName])
        : reject(new Error(`Could not initialize the ${name.toUpperCase()} export library.`));
      script.onerror = () => reject(new Error(`Could not load the ${name.toUpperCase()} export library. Check your internet connection and retry.`));
      root.document.head.appendChild(script);
    }).catch((error) => {
      scriptPromises.delete(name);
      throw error;
    });
    scriptPromises.set(name, promise);
    return promise;
  }

  function safeFilename(value) {
    return String(value || 'profile')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9_-]+/g, '-')
      .replace(/^[.-]+|[.-]+$/g, '')
      .slice(0, 80) || 'profile';
  }

  function downloadBlob(blob, filename) {
    const url = root.URL.createObjectURL(blob);
    const link = root.document.createElement('a');
    link.href = url;
    link.download = filename;
    link.style.display = 'none';
    root.document.body.appendChild(link);
    link.click();
    link.remove();
    root.setTimeout(() => root.URL.revokeObjectURL(url), 1000);
  }

  async function exportPdf(title, text, filename) {
    const html2pdf = await loadScript('pdf', 'html2pdf');
    const wrapper = root.document.createElement('article');
    wrapper.style.cssText = 'position:fixed;left:-10000px;top:0;width:190mm;padding:10mm;background:#fff;color:#111;font:11pt/1.45 Arial,sans-serif;box-sizing:border-box;';
    const heading = root.document.createElement('h1');
    heading.textContent = title;
    heading.style.cssText = 'font-size:20pt;line-height:1.2;margin:0 0 16pt;';
    wrapper.appendChild(heading);
    for (const line of textParagraphs(text)) {
      if (!line) {
        const spacer = root.document.createElement('div');
        spacer.style.height = '8pt';
        wrapper.appendChild(spacer);
        continue;
      }
      const element = root.document.createElement(isHeading(line) ? 'h2' : 'p');
      element.textContent = line;
      element.style.cssText = isHeading(line)
        ? 'font-size:13pt;margin:14pt 0 6pt;break-after:avoid;'
        : 'font-size:10.5pt;margin:0 0 5pt;overflow-wrap:anywhere;';
      wrapper.appendChild(element);
    }
    root.document.body.appendChild(wrapper);
    try {
      await html2pdf().set({
        filename,
        margin: [12, 12, 12, 12],
        image: { type: 'jpeg', quality: 0.96 },
        html2canvas: { scale: 2, backgroundColor: '#ffffff', useCORS: false, logging: false },
        jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' },
        pagebreak: { mode: ['css', 'legacy'] },
      }).from(wrapper).save();
    } finally {
      wrapper.remove();
    }
  }

  async function exportZipDocument(title, text, format, filename) {
    const JSZip = await loadScript('zip', 'JSZip');
    const zip = new JSZip();
    if (format === 'docx') {
      zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`);
      zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`);
      zip.file('word/document.xml', buildDocxXml(title, text));
    } else {
      zip.file('mimetype', FORMATS.odt.mime, { compression: 'STORE' });
      zip.file('content.xml', buildOdtXml(title, text));
      zip.file('META-INF/manifest.xml', `<?xml version="1.0" encoding="UTF-8"?>
<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3">
  <manifest:file-entry manifest:full-path="/" manifest:media-type="${FORMATS.odt.mime}"/>
  <manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>
</manifest:manifest>`);
    }
    const blob = await zip.generateAsync({ type: 'blob', mimeType: FORMATS[format].mime, compression: 'DEFLATE' });
    downloadBlob(blob, filename);
  }

  async function downloadDocument({ title, text, format }) {
    const normalizedFormat = String(format || '').toLowerCase();
    const config = FORMATS[normalizedFormat];
    if (!config) throw new Error('Choose a supported export format.');
    const filename = `${safeFilename(title)}.${config.extension}`;
    if (normalizedFormat === 'pdf') return exportPdf(title, text, filename);
    if (normalizedFormat === 'docx' || normalizedFormat === 'odt') {
      return exportZipDocument(title, text, normalizedFormat, filename);
    }
    const content = normalizedFormat === 'rtf' ? buildRtf(title, text) : `${title}\n\n${text}`;
    downloadBlob(new Blob([content], { type: config.mime }), filename);
  }

  const api = Object.freeze({
    downloadDocument,
    buildDocxXml,
    buildOdtXml,
    buildRtf,
    safeFilename,
  });
  root.OpportunityDocumentExport = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(globalThis);
