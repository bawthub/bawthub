"""The voice service's hand-written SQL must match Prisma's tables.

Prisma owns the tables; a renamed column would otherwise only show up as every
voice quietly falling back to default settings.
"""

import re
from pathlib import Path
from typing import Any

import pytest

from bawthub.tts.settings.models import TtsVoice
from bawthub.tts.settings.store import PostgresRepository
from bawthub.voice_filter import PostgresProfileStore, VoiceProfile

SCHEMA = Path(__file__).resolve().parents[1] / "frontend" / "prisma" / "schema.prisma"
KEYWORDS = set(
    "select from insert into values on conflict do update set delete where and "
    "order by any now excluded jsonb s".split()
)


def columns(table: str) -> set[str]:
    body = re.search(rf"^model {table} \{{\n(.*?)^\}}", SCHEMA.read_text(), re.M | re.S)
    assert body, f"no Prisma model {table}"
    assert "@map" not in body[1], "mapped names aren't compared here"
    return {
        line.split()[0]
        for line in body[1].splitlines()
        if line.strip() and not line.strip().startswith(("//", "@@"))
    }


class Recorder:
    """A connection that keeps each statement and returns no rows."""

    rowcount = 0

    def __init__(self) -> None:
        self.statements: list[str] = []

    def __enter__(self) -> "Recorder":
        return self

    def __exit__(self, *_exc: object) -> None:
        return None

    def transaction(self) -> "Recorder":
        return self

    def execute(self, sql: str, _params: object = None) -> "Recorder":
        self.statements.append(sql)
        return self

    def fetchall(self) -> list[Any]:
        return []

    def fetchone(self) -> None:
        return None


def test_every_column_the_voice_service_names_exists(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    db = Recorder()
    monkeypatch.setattr(PostgresRepository, "_connect", lambda _self: db)
    monkeypatch.setattr(PostgresProfileStore, "_connect", lambda _self: db)
    repo, profiles = PostgresRepository(), PostgresProfileStore()
    repo.load_settings()
    repo.load_voices()
    repo.write_settings("pocket", {"enabled": True}, ["segment_chars"])
    repo.upsert_voice(TtsVoice(provider="pocket", voice_id="kim", name="Kim"))
    repo.delete_voice("pocket", "kim")
    profiles.load("user-a")
    profiles.save("user-a", VoiceProfile(embedding=[0.0], seconds=1.0))  # type: ignore[arg-type]
    profiles.delete("user-a")

    assert len(db.statements) == 9
    for sql in db.statements:
        table = re.search(r'(?:FROM|INTO) "(\w+)"', sql)
        assert table, sql
        named = set(re.findall(r"[A-Za-z]\w*", sql)) - {table[1]}
        named = {word for word in named if word.lower() not in KEYWORDS}
        assert named and named <= columns(table[1]), sql
