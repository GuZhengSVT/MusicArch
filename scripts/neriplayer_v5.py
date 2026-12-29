#!/usr/bin/env python3
"""Decode NeriPlayer V5 sync archives and verify base, patch and restored records.

The NPSYNC05 manifest still references neriplayer-sync-v4-*.zst objects.
Each NPCOMP01 stream is independent. NPPTCH01 operates on complete record frames.
"""

from __future__ import annotations

import hashlib
import io
import os
import shutil
import struct
import subprocess
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Tuple

MANIFEST_FILE = "neriplayer-sync-v3.manifest"
V5_MAGIC = b"NPSYNC05"
PATCH_MAGIC = b"NPPTCH01"
MAX_V5_LEGACY_BYTES = 256 * 1024 * 1024
MAX_V5_POOL_BYTES = 256 * 1024 * 1024
MAX_V5_BODIES = 524288
COMPACT_MAIN_MAGIC = b"NPCOMP01"

MAX_OBJECT_BYTES = 2 * 1024 * 1024
MAX_RAW_BYTES = 1024 * 1024
MAX_COMPACT_RAW_BYTES = 4 * 1024 * 1024
MAX_INDEX_RAW_BYTES = 128 * 1024
MAX_TREE_DEPTH = 8
INDEX_FANOUT = 512
BLOCK_BYTES = 2 * 1024 * 1024
MAX_RECORD_BYTES = 64 * 1024 * 1024
MAX_PART_BYTES = 16 * 1024 * 1024
MAX_ROWS = 32768
MAX_FIELDS = 262144
MAX_GROUP_BYTES = 4 * 1024 * 1024
MAX_BODY_BYTES = 2 * 1024 * 1024
MAX_BODIES = 4096
MAX_PALETTE = 65536
MAX_NUMBER = 999_999_999_999_999_999

CHILD_CONTEXTS: Dict[str, Dict[int, str]] = {
    "song": {27: "token"},
    "kind5": {2: "song"},
    "kind8": {16: "shard"},
    "kind9": {17: "shard"},
    "kind10": {7: "token"},
    "kind11": {12: "shard", 18: "token"},
    "kind12": {6: "shard"},
    "kind13": {7: "shard"},
    "kind16": {2: "token"},
}

CONTEXTS = {f"kind{i}" for i in range(256)} | {"song", "token", "shard"}


class ArchiveDecodeError(ValueError):
    """Raised when a sync archive fails validation or checksum checks."""


def zstd_decompress(data: bytes) -> bytes:
    """Decompress Zstandard bytes across Python 3.14+ stdlib, zstandard, or zstd CLI."""
    try:
        from compression import zstd as std_zstd  # Python 3.14+

        return std_zstd.decompress(data)
    except ImportError:
        pass
    try:
        import zstandard  # type: ignore

        return zstandard.ZstdDecompressor().decompress(data, max_output_size=MAX_COMPACT_RAW_BYTES + 1024)
    except ImportError:
        pass
    zstd_bin = shutil.which("zstd")
    if not zstd_bin:
        raise ArchiveDecodeError("No Zstandard decoder available (need Python 3.14+, zstandard, or zstd CLI)")
    proc = subprocess.run([zstd_bin, "-dc"], input=data, capture_output=True, check=False)
    if proc.returncode != 0:
        raise ArchiveDecodeError(f"zstd decompression failed: {proc.stderr.decode('utf-8', 'ignore')}")
    return proc.stdout


def _sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _is_hex64(value: str) -> bool:
    return len(value) == 64 and all(c in "0123456789abcdef" for c in value)


# --- Wire primitives ---

def _read_varint_buf(buf: bytes, pos: int) -> Tuple[int, int]:
    result = 0
    n = len(buf)
    for shift_idx in range(10):
        if pos >= n:
            raise ArchiveDecodeError("Truncated protobuf varint")
        b = buf[pos]
        pos += 1
        if shift_idx == 9 and b > 1:
            raise ArchiveDecodeError("Protobuf varint overflow")
        result |= (b & 0x7F) << (7 * shift_idx)
        if b < 0x80:
            return result, pos
    raise ArchiveDecodeError("Protobuf varint overflow")


def _read_varint_stream(stream: io.BytesIO, canonical: bool = True, max_bytes: int = 10) -> int:
    result = 0
    for idx in range(max_bytes):
        raw = stream.read(1)
        if not raw:
            raise ArchiveDecodeError("Truncated varint")
        b = raw[0]
        if max_bytes == 10 and idx == 9 and b > 1:
            raise ArchiveDecodeError("Varint overflow")
        result |= (b & 0x7F) << (7 * idx)
        if b < 0x80:
            if canonical and idx != 0 and b == 0:
                raise ArchiveDecodeError("Noncanonical varint")
            return result
    raise ArchiveDecodeError("Varint overflow")


def _read_count(stream: io.BytesIO, maximum: int) -> int:
    val = _read_varint_stream(stream, canonical=True)
    if val < 0 or val > maximum:
        raise ArchiveDecodeError(f"Size {val} exceeds budget {maximum}")
    return val


def _read_exact(stream: io.BytesIO, length: int) -> bytes:
    if length < 0:
        raise ArchiveDecodeError("Negative read length")
    data = stream.read(length)
    if len(data) != length:
        raise ArchiveDecodeError("Truncated stream payload")
    return data


def _read_part(stream: io.BytesIO, maximum: int = MAX_PART_BYTES) -> bytes:
    return _read_exact(stream, _read_count(stream, maximum))


