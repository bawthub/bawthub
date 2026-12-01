"""Multi-provider TTS framework.

Public surface for the rest of the app. Concrete provider modules
(`moshi_provider`, future `azure_provider`, ...) live alongside this file but
should be imported through this package so the registry can keep them
swappable.
"""

from bawthub.tts.base_provider import (
    BaseTTSProvider,
    ProviderStatus,
    TTSAudioChunk,
    TTSMessage,
    TTSWordTiming,
    VoiceInfo,
    prepare_text_for_tts,
)
from bawthub.tts.registry import (
    TTSProviderRegistry,
    get_registry,
    initialize_registry,
    reset_registry,
)

# Concrete provider classes are NOT re-exported here — code that needs them
# should import from `bawthub.tts.moshi_provider` / `bawthub.tts.azure_provider`
# directly. Keeping this surface narrow lets us add new providers without
# expanding the public package API on every PR.

__all__ = [
    "BaseTTSProvider",
    "ProviderStatus",
    "TTSAudioChunk",
    "TTSMessage",
    "TTSProviderRegistry",
    "TTSWordTiming",
    "VoiceInfo",
    "get_registry",
    "initialize_registry",
    "prepare_text_for_tts",
    "reset_registry",
]
