"""Does a Moshi voice path have a speaker embedding? (TASK-1791)

moshi-server loads voices from ``voice_folder`` (an ``hf-snapshot://`` glob of
``*.safetensors``). A requested path with no ``<path><suffix>`` embedding is
not an error there: the server silently speaks ``default_voice`` instead and
logs nothing. Every caller that adds or synthesizes a Moshi voice asks this
index first, so a voice without an embedding is refused or shown unavailable
rather than played in someone else's voice.

The suffix is ``<signature>@<epoch>`` of the TTS model moshi-server loads
(kyutai/tts-1.6b-en_fr; see services/moshi-server/configs). It is the single
source for both this check and the admin voice browser, which reads it from
``GET /v1/tts/admin/config``.

For the pinned voices repo (moshi_voice_pins) the answer comes from the
manifest, with no network: the worker loads exactly that revision. Any other
repo is asked over HTTP at its latest revision.
"""

from __future__ import annotations

import asyncio
import logging
import re
import time
from collections.abc import Callable
from enum import Enum

import httpx

from bawthub.tts.moshi_voice_pins import VoicePins, voice_pins

logger = logging.getLogger(__name__)

MOSHI_EMBEDDING_SUFFIX = ".1e68beda@240.safetensors"

HF_RESOLVE = "https://huggingface.co/{repo}/resolve/main/{path}"
_SNAPSHOT_RE = re.compile(r"^hf-snapshot://([^/]+/[^/]+)/")

# A present embedding never disappears; a missing one might be published.
_MISSING_TTL_SEC = 600.0
_UNKNOWN_TTL_SEC = 60.0
_HTTP_TIMEOUT = httpx.Timeout(5.0)
# Synthesis waits at most this long on an uncached check, then proceeds as
# UNKNOWN (warn and speak); the probe finishes in the background.
SYNTHESIS_CHECK_WAIT_SEC = 1.5


class EmbeddingStatus(str, Enum):
    PRESENT = "present"
    MISSING = "missing"
    # The repo couldn't be asked (network, non-HF voice_folder). Callers
    # decide: adds fail closed, synthesis proceeds with a warning.
    UNKNOWN = "unknown"


def missing_reason(path: str) -> str:
    return (
        f"Moshi has no speaker embedding for {path}; it would play the default "
        "voice instead. Pick a voice that has one."
    )


def snapshot_repo(voice_folder: str) -> str | None:
    """``hf-snapshot://kyutai/tts-voices/**/*.safetensors`` → ``kyutai/tts-voices``."""
    m = _SNAPSHOT_RE.match(voice_folder.strip())
    return m.group(1) if m else None


def local_voice_paths() -> set[str]:
    """Paths of curated Moshi voices marked ``local``.

    A local voice is an embedding the operator placed in moshi-server's voice
    folder by hand (a blend, say). It is not published on HF, so neither the
    manifest nor a HEAD probe can see it; the curated row vouches for it.
    """
    try:
        from bawthub.tts.settings import get_store

        rows = get_store().voices("moshi")
    except Exception:  # store unreachable: nothing vouched for
        return set()
    return {
        path
        for c in rows
        if c.config.get("local")
        and isinstance(path := c.config.get("path_on_server"), str)
    }


