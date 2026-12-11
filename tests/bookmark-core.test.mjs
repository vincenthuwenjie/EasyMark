import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeRecord, parseImport, mergeRecords, filterRecords, toMarkdown, safeUrl} from '../extension/core.js';

const row = (id, text, date = '2026-09-29 12:00') => normalizeRecord({tweet_id: id, text, captured_at: date, author: {name: '作者', screenName: 'tester'}});

test('string tweet IDs remain exact; script links and arbitrary media hosts are dropped', () => {
  const result = normalizeRecord({tweet_id: '2101174703843049780', text: '<script>alert(1)</script>', url: 'javascript:alert(1)', media: [{url: 'https://evil.example/x.png'}]});
  assert.equal(result.tweet_id, '2101174703843049780');
  assert.equal(result.url, 'https://x.com/i/status/2101174703843049780');
  assert.equal(result.media.length, 0);
  assert.equal(safeUrl('data:text/html,bad'), '');
});
test('import accepts JSONL containing Unicode line separators', () => {
  const records = [row('1', 'hello\u2028world'), row('2', '中文')];
  assert.equal(parseImport(records.map(JSON.stringify).join('\n')).records.length, 2);
});
test('CLI translation revisions merge into the same bookmark and retain source and annotations', () => {
  const original = row('123', 'Original text');
  const translated = {...original, translation: '中文译文', translation_source: 'X/Grok',
    quote: {id: '456', text: 'Quote', translation: '引用', translation_source: 'X/Grok'}};
  const incoming = parseImport([original, translated].map(JSON.stringify).join('\n'));
  const records = mergeRecords([original], incoming.records);
  assert.equal(records.length, 1);
  assert.equal(records[0].text, 'Original text');
  assert.equal(records[0].translation, '中文译文');
  assert.equal(records[0].translation_source, 'X/Grok');
  assert.equal(records[0].quote.translation, '引用');
  const restored = parseImport(JSON.stringify({records, annotations: {'123': {starred: true, tags: ['AI'], note: 'keep'}}}));
  assert.equal(restored.annotations['123'].starred, true);
  assert.equal(restored.annotations['123'].note, 'keep');
  assert.equal(restored.records[0].translation_source, 'X/Grok');
});
test('invalid import rejects the entire import instead of silently losing records', () => {
  assert.throws(() => parseImport(JSON.stringify(row('1', 'good')) + '\n{bad'), /第 2 行/);
  assert.throws(() => parseImport('{"records":[{"text":"bad"}]}'), /Tweet ID/);
  assert.throws(() => parseImport('{"schema_version":2,"records":[]}'), /版本/);
});
test('merge deduplicates by ID, retains removed source entries, and avoids downgrading newer content', () => {
  const old = [row('1', 'latest'), row('2', 'retained')];
  const merged = mergeRecords(old, [row('1', 'stale', '2026-09-20'), row('3', 'new')]);
  assert.equal(merged.length, 3);
  assert.equal(merged.find(r => r.tweet_id === '1').text, 'latest');
});
test('full text search includes replies, translations, tags and notes; all terms must match', () => {
  const record = row('1', '原文');
  record.top_comments = [{text: 'eSIM reply'}]; record.translation = '翻译';
  const annotations = {'1': {tags: ['旅行'], note: 'giffgaff'}};
  assert.equal(filterRecords([record], annotations, {query: 'ESIM 旅行 翻译 giffgaff'}).length, 1);
  assert.equal(filterRecords([record], annotations, {query: 'eSIM nonexistent'}).length, 0);
});
test('author, capture date, media, tag and X likes filters compose', () => {
  const record = row('1', 'hello'); record.liked_by_me = true; record.media = [{type: 'photo'}];
  const notes = {'1': {tags: ['AI'], starred: true, read: true}};
  assert.equal(filterRecords([record], notes, {author: '@TESTER', from: '2026-09-29', to: '2026-09-29', type: 'photo', tag: 'AI', view: 'likes'}).length, 1);
  for (const filters of [{type: 'video'}, {from: '2026-09-30'}, {to: '2026-09-28'}, {tag: 'missing'}, {author: 'missing'}]) assert.equal(filterRecords([record], notes, filters).length, 0);
});
test('missing capture date is excluded by date range; sorting respects direction', () => {
  const records = [row('1', 'unknown', ''), row('2', 'old', '2026-08-01'), row('3', 'new')];
  assert.deepEqual(filterRecords(records, {}, {from: '2026-08-01', sort: 'oldest'}).map(r => r.tweet_id), ['2','3']);
  assert.deepEqual(filterRecords(records, {}, {sort: 'newest'}).map(r => r.tweet_id), ['3','2','1']);
});
test('JSON backup roundtrip preserves all annotations and omits unrelated invalid keys', () => {
  const payload = {schema_version: 1, records: [row('1', 'test')], annotations: {'1': {tags: ['AI', 'AI'], note: '笔记', read: true, starred: true}, '__proto__': {note: 'bad'}}};
  const result = parseImport(JSON.stringify(payload));
  assert.deepEqual(result.annotations['1'], {tags: ['AI'], note: '笔记', read: true, starred: true});
  assert.deepEqual(Object.keys(result.annotations), ['1']);
  assert.deepEqual(filterRecords(result.records, result.annotations, {view: 'starred'}).map(r => r.tweet_id), ['1']);
});
test('Markdown export includes source, quotation, replies, notes, and safe code fences', () => {
  const record = row('1', 'hello\n```\n## untrusted heading');
  record.quote = {text: 'quoted'}; record.top_comments = [{text: 'reply', author: {screenName: 'reply'}}];
  const output = toMarkdown([record], {'1': {note: 'my note', tags: ['AI']}});
  for (const fragment of ['````text', '来源:', 'quoted', 'reply', 'my note', 'AI']) assert.ok(output.includes(fragment));
});

test('X likes require explicit user-like state, never local stars or aggregate likes', () => {
  const unknown = normalizeRecord({tweet_id:'1',text:'popular',metrics:{likes:9999}});
  const liked = normalizeRecord({tweet_id:'2',text:'liked',liked_by_me:true});
  const notes = {'1':{starred:true}};
  assert.deepEqual(filterRecords([unknown,liked],notes,{view:'likes'}).map(r=>r.tweet_id),['2']);
  assert.deepEqual(filterRecords([unknown,liked],notes,{view:'starred'}).map(r=>r.tweet_id),['1']);
  assert.equal(filterRecords([unknown,liked],{'1':{starred:false}},{view:'starred'}).length,0);
  assert.equal(parseImport(JSON.stringify({records:[liked]})).records[0].liked_by_me,true);
});

test('partial archives preserve omitted metadata, accept explicit clears, and only enrich matching older text', () => {
  const parse = fields => parseImport(JSON.stringify({tweet_id:'1', text:'post', ...fields})).records;
  const rich = parse({captured_at:'2026-12-01', liked_by_me:true, author:{name:'Author'}, metrics:{likes:7}});
  const [merged] = mergeRecords(rich, parse({captured_at:'2026-12-02', liked_by_me:false}));
  assert.equal(merged.author.name, 'Author');
  assert.deepEqual(merged.metrics, {likes:7});
  assert.equal(merged.liked_by_me, false);
  assert.equal(mergeRecords([merged], parse({translation:'译文'}))[0].translation, '译文');
  assert.equal(mergeRecords([merged], parse({text:'old',translation:'旧译'}))[0].translation, '');
});
