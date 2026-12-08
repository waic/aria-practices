/**
 * ページ変換 (共通処理)。2 段階で組み立てる。
 *
 * A. 本文の変換 — 元の HTML の <head> と <body> の中身だけを書き換える
 *    1. 移動したページへのリンクを張り替える (links.mjs)
 *    2. 旧スタイルシートを外し、WAI サイトの CSS を入れる (ホームは homepage.css も)
 *    3. feedback nav を除去する (本家のビルドと同様)
 *    4. Read This First バナーとお知らせを入れる
 *       - 既定は h1 の後に「バナー → お知らせ」の順
 *       - ホーム (rule.homeLayout) はお知らせを <main> の先頭に置く (h1 が青カードの中にあるため)
 *    5. h2 に id を振り、目次を作る (rule.toc のとき)
 * B. 外枠の組み立て — waic/partials/layout.html に本文を流し込む
 *    (スキップリンク・共通ヘッダー・タブ・目次サイドバー・<main>・トップに戻るボタン)
 *
 * apg-home 特有の DOM 変換は home-layout.mjs 側にあり、この前段で適用される。
 * パーシャルに書くリンクは移動後の URL を {{BASE}} 起点で書く (A-1 の書き換えの対象外)。
 */

import { escapeRegExp, renderTemplate } from './util.mjs';
import { rewriteLinks } from './links.mjs';
import { HOME_STYLESHEET } from './home-layout.mjs';

/**
 * 必須アンカーの置換。アンカーが見つからなければ throw する
 * (home-layout.mjs と同様、upstream の構造変化を fail-loud で検知するため)。
 * 置換は関数で渡す (差し込む HTML 内の $ を置換パターンとして解釈させないため)。
 */
function replaceOrThrow(html, pattern, replacer, name) {
  const found =
    typeof pattern === 'string' ? html.includes(pattern) : pattern.test(html);
  if (!found) {
    throw new Error(
      `${name} が見つかりません (upstream の構造が変わった可能性があります)`
    );
  }
  return html.replace(pattern, replacer);
}

// ---- 分解

/** <body> を境に、前 (head まで)・body の属性・中身・後ろ (</html>) に分ける */
function splitPage(html) {
  const m = html.match(/^([\s\S]*?)<body([^>]*)>([\s\S]*)<\/body>([\s\S]*)$/);
  if (!m) throw new Error('<body> が見つかりません');
  return { head: m[1], bodyAttrs: m[2], body: m[3], tail: m[4] };
}

/** body の中身を <main> の前・属性・中身・後ろに分ける。<main> が無ければ全体を中身とする */
function splitMain(body) {
  const open = body.match(/<main([^>]*)>/);
  if (!open) return { beforeMain: '', mainAttrs: '', main: body, afterMain: '' };
  const start = open.index + open[0].length;
  const end = body.indexOf('</main>', start);
  if (end < 0) throw new Error('</main> が見つかりません');
  return {
    beforeMain: body.slice(0, open.index),
    mainAttrs: open[1],
    main: body.slice(start, end),
    afterMain: body.slice(end + '</main>'.length),
  };
}

// ---- A. 本文の変換

function removeOldStylesheets(head, patterns) {
  for (const pattern of patterns) {
    const re = new RegExp(
      `[ \\t]*<link[^>]*href="[^"]*${escapeRegExp(pattern)}[^"]*"[^>]*>\\n?`,
      'g'
    );
    head = head.replace(re, '');
  }
  return head;
}

function insertStylesheets(head, stylesheets, basePath) {
  const links = stylesheets
    .map((s) => `  <link rel="stylesheet" href="${renderTemplate(s, { BASE: basePath })}">`)
    .join('\n');
  return replaceOrThrow(head, '</head>', () => `${links}\n</head>`, '</head>');
}

function removeFeedbackNav(body) {
  return body.replace(/[ \t]*<nav[^>]*class="feedback"[^>]*>[\s\S]*?<\/nav>\n?/, '');
}

/**
 * upstream の Read This First は <script data-read-this-first> で実行時に描かれる。
 * script タグがあれば取り除き、代わりに埋め込むバナーを返す (無ければ banner: null)。
 * upstream での有無がそのままトリガになるので、追従時に config を触らずに済む。
 */
