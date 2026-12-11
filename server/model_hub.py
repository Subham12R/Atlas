"""Local model manager: what this machine can run, what's new on Hugging Face, what's loaded.

- `system_specs()` reads the chip, memory, GPU and free disk, and works out a memory budget
  for model weights (unified memory on Apple Silicon, VRAM on NVIDIA, else system RAM).
- `fit()` grades a model size against that budget; the catalog and the latest-models feed use
  it to recommend what will run well.
- `latest()` lists trending MLX and GGUF text models from the Hugging Face Hub.
- `resolve()` turns a pasted Hugging Face repo (or URL) into something Atlas can download:
  GGUF repos go through Ollama (`hf.co/<repo>:<quant>`), MLX repos through mlx-lm.
- `running()` / `stop()` / `remove()` manage loaded and downloaded models.
- Per-model generation settings (the "customiser") live in a small JSON file and are applied
  by the local adapter on every request.

Only public metadata is fetched; nothing about the user is sent anywhere.
"""
from __future__ import annotations

import json
import os
import platform
import re
import shutil
import subprocess
import time
from pathlib import Path

import httpx

import model_deploy

HF = model_deploy.HF
OLLAMA_ROOT = model_deploy.OLLAMA_ROOT
_REPO = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,95}/[A-Za-z0-9][A-Za-z0-9._-]{0,95}$")
_QUANT = re.compile(r"(?:^|[-._])((?:IQ|Q)\d[A-Za-z0-9_]*|BF16|F16|F32)(?:-\d{5}-of-\d{5})?\.gguf$", re.I)
GB = 1024 ** 3


class HubError(RuntimeError):
    pass


# ----------------------------------------------------------------------------- specs

def _sysctl(name: str) -> str:
    try:
        return subprocess.run(["sysctl", "-n", name], capture_output=True, text=True,
                              timeout=3).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return ""


def _total_memory() -> int:
    try:
        return os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES")
    except (ValueError, OSError, AttributeError):
        return 0


def _nvidia() -> tuple[str, int] | None:
    if not shutil.which("nvidia-smi"):
        return None
    try:
        out = subprocess.run(["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader,nounits"],
                             capture_output=True, text=True, timeout=5).stdout.strip().splitlines()
    except (OSError, subprocess.SubprocessError):
        return None
    if not out:
        return None
    name, _, mib = out[0].partition(",")
    try:
        return name.strip(), int(float(mib)) * 1024 * 1024
    except ValueError:
        return name.strip(), 0


def _gpu_cores_mac() -> int | None:
    try:
        out = subprocess.run(["system_profiler", "SPDisplaysDataType"], capture_output=True,
                             text=True, timeout=8).stdout
    except (OSError, subprocess.SubprocessError):
        return None
    match = re.search(r"Total Number of Cores:\s*(\d+)", out)
    return int(match.group(1)) if match else None


_specs_cache: dict | None = None


def system_specs() -> dict:
    """The machine as far as local models care. Cached: hardware doesn't change while we run."""
    global _specs_cache
    if _specs_cache is None:
        memory = _total_memory()
        apple = model_deploy.mlx_supported()
        cpu = _sysctl("machdep.cpu.brand_string") if platform.system() == "Darwin" else platform.processor()
        gpu_name, vram, unified = None, 0, False
        if apple:
            cores = _gpu_cores_mac()
            gpu_name = f"{cpu} GPU" + (f" ({cores}-core)" if cores else "")
            unified = True
            # macOS lets the GPU wire about two thirds of unified memory (three quarters above 36 GB).
            budget = memory * (0.75 if memory > 36 * GB else 0.65)
        elif (nv := _nvidia()):
            gpu_name, vram = nv
            budget = vram * 0.9
        else:
            budget = memory * 0.5  # CPU inference: leave room for the OS and apps
        perf, eff = _sysctl("hw.perflevel0.physicalcpu"), _sysctl("hw.perflevel1.physicalcpu")
        _specs_cache = {
            "os": f"{platform.system()} {platform.release()}",
            "arch": platform.machine(),
            "cpu": cpu or platform.machine(),
            "cpu_cores": os.cpu_count() or 0,
            "performance_cores": int(perf) if perf.isdigit() else None,
            "efficiency_cores": int(eff) if eff.isdigit() else None,
            "memory_gb": round(memory / GB, 1),
            "gpu": gpu_name,
            "vram_gb": round(vram / GB, 1) if vram else None,
            "unified_memory": unified,
            "model_budget_gb": round(budget / GB, 1),
            "mlx_supported": apple,
        }
    specs = dict(_specs_cache)
    try:
        target = model_deploy.data_dir()
        while not target.exists() and target != target.parent:
            target = target.parent
        specs["disk_free_gb"] = round(shutil.disk_usage(target).free / GB, 1)
    except OSError:
        specs["disk_free_gb"] = None
    return specs


