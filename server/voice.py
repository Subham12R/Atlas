"""
Voice-typing transcription -- backed by Groq's Whisper API
(https://console.groq.com/docs/speech-to-text), which serves whisper-large-v3-turbo
over an OpenAI-compatible multipart endpoint.
"""
from __future__ import annotations

import base64

import httpx

_URL = "https://api.groq.com/openai/v1/audio/transcriptions"
_MODEL = "whisper-large-v3-turbo"


async def transcribe(api_key: str, audio_b64: str, mime: str) -> str:
    audio_bytes = base64.b64decode(audio_b64)
    ext = mime.split("/")[-1].split(";")[0] or "webm"

    async with httpx.AsyncClient(timeout=60) as client:
        resp = await client.post(
            _URL,
            headers={"Authorization": f"Bearer {api_key}"},
            data={"model": _MODEL},
            files={"file": (f"audio.{ext}", audio_bytes, mime)},
        )
        resp.raise_for_status()
        return resp.json()["text"]


# ---------------------------------------------------------------------------- engines
# apple   macOS built-in speech recognition (on-device), run by the desktop app's native helper.
# whisper OpenAI Whisper on this computer: whisper.cpp on Windows/Linux, MLX Whisper on Apple Silicon.
# groq    Whisper in the cloud through Groq (needs a Groq key).
import asyncio
import io
import json
import os
import platform
import sys
import tarfile
import tempfile
import wave
import zipfile
from pathlib import Path
from typing import AsyncIterator

import credentials_store
import model_deploy

ENGINE_KEY = "VOICE_ENGINE"
ENGINES = ("apple", "whisper", "groq")
WHISPER_MLX = "mlx-community/whisper-small-mlx"
WHISPER_GGML = "ggml-base.bin"
_GGML_URL = f"https://huggingface.co/ggerganov/whisper.cpp/resolve/main/{WHISPER_GGML}"
_RELEASES = "https://api.github.com/repos/ggml-org/whisper.cpp/releases?per_page=10"


class VoiceError(RuntimeError):
    pass


def _whisper_dir() -> Path:
    return model_deploy.data_dir() / "whisper"


def _uses_mlx() -> bool:
    return model_deploy.mlx_supported()


def _cli() -> Path | None:
    root = _whisper_dir() / "bin"
    for name in ("whisper-cli.exe", "whisper-cli", "main.exe", "main"):
        found = next(iter(root.rglob(name)), None) if root.exists() else None
        if found:
            return found
    return None


def whisper_installed() -> bool:
    if _uses_mlx():
        return (model_deploy.mlx_dir(WHISPER_MLX) / ".complete").exists() and \
            (model_deploy._venv() / ".whisper").exists()
    return _cli() is not None and (_whisper_dir() / "models" / WHISPER_GGML).exists()


def default_engine(groq_key: bool) -> str:
    if sys.platform == "darwin":
        return "apple"
    if whisper_installed() or not groq_key:
        return "whisper"
    return "groq"


def engine(groq_key: bool) -> str:
    chosen = credentials_store.get_value(ENGINE_KEY)
    if chosen == "apple" and sys.platform != "darwin":
        chosen = None
    return chosen if chosen in ENGINES else default_engine(groq_key)


def set_engine(value: str) -> None:
    if value not in ENGINES:
        raise VoiceError("engine must be apple, whisper or groq")
    if value == "apple" and sys.platform != "darwin":
        raise VoiceError("macOS speech recognition is only available on a Mac.")
    credentials_store.set_many({ENGINE_KEY: value})


def whisper_status() -> dict:
    return {"installed": whisper_installed(),
            "runtime": "mlx" if _uses_mlx() else "whisper.cpp",
            "model": WHISPER_MLX if _uses_mlx() else WHISPER_GGML,
            "size_mb": 480 if _uses_mlx() else 150}


def _asset_name() -> str:
    machine = platform.machine().lower()
    if sys.platform == "win32":
        return "whisper-bin-win-cpu-arm64.zip" if machine in ("arm64", "aarch64") else "whisper-bin-x64.zip"
    if sys.platform.startswith("linux"):
        return "whisper-bin-ubuntu-arm64.tar.gz" if machine in ("arm64", "aarch64") else "whisper-bin-ubuntu-x64.tar.gz"
    raise VoiceError("Atlas has no Whisper download for this computer.")


