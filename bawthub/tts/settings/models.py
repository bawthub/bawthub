"""TTS settings + voice models (TASK-946).

Single source of truth for every tunable's type, validation and default.
Storage (``store.py``) persists only values that differ from these
defaults, so changing a default here changes it everywhere that hasn't
been explicitly overridden.

Credentials never live here — they stay in env vars (AZURE_SPEECH_KEY,
XAI_API_KEY, ...).
"""

import os
import posixpath
from dataclasses import dataclass
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, create_model, model_validator

# ---------------------------------------------------------------------------
# Moshi (self-hosted Kyutai TTS). Rendered into tts.toml; changes need a TTS
# container restart to take effect.
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class MoshiFieldSpec:
    """UI metadata + range rules for one numeric Moshi knob."""

    key: str
    label: str
    description: str
    min_value: float | None
    max_value: float | None
    step: float | None
    allowed_values: tuple[float, ...] | None
    impact_low: str
    impact_high: str


CFG_COEF_ALLOWED_VALUES: tuple[float, ...] = (1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0)

MOSHI_FIELD_SPECS: tuple[MoshiFieldSpec, ...] = (
    MoshiFieldSpec(
        "temp",
        "Sampling Temperature",
        "Controls expressive variation in generated speech.",
        0.1,
        1.2,
        0.05,
        None,
        "More deterministic and flatter delivery.",
        "More expressive and varied, with higher artifact risk.",
    ),
    MoshiFieldSpec(
        "cfg_coef",
        "CFG Coefficient",
        "Strength of voice conditioning (discrete values only for this model).",
        1.0,
        4.0,
        0.5,
        CFG_COEF_ALLOWED_VALUES,
        "Looser adherence to target voice.",
        "Tighter voice match, but higher artifact chance.",
    ),
    MoshiFieldSpec(
        "padding_between",
        "Padding Between Words",
        "Extra spacing pressure between words.",
        0,
        4,
        1,
        None,
        "Faster, more connected speech.",
        "Clearer articulation with more pauses.",
    ),
    MoshiFieldSpec(
        "padding_bonus",
        "Padding Bonus",
        "Bias toward pad token; practical speed control.",
        -2.0,
        2.0,
        0.1,
        None,
        "Faster delivery.",
        "Slower delivery.",
    ),
    MoshiFieldSpec(
        "n_q",
        "Residual Quantizers (n_q)",
        "Audio fidelity/compute tradeoff.",
        8,
        32,
        1,
        None,
        "Lower quality, lower compute/latency.",
        "Higher quality, higher compute/latency.",
    ),
    MoshiFieldSpec(
        "max_padding",
        "Max Padding",
        "Upper cap for generated padding behavior.",
        0,
        16,
        1,
        None,
        "Tighter cadence.",
        "More room for pauses.",
    ),
    MoshiFieldSpec(
        "initial_padding",
        "Initial Padding",
        "Padding at the start of sequence.",
        0,
        8,
        1,
        None,
        "Faster utterance start.",
        "Softer/slower utterance entry.",
    ),
    MoshiFieldSpec(
        "final_padding",
        "Final Padding",
        "Padding near sequence end.",
        0,
        8,
        1,
        None,
        "Sharper stop.",
        "Smoother/slower tail.",
    ),
    MoshiFieldSpec(
        "interleaved_text_only",
        "Interleaved Text-Only",
        "Streaming behavior under partial text arrival.",
        0,
        4,
        1,
        None,
        "More eager speech generation.",
        "More conservative, waits for text context.",
    ),
    MoshiFieldSpec(
        "batch_size",
        "Batch Size",
        "Parallel slot count for TTS sessions.",
        1,
        16,
        1,
        None,
        "Lower throughput, often lower per-session latency.",
        "Higher throughput, may increase latency/VRAM.",
    ),
)


class MoshiFieldMeta(BaseModel):
    key: str
    label: str
    description: str
    min: float | None = None
    max: float | None = None
    step: float | None = None
    allowed_values: list[float] | None = None
    impact_low: str
    impact_high: str
    requires_restart: bool = True


