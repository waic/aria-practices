#!/usr/bin/env node
/**
 * WAIC APG 日本語版 静的ビルダー (エントリポイント)
 *
 * 使い方: node scripts/build.mjs        (検査: node --test scripts/build.test.mjs)
 * 依存: Node.js 20.12+ (fs.cp / readdir recursive / Dirent.parentPath / JSON の import 属性)。
 *       npm install 不要。
 *
 * content/** を dist/ にコピーし、waic/config.json の transform に合う HTML を
 * 1 ページずつ変換して書き戻す。1 ページの処理は次のとおり。
 *   1. ルールを引く (lib/rules.mjs: 完全一致 > glob。null は対象外)
 *   2. apg-home だけ、素材の構造を本家の DOM に組み直す (lib/home-layout.mjs)
 *   3. 共通の変換をして、外枠に流し込む (lib/page-transform.mjs)
 *   4. 書き出す。publishAs があればその場所に置き、元の場所のファイルは消す
 */
import { readFile, writeFile, cp, readdir, rm, mkdir } from 'node:fs/promises';
import { join, relative, sep, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import config from '../waic/config.json' with { type: 'json' };
import { compileRules } from './lib/rules.mjs';
import { transformPage } from './lib/page-transform.mjs';
import { transformHomeLayout } from './lib/home-layout.mjs';
import { buildRoutes } from './lib/links.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CONTENT = join(ROOT, 'content');
const PARTIALS = join(ROOT, 'waic/partials');
const ASSETS = join(ROOT, 'waic/assets');
const DIST = join(ROOT, 'dist');

async function loadPartials() {
  const read = (path) => readFile(path, 'utf8');
  const notices = {};
  for (const [name, file] of Object.entries(config.notices)) {
    notices[name] = await read(join(PARTIALS, file));
  }
  return {
    layout: await read(join(PARTIALS, 'layout.html')),
    notices,
    // upstream の実行時描画用テンプレート。ビルド時に h1 の後へ直接埋め込む。
    readThisFirst: await read(join(CONTENT, 'shared/templates/read-this-first.html')),
  };
}

const resolveRule = compileRules(config.transform);
const site = { config, partials: await loadPartials(), routes: buildRoutes(config.transform) };

// 準備: dist/ を作り直し、content/ と WAIC の CSS を置く
await rm(DIST, { recursive: true, force: true });
await cp(CONTENT, DIST, { recursive: true });
await cp(ASSETS, join(DIST, 'shared'), { recursive: true });

let transformCount = 0;
for (const entry of await readdir(DIST, { withFileTypes: true, recursive: true })) {
  if (!entry.isFile() || !entry.name.endsWith('.html')) continue;
  const sourceAbs = join(entry.parentPath, entry.name);
  const source = relative(DIST, sourceAbs).split(sep).join('/');

  // 1.
  const rule = resolveRule(source);
  if (!rule) continue;
  const output = rule.publishAs ?? source;
  const page = { source, output, basePath: '../'.repeat(output.split('/').length - 1) };

  try {
    let html = await readFile(sourceAbs, 'utf8');
    // 2.
    if (rule.homeLayout) html = transformHomeLayout(html);
    // 3.
    html = transformPage(html, { rule, page, site });
    // 4.
    const outputAbs = join(DIST, output);
    await mkdir(dirname(outputAbs), { recursive: true });
    await writeFile(outputAbs, html);
    if (output !== source) await rm(sourceAbs);
  } catch (e) {
    e.message = `${source}: ${e.message}`;
    throw e;
  }
  transformCount++;
}

console.log(`build complete: dist/ (${transformCount} files transformed)`);
