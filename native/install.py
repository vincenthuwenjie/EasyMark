"""Install the per-user Chrome host for the supplied extension ID."""
import argparse
import json
import os
import re
import shlex
import shutil
import sys
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument("extension_id")
parser.add_argument("--twitter", default=shutil.which("twitter"))
args = parser.parse_args()
if not re.fullmatch("[a-p]{32}", args.extension_id):
    parser.error("请输入 chrome://extensions 中的 EasyMark 扩展 ID")
if not args.twitter or not Path(args.twitter).is_file():
    parser.error("请先安装 twitter-cli，或用 --twitter 指定 twitter 可执行文件")
home = Path.home()
win = os.name == "nt"
if win:
    base = Path(os.environ["LOCALAPPDATA"]) / "EasyMark"
    manifests = base
elif sys.platform == "darwin":
    base = home / "Library/Application Support/EasyMark"
    manifests = home / "Library/Application Support/Google/Chrome/NativeMessagingHosts"
else:
    base = home / ".local/share/EasyMark"
    manifests = home / ".config/google-chrome/NativeMessagingHosts"
for folder in (base, manifests):
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
script = base / "host.py"
shutil.copyfile(Path(__file__).with_name("host.py"), script)
(base / "config.json").write_text(json.dumps({"cli": str(Path(args.twitter).absolute())}), encoding="utf-8")
launcher = base / ("launch.cmd" if win else "launch")
if win:
    launcher.write_text('@echo off\r\n"{}" -u "{}"\r\n'.format(sys.executable, script),encoding="mbcs")
else:
    launcher.write_text("#!/bin/sh\nexec "+shlex.quote(sys.executable)+" -u "+shlex.quote(str(script))+"\n")
    launcher.chmod(0o700)
name = "com.easymark.twitter"
manifest = manifests / (name+".json")
manifest.write_text(json.dumps({"name": name,"description": "EasyMark twitter-cli connector",
    "type":"stdio","path":str(launcher),"allowed_origins":["chrome-extension://"+args.extension_id+"/"]}),encoding="utf-8")
if win:
    import winreg
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, r"Software\Google\Chrome\NativeMessagingHosts" + "\\" + name) as key:
        winreg.SetValueEx(key, "", 0, winreg.REG_SZ, str(manifest))
print("EasyMark 本机连接器已安装。请在扩展中测试连接。")
