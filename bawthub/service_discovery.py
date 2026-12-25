"""Service discovery for the TTS and ASR services."""

import asyncio
import logging
import random
import socket
import time
import typing as tp
from collections import defaultdict
from collections.abc import Awaitable
from functools import partial, wraps
from urllib.parse import urlsplit

from websockets.exceptions import WebSocketException

from bawthub.constants import STT_FALLBACK_SERVER, STT_SERVER, TTS_SERVER
from bawthub.exceptions import (
    MissingServiceAtCapacity,
    MissingServiceTimeout,
    MissingServiceUnavailable,
)
from bawthub.timer import Stopwatch

logger = logging.getLogger(__name__)
SERVICES = {
    "tts": TTS_SERVER,
    "stt": STT_SERVER,
}
if STT_FALLBACK_SERVER:
    SERVICES["stt-fallback"] = STT_FALLBACK_SERVER
K = tp.TypeVar("K", bound=tp.Hashable)
V = tp.TypeVar("V")
S = tp.TypeVar("S", bound="ServiceWithStartup")


def async_ttl_cached(func: tp.Callable[[K], Awaitable[V]], ttl_sec: float = 0.1):
    """Cache an async function with some TTL for the cached values."""
    cache: dict[K, tuple[float, V]] = {}
    locks: dict[K, asyncio.Lock] = defaultdict(asyncio.Lock)

    @wraps(func)
    async def cached(key: K):
        async with locks[key]:
            now = time.time()
            try:
                key_time, value = cache[key]
            except KeyError:
                pass
            else:
                if now - key_time < ttl_sec:
                    return value
            value = await func(key)
            cache[key] = (now, value)
            return value

    return cached


@partial(async_ttl_cached, ttl_sec=0.5)
async def _resolve(hostname: str) -> list[str]:
    *_, ipaddrlist = await asyncio.to_thread(socket.gethostbyname_ex, hostname)
    return ipaddrlist


async def get_instances(service_name: str) -> list[str]:
    url = SERVICES[service_name]
    parts = urlsplit(url)
    if parts.scheme in ("wss", "https") or not parts.hostname:
        # TLS must connect by hostname so certificate name checks still pass.
        return [url]
    ips = list(await _resolve(parts.hostname))
    random.shuffle(ips)
    port = f":{parts.port}" if parts.port is not None else ""
    suffix = parts.path + (f"?{parts.query}" if parts.query else "")
    return [f"{parts.scheme}://{ip}{port}{suffix}" for ip in ips]


class ServiceWithStartup(tp.Protocol):
    async def start_up(self) -> None:
        """Initiate connection. Should raise an exception if the instance is not ready."""
        ...


async def find_instance(
    service_name: str,
    client_factory: tp.Callable[[str], S],
    timeout_sec: float = 0.5,
    max_trials: int = 3,
) -> S:
    stopwatch = Stopwatch()
    try:
        instances = await get_instances(service_name)
    except OSError as exc:  # its name doesn't resolve while it is down
        raise MissingServiceUnavailable(service_name) from exc
    max_trials = min(len(instances), max_trials)
    for instance in instances:
        client = client_factory(instance)
        logger.debug(f"[{service_name}]Trying to connect to {instance}")
        pingwatch = Stopwatch()
        try:
            async with asyncio.timeout(timeout_sec):
                await client.start_up()
        except Exception as exc:
            max_trials -= 1
            if isinstance(exc, MissingServiceAtCapacity):
                elapsed = pingwatch.time()
                logger.info(
                    f"[{service_name}] Instance {instance} took {elapsed * 1000:.1f}ms to reject us."
                )
            else:
                if isinstance(exc, TimeoutError):
                    logger.warning(
                        f"[{service_name}] Instance {instance} did not reply in time."
                    )
                else:
                    logger.error(
                        f"[{service_name}] Unexpected error connecting to {instance}: {exc}."
                    )
            if max_trials > 0:
                continue
            else:
                if isinstance(exc, MissingServiceAtCapacity):
                    raise
                else:
                    if isinstance(exc, TimeoutError):
                        raise MissingServiceTimeout(service_name) from exc
                    elif isinstance(exc, (OSError, WebSocketException)):
                        raise MissingServiceUnavailable(service_name) from exc
                    else:
                        raise  # Let internal errors propagate
        elapsed = pingwatch.time()
        logger.info(
            f"[{service_name}] Instance {instance} took {elapsed * 1000:.1f}ms to accept us."
        )

        elapsed = stopwatch.time()
        logger.info(
            f"[{service_name}] Connection to {instance} took {1000 * elapsed:.1f}ms."
        )
        return client
    raise AssertionError("Should not be reached.")