def _encode_varint(value: int) -> bytes:
    v = value & ((1 << 64) - 1)
    out = bytearray()
    while v >= 0x80:
        out.append((v & 0x7F) | 0x80)
        v >>= 7
    out.append(v)
    return bytes(out)


def _unzigzag(value: int) -> int:
    return (value >> 1) ^ -(value & 1)


def _parse_proto_fields(data: bytes) -> List[Tuple[int, int, object]]:
    pos = 0
    n = len(data)
    out: List[Tuple[int, int, object]] = []
    while pos < n:
        key, pos = _read_varint_buf(data, pos)
        tag = key >> 3
        wire = key & 7
        if tag < 1 or tag > 536_870_911:
            raise ArchiveDecodeError(f"Invalid protobuf tag {tag}")
        if wire == 0:
            val, pos = _read_varint_buf(data, pos)
        elif wire == 1:
            if pos + 8 > n:
                raise ArchiveDecodeError("Truncated fixed64 field")
            val = data[pos : pos + 8]
            pos += 8
        elif wire == 2:
            ln, pos = _read_varint_buf(data, pos)
            if pos + ln > n:
                raise ArchiveDecodeError("Truncated length-delimited field")
            val = data[pos : pos + ln]
            pos += ln
        elif wire == 5:
            if pos + 4 > n:
                raise ArchiveDecodeError("Truncated fixed32 field")
            val = data[pos : pos + 4]
            pos += 4
        else:
            raise ArchiveDecodeError(f"Unsupported protobuf wire type {wire}")
        out.append((tag, wire, val))
    return out


def _proto_dict(data: bytes) -> Dict[int, List[Tuple[int, object]]]:
    mapping: Dict[int, List[Tuple[int, object]]] = defaultdict(list)
    for tag, wire, val in _parse_proto_fields(data):
        mapping[tag].append((wire, val))
    return mapping


def _p_str(d: Dict[int, List[Tuple[int, object]]], tag: int, default: str = "") -> str:
    if tag not in d:
        return default
    wire, val = d[tag][-1]
    if wire != 2 or not isinstance(val, (bytes, bytearray)):
        raise ArchiveDecodeError(f"Expected bytes/string at tag {tag}")
    return bytes(val).decode("utf-8", "strict")


def _p_bytes(d: Dict[int, List[Tuple[int, object]]], tag: int) -> Optional[bytes]:
    if tag not in d:
        return None
    wire, val = d[tag][-1]
    if wire != 2 or not isinstance(val, (bytes, bytearray)):
        raise ArchiveDecodeError(f"Expected bytes at tag {tag}")
    return bytes(val)


def _p_int(d: Dict[int, List[Tuple[int, object]]], tag: int, default: int = 0) -> int:
    if tag not in d:
        return default
    wire, val = d[tag][-1]
    if wire != 0 or not isinstance(val, int):
        raise ArchiveDecodeError(f"Expected varint at tag {tag}")
    return val - (1 << 64) if val >= (1 << 63) else val


def _p_bool(d: Dict[int, List[Tuple[int, object]]], tag: int, default: bool = False) -> bool:
    return bool(_p_int(d, tag, 1 if default else 0))


# --- Lyric groups (one per pool leaf) ---

def _decode_lyric_group(group_bytes: bytes) -> List[bytes]:
    inp = io.BytesIO(group_bytes)
    mode = _read_exact(inp, 1)[0]
    if mode not in (0, 1):
        raise ArchiveDecodeError(f"Invalid lyric body mode {mode}")
    expected_parts = 3 if mode == 0 else 5
    part_count = _read_varint_stream(inp, max_bytes=9)
    if part_count != expected_parts:
        raise ArchiveDecodeError("Invalid lyric part count")
    parts: List[bytes] = []
    total = 0
    for _ in range(expected_parts):
        sz = _read_varint_stream(inp, max_bytes=9)
        if sz > 2 * MAX_GROUP_BYTES + 512 * 1024:
            raise ArchiveDecodeError("Lyric part exceeds budget")
        total += sz
        if total > 5 * MAX_GROUP_BYTES:
            raise ArchiveDecodeError("Lyric group exceeds budget")
        parts.append(_read_exact(inp, sz))
    if inp.read(1):
        raise ArchiveDecodeError("Trailing lyric body content")

    if mode == 0:
        literals = parts[2]
    else:
        literals = _restore_unicode_literals(parts[2], parts[3], parts[4])
    if len(literals) > MAX_GROUP_BYTES:
        raise ArchiveDecodeError("Lyric literal group exceeds budget")

    return _restore_lyric_bodies(parts[0], parts[1], literals)


def _restore_unicode_literals(palette_raw: bytes, lengths_raw: bytes, content_raw: bytes) -> bytes:
    pi = io.BytesIO(palette_raw)
    count = _read_varint_stream(pi, max_bytes=9)
    if count <= 0 or count > MAX_PALETTE:
        raise ArchiveDecodeError("Invalid lyric palette count")
    palette: List[bytes] = []
    seen = set()
    for _ in range(count):
        sz = _read_varint_stream(pi, max_bytes=9)
        if sz > 4:
            raise ArchiveDecodeError("Invalid lyric palette entry length")
        raw = _read_exact(pi, sz)
        txt = raw.decode("utf-8", "strict")
        if len(txt) != 1:
            raise ArchiveDecodeError("Invalid lyric palette codepoint")
        cp = ord(txt)
        if cp in seen:
            raise ArchiveDecodeError("Duplicate lyric palette codepoint")
        seen.add(cp)
        palette.append(raw)
    if pi.read(1):
        raise ArchiveDecodeError("Trailing lyric palette content")

    li = io.BytesIO(lengths_raw)
    if _read_varint_stream(li, max_bytes=9) != 1:
        raise ArchiveDecodeError("Invalid lyric literal count")
    char_count = _read_varint_stream(li, max_bytes=9)
    if char_count > MAX_GROUP_BYTES or li.read(1) or len(content_raw) != char_count * 2:
        raise ArchiveDecodeError("Invalid lyric character table")

    out = bytearray()
    for idx in range(char_count):
        val = struct.unpack_from("<H", content_raw, idx * 2)[0]
        if val >= len(palette):
            raise ArchiveDecodeError("Invalid lyric palette index")
        out.extend(palette[val])
        if len(out) > MAX_GROUP_BYTES:
            raise ArchiveDecodeError("Lyric literals exceed budget")
    return bytes(out)


