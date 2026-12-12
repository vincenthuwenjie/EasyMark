import {callPlatform} from './platform.js';
import {normalizeRecord,mergeRecords} from './core.js';
import {read,update} from './store.js';
import {syncEntry,prependHistory} from './sync-history.js';

chrome.action.onClicked.addListener(() => chrome.tabs.create({url:chrome.runtime.getURL('library.html#/bookmarks')}));
const alarm='easymark-twitter-sync';
async function schedule(){
  const platform=await read('platform',null);
  if(!platform?.auto)await chrome.alarms.clear(alarm);
  else if(!await chrome.alarms.get(alarm))await chrome.alarms.create(alarm,{periodInMinutes:5});
}
let running;
function sync(automatic){
  if(!running)running=pull(automatic).finally(()=>{running=null;});
  return running;
}
async function pull(automatic){
  const source=await read('platform',null);
  if(!source || (automatic && !source.auto))return {};
  const action=automatic?'平台定时同步':'平台手动同步';
  try{
    const batch=await callPlatform({action:'sync',account:source.id,anchor:source.anchor}, action);
    const result=await update(['snapshot','platform','syncHistory'],({snapshot={records:[]},platform,syncHistory=[]})=>{
      if(platform?.id!==source.id || (automatic && !platform.auto))return {};
      const before=snapshot.records, existing=new Map(before.map(row=>[row.tweet_id,row]));
      const time=new Date().toISOString();
      const incoming=batch.records.map(row=>normalizeRecord({...row,source:'twitter-cli',captured_at:existing.get(row.tweet_id)?.captured_at || time}));
      const records=mergeRecords(before,incoming);
      const entry=syncEntry({action,source:'twitter-cli',before,incoming,after:records});
      return {snapshot:{...snapshot,records,synced_at:time},syncHistory:prependHistory(syncHistory,entry),platform:{...platform,anchor:batch.anchor}};
    });
    return {entry:result.syncHistory?.[0]};
  }catch(error){
    await update(['platform','syncHistory','snapshot'],({platform,syncHistory=[],snapshot={records:[]}})=>
      platform?.id===source.id?{syncHistory:prependHistory(syncHistory,syncEntry({action,source:'twitter-cli',before:snapshot.records,error:error.message}))}:{});
    throw error;
  }finally{chrome.runtime.sendMessage({type:'platform-changed'}).catch(()=>{});}
}
chrome.runtime.onStartup.addListener(()=>schedule());
chrome.runtime.onInstalled.addListener(()=>schedule());
chrome.alarms.onAlarm.addListener(event=>{if(event.name===alarm)sync(true).catch(()=>{});});
chrome.runtime.onMessage.addListener((message,sender,reply)=>{
  if(sender.id!==chrome.runtime.id)return;
  let job;
  if(message.type==='platform-schedule')job=schedule();
  else if(message.type==='platform-sync')job=sync(message.automatic===true);
  else return;
  job.then(value=>reply({ok:true,...value}),error=>reply({error:error.message}));
  return true;
});