def fit(size_gb: float | None, specs: dict | None = None) -> str:
    """great: runs with room for a long context; ok: runs; tight: may swap; too_big: won't load."""
    if not size_gb:
        return "unknown"
    specs = specs or system_specs()
    need = size_gb * 1.2  # weights plus KV cache and runtime overhead
    budget = specs["model_budget_gb"]
    if need <= budget * 0.6:
        return "great"
    if need <= budget:
        return "ok"
    if need <= specs["memory_gb"] * 0.9:
        return "tight"
    return "too_big"


def recommend(items: list[dict], specs: dict | None = None) -> list[dict]:
    """Annotate items that carry size_gb with `fit`, and flag the largest great-fitting model
    per runtime as recommended (bigger models answer better while they still fit)."""
    specs = specs or system_specs()
    for item in items:
        item["fit"] = fit(item.get("size_gb"), specs)
        item["recommended"] = False
    for runtime in {i.get("runtime") for i in items}:
        candidates = [i for i in items if i.get("runtime") == runtime and i["fit"] == "great"
                      and i.get("available", True)]
        if not candidates:
            candidates = [i for i in items if i.get("runtime") == runtime and i["fit"] == "ok"
                          and i.get("available", True)]
        if candidates:
            max(candidates, key=lambda i: i["size_gb"])["recommended"] = True
    return items


# ---------------------------------------------------------------------------- latest

_latest_cache: dict[str, tuple[float, list[dict]]] = {}


def _estimate_gb(row: dict, kind: str) -> float | None:
    """Download size: GGUF from the parameter count at Q4_K_M (~4.8 bits a weight); MLX from
    the size and bit width in the repo name (mlx-community names them, e.g. 8B-4bit)."""
    if kind == "gguf":
        params = (row.get("gguf") or {}).get("total")
        return round(params * 0.6 / GB, 1) if params and params > 1e8 else None
    name = row["id"].split("/")[-1]
    size = re.search(r"(\d+(?:\.\d+)?)[Bb](?![a-z])", name)
    bits = re.search(r"(\d+)bit", name)
    if not size:
        return None
    width = int(bits.group(1)) if bits else (16 if re.search(r"bf16|fp16", name, re.I) else 4)
    return round(float(size.group(1)) * 1e9 * width / 8 * 1.05 / GB, 1)


async def latest(kind: str, limit: int = 24) -> list[dict]:
    """Trending text-generation models on the Hub, newest interest first."""
    if kind not in ("mlx", "gguf"):
        raise HubError("kind must be mlx or gguf")
    cached = _latest_cache.get(kind)
    if cached and time.monotonic() - cached[0] < 900:
        return cached[1]
    params: list[tuple[str, str]] = [("pipeline_tag", "text-generation"), ("sort", "trendingScore"),
                                     ("limit", str(limit)), ("expand[]", "downloads"),
                                     ("expand[]", "likes"), ("expand[]", "lastModified"),
                                     ("expand[]", "gated")]
    if kind == "mlx":
        params.append(("author", "mlx-community"))
    else:
        params += [("filter", "gguf"), ("expand[]", "gguf")]
    async with httpx.AsyncClient(timeout=15.0) as client:
        response = await client.get(f"{HF}/api/models", params=params)
        response.raise_for_status()
        rows = response.json()
    specs = system_specs()
    out = []
    for row in rows:
        if row.get("gated"):
            continue
        out.append({
            "ref": row["id"], "runtime": "mlx" if kind == "mlx" else "ollama", "kind": kind,
            "downloads": row.get("downloads") or 0, "likes": row.get("likes") or 0,
            "updated": row.get("lastModified"), "size_gb": _estimate_gb(row, kind),
        })
        out[-1]["fit"] = fit(out[-1]["size_gb"], specs)
    _latest_cache[kind] = (time.monotonic(), out)
    return out