def moshi_field_metadata() -> list[MoshiFieldMeta]:
    return [
        MoshiFieldMeta(
            key=s.key,
            label=s.label,
            description=s.description,
            min=s.min_value,
            max=s.max_value,
            step=s.step,
            allowed_values=list(s.allowed_values) if s.allowed_values else None,
            impact_low=s.impact_low,
            impact_high=s.impact_high,
        )
        for s in MOSHI_FIELD_SPECS
    ]


class _Settings(BaseModel):
    # Unknown keys are rejected so a typo never silently persists.
    model_config = ConfigDict(extra="forbid")


class MoshiSettings(_Settings):
    batch_size: int = 2
    voice_folder: str = "hf-snapshot://kyutai/tts-voices/**/*.safetensors"
    default_voice: str = "vctk/p233_023.wav"
    temp: float = 0.5
    cfg_coef: float = 2.5
    cfg_is_no_text: bool = True
    padding_between: int = 0
    padding_bonus: float = 0.0
    n_q: int = 24
    max_padding: int = 10
    initial_padding: int = 2
    final_padding: int = 5
    interleaved_text_only: int = 2
    # TASK-1678: stop Moshi TTS after this many idle minutes and start it again
    # on the next real use. 0 = never (always resident). Backend-only: it does
    # not reach tts.toml and needs no restart.
    idle_sleep_minutes: int = Field(default=0, ge=0, le=1440)

    @model_validator(mode="after")
    def _validate_ranges(self) -> "MoshiSettings":
        for spec in MOSHI_FIELD_SPECS:
            value = getattr(self, spec.key)
            if spec.min_value is not None and value < spec.min_value:
                raise ValueError(
                    f"{spec.key} is below minimum {spec.min_value}: {value}"
                )
            if spec.max_value is not None and value > spec.max_value:
                raise ValueError(
                    f"{spec.key} is above maximum {spec.max_value}: {value}"
                )
            if spec.allowed_values is not None and not any(
                abs(float(value) - c) < 1e-9 for c in spec.allowed_values
            ):
                allowed = ", ".join(str(v) for v in spec.allowed_values)
                raise ValueError(f"{spec.key} must be one of [{allowed}], got {value}")
        return self


# ---------------------------------------------------------------------------
# Cloud providers — applied per synthesis, no restart.
# ---------------------------------------------------------------------------


class AzureSettings(_Settings):
    """Global Azure behavior. Per-voice style/role lives on the voice row."""

    # Prosody — None = no override (plain-text streaming fast path). SSML
    # formats: relative ("+10%", "-2st"), absolute ("600Hz"), or named
    # constants (rate x-slow..x-fast; pitch x-low..x-high; volume silent..x-loud).
    default_rate: str | None = None
    default_pitch: str | None = None
    default_volume: str | None = None
    default_range: str | None = None
    silence_leading_ms: int | None = None
    silence_tailing_ms: int | None = None
    silence_sentence_boundary_ms: int | None = None
    # <break> strength: x-weak / weak / medium / strong / x-strong.
    break_strength: str | None = None
    # Audio post-processor: eq_car / eq_telecomhp8k.
    effect: str | None = None


class GrokSettings(_Settings):
    """Overrides for the env-driven Grok defaults (GROK_TTS_*)."""

    # 0 = quality (clean first chunk), 1 = low latency (~60 ms faster, crackle).
    latency_mode: int | None = Field(default=None, ge=0, le=1)
    # xAI-side number/date normalization; off by default (LLM already did it).
    text_normalization: bool | None = None
    # TASK-1728: provider status polls (/v1/tts/providers, voices) reuse the last xAI probe result this long (one
    # upstream GET per window, not per poll). A failure is cached only
    # briefly so a recovery shows up fast; a new outage shows within the TTL.
    probe_ttl_s: int = Field(default=60, ge=5, le=3600)
    probe_failure_ttl_s: int = Field(default=10, ge=1, le=300)


