import {safeUrl, parseImport, mergeRecords, filterRecords, cleanTags, toMarkdown, categoryFor, normalizeRecord} from './core.js';
import {read, writeMany, update} from './store.js';
import {callPlatform} from './platform.js';
import {checkArchive} from './file-source.js';
import {syncEntry, prependHistory} from './sync-history.js';
import {needsTranslation} from './translation.js';

const $ = id => document.getElementById(id);
let snapshot = {records: [], warnings: [], sources: []};
let annotations = {};
let settings = {auto: true};
let archiveHandle = null;
let archiveDigest = null;
let platform = null;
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
  const saved=await update(['annotations'],({annotations={}})=>({annotations:{...annotations,[id]:{...metaFor(id),...annotations[id],...patch}}}));
  annotations=saved.annotations;
  render();
}
function withTranslations(row) {
  const enrich = part => ({...part, translation: part.translation || (Object.hasOwn(translations, part.text) ? translations[part.text] : '')});
  return {...enrich(row), quote: row.quote ? enrich(row.quote) : null, top_comments: row.top_comments.map(enrich)};
}
function refreshTranslations() {
  document.querySelectorAll('[data-translatable]').forEach(node => node.updateTranslation());
}
function sourceLabel(value) {
  return String(value || '').replace(/\bohc\b/gi, 'EasyMark');
}
function postContent(text, known = '', lang = '', className = '', source = '') {
  const box = element('div', 'translated-content');
  box.dataset.translatable = '';
  const controls = element('div', 'translation-controls');
  const label = element('span');
  const toggle = button('', () => {
    if (originals.has(text)) originals.delete(text); else originals.add(text);
    refreshTranslations();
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
    label.textContent = available ? (original ? '原文' : `中文译文 · ${sourceLabel(source) || (Object.hasOwn(translations, text) && translations[text] === translated ? 'Google 翻译' : '已有归档')}`) : '尚未翻译 · 等待本机后台补译';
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
  metrics.title = `来源：${sourceLabel(row.source)}；采集于 ${row.captured_at || '未知'}`;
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
      element('p', '', `来源：${sourceLabel(entry.source) || '本地归档'}`));
    if (entry.status === 'success') row.append(element('p', '', `读取 ${entry.received.toLocaleString()} 条 · 新增 ${entry.added.toLocaleString()} 条${Number.isInteger(entry.updated) ? ` · 更新 ${entry.updated.toLocaleString()} 条` : ''} · 库内共 ${entry.total.toLocaleString()} 条`));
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
  refreshTranslations();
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
  content.append(element('p', 'source-line', `来源：${sourceLabel(row.source)}\n采集时间：${row.captured_at || '未知'}；归档内容不代表原帖当前状态。`), link('在 X 查看原帖 ↗', row.url));
  const meta = metaFor(row.tweet_id);
  $('note-category').value = meta.category || '';
  $('category-source').textContent = `${meta.category ? '手动分类' : '正文关键词自动分类'}：${categoryFor(row, meta)}`;
  $('note-tags').value = (meta.tags || []).join(', ');
  $('note-text').value = meta.note || '';
  $('note-status').textContent = '';
  $('detail').showModal();
  $('detail').scrollTop = 0;
}
function sourceStatus() {
  $('archive-name').textContent = archiveHandle ? `已连接：${archiveHandle.name}` : '尚未连接归档文件';
  $('file-refresh').disabled = busy || !archiveHandle;
  $('platform-open').textContent = platform ? '平台 · @'+platform.name : '连接平台';
  $('platform-account').textContent = platform ? '已连接 @'+platform.name : '尚未连接';
  $('platform-auto').checked = !!platform?.auto;
  $('platform-auto').disabled = busy || !platform;
  $('platform-test').disabled = busy;
  $('platform-disconnect').disabled = busy || !platform;
  $('sync').disabled = busy;
  $('disconnect').disabled = !archiveHandle || busy;
}
async function saveIncoming(incoming, handle, action, source = handle?.name, restore = false) {
  const saved = await update(['snapshot','syncHistory','annotations'], current => {
    const before = current.snapshot?.records || [];
    const next = {...incoming, records:mergeRecords(before,incoming.records), synced_at:new Date().toISOString()};
    delete next.annotations;
    const entry = syncEntry({action,source,before,incoming:incoming.records,after:next.records,warnings:incoming.warnings});
    const values = {snapshot:next,syncHistory:prependHistory(current.syncHistory || [],entry)};
    if(restore)values.annotations={...incoming.annotations,...current.annotations};
    else values.archiveHandle=handle;
    return values;
  });
  snapshot=saved.snapshot;syncHistory=saved.syncHistory;
  if(restore)annotations=saved.annotations;else archiveHandle=handle;
  notice();render();sourceStatus();
}
async function recordFailure(action, source, error) {
  try {
    const saved=await update(['snapshot','syncHistory'],current=>({syncHistory:prependHistory(current.syncHistory || [],
      syncEntry({action,source,before:current.snapshot?.records || [],error:error.message || String(error)}))}));
    syncHistory=saved.syncHistory;render();
  } catch (failure) {report(new Error(`${error.message}\n同步记录也未能保存：${failure.message}`));return;}
  report(error);
}

async function selectArchive() {
  if (busy) return;
  if (!window.showOpenFilePicker) {report(new Error('当前浏览器不支持持续读取文件，请使用「导入备份」选择 JSON 或 JSONL。')); return;}
  busy = true; $('sync').disabled = true;
  $('choose-archive').disabled = true; $('disconnect').disabled = true;
  let source = '选择归档文件';
  try {
    const [handle] = await window.showOpenFilePicker({id: 'easymark-bookmark-archive', multiple: false,
      types: [{description: 'X 收藏归档', accept: {'application/json': ['.json', '.jsonl']}}]});
    source = handle.name;
    const {incoming, digest} = await checkArchive(handle, true);
    await saveIncoming(incoming, handle, '连接归档');
    archiveDigest = digest;
    $('settings').close();
  } catch (error) {
    if (error.name !== 'AbortError') await recordFailure('连接归档', source, error);
  } finally {busy = false; $('sync').disabled = false; $('choose-archive').disabled = false; sourceStatus();}
}
async function sync(interactive = false, action = interactive ? '手动更新' : '自动更新') {
  if (busy) return;
  if (!archiveHandle) {if (interactive) await selectArchive(); return;}
  busy = true; $('sync').disabled = true; $('choose-archive').disabled = true; $('disconnect').disabled = true;

  try {
    const {incoming, digest} = await checkArchive(archiveHandle, interactive, archiveDigest);
    if (incoming) {
      await saveIncoming(incoming, archiveHandle, action);
      archiveDigest = digest;
    }
  }
  catch (error) {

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
async function showLastRun() {
  const recorded = await read('lastCliRun', null);
  const previous = recorded || syncHistory.find(entry => entry.source === 'twitter-cli' && entry.status === 'success');
  const label = $('platform-last-run');
  if (!previous) {
    label.textContent = '本机最近运行 · 暂无记录';
    return;
  }
  const time = new Date(previous.time).toLocaleString('zh-CN', {hour12:false});
  const result = previous.status === 'success' ? '成功' : '失败';
  label.textContent = `本机最近运行 · ${time} · ${previous.action} · ${result}`;
}

function openPlatform() {
  showLastRun().catch(report);
  sourceStatus();
  $('install-platform').textContent = (navigator.userAgent.includes('Windows') ? 'py -3' : 'python3') + ' native/install.py ' + chrome.runtime.id;
  $('platform').showModal();
}
$('platform-open').onclick = openPlatform;
$('platform-close').onclick = () => $('platform').close();
$('file-refresh').onclick = () => sync(true);
$('platform-test').onclick = async () => {
  if (busy) return;
  busy = true; sourceStatus(); $('platform-status').textContent = '正在用 twitter-cli 验证 X 账号…';
  try {
    const {account} = await callPlatform({action:'test'}, '测试连接');
    if (platform && platform.id !== account.id) throw new Error('账号已切换，请先断开旧平台。');
    const saved=await update(['platform'],current=>{
      if(current.platform && current.platform.id!==account.id)throw new Error('请先断开原账号。');
      return {platform:{...current.platform,...account}};
    }); platform=saved.platform;
    $('platform-status').textContent = '连接成功，可以同步收藏。';
  } catch (error) {$('platform-status').textContent = error.message;}
  finally {busy=false;sourceStatus();showLastRun().catch(report);}
};
$('platform-disconnect').onclick = async () => {
  if(busy)return;
  try {await writeMany({platform:null}); platform=null; await chrome.runtime.sendMessage({type:'platform-schedule'}); $('platform-status').textContent='已断开，库内收藏已保留。';}
  catch(error){report(error);}
  sourceStatus();
};
$('platform-auto').onchange = async () => {
  if(!platform || busy)return;
  const auto=$('platform-auto').checked;
  try {const saved=await update(['platform'],current=>{if(!current.platform)throw new Error('请先测试连接。');return {platform:{...current.platform,auto}};}); platform=saved.platform;await chrome.runtime.sendMessage({type:'platform-schedule'});}
  catch(error){report(error);}
  sourceStatus();
};
async function syncPlatform(automatic=false) {
  if(busy)return;
  if(!platform){if(!automatic)openPlatform();return;}
  busy=true;sourceStatus();
  $('platform-result').textContent='正在同步 X 收藏…';
  try {
    const result=await chrome.runtime.sendMessage({type:'platform-sync',automatic});
    if(!result.ok)throw new Error(result.error);
    if(result.entry)$('platform-result').textContent='同步完成 · 新增 '+result.entry.added+' 条，更新 '+result.entry.updated+' 条';
    else $('platform-result').textContent='平台已断开或定时同步已关闭';
  } catch(error){$('platform-result').textContent='同步失败';report(error);}
  finally{busy=false;sourceStatus();}
}
$('sync').onclick = () => syncPlatform();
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
  ['help-open', '帮助', '点击「导入备份」选择 EasyMark JSON 或 JSONL 文件。打开书签可添加标签和笔记，点击「关注」即可加入关注列表。'],
  ['changes-open', '更新日志 · v1.6.1', '统一 EasyMark 标签页标题，连接平台可查看 twitter-cli 最近运行时间。']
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
  try {await writeMany({archiveHandle: null}); archiveHandle = null; archiveDigest = null; sourceStatus();}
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
    await saveIncoming(incoming, null, '导入备份', file.name, true);
  } catch (error) {await recordFailure('导入备份', file.name, error);}
  finally {event.target.value = ''; busy = false; $('sync').disabled = false;}
});
$('backup').addEventListener('click', () => download(`easymark-bookmarks-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify({schema_version: 1, ...snapshot, records: snapshot.records.map(withTranslations), annotations}, null, 2), 'application/json'));
$('export-md').addEventListener('click', () => download(`easymark-bookmarks-${new Date().toISOString().slice(0, 10)}.md`, toMarkdown(results.map(withTranslations), annotations), 'text/markdown'));
document.addEventListener('keydown', event => {
  if (event.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName) && !$('detail').open && !$('settings').open && view !== 'history') {event.preventDefault(); $('search').focus();}
});

chrome.runtime.onMessage.addListener(message=>{
  if(message.type==='cli-run-changed' && $('platform').open)showLastRun().catch(report);
  if(message.type!=='platform-changed')return;
  Promise.all([read('snapshot',snapshot),read('platform',null),read('syncHistory',[])])
    .then(values=>{[snapshot,platform,syncHistory]=values;render();sourceStatus();}).catch(report);
});
async function start() {
  [snapshot, annotations, settings, archiveHandle, syncHistory] = await Promise.all([read('snapshot', snapshot), read('annotations', annotations), read('settings', settings), read('archiveHandle', null), read('syncHistory', [])]);
  platform = await read('platform', null);
  translations = await read('translations', {});
  settings = {auto: settings.auto !== false}; // Retire the old bridge URL/token, preserving existing data.
  await writeMany({settings});
  render(); notice(); sourceStatus();
  if (platform?.auto && !document.hidden) await syncPlatform(true);
  else if (!platform && archiveHandle && settings.auto) await sync(false, '打开时更新');
  setInterval(() => {if(document.hidden || $('settings').open || $('platform').open)return; if(!platform && settings.auto && archiveHandle)sync();}, 300000);
}
start().catch(report);
