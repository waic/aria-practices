/**
 * ページの移動 (config.transform の publishAs) に伴うリンクの扱い。
 *
 * パスはすべて dist 相対の POSIX 形式 (例: patterns/patterns.html)。
 * - buildRoutes:   移動元 → 移動先 の対応表を作る
 * - rewriteLinks:  ページ内の相対リンクを、移動後の場所から正しく辿れる形に直す
 */

import { posix } from 'node:path';

// 書き換えないリンク: スキーム付き (https: / mailto: / data: …)・ルート相対・ページ内
const NON_RELATIVE = /^(?:[a-z][a-z0-9+.-]*:|\/|#)/i;

export function buildRoutes(transformMap) {
  const routes = new Map();
  for (const [source, rule] of Object.entries(transformMap)) {
    if (rule?.publishAs && rule.publishAs !== source) routes.set(source, rule.publishAs);
  }
  return routes;
}

/** fromDir から target への相対 URL。index.html はディレクトリ URL (末尾 /) にする */
function relativeUrl(fromDir, target) {
  if (target === 'index.html' || target.endsWith('/index.html')) {
    const rel = posix.relative(fromDir, posix.dirname(target));
    return rel === '' ? './' : `${rel}/`;
  }
  return posix.relative(fromDir, target);
}

/**
 * source にあったページを output に置くときの、href / src の書き換え。
 * 移動したページを指すリンクは移動先へ向け直す。ページ自身が別のディレクトリへ
 * 移る場合は、すべての相対リンクを新しい場所から計算し直す。
 * どちらにも当たらないリンクは元の文字列のまま残す。
 */
export function rewriteLinks(html, source, output, routes) {
  const sourceDir = posix.dirname(source);
  const outputDir = posix.dirname(output);
  const pageMoved = sourceDir !== outputDir;
  return html.replace(/\b(href|src)="([^"]*)"/g, (whole, attr, url) => {
    if (!url || NON_RELATIVE.test(url)) return whole;
    const [, path, suffix] = url.match(/^([^?#]*)(.*)$/);
    if (!path) return whole;
    const target = posix.normalize(posix.join(sourceDir, path));
    const routed = routes.get(target);
    if (!routed && !pageMoved) return whole;
    const rewritten = routed
      ? relativeUrl(outputDir, routed)
      : (posix.relative(outputDir, target) || '.') + (path.endsWith('/') ? '/' : '');
    return `${attr}="${rewritten}${suffix}"`;
  });
}