LIBRARY_ROOTS_ENV = "BAWTHUB_VOICE_LIBRARY_ROOTS"
POCKET_HOSTS_ENV = "BAWTHUB_POCKET_TTS_HOSTS"


def _allowed(env: str, default: str) -> set[str]:
    """Deployment allowlist: comma-separated ``env``, else ``default``."""
    raw = os.environ.get(env, "").strip() or default
    values = {v.strip() for v in raw.split(",") if v.strip()}
    if env == LIBRARY_ROOTS_ENV:
        return {posixpath.normpath(v) for v in values if v.startswith("/")}
    return {v.lower() for v in values}


def _inside(path: str, base: str) -> bool:
    return path == base or path.startswith(f"{base.rstrip('/')}/")


def library_root_allowed(root: str) -> bool:
    """``root`` lies inside an allowed root both as written and as resolved.

    The resolved check stops a link inside an allowed root from leading out of
    it; callers that open the library re-check, since links can change.
    """
    roots = _allowed(LIBRARY_ROOTS_ENV, "/voice-library")
    real = os.path.realpath(root)
    return any(_inside(root, a) for a in roots) and any(
        _inside(real, os.path.realpath(a)) for a in roots
    )


class PocketSettings(_Settings):
    """CPU worker and incremental-text policy; opt-in, applied per session."""

    enabled: bool = False
    service_url: str = "http://pocket-tts:8091"
    # Most text spoken in one go. Past about 200 characters Pocket splits it
    # itself, with an audible gap.
    segment_chars: int = Field(default=180, ge=40, le=500)
    # How long an unfinished sentence may hold up speech before it is cut at a
    # comma instead.
    flush_after_ms: int = Field(default=600, ge=50, le=2000)
    # Local reference WAVs Add Voice can browse by folder (TASK-2133), as seen
    # inside the voice backend. A missing folder just means "no local library".
    library_root: str = Field(default="/voice-library", min_length=1, max_length=512)

    @model_validator(mode="after")
    def _endpoint(self) -> "PocketSettings":
        if not self.library_root.startswith("/") or "\x00" in self.library_root:
            raise ValueError("library_root must be an absolute path")
        # TASK-2373: a settings write must not repoint the library at the
        # container's filesystem or the worker at an arbitrary host.
        root = posixpath.normpath(self.library_root)
        if not library_root_allowed(root):
            raise ValueError(
                f"library_root must be inside a folder listed in {LIBRARY_ROOTS_ENV}"
            )
        self.library_root = root
        from urllib.parse import urlsplit

        url = urlsplit(self.service_url)
        if (url.hostname or "").lower() not in _allowed(POCKET_HOSTS_ENV, "pocket-tts"):
            raise ValueError(f"service_url host must be listed in {POCKET_HOSTS_ENV}")
        if (
            url.scheme not in {"http", "https"}
            or not url.hostname
            or url.username
            or url.password
            or url.query
            or url.fragment
        ):
            raise ValueError(
                "service_url must be an HTTP(S) endpoint without credentials, query or fragment"
            )
        self.service_url = self.service_url.rstrip("/")
        return self


MIN_SPEED = 0.8
MAX_SPEED = 1.5


class PlaybackSettings(_Settings):
    """How every engine's speech is played; never needs an engine restart."""

    # Makeup gain for chat voice output; Moshi PCM peaks well below full-scale.
    chat_output_gain: float = Field(default=2.6, ge=0.5, le=4.0)
    # TASK-4962: the speech speed of every bot and voice with none of its own.
    speech_speed: float = Field(default=1.0, ge=MIN_SPEED, le=MAX_SPEED)


# ---------------------------------------------------------------------------
# Voices — one TtsVoice row per curated voice; `config` shape per provider.
# ---------------------------------------------------------------------------


class _VoiceConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")


class MoshiMixSource(BaseModel):
    path: str = Field(min_length=1, max_length=512)
    weight: float = Field(gt=0, le=1)


