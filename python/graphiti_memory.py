# /// script
# requires-python = ">=3.12"
# dependencies = [
#   "graphiti-core[falkordblite]==1.0.1",
# ]
# ///
"""Graphiti (Zep's open source engine, github.com/getzep/graphiti) as a benchmark memory, set up as its README and
its own evaluation do (read 2026-12-30).

- `Graphiti` with every default: its own OpenAI model (GPT-6 Luna in 1.0.1), text-embedding-3-small, episodes of one
  graph added one after another. The database is FalkorDB, embedded (falkordblite, one of its documented options), so
  there is no server to run.
- One graph (`group_id`) a conversation, holding both speakers, and one episode a turn: `"<speaker>: <text>"`,
  `EpisodeType.message`, with the session's date as `reference_time`, as its tests/evals/eval_e2e_graph_building.py
  adds a chat.
- Search is `graphiti.search` as the README calls it: facts, by meaning and keywords, at its default of 10. A fact
  that has a date (`valid_at`) is listed with it.
"""

import asyncio
import os
import re
import tempfile
from datetime import UTC, datetime
from importlib.metadata import version

from graphiti_core import Graphiti
from graphiti_core.driver.falkordb_driver import FalkorDriver
from graphiti_core.nodes import EpisodeType
from helper import Clock, serve
from redislite.async_falkordb_client import AsyncFalkorDB

folder = tempfile.TemporaryDirectory(prefix="graphiti-bench-")
db: AsyncFalkorDB
graphiti: Graphiti
# How far a session's turns got, so a retry adds none twice.
done: dict[tuple[str, int], int] = {}


def group(user: str) -> str:
    return re.sub(r"[^A-Za-z0-9_]", "_", user)


async def start(_req: dict) -> dict:
    global db, graphiti
    db = AsyncFalkorDB(dbfilename=os.path.join(folder.name, "graph.db"))
    graphiti = Graphiti(FalkorDriver(falkor_db=db))
    return {
        "versions": {p: version(p) for p in ("graphiti-core", "falkordblite", "openai")},
        "settings": {"model": "graphiti-core's default", "embedder": "graphiti-core's default", "database": "FalkorDB, embedded", "topK": 10},
    }


async def add(req: dict) -> dict:
    at = datetime.fromtimestamp(req["at"] / 1000, UTC)
    key = (req["user"], req["at"])
    with Clock() as c:
        for i in range(done.get(key, 0), len(req["messages"])):
            await graphiti.add_episode(
                name=f"{req['date']}, turn {i + 1}",
                episode_body=req["messages"][i]["content"],
                source=EpisodeType.message,
                source_description="A chat between two friends",
                reference_time=at,
                group_id=group(req["user"]),
            )
            done[key] = i + 1
    return {"ms": c.ms}


async def search(req: dict) -> dict:
    with Clock() as c:
        found = await graphiti.search(req["query"], group_ids=[group(req["user"])])
    return {"ms": c.ms, "lines": [f"{e.valid_at:%Y-%m-%d}: {e.fact}" if e.valid_at else e.fact for e in found.edges]}


async def forget(req: dict) -> None:
    await db.select_graph(group(req["user"])).delete()
    for key in [k for k in done if k[0] == req["user"]]:
        del done[key]


try:
    asyncio.run(serve({"start": start, "add": add, "search": search, "forget": forget}))
finally:
    folder.cleanup()
