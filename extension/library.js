import {safeUrl, parseImport, mergeRecords, filterRecords, cleanTags, toMarkdown, categoryFor, normalizeRecord} from './core.js';
import {read, writeMany} from './store.js';
import {readArchive} from './file-source.js';
import {syncEntry, prependHistory} from './sync-history.js';
import {needsTranslation} from './translation.js';

const $ = id => document.getElementById(id);
let snapshot = {records: [], warnings: [], sources: []};
let annotations = {};
let settings = {auto: true};
let archiveHandle = null;
let syncHistory = [];
let translations = {};
const originals = new Set();
let view = 'all', tag = '', limit = 40, activeId = '', busy = false, results = [];

function element(name, className, text) {
  const node = document.createElement(name);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function button(label, action, className = '') {
  const node = element('button', className, label);
  node.type = 'button';
  node.addEventListener('click', () => Promise.resolve().then(action).catch(report));
  return node;
}
function link(label, url) {
  const node = element('a', '', label);
  node.href = safeUrl(url) || '#';
  node.target = '_blank'; node.rel = 'noopener noreferrer';
  return node;
}
function report(error) {
  $('notice').hidden = false;
  $('notice').className = 'notice error';
  $('notice').textContent = error.message || String(error);
  if ($('settings').open) $('settings-error').textContent = $('notice').textContent;
}
function notice() {
  $('notice').className = 'notice';
  $('notice').textContent = (snapshot.warnings || []).join('\n');
  $('notice').hidden = !snapshot.warnings?.length;
}
function metaFor(id) { return annotations[id] || {tags: [], note: '', read: false, starred: false}; }
async function saveMeta(id, patch) {
  const next = {...annotations, [id]: {...metaFor(id), ...patch}};
  await writeMany({annotations: next});
  annotations = next;
  render();
}
function withTranslations(row) {
  const enrich = part => ({...part, translation: part.translation || (Object.hasOwn(translations, part.text) ? translations[part.text] : '')});
  return {...enrich(row), quote: row.quote ? enrich(row.quote) : null, top_comments: row.top_comments.map(enrich)};
}
function translationStatus() {
  $('translation-status').textContent = '中文译文由原收藏 CLI 获取并存入 JSONL · 来源优先 X/Grok · 更新收藏即可读取';
  $('translation-status').title = '';
  $('translation-retry').hidden = false;
  $('translation-retry').disabled = busy;
  $('translation-retry').textContent = '读取最新译文';
  document.querySelectorAll('[data-translatable]').forEach(node => node.updateTranslation());
}
function postContent(text, known = '', lang = '', className = '', source = '') {
  const box = element('div', 'translated-content');
  box.dataset.translatable = '';
  const controls = element('div', 'translation-controls');
  const label = element('span');
  const toggle = button('', () => {
    if (originals.has(text)) originals.delete(text); else originals.add(text);
    translationStatus();
  }, 'text-button');
  const body = element('p', `post-text ${className}`);
  controls.append(label, toggle); box.append(controls, body);
  box.updateTranslation = () => {
    const translated = known || (Object.hasOwn(translations, text) ? translations[text] : '');
    const available = translated && translated !== text;
    const original = originals.has(text);
    body.textContent = available && !original ? translated : text;
    controls.hidden = !available && (!needsTranslation(text, lang) || translated === text);
    toggle.hidden = !available;
    toggle.textContent = original ? '显示中文' : '显示原文';
    label.textContent = available ? (original ? '原文' : `中文译文 · ${source || (Object.hasOwn(translations, text) && translations[text] === translated ? 'Google 翻译' : '已有归档')}`) : '尚未翻译 · 等待本机后台补译';
  };
  box.updateTranslation();
  return box;
}
function authorHeader(row) {
  const header = element('div', 'card-header');
  const avatar = element('div', 'avatar', [...(row.author.name || row.author.screenName || 'X')][0]);
  const avatarUrl = safeUrl(row.author.profileImageUrl, ['pbs.twimg.com']);
  if (avatarUrl) {
    const photo = element('img');
    photo.alt = `${row.author.name || row.author.screenName} 的头像`;
    photo.loading = 'lazy'; photo.referrerPolicy = 'no-referrer';
    photo.addEventListener('error', () => photo.remove(), {once: true});
    photo.src = avatarUrl; avatar.append(photo);
  }
  header.append(avatar);
  const byline = element('div', 'author-block');
  byline.append(element('span', 'author-name', row.author.name || row.author.screenName || '未知作者'));
  byline.append(element('span', 'author-handle', `@${row.author.screenName || '未知'} · ${row.created_at_minute || '发布时间未知'}`));
  header.append(byline);
  if (row.liked_by_me) {
    const heart = element('span', 'liked-mark', '♥');
    heart.setAttribute('aria-label', '在 X 已点赞');
    header.append(heart);
  }
  const star = button('', async () => {
    star.disabled = true;
    try {await saveMeta(row.tweet_id, {starred: !metaFor(row.tweet_id).starred}); updateStar();}
    finally {star.disabled = false;}
  }, 'star-button');
  function updateStar() {
    const starred = metaFor(row.tweet_id).starred === true;
    star.textContent = starred ? '已关注' : '关注';
    star.setAttribute('aria-pressed', String(starred));
    star.setAttribute('aria-label', starred ? '取消关注' : '关注这条书签');
    star.title = starred ? '取消关注' : '关注这条书签';
  }
  updateStar();
  header.append(star);
  return header;
}
function card(row) {
  const article = element('article', 'bookmark');
  article.append(authorHeader(row), postContent(row.text, row.translation, row.lang, 'card-text', row.translation_source));
  article.append(button('阅读全文', () => openDetail(row), 'read-link'));
  if (row.quote) {
    const quote = element('div', 'quote-preview');
    quote.append(element('span', 'author-handle', `引用 @${row.quote.author?.screenName || '未知'}`), postContent(row.quote.text, row.quote.translation, row.quote.lang, 'quote-text', row.quote.translation_source));
    article.append(quote);
  }
  if (row.media?.length) article.append(element('span', 'media-label', `▧ ${row.media.length} 个媒体附件`));
  const tags = element('div', 'card-tags');
  const category = element('span', 'tag category', categoryFor(row, metaFor(row.tweet_id)));
  category.title = metaFor(row.tweet_id).category ? '手动分类' : '按正文关键词自动分类，可在详情中修改';
  tags.append(category);
  for (const name of metaFor(row.tweet_id).tags || []) tags.append(element('span', 'tag', name));
  if (tags.childNodes.length) article.append(tags);
  const footer = element('div', 'card-footer');
  const metrics = element('div', 'metrics');
  metrics.title = `来源：${row.source}；采集于 ${row.captured_at || '未知'}`;
  for (const [key, symbol] of [['replies', '↩'], ['retweets', '⇄'], ['likes', '♡']]) {
    const value = row.metrics?.[key];
    if (typeof value === 'number') metrics.append(element('span', '', `${symbol} ${value.toLocaleString()}`));
  }
  if (!metrics.childNodes.length) metrics.textContent = `采集 ${row.captured_at?.slice(0, 10) || '时间未知'}`;
  footer.append(metrics, link('查看原帖 ↗', row.url));
  article.append(footer);
  return article;
}
function currentFilters() {
  return {view, tag, query: $('search').value, author: $('author').value, type: $('type').value,
    from: $('from').value, to: $('to').value, sort: $('sort').value};
}
function renderHistory() {
  const target = $('history');
  target.replaceChildren();
  if (!syncHistory.length) {
    target.append(element('h2', '', '尚无同步记录'), element('p', '', '从本版本开始记录。导入文件或更新收藏后，可以在这里查看结果。'));
    return;
  }
  for (const entry of syncHistory.slice(0, limit)) {
    const row = element('article', 'sync-entry');
    const head = element('div', 'sync-entry-heading');
    head.append(element('strong', '', entry.action), element('span', entry.status === 'error' ? 'sync-failed' : 'sync-success', entry.status === 'error' ? '失败' : '成功'));
    row.append(head, element('p', 'sync-entry-time', new Date(entry.time).toLocaleString('zh-CN', {hour12: false})),
      element('p', '', `来源：${entry.source || '本地归档'}`));
    if (entry.status === 'success') row.append(element('p', '', `读取 ${entry.received.toLocaleString()} 条 · 新增 ${entry.added.toLocaleString()} 条 · 库内共 ${entry.total.toLocaleString()} 条`));
    else row.append(element('p', 'sync-failed', entry.error), element('p', '', `已保留 ${entry.total.toLocaleString()} 条收藏`));
    if (entry.warnings?.length) row.append(element('p', '', entry.warnings.join('\n')));
    target.append(row);
  }
}
function render() {
  const rows = snapshot.records;
  results = filterRecords(rows.map(withTranslations), annotations, currentFilters());
  $('view-title').textContent = tag ? `# ${tag}` : {all: '书签', starred: '关注', likes: '点赞', history: '同步记录'}[view];
  document.querySelectorAll('[data-view]').forEach(button => {
    const selected = button.dataset.view === view;
    button.classList.toggle('active', selected);
    button.setAttribute('aria-current', selected ? 'page' : 'false');
  });
  const counts = new Map();
  for (const row of rows) for (const name of metaFor(row.tweet_id).tags || []) counts.set(name, (counts.get(name) || 0) + 1);
  $('tags').replaceChildren();
  for (const [name, count] of [...counts].sort((a, b) => a[0].localeCompare(b[0]))) {
    $('tags').append(button(`# ${name}  ${count}`, () => {tag = name; view = 'all'; limit = 40; render();}, tag === name ? 'active' : ''));
  }
  if (!counts.size) $('tags').append(element('p', 'tag-placeholder', '还没有标签。打开「阅读全文」，填写标签后点击「保存整理」。'));
  const historyView = view === 'history';
  $('search-panel').hidden = historyView;
  $('results-toolbar').hidden = historyView;
  $('cards').hidden = historyView;
  $('history').hidden = !historyView;
  $('footnote').textContent = historyView ? '保留最近 500 次操作；时间和数量来自本扩展实际执行的同步。' : '收藏原文与互动数据来自采集时的归档，可能与当前 X 页面不同。';
  if (historyView) {
    $('empty').hidden = true;
    $('more').hidden = syncHistory.length <= limit;
    $('more').textContent = `加载更多（已显示 ${Math.min(limit, syncHistory.length)} / ${syncHistory.length}）`;
    renderHistory();
    return;
  }
  $('result-count').textContent = `${results.length.toLocaleString()} 条收藏${results.length !== rows.length ? ` / 共 ${rows.length.toLocaleString()} 条` : ''}`;
  $('cards').replaceChildren(...results.slice(0, limit).map(card));
  translationStatus();
  $('empty').hidden = results.length > 0;
  $('empty').querySelector('h2').textContent = rows.length ? '没有找到匹配的收藏' : '还没有收藏';
  $('empty').querySelector('p').textContent = rows.length ? '试试其他关键词，或重置筛选条件。' : '导入 JSON 备份，或连接本机的 X 收藏归档。';
  if (view === 'starred' && !rows.some(row => metaFor(row.tweet_id).starred)) {
    $('empty').querySelector('h2').textContent = '还没有关注的书签';
    $('empty').querySelector('p').textContent = '在书签上点击「关注」，就能在这里找到它。';
  }
  if (view === 'likes' && !rows.some(row => row.liked_by_me)) {
    $('empty').querySelector('h2').textContent = '尚未接入点赞数据';
    $('empty').querySelector('p').textContent = '这里显示你在 X 上点过赞的推文。现有归档仅包含收藏，原帖获赞数不代表你的点赞。';
  }
  $('empty-import').hidden = rows.length > 0;
  $('more').hidden = results.length <= limit;
  $('more').textContent = `加载更多（已显示 ${Math.min(limit, results.length)} / ${results.length}）`;
  $('backup').disabled = !rows.length;
  $('export-md').disabled = !results.length;
}
function openDetail(row) {
  activeId = row.tweet_id;
  const content = $('detail-content');
  content.replaceChildren(authorHeader(row), postContent(row.text, row.translation, row.lang, '', row.translation_source));
  if (row.quote) {
    const quote = element('div', 'quote-full');
    quote.append(element('span', 'author-handle', `引用 @${row.quote.author?.screenName || '未知'}`), postContent(row.quote.text, row.quote.translation, row.quote.lang, '', row.quote.translation_source));
    content.append(quote);
  }
  if (row.media?.length) {
    const box = element('div', 'media');
    for (const media of row.media) {
      const url = safeUrl(media.url, ['pbs.twimg.com', 'video.twimg.com']);
      if (!url) continue;
      const node = element(media.type === 'photo' ? 'img' : 'video');
      if (media.type === 'photo') {node.alt = '原帖图片（需要联网）'; node.loading = 'lazy'; node.referrerPolicy = 'no-referrer';}
      else {node.controls = true; node.preload = 'none';}
      node.src = url;
      box.append(node);
    }
    content.append(element('h3', '', '原帖媒体（联网加载）'), box);
  }
  if (row.top_comments.length) {
    content.append(element('h3', '', `已归档回复（${row.top_comments.length}）`));
    for (const comment of row.top_comments) {
      const block = element('div', 'comment');
      block.append(element('span', 'author-handle', `@${comment.author?.screenName || '未知'} · ${comment.created_at_minute || ''}`), postContent(comment.text, comment.translation, comment.lang, '', comment.translation_source));
      content.append(block);
    }
  }
  content.append(element('p', 'source-line', `来源：${row.source}\n采集时间：${row.captured_at || '未知'}；归档内容不代表原帖当前状态。`), link('在 X 查看原帖 ↗', row.url));
  const meta = metaFor(row.tweet_id);
  $('note-category').value = meta.category || '';
  $('category-source').textContent = `${meta.category ? '手动分类' : '正文关键词自动分类'}：${categoryFor(row, meta)}`;
  $('note-tags').value = (meta.tags || []).join(', ');
  $('note-text').value = meta.note || '';
  $('note-status').textContent = '';
  $('detail').showModal();
  $('detail').scrollTop = 0;
}
function syncStatus(prefix) {
  const time = snapshot.synced_at ? new Date(snapshot.synced_at).toLocaleString('zh-CN', {hour12: false}) : '';
  $('sync-status').textContent = prefix || (time ? `已存于本机 · ${time}` : '尚未同步 · 支持离线导入');
}
function sourceStatus() {
  $('translation-retry').disabled = busy;
  $('archive-name').textContent = archiveHandle ? `已连接：${archiveHandle.name}` : '尚未连接更新文件，当前只显示已保存的数据';
  $('sync').textContent = archiveHandle ? '↻ 更新收藏' : '连接更新文件';
  $('sync-mode').textContent = !archiveHandle ? '自动更新未连接 · 当前只显示已保存的数据' :
    settings.auto ? '已设为每 5 分钟读取更新 · 页面打开且可见时生效' : '自动更新已关闭 · 可点击「更新收藏」手动读取';
  $('disconnect').disabled = !archiveHandle || busy;
}
async function saveIncoming(incoming, handle = archiveHandle, action = '手动更新') {
  const next = {...incoming, records: mergeRecords(snapshot.records, incoming.records), synced_at: new Date().toISOString()};
  delete next.annotations;
  const history = prependHistory(syncHistory, syncEntry({action, source: handle?.name, before: snapshot.records,
    incoming: incoming.records, after: next.records, warnings: incoming.warnings}));
  await writeMany({snapshot: next, archiveHandle: handle, syncHistory: history});
  syncHistory = history;
  snapshot = next; archiveHandle = handle;
  notice(); render(); sourceStatus(); syncStatus();
}
async function recordFailure(action, source, error) {
  const history = prependHistory(syncHistory, syncEntry({action, source, before: snapshot.records, error: error.message || String(error)}));
  try {await writeMany({syncHistory: history}); syncHistory = history; render();}
  catch (failure) {report(new Error(`${error.message}\n同步记录也未能保存：${failure.message}`)); return;}
  report(error);
}
async function selectArchive() {
  if (busy) return;
  if (!window.showOpenFilePicker) {report(new Error('当前浏览器不支持持续读取文件，请使用「导入备份」选择 JSON 或 JSONL。')); return;}
  busy = true; $('sync').disabled = true;
  $('choose-archive').disabled = true; $('disconnect').disabled = true;
  let source = '选择归档文件';
  try {
    const [handle] = await window.showOpenFilePicker({id: 'ohc-bookmark-archive', multiple: false,
      types: [{description: 'X 收藏归档', accept: {'application/json': ['.json', '.jsonl']}}]});
    source = handle.name;
    const incoming = await readArchive(handle, true);
    await saveIncoming(incoming, handle, '连接归档');
    $('settings').close();
  } catch (error) {
    if (error.name !== 'AbortError') await recordFailure('连接归档', source, error);
  } finally {busy = false; $('sync').disabled = false; $('choose-archive').disabled = false; sourceStatus();}
}
async function sync(interactive = false, action = interactive ? '手动更新' : '自动更新') {
  if (busy) return;
  if (!archiveHandle) {if (interactive) await selectArchive(); return;}
  busy = true; $('sync').disabled = true; $('choose-archive').disabled = true; $('disconnect').disabled = true;
  syncStatus('正在读取归档文件…');
  try {await saveIncoming(await readArchive(archiveHandle, interactive), archiveHandle, action);}
  catch (error) {
    syncStatus(`更新未完成 · 保留 ${snapshot.records.length.toLocaleString()} 条离线收藏`);
    await recordFailure(action, archiveHandle.name, error);
  } finally {busy = false; $('sync').disabled = false; $('choose-archive').disabled = false; sourceStatus();}
}
function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], {type}));
  const anchor = element('a'); anchor.href = url; anchor.download = name; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
