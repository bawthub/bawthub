import os
from pathlib import Path

from bawthub.websocket_utils import http_to_ws

HEADERS = {"kyutai-api-key": "public_token"}

# The defaults are already ws://, but make the env vars support http:// and https://
STT_SERVER = http_to_ws(os.environ.get("BAWTHUB_STT_URL", "ws://localhost:8090"))
STT_PROVIDER = os.environ.get("BAWTHUB_STT_PROVIDER", "moshi")
NATIVE_STT_PROVIDER = "kyutai-mlx"
if STT_PROVIDER not in ("moshi", "vosk", "whisper", NATIVE_STT_PROVIDER):
    raise ValueError("BAWTHUB_STT_PROVIDER must be moshi, vosk, whisper or kyutai-mlx")
STT_FALLBACK_SERVER = (
    http_to_ws(os.environ.get("BAWTHUB_STT_FALLBACK_URL", "ws://cpu-stt:8080"))
    if STT_PROVIDER == NATIVE_STT_PROVIDER
    else None
)
# Recognizers that publish only finalized utterances (no streaming words):
# the handler flushes them with a marker and guards empty utterances.
FINAL_ONLY_STT_PROVIDERS = ("vosk", "whisper")
# TASK-2612: providers whose words carry sentence punctuation.
PUNCTUATING_STT_PROVIDERS = ("moshi", "whisper", NATIVE_STT_PROVIDER)
# Recognizers that run on the GPU and must hold the voice handoff claim.
GPU_STT_PROVIDERS = ("moshi", "whisper")
TTS_SERVER = http_to_ws(os.environ.get("BAWTHUB_TTS_URL", "ws://localhost:8089"))
LLM_SERVER = os.environ.get("BAWTHUB_LLM_URL", "http://localhost:8642")
LLM_MODEL = os.environ.get("BAWTHUB_LLM_MODEL")
LLM_API_KEY = os.environ.get("BAWTHUB_LLM_API_KEY")

# Optional override for the TTS provider registry: when set, the named
# provider wins voice routing for IDs not in any catalog AND for "no voice
# selected" requests. Valid values are provider_name strings (e.g. "azure",
# "moshi", "grok", "openai"). Unknown names are ignored with a warning at
# registry boot.
TTS_DEFAULT_PROVIDER = os.environ.get("BAWTHUB_TTS_DEFAULT_PROVIDER")
POCKET_PRESET_ID = "alba"
POCKET_PRESET_VOICE_ID = f"pocket:{POCKET_PRESET_ID}"

SPEECH_TO_TEXT_PATH = "/api/asr-streaming"
TEXT_TO_SPEECH_PATH = "/api/tts_streaming"

repo_root = Path(__file__).parents[1]


SAMPLE_RATE = 24000
SAMPLES_PER_FRAME = 1920
FRAME_TIME_SEC = SAMPLES_PER_FRAME / SAMPLE_RATE  # 0.08
# TODO: make it so that we can read this from the ASR server?
STT_DELAY_SEC = 0.5
# Moshi can name the last word (a number most of all) this long after it was said.
# When the caller stops the audio right on it, pad this much silence as well; the
# recognizer reads silence far faster than real time (this took 0.2-0.4 s).
STT_LAST_WORD_SEC = 1.6

# Pause / end-of-turn detection tuning (TASK-298 — robust endpointing).
#
# The pause score is an EMA over Moshi's pause probability (prs[2]). A turn is
# only ended when ALL of the following hold (see handler.determine_pause):
#   1. EMA pause score        >  PAUSE_THRESHOLD
#   2. wall-clock silence      >= MIN_SILENCE_BEFORE_PAUSE_SEC  (sustained pause)
#   3. committed speech         : >= MIN_SPEECH_WORDS words AND >= MIN_SPEECH_SEC
#
# - PAUSE_THRESHOLD: Higher = requires more confidence the user stopped (0.0-1.0).
# - PAUSE_ATTACK_TIME: EMA smoothing for speaking->pause. LARGER = the score
#   climbs slowly, so brief inter-word gaps don't read as end-of-turn. The old
#   0.01s made the EMA react in ~10ms, so every micro-gap fired a turn.
# - PAUSE_RELEASE_TIME: EMA smoothing for pause->speaking. SMALL = the score
#   drops fast once speech resumes, cancelling a tentative end-of-turn quickly
#   (also keeps barge-in / interruption detection responsive).
# - MIN_SILENCE_BEFORE_PAUSE_SEC: wall-clock silence since the last ASR word
#   required IN ADDITION to the EMA threshold (hysteresis / sustained pause).
# - MIN_SPEECH_SEC / MIN_SPEECH_WORDS: minimum committed speech before a turn
#   may end, so a single stray word / blip can't commit a turn on its own.
# All are env-overridable for live tuning without a code change.
PAUSE_THRESHOLD = float(os.environ.get("BAWTHUB_PAUSE_THRESHOLD", "0.7"))
PAUSE_ATTACK_TIME = float(os.environ.get("BAWTHUB_PAUSE_ATTACK_TIME", "0.30"))
PAUSE_RELEASE_TIME = float(os.environ.get("BAWTHUB_PAUSE_RELEASE_TIME", "0.08"))
MIN_SILENCE_BEFORE_PAUSE_SEC = float(
    os.environ.get("BAWTHUB_MIN_SILENCE_BEFORE_PAUSE_SEC", "0.8")
)
# TASK-2612: when the last ASR word does not end a sentence (no . ? !, or a
# trailing ellipsis), the user is usually mid-thought. Require this longer
# silence before ending the turn so one sentence with a pause stays one message.
MIN_SILENCE_INCOMPLETE_SEC = float(
    os.environ.get("BAWTHUB_MIN_SILENCE_INCOMPLETE_SEC", "2.0")
)
# TASK-4142: no sentence stops on "a", "the" or "because", so after one of those
# the caller is thinking, and the turn waits this long.
MIN_SILENCE_UNFINISHED_SEC = float(
    os.environ.get("BAWTHUB_MIN_SILENCE_UNFINISHED_SEC", "5.0")
)
# TASK-4142: while the mic still hears the caller's voice the turn stays open,
# even if the recognizer has written nothing, for at most this much longer.
VOICE_WITHOUT_WORDS_MAX_SEC = 4.0
# TASK-2963: a punctuating STT turn shorter than this many words waits
# MIN_SILENCE_INCOMPLETE_SEC even after a full stop (a breath after "I.").
SHORT_TURN_WORDS = int(os.environ.get("BAWTHUB_SHORT_TURN_WORDS", "3"))
# TASK-2785: after the turn ends, the finished transcription waits this long on
# screen before it is sent, so the caller can cancel or edit a bad one. The
# client may set its own value per call (session review_seconds); 0 = off.
REVIEW_BEFORE_SEND_SEC = float(os.environ.get("BAWTHUB_REVIEW_BEFORE_SEND_SEC", "3.0"))
MIN_SPEECH_SEC = float(os.environ.get("BAWTHUB_MIN_SPEECH_SEC", "0.3"))
MIN_SPEECH_WORDS = int(os.environ.get("BAWTHUB_MIN_SPEECH_WORDS", "1"))

# TASK-3030: a pause score below this during review means the caller resumed
# talking (the same level that lets voice activity cut off a reply).
SPEECH_RESUMED_PREDICTION = 0.4
