#!/usr/bin/env python3
"""Automated unit & integration tests for MusicArch."""

from __future__ import annotations

import hashlib
import json
import os
import subprocess
import struct
import sys
import tempfile
import unittest
from pathlib import Path

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPTS_DIR = os.path.join(ROOT_DIR, "scripts")

if SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, SCRIPTS_DIR)

import audit_public_output  # noqa: E402
import bili_matcher  # noqa: E402
import build_data  # noqa: E402
import neriplayer_v5  # noqa: E402


def _encode_varint(v: int) -> bytes:
    v &= (1 << 64) - 1
    out = bytearray()
    while v >= 0x80:
        out.append((v & 0x7F) | 0x80)
        v >>= 7
    out.append(v)
    return bytes(out)


def _zigzag(v: int) -> int:
    return ((v << 1) ^ (v >> 63)) & ((1 << 64) - 1)


def _write_part(buf: bytearray, data: bytes) -> None:
    buf.extend(_encode_varint(len(data)))
    buf.extend(data)


def _proto(*values: int | bytes) -> bytes:
    """Encode consecutive protobuf fields starting at tag 1 for synthetic archives."""
    out = bytearray()
    for tag, value in enumerate(values, 1):
        if isinstance(value, int):
            out.extend(_encode_varint(tag << 3))
            out.extend(_encode_varint(value))
        else:
            out.extend(_encode_varint((tag << 3) | 2))
            _write_part(out, value)
    return bytes(out)


def _compress(raw: bytes) -> bytes:
    try:
        from compression import zstd
        return zstd.compress(raw)
    except ImportError:
        try:
            import zstandard
            return zstandard.ZstdCompressor().compress(raw)
        except ImportError:
            return subprocess.check_output(["zstd", "-qc"], input=raw)


def _digest(raw: bytes) -> bytes:
    return hashlib.sha256(raw).hexdigest().encode("ascii")


def _frame(kind: int, body: bytes) -> bytes:
    return struct.pack(">BI", kind, len(body)) + body


def _fixture(directory: Path, patched: bool, *, wrong_hash: bool = False) -> Path:
    """Build a V5 snapshot from synthetic records, without a private checkout."""
    def stream(raw: bytes) -> bytes:
        compressed = _compress(raw)
        key = _digest(compressed)
        (directory / f"neriplayer-sync-v4-{key.decode()}.zst").write_bytes(compressed)
        return _proto(_proto(key, _digest(raw), len(raw), len(compressed)), len(raw), 1)

    # One compact row for a playlist with no fields, followed by a literal song.
    block = _proto(b"\x01\x01\x00", b"\x01\x05kind1\x01\x00\x00", b"\x00", b"\x00")
    compact = bytearray(b"NPCOMP01\x00")
    _write_part(compact, block)
    old = _proto(1, b"old")
    compact.extend(b"\x01\x02")
    _write_part(compact, old)
    playlist = _frame(1, b"")
    raw = playlist + _frame(2, old)
    base = _proto(stream(bytes(compact)), 2, len(raw), _digest(raw))
    empty = b"\x10\x00\x18\x00"
    patch = empty
    if patched:
        new = _frame(2, _proto(2, b"new"))
        # Copy the playlist, skip the original song, add its replacement.
        patch = stream(b"NPPTCH01\x04\x05\x06" + new)
        raw = playlist + new
    main = _proto(base, patch, 2, len(raw), b"0" * 64 if wrong_hash else _digest(raw))

    # One standalone lyric group, referenced by a private legacy record.
    group = b"\x00\x03\x03\x01\x00\x03\x09\x08" + bytes(8) + b"\x03abc"
    pool = _proto(stream(group), 1, 3)
    lyric = b"\x52\x41#" + _digest(b"abc")
    legacy_raw = _frame(15, lyric)
    legacy = _proto(stream(b"NPCOMP01\x01\x0f" + _encode_varint(len(lyric)) + lyric),
                    1, len(legacy_raw), _digest(legacy_raw))
    header = _proto(b"2.0", b"private-device", b"private-name", 123456)
    manifest = _proto(5, 1, header, main, legacy, pool)
    compressed = _compress(manifest)
    path = directory / "neriplayer-sync-v3.manifest"
    path.write_bytes(b"NPSYNC05" + struct.pack(">I", len(manifest)) + hashlib.sha256(compressed).digest() + compressed)
    return path


