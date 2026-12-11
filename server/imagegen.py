"""
Image generation -- a separate concern from chat: no conversation state, just
prompt -> image(s). Only providers with a real image-gen API are wired up
here (see factory.IMAGE_GEN_PROVIDERS).
"""
from __future__ import annotations

import base64

from google import genai
from google.genai import types
from openai import AsyncOpenAI


async def generate_openai_image(api_key: str, prompt: str, model: str) -> list[dict]:
    client = AsyncOpenAI(api_key=api_key)
    try:
        resp = await client.images.generate(model=model, prompt=prompt, n=1)
    finally:
        await client.close()
    images = []
    for d in resp.data:
        if d.b64_json:
            images.append({"data": d.b64_json, "mime": "image/png"})
        elif d.url:
            images.append({"url": d.url})
    return images


async def generate_gemini_image(api_key: str, prompt: str, model: str) -> list[dict]:
    client = genai.Client(api_key=api_key)
    if model.startswith("imagen"):
        # Imagen's generate_images needs a Vertex AI project; most API keys can't call it.
        resp = await client.aio.models.generate_images(model=model, prompt=prompt)
        return [{"data": base64.b64encode(gi.image.image_bytes).decode(), "mime": "image/png"}
                for gi in resp.generated_images]
    # Gemini image models work with a plain API key, through generate_content.
    resp = await client.aio.models.generate_content(
        model=model, contents=prompt,
        config=types.GenerateContentConfig(response_modalities=["IMAGE"]))
    images = []
    for candidate in resp.candidates or []:
        for part in (candidate.content.parts if candidate.content else None) or []:
            blob = part.inline_data
            if blob and blob.data:
                images.append({"data": base64.b64encode(blob.data).decode(),
                               "mime": blob.mime_type or "image/png"})
    if not images:
        raise ValueError("Gemini returned no image. Try rewording the request.")
    return images
