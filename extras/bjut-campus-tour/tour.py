"""Work offline with the BJUT content pack. Install Piper and a voice only to render speech."""
from __future__ import annotations

import argparse
import json
import re
import sys
import wave
from html import escape
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent
RES_ID = re.compile(r"[a-z0-9][a-z0-9-]{0,63}")
SOURCE_DOMAINS = {"bjut.edu.cn"}


def load_pack(path: Path = ROOT / "stops.json") -> dict:
    pack = json.loads(path.read_text(encoding="utf-8"))
    if pack["schema_version"] != 1 or not pack["stops"]:
        raise ValueError("Expected schema version 1 and at least one stop")
    for source in pack["sources"].values():
        url = urlsplit(source["url"])
        domain = url.hostname or ""
        if url.scheme != "https" or not any(
            domain == suffix or domain.endswith("." + suffix) for suffix in SOURCE_DOMAINS
        ) or not source["title"].strip():
            raise ValueError("Expected a named HTTPS BJUT source")
    seen = set()
    for stop in pack["stops"]:
        if not RES_ID.fullmatch(stop["id"]) or stop["id"] in seen:
            raise ValueError(f"Invalid or duplicate stop ID: {stop['id']}")
        seen.add(stop["id"])
        for key in ("name", "theme", "observe_at", "map_label", "text"):
            if not isinstance(stop[key], str) or not stop[key].strip():
                raise ValueError(f"Missing {key}: {stop['id']}")
        ids = stop["source_ids"]
        if not ids or len(set(ids)) != len(ids) or not set(ids) <= pack["sources"].keys():
            raise ValueError(f"Missing/invalid source references: {stop['id']}")
    return pack


def export_mobile(pack: dict) -> dict:
    return {
        "points": {"items": [{"id": s["id"], "name": s["name"]} for s in pack["stops"]]},
        "narrations": {
            s["id"]: {
                "point_id": s["id"], "title": s["name"], "text": s["text"],
                "audio_url": None, "motion": "speak",
            }
            for s in pack["stops"]
        },
    }


def wav_duration(path: Path) -> float:
    with wave.open(str(path), "rb") as clip:
        if clip.getnframes() == 0 or not any(clip.readframes(clip.getnframes())):
            raise ValueError(f"Empty audio: {path.name}")
        return clip.getnframes() / clip.getframerate()


def render_piper(pack: dict, model: Path, out: Path) -> None:
    model = model.resolve(strict=True)
    config = Path(str(model) + ".json").resolve(strict=True)
    out.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=out) as scratch:
        temp = Path(scratch)
        # Keep one local ONNX session for the entire pack.
        from piper import PiperVoice

        voice = PiperVoice.load(model, config_path=config)
        if voice.config.num_speakers != 1:
            raise ValueError("Use a single-speaker Mandarin voice for this pack.")
        for stop in pack["stops"]:
            key = stop["id"]
            wav_path = temp / (key + ".wav")
            with wave.open(str(wav_path), "wb") as dest:
                voice.synthesize_wav(stop["text"], dest)
            print(f"{key}: {wav_duration(wav_path):.1f} s")
        for stop in pack["stops"]:
            name = stop["id"] + ".wav"
            (temp / name).replace(out / name)


def build_web(pack: dict, out: Path, audio: Path) -> None:
    import shutil

    out.mkdir(parents=True, exist_ok=True)
    assets = out / "audio"
    assets.mkdir(exist_ok=True)
    cards = []
    for i, stop in enumerate(pack["stops"], 1):
        key = stop["id"]
        source_wav = audio / f"{key}.wav"
        dest_wav = assets / source_wav.name
        playback = '<p class="muted">尚未合成音频，可阅读讲稿。</p>'
        if source_wav.is_file():
            duration = wav_duration(source_wav)
            if source_wav.resolve() != dest_wav.resolve():
                shutil.copyfile(source_wav, dest_wav)
            playback = (
                f'<audio controls preload="none" src="audio/{key}.wav" '
                f'aria-label="{escape(stop["name"])}讲解"></audio>'
                f'<span class="muted">{duration:.0f} 秒</span>'
            )
        elif dest_wav.exists():
            dest_wav.unlink()
        sources = "".join(
            f'<li><a href="{escape(pack["sources"][sid]["url"])}">{escape(pack["sources"][sid]["title"])}</a></li>'
            for sid in stop["source_ids"]
        )
        cards.append(f"""<section id="{key}">
        <p class="index">第 {i:02d} 站 · {escape(stop['theme'])}</p>
        <h2>{escape(stop['name'])}</h2>
        <p class="muted">观察位置：{escape(stop['observe_at'])}</p>
        <p>{escape(stop['text'])}</p>{playback}
        <details><summary>资料来源（联网打开）</summary><ul>{sources}</ul></details>
        </section>""")
    links = " ".join(f'<a href="#{s["id"]}">{i:02d} {escape(s["name"])}</a>'
                     for i, s in enumerate(pack["stops"], 1))
    html = f"""<!doctype html><html lang="zh-CN"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>{escape(pack['title'])}</title><style>
    *{{box-sizing:border-box}} body{{margin:0;background:#eff5f1;color:#18332b;font:16px/1.7 system-ui,sans-serif}}
    main{{max-width:780px;margin:auto;padding:32px 16px}} h1{{line-height:1.25}}
    nav{{display:flex;gap:12px;flex-wrap:wrap;margin:18px 0 22px}}
    section{{border:1px solid #ceded5;background:#fff;border-radius:18px;padding:20px;margin:14px 0}}
    h2,.index{{margin:0}} .index{{font-weight:700;color:#2d6849}} .muted{{color:#50645a}}
    a{{color:#24664b}} audio{{display:block;width:min(100%,440px);margin:8px 0}} details{{margin-top:12px}}
    </style><main><p class="index">校园导览 · 本地离线样例</p>
    <h1>{escape(pack['title'])}</h1>
    <p>按参观顺序选择站点并点击播放。四站是讲解顺序，不是实时导航路线。</p>
    <nav aria-label="选择站点">{links}</nav>{''.join(cards)}
    </main><script>const players=document.querySelectorAll('audio'); for(const a of players){{
    a.addEventListener('play',()=>{{for(const b of players)if(b!==a)b.pause();}});}}</script></html>"""
    (out / "index.html").write_text(html, encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    sub.add_parser("check")
    export = sub.add_parser("export-mobile")
    export.add_argument("--output", required=True, type=Path)
    piper = sub.add_parser("piper")
    piper.add_argument("--model", required=True, type=Path)
    piper.add_argument("--output", type=Path, default=ROOT / "audio")
    web = sub.add_parser("web")
    web.add_argument("--output", type=Path, default=ROOT / "web")
    web.add_argument("--audio", type=Path, default=ROOT / "audio")
    args = parser.parse_args()
    try:
        pack = load_pack()
        if args.action == "check":
            print(f"{len(pack['stops'])} stops; {len(pack['sources'])} sources")
        elif args.action == "export-mobile":
            args.output.parent.mkdir(parents=True, exist_ok=True)
            args.output.write_text(json.dumps(export_mobile(pack), ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        elif args.action == "piper":
            render_piper(pack, args.model, args.output)
        else:
            build_web(pack, args.output, args.audio)
            print(args.output / "index.html")
        return 0
    except (ImportError, OSError, ValueError, RuntimeError, wave.Error) as error:
        print(f"Tour build failed: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
