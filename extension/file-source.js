import {parseImport} from './core.js';

// Remember the selected file, not a server URL or a copy of its old contents.
// Auto-refresh must never open a permission prompt without a user gesture.
export async function readArchive(handle, interactive = false) {
  let permission = await handle.queryPermission({mode: 'read'});
  if (permission !== 'granted' && interactive) permission = await handle.requestPermission({mode: 'read'});
  if (permission !== 'granted') throw new Error('请点击「更新收藏」重新允许读取归档文件。离线收藏仍可使用。');
  let file;
  try { file = await handle.getFile(); }
  catch (error) {
    if (error.name === 'NotFoundError') throw new Error('归档文件已移动或删除，请在「归档设置」中重新选择文件。');
    throw error;
  }
  return parseImport(await file.text(), file.name);
}
