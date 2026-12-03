import test from 'node:test';
import assert from 'node:assert/strict';
import { readPost, validateMetadata, validatePage, compareRoutes } from './validate-blog.mjs';

const trio = () => ['pt', 'en', 'es'].map(lang => ({
  file: lang + '.md', lang, slug: 'same-slug', translationKey: 'example',
  date: '2026-12-03', draft: false, seriesKey: 'lab', seriesOrder: 1,
}));
test('same slug across languages is valid', () => assert.deepEqual(validateMetadata(trio()).errors, []));
test('missing translation fails', () => assert.match(validateMetadata(trio().slice(0, 2)).errors.join(' '), /requires exactly/));
test('mixed publication states fail', () => {
  const posts = trio(); posts[2].draft = true;
  assert.match(validateMetadata(posts).errors.join(' '), /all published/);
});
test('draft-only work may be incomplete', () => {
  const posts = trio().slice(0, 1); posts[0].draft = true;
  assert.deepEqual(validateMetadata(posts).errors, []);
});
test('duplicate route and series order fail', () => {
  const posts = trio(); posts.push({ ...posts[0], file: 'duplicate.md', translationKey: 'other' });
  const errors = validateMetadata(posts).errors.join(' ');
  assert.match(errors, /Duplicate route/); assert.match(errors, /Duplicate published series order/);
});
test('series metadata must agree', () => {
  const posts = trio(); posts[1].seriesOrder = 2;
  assert.match(validateMetadata(posts).errors.join(' '), /inconsistent seriesOrder/);
});
test('YAML handles quoted values and rejects invalid date', () => {
  const source = "---\ntitle: 'It''s a title'\ndescription: Example\ntranslationKey: example\nslug: same-slug\ndate: 2026-12-03\ndraft: false\nlang: pt\n---\n";
  assert.equal(readPost(source, 'example.md').title, "It's a title");
  assert.throws(() => readPost(source.replace('2026-12-03', '2026-02-30'), 'example.md'), /invalid date/);
});
test('route inventory catches missing translation and leaked draft', () => {
  assert.deepEqual(compareRoutes(new Set(['/en/blog/a/']), ['/en/blog/draft/'], 'HTML'),
    ['HTML: unexpected /en/blog/draft/', 'HTML: missing /en/blog/a/']);
});
test('page validation catches broken translated URL', () => {
  const posts = trio();
  const html = '<head><link rel="canonical" href="https://guionardofurlan.com.br/blog/same-slug/">' +
    '<link rel="alternate" hreflang="pt-BR" href="https://guionardofurlan.com.br/blog/same-slug/">' +
    '<link rel="alternate" hreflang="en" href="https://guionardofurlan.com.br/en/blog/same-slug/">' +
    '<link rel="alternate" hreflang="es" href="https://guionardofurlan.com.br/es/blog/same-slug/"></head>';
  assert.deepEqual(validatePage(html, posts[0], posts), []);
  assert.match(validatePage(html.replace('/en/blog/same-slug/', '/en/blog/'), posts[0], posts).join(' '), /Invalid hreflang: en/);
});
