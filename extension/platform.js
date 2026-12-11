export function callPlatform(message, runtime = chrome.runtime) {
  return new Promise((resolve, reject) => {
    const port = runtime.connectNative('com.easymark.twitter');
    const records = [];
    port.onDisconnect.addListener(() => {
      const reason = runtime.lastError?.message;
      reject(new Error(reason && /not found|forbidden/i.test(reason)
        ? '未找到本机连接器，或扩展 ID 已改变。请按下方说明安装后重试。'
        : 'twitter-cli 连接中断，未写入此次同步结果。'));
    });
    port.onMessage.addListener(packet => {
      if (packet.record) records.push(packet.record);
      else {
        if (packet.done) resolve({...packet, records});
        else reject(new Error(packet.error || '本机连接器返回无效结果。'));
        port.disconnect();
      }
    });
    port.postMessage(message);
  });
}
