#!/usr/bin/env python3
"""Import JSON or a NeriPlayer V5 snapshot, apply public field whitelists,
probe NetEase playability, pre-match Bilibili fallbacks, and write Vite public JSON.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
import urllib.parse
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import Dict, List, Optional, Tuple

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

from bili_matcher import (  # noqa: E402
    BiliPublicClient,
    match_netease_to_bilibili,
    resolve_native_bilibili,
)
from collection import read_collection  # noqa: E402
from neriplayer_v5 import DecodedArchive, SyncSongRecord, decode_archive  # noqa: E402
from netease_probe import probe_netease_statuses  # noqa: E402

SHANGHAI_TZ = timezone(timedelta(hours=8))
CACHE_TTL_HIT_SEC = 14 * 24 * 3600
CACHE_TTL_MISS_SEC = 3 * 24 * 3600
NATIVE_BILI_CACHE_TTL_SEC = 14 * 24 * 3600
_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def sanitize_cover_url(candidates: List[str]) -> str:
    """Only keep public platform image paths, never credentials or query strings."""
    for raw in candidates:
        try:
            parsed = urllib.parse.urlsplit((raw or "").strip())
        except ValueError:
            continue
        if parsed.scheme not in ("http", "https") or parsed.query or parsed.fragment:
            continue
        if not re.fullmatch(r"(?:[a-z0-9-]+\.)+(?:music\.126\.net|hdslb\.com)", parsed.netloc.lower()):
            continue
        if re.fullmatch(r"/[a-zA-Z0-9_./=-]+", parsed.path) and ".." not in parsed.path:
            return "https://" + parsed.netloc + parsed.path
    return ""


def sanitize_album_name(album: str, source: str) -> str:
    """Strip NeriPlayer internal album prefixes and hide raw Bilibili pipe metadata."""
    text = (album or "").strip()
    if not text:
        return ""
    if source == "bilibili":
        if text.lower().startswith("bilibili"):
            return ""
        return text
    if source == "netease":
        if text.lower().startswith("netease|"):
            return ""
        if text.startswith("Netease"):
            return text[len("Netease") :].strip()
    return text


def infer_song_source(song: SyncSongRecord) -> str:
    ch = (song.channel_id or "").strip().lower()
    if ch in ("netease", "bilibili"):
        return ch
    if ch:
        return ch
    alb = (song.album or "").strip().lower()
    if alb.startswith("bilibili"):
        return "bilibili"
    if alb.startswith("netease") or not song.media_uri:
        return "netease"
    return ""


def _valid_date_str(value: str) -> str:
    s = (value or "").strip()
    if not _DATE_RE.match(s):
        return ""
    try:
        datetime.strptime(s, "%Y-%m-%d")
        return s
    except ValueError:
        return ""


def _ms_to_cst_date(ts_ms: int) -> str:
    if ts_ms <= 0:
        return ""
    return datetime.fromtimestamp(ts_ms / 1000.0, SHANGHAI_TZ).strftime("%Y-%m-%d")


def _load_cache(path: Optional[str]) -> Dict[str, dict]:
    if not path or not os.path.isfile(path):
        return {}
    try:
        with open(path, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _save_cache(path: Optional[str], cache: Dict[str, dict]) -> None:
    if not path:
        return
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(cache, fh, ensure_ascii=False, indent=2)


def _atomic_write_json(path: str, payload: object) -> None:
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    tmp = f"{path}.tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, indent=2)
        fh.write("\n")
    os.replace(tmp, path)


def _load_prev_catalog_index(path: Optional[str]) -> Dict[str, dict]:
    """Load previously built catalog.json tracks keyed by track id for incremental builds."""
    if not path or not os.path.isfile(path):
        return {}
    try:
        with open(path, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        tracks = data.get("tracks") if isinstance(data, dict) else None
        if not isinstance(tracks, list):
            return {}
        return {
            str(tr["id"]): tr
            for tr in tracks
            if isinstance(tr, dict) and tr.get("id")
        }
    except Exception:
        return {}


def build_public_payloads(
    archive: DecodedArchive,
    *,
    include_stats: bool = False,
    keep_playlist_names: bool = False,
    playlist_names: Optional[List[str]] = None,
    cache_file: Optional[str] = None,
    offline: bool = True,
    max_bili_lookups: int = 30,
    probe_geo_uncertain: bool = False,
    prev_catalog_file: Optional[str] = None,
) -> Tuple[dict, dict, dict]:
    """Transform a verified DecodedArchive into strictly whitelisted meta, catalog, stats."""
    playlists_meta: List[dict] = []
    dedup_tracks: Dict[str, dict] = {}
    track_order: List[str] = []

    def ingest_song(song: SyncSongRecord, pl_id: str) -> bool:
        source = infer_song_source(song)
        if source not in ("netease", "bilibili"):
            return False
        primary_id = (song.audio_id or "").strip() or str(song.song_id)
        sub_id = (song.sub_audio_id or "").strip()
        if not re.fullmatch(r"[1-9][0-9]{0,18}", primary_id):
            return False
        if sub_id and not re.fullmatch(r"[0-9]{1,19}", sub_id):
            return False

        if source == "netease":
            track_key = f"netease:{primary_id}"
        else:
            track_key = f"bilibili:{primary_id}" + (f":{sub_id}" if sub_id else "")

        if track_key not in dedup_tracks:
            title = (song.original_name or song.name or "").strip()
            artist = (song.original_artist or song.artist or "").strip()
            search_title = (song.original_name or song.name or "").strip()
            search_artist = (song.original_artist or song.artist or "").strip()
            if not title:
                return False
            cover_url = sanitize_cover_url([song.original_cover_url, song.cover_url])
            dedup_tracks[track_key] = {
                "id": track_key,
                "source": source,
                "sourceId": primary_id,
                "title": title,
                "artist": artist,
                "album": sanitize_album_name(song.album, source),
                "durationMs": max(0, int(song.duration_ms)),
                "coverUrl": cover_url,
                "playlists": [pl_id],
                # Internal transient fields popped before writing output
                "_searchTitle": search_title,
                "_searchArtist": search_artist,
                "_rawAlbum": song.album,
                "_rawAudioId": song.audio_id,
                "_rawSubAudioId": song.sub_audio_id,
                "_rawSongId": song.song_id,
            }
            track_order.append(track_key)
        else:
            if pl_id not in dedup_tracks[track_key]["playlists"]:
                dedup_tracks[track_key]["playlists"].append(pl_id)
        return True

    for kind, playlists in (("local", archive.playlists), ("favorite", archive.favorite_playlists)):
        for pl in playlists:
            if pl.is_deleted or not pl.songs or (playlist_names and pl.name not in playlist_names):
                continue
            number = len(playlists_meta) + 1
            pl_id = f"list:{number}"
            for song in pl.songs:
                ingest_song(song, pl_id)
            added = sum(pl_id in track["playlists"] for track in dedup_tracks.values())
            if added:
                playlists_meta.append({
                    "id": pl_id,
                    "name": (pl.name.strip() if keep_playlist_names else "") or f"歌单 {number:02d}",
                    "kind": kind,
                    "source": kind,
                    "trackCount": added,
                })

    prev_tracks = {} if offline else _load_prev_catalog_index(prev_catalog_file)

    # Probe NetEase statuses ONLY for newly added or metadata-changed tracks when prev_catalog is provided
    reused_netease_statuses: Dict[str, str] = {}
    netease_durations: Dict[str, int] = {}
    for k in track_order:
        tr = dedup_tracks[k]
        if tr["source"] != "netease":
            continue
        prev = prev_tracks.get(k)
        if (
            isinstance(prev, dict)
            and prev.get("source") == "netease"
            and prev.get("neteaseStatus") in ("playable", "vip", "trial", "unavailable", "geo_uncertain")
            and int(prev.get("durationMs", -1)) == tr["durationMs"]
        ):
            reused_netease_statuses[tr["sourceId"]] = str(prev["neteaseStatus"])
        else:
            netease_durations[tr["sourceId"]] = tr["durationMs"]

    netease_statuses = dict(reused_netease_statuses)
    if netease_durations:
        netease_statuses.update(probe_netease_statuses(netease_durations, offline=offline))

    # Resolve native Bilibili & pre-match restricted/uncertain NetEase tracks
    cache = {} if offline else _load_cache(cache_file)
    bili_client = BiliPublicClient()
    now_epoch = int(time.time())
    bili_lookup_count = 0

    for k in track_order:
        tr = dedup_tracks[k]
        prev = prev_tracks.get(k)
        if tr["source"] == "bilibili":
            bili_info = None
            if (
                not offline
                and isinstance(prev, dict)
                and isinstance(prev.get("bilibili"), dict)
                and prev["bilibili"].get("bvid")
                and int(prev["bilibili"].get("cid") or 0) > 0
            ):
                bili_info = dict(prev["bilibili"])
            else:
                native_cache_key = f"native:{tr['id']}:{tr['_rawAlbum']}"
                cached_native = cache.get(native_cache_key)
                if (
                    not offline
                    and isinstance(cached_native, dict)
                    and isinstance(cached_native.get("info"), dict)
                    and 0 <= (now_epoch - int(cached_native.get("updatedAtEpoch", 0))) < NATIVE_BILI_CACHE_TTL_SEC
                ):
                    bili_info = dict(cached_native["info"])
                else:
                    bili_info = resolve_native_bilibili(
                        client=bili_client,
                        song_title=tr["_searchTitle"] or tr["title"],
                        album=tr["_rawAlbum"],
                        audio_id=tr["_rawAudioId"],
                        sub_audio_id=tr["_rawSubAudioId"],
                        song_id=tr["_rawSongId"],
                        offline=offline,
                    )
                    if not offline and bili_info:
                        cache[native_cache_key] = {
                            "updatedAtEpoch": now_epoch,
                            "info": bili_info,
                        }
            tr["neteaseStatus"] = ""
            tr["bilibili"] = bili_info
            tr["fallbacks"] = []
            tr["playbackMode"] = "bilibili" if bili_info else "unavailable"
        else:
            ne_status = netease_statuses.get(tr["sourceId"], "geo_uncertain")
            tr["neteaseStatus"] = ne_status
            tr["bilibili"] = None
            fallbacks: List[dict] = []
            reused_from_prev = (
                not offline
                and tr["sourceId"] in reused_netease_statuses
                and isinstance(prev, dict)
                and isinstance(prev.get("fallbacks"), list)
            )
            if reused_from_prev:
                fallbacks = list(prev["fallbacks"])

            if ne_status in ("vip", "trial", "unavailable", "geo_uncertain") and not fallbacks:
                cache_key = f"netease:{tr['sourceId']}"
                cached = cache.get(cache_key)
                s_title = tr["_searchTitle"] or tr["title"]
                s_artist = tr["_searchArtist"] or tr["artist"]
                s_dur = tr["durationMs"]

                cache_valid = False
                if isinstance(cached, dict):
                    ttl = CACHE_TTL_HIT_SEC if cached.get("matches") else CACHE_TTL_MISS_SEC
                    age = now_epoch - int(cached.get("updatedAtEpoch", 0))
                    if (
                        0 <= age < ttl
                        and cached.get("title") == s_title
                        and cached.get("artist") == s_artist
                        and int(cached.get("durationMs", -1)) == s_dur
                    ):
                        fallbacks = list(cached.get("matches") or [])
                        cache_valid = True

                # Only perform live Bilibili searches for confirmed newly restricted tracks;
                # unchanged tracks from prev_catalog and overseas `geo_uncertain` free tracks
                # reuse cached matches and rely on runtime `/resolve` on the VPS if needed.
                should_live_lookup = (
                    (not reused_from_prev and ne_status in ("vip", "trial", "unavailable"))
                    or probe_geo_uncertain
                )
                if (
                    should_live_lookup
                    and not cache_valid
                    and not offline
                    and not bili_client.circuit_open
                    and bili_lookup_count < max_bili_lookups
                ):
                    bili_lookup_count += 1
                    try:
                        fallbacks = match_netease_to_bilibili(
                            client=bili_client,
                            song_title=s_title,
                            song_artist=s_artist,
                            duration_ms=s_dur,
                        )
                        cache[cache_key] = {
                            "updatedAtEpoch": now_epoch,
                            "title": s_title,
                            "artist": s_artist,
                            "durationMs": s_dur,
                            "matches": fallbacks,
                        }
                    except Exception:
                        fallbacks = list(cached.get("matches") or []) if isinstance(cached, dict) else []

            tr["fallbacks"] = fallbacks
            if ne_status in ("playable", "geo_uncertain"):
                tr["playbackMode"] = "netease"
            elif fallbacks:
                tr["playbackMode"] = "bilibili_fallback"
            else:
                tr["playbackMode"] = "unavailable"

    if not offline:
        _save_cache(cache_file, cache)

    # Strip transient fields so only whitelisted keys leave this function
    public_tracks: List[dict] = []
    for k in track_order:
        tr = dedup_tracks[k]
        public_tracks.append(
            {
                "id": tr["id"],
                "source": tr["source"],
                "sourceId": tr["sourceId"],
                "title": tr["title"],
                "artist": tr["artist"],
                "album": tr["album"],
                "durationMs": tr["durationMs"],
                "coverUrl": tr["coverUrl"],
                "playlists": tr["playlists"],
                "neteaseStatus": tr["neteaseStatus"],
                "playbackMode": tr["playbackMode"],
                "bilibili": tr["bilibili"],
                "fallbacks": tr["fallbacks"],
            }
        )

    # --- Playback statistics (cumulative track stats vs daily buckets kept strictly separate) ---
    published = {(t["title"], t["artist"]) for t in public_tracks}

    def allowed_stat(row) -> bool:
        return include_stats and (row.name.strip(), row.artist.strip()) in published

    valid_track_stats = [
        ts
        for ts in archive.track_stats
        if allowed_stat(ts) and (ts.play_count > 0 or ts.total_listen_ms > 0)
    ]
    cum_total_plays = sum(ts.play_count for ts in valid_track_stats)
    cum_total_listen_ms = sum(ts.total_listen_ms for ts in valid_track_stats)

    by_plays_src = [ts for ts in valid_track_stats if ts.play_count > 0]
    by_plays_src.sort(key=lambda ts: (-ts.play_count, -ts.total_listen_ms, ts.name))
    leaderboard_by_plays = [
        {
            "rank": idx + 1,
            "title": ts.name.strip(),
            "artist": ts.artist.strip(),
            "playCount": ts.play_count,
        }
        for idx, ts in enumerate(by_plays_src)
    ]

    by_dur_src = [ts for ts in valid_track_stats if ts.total_listen_ms > 0]
    by_dur_src.sort(key=lambda ts: (-ts.total_listen_ms, -ts.play_count, ts.name))
    leaderboard_by_duration = [
        {
            "rank": idx + 1,
            "title": ts.name.strip(),
            "artist": ts.artist.strip(),
            "totalListenMs": ts.total_listen_ms,
        }
        for idx, ts in enumerate(by_dur_src)
    ]

    daily_acc: Dict[str, List[int]] = defaultdict(lambda: [0, 0])
    for b in archive.stat_buckets:
        if not allowed_stat(b):
            continue
        date_str = _valid_date_str(b.recorded_local_date) or _ms_to_cst_date(b.day_start_at)
        if not date_str:
            continue
        daily_acc[date_str][0] += b.play_count
        daily_acc[date_str][1] += b.total_listen_ms

    daily_list = [
        {"date": d, "plays": daily_acc[d][0], "listenMs": daily_acc[d][1]}
        for d in sorted(daily_acc)
    ]

    monthly_acc: Dict[str, List[int]] = defaultdict(lambda: [0, 0, 0])
    for item in daily_list:
        ym = item["date"][:7]
        monthly_acc[ym][0] += item["plays"]
        monthly_acc[ym][1] += item["listenMs"]
        if item["plays"] > 0 or item["listenMs"] > 0:
            monthly_acc[ym][2] += 1

    monthly_list = [
        {
            "month": ym,
            "plays": monthly_acc[ym][0],
            "listenMs": monthly_acc[ym][1],
            "activeDays": monthly_acc[ym][2],
        }
        for ym in sorted(monthly_acc)
    ]

    bucket_total_plays = sum(d["plays"] for d in daily_list)
    bucket_total_listen_ms = sum(d["listenMs"] for d in daily_list)

    # Use build date only. No backup revision or device modification timestamp.
    snapshot_date = datetime.now(timezone.utc).date().isoformat()

    counts = {
        "trackCount": len(public_tracks),
        "playlistCount": len(playlists_meta),
        "neteaseDirectCount": sum(1 for t in public_tracks if t["playbackMode"] == "netease"),
        "biliFallbackCount": sum(1 for t in public_tracks if t["playbackMode"] == "bilibili_fallback"),
        "bilibiliDirectCount": sum(1 for t in public_tracks if t["playbackMode"] == "bilibili"),
        "unavailableCount": sum(1 for t in public_tracks if t["playbackMode"] == "unavailable"),
        "statTrackCount": len(valid_track_stats),
        "activeDays": len(daily_list),
    }

    meta_json = {
        "snapshotDate": snapshot_date,
        "counts": counts,
    }
    catalog_json = {
        "snapshotDate": snapshot_date,
        "playlists": playlists_meta,
        "tracks": public_tracks,
    }
    stats_json = {
        "snapshotDate": snapshot_date,
        "cumulativeSummary": {
            "trackCount": len(valid_track_stats),
            "totalPlays": cum_total_plays,
            "totalListenMs": cum_total_listen_ms,
        },
        "bucketSummary": {
            "activeDays": len(daily_list),
            "startDate": daily_list[0]["date"] if daily_list else "",
            "endDate": daily_list[-1]["date"] if daily_list else "",
            "totalPlays": bucket_total_plays,
            "totalListenMs": bucket_total_listen_ms,
        },
        "daily": daily_list,
        "monthly": monthly_list,
        "leaderboardByPlays": leaderboard_by_plays,
        "leaderboardByDuration": leaderboard_by_duration,
    }

    return meta_json, catalog_json, stats_json


def main() -> int:
    parser = argparse.ArgumentParser(description="Build MusicArch public JSON data from JSON or a NeriPlayer V5 backup")
    inputs = parser.add_mutually_exclusive_group(required=True)
    inputs.add_argument("--collection", help="JSON file containing playlists and tracks")
    inputs.add_argument("--backup-dir", help="Directory containing neriplayer-sync-v3.manifest and referenced .zst chunks")
    parser.add_argument("--playlist", action="append", help="Exact playlist name to include (repeatable, default all)")
    parser.add_argument("--keep-playlist-names", action="store_true", help="Publish original playlist names")
    parser.add_argument("--include-stats", action="store_true", help="Publish counts and dates for matching title/artist pairs")
    parser.add_argument("--cache-file", default=".cache/bili-match-cache.json", help="Incremental Bilibili match cache file")
    parser.add_argument("--out-dir", default=".site/library", help="Directory for the three public JSON files")
    parser.add_argument("--online", action="store_true", help="Send IDs and metadata to music services for matching")
    parser.add_argument("--max-bili-lookups", type=int, default=30, help="Max Bilibili search lookups per run")
    parser.add_argument(
        "--prev-catalog",
        default="",
        help="Optional previous catalog.json to reuse unchanged track statuses/fallbacks incrementally",
    )
    parser.add_argument(
        "--probe-geo-uncertain",
        action="store_true",
        help="Also run live Bilibili searches for overseas geo_uncertain NetEase tracks",
    )
    args = parser.parse_args()

    archive = read_collection(args.collection) if args.collection else decode_archive(args.backup_dir)
    meta_json, catalog_json, stats_json = build_public_payloads(
        archive=archive,
        playlist_names=args.playlist,
        keep_playlist_names=args.keep_playlist_names,
        include_stats=args.include_stats,
        cache_file=args.cache_file,
        offline=not args.online,
        max_bili_lookups=args.max_bili_lookups,
        probe_geo_uncertain=args.probe_geo_uncertain,
        prev_catalog_file=args.prev_catalog or None,
    )

    if not catalog_json["tracks"]:
        parser.error("No supported tracks selected. No files written.")
    _atomic_write_json(os.path.join(args.out_dir, "meta.json"), meta_json)
    _atomic_write_json(os.path.join(args.out_dir, "catalog.json"), catalog_json)
    _atomic_write_json(os.path.join(args.out_dir, "stats.json"), stats_json)

    c = meta_json["counts"]
    print(
        f"Built MusicArch data (snapshot={meta_json['snapshotDate']}): "
        f"{c['trackCount']} tracks across {c['playlistCount']} playlists | "
        f"netease={c['neteaseDirectCount']}, bili_fallback={c['biliFallbackCount']}, "
        f"bili_direct={c['bilibiliDirectCount']}, unavailable={c['unavailableCount']} | "
        f"stats={c['statTrackCount']} tracks, {c['activeDays']} days"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
