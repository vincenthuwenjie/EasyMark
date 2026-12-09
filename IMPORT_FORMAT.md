# EasyMark 导入协议 v1

任何能提供 X 帖子数据的工具都可以生成这个文件。采集由工具完成，EasyMark 从用户选定的本地文件读取记录。对接只需写文件，无需注册服务或安装 twitter-cli。

## 最小 JSON 文件

将以下结构保存为 UTF-8 编码的 `bookmarks.json`，在 EasyMark 点击「导入备份」。示例的 ID 和正文用于演示，请换成实际帖子的数据。

```json
{
  "schema_version": 1,
  "records": [
    {"tweet_id": "1234567890123456789", "text": "第一条帖子的原文"}
  ]
}
```

每条记录只需两个字段。把 `tweet_id` 写成带引号的十进制数字字符串，可以从原帖链接的 `/status/` 后取出它。大整数写成 JSON 数值可能损失精度。`text` 填原帖正文，翻译可另放在 `translation`。

| 可选字段 | 用途 |
| --- | --- |
| `author.name`、`author.screenName` | 作者显示名和用户名 |
| `url` | 原帖 HTTPS 链接，省略时按 ID 生成 |
| `captured_at` | 采集时间。建议同一数据源统一时区和格式，例如 `2026-12-09 10:30` |
| `translation`、`translation_source` | 译文和译文来源 |
| `liked_by_me` | 布尔值。只有确认当前用户点过赞时才填 `true` |

## 持续更新

也可以输出 UTF-8 的 `bookmarks.jsonl`，每行一个帖子对象。正文里的换行用 JSON 转义。

```jsonl
{"tweet_id":"1234567890123456789","text":"第一条帖子的原文"}
{"tweet_id":"1234567890123456790","text":"第二条帖子的原文","author":{"name":"示例作者","screenName":"example"}}
```

在 EasyMark 点「连接更新文件」选择该 JSONL 或 JSON 文件。你的工具负责更新同一个文件。开启自动更新后，书签页可见时会定期重读。相同 ID 只保留一条，扩展按字符串比较采集时间，时间相同或较新的输入记录可替换旧记录。因此更新时应写出该帖完整记录。文件中缺少某个旧 ID，不会删除已导入的书签。

## 交给 Grok 或其他助手转换

如果你已经有帖子原文和链接，可以连同下面的要求一起交给助手。助手能读取哪些帖子，取决于你提供的材料和它实际具备的访问权限。

> 请把我提供的帖子转为 EasyMark 可导入的 JSON。顶层使用 {"schema_version":1,"records":[]}。每条记录保留原文 text，从原帖链接 /status/ 后提取数字作为 tweet_id，用字符串保存。有作者或译文时可另填 author 或 translation。缺少可验证 ID 或正文的帖子请跳过，不要猜测。只输出 JSON 文件内容。
