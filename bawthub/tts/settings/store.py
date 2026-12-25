"""Persistence for TTS settings + voices (TASK-946).

Tables are Prisma-owned (frontend/prisma/schema.prisma: TtsSetting,
TtsVoice); this module only reads/writes rows. A setting row exists only
while its value differs from the model default, so the tables hold exactly
the operator's overrides.

Readers go through a process-wide snapshot cache: writes from this process
invalidate it immediately, the TTL only bounds staleness for out-of-band
edits (e.g. a manual SQL fix). Hot paths (per-utterance Azure lookups)
therefore never hit the DB on every synthesis.
"""

import json
import logging
import os
import threading
import time
from dataclasses import dataclass, field
from typing import Any, Protocol, TypeVar
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from pydantic import BaseModel

from bawthub.tts.settings.models import (
    PROVIDER_SETTINGS,
    SETTINGS_PROVIDER,
    VOICE_CONFIG,
    TtsVoice,
    VoiceUpsert,
    settings_patch_model,
)

logger = logging.getLogger(__name__)

CACHE_TTL_SEC = 60.0
# TtsSetting rows under this provider hold measured voice levels, not settings.
VOICE_LEVEL = "voice-level"
_FAILURE_RETRY_SEC = 5.0

S = TypeVar("S", bound=BaseModel)


class UnknownProvider(ValueError):
    pass


# ---------------------------------------------------------------------------
# Repository — raw row access. Postgres in prod, in-memory in tests.
# ---------------------------------------------------------------------------


class Repository(Protocol):
    def load_settings(self) -> dict[tuple[str, str], Any]: ...
    def load_voices(self) -> list[TtsVoice]: ...
    def write_settings(
        self, provider: str, upserts: dict[str, Any], deletes: list[str]
    ) -> None: ...
    def upsert_voice(self, voice: TtsVoice) -> None: ...
    def delete_voice(self, provider: str, voice_id: str) -> bool: ...


def libpq_dsn(url: str) -> str:
    """Translate the shared Prisma DATABASE_URL for libpq.

    Prisma accepts ``?schema=<name>``; libpq rejects unknown URI params, so
    map it to a search_path option instead.
    """
    parts = urlsplit(url)
    params = parse_qsl(parts.query, keep_blank_values=True)
    schema = next((v for k, v in params if k == "schema"), None)
    params = [(k, v) for k, v in params if k != "schema"]
    if schema and schema != "public":
        params.append(("options", f"-csearch_path={schema}"))
    return urlunsplit(parts._replace(query=urlencode(params)))


def _database_url_file() -> str:
    """TASK-2842: Compose mounts the URL as a file and sets DATABASE_URL_FILE."""
    path = os.environ.get("DATABASE_URL_FILE", "")
    try:
        return open(path, encoding="utf-8").read().strip() if path else ""
    except OSError:
        return ""


def database_url() -> str:
    """The stack's DATABASE_URL, from the environment or its mounted file."""
    return os.environ.get("DATABASE_URL", "") or _database_url_file()