# --------------------------------------------------------------------------- resolve

def parse_ref(text: str) -> str:
    """Accept `org/repo`, `hf.co/org/repo`, or a huggingface.co URL; return `org/repo`."""
    text = text.strip()
    text = re.sub(r"^https?://", "", text)
    text = re.sub(r"^(?:www\.)?(?:huggingface\.co|hf\.co)/", "", text)
    text = text.split("?")[0].split("#")[0]
    parts = [p for p in text.split("/") if p]
    if len(parts) >= 2:
        text = f"{parts[0]}/{parts[1]}"
    text = text.split(":")[0]
    if not _REPO.match(text) or ".." in text:
        raise HubError("Paste a Hugging Face model like org/model or its huggingface.co link.")
    return text


# Tags Ollama's hf.co pull accepts; anything else ("Q4", "Q4_K_XL") is imported file by file.
_OLLAMA_QUANT = re.compile(r"^(?:Q[2-8]_(?:0|1|K(?:_[SML])?)|IQ[1-4]_(?:XXS|XS|S|M|NL)|BF16|F16|F32)$", re.I)


def pull_ref(repo: str, quant: str) -> str:
    return f"hf.co/{repo}:{quant}" if _OLLAMA_QUANT.match(quant) else f"gguf:{repo}:{quant}"


async def gguf_files(repo: str, quant: str) -> list[str]:
    """The repo's GGUF file(s) for one quant (several when split into shards)."""
    async with httpx.AsyncClient(timeout=20.0, follow_redirects=True) as client:
        response = await client.get(f"{HF}/api/models/{repo}")
    if response.status_code >= 400:
        raise HubError(f"{repo} was not found on Hugging Face.")
    names = sorted(s["rfilename"] for s in response.json().get("siblings", [])
                   if s["rfilename"].lower().endswith(".gguf") and "mmproj" not in s["rfilename"].lower()
                   and (m := _QUANT.search(Path(s["rfilename"]).name)) and m.group(1).upper() == quant.upper())
    if not names:
        raise HubError(f"{repo} has no {quant} GGUF file.")
    return names


async def resolve(text: str) -> dict:
    """What a pasted repo holds and how Atlas would run it."""
    ref = parse_ref(text)
    async with httpx.AsyncClient(timeout=20.0, follow_redirects=True) as client:
        response = await client.get(f"{HF}/api/models/{ref}", params={"blobs": "true"})
    if response.status_code in (401, 404):
        raise HubError(f"{ref} was not found on Hugging Face (or it is private).")
    response.raise_for_status()
    data = response.json()
    if data.get("gated"):
        raise HubError(f"{ref} is gated: accept its license on Hugging Face first. Atlas can't "
                       "download gated models yet.")
    files = [(s["rfilename"], int(s.get("size") or 0)) for s in data.get("siblings", [])]
    specs = system_specs()
    base = {"ref": ref, "downloads": data.get("downloads") or 0, "likes": data.get("likes") or 0,
            "pipeline": data.get("pipeline_tag"),
            "license": (data.get("cardData") or {}).get("license"),
            "updated": data.get("lastModified")}

    ggufs = [(n, s) for n, s in files if n.lower().endswith(".gguf") and "mmproj" not in n.lower()]
    if ggufs:
        quants: dict[str, int] = {}
        for name, size in ggufs:
            match = _QUANT.search(Path(name).name)
            if match:
                key = match.group(1).upper()
                quants[key] = quants.get(key, 0) + size  # split shards add up
        options = sorted(({"quant": q, "size_gb": round(s / GB, 2), "fit": fit(s / GB, specs),
                           "pull": pull_ref(ref, q)} for q, s in quants.items()),
                         key=lambda o: o["size_gb"])
        if not options:
            raise HubError(f"{ref} has GGUF files, but none with a recognizable quantization.")
        # Q4_K_M is the usual balance of quality and size; fall back to the largest that fits.
        q4 = next((o for o in options if o["quant"] == "Q4_K_M" and o["fit"] in ("great", "ok")), None)
        fitting = [o for o in options if o["fit"] in ("great", "ok")]
        default = q4 or (fitting[-1] if fitting else options[0])
        return {**base, "kind": "gguf", "runtime": "ollama", "quants": options,
                "default_quant": default["quant"]}

    weights = [(n, s) for n, s in files if n.endswith((".safetensors", ".npz"))]
    has_config = any(n == "config.json" for n, _ in files)
    if weights and has_config:
        size_gb = round(sum(s for n, s in files if not n.startswith(".")) / GB, 2)
        tags = data.get("tags") or []
        is_mlx = "mlx" in tags or data.get("library_name") == "mlx" or ref.startswith("mlx-community/")
        if not specs["mlx_supported"]:
            raise HubError(f"{ref} is a safetensors model. On this machine Atlas runs GGUF models "
                           "through Ollama; look for a -GGUF version of it.")
        return {**base, "kind": "mlx" if is_mlx else "safetensors", "runtime": "mlx",
                "size_gb": size_gb, "fit": fit(size_gb, specs),
                "note": None if is_mlx else "Not an MLX conversion: it loads unquantized, so it "
                "needs more memory. An mlx-community 4-bit version is usually better."}
    raise HubError(f"{ref} has no GGUF or MLX weights Atlas can run.")