class MoshiEmbeddingIndex:
    """Per-path embedding presence, asked of the HF repo and cached."""

    def __init__(
        self,
        client_factory: Callable[[], httpx.AsyncClient] | None = None,
        clock: Callable[[], float] = time.monotonic,
        pins: Callable[[], VoicePins | None] = voice_pins,
        local: Callable[[], set[str]] | None = None,
    ):
        self._local = local or local_voice_paths
        self._client_factory = client_factory or (
            lambda: httpx.AsyncClient(timeout=_HTTP_TIMEOUT, follow_redirects=False)
        )
        self._clock = clock
        self._pins = pins
        self._cache: dict[tuple[str, str], tuple[EmbeddingStatus, float]] = {}
        self._inflight: dict[tuple[str, str], asyncio.Task[EmbeddingStatus]] = {}

    def cached(self, voice_folder: str, path: str) -> EmbeddingStatus | None:
        if path in self._local():
            return EmbeddingStatus.PRESENT
        repo = snapshot_repo(voice_folder)
        if repo is None:
            return EmbeddingStatus.UNKNOWN
        pinned = self._pinned(repo, path)
        if pinned is not None:
            return pinned
        hit = self._cache.get((repo, path))
        if hit is None:
            return None
        status, expires = hit
        return status if expires > self._clock() else None

    async def status(
        self, voice_folder: str, path: str, wait: float | None = None
    ) -> EmbeddingStatus:
        """``wait`` bounds how long the caller waits on a probe (synthesis
        passes a short one); past it the answer is UNKNOWN for this caller and
        the probe keeps running to fill the cache."""
        return (await self.statuses(voice_folder, [path], wait=wait))[path]

    async def statuses(
        self, voice_folder: str, paths: list[str], wait: float | None = None
    ) -> dict[str, EmbeddingStatus]:
        repo = snapshot_repo(voice_folder)
        if repo is None:
            return {p: EmbeddingStatus.UNKNOWN for p in paths}
        out: dict[str, EmbeddingStatus] = {}
        todo: dict[str, asyncio.Task[EmbeddingStatus]] = {}
        for p in dict.fromkeys(paths):
            hit = self.cached(voice_folder, p)
            if hit is None:
                todo[p] = self._inflight_probe(repo, p)
            else:
                out[p] = hit
        if todo:
            # shield: a caller giving up (wait or cancel) must not cancel a
            # probe other callers share.
            done = asyncio.gather(*(asyncio.shield(t) for t in todo.values()))
            try:
                fetched = await asyncio.wait_for(done, wait)
            except TimeoutError:
                fetched = [
                    t.result() if t.done() else EmbeddingStatus.UNKNOWN
                    for t in todo.values()
                ]
            out.update(zip(todo, fetched, strict=True))
        return out

    def _pinned(self, repo: str, path: str) -> EmbeddingStatus | None:
        pins = self._pins()
        if pins is None or pins.repo != repo:
            return None
        if path + MOSHI_EMBEDDING_SUFFIX in pins.files:
            return EmbeddingStatus.PRESENT
        return EmbeddingStatus.MISSING

    def _inflight_probe(self, repo: str, path: str) -> asyncio.Task[EmbeddingStatus]:
        """One probe per (repo, path) at a time; concurrent misses share it."""
        key = (repo, path)
        task = self._inflight.get(key)
        if task is None:
            task = asyncio.get_running_loop().create_task(
                self._probe_and_cache(repo, path)
            )
            self._inflight[key] = task
            task.add_done_callback(lambda t: self._probe_done(key, t))
        return task

    def _probe_done(
        self, key: tuple[str, str], task: asyncio.Task[EmbeddingStatus]
    ) -> None:
        self._inflight.pop(key, None)
        # Observe an unexpected error here: once every waiter has timed out or
        # been cancelled nobody else retrieves it. Waiters still get it raised.
        if not task.cancelled() and (exc := task.exception()) is not None:
            logger.warning(
                "Moshi embedding check for %s/%s failed: %r", key[0], key[1], exc
            )

    async def _probe_and_cache(self, repo: str, path: str) -> EmbeddingStatus:
        async with self._client_factory() as client:
            s = await self._probe(client, repo, path)
        ttl = {
            EmbeddingStatus.PRESENT: float("inf"),
            EmbeddingStatus.MISSING: _MISSING_TTL_SEC,
            EmbeddingStatus.UNKNOWN: _UNKNOWN_TTL_SEC,
        }[s]
        self._cache[(repo, path)] = (s, self._clock() + ttl)
        return s

    async def _probe(
        self, client: httpx.AsyncClient, repo: str, path: str
    ) -> EmbeddingStatus:
        url = HF_RESOLVE.format(repo=repo, path=path + MOSHI_EMBEDDING_SUFFIX)
        try:
            res = await client.head(url)
        except httpx.HTTPError as exc:
            logger.warning("Moshi embedding check failed for %s: %r", path, exc)
            return EmbeddingStatus.UNKNOWN
        if res.status_code == 404:
            return EmbeddingStatus.MISSING
        if res.status_code < 400:  # 200, or 302 to the LFS/xet store
            return EmbeddingStatus.PRESENT
        logger.warning(
            "Moshi embedding check for %s returned HTTP %s", path, res.status_code
        )
        return EmbeddingStatus.UNKNOWN


_index: MoshiEmbeddingIndex | None = None


def get_embedding_index() -> MoshiEmbeddingIndex:
    global _index
    if _index is None:
        _index = MoshiEmbeddingIndex()
    return _index


def set_embedding_index(index: MoshiEmbeddingIndex | None) -> None:
    global _index
    _index = index
