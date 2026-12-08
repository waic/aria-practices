/**
 * ビルド結果の検査。
 *
 * 使い方: node --test scripts/build.test.mjs
 *
 * ビルドを 1 回走らせ、dist/ が満たすべき性質を確かめる。翻訳や upstream の
 * 取り込みで本文は変わり続けるので、出力全体の一致ではなく性質を見る。
 */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIST = join(ROOT, 'dist');
const CONTENT = join(ROOT, 'content');
const config = JSON.parse(readFileSync(join(ROOT, 'waic/config.json'), 'utf8'));

let stdout = '';
before(() => {
  stdout = execFileSync(process.execPath, [join(ROOT, 'scripts/build.mjs')], {
    encoding: 'utf8',
  });
});

const read = (root, file) => readFileSync(join(root, file), 'utf8');
const htmlFiles = (root) =>
  readdirSync(root, { recursive: true })
    .map((p) => p.split(sep).join('/'))
    .filter((p) => p.endsWith('.html'));
const transformedPages = () =>
  htmlFiles(DIST).filter((f) => read(DIST, f).includes('id="site-header"'));
const count = (s, needle) => s.split(needle).length - 1;

/** ページ内の相対リンクのうち、指す先のファイルが無いもの */
function brokenLinks(root, file) {
  const broken = [];
  for (const [, url] of read(root, file).matchAll(/\b(?:href|src)="([^"]*)"/g)) {
    if (!url || /^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(url)) continue;
    const path = url.replace(/[?#].*$/, '');
    if (!path) continue;
    let target;
    try {
      target = join(root, dirname(file), decodeURI(path));
    } catch {
      continue;
    }
    if (path.endsWith('/') || (existsSync(target) && statSync(target).isDirectory())) {
      target = join(target, 'index.html');
    }
    if (!existsSync(target)) broken.push(url);
  }
  return broken;
}

test('ビルドが完了し、変換したページ数が出力と合う', () => {
  const m = stdout.match(/\((\d+) files transformed\)/);
  assert.ok(m, stdout);
  assert.equal(transformedPages().length, Number(m[1]));
});

test('変換したページは外枠の部品を 1 つずつ持ち、本家で消す部品を持たない', () => {
  const problems = [];
  for (const f of transformedPages()) {
    const html = read(DIST, f);
    const expectOne = ['<main', 'id="site-header"', 'button-backtotop', 'button--skip-link'];
    for (const needle of expectOne) {
      if (count(html, needle) !== 1) problems.push(`${f}: ${needle} が ${count(html, needle)} 個`);
    }
    const mainTag = html.match(/<main[^>]*>/)?.[0] ?? '';
    if (count(mainTag, 'id="main"') !== 1) problems.push(`${f}: main の id="main" が ${count(mainTag, 'id="main"')} 個`);
    if (!/<body[^>]*\bid="top"/.test(html)) problems.push(`${f}: body に id="top" が無い`);
    if (html.includes('class="feedback"')) problems.push(`${f}: feedback nav が残っている`);
    for (const css of config.removeStylesheets) {
      if (html.includes(css)) problems.push(`${f}: ${css} が残っている`);
    }
  }
  assert.deepEqual(problems, []);
});

test('一覧ページでは h1 → Read This First → お知らせ の順に並ぶ', () => {
  for (const f of ['patterns/index.html', 'practices/index.html']) {
    const html = read(DIST, f);
    const h1 = html.indexOf('</h1>');
    const banner = html.indexOf('class="read-this-first"');
    const notice = html.indexOf('class="ja-status-notice"');
    assert.ok(h1 > 0 && h1 < banner && banner < notice, `${f}: h1=${h1} banner=${banner} notice=${notice}`);
  }
});

test('ホームではお知らせが main の先頭にある', () => {
  const html = read(DIST, 'index.html');
  assert.match(html, /<main[^>]*>\s*<aside class="ja-status-notice"/);
});

test('目次の各項目が、ページ内の見出しを指している', () => {
  const html = read(DIST, 'patterns/button/button-pattern.html');
  assert.match(html, /<body[^>]*class="[^"]*\bhas-sidebar\b/);
  const sidebar = html.match(/<nav class="[^"]*standalone-resource__sidebar[\s\S]*?<\/nav>/);
  assert.ok(sidebar, '目次サイドバーが無い');
  const ids = [...sidebar[0].matchAll(/href="#([^"]+)"/g)].map((m) => m[1]);
  assert.ok(ids.length > 0);
  for (const id of ids) assert.match(html, new RegExp(`<h2 id="${id}"`), id);
});

test('移動したページは移動先にだけあり、元の場所には残らない', () => {
  for (const [source, rule] of Object.entries(config.transform)) {
    if (!rule?.publishAs || rule.publishAs === source) continue;
    assert.ok(!existsSync(join(DIST, source)), source);
    assert.ok(existsSync(join(DIST, rule.publishAs)), rule.publishAs);
  }
});

test('content/ で切れていなかったリンクは、dist/ でも切れていない', () => {
  const problems = [];
  for (const f of htmlFiles(DIST)) {
    const broken = brokenLinks(DIST, f);
    if (broken.length === 0) continue;
    const before = existsSync(join(CONTENT, f)) ? new Set(brokenLinks(CONTENT, f)) : new Set();
    for (const url of broken) if (!before.has(url)) problems.push(`${f}: ${url}`);
  }
  assert.deepEqual(problems, []);
});
