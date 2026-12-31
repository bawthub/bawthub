"""Resident Pocket runtime and immutable reference/voice-state store.

No Pocket/Torch imports occur until environment and CPU limits have been configured.
"""

import hashlib
import io
import json
import os
import re
import tempfile
import threading
import time
from pathlib import Path

MODEL_REVISION = "983151f13aaeab1b13c1e5e3c2c383d49a9edf3f"
MODEL_WEIGHTS = (
    f"hf://kyutai/pocket-tts/languages/english/model.safetensors@{MODEL_REVISION}"
)
# Preset states were published for the non-cloning weights, not for the gated
# cloning checkpoint. Never mix the two state/model families.
PRESET_REVISION = "e7205b6ee50e654a5ea19f0e9df2b0813b05e921"
PRESET_STATE_REVISION = "4e1e0a3e611c51c0b4ed8174fc10f32a54644303"
PRESET_REPOSITORY = "kyutai/pocket-tts-without-voice-cloning"
PRESET_WEIGHTS = (
    f"hf://{PRESET_REPOSITORY}/languages/english/model.safetensors@{PRESET_REVISION}"
)
PRESET_VOICE = "alba"
PRESET_STATE_FILE = f"languages/english/embeddings/{PRESET_VOICE}.safetensors"
PRESET_STATE_SHA256 = "d291428b416d6c36a1de7835e51dbe1e334b75e5af512bb18dd23a1047fe8f3b"
PACKAGE_VERSION = "3.3.0"
# Cloning mode keeps the default voice: Alba is registered from Kyutai's public
# (ungated) reference recording, pinned by revision and content hash (TASK-2664).
ALBA_REFERENCE_REPOSITORY = "kyutai/tts-voices"
ALBA_REFERENCE_REVISION = "323332d33f997de8394f24a193e1a76df720e01a"
ALBA_REFERENCE_FILE = "alba-mackenna/casual.wav"
ALBA_REFERENCE_SHA256 = (
    "46264e83cb99115c3d210260e029117566d9c64f20266d10daa78107759ede3e"
)
# BawtHub's own voices as pre-built states, so preset installs (no gated
# cloning weights) speak them too (TASK-3569). Built by the cloning model from
# bawthub/tts/house_voices/*.wav; the two checkpoints differ only in the Mimi
# encoder, which a saved state never uses, so the state runs on either.
BUNDLED_DIR = Path(__file__).with_name("presets")
BUNDLED_PRESETS = {
    "bawthub-female": "a2ba92bb6aeab669ea66737068b10bc2e2beb6d3886e656fe36cfa867cd1522a",
    "bawthub-male": "dc21251ec1f77500b5a16ee352a5794077071d47734bbd01f09e397992752109",
}
BUNDLED_KIND = "bundled_preset_state"
CLONING_REPOSITORY = "kyutai/pocket-tts"
VOICE_ID = re.compile(r"^[a-z][a-z0-9_-]{0,63}$")
MAX_REFERENCE_BYTES = 20 * 1024 * 1024


class PocketUnavailable(RuntimeError):
    pass


class InvalidReference(ValueError):
    pass


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def configure_environment(cache_dir: Path, token_file: Path | None) -> None:
    """Process environment that Hugging Face Hub and Torch read at import time.

    Called before anything imports huggingface_hub (token check, checkpoint size,
    model load), in every mode: the hub caches these values on first import.
    """
    # Override ambient HF_HOME so model tokens and blobs remain in an explicit
    # writable cache, never in the shared project environment.
    os.environ["HF_HOME"] = str(Path(cache_dir).resolve())
    os.environ["HF_HUB_CACHE"] = str((Path(cache_dir) / "hub").resolve())
    # The gated cloning weights download with the owner's own token, read from
    # its private file by huggingface_hub; the value never enters env. Set
    # whether or not the file exists yet.
    if token_file:
        os.environ["HF_TOKEN_PATH"] = str(Path(token_file).resolve())
    os.environ["CUDA_VISIBLE_DEVICES"] = ""
    os.environ["OMP_NUM_THREADS"] = "2"
    os.environ["MKL_NUM_THREADS"] = "2"


_torch_configured = False


def _configure_torch(torch) -> None:
    """Process-global Torch setup; set_num_interop_threads allows one call."""
    global _torch_configured
    if not _torch_configured:
        # TASK-5062: oneDNN keeps hundreds of MB after the first reply, a different
        # amount each start. Torch's own kernels speak as fast and keep nothing.
        torch.backends.mkldnn.set_flags(False)
        torch.set_num_threads(2)
        torch.set_num_interop_threads(1)
        _torch_configured = True


