# EasyMark

EasyMark 是一个本地收藏管理 Chrome 扩展。首个功能 XMark 可以搜索 X 收藏、关注书签、筛选作者和日期、添加标签与笔记，以及导出 Markdown 或 JSON 备份。

## 安装

从 Releases 下载 EasyMark ZIP 并解压，或克隆本仓库。在 Chrome 的 `chrome://extensions` 开启开发者模式，点击「加载已解压的扩展程序」，选择包含 manifest.json 的目录（源码中为 extension）。点击 EasyMark 工具栏图标打开 XMark。

## 导入收藏

点击「导入备份」，选择EasyMark 或旧版 X Mark 的 JSON 备份。迁移旧扩展时，先在旧扩展点击「备份 JSON」，再到 EasyMark 导入，可带入原有笔记和标签。首次安装的资料库为空。

也可以连接已保存的 JSONL 归档，每行包含一条记录，例如：

```json
{"tweet_id":"123","text":"一个开源工具的使用笔记"}
```

连接后，收藏页打开时可自动读取新增条目。XMark 负责整理已导入的内容。数据保存在当前浏览器扩展的 IndexedDB 中。

## 开发

运行 `npm test` 验证解析、筛选、文件读取和合并。扩展使用 Manifest V3，无需构建。