def _restore_lyric_bodies(layout_raw: bytes, numbers_raw: bytes, literals: bytes) -> List[bytes]:
    layout = io.BytesIO(layout_raw)
    ni = io.BytesIO(numbers_raw)
    if _read_varint_stream(ni, max_bytes=9) != 8:
        raise ArchiveDecodeError("Invalid lyric numeric column count")
    columns: List[io.BytesIO] = []
    for _ in range(8):
        col_sz = _read_varint_stream(ni, max_bytes=9)
        columns.append(io.BytesIO(_read_exact(ni, col_sz)))
    if ni.read(1):
        raise ArchiveDecodeError("Trailing lyric numeric columns")

    body_count = _read_varint_stream(layout, max_bytes=9)
    if body_count > MAX_BODIES:
        raise ArchiveDecodeError("Lyric body count exceeds budget")
    lit_pos = 0
    bodies: List[bytes] = []
    total = 0

    def append_literal(out: bytearray) -> None:
        nonlocal lit_pos
        cnt = _read_varint_stream(layout, max_bytes=9)
        if cnt > MAX_BODY_BYTES or cnt > len(literals) - lit_pos or len(out) + cnt > MAX_BODY_BYTES:
            raise ArchiveDecodeError("Invalid lyric literal slice")
        out.extend(literals[lit_pos : lit_pos + cnt])
        lit_pos += cnt

    for _ in range(body_count):
        out = bytearray()
        prev = [0] * 8
        tokens = _read_varint_stream(layout, max_bytes=9)
        if tokens > MAX_BODY_BYTES:
            raise ArchiveDecodeError("Lyric token count exceeds budget")
        for _ in range(tokens):
            append_literal(out)
            kind_b = layout.read(1)
            if not kind_b:
                raise ArchiveDecodeError("Truncated lyric timestamp kind")
            kind = kind_b[0]
            if kind == 0:
                sep = _read_exact(layout, 1)[0]
                if sep not in (0, 1):
                    raise ArchiveDecodeError("Invalid lyric separator")
                offset, pieces, opn, cls, seps = 0, 3, "[", "]", ":." if sep == 1 else "::"
            elif kind == 1:
                offset, pieces, opn, cls, seps = 3, 3, "(", ")", ",,"
            elif kind == 2:
                offset, pieces, opn, cls, seps = 6, 2, "[", "]", ","
            else:
                raise ArchiveDecodeError("Invalid lyric timestamp kind")

            rendered_pieces: List[str] = []
            for idx in range(pieces):
                width = _read_varint_stream(layout, max_bytes=9)
                if width <= 0 or width > 18:
                    raise ArchiveDecodeError("Invalid lyric numeric width")
                slot = offset + idx
                encoded = _read_varint_stream(columns[slot], max_bytes=9)
                number = prev[slot] + _unzigzag(encoded) if idx == 0 else encoded
                if number < 0 or number > MAX_NUMBER:
                    raise ArchiveDecodeError("Invalid lyric numeric value")
                prev[slot] = number
                dec = str(number)
                if len(dec) > width:
                    raise ArchiveDecodeError("Lyric numeric width overflow")
                rendered_pieces.append(dec.zfill(width))
            token_str = opn + rendered_pieces[0] + "".join(seps[i - 1] + rendered_pieces[i] for i in range(1, pieces)) + cls
            token_bytes = token_str.encode("ascii")
            if len(out) + len(token_bytes) > MAX_BODY_BYTES:
                raise ArchiveDecodeError("Lyric body exceeds budget")
            out.extend(token_bytes)
        append_literal(out)
        body = bytes(out)
        total += len(body)
        if total > MAX_GROUP_BYTES:
            raise ArchiveDecodeError("Lyric restored group exceeds budget")
        bodies.append(body)

    if layout.read(1) or lit_pos != len(literals):
        raise ArchiveDecodeError("Trailing lyric layout or literal bytes")
    for col in columns:
        if col.read(1):
            raise ArchiveDecodeError("Trailing lyric numeric content")
    return bodies


# --- Compact block decoder (NPCOMP01) ---