# --------------------------------------------------------------------------- running

async def running() -> list[dict]:
    out: list[dict] = []
    try:
        async with httpx.AsyncClient(timeout=2.0) as client:
            response = await client.get(f"{OLLAMA_ROOT}/api/ps")
            if response.is_success:
                for m in response.json().get("models", []):
                    out.append({"runtime": "ollama", "ref": m.get("name"),
                                "size_gb": round((m.get("size") or 0) / GB, 2),
                                "vram_gb": round((m.get("size_vram") or 0) / GB, 2),
                                "context": m.get("context_length"),
                                "expires": m.get("expires_at")})
    except (httpx.HTTPError, ValueError):
        pass
    if (ref := model_deploy.mlx_running_ref()):
        out.append({"runtime": "mlx", "ref": ref, "port": model_deploy.MLX_PORT})
    return out


async def stop(runtime: str, ref: str) -> None:
    """Unload a model from memory (its files stay)."""
    if runtime == "mlx":
        await model_deploy.stop_mlx_server()
        return
    async with httpx.AsyncClient(timeout=15.0) as client:
        response = await client.post(f"{OLLAMA_ROOT}/api/generate", json={"model": ref, "keep_alive": 0})
        if response.status_code >= 400:
            raise HubError(f"Ollama could not unload {ref}.")


async def remove(runtime: str, ref: str) -> None:
    """Delete a downloaded model's files."""
    if runtime == "mlx":
        if model_deploy.mlx_running_ref() == ref:
            await model_deploy.stop_mlx_server()
        target = model_deploy.mlx_dir(ref)
        root = model_deploy.data_dir().resolve()
        if target.resolve().is_relative_to(root) and target.exists():
            shutil.rmtree(target)
        return
    async with httpx.AsyncClient(timeout=30.0) as client:
        response = await client.request("DELETE", f"{OLLAMA_ROOT}/api/delete", json={"model": ref})
        if response.status_code >= 400:
            raise HubError(f"Ollama could not delete {ref}.")


# ------------------------------------------------------------------ discovery folders
MAX_CUSTOM_DIRS = 10
_SCAN_DEPTH = 5
_SCAN_LIMIT = 300


def default_dirs() -> list[dict]:
    """Where Atlas looks for models without being told."""
    home = Path.home()
    return [{"path": str(p), "label": label, "exists": p.is_dir()} for p, label in (
        (model_deploy.data_dir(), "Atlas downloads"),
        (home / ".lmstudio" / "models", "LM Studio"),
        (home / ".cache" / "huggingface" / "hub", "Hugging Face cache"),
        (home / ".ollama" / "models", "Ollama (managed by Ollama)"),
    )]


def _discovery_path() -> Path:
    return model_deploy.data_dir() / "discovery.json"


def custom_dirs() -> list[str]:
    try:
        data = json.loads(_discovery_path().read_text())
        return [str(d) for d in data.get("dirs", []) if isinstance(d, str)][:MAX_CUSTOM_DIRS]
    except (OSError, ValueError, AttributeError):
        return []


