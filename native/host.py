"""Chrome Native Messaging bridge for the two read-only EasyMark commands."""
import json
import struct
import subprocess
import sys
from pathlib import Path


def send(message):
    body = json.dumps(message, ensure_ascii=False).encode()
    if len(body) >= 1024 * 1024:
        raise ValueError("单条帖子超出浏览器消息限制")
    sys.stdout.buffer.write(struct.pack("=I", len(body)) + body)
    sys.stdout.buffer.flush()


def run(cli, *args):
    result = subprocess.run([cli, *args, "--json"], capture_output=True, timeout=120)
    if result.returncode:
        raise ValueError("twitter-cli 请求失败，请检查 X 登录、网络或限流后重试。")
    payload = json.loads(result.stdout)
    if not payload.get("ok"):
        raise ValueError("twitter-cli 未能读取 X 数据。")
    return payload["data"]


def handle(cli, request):
    action = request.get("action")
    if action not in ("test", "sync"):
        raise ValueError("不支持的操作")
    user = run(cli, "whoami")["user"]
    account = {"id": str(user.get("id") or ""), "name": user.get("screenName") or user.get("username")}
    if not account["id"] or not account["name"]:
        raise ValueError("未能识别当前 X 账号")
    if action == "sync":
        if account["id"] != request.get("account"):
            raise ValueError("X 账号已切换。请先断开平台，再连接目标账号。")
        anchor = request.get("anchor")
        limit = 100
        while True:
            rows = run(cli, "bookmarks", "--max", str(limit))
            if not isinstance(rows, list):
                raise ValueError("无法识别收藏列表")
            if not anchor or len(rows) < limit or any(str(r["id"]) == anchor for r in rows):
                break
            if limit >= 3200:
                raise ValueError("未在最近 3200 条内找到上次同步位置，请导入完整归档后重新连接。")
            limit *= 2
        for row in rows:
            if not str(row.get("id", "")).isdigit() or not isinstance(row.get("text"), str):
                raise ValueError("无法解析收藏，未更新资料库")
            record = {key: row[key] for key in ("text","author","media","metrics","lang","translation","liked_by_me") if key in row}
            record.update(tweet_id=str(row["id"]), created_at_minute=row.get("createdAtLocal") or row.get("createdAt") or "")
            send({"record": record})
        send({"done": True, "account": account, "anchor": str(rows[0]["id"]) if rows else None})
    else:
        send({"done": True, "account": account})


if __name__ == "__main__":
    try:
        size, = struct.unpack("=I", sys.stdin.buffer.read(4))
        if size > 4096:
            raise ValueError("请求过大")
        cli = json.loads(Path(__file__).with_name("config.json").read_text(encoding="utf-8"))["cli"]
        handle(cli, json.loads(sys.stdin.buffer.read(size)))
    except subprocess.TimeoutExpired:
        send({"error": "twitter-cli 请求超时，请稍后重试。"})
    except ValueError as exc:
        send({"error": str(exc) if type(exc) is ValueError else "twitter-cli 输出格式无效。"})
    except Exception:
        send({"error": "无法调用 twitter-cli，请重新安装 EasyMark 本机连接器。"})