class PocketRuntime:
    def __init__(
        self,
        cache_dir: Path,
        voices_dir: Path,
        *,
        mode="cloning",
        model=None,
        export=None,
        preset_state: Path | None = None,
        token_file: Path | None = None,
    ):
        if mode not in ("cloning", "preset"):
            raise ValueError("Pocket mode must be cloning or preset")
        self.mode = mode
        self.cache_dir = Path(cache_dir)
        self.voices_dir = Path(voices_dir)
        self.model = model
        self._export = export
        self._preset_state = preset_state
        self.token_file = Path(token_file) if token_file else None
        self.states: dict[str, object] = {}
        self.metadata: dict[str, dict] = {}
        # Pocket's model is explicitly not thread-safe; registration shares this slot.
        self.slot = threading.Lock()
        # Guards the stored files and their loaded copies: a voice is never deleted
        # halfway through being loaded or saved.
        self.files = threading.Lock()
        self.error: str | None = None

    def start(self):
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        self.voices_dir.mkdir(parents=True, exist_ok=True)
        # An injected model (tests, embedding) manages its own voices.
        loaded_here = self.model is None
        if loaded_here:
            configure_environment(self.cache_dir, self.token_file)
            import importlib.metadata

            import torch
            import yaml
            from pocket_tts import TTSModel, export_model_state
            from pocket_tts.utils.config import CONFIGS_DIR

            if importlib.metadata.version("pocket-tts") != PACKAGE_VERSION:
                raise PocketUnavailable("Pocket package version is not the tested pin")
            _configure_torch(torch)
            config = yaml.safe_load((CONFIGS_DIR / "english.yaml").read_text())
            if (
                config.get("weights_path") != MODEL_WEIGHTS
                or config["mimi"]["sample_rate"] != 24000
            ):
                raise PocketUnavailable(
                    "Pocket model config/revision differs from tested pin"
                )
            # Pocket catches download errors and substitutes non-cloning weights.
            # Explicit mode selection disables that silent fallback in BOTH modes.
            config["weights_path_without_voice_cloning"] = None
            if self.mode == "preset":
                config["weights_path"] = PRESET_WEIGHTS
            config_path = self.cache_dir / f"english-{self.mode}.yaml"
            config_path.write_text(yaml.safe_dump(config))
            self.model = TTSModel.load_model(config=config_path)
            if self.mode == "preset":
                # pocket-tts only clears has_voice_cloning when IT falls back to
                # the non-cloning weights. We disabled that fallback and load
                # those weights explicitly, so record the capability we chose;
                # otherwise every fresh preset worker refuses to start (TASK-1134).
                self.model.has_voice_cloning = False
            self._export = export_model_state
        if str(self.model.device).split(":")[0] != "cpu":
            raise PocketUnavailable("Pocket CPU worker loaded a non-CPU model")
        if self.model.has_voice_cloning != (self.mode == "cloning"):
            raise PocketUnavailable("Pocket model does not match explicit voice mode")
        if self.model.sample_rate != 24000:
            raise PocketUnavailable("Unexpected Pocket output sample rate")
        if self.mode == "preset":
            self._load_preset()
        else:
            with self.files:
                self._load_voices()
            if loaded_here:
                self._ensure_alba()
        self.error = None

    def _ensure_alba(self):
        """Register the default voice in cloning mode from its pinned public reference."""
        if PRESET_VOICE in self.states:
            return
        manifest = self.voices_dir / f"{PRESET_VOICE}.json"
        if manifest.exists():
            # Registered but unloadable (integrity or version): keep its files for
            # provenance under a dated name and register the default afresh.
            stamp = time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())
            for suffix in (".json", ".wav", ".safetensors"):
                old = self.voices_dir / f"{PRESET_VOICE}{suffix}"
                if old.exists():
                    os.replace(
                        old, self.voices_dir / f"{PRESET_VOICE}.invalid-{stamp}{suffix}"
                    )
        from huggingface_hub import hf_hub_download

        path = Path(
            hf_hub_download(
                repo_id=ALBA_REFERENCE_REPOSITORY,
                filename=ALBA_REFERENCE_FILE,
                revision=ALBA_REFERENCE_REVISION,
                cache_dir=self.cache_dir / "hub",
            )
        )
        reference = path.read_bytes()
        if sha256(reference) != ALBA_REFERENCE_SHA256:
            raise PocketUnavailable("Alba reference recording does not match its pin")
        self.register(
            PRESET_VOICE,
            reference,
            f"Kyutai published reference {ALBA_REFERENCE_REPOSITORY}/"
            f"{ALBA_REFERENCE_FILE}@{ALBA_REFERENCE_REVISION}",
            consent_attested=True,
        )

    @property
    def model_revision(self) -> str:
        return PRESET_REVISION if self.mode == "preset" else MODEL_REVISION

    def _load_preset(self):
        # The publisher's pretrained embedding is for non-cloning weights only.
        # No recording is fetched or represented as consent-attested.
        if self._preset_state is None:
            from huggingface_hub import hf_hub_download

            self._preset_state = Path(
                hf_hub_download(
                    repo_id=PRESET_REPOSITORY,
                    filename=PRESET_STATE_FILE,
                    revision=PRESET_STATE_REVISION,
                )
            )
        if not self._preset_state.is_file():
            raise PocketUnavailable("Published preset embedding unavailable")
        state_sha = sha256(self._preset_state.read_bytes())
        if state_sha != PRESET_STATE_SHA256:
            raise PocketUnavailable("Published preset embedding does not match its pin")
        self.states[PRESET_VOICE] = self.model.get_state_for_audio_prompt(
            self._preset_state
        )
        self.metadata[PRESET_VOICE] = {
            "voice_id": PRESET_VOICE,
            "source_label": f"Kyutai published preset embedding @{PRESET_STATE_REVISION}",
            "source_kind": "published_preset_embedding",
            "source_sha256": state_sha,
            "state_sha256": state_sha,
            "model_revision": PRESET_REVISION,
            "pocket_version": PACKAGE_VERSION,
            "consent_attested": False,
            "available": True,
        }
        self._load_bundled()

    def _load_bundled(self):
        """BawtHub's own voices; one missing or altered file is skipped, not fatal."""
        for voice_id, pin in BUNDLED_PRESETS.items():
            path = BUNDLED_DIR / f"{voice_id}.safetensors"
            meta = {"voice_id": voice_id, "source_kind": BUNDLED_KIND}
            try:
                state_sha = sha256(path.read_bytes())
                if state_sha != pin:
                    raise ValueError("bundled voice state does not match its pin")
                self.states[voice_id] = self.model.get_state_for_audio_prompt(path)
                meta.update(
                    source_label=f"BawtHub house voice state {voice_id}",
                    source_sha256=state_sha,
                    state_sha256=state_sha,
                    model_revision=PRESET_REVISION,
                    pocket_version=PACKAGE_VERSION,
                    consent_attested=False,
                    available=True,
                )
            except Exception as exc:
                meta.update(available=False, reason=str(exc))
            self.metadata[voice_id] = meta

    def _load_voices(self):
        for path in self.voices_dir.glob("*.json"):
            voice_id = path.stem
            if not VOICE_ID.fullmatch(voice_id) or path.is_symlink():
                continue
            meta = {"voice_id": voice_id}
            try:
                meta = json.loads(path.read_text())
                if (
                    not isinstance(meta, dict)
                    or meta["voice_id"] != voice_id
                    or meta["model_revision"] != MODEL_REVISION
                    or meta["pocket_version"] != PACKAGE_VERSION
                ):
                    raise ValueError("voice-state model version mismatch")
                source = self.voices_dir / f"{voice_id}.wav"
                state = self.voices_dir / f"{voice_id}.safetensors"
                if (
                    source.is_symlink()
                    or state.is_symlink()
                    or sha256(source.read_bytes()) != meta["source_sha256"]
                    or sha256(state.read_bytes()) != meta["state_sha256"]
                ):
                    raise ValueError("reference/state integrity check failed")
                self.states[voice_id] = self.model.get_state_for_audio_prompt(state)
                meta["available"] = True
            except Exception as exc:
                # Invalid safetensors may raise their own exception class. Preserve
                # provenance but do not take the entire worker down for one voice.
                meta = {
                    **(meta if isinstance(meta, dict) else {"voice_id": voice_id}),
                    "voice_id": voice_id,
                    "available": False,
                    "reason": str(exc),
                }
            self.metadata[voice_id] = meta

    def list_voices(self) -> list[dict]:
        return [meta.copy() for _, meta in sorted(self.metadata.copy().items())]

    def remove(self, voice_id: str) -> None:
        """Permanently delete a voice's recording, state and manifest.

        Already gone is success, so a delete that failed partway can be retried.
        The recording goes last: it is the one file that can't be made again.
        Works in either mode; the engine's own preset states are not files here
        and stay loaded. Raises OSError when a file can't be deleted.
        """
        if not VOICE_ID.fullmatch(voice_id):
            raise InvalidReference("voice_id must be a simple lowercase identifier")
        if voice_id == PRESET_VOICE:
            raise InvalidReference("the engine's default voice can't be deleted")
        with self.files:
            for suffix in (".safetensors", ".json", ".wav"):
                (self.voices_dir / f"{voice_id}{suffix}").unlink(missing_ok=True)
            if self.metadata.get(voice_id, {}).get("source_kind") != BUNDLED_KIND:
                self.states.pop(voice_id, None)
                self.metadata.pop(voice_id, None)

    def _validate_reference(self, reference: bytes):
        """Reject anything that is not a usable 3–30s WAV; return its soundfile info."""
        if (
            len(reference) > MAX_REFERENCE_BYTES
            or not reference.startswith(b"RIFF")
            or reference[8:12] != b"WAVE"
        ):
            raise InvalidReference("reference must be a WAV no larger than 20 MiB")
        import numpy as np
        import soundfile as sf

        try:
            info = sf.info(io.BytesIO(reference))
            if (
                info.samplerate < 8000
                or info.samplerate > 96000
                or info.channels not in (1, 2)
                or not 3 <= info.duration <= 30
            ):
                raise InvalidReference("WAV must be 3–30s, mono/stereo, 8–96kHz")
            samples, _ = sf.read(io.BytesIO(reference), dtype="float32", always_2d=True)
            if (
                not np.isfinite(samples).all()
                or np.max(np.abs(samples)) < 0.001
                or np.max(np.abs(samples)) >= 0.995
            ):
                raise InvalidReference(
                    "WAV contains silence, non-finite samples, or clipping"
                )
        except (RuntimeError, ValueError) as exc:
            if isinstance(exc, InvalidReference):
                raise
            raise InvalidReference("Invalid WAV recording") from exc
        return info

    def _require_cloning(self):
        if (
            self.mode != "cloning"
            or self.model is None
            or not self.model.has_voice_cloning
        ):
            raise PocketUnavailable("Cloning is unavailable in this worker mode")

    def preview_state(self, reference: bytes) -> object:
        """Voice state for a reference, held only in memory (TASK-1797).

        Pocket reads the prompt from a path, so the WAV touches a private temp
        file that is removed before this returns. Nothing reaches voices_dir,
        states or metadata; the caller holds the model slot.
        """
        self._validate_reference(reference)
        self._require_cloning()
        fd, name = tempfile.mkstemp(prefix=".preview-", suffix=".wav")
        path = Path(name)
        try:
            with os.fdopen(fd, "wb") as handle:
                handle.write(reference)
            return self.model.get_state_for_audio_prompt(path)
        finally:
            path.unlink(missing_ok=True)

    def register(
        self, voice_id: str, reference: bytes, source_label: str, consent_attested: bool
    ) -> dict:
        if not VOICE_ID.fullmatch(voice_id):
            raise InvalidReference("voice_id must be a simple lowercase identifier")
        if not consent_attested or not source_label.strip() or len(source_label) > 256:
            raise InvalidReference(
                "source_label and explicit consent attestation are required"
            )
        info = self._validate_reference(reference)
        self._require_cloning()
        self.voices_dir.mkdir(parents=True, exist_ok=True)
        # No overwrite of a previously approved recording, even when the state is bad.
        if any(
            (self.voices_dir / f"{voice_id}{suffix}").exists()
            for suffix in (".wav", ".json", ".safetensors")
        ):
            raise FileExistsError("voice_id already registered; use a new ID")
        tmp_paths = []
        try:
            for suffix in (".wav", ".safetensors", ".json"):
                fd, name = tempfile.mkstemp(
                    prefix=f".{voice_id}-", suffix=suffix, dir=self.voices_dir
                )
                os.close(fd)
                tmp_paths.append(Path(name))
            source_path, state_path, meta_path = tmp_paths
            source_path.write_bytes(reference)
            state = self.model.get_state_for_audio_prompt(source_path)
            self._export(state, state_path)
            state_hash = sha256(state_path.read_bytes())
            meta = {
                "voice_id": voice_id,
                "source_label": source_label.strip(),
                "source_sha256": sha256(reference),
                "state_sha256": state_hash,
                "model_revision": MODEL_REVISION,
                "pocket_version": PACKAGE_VERSION,
                "sample_rate": info.samplerate,
                "channels": info.channels,
                "duration_seconds": round(info.duration, 3),
                "consent_attested": True,
                "available": True,
            }
            meta_path.write_text(json.dumps(meta, indent=2) + "\n")
            # Manifest goes last: interrupted registration cannot advertise partial data.
            with self.files:
                for path, suffix in (
                    (source_path, ".wav"),
                    (state_path, ".safetensors"),
                    (meta_path, ".json"),
                ):
                    os.replace(path, self.voices_dir / f"{voice_id}{suffix}")
                self.states[voice_id] = state
                self.metadata[voice_id] = meta
            return meta.copy()
        finally:
            for path in tmp_paths:
                path.unlink(missing_ok=True)

    def synthesize(self, voice_id: str, text: str, stop: threading.Event):
        if voice_id not in self.states:
            raise KeyError("Voice unavailable or incompatible")
        yield from self.synthesize_state(self.states[voice_id], text, stop)

    def synthesize_state(self, state: object, text: str, stop: threading.Event):
        # copy_state=True keeps the prepared cached state immutable across requests.
        yield from self.model.generate_audio_stream(
            state, text, copy_state=True, stop=stop
        )