async def _cli_url() -> str:
    name = _asset_name()
    async with httpx.AsyncClient(timeout=20, follow_redirects=True) as client:
        response = await client.get(_RELEASES, headers={"Accept": "application/vnd.github+json"})
        response.raise_for_status()
    for release in response.json():
        for asset in release.get("assets", []):
            if asset.get("name") == name:
                return asset["browser_download_url"]
    raise VoiceError("Couldn't find a Whisper download for this computer. Try again later.")


async def install_whisper() -> AsyncIterator[dict]:
    """Download Whisper to run on this computer. Yields progress events like model deploys."""
    event = model_deploy._event
    if _uses_mlx():
        async for item in model_deploy.ensure_mlx_runtime():
            yield item
        marker = model_deploy._venv() / ".whisper"
        if not marker.exists():
            yield event("runtime", "Installing MLX Whisper (one time)")
            async for line in model_deploy._run(str(model_deploy._venv_bin("python")), "-m", "pip", "install",
                                                "--disable-pip-version-check", "mlx-whisper"):
                if line.startswith(("Collecting", "Installing", "Successfully")):
                    yield event("runtime", line[:120])
            marker.write_text("mlx-whisper")
        if not (model_deploy.mlx_dir(WHISPER_MLX) / ".complete").exists():
            async for item in model_deploy.download_mlx(WHISPER_MLX):
                yield item
    else:
        root = _whisper_dir()
        if _cli() is None:
            url = await _cli_url()
            archive = root / Path(url).name
            async for item in model_deploy._download(url, archive, "Whisper"):
                yield item
            yield event("verify", "Unpacking Whisper")
            target = root / "bin"
            if archive.name.endswith(".zip"):
                with zipfile.ZipFile(archive) as z:
                    z.extractall(target)
            else:
                with tarfile.open(archive) as t:
                    t.extractall(target, filter="data")
            archive.unlink(missing_ok=True)
            for cli in target.rglob("whisper-cli"):
                cli.chmod(0o755)
        async for item in model_deploy._download(_GGML_URL, root / "models" / WHISPER_GGML, "the Whisper model"):
            yield item
        if _cli() is None:
            raise VoiceError("Whisper downloaded, but its program wasn't found in the archive.")
    yield event("ready", "Whisper is ready")


_MLX_SCRIPT = """
import json, sys, wave
import numpy as np
import mlx_whisper
with wave.open(sys.argv[1]) as w:
    audio = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0
print(json.dumps({"text": mlx_whisper.transcribe(audio, path_or_hf_repo=sys.argv[2])["text"]}))
"""


def _is_wav_16k_mono(data: bytes) -> bool:
    try:
        with wave.open(io.BytesIO(data)) as w:
            return w.getframerate() == 16000 and w.getnchannels() == 1 and w.getsampwidth() == 2
    except (wave.Error, EOFError):
        return False


async def transcribe_local(audio_b64: str) -> str:
    """Whisper on this computer. Expects 16 kHz mono 16-bit WAV (the desktop app records it)."""
    if not whisper_installed():
        raise VoiceError("Whisper isn't downloaded yet. Download it in Settings > Providers > Voice.")
    data = base64.b64decode(audio_b64)
    if not _is_wav_16k_mono(data):
        raise VoiceError("Local Whisper needs 16 kHz mono WAV audio.")
    with tempfile.TemporaryDirectory(prefix="atlas-voice-") as tmp:
        path = Path(tmp) / "audio.wav"
        path.write_bytes(data)
        if _uses_mlx():
            args = [str(model_deploy._venv_bin("python")), "-c", _MLX_SCRIPT, str(path),
                    str(model_deploy.mlx_dir(WHISPER_MLX))]
        else:
            args = [str(_cli()), "-m", str(_whisper_dir() / "models" / WHISPER_GGML), "-f", str(path),
                    "-l", "auto", "-nt", "-np", "-t", str(max(1, min(8, (os.cpu_count() or 4) - 1)))]
        proc = await asyncio.create_subprocess_exec(*args, stdout=asyncio.subprocess.PIPE,
                                                    stderr=asyncio.subprocess.PIPE)
        try:
            out, err = await asyncio.wait_for(proc.communicate(), timeout=180)
        except asyncio.TimeoutError:
            proc.kill()
            raise VoiceError("Whisper took too long.")
    if proc.returncode != 0:
        detail = err.decode(errors="ignore").strip().splitlines()[-1:] or ["unknown error"]
        raise VoiceError(f"Whisper failed: {detail[0][:200]}")
    text = out.decode(errors="ignore").strip()
    if _uses_mlx():
        text = json.loads(text.splitlines()[-1]).get("text", "")
    return " ".join(text.split())