function openSettings() {
  $('auto-sync').checked = settings.auto;
  sourceStatus();
  $('settings-error').textContent = '';
  $('settings').showModal();
}
document.querySelectorAll('[data-view]').forEach(b => b.addEventListener('click', () => {view = b.dataset.view; tag = ''; limit = 40; render();}));
for (const id of ['search', 'author', 'type', 'from', 'to', 'sort']) $(id).addEventListener('input', () => {limit = 40; render();});
$('reset').addEventListener('click', () => {for (const id of ['search', 'author', 'from', 'to']) $(id).value = ''; $('type').value = 'all'; tag = ''; limit = 40; render();});
$('more').addEventListener('click', () => {limit += 40; render();});
$('layout').addEventListener('click', () => {const list = $('cards').classList.toggle('list'); $('layout').setAttribute('aria-label', list ? '切换卡片视图' : '切换列表视图');});
$('sync').addEventListener('click', () => sync(true));
$('translation-retry').addEventListener('click', () => sync(true));
function setCollapsed(collapsed) {
  document.body.classList.toggle('compact', collapsed);
  const label = collapsed ? '展开侧栏' : '收起侧栏';
  $('collapse').setAttribute('aria-expanded', String(!collapsed));
  $('collapse').setAttribute('aria-label', label);
  $('collapse').title = label;
}
setCollapsed(localStorage.getItem('compact-sidebar') === 'true');
$('collapse').onclick = () => {
  const compact = !document.body.classList.contains('compact');
  localStorage.setItem('compact-sidebar', String(compact));
  setCollapsed(compact);
};
for (const [id, title, copy] of [
  ['profile-open', '本地账户', '书签、标签和笔记保存在当前浏览器。可通过「备份 JSON」迁移至其他设备。'],
  ['help-open', '帮助', '点击「导入备份」选择 XMark JSON 或 JSONL 文件。打开书签可添加标签和笔记，点击「关注」即可加入关注列表。'],
  ['changes-open', '更新日志 · v1.5.0', '导航更新为书签、点赞、关注和同步记录。原星标已沿用到关注列表。标签筛选移到搜索区。']
]) {
  $(id).onclick = () => {
    $('info-title').textContent = title;
    $('info-copy').textContent = copy;
    $('info').showModal();
  };
}
$('settings-open').addEventListener('click', openSettings);
$('detail-close').addEventListener('click', () => $('detail').close());
$('settings-close').addEventListener('click', () => $('settings').close());
$('choose-archive').addEventListener('click', selectArchive);
$('disconnect').addEventListener('click', async () => {
  if (busy) return;
  try {await writeMany({archiveHandle: null}); archiveHandle = null; sourceStatus(); syncStatus('已断开归档文件，已保存的收藏和笔记仍在本机');}
  catch (error) {report(error);}
});
$('note-form').addEventListener('submit', async event => {
  event.preventDefault();
  try {
    await saveMeta(activeId, {tags: cleanTags($('note-tags').value), note: $('note-text').value, category: $('note-category').value});
    const row = snapshot.records.find(row => row.tweet_id === activeId);
    $('category-source').textContent = `${metaFor(activeId).category ? '手动分类' : '正文关键词自动分类'}：${categoryFor(withTranslations(row), metaFor(activeId))}`;
    $('note-status').textContent = '已保存到本机';
  }
  catch (error) {$('note-status').textContent = `保存失败：${error.message}`;}
});
$('settings-form').addEventListener('submit', async event => {
  event.preventDefault();
  try {
    const next = {auto: $('auto-sync').checked};
    await writeMany({settings: next}); settings = next;
    sourceStatus();
    $('settings').close();
  } catch (error) {report(error);}
});
for (const id of ['import-open', 'empty-import']) $(id).addEventListener('click', () => $('import-file').click());
$('import-file').addEventListener('change', async event => {
  const file = event.target.files[0];
  if (!file) return;
  if (busy) {report(new Error('正在同步，请完成后再导入。')); event.target.value = ''; return;}
  busy = true; $('sync').disabled = true;
  try {
    const incoming = parseImport(await file.text(), file.name);
    const next = {...incoming, records: mergeRecords(snapshot.records, incoming.records), synced_at: new Date().toISOString()};
    delete next.annotations;
    // Existing local edits win when restoring an older backup.
    const notes = {...incoming.annotations, ...annotations};
    const history = prependHistory(syncHistory, syncEntry({action: '导入备份', source: file.name,
      before: snapshot.records, incoming: incoming.records, after: next.records, warnings: incoming.warnings}));
    await writeMany({snapshot: next, annotations: notes, syncHistory: history}); snapshot = next; annotations = notes; syncHistory = history;
    notice(); render(); syncStatus(`已导入 ${incoming.records.length.toLocaleString()} 条，合并后 ${next.records.length.toLocaleString()} 条`);
  } catch (error) {await recordFailure('导入备份', file.name, error);}
  finally {event.target.value = ''; busy = false; $('sync').disabled = false;}
});
$('backup').addEventListener('click', () => download(`easymark-bookmarks-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify({schema_version: 1, ...snapshot, records: snapshot.records.map(withTranslations), annotations}, null, 2), 'application/json'));
$('export-md').addEventListener('click', () => download(`easymark-bookmarks-${new Date().toISOString().slice(0, 10)}.md`, toMarkdown(results.map(withTranslations), annotations), 'text/markdown'));
document.addEventListener('keydown', event => {
  if (event.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName) && !$('detail').open && !$('settings').open && view !== 'history') {event.preventDefault(); $('search').focus();}
});

async function start() {
  [snapshot, annotations, settings, archiveHandle, syncHistory] = await Promise.all([read('snapshot', snapshot), read('annotations', annotations), read('settings', settings), read('archiveHandle', null), read('syncHistory', [])]);
  translations = await read('translations', {});
  settings = {auto: settings.auto !== false}; // Retire the old bridge URL/token, preserving existing data.
  await writeMany({settings});
  render(); notice(); sourceStatus(); syncStatus();
  if (archiveHandle && settings.auto) await sync(false, '打开时更新');
  setInterval(() => {if (settings.auto && archiveHandle && !document.hidden && !$('settings').open) sync();}, 300000);
}
start().catch(report);