function takeReadThisFirst(html, tpl, basePath) {
  const scriptRe = /[ \t]*<script[^>]*\bdata-read-this-first\b[^>]*>\s*<\/script>\n?/;
  if (!scriptRe.test(html)) return { html, banner: null };
  const m = tpl.match(/<body[^>]*>([\s\S]*?)<\/body>/);
  if (!m) {
    throw new Error(
      'read-this-first テンプレートに <body> が見つかりません (upstream の構造が変わった可能性があります)'
    );
  }
  return {
    html: html.replace(scriptRe, ''),
    banner: m[1].trim().replace(/\.\.\/\.\.\//g, basePath),
  };
}

function insertAfterH1(main, blocks) {
  if (blocks.length === 0) return main;
  return replaceOrThrow(
    main,
    /<h1[^>]*>[\s\S]*?<\/h1>/,
    (h1) => `${h1}\n${blocks.join('\n')}`,
    'バナー・お知らせの挿入先の h1'
  );
}

/**
 * h2 に id を振りながら目次の項目を集め、サイドバーの HTML を作る。
 * id の無い h2 には見出しテキスト由来の id を付ける (日本語 id は HTML 上有効)。
 * 戻り値: { main, toc } (toc は h2 が無ければ空文字)
 */
function buildToc(main) {
  const usedIds = new Set([...main.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const entries = [];
  main = main.replace(/<h2([^>]*)>([\s\S]*?)<\/h2>/g, (whole, attrs, inner) => {
    const text = inner.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (!text) return whole;
    const existing = attrs.match(/\bid="([^"]+)"/);
    if (existing) {
      entries.push({ id: existing[1], text });
      return whole;
    }
    const base = text.replace(/[\s、。・．，()（）:：]+/g, '') || 'section';
    let id = base;
    for (let n = 2; usedIds.has(id); n++) id = `${base}-${n}`;
    usedIds.add(id);
    entries.push({ id, text });
    return `<h2 id="${id}"${attrs}>${inner}</h2>`;
  });
  if (entries.length === 0) return { main, toc: '' };

  const items = entries
    .map((e) => `          <li><a href="#${e.id}">${e.text}</a></li>`)
    .join('\n');
  const toc = `    <nav class="box nav-hack sidebar standalone-resource__sidebar" aria-labelledby="sidebar-header">
      <h2 id="sidebar-header" class="box-h">このページの内容</h2>
      <div class="box-i">
        <ul>
${items}
        </ul>
      </div>
    </nav>\n`;
  return { main, toc };
}

// ---- B. 外枠の組み立て

/**
 * タブナビの <li> 群。active + aria-current="page" は、タブの href (ディレクトリ URL) が
 * 出力先パスをディレクトリ URL にした値と一致するときだけ付ける。
 */
function renderTabs(tabs, outputPath, basePath) {
  const current = outputPath === 'index.html' ? '' : outputPath.replace(/\/index\.html$/, '/');
  return tabs
    .map((t) => {
      const attrs = t.href === current ? ' class="active" aria-current="page"' : '';
      return `                <li class="nav__item"><a href="${basePath}${t.href}"${attrs}>${t.label}</a></li>`;
    })
    .join('\n');
}

// body と main の属性は上書きせず追記する。content/ の body は属性を持たず、
// main は data-content-phase を持つものがあるだけ (id や class は無い)。

/** body に id="top" (トップに戻るの飛び先) と、目次があれば has-sidebar を付ける */
function bodyAttributes(attrs, hasSidebar) {
  return ` id="top"${hasSidebar ? ' class="has-sidebar"' : ''}${attrs}`;
}

/** main に id="main" (スキップリンクの飛び先) と WAI サイトの class を付ける */
function mainAttributes(attrs) {
  return `${attrs} id="main" class="standalone-resource__main"`;
}

/**
 * ページ変換のメインエントリ。
 * @param html 変換対象の HTML
 * @param rule config.transform から引いたルール
 * @param page { source, output, basePath } (source / output は dist 相対パス)
 * @param site { config, partials: { layout, notices, readThisFirst }, routes }
 */
export function transformPage(html, { rule, page, site }) {
  const { config, partials, routes } = site;
  const { basePath } = page;

  // A-1
  html = rewriteLinks(html, page.source, page.output, routes);
  // (script タグは <head> にあるので、分解する前に取り出す)
  const readThisFirst = takeReadThisFirst(html, partials.readThisFirst, basePath);
  let { head, bodyAttrs, body, tail } = splitPage(readThisFirst.html);

  // A-2
  head = removeOldStylesheets(head, config.removeStylesheets);
  head = insertStylesheets(
    head,
    rule.homeLayout ? [...config.stylesheets, HOME_STYLESHEET] : config.stylesheets,
    basePath
  );

  // A-3
  body = removeFeedbackNav(body);

  // A-4
  let { beforeMain, mainAttrs, main, afterMain } = splitMain(body);
  let notice = null;
  if (rule.notice) {
    if (!partials.notices[rule.notice]) throw new Error(`お知らせ "${rule.notice}" が config.notices に無い`);
    notice = renderTemplate(partials.notices[rule.notice], { BASE: basePath });
  }
  main = insertAfterH1(
    main,
    [readThisFirst.banner, rule.homeLayout ? null : notice].filter(Boolean)
  );
  if (notice && rule.homeLayout) main = `\n${notice}${main}`;

  // A-5
  let toc = '';
  if (rule.toc) ({ main, toc } = buildToc(main));

  // B
  const shell = renderTemplate(partials.layout, {
    BASE: basePath,
    TABS: renderTabs(config.tabs, page.output, basePath),
    BODY_ATTRS: bodyAttributes(bodyAttrs, toc !== ''),
    BEFORE_MAIN: beforeMain,
    TOC: toc,
    MAIN_ATTRS: mainAttributes(mainAttrs),
    MAIN: main,
    AFTER_MAIN: afterMain,
  });
  return head + shell + tail;
}