class MoshiVoiceConfig(_VoiceConfig):
    path_on_server: str
    description: str | None = None
    # Embedding added to the server's voice folder by hand, not published on
    # HF; skips the embedding check (see moshi_embeddings.local_voice_paths).
    # None (not False) so ordinary rows keep their stored shape.
    local: bool | None = None
    # TASK-3472: a mixed voice. Its embedding is blended from these source
    # voices on each request (moshi_mix), so path_on_server is only an id.
    mix: list[MoshiMixSource] | None = None
    # TASK-3838: playback speed at the same pitch; None follows
    # PlaybackSettings.speech_speed, so 1.0 is a choice of its own.
    speed: float | None = Field(default=None, ge=MIN_SPEED, le=MAX_SPEED)
    # TASK-4742: said by whoever saved the voice; wins over the scan's label.
    gender: Literal["female", "male"] | None = None

    @model_validator(mode="after")
    def _strip(self) -> "MoshiVoiceConfig":
        self.path_on_server = self.path_on_server.strip()
        if not self.path_on_server:
            raise ValueError("path_on_server must not be empty")
        if self.mix is not None and not 2 <= len(self.mix) <= 3:
            raise ValueError("a mix needs 2 or 3 source voices")
        return self


class AzureVoiceConfig(_VoiceConfig):
    """Per-voice Azure SSML tuning. All None = streaming fast path."""

    # A slot from the voice's published style_list.
    style: str | None = None
    # 0.01 .. 2.0; None = Azure default (1.0).
    style_degree: float | None = Field(default=None, ge=0.01, le=2.0)
    # Honored only on voices that publish RolePlayList.
    role: str | None = None


class PocketVoiceConfig(_VoiceConfig):
    """Immutable worker registration receipt, not a local file path."""

    voice_id: str = Field(pattern=r"^[a-z][a-z0-9_-]{0,63}$")
    source_sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    state_sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    model_revision: str = Field(min_length=1, max_length=128)
    source_label: str = Field(min_length=1, max_length=256)
    source_kind: str | None = Field(
        default=None, pattern=r"^(published_preset_embedding|bundled_preset_state)$"
    )
    # TASK-4742: not from the worker, but said by whoever saved the voice.
    gender: Literal["female", "male"] | None = None


class PlainVoiceConfig(_VoiceConfig):
    """Providers with no per-voice tuning."""


class TtsVoice(BaseModel):
    provider: str
    voice_id: str
    name: str
    enabled: bool = True
    config: dict[str, Any] = Field(default_factory=dict)


class VoiceUpsert(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str | None = None
    enabled: bool = True
    config: dict[str, Any] = Field(default_factory=dict)


# ---------------------------------------------------------------------------
# Registries — the only place providers are enumerated.
# ---------------------------------------------------------------------------

PROVIDER_SETTINGS: dict[str, type[_Settings]] = {
    "moshi": MoshiSettings,
    "azure": AzureSettings,
    "grok": GrokSettings,
    "pocket": PocketSettings,
    "playback": PlaybackSettings,
}

SETTINGS_PROVIDER: dict[type[_Settings], str] = {
    m: p for p, m in PROVIDER_SETTINGS.items()
}

# Providers that own a curated voice list ("playback" does not).
VOICE_CONFIG: dict[str, type[_VoiceConfig]] = {
    "moshi": MoshiVoiceConfig,
    "azure": AzureVoiceConfig,
    "grok": PlainVoiceConfig,
    "pocket": PocketVoiceConfig,
}


def settings_patch_model(provider: str) -> type[BaseModel]:
    """Partial model for PATCH bodies: every field optional, unknown keys rejected."""
    model = PROVIDER_SETTINGS[provider]
    fields: dict[str, Any] = {
        k: (f.annotation | None, None)
        for k, f in model.model_fields.items()
        if f.annotation is not None
    }
    return create_model(
        f"{model.__name__}Patch",
        __config__=ConfigDict(extra="forbid"),
        **fields,
    )
