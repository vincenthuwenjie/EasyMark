# EasyMark

EasyMark 是一个本地收藏管理 Chrome 扩展。可以搜索 X 收藏、关注书签、筛选作者和日期、添加标签与笔记，以及导出 Markdown 或 JSON 备份。

## 安装

从 Releases 下载 EasyMark ZIP 并解压，或克隆本仓库。在 Chrome 的 `chrome://extensions` 开启开发者模式，点击「加载已解压的扩展程序」，选择包含 manifest.json 的目录（源码中为 extension）。点击 EasyMark 工具栏图标打开 EasyMark 收藏库。

## 首次使用：从自己的 X 账号导入收藏

点击「连接平台」→「测试连接」。默认平台为 X，EasyMark 通过本机 twitter-cli 读取当前账号，无需选择更新文件。首次使用 Chrome 需要安装一次本机连接器：

1. 安装 Python 3 与 twitter-cli（例如 `uv tool install twitter-cli`），在本机浏览器登录 X。运行 `twitter whoami --json` 可以验证 CLI 自身的登录状态。
2. 下载完整 EasyMark 源码，或解压含 `native/` 的安装包。在「连接平台 → 首次安装本机连接器」复制命令，在包含 `native/` 的目录执行。命令自带当前扩展 ID，会自动定位 PATH 内的 `twitter`；也可传入 `--twitter` 加可执行文件完整路径。Windows 使用 `py -3`，macOS/Linux 使用 `python3`。
3. 点「测试连接」，核对显示的 X 账号。点「同步到最新」从 X 读取并合并。首次取最近 100 条，以后会向前翻到上次的位置；一次最多检查 3200 条。X 上取消收藏不会删除本地资料。
4. 需要自动更新时，在「连接平台」勾选定时同步。Chrome 运行期间每 5 分钟检查一次，关闭资料库页面也可运行；系统休眠期间不保证按点执行。可在「同步记录」查看结果。

连接器使用 Chrome Native Messaging。Chrome 只允许登记的扩展 ID 调用本机的身份查询和收藏读取。扩展 ID 或 CLI 安装位置改变时重新运行安装命令。

「连接平台」显示本机 EasyMark 最近一次收到 twitter-cli 连接器结果的时间、操作和成败。该记录保存在当前浏览器中，范围包括测试连接、手动同步和定时同步。

## 可选：导入备份或连接归档文件

旧版备份与按 [EasyMark 导入协议](IMPORT_FORMAT.md) 输出的 JSON/JSONL 仍可导入。使用自有归档流程时可在归档设置中连接文件；已连接 twitter-cli 时，自动同步优先使用平台。以下为手动导出流程。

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