class PostgresRepository:
    """Direct psycopg access using the stack's DATABASE_URL."""

    def __init__(self, dsn: str | None = None):
        self._dsn = dsn

    def _connect(self):
        import psycopg  # imported lazily so tests/tools don't need the driver

        dsn = self._dsn or os.environ.get("DATABASE_URL", "") or _database_url_file()
        if not dsn:
            raise RuntimeError(
                "DATABASE_URL is not set; TTS settings store unavailable"
            )
        return psycopg.connect(libpq_dsn(dsn), connect_timeout=5)

    def load_settings(self) -> dict[tuple[str, str], Any]:
        with self._connect() as conn:
            rows = conn.execute(
                'SELECT provider, key, value FROM "TtsSetting"'
            ).fetchall()
        return {(p, k): v for p, k, v in rows}

    def load_voices(self) -> list[TtsVoice]:
        with self._connect() as conn:
            rows = conn.execute(
                'SELECT provider, "voiceId", name, enabled, config FROM "TtsVoice" '
                'ORDER BY provider, "createdAt", "voiceId"'
            ).fetchall()
        return [
            TtsVoice(provider=p, voice_id=v, name=n, enabled=e, config=c or {})
            for p, v, n, e, c in rows
        ]

    def write_settings(
        self, provider: str, upserts: dict[str, Any], deletes: list[str]
    ) -> None:
        with self._connect() as conn, conn.transaction():
            for key, value in upserts.items():
                conn.execute(
                    'INSERT INTO "TtsSetting" (provider, key, value, "updatedAt") '
                    "VALUES (%s, %s, %s::jsonb, NOW()) "
                    'ON CONFLICT (provider, key) DO UPDATE SET value = EXCLUDED.value, "updatedAt" = NOW()',
                    (provider, key, json.dumps(value)),
                )
            if deletes:
                conn.execute(
                    'DELETE FROM "TtsSetting" WHERE provider = %s AND key = ANY(%s)',
                    (provider, deletes),
                )

    def upsert_voice(self, voice: TtsVoice) -> None:
        with self._connect() as conn:
            conn.execute(
                'INSERT INTO "TtsVoice" (provider, "voiceId", name, enabled, config, "updatedAt") '
                "VALUES (%s, %s, %s, %s, %s::jsonb, NOW()) "
                'ON CONFLICT (provider, "voiceId") DO UPDATE SET name = EXCLUDED.name, '
                'enabled = EXCLUDED.enabled, config = EXCLUDED.config, "updatedAt" = NOW()',
                (
                    voice.provider,
                    voice.voice_id,
                    voice.name,
                    voice.enabled,
                    json.dumps(voice.config),
                ),
            )

    def delete_voice(self, provider: str, voice_id: str) -> bool:
        with self._connect() as conn:
            cur = conn.execute(
                'DELETE FROM "TtsVoice" WHERE provider = %s AND "voiceId" = %s',
                (provider, voice_id),
            )
            return cur.rowcount > 0


@dataclass
class MemoryRepository:
    """In-memory repository for tests."""

    settings: dict[tuple[str, str], Any] = field(default_factory=dict)
    voices: dict[tuple[str, str], TtsVoice] = field(default_factory=dict)

    def load_settings(self) -> dict[tuple[str, str], Any]:
        return dict(self.settings)

    def load_voices(self) -> list[TtsVoice]:
        return [v.model_copy() for v in self.voices.values()]

    def write_settings(
        self, provider: str, upserts: dict[str, Any], deletes: list[str]
    ) -> None:
        for key, value in upserts.items():
            self.settings[(provider, key)] = value
        for key in deletes:
            self.settings.pop((provider, key), None)

    def upsert_voice(self, voice: TtsVoice) -> None:
        self.voices[(voice.provider, voice.voice_id)] = voice.model_copy()

    def delete_voice(self, provider: str, voice_id: str) -> bool:
        return self.voices.pop((provider, voice_id), None) is not None


# ---------------------------------------------------------------------------
# Snapshot — validated view of both tables.
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Snapshot:
    settings: dict[str, BaseModel]
    voices: tuple[TtsVoice, ...]
    # Measured loudness per voice (TASK-4108): (summed power, blocks).
    levels: dict[str, tuple[float, int]] = field(default_factory=dict)

    def voices_for(self, provider: str) -> list[TtsVoice]:
        return [v for v in self.voices if v.provider == provider]


def _build_snapshot(repo: Repository) -> Snapshot:
    rows = repo.load_settings()
    levels = {
        key: (float(v["power"]), int(v["blocks"]))
        for (p, key), v in rows.items()
        if p == VOICE_LEVEL and isinstance(v, dict) and {"power", "blocks"} <= v.keys()
    }
    rows = {k: v for k, v in rows.items() if k[0] != VOICE_LEVEL}
    settings: dict[str, BaseModel] = {}
    for provider, model in PROVIDER_SETTINGS.items():
        overrides = {
            k: v
            for (p, k), v in rows.items()
            if p == provider and k in model.model_fields
        }
        try:
            settings[provider] = model.model_validate(overrides)
        except ValueError:
            # A bad out-of-band edit must not take a provider down; fall back
            # per-field so only the offending override is ignored.
            logger.exception(
                "Invalid stored %s TTS settings; ignoring bad overrides", provider
            )
            settings[provider] = _validate_field_by_field(model, overrides)
    stale = [
        f"{p}/{k}"
        for (p, k) in rows
        if p not in PROVIDER_SETTINGS or k not in PROVIDER_SETTINGS[p].model_fields
    ]
    if stale:
        logger.warning(
            "Ignoring unknown TTS setting rows: %s", ", ".join(sorted(stale))
        )
    return Snapshot(settings=settings, voices=tuple(repo.load_voices()), levels=levels)