def _decode_compact_block(main_block: bytes, output: io.BytesIO) -> None:
    fields = _parse_proto_fields(main_block)
    if [(t, w) for t, w, _ in fields] != [(1, 2), (2, 2), (3, 2), (4, 2)]:
        raise ArchiveDecodeError("Invalid compact block sections")
    order_raw = bytes(fields[0][2])  # type: ignore[arg-type]
    shape_raw = bytes(fields[1][2])  # type: ignore[arg-type]
    values_raw = bytes(fields[2][2])  # type: ignore[arg-type]
    dict_raw = bytes(fields[3][2])  # type: ignore[arg-type]

    # 1. Dictionary
    di = io.BytesIO(dict_raw)
    dict_count = _read_count(di, MAX_FIELDS)
    dictionary: List[bytes] = []
    dict_meta = 0
    for _ in range(dict_count):
        if _read_exact(di, 1) != b"\x00":
            raise ArchiveDecodeError("V5 compact dictionaries require inline entries")
        raw = _read_part(di, BLOCK_BYTES)
        dict_meta += len(raw)
        dictionary.append(raw)
        if dict_meta > BLOCK_BYTES:
            raise ArchiveDecodeError("Compact dictionary exceeds budget")
    if di.read(1):
        raise ArchiveDecodeError("Unexpected trailing dictionary bytes")

    # 2. Columns
    si = io.BytesIO(shape_raw)
    vi = io.BytesIO(values_raw)
    shared_count = _read_count(vi, MAX_FIELDS)
    shared: List[int] = []
    prev_shared = 0
    for _ in range(shared_count):
        prev_shared += _unzigzag(_read_varint_stream(vi))
        shared.append(prev_shared)

    table_count = _read_count(si, len(CONTEXTS))
    tables: Dict[str, List[List[Tuple[int, bytes]]]] = {}
    total_rows = 0
    total_fields = 0

    for _ in range(table_count):
        ctx = _read_part(si, 16).decode("ascii")
        if ctx not in CONTEXTS or ctx in tables:
            raise ArchiveDecodeError(f"Invalid compact table context {ctx!r}")
        rcount = _read_count(si, MAX_FIELDS)
        total_rows += rcount
        if total_rows > MAX_FIELDS + MAX_ROWS:
            raise ArchiveDecodeError("Compact row budget exceeded")
        row_keys_list: List[List[int]] = []
        expected: Counter = Counter()
        for _ in range(rcount):
            fcount = _read_count(si, MAX_FIELDS)
            total_fields += fcount
            if total_fields > MAX_FIELDS:
                raise ArchiveDecodeError("Compact field budget exceeded")
            rk = [_read_varint_stream(si) for _ in range(fcount)]
            for k in rk:
                expected[k] += 1
            row_keys_list.append(rk)

        ccount = _read_count(si, len(expected))
        if ccount != len(expected):
            raise ArchiveDecodeError("Missing compact column")
        cols: Dict[int, List[bytes]] = {}
        for _ in range(ccount):
            key = _read_varint_stream(si)
            if key in cols or key not in expected:
                raise ArchiveDecodeError("Duplicate or unexpected compact column")
            cnt = _read_count(si, MAX_FIELDS)
            if cnt != expected[key]:
                raise ArchiveDecodeError("Compact column count mismatch")
            mode = _read_exact(si, 1)[0]
            if mode not in (0, 2) or (mode == 2 and (key == 0 or (key & 7) != 0)):
                raise ArchiveDecodeError("Invalid compact numeric mode")
            col_sz = _read_count(si, MAX_PART_BYTES)
            ci = io.BytesIO(_read_exact(vi, col_sz))
            vals: List[bytes] = []
            prev_val = 0
            for _ in range(cnt):
                if mode == 2:
                    ref = _read_count(ci, len(shared))
                    if ref != 0:
                        prev_val = shared[ref - 1]
                    else:
                        prev_val += _unzigzag(_read_varint_stream(ci))
                    vals.append(_encode_varint(prev_val))
                else:
                    vals.append(_read_part(ci, BLOCK_BYTES))
            if ci.read(1):
                raise ArchiveDecodeError("Trailing compact column bytes")
            cols[key] = vals

        col_iters = {k: iter(v) for k, v in cols.items()}
        tables[ctx] = [[(k, next(col_iters[k])) for k in rk] for rk in row_keys_list]

    if si.read(1) or vi.read(1):
        raise ArchiveDecodeError("Unexpected trailing shape/value bytes")

    def restore_message(ctx: str, row_idx: int) -> bytes:
        table = tables.get(ctx)
        if table is None or row_idx < 0 or row_idx >= len(table):
            raise ArchiveDecodeError(f"Invalid compact reference {ctx}:{row_idx}")
        out = bytearray()
        for key, body in table[row_idx]:
            if key == 0:
                out.extend(body)
                continue
            out.extend(_encode_varint(key))
            if (key & 7) != 2:
                out.extend(body)
                continue
            ri = io.BytesIO(body)
            ref = _read_varint_stream(ri)
            if ri.read(1):
                raise ArchiveDecodeError("Trailing compact reference bytes")
            nested = CHILD_CONTEXTS.get(ctx, {}).get(key >> 3)
            if nested is not None:
                sub = restore_message(nested, ref)
            else:
                if (ref & 1) != 0 or (ref >> 1) < 1 or (ref >> 1) > len(dictionary):
                    raise ArchiveDecodeError("Invalid compact dictionary reference")
                sub = dictionary[(ref >> 1) - 1]
            out.extend(_encode_varint(len(sub)))
            out.extend(sub)
            if len(out) > BLOCK_BYTES:
                raise ArchiveDecodeError("Restored compact record exceeds budget")
        return bytes(out)

    oi = io.BytesIO(order_raw)
    cnt = _read_count(oi, MAX_ROWS)
    prev_row = [0] * 256
    for _ in range(cnt):
        kind = _read_exact(oi, 1)[0]
        prev_row[kind] += _unzigzag(_read_varint_stream(oi))
        root_ctx = "song" if kind in (2, 4, 15) else f"kind{kind}"
        msg_bytes = restore_message(root_ctx, prev_row[kind])
        output.write(bytes([kind]))
        output.write(struct.pack(">I", len(msg_bytes)))
        output.write(msg_bytes)
    if oi.read(1):
        raise ArchiveDecodeError("Trailing compact order bytes")


