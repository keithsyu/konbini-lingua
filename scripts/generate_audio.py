"""
批量读取 public/data/day1.json 中所有日/英/韩热身符号、单词、热点、选项与整句，
使用 edge-tts 预生成清晰自然的母语神经语音 MP3，保存到 public/audio/day1/，
并生成前端查表索引 public/audio/day1/manifest.json。

防串音机制:
  - 热身符号统一生成独立命名文件: warmup_<lang>_<audioId>.mp3（语速 -25% 慢读）
  - 正关单词/整句/例词使用哈希文件: <lang>_<sha1>.mp3（语速 -8%）
  - 两者物理文件与前端播放路径完全隔离，绝不串音。

用法:
  python scripts/generate_audio.py                # 增量生成缺失音频
  python scripts/generate_audio.py --warmup-only  # 仅强制重新生成全部 warmup 符号音频（并清理旧热身缓存）
  python scripts/generate_audio.py --force        # 强制重新生成全部音频
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import sys
from pathlib import Path

import edge_tts

ROOT_DIR = Path(__file__).resolve().parent.parent

VOICE_MAP: dict[str, str] = {
    "jp": "ja-JP-NanamiNeural",
    "en": "en-US-JennyNeural",
    "kr": "ko-KR-SunHiNeural",
}

# 正关略微放慢语速，便于零基础听清发音
RATE_MAP: dict[str, str] = {
    "jp": "-8%",
    "en": "-8%",
    "kr": "-8%",
}

# 少数多音汉字/助词单读容易被 TTS 误读的词条：仅覆盖送入 TTS 引擎的发音文本，不影响界面显示与 manifest key
TTS_OVERRIDE_MAP: dict[str, dict[str, str]] = {
    "jp": {
        "温めますか？": "あたためますか？",
        "は": "わ",
        "を": "お",
        "入る": "はいる",
        "レジへ行く": "レジへいく",
        "到着だ！": "とうちゃくだ！",
        "到着": "とうちゃく",
        "飛行機": "ひこうき",
        "乗り継ぎ": "のりつぎ",
        "入国審査へ": "にゅうこくしんさえ",
        "入国審査はこちら。": "にゅうこくしんさはこちら。",
        "入国審査": "にゅうこくしんさ",
        "まっすぐ行く": "まっすぐいく",
        "パスポートと、入国カード。": "パスポートと、にゅうこくかーど。",
        "入国カード": "にゅうこくかーど",
        "入国カード。": "にゅうこくかーど。",
        "ペンを貸してください": "ペンをかしてください",
        "準備できました": "じゅんびできました",
        "外国人レーンはこちらです。": "がいこくじんレーンはこちらです。",
        "外国人": "がいこくじん",
        "日本人": "にほんじん",
        "ここで並びますか？": "ここでならびますか？",
        "はい、パスポートを用意してください。": "はい、パスポートをよういしてください。",
        "用意してください。": "よういしてください。",
        "分かりました、ありがとう！": "わかりました、ありがとう！",
        # ---- Day 2 ----
        "お願いします。": "おねがいします。",
        "パスポートをお願いします。": "パスポートをおねがいします。",
        "目的は何ですか？": "もくてきはなんですか？",
        "目的": "もくてき",
        "何ですか？": "なんですか？",
        "観光です。": "かんこうです。",
        "仕事です。": "しごとです。",
        "指を置いてください。": "ゆびをおいてください。",
        "指": "ゆび",
        "置いてください。": "おいてください。",
        "手荷物受取所": "てにもつうけとりじょ",
        "手荷物": "てにもつ",
        "受取所": "うけとりじょ",
        "あれが私のスーツケースです。": "あれがわたしのスーツケースです。",
        "申告するものはありますか？": "しんこくするものはありますか？",
        "申告する": "しんこくする",
        "申告": "しんこく",
        "申告書": "しんこくしょ",
        "検査": "けんさ",
        "窓口": "まどぐち",
        "窓": "まど",
        "黄色い線": "きいろいせん",
        "お土産だけです。": "おみやげだけです。",
        # ---- Day 3 ----
        "電車ときっぷ売り場はどこですか？": "でんしゃときっぷうりばはどこですか？",
        "電車": "でんしゃ",
        "きっぷ売り場": "きっぷうりば",
        "電車の案内": "でんしゃのあんない",
        "地下ホームへ": "ちかホームへ",
        "きっぷ売り場へ行く": "きっぷうりばへいく",
        "ICカードと切符を買います。": "アイシーカードときっぷをかいます。",
        "ICカード": "アイシーカード",
        "切符": "きっぷ",
        "路線図": "ろせんず",
        "買います。": "かいます。",
        "改札へ行く": "かいさつへいく",
        "特急は三番ホームですよ。": "とっきゅうはさんばんホームですよ。",
        "特急": "とっきゅう",
        "三番ホーム": "さんばんホーム",
        "自動改札": "じどうかいさつ",
        "時刻表": "じこくひょう",
        "普通電車ですか？": "ふつうでんしゃですか？",
        "まもなく電車が来ます。ドアにご注意ください。": "まもなくでんしゃがきます。ドアにごちゅういください。",
        "電車が": "でんしゃが",
        "来ます。": "きます。",
        "ご注意ください。": "ごちゅういください。",
        "乗車口": "じょうしゃぐち",
    },
}

# warmup 单字/符号略微放慢，兼顾清晰度与自然听感
WARMUP_SYMBOL_RATE = "-10%"


def collect_node_texts(lang_pack: dict) -> list[str]:
    """按顺序去重收集该语言正关及热身例词中所有可点击朗读的文本。"""
    seen: set[str] = set()
    ordered: list[str] = []

    def add(raw: str | None) -> None:
        if not raw:
            return
        text = raw.strip()
        if not text or text in seen:
            return
        seen.add(text)
        ordered.append(text)

    warmup = lang_pack.get("warmup")
    if isinstance(warmup, dict):
        for sym in warmup.get("symbols", []):
            add(sym.get("exampleWord"))

    for node in lang_pack.get("nodes", []):
        add(node.get("speechText"))
        for token in node.get("tokens", []):
            add(token.get("text"))
        for spot in node.get("hotspots", []):
            add(spot.get("text"))
        for choice in node.get("choices", []):
            add(choice.get("text"))

    return ordered


def collect_warmup_symbols(lang_code: str, lang_pack: dict) -> list[tuple[str, str, str]]:
    """
    收集该语言下所有独立的热身符号音频任务，返回 (filename, tts_text, char_label) 列表。
    每个符号独立命名为 warmup_<lang>_<audioId>.mp3，绝不与正关单词共用文件。
    """
    warmup = lang_pack.get("warmup")
    if not isinstance(warmup, dict):
        return []

    seen_files: set[str] = set()
    items: list[tuple[str, str, str]] = []

    for idx, sym in enumerate(warmup.get("symbols", []), start=1):
        audio_id = (sym.get("audioId") or f"sym{idx}").strip()
        tts_text = (sym.get("ttsText") or sym.get("speechText") or sym.get("char") or "").strip()
        char_label = (sym.get("char") or audio_id).strip()
        if not tts_text:
            continue
        filename = f"warmup_{lang_code}_{audio_id}.mp3"
        if filename in seen_files:
            continue
        seen_files.add(filename)
        items.append((filename, tts_text, char_label))

    quiz = warmup.get("quiz")
    if isinstance(quiz, dict):
        q_audio_id = (quiz.get("audioId") or "").strip()
        q_tts = (quiz.get("audioText") or "").strip()
        if q_audio_id and q_tts:
            filename = f"warmup_{lang_code}_{q_audio_id}.mp3"
            if filename not in seen_files:
                seen_files.add(filename)
                items.append((filename, q_tts, f"quiz:{q_audio_id}"))

    return items


def make_filename(lang_code: str, text: str) -> str:
    """根据语言与文本内容生成稳定的纯 ASCII 文件名。"""
    digest = hashlib.sha1(f"{lang_code}:{text}".encode("utf-8")).hexdigest()[:10]
    return f"{lang_code}_{digest}.mp3"


async def synthesize_one(
    sem: asyncio.Semaphore,
    text: str,
    voice: str,
    rate: str,
    out_file: Path,
    force: bool,
) -> tuple[str, bool]:
    if not force and out_file.exists() and out_file.stat().st_size > 0:
        return (out_file.name, False)

    async with sem:
        last_err: Exception | None = None
        for attempt in range(1, 4):
            try:
                communicate = edge_tts.Communicate(text=text, voice=voice, rate=rate)
                await communicate.save(str(out_file))
                if out_file.exists() and out_file.stat().st_size > 0:
                    return (out_file.name, True)
            except Exception as err:  # noqa: BLE001
                last_err = err
                await asyncio.sleep(0.8 * attempt)
        raise RuntimeError(f"生成失败 ({voice})「{text}」: {last_err}")


async def main() -> None:
    parser = argparse.ArgumentParser(description="批量生成指定关卡的三语 MP3 音频")
    parser.add_argument("--day", type=int, default=1, help="关卡编号，默认 1（读取 public/data/day{day}.json）")
    parser.add_argument("--force", action="store_true", help="覆盖已存在的全部 MP3 文件")
    parser.add_argument(
        "--warmup-only",
        action="store_true",
        help="仅删除旧热身缓存并重新生成 warmup_*.mp3（语速 -10%），正关复用现有文件",
    )
    parser.add_argument(
        "--lang",
        choices=["jp", "en", "kr"],
        default=None,
        help="可选：仅重新生成指定语言的音频（搭配 --warmup-only 实用）",
    )
    args = parser.parse_args()

    day = args.day
    data_path = ROOT_DIR / "public" / "data" / f"day{day}.json"
    out_dir = ROOT_DIR / "public" / "audio" / f"day{day}"
    manifest_path = out_dir / "manifest.json"

    if not data_path.exists():
        print(f"[ERROR] 找不到剧本文件: {data_path}", file=sys.stderr)
        sys.exit(1)

    out_dir.mkdir(parents=True, exist_ok=True)
    script_data = json.loads(data_path.read_text(encoding="utf-8"))
    languages: dict[str, dict] = script_data.get("languages", {})

    manifest: dict[str, dict[str, str]] = {"_warmup": {}}
    symbols_root = ROOT_DIR / "public" / "audio" / "symbols"
    referenced_files: set[str] = set()
    tasks: list[asyncio.Task[tuple[str, bool]]] = []
    warmup_summary: list[tuple[str, str, str, str]] = []
    sem = asyncio.Semaphore(5)

    for lang_code, lang_pack in languages.items():
        voice = VOICE_MAP.get(lang_code)
        if not voice:
            continue
        speech_lang = lang_pack.get("speechLang", lang_code)
        default_rate = RATE_MAP.get(lang_code, "+0%")
        manifest[speech_lang] = {}

        # 1. 处理独立的热身符号音频（优先映射已存在的开源真人单音 symbols/，否则直连 warmup_*.mp3，避免前端 404 探测）
        warmup_items = collect_warmup_symbols(lang_code, lang_pack)
        for filename, tts_text, char_label in warmup_items:
            out_file = out_dir / filename
            referenced_files.add(filename)
            audio_id = filename.removeprefix(f"warmup_{lang_code}_").removesuffix(".mp3")

            resolved_url = f"/audio/day{day}/{filename}"
            for ext in ("mp3", "ogg", "wav"):
                sym_file = symbols_root / lang_code / f"{audio_id}.{ext}"
                if sym_file.is_file() and sym_file.stat().st_size > 0:
                    resolved_url = f"/audio/symbols/{lang_code}/{audio_id}.{ext}"
                    break
            manifest["_warmup"][f"{lang_code}:{audio_id}"] = resolved_url
            warmup_summary.append((lang_code, char_label, tts_text, resolved_url))

            if args.lang and args.lang != lang_code:
                continue

            if args.warmup_only or args.force:
                if out_file.exists():
                    out_file.unlink()

            tasks.append(
                asyncio.create_task(
                    synthesize_one(
                        sem,
                        tts_text,
                        voice,
                        WARMUP_SYMBOL_RATE,
                        out_file,
                        args.force or args.warmup_only,
                    )
                )
            )

        # 2. 处理正关与例词音频（<lang>_<sha1>.mp3）
        override_map = TTS_OVERRIDE_MAP.get(lang_code, {})
        for text in collect_node_texts(lang_pack):
            filename = make_filename(lang_code, text)
            out_file = out_dir / filename
            referenced_files.add(filename)
            manifest[speech_lang][text] = f"/audio/day{day}/{filename}"

            if args.lang and args.lang != lang_code:
                continue

            if args.warmup_only and out_file.exists() and out_file.stat().st_size > 0:
                continue

            tts_input = override_map.get(text, text)
            tasks.append(
                asyncio.create_task(
                    synthesize_one(sem, tts_input, voice, default_rate, out_file, args.force)
                )
            )

    print(
        f"Day {day} 准备处理 {len(tasks)} 条音频（模式: {'仅重生成热身' if args.warmup_only else '全量检查'}，输出目录: {out_dir}）..."
    )
    results = await asyncio.gather(*tasks)

    # 清理不再被引用的旧热身/孤儿 mp3 缓存
    removed_orphans = 0
    for mp3_path in out_dir.glob("*.mp3"):
        if mp3_path.name not in referenced_files:
            mp3_path.unlink()
            removed_orphans += 1

    generated_count = sum(1 for _, created in results if created)
    skipped_count = len(results) - generated_count

    manifest_path.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )

    print(
        f"Day {day} 完成！新生成 {generated_count} 个 MP3，复用 {skipped_count} 个，清理旧缓存 {removed_orphans} 个。"
    )
    print("\n--- Warmup 符号音频对照 ---")
    for lang_code, char_label, tts_text, filename in warmup_summary:
        print(f"[{lang_code}] {char_label} -> ttsText=\"{tts_text}\" -> {filename}")


if __name__ == "__main__":
    asyncio.run(main())
