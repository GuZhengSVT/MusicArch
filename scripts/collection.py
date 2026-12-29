"""Adapter for hand-written JSON playlists. Read only known metadata fields."""

from __future__ import annotations

import json
import re
from pathlib import Path

from neriplayer_v5 import DecodedArchive, SyncPlaylistRecord, SyncSongRecord


def _track(item: dict) -> SyncSongRecord:
    source = item["source"]
    sid = str(item["id"])
    cid = str(item.get("cid", ""))
    if source not in ("netease", "bilibili") or not re.fullmatch(r"[1-9][0-9]{0,18}", sid):
        raise ValueError("Expected netease or bilibili and a positive numeric id")
    title = item["title"].strip()
    if not title:
        raise ValueError("Missing title")
    album = item.get("album", "")
    if source == "bilibili":
        bvid = item["bvid"]
        if not re.fullmatch(r"BV[0-9A-Za-z]{10}", bvid) or not re.fullmatch(r"[1-9][0-9]{0,18}", cid):
            raise ValueError("Missing or invalid Bilibili bvid/cid")
        album = f"Bilibili|{cid}|{bvid}"
    return SyncSongRecord(
        song_id=int(sid), audio_id=sid, sub_audio_id=cid if source == "bilibili" else "",
        channel_id=source, name=title, artist=item.get("artist", "").strip(),
        album=album.strip(), album_id=0, duration_ms=int(item.get("durationMs", 0)),
        cover_url=item.get("coverUrl", "").strip(), media_uri="", added_at=0,
        custom_cover_url="", custom_name="", custom_artist="",
        original_name="", original_artist="", original_cover_url="",
    )


def read_collection(path: str) -> DecodedArchive:
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    playlists = []
    for number, entry in enumerate(data["playlists"], 1):
        songs = []
        for index, item in enumerate(entry["tracks"], 1):
            try:
                songs.append(_track(item))
            except (KeyError, ValueError, TypeError, AttributeError) as exc:
                raise ValueError(f"Invalid track {index} in playlist {number}") from exc
        playlists.append(SyncPlaylistRecord(
            playlist_id=number, name=entry["name"].strip(), created_at=0,
            modified_at=0, is_deleted=False, songs=songs,
        ))
    return DecodedArchive(
        protocol=0, schema=1, header_last_modified_ms=0, record_count=0, raw_data_bytes=0,
        playlists=playlists, favorite_playlists=[], track_stats=[], stat_buckets=[], record_kind_counts={},
    )
