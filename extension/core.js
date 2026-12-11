export function safeUrl(value, hosts) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && (!hosts || hosts.includes(url.hostname)) ? url.href : '';
  } catch { return ''; }
}

export const CATEGORIES = ['AI技术', '市场信息', '实用技能', '其他'];

export function categoryFor(row, meta = {}) {
  if (CATEGORIES.includes(meta.category)) return meta.category;
  if (CATEGORIES.includes(row.category)) return row.category;
  const text = `${row.text} ${row.translation || ''}`;
  // Market intent takes priority over company/model names in financial posts.
  if (/股票|股价|财报|市值|估值|期权|美股|港股|宏观|利率|通胀|央行|美联储|融资|投资|行情|经济|\$[A-Z]{1,6}\b|\b(stock|stocks|earnings|valuation|investing|inflation|interest rates|fed|bullish|bearish|market cap|funding|bitcoin|crypto)\b/i.test(text)) return '市场信息';
  if (/人工智能|大模型|语言模型|智能体|机器学习|深度学习|模型训练|推理|微调|提示词|神经网络|\b(ai|llms?|agents?|gpt[\w.-]*|claude|gemini|codex|openai|anthropic|deepseek|qwen|rag|transformers?|fine.?tuning|inference|pytorch|cuda)\b/i.test(text)) return 'AI技术';
  if (/教程|攻略|技巧|指南|步骤|如何|方法|工具|效率|自动化|开源|编程|安装|配置|实用|工作流|\b(how to|tutorial|guide|tips|workflow|productivity|tool|tools|setup|install|github|open.source)\b/i.test(text)) return '实用技能';
  return '其他';
}

const providedFields = new WeakMap();

export function normalizeRecord(row) {
  const id = String(row?.tweet_id || '');
  if (!/^\d+$/.test(id) || typeof row.text !== 'string') throw new Error('记录缺少有效 Tweet ID 或正文');
  const author = row.author && typeof row.author === 'object' ? row.author : {};
  const raw = row.raw || {};
  const record = {
    tweet_id: id, text: row.text, liked_by_me: row.liked_by_me === true,
    author: {name: String(author.name || ''), screenName: String(author.screenName || ''),
      profileImageUrl: safeUrl(author.profileImageUrl || raw.author?.profileImageUrl, ['pbs.twimg.com'])},
    category: CATEGORIES.includes(row.category) ? row.category : '',
    url: safeUrl(row.url, ['x.com', 'twitter.com']) || `https://x.com/i/status/${id}`,
    captured_at: String(row.captured_at || ''), created_at_minute: String(row.created_at_minute || ''),
    quote: row.quote && typeof row.quote.text === 'string' ? row.quote : null,
    top_comments: Array.isArray(row.top_comments) ? row.top_comments.filter(c => c && typeof c.text === 'string') : [],
    metrics: row.metrics && typeof row.metrics === 'object' ? row.metrics : {},
    media: (Array.isArray(row.media || raw.media) ? (row.media || raw.media) : []).filter(m => m && safeUrl(m.url, ['pbs.twimg.com', 'video.twimg.com'])),
    lang: String(row.lang || raw.lang || ''), translation: String(row.translation || ''),
    translation_source: String(row.translation_source || ''), source: String(row.source || '导入的本地归档'),
  };
  const provided = new Set(Object.keys(row));
  for (const key of ['media', 'lang']) if (Object.hasOwn(raw, key)) provided.add(key);
  providedFields.set(record, provided);
  return record;
}

export function parseImport(text, sourceName = '') {
  let payload;
  try { payload = JSON.parse(text); }
  catch {
    payload = text.split(/\r?\n/).filter(l => l.trim()).map((line, index) => {
      try { return JSON.parse(line); } catch { throw new Error(`JSONL 第 ${index + 1} 行无法解析；未更改收藏库`); }
    });
  }
  const rows = Array.isArray(payload) ? payload : payload?.records || (payload?.tweet_id ? [payload] : undefined);
  if (!Array.isArray(rows)) throw new Error('请选择 EasyMark JSON 备份或 bookmark_archive.jsonl');
  if (payload.schema_version && payload.schema_version !== 1) throw new Error('不支持此备份版本');
  const records = rows.map(row => normalizeRecord({...row, source: row?.source || sourceName}));
  const annotations = {};
  for (const [id, note] of Object.entries(payload.annotations || {})) {
    if (!/^\d+$/.test(id) || !note || typeof note !== 'object') continue;
    annotations[id] = {starred: note.starred === true, read: note.read === true,
      tags: cleanTags(Array.isArray(note.tags) ? note.tags.join(',') : ''), note: String(note.note || '')};
    if (CATEGORIES.includes(note.category)) annotations[id].category = note.category;
  }
  return {records, annotations, warnings: Array.isArray(payload.warnings) ? payload.warnings.map(String) : [],
    sources: Array.isArray(payload.sources) ? payload.sources.map(String) : (sourceName ? [sourceName] : []), stats: payload.stats || {}};
}

