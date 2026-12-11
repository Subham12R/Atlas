"""One-click local model deployment: download a model and point Atlas's local provider at it.

Two runtimes:

- Ollama: `POST /api/pull` streams NDJSON progress per layer; we sum the layers.
- MLX-LM (Apple Silicon): a private venv gets `mlx-lm` (pip), the weights come straight
  from the Hugging Face Hub file by file (so we can report bytes, and resume by size),
  then `mlx_lm.server` serves them on an OpenAI-compatible port Atlas manages.

Each step yields progress events {phase, message, completed, total}; the API streams them
as server-sent events. Nothing here sends user data anywhere: it only downloads.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import re
import os
import platform
import shutil
import sys
from pathlib import Path
from typing import AsyncIterator

import httpx

import credentials_store

OLLAMA_ROOT = "http://127.0.0.1:11434"
MLX_PORT = int(os.getenv("ATLAS_MLX_PORT") or 8080)
HF = "https://huggingface.co"

CATALOG = [
    {"id": "qwen3-4b", "name": "Qwen3 4B", "runtime": "ollama", "ref": "qwen3:4b", "size_gb": 2.6,
     "tools": True, "about": "Fast everyday model with tool calling and thinking."},
    {"id": "qwen3-8b", "name": "Qwen3 8B", "runtime": "ollama", "ref": "qwen3:8b", "size_gb": 5.2,
     "tools": True, "about": "Stronger reasoning; needs 16 GB of memory."},
    {"id": "llama3.2-3b", "name": "Llama 3.2 3B", "runtime": "ollama", "ref": "llama3.2:3b",
     "size_gb": 2.0, "tools": True, "about": "Small and quick, good for short answers."},
    {"id": "gemma3-4b", "name": "Gemma 3 4B", "runtime": "ollama", "ref": "gemma3:4b", "size_gb": 3.3,
     "tools": False, "about": "Reads images; no tool calling."},
    {"id": "mlx-qwen3-4b", "name": "Qwen3 4B (MLX)", "runtime": "mlx",
     "ref": "mlx-community/Qwen3-4B-4bit", "size_gb": 2.3, "tools": False,
     "about": "Apple Silicon native via MLX; fastest on M-series Macs."},
    {"id": "mlx-qwen3-8b", "name": "Qwen3 8B (MLX)", "runtime": "mlx",
     "ref": "mlx-community/Qwen3-8B-4bit", "size_gb": 4.6, "tools": False,
     "about": "Apple Silicon native, stronger; needs 16 GB of memory."},
    {"id": "mlx-llama3.2-3b", "name": "Llama 3.2 3B (MLX)", "runtime": "mlx",
     "ref": "mlx-community/Llama-3.2-3B-Instruct-4bit", "size_gb": 1.8, "tools": False,
     "about": "Small Apple Silicon native model."},
]


class DeployError(RuntimeError):
    pass


def data_dir() -> Path:
    override = os.getenv("ATLAS_MODELS_DIR")
    if override:
        return Path(override).expanduser()
    db = Path(os.getenv("BRAIN_DB_PATH", ""))
    base = db.parent if db.is_absolute() else Path.home() / ".atlas"
    return base / "models"


def mlx_supported() -> bool:
    return sys.platform == "darwin" and platform.machine() == "arm64"


def mlx_dir(ref: str) -> Path:
    return data_dir() / "mlx" / ref.replace("/", "--")


def _event(phase: str, message: str, completed: int | None = None, total: int | None = None) -> dict:
    out = {"phase": phase, "message": message}
    if total:
        out.update(completed=int(completed or 0), total=int(total))
    return out


# ---------------------------------------------------------------------------- ollama

async def ollama_installed() -> list[str]:
    try:
        async with httpx.AsyncClient(timeout=2.0) as client:
            response = await client.get(f"{OLLAMA_ROOT}/api/tags")
            response.raise_for_status()
            return [m["name"] for m in response.json().get("models", []) if m.get("name")]
    except (httpx.HTTPError, ValueError):
        return []


async def ollama_running() -> bool:
    try:
        async with httpx.AsyncClient(timeout=1.5) as client:
            return (await client.get(f"{OLLAMA_ROOT}/api/version")).is_success
    except httpx.HTTPError:
        return False


async def pull_ollama(ref: str) -> AsyncIterator[dict]:
    if not await ollama_running():
        raise DeployError("Ollama isn't running. Start it from Atlas or install it from ollama.com.")
    layers: dict[str, tuple[int, int]] = {}
    async with httpx.AsyncClient(timeout=httpx.Timeout(30.0, read=None)) as client:
        async with client.stream("POST", f"{OLLAMA_ROOT}/api/pull",
                                 json={"model": ref, "stream": True}) as response:
            if response.status_code >= 400:
                raise DeployError(f"Ollama could not pull {ref} ({response.status_code}).")
            async for line in response.aiter_lines():
                if not line.strip():
                    continue
                try:
                    item = json.loads(line)
                except ValueError:
                    continue
                if item.get("error"):
                    raise DeployError(f"Ollama: {item['error']}")
                status = str(item.get("status") or "")
                if item.get("digest") and item.get("total"):
                    layers[item["digest"]] = (int(item.get("completed") or 0), int(item["total"]))
                done = sum(c for c, _ in layers.values())
                total = sum(t for _, t in layers.values())
                if status.startswith("pulling") and total:
                    yield _event("download", f"Downloading {ref}", done, total)
                elif status:
                    yield _event("verify" if "verif" in status else "download", status.capitalize(),
                                 done or None, total or None)


# ------------------------------------------------------------- start a configured server

def _lms() -> str | None:
    found = shutil.which("lms")
    fallback = Path.home() / ".lmstudio" / "bin" / "lms"
    return found or (str(fallback) if fallback.exists() else None)


async def _answers(base_url: str) -> bool:
    try:
        async with httpx.AsyncClient(timeout=1.5) as client:
            return (await client.get(base_url.rstrip("/") + "/models")).status_code < 500
    except httpx.HTTPError:
        return False


async def _wait_until_up(base_url: str, seconds: float = 20.0) -> bool:
    for _ in range(int(seconds / 0.5)):
        if await _answers(base_url):
            return True
        await asyncio.sleep(0.5)
    return False


async def _command(*args: str) -> tuple[int, str]:
    proc = await asyncio.create_subprocess_exec(*args, stdout=asyncio.subprocess.PIPE,
                                                stderr=asyncio.subprocess.STDOUT)
    out, _ = await asyncio.wait_for(proc.communicate(), timeout=180)
    return proc.returncode or 0, out.decode(errors="replace").strip()


async def start_local(base_url: str, model: str | None) -> AsyncIterator[dict]:
    """Start the local server the user configured (LM Studio or Ollama) and load its model,
    so a chat sent while it was off can run instead of failing with "Connection error"."""
    if ":1234" in base_url:
        lms = _lms()
        if not lms:
            raise DeployError("LM Studio's command-line tool (lms) wasn't found. Open LM Studio, "
                              "start its server, and load a model.")
        if not await _answers(base_url):
            yield _event("start", "Starting LM Studio's server")
            code, out = await _command(lms, "server", "start")
            if code or not await _wait_until_up(base_url):
                raise DeployError(f"LM Studio's server didn't start. {out[-200:]}".strip())
        if model:
            yield _event("load", f"Loading {model} in LM Studio")
            code, out = await _command(lms, "load", model, "-y")
            if code:
                raise DeployError(f"LM Studio couldn't load {model}. {out[-300:]}".strip())
    elif ":11434" in base_url:
        if not await ollama_running():
            if not shutil.which("ollama"):
                raise DeployError("Ollama isn't installed. Install it from ollama.com.")
            yield _event("start", "Starting Ollama")
            await asyncio.create_subprocess_exec("ollama", "serve", stdout=asyncio.subprocess.DEVNULL,
                                                 stderr=asyncio.subprocess.DEVNULL, start_new_session=True)
            if not await _wait_until_up(base_url):
                raise DeployError("Ollama didn't start. Open the Ollama app and try again.")
        if model:
            yield _event("load", f"Loading {model}")
            async with httpx.AsyncClient(timeout=httpx.Timeout(10.0, read=300.0)) as client:
                response = await client.post(f"{OLLAMA_ROOT}/api/generate",
                                             json={"model": model, "keep_alive": "15m"})
                if response.status_code >= 400:
                    raise DeployError(f"Ollama couldn't load {model}: {response.text[:200]}")
    else:
        raise DeployError("Atlas can only start LM Studio or Ollama. Start your model server, "
                          "or pick another model in Settings → Models.")
    yield _event("ready", f"{model or 'The local model'} is ready")


# ------------------------------------------------------------------------------- mlx

_mlx_server: asyncio.subprocess.Process | None = None
_mlx_ref: str | None = None


def mlx_running_ref() -> str | None:
    return _mlx_ref if _mlx_server and _mlx_server.returncode is None else None


def _venv() -> Path:
    return data_dir() / "mlx-runtime"


def _venv_bin(name: str) -> Path:
    return _venv() / "bin" / name


def _system_python() -> str | None:
    for candidate in ("python3.12", "python3.11", "python3.13", "python3.10", "python3"):
        path = shutil.which(candidate, path="/opt/homebrew/bin:/usr/local/bin:/usr/bin:" +
                            os.environ.get("PATH", ""))
        if path:
            return path
    return None


async def _run(*args: str) -> AsyncIterator[str]:
    proc = await asyncio.create_subprocess_exec(*args, stdout=asyncio.subprocess.PIPE,
                                                stderr=asyncio.subprocess.STDOUT)
    lines = []
    try:
        assert proc.stdout is not None
        async for raw in proc.stdout:
            line = raw.decode(errors="replace").strip()
            if line:
                lines.append(line)
                yield line
        if await proc.wait() != 0:
            raise DeployError(f"{Path(args[0]).name} failed: {lines[-1] if lines else 'no output'}")
    finally:
        if proc.returncode is None:
            proc.kill()


async def ensure_mlx_runtime() -> AsyncIterator[dict]:
    if not mlx_supported():
        raise DeployError("MLX needs a Mac with Apple Silicon.")
    if _venv_bin("mlx_lm.server").exists():
        return
    python = _system_python()
    if not python:
        raise DeployError("Python 3.10+ is needed to install MLX-LM. Install it from python.org.")
    yield _event("runtime", "Creating the MLX runtime")
    async for _ in _run(python, "-m", "venv", str(_venv())):
        pass
    yield _event("runtime", "Installing mlx-lm (one time)")
    async for line in _run(str(_venv_bin("python")), "-m", "pip", "install", "--upgrade",
                           "--disable-pip-version-check", "mlx-lm"):
        if line.startswith(("Collecting", "Downloading", "Installing", "Successfully")):
            yield _event("runtime", line[:120])


async def hf_files(ref: str) -> list[dict]:
    async with httpx.AsyncClient(timeout=20.0, follow_redirects=True) as client:
        response = await client.get(f"{HF}/api/models/{ref}/tree/main", params={"recursive": "1"})
        if response.status_code == 404:
            raise DeployError(f"{ref} was not found on Hugging Face.")
        response.raise_for_status()
        return [{"path": f["path"], "size": int(f.get("size") or 0)}
                for f in response.json() if f.get("type") == "file"]


async def download_mlx(ref: str) -> AsyncIterator[dict]:
    target = mlx_dir(ref)
    target.mkdir(parents=True, exist_ok=True)
    files = [f for f in await hf_files(ref) if not f["path"].startswith(".")]
    total = sum(f["size"] for f in files)
    done = 0
    async with httpx.AsyncClient(timeout=httpx.Timeout(30.0, read=120.0), follow_redirects=True) as client:
        for f in files:
            dest = target / f["path"]
            if dest.exists() and dest.stat().st_size == f["size"]:
                done += f["size"]  # already here: resume skips it
                yield _event("download", f"Downloading {ref}", done, total)
                continue
            dest.parent.mkdir(parents=True, exist_ok=True)
            partial = dest.with_name(dest.name + ".part")
            async with client.stream("GET", f"{HF}/{ref}/resolve/main/{f['path']}") as response:
                if response.status_code >= 400:
                    raise DeployError(f"Download failed for {f['path']} ({response.status_code}).")
                last = 0
                with partial.open("wb") as out:
                    async for chunk in response.aiter_bytes(1 << 20):
                        out.write(chunk)
                        done += len(chunk)
                        if done - last >= 4 << 20:
                            last = done
                            yield _event("download", f"Downloading {ref}", done, total)
            partial.replace(dest)
            yield _event("download", f"Downloading {ref}", done, total)
    (target / ".complete").write_text(ref)


async def start_mlx_server(ref: str) -> AsyncIterator[dict]:
    global _mlx_server, _mlx_ref
    await stop_mlx_server()
    _mlx_ref = ref
    yield _event("starting", "Starting the MLX server")
    _mlx_server = await asyncio.create_subprocess_exec(
        str(_venv_bin("mlx_lm.server")), "--model", str(mlx_dir(ref)),
        "--host", "127.0.0.1", "--port", str(MLX_PORT),
        stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL)
    async with httpx.AsyncClient(timeout=2.0) as client:
        for _ in range(120):
            if _mlx_server.returncode is not None:
                raise DeployError("The MLX server exited while starting.")
            try:
                if (await client.get(f"http://127.0.0.1:{MLX_PORT}/v1/models")).is_success:
                    return
            except httpx.HTTPError:
                pass
            await asyncio.sleep(0.5)
    raise DeployError("The MLX server did not become ready in time.")


async def stop_mlx_server() -> None:
    global _mlx_server, _mlx_ref
    _mlx_ref = None
    if _mlx_server and _mlx_server.returncode is None:
        _mlx_server.terminate()
        try:
            await asyncio.wait_for(_mlx_server.wait(), 5)
        except asyncio.TimeoutError:
            _mlx_server.kill()
    _mlx_server = None


# ---------------------------------------------------------------------------- deploy

def _use(base_url: str, model: str, runtime: str) -> None:
    credentials_store.set_many({"LOCAL_LLM_BASE_URL": base_url, "LOCAL_LLM_MODEL": model,
                                "LOCAL_LLM_RUNTIME": runtime})


# ------------------------------------------------------------------ GGUF import into Ollama
# Ollama's `hf.co/<repo>:<tag>` pull only accepts standard quantization names (Q4_K_M, IQ3_XS...).
# Repos that name files differently ("model-Q4.gguf"), and GGUF files already on disk, are
# imported instead: hash each file, push it as a blob, then /api/create a model from the blobs.

def ollama_name(base: str, tag: str = "latest") -> str:
    clean = lambda text: re.sub(r"[^a-z0-9._-]+", "-", text.lower()).strip("-._") or "model"
    return f"{clean(base)[:60]}:{clean(tag)[:30]}"


def gguf_ref_name(ref: str) -> str:
    """Ollama model name for a gguf:<repo>:<quant> or file:<path> ref."""
    if ref.startswith("file:"):
        path = Path(ref[5:])
        stem = re.sub(r"(?:-\d{5}-of-\d{5})$", "", path.stem)
        return ollama_name(stem)
    repo, _, quant = ref[5:].rpartition(":")
    return ollama_name(repo.split("/")[-1].removesuffix("-GGUF").removesuffix("-gguf"), quant)


async def _download(url: str, target: Path, label: str) -> AsyncIterator[dict]:
    if target.exists():
        return
    target.parent.mkdir(parents=True, exist_ok=True)
    partial = target.with_suffix(target.suffix + ".part")
    async with httpx.AsyncClient(timeout=httpx.Timeout(30.0, read=120.0), follow_redirects=True) as client:
        async with client.stream("GET", url) as response:
            if response.status_code >= 400:
                raise DeployError(f"Could not download {label} ({response.status_code}).")
            total = int(response.headers.get("content-length") or 0) or None
            done = 0
            with partial.open("wb") as out:
                async for chunk in response.aiter_bytes(1 << 20):
                    out.write(chunk)
                    done += len(chunk)
                    yield _event("download", f"Downloading {label}", done, total)
    partial.rename(target)


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(8 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


async def import_gguf(paths: list[Path], name: str) -> AsyncIterator[dict]:
    """Create an Ollama model from local GGUF file(s) (one, or every shard of a split model)."""
    if not await ollama_running():
        raise DeployError("Ollama isn't running. Start it from Atlas or install it from ollama.com.")
    files: dict[str, str] = {}
    async with httpx.AsyncClient(timeout=httpx.Timeout(30.0, read=None, write=None)) as client:
        for path in paths:
            if not path.is_file() or path.suffix.lower() != ".gguf":
                raise DeployError(f"{path} is not a GGUF file.")
            yield _event("verify", f"Checking {path.name}")
            digest = "sha256:" + await asyncio.to_thread(_sha256, path)
            if (await client.head(f"{OLLAMA_ROOT}/api/blobs/{digest}")).status_code != 200:
                yield _event("download", f"Copying {path.name} into Ollama")
                size = path.stat().st_size

                async def body(path=path, size=size):
                    sent = 0
                    with path.open("rb") as f:
                        while chunk := f.read(8 << 20):
                            sent += len(chunk)
                            yield chunk

                response = await client.post(f"{OLLAMA_ROOT}/api/blobs/{digest}", content=body(),
                                             headers={"Content-Length": str(size)})
                if response.status_code >= 400:
                    raise DeployError(f"Ollama would not accept {path.name} ({response.status_code}).")
            files[path.name] = digest
        async with client.stream("POST", f"{OLLAMA_ROOT}/api/create",
                                 json={"model": name, "files": files, "stream": True}) as response:
            if response.status_code >= 400:
                raise DeployError(f"Ollama could not create {name} ({response.status_code}).")
            async for line in response.aiter_lines():
                try:
                    item = json.loads(line) if line.strip() else {}
                except ValueError:
                    continue
                if item.get("error"):
                    raise DeployError(f"Ollama: {item['error']}")
                if item.get("status"):
                    yield _event("verify", str(item["status"]).capitalize())


async def deploy_gguf(ref: str) -> AsyncIterator[dict]:
    """gguf:<repo>:<quant> downloads that quant's file(s) from Hugging Face; file:<path> uses a
    GGUF already on disk (a split model's first shard brings its siblings)."""
    name = gguf_ref_name(ref)
    if name in await ollama_installed():
        return
    if ref.startswith("file:"):
        first = Path(ref[5:]).expanduser()
        shard = re.search(r"-(\d{5})-of-(\d{5})\.gguf$", first.name)
        paths = sorted(first.parent.glob(first.name[:shard.start()] + "-*-of-" + shard.group(2) + ".gguf")) \
            if shard else [first]
    else:
        import model_hub  # model_hub imports this module
        repo, _, quant = ref[5:].rpartition(":")
        names = await model_hub.gguf_files(repo, quant)
        folder = data_dir() / "gguf" / repo.replace("/", "--")
        paths = []
        for filename in names:
            target = folder / Path(filename).name
            async for event in _download(f"{HF}/{repo}/resolve/main/{filename}", target, Path(filename).name):
                yield event
            paths.append(target)
    async for event in import_gguf(paths, name):
        yield event


async def deploy(runtime: str, ref: str, activate: bool = True) -> AsyncIterator[dict]:
    """Download (if needed), start, and select one model. Yields progress events, ending
    with {"phase": "ready", ...} or raising DeployError."""
    if runtime == "ollama" and ref.startswith(("gguf:", "file:")):
        async for event in deploy_gguf(ref):
            yield event
        if activate:
            _use(f"{OLLAMA_ROOT}/v1", gguf_ref_name(ref), "ollama")
    elif runtime == "ollama":
        if ref not in await ollama_installed():
            async for event in pull_ollama(ref):
                yield event
        if activate:
            _use(f"{OLLAMA_ROOT}/v1", ref, "ollama")
    elif runtime == "mlx":
        async for event in ensure_mlx_runtime():
            yield event
        if not (mlx_dir(ref) / ".complete").exists():
            async for event in download_mlx(ref):
                yield event
        async for event in start_mlx_server(ref):
            yield event
        if activate:
            _use(f"http://127.0.0.1:{MLX_PORT}/v1", str(mlx_dir(ref)), "local")
    else:
        raise DeployError("runtime must be ollama or mlx")
    yield _event("ready", f"{ref} is ready")


async def catalog() -> dict:
    installed = set(await ollama_installed())
    items = []
    for item in CATALOG:
        if item["runtime"] == "ollama":
            ready = item["ref"] in installed
        else:
            ready = (mlx_dir(item["ref"]) / ".complete").exists()
        items.append({**item, "installed": ready,
                      "available": item["runtime"] == "ollama" or mlx_supported()})
    import model_hub  # here, not at import time: model_hub imports this module
    specs = model_hub.system_specs()
    model_hub.recommend(items, specs)
    return {"models": items, "specs": specs, "ollama_running": await ollama_running(),
            "mlx_supported": mlx_supported(),
            "mlx_running": bool(_mlx_server and _mlx_server.returncode is None)}
