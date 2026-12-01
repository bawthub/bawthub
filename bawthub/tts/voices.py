import logging
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, Field
from ruamel.yaml import YAML

from bawthub.tts.freesound_download import FreesoundVoiceSource

logger = logging.getLogger(__name__)


class FileVoiceSource(BaseModel):
    """Moshi file-based voice — references a `.safetensors`/`.wav` on the
    moshi-server's voice volume."""

    source_type: Literal["file"] = "file"
    path_on_server: str
    description: str | None = None
    description_link: str | None = None


# ---- Multi-provider voice sources (TASK-173) ------------------------------
#
# Each cloud provider gets its own discriminated `source` variant so the
# admin storage layer can describe ANY voice — Azure neural voice, OpenAI
# TTS voice, xAI/Grok voice — using the same `VoiceSample` envelope.
# Provider routing happens off `source_type`.


class AzureVoiceSource(BaseModel):
    """Azure Cognitive Services neural voice."""

    source_type: Literal["azure"] = "azure"
    voice_name: str  # canonical short name, e.g. "en-US-JennyNeural"
    locale: str | None = None  # "en-US", "ja-JP", ...
    gender: Literal["Male", "Female", "Neutral"] | None = None
    voice_type: str | None = None  # "Neural", "NeuralHD", ...
    sample_rate_hertz: int | None = None
    style_list: list[str] = Field(default_factory=list)
    description: str | None = None


class GrokVoiceSource(BaseModel):
    """xAI/Grok TTS voice."""

    source_type: Literal["grok"] = "grok"
    voice_name: str
    model: str | None = None
    description: str | None = None


class OpenAIVoiceSource(BaseModel):
    """OpenAI TTS voice (alloy, echo, fable, onyx, nova, shimmer, ...)."""

    source_type: Literal["openai"] = "openai"
    voice_name: str
    model: str | None = None  # e.g. "tts-1", "tts-1-hd"
    description: str | None = None


# Provider name each source variant routes to. Centralized so the registry
# and admin layer agree on routing without re-introspecting types.
SOURCE_TYPE_TO_PROVIDER: dict[str, str] = {
    "file": "moshi",
    "freesound": "moshi",
    "azure": "azure",
    "grok": "grok",
    "openai": "openai",
}


VoiceSourceUnion = (
    FreesoundVoiceSource
    | FileVoiceSource
    | AzureVoiceSource
    | GrokVoiceSource
    | OpenAIVoiceSource
)


class VoiceSample(BaseModel):
    # `extra="ignore"` instead of `forbid` so admin state files written by
    # an older version (lacking provider-specific fields) can still load
    # against newer releases.
    model_config = {"extra": "ignore"}

    id: str
    name: str | None = None
    comment: str | None = None
    good: bool | None = None
    source: VoiceSourceUnion = Field(discriminator="source_type")


class VoiceList:
    def __init__(self):
        self.path = Path(__file__).parents[2] / "voices.yaml"
        with self.path.open() as f:
            self.voices = [VoiceSample(**sound) for sound in YAML().load(f)]
