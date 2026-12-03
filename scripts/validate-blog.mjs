import { readFile, readdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse } from 'yaml';
import { XMLParser, XMLValidator } from 'fast-xml-parser';

const langs = ['pt', 'en', 'es'];
const locales = { pt: 'pt-BR', en: 'en', es: 'es' };
const prefix = lang => lang === 'pt' ? '' : '/' + lang;
const route = post => prefix(post.lang) + '/blog/' + post.slug + '/';
const list = value => value == null ? [] : Array.isArray(value) ? value : [value];
const site = 'https://guionardofurlan.com.br';
const reservedRoutes = new Set(langs.map(lang => prefix(lang) + '/blog/series/'));

export function isArticleRoute(path) {
  return /^\/(?:en\/|es\/)?blog\/[^/]+\/$/.test(path) && !reservedRoutes.has(path);
}

async function markdownFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = await Promise.all(entries.map(e => e.isDirectory()
    ? markdownFiles(join(dir, e.name))
    : e.isFile() && e.name.endsWith('.md') ? [join(dir, e.name)] : []));
  return files.flat().sort();
}

export function readPost(text, file) {
  const front = text.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!front) throw new Error(file + ': missing YAML frontmatter');
  const data = parse(front[1]);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(file + ': invalid metadata');
  for (const key of ['title', 'description', 'translationKey', 'slug', 'date']) {
    if (typeof data[key] !== 'string' || !data[key].trim()) throw new Error(file + ': invalid ' + key);
  }
  if (!langs.includes(data.lang)) throw new Error(file + ': invalid lang');
  if (typeof data.draft !== 'boolean') throw new Error(file + ': draft must be explicit boolean');
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(data.slug)) throw new Error(file + ': invalid slug');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data.date) || !Number.isFinite(Date.parse(data.date))
      || new Date(data.date).toISOString().slice(0, 10) !== data.date) throw new Error(file + ': invalid date');
  if (data.seriesKey !== undefined && (typeof data.seriesKey !== 'string' || !data.seriesKey.trim())) throw new Error(file + ': invalid seriesKey');
  if ((data.seriesKey === undefined) !== (data.seriesOrder === undefined)
      || (data.seriesOrder !== undefined && (!Number.isInteger(data.seriesOrder) || data.seriesOrder < 1))) throw new Error(file + ': invalid series metadata');
  return { ...data, file };
}

export function validateMetadata(posts) {
  const errors = [];
  const groups = new Map(), routes = new Map(), orders = new Map();
  for (const post of posts) {
    const url = route(post);
    if (reservedRoutes.has(url)) errors.push('Reserved article route: ' + url);
    if (routes.has(url)) errors.push('Duplicate route: ' + url + ' (' + routes.get(url).file + ', ' + post.file + ')');
    routes.set(url, post);
    const group = groups.get(post.translationKey) ?? [];
    group.push(post);
    groups.set(post.translationKey, group);
    if (!post.draft && post.seriesKey) {
      const key = JSON.stringify([post.lang, post.seriesKey, post.seriesOrder]);
      if (orders.has(key)) errors.push('Duplicate published series order: ' + key);
      orders.set(key, post);
    }
  }
  for (const [key, group] of groups) {
    const seen = new Set(group.map(p => p.lang));
    if (seen.size !== group.length) errors.push(key + ': duplicate translation language');
    if (group.every(p => p.draft)) continue;
    if (group.length !== langs.length || langs.some(l => !seen.has(l)) || group.some(p => p.draft))
      errors.push(key + ': published article requires exactly PT/EN/ES, all published');
    for (const field of ['date', 'seriesKey', 'seriesOrder']) {
      if (new Set(group.map(p => p[field])).size !== 1) errors.push(key + ': inconsistent ' + field);
    }
  }
  return { errors, groups };
}

const parser = new XMLParser({ ignoreAttributes: false, parseTagValue: false, trimValues: true });
function xml(text, name) {
  if (XMLValidator.validate(text) !== true) throw new Error(name + ': invalid XML');
  return parser.parse(text);
}

function localRoute(value) {
  const url = new URL(value, site);
  if (url.origin !== site || url.search || url.hash) throw new Error('Unexpected URL: ' + value);
  return url.pathname;
}

// Read only generated link elements in the document head, not article code examples.
function headLinks(html) {
  const head = html.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i)?.[1];
  if (!head) throw new Error('Missing HTML head');
  const clean = head.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  return [...clean.matchAll(/<link\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)].map(([tag]) => {
    const attrs = {};
    for (const [, key, double, single, bare] of tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g))
      attrs[key.toLowerCase()] = double ?? single ?? bare;
    return attrs;
  });
}