# --- Public parsed models ---

@dataclass
class SyncSongRecord:
    song_id: int
    name: str
    artist: str
    album: str
    album_id: int
    duration_ms: int
    cover_url: str
    media_uri: str
    added_at: int
    custom_cover_url: str
    custom_name: str
    custom_artist: str
    original_name: str
    original_artist: str
    original_cover_url: str
    channel_id: str
    audio_id: str
    sub_audio_id: str


@dataclass
class SyncPlaylistRecord:
    playlist_id: int
    name: str
    created_at: int
    modified_at: int
    is_deleted: bool
    songs: List[SyncSongRecord] = field(default_factory=list)


@dataclass
class SyncFavoritePlaylistRecord:
    fav_id: int
    name: str
    cover_url: str
    track_count: int
    source: str
    added_time: int
    modified_at: int
    is_deleted: bool
    playlist_id_str: str
    subtitle: str
    songs: List[SyncSongRecord] = field(default_factory=list)


@dataclass
class SyncTrackStatRecord:
    identity_key: str
    name: str
    artist: str
    album: str
    total_listen_ms: int
    play_count: int
    last_played_at: int
    first_played_at: int
    cover_url: str
    duration_ms: int
    song_id: int
    album_id: int


@dataclass
class SyncStatBucketRecord:
    day_start_at: int
    identity_key: str
    name: str
    artist: str
    album: str
    total_listen_ms: int
    play_count: int
    recorded_local_date: str


@dataclass
class DecodedArchive:
    protocol: int
    schema: int
    header_last_modified_ms: int
    record_count: int
    raw_data_bytes: int
    playlists: List[SyncPlaylistRecord]
    favorite_playlists: List[SyncFavoritePlaylistRecord]
    track_stats: List[SyncTrackStatRecord]
    stat_buckets: List[SyncStatBucketRecord]
    record_kind_counts: Dict[int, int]


def _parse_song(payload: bytes) -> SyncSongRecord:
    d = _proto_dict(payload)
    return SyncSongRecord(
        song_id=_p_int(d, 1, 0),
        name=_p_str(d, 2, ""),
        artist=_p_str(d, 3, ""),
        album=_p_str(d, 4, ""),
        album_id=_p_int(d, 5, 0),
        duration_ms=max(0, _p_int(d, 6, 0)),
        cover_url=_p_str(d, 7, ""),
        media_uri=_p_str(d, 8, ""),
        added_at=max(0, _p_int(d, 9, 0)),
        custom_cover_url=_p_str(d, 15, ""),
        custom_name=_p_str(d, 16, ""),
        custom_artist=_p_str(d, 17, ""),
        original_name=_p_str(d, 18, ""),
        original_artist=_p_str(d, 19, ""),
        original_cover_url=_p_str(d, 20, ""),
        channel_id=_p_str(d, 23, ""),
        audio_id=_p_str(d, 24, ""),
        sub_audio_id=_p_str(d, 25, ""),
    )


def _parse_ref(data: bytes) -> dict:
    d = _proto_dict(data)
    ref = {
        "hash": _p_str(d, 1),
        "rawHash": _p_str(d, 2),
        "rawBytes": _p_int(d, 3),
        "compressedBytes": _p_int(d, 4),
        "index": _p_bool(d, 5, False),
    }
    if not (_is_hex64(ref["hash"]) and _is_hex64(ref["rawHash"])):
        raise ArchiveDecodeError("Invalid V5 object hash")
    raw_budget = MAX_INDEX_RAW_BYTES if ref["index"] else MAX_COMPACT_RAW_BYTES
    if not (1 <= ref["rawBytes"] <= raw_budget):
        raise ArchiveDecodeError("V5 object rawBytes exceeds budget")
    if not (1 <= ref["compressedBytes"] <= MAX_OBJECT_BYTES):
        raise ArchiveDecodeError("V5 object compressedBytes exceeds budget")
    return ref


def _parse_stream(data: bytes) -> dict:
    d = _proto_dict(data)
    root_bytes = _p_bytes(d, 1)
    stream = {
        "root": _parse_ref(root_bytes) if root_bytes is not None else None,
        "rawBytes": _p_int(d, 2, 0),
        "chunks": _p_int(d, 3, 0),
    }
    if stream["rawBytes"] < 0 or not (0 <= stream["chunks"] <= stream["rawBytes"]):
        raise ArchiveDecodeError("Invalid V5 stream totals")
    if stream["root"] is None and stream["rawBytes"] != 0:
        raise ArchiveDecodeError("Empty V5 stream has non-zero bytes")
    if stream["root"] is not None and stream["chunks"] <= 0:
        raise ArchiveDecodeError("Non-empty V5 stream has zero chunks")
    return stream


def _read_object(backup_dir: str, ref: dict) -> bytes:
    obj_path = os.path.join(backup_dir, f"neriplayer-sync-v4-{ref['hash']}.zst")
    if not os.path.isfile(obj_path):
        raise ArchiveDecodeError(f"Missing V5 chunk object: {obj_path}")
    with open(obj_path, "rb") as fh:
        compressed = fh.read(ref["compressedBytes"] + 1)
    if len(compressed) != ref["compressedBytes"] or _sha256_hex(compressed) != ref["hash"]:
        raise ArchiveDecodeError(f"V5 compressed object checksum mismatch: {obj_path}")
    raw = zstd_decompress(compressed)
    if len(raw) != ref["rawBytes"] or _sha256_hex(raw) != ref["rawHash"]:
        raise ArchiveDecodeError(f"V5 raw object checksum mismatch: {obj_path}")
    return raw


