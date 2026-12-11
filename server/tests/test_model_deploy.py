import asyncio
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import httpx

import model_deploy


def _client_factory(handler):
    real = httpx.AsyncClient

    def make(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(handler)
        return real(*args, **kwargs)
    return make


async def _collect(gen):
    return [event async for event in gen]


class OllamaPullTests(unittest.TestCase):
    def test_pull_sums_layers_and_selects_model(self):
        lines = [{"status": "pulling manifest"},
                 {"status": "pulling a", "digest": "a", "total": 100, "completed": 50},
                 {"status": "pulling b", "digest": "b", "total": 300, "completed": 0},
                 {"status": "pulling a", "digest": "a", "total": 100, "completed": 100},
                 {"status": "verifying sha256 digest"}, {"status": "success"}]

        def handler(request):
            if request.url.path == "/api/tags":
                return httpx.Response(200, json={"models": []})
            if request.url.path == "/api/version":
                return httpx.Response(200, json={"version": "1"})
            if request.url.path == "/api/pull":
                self.assertEqual(json.loads(request.content)["model"], "qwen3:4b")
                return httpx.Response(200, content="\n".join(json.dumps(l) for l in lines).encode())
            return httpx.Response(404)

        saved = {}
        with mock.patch.object(httpx, "AsyncClient", _client_factory(handler)), \
                mock.patch.object(model_deploy.credentials_store, "set_many", saved.update):
            events = asyncio.run(_collect(model_deploy.deploy("ollama", "qwen3:4b")))
        downloads = [e for e in events if e["phase"] == "download" and "total" in e]
        self.assertEqual((downloads[-1]["completed"], downloads[-1]["total"]), (100, 400))
        self.assertEqual(events[-1]["phase"], "ready")
        self.assertEqual(saved["LOCAL_LLM_MODEL"], "qwen3:4b")
        self.assertTrue(saved["LOCAL_LLM_BASE_URL"].endswith("/v1"))

    def test_pull_requires_running_ollama(self):
        def handler(request):
            raise httpx.ConnectError("down")
        with mock.patch.object(httpx, "AsyncClient", _client_factory(handler)):
            with self.assertRaises(model_deploy.DeployError):
                asyncio.run(_collect(model_deploy.deploy("ollama", "qwen3:4b")))


class MlxDownloadTests(unittest.TestCase):
    def test_downloads_files_and_resumes_by_size(self):
        files = {"config.json": b"{}", "model.safetensors": b"x" * 3000}
        fetched = []

        def handler(request):
            if request.url.path.startswith("/api/models/"):
                return httpx.Response(200, json=[{"type": "file", "path": p, "size": len(b)}
                                                 for p, b in files.items()])
            name = request.url.path.rsplit("/", 1)[-1]
            fetched.append(name)
            return httpx.Response(200, content=files[name])

        with tempfile.TemporaryDirectory() as tmp, \
                mock.patch.dict(os.environ, {"ATLAS_MODELS_DIR": tmp}), \
                mock.patch.object(httpx, "AsyncClient", _client_factory(handler)):
            target = model_deploy.mlx_dir("org/m")
            target.mkdir(parents=True)
            (target / "config.json").write_bytes(b"{}")  # already downloaded
            events = asyncio.run(_collect(model_deploy.download_mlx("org/m")))
            self.assertEqual(fetched, ["model.safetensors"])
            self.assertEqual(events[-1]["completed"], events[-1]["total"])
            self.assertTrue((target / ".complete").exists())
            self.assertEqual((target / "model.safetensors").read_bytes(), files["model.safetensors"])

    def test_mlx_dir_is_flat_and_safe(self):
        with mock.patch.dict(os.environ, {"ATLAS_MODELS_DIR": "/tmp/m"}):
            self.assertEqual(model_deploy.mlx_dir("mlx-community/Qwen3-4B-4bit"),
                             Path("/tmp/m/mlx/mlx-community--Qwen3-4B-4bit"))


class CatalogTests(unittest.TestCase):
    def test_marks_installed_ollama_models(self):
        def handler(request):
            if request.url.path == "/api/tags":
                return httpx.Response(200, json={"models": [{"name": "qwen3:4b"}]})
            return httpx.Response(200, json={})
        with mock.patch.object(httpx, "AsyncClient", _client_factory(handler)):
            result = asyncio.run(model_deploy.catalog())
        by_id = {m["id"]: m for m in result["models"]}
        self.assertTrue(by_id["qwen3-4b"]["installed"])
        self.assertFalse(by_id["qwen3-8b"]["installed"])


if __name__ == "__main__":
    unittest.main()