export function mergeRecords(existing, incoming) {
  const result = new Map(existing.map(row => [row.tweet_id, row]));
  for (const row of incoming) {
    const old = result.get(row.tweet_id);
    if (!old) {result.set(row.tweet_id, row); continue;}
    if (row.captured_at < old.captured_at) {
      // An undated translation patch can enrich identical text without replacing newer facts.
      if (row.text === old.text && !old.translation && row.translation)
        result.set(row.tweet_id, {...old, translation: row.translation, translation_source: row.translation_source});
      continue;
    }
    const next = {...row};
    const provided = providedFields.get(row);
    if (provided) {
      for (const key of Object.keys(old)) {
        if (!provided.has(key)) next[key] = old[key];
      }
    }
    next.author = {...next.author, profileImageUrl: next.author?.profileImageUrl || old.author?.profileImageUrl || ''};
    next.translation = row.translation || (row.text === old.text ? old.translation : '') || '';
    next.translation_source = row.translation ? row.translation_source : (row.text === old.text ? old.translation_source : '') || '';
    result.set(row.tweet_id, next);
  }
  return [...result.values()];
}

export function cleanTags(text) {
  return [...new Set(text.split(/[,，\n]/).map(t => t.trim()).filter(Boolean))];
}

export function filterRecords(records, annotations, filters) {
  const terms = (filters.query || '').toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const author = (filters.author || '').toLocaleLowerCase().replace(/^@/, '');
  const filtered = records.filter(row => {
    const meta = annotations[row.tweet_id] || {};
    if (filters.view === 'starred' && meta.starred !== true) return false;
    if (filters.view === 'likes' && row.liked_by_me !== true) return false;
    if (CATEGORIES.includes(filters.type) && categoryFor(row, meta) !== filters.type) return false;
    if (filters.tag && !(meta.tags || []).includes(filters.tag)) return false;
    if (author && !`${row.author.name} ${row.author.screenName}`.toLocaleLowerCase().includes(author)) return false;
    const date = row.captured_at.slice(0, 10);
    if (filters.from && (!date || date < filters.from)) return false;
    if (filters.to && (!date || date > filters.to)) return false;
    if (filters.type === 'photo' && !row.media?.some(m => m.type === 'photo')) return false;
    if (filters.type === 'video' && !row.media?.some(m => ['video', 'animated_gif'].includes(m.type))) return false;
    if (filters.type === 'quote' && !row.quote) return false;
    if (filters.type === 'text' && row.media?.length) return false;
    if (terms.length) {
      const haystack = [row.text, row.translation, row.author.name, row.author.screenName, row.tweet_id,
        row.quote?.text, ...row.top_comments.map(c => c.text), meta.note, ...(meta.tags || [])].join(' ').toLocaleLowerCase();
      if (!terms.every(term => haystack.includes(term))) return false;
    }
    return true;
  });
  const direction = filters.sort === 'oldest' ? 1 : -1;
  return filtered.sort((a, b) => direction * (a.captured_at.localeCompare(b.captured_at) || a.tweet_id.localeCompare(b.tweet_id)));
}

function fence(text) {
  const runs = text.match(/`+/g) || [];
  const delimiter = '`'.repeat(Math.max(3, ...runs.map(s => s.length + 1)));
  return `${delimiter}text\n${text}\n${delimiter}`;
}

export function toMarkdown(records, annotations) {
  return '# X Mark 收藏\n\n' + records.map(row => {
    const meta = annotations[row.tweet_id] || {};
    const lines = [`## ${row.author.name} (@${row.author.screenName})`, '', `- Tweet ID: ${row.tweet_id}`,
      `- 原文: ${row.url}`, `- 发布时间: ${row.created_at_minute || '未知'}`, `- 采集时间: ${row.captured_at || '未知'}`,
      `- 来源: ${row.source}`, `- 分类: ${categoryFor(row, meta)}`, `- 标签: ${(meta.tags || []).join('、') || '无'}`, '', fence(row.text)];
    if (row.translation) lines.push('', '中文翻译（已有归档）', '', fence(row.translation));
    if (row.quote) lines.push('', '### 引用', '', fence(row.quote.text));
    if (row.top_comments.length) lines.push('', '### 已归档回复', '', ...row.top_comments.map(c => `@${c.author?.screenName || '未知'}\n\n${fence(c.text)}\n`));
    if (row.media?.length) lines.push('', '### 媒体链接', '', ...row.media.map(m => safeUrl(m.url, ['pbs.twimg.com', 'video.twimg.com'])).filter(Boolean));
    if (meta.note) lines.push('', '### 我的笔记', '', fence(meta.note));
    return lines.join('\n');
  }).join('\n\n---\n\n') + '\n';
}
