"""Runs on a helper PC, in its own small container: lets one BawtHub use this PC's
Docker for code tests (TASK-4948).

  helper.py pair   get a code, wait until it is entered in BawtHub, save this PC's key
  helper.py run    stay connected; the container runs this

It only dials out, to the address in BAWTHUB_ADDRESS. /state keeps the key and,
when this PC can tell, how many seconds ago someone last used it ("idle").
The other end is llm_bawt/ops/helper_link.py.
"""

import asyncio
import http.client
import json
import os
import socket
import sys
import time
from pathlib import Path
from urllib.parse import urlsplit

from websockets.asyncio.client import connect
from websockets.exceptions import ConnectionClosed, InvalidHandshake, InvalidStatus

STATE = Path(os.environ.get("HELPER_STATE", "/state"))
DOCKER = os.environ.get("HELPER_DOCKER_SOCKET", "/var/run/docker.sock")
CHUNK = 64 * 1024
REPORT_SECONDS = 20
LOST = (OSError, TimeoutError, ConnectionClosed, InvalidHandshake)


def say(text):
    print(text, flush=True)


def address(path):
    raw = os.environ.get("BAWTHUB_ADDRESS", "").strip().rstrip("/")
    url = urlsplit(raw if "://" in raw else f"https://{raw}")
    if url.scheme not in ("http", "https") or not url.hostname:
        sys.exit(
            "That is not a BawtHub address. It looks like https://bawthub.example.com"
        )
    return f"{'wss' if url.scheme == 'https' else 'ws'}://{url.netloc}/api/helper-pcs/{path}"


def dial(path, key=None, **options):
    headers = {"Authorization": f"Bearer {key}"} if key else None
    # An unanswered ping proves nothing while Docker is slow to take bytes.
    return connect(
        address(path),
        additional_headers=headers,
        compression=None,
        max_size=4 * CHUNK,
        max_queue=8,
        ping_interval=20,
        ping_timeout=None,
        close_timeout=2,
        **options,
    )


def docker_info():
    client = http.client.HTTPConnection("docker")
    client.sock = socket.socket(socket.AF_UNIX)
    client.sock.settimeout(15)
    try:
        client.sock.connect(DOCKER)
        client.request("GET", "/info")
        return json.loads(client.getresponse().read())
    except (OSError, ValueError, http.client.HTTPException) as exc:
        sys.exit(f"Docker on this computer is not answering: {exc}")
    finally:
        client.close()


async def pair():
    info = docker_info()
    hello = {
        "name": os.environ.get("HELPER_NAME") or info.get("Name") or "Helper PC",
        "system": os.environ.get("HELPER_SYSTEM") or info.get("OperatingSystem"),
        "memory_mb": info.get("MemTotal", 0) // (1024 * 1024),
        "knows_idle": idle_seconds() is not None,
    }
    try:
        async with dial("pair") as ws:
            await ws.send(json.dumps(hello))
            reply = json.loads(await asyncio.wait_for(ws.recv(), 15))
            if "code" not in reply:
                sys.exit(reply.get("error") or "BawtHub gave no code. Try again.")
            code = reply["code"]
            say(f"\n  Code:  {code[:3]} {code[3:]}\n")
            say(
                "  In BawtHub, open Settings > Helper PCs, choose Add a PC and enter it."
            )
            say(f"  It works for {reply['expires_in'] // 60} minutes. Waiting...")
            key = json.loads(await ws.recv())["key"]
            STATE.mkdir(parents=True, exist_ok=True)
            fresh = STATE / "key.new"
            fresh.touch(mode=0o600)
            fresh.write_text(key)
            fresh.replace(STATE / "key")
            await ws.send(json.dumps({"saved": True}))
            await ws.wait_closed()
    except ConnectionClosed:
        sys.exit(
            "The code ran out before it was entered. Run this again for a new one."
        )
    except LOST as exc:
        sys.exit(
            f"Could not reach BawtHub at {os.environ.get('BAWTHUB_ADDRESS')}: {exc}"
        )
    say("  Paired. New work starts off: turn it on in BawtHub when you're ready.")


def idle_seconds():
    """What the script on this PC's desktop last wrote, or None: a container
    can't see the keyboard or mouse."""
    try:
        file = STATE / "idle"
        age = time.time() - file.stat().st_mtime
        return (
            float(file.read_text()) + max(age, 0) if age < 3 * REPORT_SECONDS else None
        )
    except (OSError, ValueError):
        return None


async def stream(key, ident):
    """One connection to this PC's Docker, until both sides have finished."""
    try:
        async with dial(f"stream?id={ident}", key) as ws:
            reader, writer = await asyncio.open_unix_connection(DOCKER)

            async def send():
                while data := await reader.read(CHUNK):
                    await ws.send(data)
                await ws.send("eof")

            async def receive():
                async for message in ws:
                    if isinstance(message, str):
                        writer.write_eof()
                        return
                    writer.write(message)
                    await writer.drain()
                raise ConnectionError("closed early")

            tasks = [asyncio.create_task(send()), asyncio.create_task(receive())]
            try:
                await asyncio.wait(tasks, return_when=asyncio.FIRST_EXCEPTION)
                if all(
                    task.done() and not task.cancelled() and task.exception() is None
                    for task in tasks
                ):
                    await asyncio.wait_for(
                        ws.wait_closed(), 5
                    )  # BawtHub closes a finished one.
            finally:
                for task in tasks:
                    task.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)
                writer.close()
    except LOST as exc:
        say(f"a connection ended early: {exc!r}")


async def linked(ws, key, streams):
    async def report():
        while True:
            await ws.send(json.dumps({"idle": idle_seconds()}))
            await asyncio.sleep(REPORT_SECONDS)

    reporting = asyncio.create_task(report())
    try:
        async for message in ws:
            ident = json.loads(message).get("open")
            if ident:
                task = asyncio.create_task(stream(key, ident))
                streams.add(task)
                task.add_done_callback(streams.discard)
    finally:
        reporting.cancel()
        await asyncio.gather(reporting, return_exceptions=True)


async def run():
    try:
        key = (STATE / "key").read_text().strip()
    except OSError:
        sys.exit("This PC is not paired yet.")
    streams, wait, told = set(), 1, False
    while True:
        began = time.monotonic()
        try:
            async with dial("link", key) as ws:
                say("connected to BawtHub")
                told = False
                await linked(ws, key, streams)
        except InvalidStatus as exc:
            if exc.response.status_code == 401:
                say(
                    "This PC was removed from BawtHub. Run the installer again to add it back."
                )
                await (
                    asyncio.Event().wait()
                )  # Leaving would only make Docker start this again.
            reason = exc
        except LOST as exc:
            reason = exc
        else:
            reason = "the connection closed"
        if not told:  # Once per outage.
            say(f"not connected, trying again: {reason}")
            told = True
        wait = 1 if time.monotonic() - began > 60 else min(wait * 2, 30)
        await asyncio.sleep(wait)


if __name__ == "__main__":
    command = {"pair": pair, "run": run}.get(sys.argv[1] if len(sys.argv) == 2 else "")
    if command is None:
        sys.exit(__doc__)
    try:
        asyncio.run(command())
    except KeyboardInterrupt:
        sys.exit(130)
