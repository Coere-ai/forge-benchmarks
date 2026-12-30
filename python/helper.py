"""The line protocol both helpers speak: one JSON request a line on stdin, one JSON reply a line on stdout.

A library's own prints go to stderr, so they never mix with the replies. Requests run side by side, as the
runner sends them; those for one user's adds arrive one after another.
"""

import asyncio
import json
import os
import sys
import time


def reason(e: BaseException) -> str:
    return f"{type(e).__name__}: {e}"[:300]


async def serve(ops: dict) -> None:
    out = os.fdopen(os.dup(1), "w", encoding="utf-8")
    os.dup2(2, 1)
    loop = asyncio.get_running_loop()
    running: set[asyncio.Task] = set()

    async def handle(req: dict) -> None:
        try:
            reply = {"id": req["id"], "ok": True, **((await ops[req["op"]](req)) or {})}
        except Exception as e:  # noqa: BLE001 - the runner decides what a failure means
            reply = {"id": req["id"], "ok": False, "error": reason(e)}
        out.write(json.dumps(reply) + "\n")
        out.flush()

    while line := await loop.run_in_executor(None, sys.stdin.readline):
        task = asyncio.create_task(handle(json.loads(line)))
        running.add(task)
        task.add_done_callback(running.discard)
    for t in list(running):
        t.cancel()


class Clock:
    def __enter__(self):
        self.start = time.perf_counter()
        return self

    def __exit__(self, *_):
        self.ms = (time.perf_counter() - self.start) * 1000
