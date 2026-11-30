import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { hasDocumentClass, isProjectPathComponent, maxZipBytes } from './import-zip.mjs';

const catalogUrl = 'https://raw.githubusercontent.com/wbx1220/Quillmere/main/templates.json';
const catalogLimit = 2 * 1024 * 1024;
const texLimit = 4 * 1024 * 1024;
const refreshInterval = 6 * 60 * 60 * 1000;
const engines = new Set(['auto', 'pdflatex', 'xelatex', 'lualatex']);
const redirects = new Set([301, 302, 303, 307, 308]);
const decoder = new TextDecoder('utf-8', {fatal:true});

function problem(status, message) {
  return Object.assign(new Error(message), {status});
}

function validHost(host) {
  return typeof host === 'string' && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host) &&
    !isIP(host) && !/\.(?:localhost|local|internal)$/i.test(host);
}

function httpsUrl(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !validHost(url.hostname)) {
    throw new Error('不支持的模板网址。');
  }
  return url;
}

const isLabel = (value, max = 280) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const isDate = value => typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value);

function parseCatalog(json) {
  if (!Array.isArray(json?.templates) || json.templates.length > 10000 ||
      (json.updatedAt !== undefined && !isDate(json.updatedAt))) throw new Error('模板目录格式无效。');
  const ids = new Set();
  const templates = json.templates.map(item => {
    const {
      id, title, aliases = [], publisher, kind, year, stage, version, sourceUrl, downloadUrl,
      checkedAt, format, main, engine, sha256, redirectHosts = [],
    } = item;
    if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,99}$/.test(id) || ids.has(id) ||
        !isLabel(title) || !isLabel(publisher) || !['journal', 'conference'].includes(kind) ||
        !Array.isArray(aliases) || aliases.length > 200 || !aliases.every(alias => isLabel(alias)) ||
        (year !== undefined && (!Number.isInteger(year) || year < 1900 || year > 2200)) ||
        (stage !== undefined && !isLabel(stage)) || (version !== undefined && !isLabel(version)) ||
        (checkedAt !== undefined && !isDate(checkedAt)) ||
        !['zip', 'tex'].includes(format) || !engines.has(engine) ||
        typeof main !== 'string' || !main.isWellFormed() || main.length > 1000 || !/\.tex$/i.test(main) ||
        !main.split('/').every(isProjectPathComponent) ||
        (sha256 !== undefined && (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(sha256))) ||
        !Array.isArray(redirectHosts) || redirectHosts.length > 12 || !redirectHosts.every(validHost)) {
      throw new Error('模板条目格式无效。');
    }
    httpsUrl(sourceUrl);
    httpsUrl(downloadUrl);
    ids.add(id);
    return {id, title, aliases, publisher, kind, year, stage, version, sourceUrl, downloadUrl, checkedAt,
      format, main, engine, sha256:sha256?.toLowerCase(), redirectHosts:redirectHosts.map(host => host.toLowerCase())};
  });
  return {templates, updatedAt:json.updatedAt};
}

async function fetchBytes(value, {limit, timeout, redirectHosts = [], fetcher}) {
  let url = httpsUrl(value);
  const hosts = new Set([url.hostname, ...redirectHosts]);
  const signal = AbortSignal.timeout(timeout);
  try {
    for (let attempt = 0; attempt <= 5; attempt++) {
      const response = await fetcher(url, {redirect:'manual', signal, headers:{'User-Agent':'Quillmere-Template-Library'}});
      if (redirects.has(response.status)) {
        await response.body?.cancel();
        const location = response.headers.get('location');
        if (!location) throw problem(502, '模板下载地址缺少跳转目标。');
        url = httpsUrl(new URL(location, url));
        if (!hosts.has(url.hostname)) throw problem(502, '模板下载地址跳转至未核验的站点。');
        continue;
      }
      if (response.status !== 200 || /^text\/html\b/i.test(response.headers.get('content-type') || '')) {
        await response.body?.cancel();
        throw problem(502, '官方站点暂未提供可用文件。请稍后重试或查看官方来源。');
      }
      if (Number(response.headers.get('content-length')) > limit) {
        await response.body?.cancel();
        throw problem(413, '下载文件超过大小上限。');
      }
      const chunks = [];
      let length = 0;
      for await (const chunk of response.body ?? []) {
        length += chunk.byteLength;
        if (length > limit) throw problem(413, '下载文件超过大小上限。');
        chunks.push(chunk);
      }
      if (!length) throw problem(502, '官方站点返回了空文件。');
      return Buffer.concat(chunks, length);
    }
  } catch (error) {
    if (error.status) throw error;
    if (signal.aborted) throw problem(504, '下载超时，请检查网络后重试。');
    throw problem(502, '下载失败，请检查网络或打开官方来源。');
  }
  throw problem(502, '模板下载地址跳转次数过多。');
}

