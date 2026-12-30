# /// script
# requires-python = ">=3.12"
# dependencies = [
#   "langmem==0.0.30",
#   "langchain-openai",
#   "orjson",  # langmem 0.0.30 imports it and does not list it
# ]
# ///
"""LangMem (LangChain, github.com/langchain-ai/langmem) as a benchmark memory, set up as its docs do (read 2026-12-30).

- `create_memory_store_manager`, the documented way to keep memories from past conversations
  (docs: background_quickstart), with every setting at its default, over LangGraph's `InMemoryStore` with
  text-embedding-3-small, the store of the same guide.
- One namespace a speaker, as Mem0's evaluation gives LangMem one memory a speaker (mem0ai/mem0
  evaluation/src/langmem.py at aae5989). That speaker's turns are `user` messages, the other's `assistant`.
- One session a call. LangMem has no field for when a chat happened, so each message carries its date in its
  text, in that evaluation's own form: `"<date> | <speaker>: <text>"`.
- Search is the call its own search tool makes, at that tool's default of 10.
- LangMem names no default model. GPT-4o mini builds the memories here, as in that evaluation and in this
  repository's Mem0 open source run.
"""

import asyncio
from importlib.metadata import version

from helper import Clock, serve
from langgraph.store.memory import InMemoryStore
from langmem import create_memory_store_manager

MODEL = "gpt-4o-mini"
LIMIT = 10

store = InMemoryStore(index={"dims": 1536, "embed": "openai:text-embedding-3-small"})
manager = create_memory_store_manager(f"openai:{MODEL}", namespace=("memories", "{langgraph_user_id}"), store=store)


def text_of(value: dict) -> str:
    content = value.get("content", value)
    return str(content.get("content", content) if isinstance(content, dict) else content)


async def start(_req: dict) -> dict:
    return {
        "versions": {p: version(p) for p in ("langmem", "langgraph", "langchain-openai", "trustcall")},
        "settings": {"model": MODEL, "embedder": "text-embedding-3-small", "store": "InMemoryStore", "topK": LIMIT},
    }


async def add(req: dict) -> dict:
    messages = [{"role": m["role"], "content": f"{req['date']} | {m['content']}"} for m in req["messages"]]
    with Clock() as c:
        await manager.ainvoke({"messages": messages}, config={"configurable": {"langgraph_user_id": req["user"]}})
    return {"ms": c.ms}


async def search(req: dict) -> dict:
    with Clock() as c:
        found = await store.asearch(("memories", req["user"]), query=req["query"], limit=LIMIT)
    return {"ms": c.ms, "lines": [text_of(i.value) for i in found]}


async def forget(req: dict) -> None:
    while items := await store.asearch(("memories", req["user"]), limit=100):
        for i in items:
            await store.adelete(i.namespace, i.key)


asyncio.run(serve({"start": start, "add": add, "search": search, "forget": forget}))
