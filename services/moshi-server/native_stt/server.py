"""Single-session, loopback Kyutai speech recognition for Apple Silicon."""

import argparse
import asyncio
import json
import logging
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import msgpack
from aiohttp import WSMsgType, web
from model import REVISION, prepare
from streaming import Stream

logger = logging.getLogger(__name__)


def load(cache: Path):
    # Import on the worker that will run every MLX operation. Inference is the
    # only Apple-specific part; protocol tests use an injected stream factory.
    import mlx.core as mx
    import rustymimi
    import sentencepiece
    from moshi_mlx import models, utils

    root = prepare(cache)
    config = json.loads((root / "config.json").read_text())
    cfg = models.LmConfig.from_config_dict(config)
    model = models.Lm(cfg)
    model.set_dtype(mx.bfloat16)
    model.load_pytorch_weights(str(root / "model.safetensors"), cfg, strict=True)
    text = sentencepiece.SentencePieceProcessor(
        model_file=str(root / config["tokenizer_name"])
    )
    mimi = rustymimi.Tokenizer(
        str(root / config["mimi_name"]),
        num_codebooks=max(cfg.generated_codebooks, cfg.other_codebooks),
    )
    model.warmup()

    def new_stream():
        for layer in model.transformer_cache:
            layer.reset()
        mimi.reset()
        gen = models.LmGen(
            model,
            max_steps=45000,  # One hour at 12.5 frames/sec.
            text_sampler=utils.Sampler(top_k=25, temp=0),
            audio_sampler=utils.Sampler(top_k=250, temp=0.8),
        )

        def step(pcm):
            encoded = mimi.encode_step(pcm[None, None, :])
            codes = mx.array(encoded).transpose(0, 2, 1)[:, :, : cfg.other_codebooks]
            token, heads = gen.step_with_extra_heads(codes[0])
            token_id = token[0].item()
            piece = "" if token_id in (0, 3) else text.id_to_piece(token_id)
            return piece, [float(head[0, 0, 0].item()) for head in heads]

        return Stream(step)

    return new_stream


def create_app(
    cache: Path, loader=load, *, generation: str = "manual"
) -> web.Application:
    worker = ThreadPoolExecutor(max_workers=1, thread_name_prefix="mlx-stt")
    slot = asyncio.Lock()
    new_stream = None

    async def on_worker(fn, *args):
        # Preserve exclusive ownership if a disconnected socket is cancelled
        # while its last MLX operation still runs.
        job = asyncio.get_running_loop().run_in_executor(worker, fn, *args)
        try:
            return await asyncio.shield(job)
        except asyncio.CancelledError:
            await job
            raise

    async def lifecycle(_app):
        nonlocal new_stream
        try:
            new_stream = await on_worker(loader, cache)
        except Exception:
            logger.exception("Native STT model did not load")
        try:
            yield
        finally:
            worker.shutdown(wait=True)

    async def health(_request):
        ready = new_stream is not None
        return web.json_response(
            {
                "model_ready": ready,
                "model_revision": REVISION,
                "generation": generation,
                "provider": "kyutai-mlx",
                "device": "mlx",
            },
            status=200 if ready else 503,
        )

    async def recognize(request):
        # The app's container client sends no Origin. A browser web page must
        # not be able to drive the loopback worker with a cross-site socket.
        if "Origin" in request.headers:
            raise web.HTTPForbidden()
        ws = web.WebSocketResponse(max_msg_size=128 * 1024, heartbeat=30)
        await ws.prepare(request)

        async def send(event):
            await ws.send_bytes(msgpack.packb(event, use_bin_type=True))

        if new_stream is None or slot.locked():
            await send({"type": "Error", "message": "Native STT unavailable or busy"})
            await ws.close(code=1013)
            return ws
        async with slot:
            try:
                stream = await on_worker(new_stream)
                await send({"type": "Ready"})
                async for message in ws:
                    if message.type is not WSMsgType.BINARY:
                        raise ValueError("Expected a binary STT frame")
                    data = msgpack.unpackb(message.data, raw=False)
                    for event in await on_worker(stream.process, data):
                        await send(event)
            except ConnectionError:
                pass  # Client gone; the worker completed or was drained above.
            except (ValueError, msgpack.UnpackException):
                await ws.close(code=1003)
            except Exception:
                logger.exception("Native STT stream failed")
                await ws.close(code=1011)
        return ws

    app = web.Application()
    app.cleanup_ctx.append(lifecycle)
    app.router.add_get("/health", health)
    app.router.add_get("/api/build_info", health)
    app.router.add_get("/api/asr-streaming", recognize)
    return app


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cache", type=Path)
    parser.add_argument("--port", type=int, default=8088)
    parser.add_argument("--generation", default="manual")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO)
    web.run_app(
        create_app(args.cache, generation=args.generation),
        host="127.0.0.1",
        port=args.port,
    )