def _validate_field_by_field(
    model: type[BaseModel], overrides: dict[str, Any]
) -> BaseModel:
    good: dict[str, Any] = {}
    for key, value in overrides.items():
        try:
            model.model_validate({**good, key: value})
            good[key] = value
        except ValueError:
            continue
    return model.model_validate(good)


class TtsSettingsStore:
    def __init__(self, repo: Repository, ttl: float = CACHE_TTL_SEC):
        self._repo = repo
        self._ttl = ttl
        self._lock = threading.Lock()
        self._snapshot: Snapshot | None = None
        self._loaded_at = 0.0
        self._refreshing = False
        # Bumped on every synchronous load/invalidate so an older background
        # refresh never overwrites newer data.
        self._generation = 0

    # -- reads --------------------------------------------------------------

    def snapshot(self, *, fresh: bool = False) -> Snapshot:
        """Current settings. ``fresh=True`` (admin paths) raises on DB errors;
        cached reads (synthesis paths) degrade to the last good snapshot, or
        to model defaults, so a DB blip never blocks speech."""
        with self._lock:
            expired = time.monotonic() - self._loaded_at > self._ttl
            if not (fresh or self._snapshot is None or expired):
                return self._snapshot
            if not fresh and self._snapshot is not None:
                # Stale (expired or invalidated by a write) but usable: refresh
                # off the caller's thread (often the event loop) and serve the
                # stale snapshot meanwhile.
                self._start_refresh_locked()
                return self._snapshot
            self._generation += 1
            generation = self._generation
        # Load outside the lock so a slow fresh/cold read never stalls cached
        # readers on the event loop.
        try:
            snapshot = _build_snapshot(self._repo)
        except Exception:
            if fresh:
                raise
            with self._lock:
                logger.exception(
                    "TTS settings load failed; serving %s",
                    "last good snapshot" if self._snapshot else "defaults",
                )
                if self._snapshot is None:
                    self._snapshot = Snapshot(
                        settings={p: m() for p, m in PROVIDER_SETTINGS.items()},
                        voices=(),
                    )
                    # Retry soon rather than pinning defaults for a full TTL.
                    self._loaded_at = time.monotonic() - self._ttl + _FAILURE_RETRY_SEC
                return self._snapshot
        with self._lock:
            # A later write or load wins; this caller still gets its own read.
            if generation == self._generation:
                self._snapshot = snapshot
                self._loaded_at = time.monotonic()
        return snapshot

    def _start_refresh_locked(self) -> None:
        if not self._refreshing:
            self._refreshing = True
            threading.Thread(
                target=self._refresh_in_background,
                name="tts-settings-refresh",
                daemon=True,
            ).start()

    def _refresh_in_background(self) -> None:
        with self._lock:
            generation = self._generation
        try:
            snapshot = _build_snapshot(self._repo)
        except Exception:
            logger.exception("TTS settings refresh failed; serving last good snapshot")
            with self._lock:
                self._refreshing = False
                self._loaded_at = time.monotonic() - self._ttl + _FAILURE_RETRY_SEC
            return
        with self._lock:
            self._refreshing = False
            # A write (_invalidate) or fresh read during the refresh wins.
            if self._snapshot is not None and generation == self._generation:
                self._snapshot = snapshot
                self._loaded_at = time.monotonic()

    def get(self, model: type[S]) -> S:
        """Typed accessor: ``store.get(AzureSettings)``."""
        return self.snapshot().settings[SETTINGS_PROVIDER[model]]  # type: ignore[return-value]

    def voice(self, provider: str, voice_id: str) -> TtsVoice | None:
        return next(
            (v for v in self.snapshot().voices_for(provider) if v.voice_id == voice_id),
            None,
        )

    def voices(self, provider: str) -> list[TtsVoice]:
        return self.snapshot().voices_for(provider)

    def voice_level(self, key: str) -> tuple[float, int] | None:
        return self.snapshot().levels.get(key)

    def is_empty(self) -> bool:
        chosen = [p for p, _ in self._repo.load_settings() if p != VOICE_LEVEL]
        return not chosen and not self._repo.load_voices()

    def has_setting_override(self, provider: str, key: str) -> bool:
        """True when an operator has explicitly persisted this setting."""
        return (provider, key) in self._repo.load_settings()

    # -- writes -------------------------------------------------------------

    def save_voice_level(self, key: str, power: float, blocks: int) -> None:
        self._repo.write_settings(
            VOICE_LEVEL, {key: {"power": power, "blocks": blocks}}, []
        )
        self._invalidate()

    def _invalidate(self) -> None:
        # Reload on the writer's thread (it already did blocking DB work), so
        # cached readers (maybe on the event loop) keep a usable snapshot and
        # never load synchronously, yet see the write once it returns.
        with self._lock:
            self._generation += 1
            generation = self._generation
        try:
            snapshot = _build_snapshot(self._repo)
        except Exception:
            logger.exception("TTS settings reload after write failed; refreshing later")
            with self._lock:
                if generation == self._generation:
                    self._loaded_at = float("-inf")
            return
        with self._lock:
            if generation == self._generation:
                self._snapshot = snapshot
                self._loaded_at = time.monotonic()

    def patch_settings(
        self, provider: str, delta: dict[str, Any]
    ) -> tuple[BaseModel, bool]:
        """Apply changed fields for one provider. Returns (settings, changed).

        Only keys whose value actually changes are written; a value equal to
        the model default deletes its row instead of storing it.
        """
        model = PROVIDER_SETTINGS.get(provider)
        if model is None:
            raise UnknownProvider(provider)
        patch = (
            settings_patch_model(provider)
            .model_validate(delta)
            .model_dump(exclude_unset=True)
        )
        current = self.snapshot(fresh=True).settings[provider]
        merged = model.model_validate({**current.model_dump(), **patch})
        defaults = model()
        upserts: dict[str, Any] = {}
        deletes: list[str] = []
        for key in patch:
            new = getattr(merged, key)
            if new == getattr(current, key):
                continue
            if new == getattr(defaults, key):
                deletes.append(key)
            else:
                upserts[key] = merged.model_dump(mode="json")[key]
        if not upserts and not deletes:
            return current, False
        self._repo.write_settings(provider, upserts, deletes)
        self._invalidate()
        return merged, True

    def put_voice(self, provider: str, voice_id: str, body: VoiceUpsert) -> TtsVoice:
        config_model = VOICE_CONFIG.get(provider)
        if config_model is None:
            raise UnknownProvider(provider)
        voice_id = voice_id.strip()
        if not voice_id:
            raise ValueError("voice id must not be empty")
        config = config_model.model_validate(body.config).model_dump(
            mode="json", exclude_none=True
        )
        if provider == "pocket" and voice_id != f"pocket:{config['voice_id']}":
            raise ValueError("Pocket catalog ID must be pocket:<worker voice_id>")
        if provider != "pocket" and voice_id.startswith("pocket:"):
            raise ValueError(
                "The pocket: voice namespace is reserved for cloned voices"
            )
        voice = TtsVoice(
            provider=provider,
            voice_id=voice_id,
            name=(body.name or "").strip() or voice_id,
            enabled=body.enabled,
            config=config,
        )
        self._repo.upsert_voice(voice)
        self._invalidate()
        return voice

    def delete_voice(self, provider: str, voice_id: str) -> bool:
        if provider not in VOICE_CONFIG:
            raise UnknownProvider(provider)
        deleted = self._repo.delete_voice(provider, voice_id)
        self._invalidate()
        return deleted


_store: TtsSettingsStore | None = None
_store_lock = threading.Lock()


def get_store() -> TtsSettingsStore:
    global _store
    with _store_lock:
        if _store is None:
            _store = TtsSettingsStore(PostgresRepository())
        return _store


def set_store(store: TtsSettingsStore | None) -> None:
    """Swap the process store (tests)."""
    global _store
    with _store_lock:
        _store = store
