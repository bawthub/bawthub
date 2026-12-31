"""bh chat in a real terminal: what the bot is doing, and its access requests (TASK-4938)."""

import fcntl
import http.server
import json
import os
import pty
import re
import select
import shutil
import struct
import subprocess
import termios
import threading
import time
import unittest
from pathlib import Path

CHAT = Path(__file__).resolve().parents[1] / "deploy/bh-chat.cjs"
PURPOSE = "Look at the sample app's window"
DESCRIPTION = "Count slowly to thirty so there is something to watch \x1b[2J"


def comment(kind: str, body: dict) -> str:
    return f": llm-bawt-{kind} {json.dumps(body)}\n\n"


def turn(kind: str, **fields: object) -> str:
    event = {
        "_type": kind,
        "turn_id": "t1",
        "trigger_message_id": "u1",
        "ts": time.time() - 9,
        **fields,
    }
    return comment("event", {"object": "service.turn_event", "event": event})


def tool(stage: str, call: str, name: str = "Bash", **fields: object) -> str:
    return turn(
        "tool_event",
        event=stage,
        call_id=call,
        tool_use_id=call,
        tool_name=name,
        iteration=1,
        **fields,
    )


def say(text: str) -> str:
    return f"data: {json.dumps({'model': 'sample-model', 'choices': [{'delta': {'content': text}}]})}\n\n"


ASK = "mcp__bawthub__computer_access_request"
ASKED = json.dumps(
    {"result": json.dumps({"status": "requested", "next_step": "End your turn."})}
)
SCRIPT = [
    lambda: comment(
        "admission",
        {
            "object": "chat.completion.queued",
            "delivery_id": "d1",
            "user_message_id": "u1",
            "bot_id": "sample-bot",
        },
    ),
    lambda: turn("upstream_status", state="waiting_model", phase="waiting_model"),
    lambda: turn("text_delta") + say("Counting now.\n\nThen I'll tell you."),
    lambda: tool(
        "tool_start", "c1", arguments={"description": DESCRIPTION, "command": None}
    ),
    lambda: tool("tool_end", "c1"),
    lambda: (
        tool("tool_start", "c2", ASK, arguments={"purpose": PURPOSE})
        + tool("tool_end", "c2", ASK, result=ASKED)
    ),
    lambda: say(" Done.") + turn("turn_complete") + "data: [DONE]\n\n",
]


class Api(http.server.BaseHTTPRequestHandler):
    asked: dict = {}

    def log_message(self, format: str, *args: object) -> None:
        pass

    def do_GET(self) -> None:
        body = json.dumps(
            {"entity_id": "sample-user", "sign_in": "user"}
            if "/chat/auth" in self.path
            else {}
        ).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self) -> None:
        self.rfile.read(int(self.headers["Content-Length"]))
        Api.asked = dict(self.headers)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        for step in SCRIPT:
            self.wfile.write(step().encode())
            self.wfile.flush()
            time.sleep(0.35)


@unittest.skipUnless(shutil.which("node"), "bh needs Node.js")
class BhChatTest(unittest.TestCase):
    def setUp(self) -> None:
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Api)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.url = f"http://127.0.0.1:{server.server_port}"
        self.command = ["node", str(CHAT), "chat", "--remote", "-b", "sample-bot"]
        self.env = {
            **os.environ,
            "BAWTHUB_URL": self.url,
            "BAWTHUB_TOKEN": "bhpat_" + "s" * 43,
            "TERM": "xterm-256color",
        }
        self.env.pop("NO_COLOR", None)

    def in_terminal(self, columns: int) -> tuple[str, list[str]]:
        """Everything printed, and every line without its colors, redraws included."""
        main, child = pty.openpty()
        fcntl.ioctl(child, termios.TIOCSWINSZ, struct.pack("HHHH", 40, columns, 0, 0))
        ran = subprocess.Popen(
            [*self.command, "hello"],
            stdin=child,
            stdout=child,
            stderr=child,
            env=self.env,
        )
        os.close(child)
        raw, until = b"", time.time() + 30
        while time.time() < until:
            if not select.select([main], [], [], 0.2)[0]:
                continue
            try:
                part = os.read(main, 65536)
            except OSError:
                break
            if not part:
                break
            raw += part
        os.close(main)
        self.assertEqual(ran.wait(10), 0, raw)
        text = raw.decode()
        return text, [
            re.sub(r"\x1b\[[0-9;?]*[A-Za-z]", "", line).strip("\r")
            for line in text.split("\n")
        ]

    def test_the_status_stays_on_one_line_for_the_whole_turn(self) -> None:
        for columns, words in (
            (
                120,
                "Running Bash: Count slowly to thirty so there is something to watch [2J · 0:09",
            ),
            (60, "Count slowly to thirty so there is something to w"),
        ):
            with self.subTest(columns=columns):
                raw, lines = self.in_terminal(columns)
                status = [
                    line[2:] for line in lines if line[:1] in "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏" and line
                ]
                self.assertTrue(
                    any(line.startswith("Waiting for the model") for line in status),
                    status,
                )
                # A tool that runs after some text of the reply still shows.
                self.assertTrue(
                    any(line.startswith(words) and "0:" in line for line in status),
                    status,
                )
                self.assertTrue(all(len(line) + 2 < columns for line in status), status)
                self.assertNotIn("\x1b[2J", raw)
                self.assertEqual(Api.asked.get("X-LLM-Bawt-Turn-Events"), "comment")

    def test_an_access_request_is_one_line_and_a_link_to_the_card(self) -> None:
        _, lines = self.in_terminal(120)
        self.assertEqual(
            [line for line in lines if "computer access" in line],
            [f"Sample Bot needs computer access: {PURPOSE}"],
        )
        self.assertIn(f"Allow it here: {self.url}/chat/sample-bot?message=u1", lines)

    def test_a_piped_reply_is_only_its_own_text(self) -> None:
        ran = subprocess.run(
            [*self.command, "hello"],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            env=self.env,
            timeout=30,
        )
        self.assertEqual(
            (ran.returncode, ran.stdout),
            (0, "Counting now.\n\nThen I'll tell you. Done.\n"),
        )
        self.assertIn(f"{self.url}/chat/sample-bot?message=u1", ran.stderr)


if __name__ == "__main__":
    unittest.main()
