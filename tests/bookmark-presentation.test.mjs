import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeRecord, parseImport, mergeRecords, filterRecords, categoryFor} from '../extension/core.js';
import {needsTranslation, translateToChinese, createTranslationQueue, checkTranslationManifest} from '../extension/translation.js';
const row = (id, text, extra = {}) => normalizeRecord({tweet_id: id, text, ...extra});
const tick = () => new Promise(resolve => setImmediate(resolve));





test('four content categories distinguish market intent, AI, practical guides and other; overrides survive backup', () => {
  const records = [row('1','Claude agent inference optimization'), row('2','OpenAI funding and market cap'), row('3','如何安装配置家庭路由器'), row('4','今天天气真好')];
  assert.deepEqual(records.map(r => categoryFor(r)), ['AI技术','市场信息','实用技能','其他']);
  const notes = {'1':{category:'实用技能',starred:true,note:'preserve'}};
  const restored = parseImport(JSON.stringify({records, annotations:notes}));
  assert.equal(restored.annotations['1'].category, '实用技能');
  assert.deepEqual(filterRecords(restored.records,restored.annotations,{type:'实用技能',view:'starred'}).map(r=>r.tweet_id),['1']);
  assert.equal(categoryFor(records[0],{category:'invalid'}),'AI技术');
});

test('Chinese, symbols and URLs need no translation; English, Japanese and other languages do', () => {
  assert.equal(needsTranslation('今天学习使用 Claude API'),false);
  assert.equal(needsTranslation('https://example.com @someone 🚀','zxx'),false);
  assert.equal(needsTranslation('The next stage of AI','en'),true);
  assert.equal(needsTranslation('人工知能の未来','ja'),true);
  assert.equal(needsTranslation('Bonjour le monde','fr'),true);
  assert.equal(needsTranslation('中文原文','zh-CN'),false);
});

test('translation preserves every chunk of a long post and sends no cookies; failed/empty responses reject', async () => {
  const text = 'Long text.\n'.repeat(200);
  let collected = '';
  const translated = await translateToChinese(text, async (url, options) => {
    const parsed = new URL(url);
    assert.equal(parsed.origin, 'https://translate.googleapis.com');
    assert.equal(parsed.searchParams.get('sl'),'auto');
    assert.equal(options.credentials,'omit');
    collected += parsed.searchParams.get('q');
    return {ok:true,json:async()=>[[['中文']]]};
  });
  assert.equal(collected,text);
  assert.ok(translated.startsWith('中文'));
  await assert.rejects(translateToChinese('hello',async()=>({ok:false,status:429})),/429/);
  await assert.rejects(translateToChinese('hello',async()=>({ok:true,json:async()=>[]})),/未返回译文/);
});

test('queue deduplicates text, persists before success and pauses on failure until retry', async () => {
  const cache = {'already cached':'缓存'};
  const calls = [];
  let fail = true;
  const q = createTranslationQueue({cache, pause:async()=>{}, translate:async text=>{calls.push(text);if(fail)throw Error('offline');return '译文';}, persist:async(text,value)=>{assert.equal(Object.hasOwn(cache,text),false);assert.equal(value,'译文');}});
  q.enqueue('already cached','en'); q.enqueue('already archived','en','归档');
  q.enqueue('translate this','en'); q.enqueue('translate this','en');
  await tick();
  assert.equal(q.status().error,'offline'); assert.equal(q.status().pending,1);
  assert.equal(cache['translate this'],undefined);
  fail=false; q.retry(); await tick();
  assert.deepEqual(calls,['translate this','translate this']);
  assert.equal(cache['translate this'],'译文'); assert.equal(q.status().pending,0);
  const reload = createTranslationQueue({cache,translate:async()=>{throw Error('must not translate');},persist:async()=>{}});
  reload.enqueue('translate this','en'); await tick(); assert.equal(reload.status().pending,0);
});

test('translation is not marked cached when persistence fails', async () => {
  const cache = {};
  const q = createTranslationQueue({cache,translate:async()=>'译文',persist:async()=>{throw Error('disk full');}});
  q.enqueue('hello world','en'); await tick();
  assert.equal(cache['hello world'],undefined);
  assert.match(q.status().error,/disk full/);
  assert.equal(q.status().pending,1);
});

test('a later fetch failure leaves successful and archived translations readable; retry only processes the remaining text', async () => {
  const cache = {'previously translated': '已有缓存'};
  const calls = [];
  let offline = true;
  const q = createTranslationQueue({cache, pause: async () => {}, persist: async () => {},
    translate: async text => {calls.push(text); if (text === 'second post' && offline) throw new TypeError('Failed to fetch'); return '新译文';}});
  q.enqueue('previously translated', 'en');
  q.enqueue('archived post', 'en', '归档译文');
  q.enqueue('first post', 'en'); q.enqueue('second post', 'en'); q.enqueue('third post', 'en');
  await tick();
  assert.match(q.status().error, /未能连接 Google/);
  assert.equal(q.status().pending, 1);
  assert.equal(q.status().failed, 1);
  assert.equal(q.status().completed, 2);
  assert.equal(cache['previously translated'], '已有缓存');
  assert.equal(cache['first post'], '新译文');
  offline = false; q.retry(); await tick();
  assert.deepEqual(calls, ['first post', 'second post', 'third post', 'second post']);
  assert.equal(q.status().pending, 0);
  assert.equal(q.status().error, '');
});


test('retry immediately reports running, ignores duplicate clicks, and exposes a repeated failure', async () => {
  let rejectRequest, calls = 0;
  const states = [];
  let q;
  q = createTranslationQueue({cache:{}, persist:async()=>{}, translate:()=>{calls++;return new Promise((resolve,reject)=>{rejectRequest=reject;});}, onChange:()=>states.push(q.status())});
  q.enqueue('hello world','en'); await tick();
  rejectRequest(new TypeError('Failed to fetch')); await tick();
  q.retry();
  assert.equal(q.status().running,true);
  assert.equal(q.status().retrying,true);
  q.retry(); assert.equal(calls,2);
  rejectRequest(new TypeError('Failed to fetch')); await tick();
  assert.equal(q.status().running,false);
  assert.match(q.status().error,/未能连接 Google/);
  assert.ok(states.some(state=>state.running&&state.retrying));
});

test('continuous connection failures pause after three texts without draining thousands of pending texts', async () => {
  let calls=0;
  const q=createTranslationQueue({cache:{},persist:async()=>{},pause:async()=>{},translate:async()=>{calls++;throw new TypeError('Failed to fetch');}});
  for(let i=0;i<4852;i++)q.enqueue('pending text '+i,'en');
  await tick();
  assert.equal(calls,3);
  assert.equal(q.status().pending,4852);
  assert.equal(q.status().failed,3);
  assert.equal(q.status().running,false);
});

test('old loaded manifest gives an actionable error; rate limits stop without hammering more posts', async () => {
  assert.throws(()=>checkTranslationManifest({host_permissions:[],content_security_policy:{extension_pages:"connect-src 'none'"}}),/chrome:\/\/extensions/);
  checkTranslationManifest({host_permissions:['https://translate.googleapis.com/*'],content_security_policy:{extension_pages:'connect-src https://translate.googleapis.com;'}});
  let calls=0;
  const q=createTranslationQueue({cache:{},persist:async()=>{},pause:async()=>{},translate:text=>translateToChinese(text,async()=>{calls++;return {ok:false,status:429};})});
  q.enqueue('first post','en'); q.enqueue('second post','en'); await tick();
  assert.equal(calls,1); assert.equal(q.status().pending,2);
  assert.match(q.status().error,/429/);
});
