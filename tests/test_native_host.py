import importlib.util
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("easymark_host", Path(__file__).resolve().parents[1] / "native/host.py")
host = importlib.util.module_from_spec(spec)
spec.loader.exec_module(host)


class NativeTests(unittest.TestCase):
    def pull(self, anchor=None, account="1"):
        calls, packets = [], []
        def run(cli, cmd, *args):
            if cmd == "whoami":
                return {"user": {"id": "1", "screenName": "example"}}
            limit = int(args[-1])
            calls.append(limit)
            return [{"id": str(i), "text": "example"} for i in range(240, 240-min(limit, 240), -1)]
        with patch.object(host, "run", run), patch.object(host, "send", packets.append):
            host.handle("twitter", {"action":"sync","account":account,"anchor":anchor})
        return calls, packets

    def test_first_pull(self):
        calls, packets = self.pull()
        self.assertEqual(calls, [100])
        self.assertEqual(len(packets), 101)
        self.assertEqual(packets[-1]["anchor"], "240")

    def test_catch_up_beyond_initial_window(self):
        calls, packets = self.pull("125")
        self.assertEqual(calls, [100, 200])
        self.assertEqual(len(packets), 201)

    def test_switched_identity_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "账号已切换"):
            self.pull(account="2")


if __name__ == "__main__":
    unittest.main()
