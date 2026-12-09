# EasyMark

EasyMark 是一个本地收藏管理 Chrome 扩展。首个功能 XMark 可以搜索 X 收藏、关注书签、筛选作者和日期、添加标签与笔记，以及导出 Markdown 或 JSON 备份。

## 安装

从 Releases 下载 EasyMark ZIP 并解压，或克隆本仓库。在 Chrome 的 `chrome://extensions` 开启开发者模式，点击「加载已解压的扩展程序」，选择包含 manifest.json 的目录（源码中为 extension）。点击 EasyMark 工具栏图标打开 XMark。

## 首次使用：从自己的 X 账号导入收藏

首次打开 EasyMark 时，书签库为空。按手头的数据选择入口：

| 你手头有什么 | 怎么开始 |
| --- | --- |
| EasyMark 或旧版 XMark 的备份 | 点「导入备份」恢复收藏、笔记和标签。 |
| 自己的脚本、导出服务或已经交给 Grok 整理的帖子 | 让工具按 [EasyMark 导入协议 v1](IMPORT_FORMAT.md) 输出 JSON 或 JSONL，直接导入。协议里有示例和可复制给 AI 的提示词。 |
| 收藏还在 X 账号里，想用现成的采集工具 | 按下方步骤使用第三方 `twitter-cli` 获取并转换收藏。 |

## 可选采集方案：twitter-cli

### 前置依赖

- **Chrome** 运行 EasyMark，导入后的数据保存在当前浏览器的 IndexedDB。
- **[twitter-cli](https://github.com/jackwener/twitter-cli)** 是由 `jackwener` 维护的第三方命令行工具，安装后的命令名是 `twitter`。它通过本机浏览器中你自己的 X 登录状态读取书签。选择这条采集路线时需要单独安装它。
- 以下示例使用 **[uv](https://docs.astral.sh/uv/getting-started/installation/)** 安装 CLI 并运行转换代码。请先安装 uv，然后在本机浏览器登录你要导出的 X 账号。

### 1. 安装采集工具

```sh
uv tool install twitter-cli
```

如果终端找不到 `twitter`，运行 `uv tool update-shell` 后重新打开终端。登录识别问题请参照 [twitter-cli 项目文档](https://github.com/jackwener/twitter-cli)。

### 2. 导出并转换最近 100 条书签

在一个方便找到的本地文件夹里，将下面的代码保存为 `export_bookmarks.py`。它调用 `twitter bookmarks --json --max 100`，从返回结果中取出帖子列表，将帖子 ID 转为 EasyMark 使用的 `tweet_id`。运行成功后，会在脚本旁边生成 `easymark-bookmarks.json`。

```python
import json
import subprocess
from pathlib import Path

result = subprocess.run(
    ["twitter", "bookmarks", "--json", "--max", "100"],
    check=True, stdout=subprocess.PIPE, encoding="utf-8",
)
payload = json.loads(result.stdout)
if not payload.get("ok") or not isinstance(payload.get("data"), list):
    raise SystemExit("读取 X 书签失败，请检查账号登录状态及 twitter-cli 版本。")

records = []
for post in payload["data"]:
    tweet_id = str(post["id"])
    if not tweet_id.isdigit() or not isinstance(post.get("text"), str):
        raise SystemExit("遇到无法识别的书签，未写入文件。")
    records.append({**post, "tweet_id": tweet_id})

output = Path(__file__).with_name("easymark-bookmarks.json")
output.write_text(json.dumps({"records": records}, ensure_ascii=False), encoding="utf-8")
print(f"已导出 {len(records)} 条书签到 {output.resolve()}")
```

在该文件夹打开终端，运行：

```sh
uv run --python 3 python export_bookmarks.py
```

### 3. 在 EasyMark 里选择文件

- **导入备份**：选择刚生成的 `easymark-bookmarks.json`，本次导出的书签会出现在列表里。
- **连接更新文件**：如果想持续更新，选择同一个文件并允许读取。以后有新书签时重新运行导出脚本；开启自动更新后，EasyMark 会在书签页可见时定期重读文件，按帖子 ID 合并。已导入的历史书签会保留。此示例每次最多读取最近 100 条。
- **备份 JSON**：导出当前 EasyMark 资料库，包括你在扩展里添加的笔记、标签和关注标记，适合换电脑时使用。

已有其他工具生成的 JSONL 归档也可以直接导入或连接。每行至少包含数字字符串 `tweet_id` 和字符串 `text`，例如 `{"tweet_id":"123","text":"一个开源工具的使用笔记"}`。

## 开发

运行 `npm test` 验证解析、筛选、文件读取和合并。扩展使用 Manifest V3，无需构建。