class TestNeriPlayerV5AndPrivacy(unittest.TestCase):
    def test_independent_base_and_patched_records(self) -> None:
        for patched in (False, True):
            with self.subTest(patched=patched), tempfile.TemporaryDirectory() as td:
                _fixture(Path(td), patched)
                archive = neriplayer_v5.decode_archive(td)
                self.assertEqual((archive.protocol, archive.schema), (5, 1))
                self.assertEqual(archive.header_last_modified_ms, 123456)
                self.assertEqual(archive.record_kind_counts, {1: 1, 2: 1})
                self.assertEqual([s.name for s in archive.playlists[0].songs], ["new" if patched else "old"])
                self.assertNotIn("private-device", repr(archive))

    def test_reject_bad_manifest_or_unsupported_version(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            path = _fixture(Path(td), True)
            data = path.read_bytes()
            path.write_bytes(b"NPSYNC04" + data[8:])
            with self.assertRaisesRegex(neriplayer_v5.ArchiveDecodeError, "expected NPSYNC05"):
                neriplayer_v5.decode_archive(td)
            path.write_bytes(data[:-1] + bytes([data[-1] ^ 1]))
            with self.assertRaisesRegex(neriplayer_v5.ArchiveDecodeError, "Manifest checksum"):
                neriplayer_v5.decode_archive(td)

    def test_reject_missing_or_corrupt_patch_object(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            _fixture(Path(td), True)
            path = next(p for p in Path(td).glob("*.zst")
                        if neriplayer_v5.zstd_decompress(p.read_bytes()).startswith(b"NPPTCH01"))
            data = path.read_bytes()
            path.unlink()
            with self.assertRaisesRegex(neriplayer_v5.ArchiveDecodeError, "Missing V5 chunk"):
                neriplayer_v5.decode_archive(td)
            path.write_bytes(data[:-1] + bytes([data[-1] ^ 1]))
            with self.assertRaisesRegex(neriplayer_v5.ArchiveDecodeError, "compressed object checksum"):
                neriplayer_v5.decode_archive(td)

    def test_reject_inconsistent_target(self) -> None:
        for patched in (False, True):
            with self.subTest(patched=patched), tempfile.TemporaryDirectory() as td:
                _fixture(Path(td), patched, wrong_hash=True)
                with self.assertRaisesRegex(neriplayer_v5.ArchiveDecodeError, "SHA-256" if patched else "without a patch"):
                    neriplayer_v5.decode_archive(td)

    def test_reject_missing_lyric_reference(self) -> None:
        with self.assertRaisesRegex(neriplayer_v5.ArchiveDecodeError, "lyric reference"):
            neriplayer_v5._check_lyric_refs(b"\x52\x41#" + _digest(b"absent"), set())

    def test_audit_rejects_v5_manifest_and_patch_markers(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            for marker in ("NPSYNC05", "NPPTCH01"):
                with self.subTest(marker=marker):
                    Path(td, "index.html").write_text(marker)
                    errors = audit_public_output.audit_directory(td)
                    self.assertTrue(any("NeriPlayer sync binary magic" in error for error in errors))

    def test_reject_invalid_patch_operations(self) -> None:
        base = _frame(1, b"")
        target = neriplayer_v5._RecordTotals(1, len(base), _digest(base).decode())
        # Unknown op, zero run, truncated ADD, overrun, unread base, trailing op, noncanonical varint.
        for ops in (b"\x07", b"\x00", b"\x05\x06\x01", b"\x08", b"\x06" + base, b"\x04\x04", b"\x84\x00"):
            with self.subTest(ops=ops), self.assertRaises(neriplayer_v5.ArchiveDecodeError):
                neriplayer_v5._apply_patch(base, 1, b"NPPTCH01" + ops, target)

    def test_lyric_pool_decoder_mode0_roundtrip(self) -> None:
        # Construct a standalone V5 group containing one mode-0 lyric body with LRC timestamps
        body = b"[00:12.34]Hello\n[01:02.05]World"
        # Mode 0 parts: layout, 8 numeric columns, literals
        layout = bytearray()
        layout.extend(_encode_varint(1))  # 1 body
        layout.extend(_encode_varint(2))  # 2 timestamps
        # Timestamp 1: literal="" (len 0), kind 0 sep 1 ([mm:ss.xx]), widths 2,2,2
        layout.extend(_encode_varint(0))
        layout.extend(bytes([0, 1]))
        for w in (2, 2, 2):
            layout.extend(_encode_varint(w))
        # Timestamp 2: literal="Hello\n" (len 6), kind 0 sep 1, widths 2,2,2
        layout.extend(_encode_varint(6))
        layout.extend(bytes([0, 1]))
        for w in (2, 2, 2):
            layout.extend(_encode_varint(w))
        # Trailing literal: "World" (len 5)
        layout.extend(_encode_varint(5))

        # Numeric columns (slots 0, 1, 2 used for kind 0)
        cols = [bytearray() for _ in range(8)]
        # slot 0 (delta zigzag): 0, then 1 (delta +1)
        cols[0].extend(_encode_varint(_zigzag(0)))
        cols[0].extend(_encode_varint(_zigzag(1)))
        # slot 1 (raw): 12, then 2
        cols[1].extend(_encode_varint(12))
        cols[1].extend(_encode_varint(2))
        # slot 2 (raw): 34, then 5
        cols[2].extend(_encode_varint(34))
        cols[2].extend(_encode_varint(5))

        num_packed = bytearray()
        num_packed.extend(_encode_varint(8))
        for c in cols:
            _write_part(num_packed, bytes(c))

        literals = b"Hello\nWorld"
        group = bytearray()
        group.append(0)  # mode 0
        group.extend(_encode_varint(3))
        _write_part(group, bytes(layout))
        _write_part(group, bytes(num_packed))
        _write_part(group, literals)

        self.assertEqual(neriplayer_v5._decode_lyric_group(bytes(group)), [body])

    def test_sanitization_and_bili_album_parsing(self) -> None:
        self.assertEqual(build_data.sanitize_album_name("Netease示例专辑", "netease"), "示例专辑")
        self.assertEqual(build_data.sanitize_album_name("Netease", "netease"), "")
        self.assertEqual(build_data.sanitize_album_name("Bilibili||BV0000000000", "bilibili"), "")
        self.assertEqual(bili_matcher.extract_bvid_from_album("Bilibili|42|BV0000000000"), "BV0000000000")
        self.assertEqual(bili_matcher.extract_cid_from_song("Bilibili|42|BV0000000000", ""), 42)
        self.assertEqual(bili_matcher.extract_cid_from_song("Bilibili||BV0000000000", "99"), 99)

        self.assertEqual(
            build_data.sanitize_cover_url(
                [
                    "file:///storage/emulated/0/cover.jpg",
                    "https://p3.music.126.net/x.jpg?token=secret123",
                    "http://p3.music.126.net/ok.jpg",
                ]
            ),
            "https://p3.music.126.net/ok.jpg",
        )

    def test_same_recording_matcher(self) -> None:
        def score(title, artist, video, part="", multi=False):
            return bili_matcher.score_same_recording_page(
                song_title=title, song_artist=artist, expected_duration_ms=200_000,
                video_title=video, uploader="Studio", page_part=part,
                page_duration_sec=201, is_multi_page=multi,
            )

        self.assertIsNotNone(score("風島", "藍貓", "【Hi-Res无损】蓝猫《风岛》"))
        self.assertTrue(score("Amber Lens", "Unit Five", "Unit Five - Amber Lens Official MV")[1])
        for suffix in ("Live", "翻唱", "cover", "动态鼓谱", "录音笔", "歌切", "中文译改"):
            with self.subTest(suffix=suffix):
                self.assertIsNone(score("风岛", "蓝猫", f"蓝猫 风岛 {suffix}"))
        self.assertIsNone(score("风", "蓝猫", "蓝猫《风岛》"))
        self.assertIsNotNone(score("风", "蓝猫", "蓝猫《风》（无损音频）"))
        self.assertIsNone(score("Amber Lens", "Zio", "Amber Lens - Zion"))
        self.assertIsNotNone(score("风岛", "蓝猫", "无损合集", "03. 蓝猫 - 风岛", True))

    def test_offline_build_and_privacy_audit(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            _fixture(Path(root), True)
            archive = neriplayer_v5.decode_archive(root)
        pl = archive.playlists[0]
        pl.name = "private-list"
        song = pl.songs[0]
        song.custom_name = "private-alias"
        song.custom_artist = "private-artist"
        song.custom_cover_url = "https://p1.music.126.net/private-cover.jpg"
        song.media_uri = "file:///private-path"
        song.channel_id = "netease"
        archive.track_stats = [
            neriplayer_v5.SyncTrackStatRecord("private-key", t, "", "", 5000, 2, 0, 0, "", 0, 0, 0)
            for t in ["new", "private-track"]
        ]
        archive.stat_buckets = [
            neriplayer_v5.SyncStatBucketRecord(0, "private-key", t, "", "", 5000, 2, "2024-03-08")
            for t in ["new", "private-track"]
        ]
        meta, catalog, stats = build_data.build_public_payloads(archive)
        self.assertNotIn("private-", json.dumps([meta, catalog, stats]))
        self.assertFalse(stats["daily"])
        self.assertFalse(stats["leaderboardByPlays"])
        self.assertEqual(catalog["playlists"][0]["id"], "list:1")
        self.assertFalse(build_data.build_public_payloads(archive, playlist_names=["other"])[1]["tracks"])
        _, named, opt_in = build_data.build_public_payloads(
            archive, include_stats=True, keep_playlist_names=True, playlist_names=[pl.name],
        )
        self.assertEqual(named["playlists"][0]["name"], pl.name)
        self.assertEqual(opt_in["daily"][0]["plays"], 2)
        self.assertEqual(opt_in["cumulativeSummary"]["totalPlays"], 2)
        self.assertNotIn("private-", json.dumps(opt_in))
        self.assertEqual(meta["counts"]["trackCount"], len(catalog["tracks"]))
        self.assertEqual(meta["counts"]["playlistCount"], len(catalog["playlists"]))
        self.assertEqual(meta["counts"]["statTrackCount"], stats["cumulativeSummary"]["trackCount"])

        with tempfile.TemporaryDirectory() as td:
            os.makedirs(os.path.join(td, "assets"), exist_ok=True)
            os.makedirs(os.path.join(td, "data"), exist_ok=True)
            for name, payload in [
                ("index.html", "<html>ok</html>"),
                (os.path.join("assets", "app.js"), "console.log('ok');"),
                (os.path.join("assets", "app.css"), "body{color:#fff}"),
            ]:
                with open(os.path.join(td, name), "w", encoding="utf-8") as fh:
                    fh.write(payload)
            for name, data_obj in [("meta.json", meta), ("catalog.json", catalog), ("stats.json", stats)]:
                with open(os.path.join(td, "data", name), "w", encoding="utf-8") as fh:
                    json.dump(data_obj, fh)

            self.assertEqual(audit_public_output.audit_directory(td), [])

            # Inject forbidden key & secret token -> must fail audit
            bad_stats = dict(stats)
            bad_stats["deviceId"] = "secret-device"
            with open(os.path.join(td, "data", "stats.json"), "w", encoding="utf-8") as fh:
                json.dump(bad_stats, fh)
            with open(os.path.join(td, "index.html"), "w", encoding="utf-8") as fh:
                fh.write("<html>ghp_" + "X" * 30 + "</html>")
            violations = audit_public_output.audit_directory(td)
            self.assertGreaterEqual(len(violations), 2)
            self.assertNotIn("X" * 30, str(violations))
            Path(td, "data", "notes.json").write_text("{}")
            self.assertTrue(any("Unexpected file" in e for e in audit_public_output.audit_directory(td)))

    def test_collection_adapter(self) -> None:
        song = {"source": "netease", "id": "1001", "title": "Paper Orbit", "deviceName": "private"}
        video = {"source": "bilibili", "id": 42, "bvid": "BV0000000000", "cid": 2, "title": "Ocean Ink"}
        data = {"playlists": [
            {"name": "A", "tracks": [song, song]}, {"name": "B", "tracks": [song, video]},
        ]}
        with tempfile.TemporaryDirectory() as td:
            path = Path(td, "songs.json")
            path.write_text(json.dumps(data))
            _, catalog, _ = build_data.build_public_payloads(build_data.read_collection(str(path)))
            self.assertNotIn("private", json.dumps(catalog))
            self.assertEqual(len(catalog["tracks"]), 2)
            self.assertEqual(catalog["playlists"][0]["trackCount"], 1)
            self.assertEqual(catalog["tracks"][0]["playlists"], ["list:1", "list:2"])
            self.assertEqual(catalog["tracks"][1]["bilibili"]["cid"], 2)
            song["id"] = "file:///invalid"
            path.write_text(json.dumps(data))
            with self.assertRaises(ValueError):
                build_data.read_collection(str(path))

    def test_incremental_prev_catalog_reuses_unchanged_tracks(self) -> None:
        def make_song(sid: int, name: str, artist: str, dur: int) -> neriplayer_v5.SyncSongRecord:
            return neriplayer_v5.SyncSongRecord(
                song_id=sid,
                name=name,
                artist=artist,
                album=f"NeteaseAlbum {sid}",
                album_id=sid,
                duration_ms=dur,
                cover_url="",
                media_uri="",
                added_at=0,
                custom_cover_url="",
                custom_name="",
                custom_artist="",
                original_name=name,
                original_artist=artist,
                original_cover_url="",
                channel_id="netease",
                audio_id=str(sid),
                sub_audio_id="",
            )

        archive = neriplayer_v5.DecodedArchive(
            protocol=5,
            schema=1,
            header_last_modified_ms=1700000000000,
            record_count=3,
            raw_data_bytes=128,
            playlists=[
                neriplayer_v5.SyncPlaylistRecord(
                    playlist_id=1,
                    name="我喜欢的音乐",
                    created_at=0,
                    modified_at=0,
                    is_deleted=False,
                    songs=[
                        make_song(1001, "Old Song", "Artist A", 200_000),
                        make_song(2002, "New Favorite", "Artist B", 210_000),
                    ],
                )
            ],
            favorite_playlists=[],
            track_stats=[],
            stat_buckets=[],
            record_kind_counts={1: 1, 2: 2},
        )
        probed_ids: list[str] = []

        def fake_probe(durations_ms, offline=False):
            probed_ids.extend(durations_ms.keys())
            return {sid: "playable" for sid in durations_ms}

        orig_probe = build_data.probe_netease_statuses
        try:
            build_data.probe_netease_statuses = fake_probe
            with tempfile.TemporaryDirectory() as td:
                prev_path = Path(td) / "catalog.json"
                prev_path.write_text(
                    json.dumps(
                        {
                            "tracks": [
                                {
                                    "id": "netease:1001",
                                    "source": "netease",
                                    "sourceId": "1001",
                                    "durationMs": 200_000,
                                    "neteaseStatus": "geo_uncertain",
                                    "fallbacks": [{"bvid": "BV0000000001", "cid": 123}],
                                }
                            ]
                        }
                    ),
                    encoding="utf-8",
                )
                _, catalog, _ = build_data.build_public_payloads(
                    archive,
                    cache_file=str(Path(td) / "cache.json"),
                    offline=False,
                    prev_catalog_file=str(prev_path),
                )
        finally:
            build_data.probe_netease_statuses = orig_probe

        # Only the newly added track (2002) should be probed; existing track (1001) reuses status & fallbacks
        self.assertEqual(probed_ids, ["2002"])
        by_id = {t["id"]: t for t in catalog["tracks"]}
        self.assertEqual(by_id["netease:1001"]["neteaseStatus"], "geo_uncertain")
        self.assertEqual(len(by_id["netease:1001"]["fallbacks"]), 1)
        self.assertEqual(by_id["netease:2002"]["neteaseStatus"], "playable")


if __name__ == "__main__":
    unittest.main()