def set_custom_dirs(dirs: list[str]) -> list[str]:
    clean: list[str] = []
    for raw in dirs[:MAX_CUSTOM_DIRS]:
        path = Path(raw).expanduser()
        if not path.is_absolute():
            raise HubError(f"{raw} is not a full folder path.")
        if not path.is_dir():
            raise HubError(f"{raw} is not a folder on this computer.")
        if str(path.resolve()) not in clean:
            clean.append(str(path.resolve()))
    target = _discovery_path()
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps({"dirs": clean}, indent=2))
    return clean


def scan_gguf() -> list[dict]:
    """GGUF models in the default and custom folders (Ollama's own store is listed by its API).
    A split model appears once, by its first shard."""
    roots = [Path(d["path"]) for d in default_dirs()[:3] if d["exists"]] + [Path(d) for d in custom_dirs()]
    found: dict[str, dict] = {}
    for root in roots:
        stack = [(root, 0)]
        while stack and len(found) < _SCAN_LIMIT:
            folder, depth = stack.pop()
            try:
                entries = list(os.scandir(folder))
            except OSError:
                continue
            for entry in entries:
                if entry.name.startswith("."):
                    continue
                if entry.is_dir(follow_symlinks=False) and depth < _SCAN_DEPTH:
                    stack.append((Path(entry.path), depth + 1))
                    continue
                name = entry.name.lower()
                if not name.endswith(".gguf") or "mmproj" in name or ".part" in name:
                    continue
                shard = re.search(r"-(\d{5})-of-\d{5}\.gguf$", name)
                if shard and shard.group(1) != "00001":
                    continue
                try:
                    real = str(Path(entry.path).resolve())
                    size = Path(real).stat().st_size
                except OSError:
                    continue
                quant = _QUANT.search(entry.name)
                found.setdefault(real, {"path": real, "name": entry.name, "folder": str(root),
                                        "size_gb": round(size / GB, 2),
                                        "quant": quant.group(1).upper() if quant else None,
                                        "ollama_name": model_deploy.gguf_ref_name(f"file:{real}")})
    return sorted(found.values(), key=lambda m: m["name"].lower())


async def installed() -> list[dict]:
    """Every downloaded model across both runtimes, with sizes."""
    out: list[dict] = []
    try:
        async with httpx.AsyncClient(timeout=2.0) as client:
            response = await client.get(f"{OLLAMA_ROOT}/api/tags")
            if response.is_success:
                for m in response.json().get("models", []):
                    details = m.get("details") or {}
                    out.append({"runtime": "ollama", "ref": m.get("name"),
                                "size_gb": round((m.get("size") or 0) / GB, 2),
                                "params": details.get("parameter_size"),
                                "quant": details.get("quantization_level"),
                                "family": details.get("family")})
    except (httpx.HTTPError, ValueError):
        pass
    mlx_root = model_deploy.data_dir() / "mlx"
    if mlx_root.exists():
        for folder in sorted(mlx_root.iterdir()):
            marker = folder / ".complete"
            if marker.exists():
                size = sum(f.stat().st_size for f in folder.rglob("*") if f.is_file())
                out.append({"runtime": "mlx", "ref": marker.read_text().strip(),
                            "size_gb": round(size / GB, 2)})
    return out


# -------------------------------------------------------------------------- settings

SETTING_LIMITS = {
    "temperature": (0.0, 2.0), "top_p": (0.0, 1.0), "top_k": (0, 200),
    "max_tokens": (64, 32768), "num_ctx": (1024, 262144), "repeat_penalty": (0.8, 2.0),
}


def _settings_path() -> Path:
    return model_deploy.data_dir() / "model_settings.json"


def all_settings() -> dict[str, dict]:
    try:
        data = json.loads(_settings_path().read_text())
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def settings_for(model: str | None) -> dict:
    if not model:
        return {}
    data = all_settings()
    # MLX models are served from their folder path; settings are keyed by repo.
    return data.get(model) or data.get(Path(model).name.replace("--", "/")) or {}


def save_settings(model: str, values: dict) -> dict:
    clean: dict = {}
    for key, (low, high) in SETTING_LIMITS.items():
        value = values.get(key)
        if value is None or value == "":
            continue
        number = float(value)
        clean[key] = int(min(high, max(low, number))) if isinstance(low, int) else min(high, max(low, number))
    prompt = str(values.get("system_prompt") or "").strip()
    if prompt:
        clean["system_prompt"] = prompt[:4000]
    data = all_settings()
    if clean:
        data[model] = clean
    else:
        data.pop(model, None)
    path = _settings_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2))
    return clean