export function validatePage(html, post, translations) {
  const links = headLinks(html);
  const errors = [];
  const canon = links.filter(l => l.rel === 'canonical');
  if (canon.length !== 1 || canon[0].href !== site + route(post)) errors.push('Invalid canonical URL');
  const alternates = links.filter(l => l.rel === 'alternate' && l.hreflang);
  for (const other of translations) {
    const matches = alternates.filter(l => l.hreflang === locales[other.lang]);
    if (matches.length !== 1 || matches[0].href !== site + route(other)) errors.push('Invalid hreflang: ' + other.lang);
  }
  if (alternates.length !== translations.length) errors.push('Unexpected hreflang count');
  return errors;
}

async function sitemapRoutes(dist) {
  const index = xml(await readFile(join(dist, 'sitemap-index.xml'), 'utf8'), 'sitemap-index.xml');
  const entries = list(index.sitemapindex?.sitemap);
  if (!entries.length) throw new Error('Sitemap index is empty');
  const result = [];
  for (const item of entries) {
    const file = localRoute(item.loc);
    if (!/^\/sitemap-[0-9]+\.xml$/.test(file)) throw new Error('Unexpected sitemap: ' + file);
    const data = xml(await readFile(join(dist, file.slice(1)), 'utf8'), file);
    if (!data.urlset) throw new Error(file + ': missing urlset');
    result.push(...list(data.urlset.url).map(u => localRoute(u.loc)));
  }
  return result;
}

export function compareRoutes(expected, actual, label) {
  const errors = [];
  const seen = new Set();
  for (const r of actual) {
    if (seen.has(r)) errors.push(label + ': duplicate ' + r);
    seen.add(r);
    if (!expected.has(r)) errors.push(label + ': unexpected ' + r);
  }
  for (const r of expected) if (!seen.has(r)) errors.push(label + ': missing ' + r);
  return errors;
}

export async function validateBlog(root = process.cwd()) {
  const files = await markdownFiles(join(root, 'src/content/blog'));
  if (!files.length) throw new Error('No source articles');
  const posts = await Promise.all(files.map(async file => readPost(await readFile(file, 'utf8'), file)));
  const { errors, groups } = validateMetadata(posts);
  if (errors.length) throw new Error(errors.join('\n'));
  const published = posts.filter(p => !p.draft);
  const dist = join(root, 'dist');
  const expected = new Set(published.map(route));
  // Include every generated article route, not only known source slugs.
  for (const lang of langs) {
    const blogDir = join(dist, prefix(lang).slice(1), 'blog');
    const dirs = await readdir(blogDir, { withFileTypes: true });
    const generated = [];
    for (const dir of dirs.filter(d => d.isDirectory())) {
      try {
        await readFile(join(blogDir, dir.name, 'index.html'));
        generated.push(prefix(lang) + '/blog/' + dir.name + '/');
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    const wanted = new Set(published.filter(p => p.lang === lang).map(route));
    errors.push(...compareRoutes(wanted, generated.filter(isArticleRoute), lang + ' HTML'));
    const feed = join(dist, prefix(lang).slice(1), 'rss.xml');
    const rss = xml(await readFile(feed, 'utf8'), feed);
    if (!rss.rss?.channel) throw new Error(feed + ': missing channel');
    errors.push(...compareRoutes(wanted, list(rss.rss.channel.item).map(i => localRoute(i.link)), lang + ' RSS'));
  }
  for (const post of published) {
    try {
      const html = await readFile(join(dist, route(post).slice(1), 'index.html'), 'utf8');
      errors.push(...validatePage(html, post, groups.get(post.translationKey)).map(e => route(post) + ': ' + e));
    } catch (error) { errors.push(route(post) + ': ' + error.message); }
  }
  const sitemap = (await sitemapRoutes(dist)).filter(isArticleRoute);
  errors.push(...compareRoutes(expected, sitemap, 'sitemap'));
  if (errors.length) throw new Error(errors.join('\n'));
  console.log('PASS: ' + published.length + ' published routes, ' + (posts.length - published.length) + ' drafts excluded; translations, series order, canonical, hreflang, RSS and sitemap validated');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  validateBlog().catch(error => { console.error('Blog validation FAILED:\n' + error.message); process.exitCode = 1; });
}