def _stream_leaves(backup_dir: str, stream_meta: dict) -> List[dict]:
    root = stream_meta["root"]
    if root is None:
        return []
    leaves: List[dict] = []

    def walk(ref: dict, depth: int) -> None:
        if depth > MAX_TREE_DEPTH:
            raise ArchiveDecodeError("V5 tree depth exceeded")
        if ref["index"]:
            idx_raw = _read_object(backup_dir, ref)
            idx_dict = _proto_dict(idx_raw)
            children = []
            for wire, value in idx_dict.get(1, []):
                if wire != 2 or not isinstance(value, bytes):
                    raise ArchiveDecodeError("Invalid index child")
                children.append(_parse_ref(value))
            if not (1 <= len(children) <= INDEX_FANOUT):
                raise ArchiveDecodeError("Invalid V5 index fanout")
            for child in children:
                walk(child, depth + 1)
        else:
            if len(leaves) >= stream_meta["chunks"]:
                raise ArchiveDecodeError("Too many stream chunks")
            leaves.append(ref)

    walk(root, 0)
    if len(leaves) != stream_meta["chunks"]:
        raise ArchiveDecodeError("V5 stream chunk count mismatch")
    if sum(leaf["rawBytes"] for leaf in leaves) != stream_meta["rawBytes"]:
        raise ArchiveDecodeError("Stream byte count mismatch")
    return leaves


def _read_stream(backup_dir: str, stream_meta: dict) -> bytes:
    return b"".join(_read_object(backup_dir, leaf) for leaf in _stream_leaves(backup_dir, stream_meta))


def decode_archive(backup_dir: str) -> DecodedArchive:
    """Read, verify, decompress, unpack and parse a NeriPlayer V5 sync snapshot."""
    manifest_path = os.path.join(backup_dir, MANIFEST_FILE)
    if not os.path.isfile(manifest_path):
        raise ArchiveDecodeError(f"Manifest not found: {manifest_path}")
    with open(manifest_path, "rb") as fh:
        manifest_bytes = fh.read(MAX_OBJECT_BYTES + 1)

    header_len = len(V5_MAGIC) + 4 + 32
    if len(manifest_bytes) < header_len or len(manifest_bytes) > MAX_OBJECT_BYTES:
        raise ArchiveDecodeError("Invalid manifest length")
    if not manifest_bytes.startswith(V5_MAGIC):
        raise ArchiveDecodeError("Unsupported sync manifest magic (expected NPSYNC05)")

    raw_size = struct.unpack(">I", manifest_bytes[8:12])[0]
    if not (1 <= raw_size <= MAX_RAW_BYTES):
        raise ArchiveDecodeError("Manifest raw size exceeds budget")
    expected_digest = manifest_bytes[12:44]
    compressed = manifest_bytes[44:]
    if hashlib.sha256(compressed).digest() != expected_digest:
        raise ArchiveDecodeError("Manifest checksum mismatch")
    manifest_raw = zstd_decompress(compressed)
    if len(manifest_raw) != raw_size:
        raise ArchiveDecodeError("Manifest raw length mismatch")

    md = _proto_dict(manifest_raw)
    protocol = _p_int(md, 1, 0)
    schema = _p_int(md, 2, 0)
    if protocol != 5 or schema != 1:
        raise ArchiveDecodeError(f"Unsupported sync protocol={protocol} schema={schema}")
    return _decode_v5(backup_dir, md)


class _RecordOutput(io.BytesIO):
    def __init__(self, limit: int):
        super().__init__()
        self.limit = limit

    def write(self, data: bytes) -> int:
        if self.tell() + len(data) > self.limit:
            raise ArchiveDecodeError("Restored records exceed declared length")
        return super().write(data)


def _unpack_compact(compact: bytes, size: int) -> bytes:
    stream = io.BytesIO(compact)
    if _read_exact(stream, len(COMPACT_MAIN_MAGIC)) != COMPACT_MAIN_MAGIC:
        raise ArchiveDecodeError("Unknown compact stream magic")

    out = _RecordOutput(size)
    while stream.tell() < len(compact):
        mode = _read_exact(stream, 1)[0]
        if mode == 0:
            _decode_compact_block(_read_part(stream), out)
        elif mode == 1:
            kind = _read_exact(stream, 1)
            length = _read_count(stream, MAX_RECORD_BYTES)
            out.write(kind + struct.pack(">I", length))
            out.write(_read_exact(stream, length))
        else:
            raise ArchiveDecodeError(f"Unknown compact block mode {mode}")
    return out.getvalue()


# --- V5 independent compact streams and record-level patches ---

def _required_bytes(fields: dict, tag: int) -> bytes:
    value = _p_bytes(fields, tag)
    if value is None or len(fields[tag]) != 1:
        raise ArchiveDecodeError(f"Missing or repeated V5 section {tag}")
    return value


