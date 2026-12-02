const assert = require('node:assert/strict');
const test = require('node:test');
const { buildDocxXml, buildOdtXml, buildRtf, safeFilename } = require('../document-export.js');

test('DOCX and ODT XML safely preserve profile text and headings', () => {
  const text = 'EDUCATION\nExample <University> & Co.\n\nSkills: JavaScript';
  const docx = buildDocxXml('Résumé & CV', text);
  const odt = buildOdtXml('Résumé & CV', text);

  assert.match(docx, /Résumé &amp; CV/);
  assert.match(docx, /Example &lt;University&gt; &amp; Co\./);
  assert.match(docx, /<w:b\/>/);
  assert.match(odt, /text:outline-level="1"/);
  assert.match(odt, /Example &lt;University&gt; &amp; Co\./);
  assert.match(odt, /Skills: JavaScript/);
});

test('RTF escapes control characters and encodes non-ASCII text', () => {
  const rtf = buildRtf('Profile {Draft}', 'Résumé\\final\nNext line');

  assert.match(rtf, /Profile \\{Draft\\}/);
  assert.match(rtf, /R\\u233\?sum\\u233\?/);
  assert.match(rtf, /\\\\final/);
  assert.match(rtf, /Next line/);
});

test('export filenames are safe and readable', () => {
  assert.equal(safeFilename('../Résumé Profile'), 'Resume-Profile');
  assert.equal(safeFilename(''), 'profile');
});