async function readCatalog(filename) {
  try {
    const stat = await lstat(filename);
    if (stat.isFile() && stat.size <= catalogLimit) return parseCatalog(JSON.parse(await readFile(filename,'utf8')));
  } catch {
    // A damaged or unavailable cache can be replaced by a fresh catalogue.
  }
  return null;
}

export function createTemplateCatalog({bundledFile, cacheFile, cacheCatalog, fetcher = globalThis.fetch}) {
  let initial, current, refreshing, lastAttempt = -Infinity;
  function load() {
    initial ??= Promise.all([readCatalog(bundledFile), readCatalog(cacheFile)]).then(([bundled, cached]) => {
      current = cached && (!bundled || (cached.updatedAt || '') >= (bundled.updatedAt || '')) ?
        cached : bundled || {templates:[]};
    });
    return initial;
  }

  function refresh() {
    if (refreshing) return refreshing;
    lastAttempt = Date.now();
    refreshing = (async () => {
      const bytes = await fetchBytes(catalogUrl, {limit:catalogLimit, timeout:6500, fetcher});
      const catalog = parseCatalog(JSON.parse(decoder.decode(bytes)));
      if (!catalog.templates.length || !catalog.updatedAt || catalog.updatedAt < (current.updatedAt || '')) {
        throw new Error('在线模板目录没有提供可用的更新。');
      }
      current = catalog;
      await cacheCatalog(catalog).catch(error => console.warn('无法保存模板目录索引。', error.code || error.message));
    })().finally(() => { refreshing = null; });
    return refreshing;
  }

  async function list({refreshNow = false} = {}) {
    await load();
    let refreshError;
    if (refreshNow) {
      try { await refresh(); }
      catch { refreshError = '在线目录更新失败，当前显示上次可用的模板链接。'; }
    } else if (Date.now() - lastAttempt > refreshInterval) {
      void refresh().catch(() => {});
    }
    const {templates, updatedAt} = current;
    const entries = templates.map(({id,title,aliases,publisher,kind,year,stage,version,sourceUrl,downloadUrl,checkedAt}) =>
      ({id,title,aliases,publisher,kind,year,stage,version,sourceUrl,downloadUrl,checkedAt}));
    return {templates:entries, updatedAt, refreshError};
  }

  async function download(id) {
    await load();
    const item = current.templates.find(entry => entry.id === id);
    if (!item) throw problem(404, '找不到所选模板，请重新打开模板库。');
    const {downloadUrl, redirectHosts, format, main, engine, version, title, sourceUrl, sha256} = item;
    const bytes = await fetchBytes(downloadUrl, {limit:format === 'zip' ? maxZipBytes : texLimit,
      timeout:30000, redirectHosts, fetcher});
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (sha256 && digest !== sha256) throw problem(502, '官方下载文件已变更，请更新模板目录后重试。');
    if (format === 'tex') {
      let content;
      try { content = decoder.decode(bytes); } catch {}
      if (!content || content.includes('\0') || !hasDocumentClass(content)) {
        throw problem(422, '官方下载内容不是可用的 UTF-8 LaTeX 主文档。');
      }
    }
    return {bytes, format, main, engine, template:{id,title,version,sourceUrl,downloadUrl,sha256:digest}};
  }

  return {list, download};
}