@dataclass(frozen=True)
class _RecordTotals:
    count: int
    size: int
    digest: str

    @classmethod
    def read(cls, fields: dict, start: int) -> _RecordTotals:
        count = _p_int(fields, start)
        size = _p_int(fields, start + 1)
        digest = _p_str(fields, start + 2)
        if not (0 <= count <= size // 5 and _is_hex64(digest)):
            raise ArchiveDecodeError("Invalid V5 record totals")
        if count == 0 and (size or digest != _sha256_hex(b"")):
            raise ArchiveDecodeError("Invalid empty V5 records")
        return cls(count, size, digest)

    def verify(self, raw: bytes) -> None:
        if len(raw) != self.size or _sha256_hex(raw) != self.digest:
            raise ArchiveDecodeError("V5 record length or SHA-256 mismatch")


def _read_frame(stream: io.BytesIO, maximum: int = MAX_RECORD_BYTES) -> Tuple[bytes, bytes]:
    header = _read_exact(stream, 5)
    length = int.from_bytes(header[1:], "big")
    if length > maximum:
        raise ArchiveDecodeError("Record payload exceeds budget")
    return header, _read_exact(stream, length)


def _apply_patch(base: bytes, base_count: int, patch: bytes, target: _RecordTotals) -> bytes:
    """NPPTCH01 operations consume whole frames from the original base or the patch."""
    source = io.BytesIO(base)
    changes = io.BytesIO(patch)
    out = _RecordOutput(target.size)
    if _read_exact(changes, len(PATCH_MAGIC)) != PATCH_MAGIC:
        raise ArchiveDecodeError("Unknown V5 patch magic")
    copy, skip, add = 0, 1, 2
    remaining = target.count
    while changes.tell() < len(patch):
        wire = _read_varint_stream(changes)
        op, count = wire & 3, wire >> 2
        if op not in (copy, skip, add) or not count:
            raise ArchiveDecodeError("Invalid V5 patch operation")
        if op != add:
            base_count -= count
        if op != skip:
            remaining -= count
        if base_count < 0 or remaining < 0:
            raise ArchiveDecodeError("V5 patch exceeds record count")
        for _ in range(count):
            header, payload = _read_frame(changes if op == add else source)
            if op != skip:
                out.write(header)
                out.write(payload)
    if base_count or source.read(1) or remaining:
        raise ArchiveDecodeError("V5 patch does not match base or target record count")
    return out.getvalue()


def _read_v5_records(backup_dir: str, fields: dict, totals: _RecordTotals) -> bytes:
    stream = _parse_stream(_required_bytes(fields, 1))
    if stream["rawBytes"] > 8 * (totals.size + MAX_COMPACT_RAW_BYTES):
        raise ArchiveDecodeError("V5 compact stream exceeds budget")
    compact = _read_stream(backup_dir, stream)
    raw = _unpack_compact(compact, totals.size) if compact else b""
    totals.verify(raw)
    return raw


def _read_v5_pool(backup_dir: str, fields: dict) -> set[str]:
    # Each leaf is a standalone group. Keep only the keys needed to check references.
    stream = _parse_stream(_required_bytes(fields, 1))
    count, size = _p_int(fields, 2), _p_int(fields, 3)
    if not (0 <= size <= MAX_V5_POOL_BYTES and stream["chunks"] <= count <= min(size, MAX_V5_BODIES)):
        raise ArchiveDecodeError("Invalid V5 lyric pool totals")
    if stream["rawBytes"] > 8 * size + MAX_COMPACT_RAW_BYTES:
        raise ArchiveDecodeError("V5 lyric pool exceeds budget")
    keys = set()
    for leaf in _stream_leaves(backup_dir, stream):
        bodies = _decode_lyric_group(_read_object(backup_dir, leaf))
        if not bodies:
            raise ArchiveDecodeError("Empty V5 lyric group")
        for body in bodies:
            body.decode("utf-8", "strict")
            key = _sha256_hex(body)
            size -= len(body)
            if key in keys or size < 0 or len(keys) >= count:
                raise ArchiveDecodeError("Duplicate or excess V5 lyric body")
            keys.add(key)
    if size or len(keys) != count:
        raise ArchiveDecodeError("V5 lyric pool size mismatch")
    return keys


def _check_lyric_refs(payload: bytes, keys: set[str]) -> None:
    fields = _proto_dict(payload)
    for tag in (10, 11, 21, 22, 32, 33):
        value = _p_str(fields, tag)
        if value and not value.startswith("=") and not (value.startswith("#") and value[1:] in keys):
            raise ArchiveDecodeError("Invalid or missing V5 lyric reference")


def _decode_v5(backup_dir: str, md: dict) -> DecodedArchive:
    header = _proto_dict(_required_bytes(md, 3))
    if any(tag in header for tag in range(5, 20) if tag != 11):
        raise ArchiveDecodeError("V5 header embeds records")
    main = _proto_dict(_required_bytes(md, 4))
    legacy = _proto_dict(_required_bytes(md, 5))
    pool = _proto_dict(_required_bytes(md, 6))
    base = _proto_dict(_required_bytes(main, 1))
    patch = _parse_stream(_required_bytes(main, 2))
    base_totals = _RecordTotals.read(base, 2)
    target = _RecordTotals.read(main, 3)
    legacy_totals = _RecordTotals.read(legacy, 2)
    if legacy_totals.size > MAX_V5_LEGACY_BYTES:
        raise ArchiveDecodeError("V5 legacy records exceed budget")
    if patch["root"] is None and target != base_totals:
        raise ArchiveDecodeError("V5 records differ without a patch")
    if patch["rawBytes"] > target.size + 10 * (base_totals.count + target.count + 1):
        raise ArchiveDecodeError("V5 patch exceeds output budget")
    if target.size > base_totals.size + patch["rawBytes"]:
        raise ArchiveDecodeError("V5 target exceeds source bytes")

    raw = _read_v5_records(backup_dir, base, base_totals)
    if patch["root"] is not None:
        raw = _apply_patch(raw, base_totals.count, _read_stream(backup_dir, patch), target)
        target.verify(raw)

    keys = _read_v5_pool(backup_dir, pool)
    legacy_stream = io.BytesIO(_read_v5_records(backup_dir, legacy, legacy_totals))
    for _ in range(legacy_totals.count):
        frame, payload = _read_frame(legacy_stream, 32 * 1024 * 1024)
        if frame[0] != 15:
            raise ArchiveDecodeError("Unexpected V5 legacy record kind")
        _check_lyric_refs(payload, keys)
    if legacy_stream.read(1):
        raise ArchiveDecodeError("V5 legacy record count mismatch")
    return _parse_records(raw, target.count, _p_int(header, 4), keys)


def _parse_records(
    restored_main: bytes, expected_record_count: int, header_last_modified_ms: int, lyric_keys: set[str],
) -> DecodedArchive:
    ri = io.BytesIO(restored_main)
    playlists: List[SyncPlaylistRecord] = []
    favorites: List[SyncFavoritePlaylistRecord] = []
    track_stats: List[SyncTrackStatRecord] = []
    stat_buckets: List[SyncStatBucketRecord] = []
    kind_counts: Counter = Counter()

    cur_playlist: Optional[SyncPlaylistRecord] = None
    cur_favorite: Optional[SyncFavoritePlaylistRecord] = None

    while ri.tell() < len(restored_main):
        frame, payload = _read_frame(ri)
        kind = frame[0]
        kind_counts[kind] += 1

        if kind == 1:
            if cur_playlist is not None:
                playlists.append(cur_playlist)
            d = _proto_dict(payload)
            if 3 in d:
                raise ArchiveDecodeError("Playlist header unexpectedly embeds songs")
            cur_playlist = SyncPlaylistRecord(
                playlist_id=_p_int(d, 1, 0),
                name=_p_str(d, 2, ""),
                created_at=_p_int(d, 4, 0),
                modified_at=_p_int(d, 5, 0),
                is_deleted=_p_bool(d, 6, False),
            )
        elif kind == 2:
            if cur_playlist is None:
                raise ArchiveDecodeError("Song record outside playlist")
            cur_playlist.songs.append(_parse_song(payload))
        elif kind == 3:
            if cur_playlist is not None:
                playlists.append(cur_playlist)
                cur_playlist = None
            if cur_favorite is not None:
                favorites.append(cur_favorite)
            d = _proto_dict(payload)
            if 6 in d:
                raise ArchiveDecodeError("Favorite header unexpectedly embeds songs")
            cur_favorite = SyncFavoritePlaylistRecord(
                fav_id=_p_int(d, 1, 0),
                name=_p_str(d, 2, ""),
                cover_url=_p_str(d, 3, ""),
                track_count=_p_int(d, 4, 0),
                source=_p_str(d, 5, ""),
                added_time=_p_int(d, 7, 0),
                modified_at=_p_int(d, 8, 0),
                is_deleted=_p_bool(d, 9, False),
                playlist_id_str=_p_str(d, 12, ""),
                subtitle=_p_str(d, 13, ""),
            )
        elif kind == 4:
            if cur_favorite is None:
                raise ArchiveDecodeError("Favorite song record outside favorite playlist")
            cur_favorite.songs.append(_parse_song(payload))
        elif kind == 8:
            d = _proto_dict(payload)
            track_stats.append(
                SyncTrackStatRecord(
                    identity_key=_p_str(d, 1, ""),
                    name=_p_str(d, 2, ""),
                    artist=_p_str(d, 3, ""),
                    album=_p_str(d, 4, ""),
                    total_listen_ms=max(0, _p_int(d, 5, 0)),
                    play_count=max(0, _p_int(d, 6, 0)),
                    last_played_at=max(0, _p_int(d, 7, 0)),
                    first_played_at=max(0, _p_int(d, 8, 0)),
                    cover_url=_p_str(d, 9, ""),
                    duration_ms=max(0, _p_int(d, 10, 0)),
                    song_id=_p_int(d, 12, 0),
                    album_id=_p_int(d, 13, 0),
                )
            )
        elif kind == 9:
            d = _proto_dict(payload)
            stat_buckets.append(
                SyncStatBucketRecord(
                    day_start_at=max(0, _p_int(d, 1, 0)),
                    identity_key=_p_str(d, 2, ""),
                    name=_p_str(d, 3, ""),
                    artist=_p_str(d, 4, ""),
                    album=_p_str(d, 5, ""),
                    total_listen_ms=max(0, _p_int(d, 6, 0)),
                    play_count=max(0, _p_int(d, 7, 0)),
                    recorded_local_date=_p_str(d, 18, ""),
                )
            )
        elif kind == 15:
            _check_lyric_refs(payload, lyric_keys)
        else:
            # Private/unneeded record kinds (recentPlays, syncLog, deletions, usage, etc.) are discarded.
            pass

    if cur_playlist is not None:
        playlists.append(cur_playlist)
    if cur_favorite is not None:
        favorites.append(cur_favorite)

    total_records = sum(kind_counts.values())
    if total_records != expected_record_count:
        raise ArchiveDecodeError(
            f"Record count mismatch: decoded {total_records} != manifest {expected_record_count}"
        )

    return DecodedArchive(
        protocol=5,
        schema=1,
        header_last_modified_ms=header_last_modified_ms,
        record_count=total_records,
        raw_data_bytes=len(restored_main),
        playlists=playlists,
        favorite_playlists=favorites,
        track_stats=track_stats,
        stat_buckets=stat_buckets,
        record_kind_counts=dict(sorted(kind_counts.items())),
    )
