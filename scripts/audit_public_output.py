#!/usr/bin/env python3
"""Strict privacy, credential-leak, and whitelist schema auditor for built Vite `dist/` output."""

from __future__ import annotations

import json
import os
import re
import sys
from typing import List, Set

from build_data import sanitize_cover_url

REQUIRED_FILES = [
    "index.html",
    os.path.join("data", "meta.json"),
    os.path.join("data", "catalog.json"),
    os.path.join("data", "stats.json"),
]

FORBIDDEN_TEXT_PATTERNS = [
    ("GitHub classic PAT", re.compile(r"\bgh[pousr]_[A-Za-z0-9_]{20,}\b")),
    ("GitHub fine-grained PAT", re.compile(r"\bgithub_pat_[A-Za-z0-9_]{20,}\b")),
    ("Private key PEM", re.compile(r"BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY")),
    ("Session cookie key", re.compile(r"\b(?:SESSDATA|MUSIC_U|bili_jct)\s*=")),
    ("Device/Android local URI", re.compile(r"(?:file|content)://[^\s\"'<>]+")),
    ("Sensitive URL parameter", re.compile(r"[?&](?:token|access_token|password|cookie|secret|auth|signature|key)=", re.I)),
    ("Device/runner filesystem path", re.compile(r"(?:/storage/emulated|/Users/[^/\s\"']+|/home/[^/\s\"']+|/Volumes/[^/\s\"']+)")),
    ("NeriPlayer sync binary magic", re.compile(r"(?:NPSYNC0[345]|NPPTCH01|NPCOMP01|NPORDR01|NPBODY01)")),
    ("Raw backup filename", re.compile(r"backup-raw\.bin|neriplayer-sync-v[345]")),
]

FORBIDDEN_JSON_KEYS: Set[str] = {
    "deviceId",
    "deviceName",
    "recentPlays",
    "recentPlayDeletions",
    "syncLog",
    "mediaUri",
    "identityKey",
    "counterShards",
    "counterBaseListenMs",
    "counterBasePlayCount",
    "syncMembershipTokens",
    "matchedLyric",
    "matchedTranslatedLyric",
    "originalLyric",
    "localFilePath",
    "localFileName",
    "biliVideoSkipRules",
    "playlistUsageStats",
    "lyricOverrides",
    "playbackStatsClearedAt",
}

ALLOWED_META_KEYS = {"snapshotDate", "counts"}
ALLOWED_META_COUNTS_KEYS = {
    "trackCount",
    "playlistCount",
    "neteaseDirectCount",
    "biliFallbackCount",
    "bilibiliDirectCount",
    "unavailableCount",
    "statTrackCount",
    "activeDays",
}
ALLOWED_CATALOG_KEYS = {"snapshotDate", "playlists", "tracks"}
ALLOWED_PLAYLIST_KEYS = {"id", "name", "kind", "source", "trackCount"}
ALLOWED_TRACK_KEYS = {
    "id",
    "source",
    "sourceId",
    "title",
    "artist",
    "album",
    "durationMs",
    "coverUrl",
    "playlists",
    "neteaseStatus",
    "playbackMode",
    "bilibili",
    "fallbacks",
}
ALLOWED_BILI_NATIVE_KEYS = {"bvid", "aid", "cid", "page", "part", "durationSec", "uploader", "embedVerified"}
ALLOWED_BILI_FALLBACK_KEYS = {"bvid", "aid", "cid", "page", "part", "title", "durationSec", "uploader", "score", "isMv"}
ALLOWED_STATS_KEYS = {
    "snapshotDate",
    "cumulativeSummary",
    "bucketSummary",
    "daily",
    "monthly",
    "leaderboardByPlays",
    "leaderboardByDuration",
}
ALLOWED_CUM_SUMMARY_KEYS = {"trackCount", "totalPlays", "totalListenMs"}
ALLOWED_BUCKET_SUMMARY_KEYS = {"activeDays", "startDate", "endDate", "totalPlays", "totalListenMs"}
ALLOWED_DAILY_KEYS = {"date", "plays", "listenMs"}
ALLOWED_MONTHLY_KEYS = {"month", "plays", "listenMs", "activeDays"}
ALLOWED_LB_PLAYS_KEYS = {"rank", "title", "artist", "playCount"}
ALLOWED_LB_DUR_KEYS = {"rank", "title", "artist", "totalListenMs"}


class AuditError(ValueError):
    """Raised when public output fails privacy or schema audit."""


def _assert_keys(obj: dict, allowed: Set[str], label: str, errors: List[str]) -> None:
    if not isinstance(obj, dict):
        errors.append(f"{label}: expected object, got {type(obj).__name__}")
        return
    extra = set(obj.keys()) - allowed
    missing = allowed - set(obj.keys())
    if extra:
        errors.append(f"{label}: unexpected extra keys {sorted(extra)}")
    if missing:
        errors.append(f"{label}: missing expected keys {sorted(missing)}")


def _walk_json_keys(node: object, path: str, errors: List[str]) -> None:
    if isinstance(node, str):
        if any(pat.search(node) for _, pat in FORBIDDEN_TEXT_PATTERNS):
            errors.append(f"Forbidden pattern at {path}")
    elif isinstance(node, dict):
        for k, v in node.items():
            if k in FORBIDDEN_JSON_KEYS:
                errors.append(f"Forbidden private JSON key {k!r} at {path}")
            _walk_json_keys(v, f"{path}.{k}", errors)
    elif isinstance(node, list):
        for idx, item in enumerate(node):
            _walk_json_keys(item, f"{path}[{idx}]", errors)


def audit_directory(public_dir: str) -> List[str]:
    """Audit built `dist/` directory and return a list of violations (empty means clean)."""
    errors: List[str] = []
    if not os.path.isdir(public_dir):
        return [f"Output directory not found: {public_dir}"]

    for rel in REQUIRED_FILES:
        if not os.path.isfile(os.path.join(public_dir, rel)):
            errors.append(f"Missing required output file: {rel}")

    assets_dir = os.path.join(public_dir, "assets")
    if not os.path.isdir(assets_dir):
        errors.append("Missing required assets directory: assets/")
    else:
        asset_files = os.listdir(assets_dir)
        if not any(f.endswith(".js") for f in asset_files):
            errors.append("Missing compiled JS bundle in assets/")
        if not any(f.endswith(".css") for f in asset_files):
            errors.append("Missing compiled CSS bundle in assets/")

    # 1. Text / leak scan across all generated files
    for root, dirs, files in os.walk(public_dir):
        if any(os.path.islink(os.path.join(root, d)) for d in dirs):
            errors.append("Unexpected directory symlink in output")
        for fname in files:
            fpath = os.path.join(root, fname)
            rel = os.path.relpath(fpath, public_dir)
            ext = os.path.splitext(fname)[1].lower()
            if ext in (".zst", ".manifest", ".bin"):
                errors.append(f"Forbidden binary backup artifact in public output: {rel}")
                continue
            if os.path.islink(fpath) or not (
                rel in REQUIRED_FILES or rel in ("LICENSE.txt", "img/placeholder-cover.svg")
                or re.fullmatch(r"img/demo-[0-9]+\.svg|assets/[A-Za-z0-9_-]+\.(?:css|js)", rel)
            ):
                errors.append(f"Unexpected file in output: {rel}")
                continue
            try:
                with open(fpath, "r", encoding="utf-8", errors="replace") as fh:
                    text = fh.read()
            except Exception as exc:
                errors.append(f"Unreadable text file {rel}: {exc}")
                continue
            for label, pat in FORBIDDEN_TEXT_PATTERNS:
                m = pat.search(text)
                if m:
                    errors.append(f"Forbidden pattern ({label}) matched in {rel}")

    # 2. Strict JSON whitelist schema audit
    data_dir = os.path.join(public_dir, "data")
    meta_path = os.path.join(data_dir, "meta.json")
    catalog_path = os.path.join(data_dir, "catalog.json")
    stats_path = os.path.join(data_dir, "stats.json")

    if os.path.isfile(meta_path):
        with open(meta_path, "r", encoding="utf-8") as fh:
            meta = json.load(fh)
        _walk_json_keys(meta, "meta.json", errors)
        _assert_keys(meta, ALLOWED_META_KEYS, "meta.json", errors)
        if isinstance(meta.get("counts"), dict):
            _assert_keys(meta["counts"], ALLOWED_META_COUNTS_KEYS, "meta.json.counts", errors)

    if os.path.isfile(catalog_path):
        with open(catalog_path, "r", encoding="utf-8") as fh:
            catalog = json.load(fh)
        _walk_json_keys(catalog, "catalog.json", errors)
        _assert_keys(catalog, ALLOWED_CATALOG_KEYS, "catalog.json", errors)
        for idx, pl in enumerate(catalog.get("playlists") or []):
            _assert_keys(pl, ALLOWED_PLAYLIST_KEYS, f"catalog.playlists[{idx}]", errors)
        tracks = catalog.get("tracks") or []
        if not tracks:
            errors.append("catalog.json: tracks list is empty")
        for idx, tr in enumerate(tracks):
            _assert_keys(tr, ALLOWED_TRACK_KEYS, f"catalog.tracks[{idx}]", errors)
            if isinstance(tr, dict):
                if tr.get("source") not in ("netease", "bilibili", "demo"):
                    errors.append(f"catalog.tracks[{idx}]: invalid source {tr.get('source')!r}")
                cov = tr.get("coverUrl") or ""
                if tr.get("source") == "demo":
                    if (not re.fullmatch(r"img/demo-[0-9]+\.svg", cov) or tr.get("sourceId")
                            or tr.get("playbackMode") != "unavailable" or tr.get("fallbacks") or tr.get("bilibili")):
                        errors.append(f"catalog.tracks[{idx}]: invalid demo entry")
                elif not isinstance(cov, str) or (cov and sanitize_cover_url([cov]) != cov):
                    errors.append(f"catalog.tracks[{idx}]: invalid platform cover URL")
                if tr.get("bilibili") is not None:
                    _assert_keys(tr["bilibili"], ALLOWED_BILI_NATIVE_KEYS, f"catalog.tracks[{idx}].bilibili", errors)
                for f_idx, fb in enumerate(tr.get("fallbacks") or []):
                    _assert_keys(fb, ALLOWED_BILI_FALLBACK_KEYS, f"catalog.tracks[{idx}].fallbacks[{f_idx}]", errors)

    if os.path.isfile(stats_path):
        with open(stats_path, "r", encoding="utf-8") as fh:
            stats = json.load(fh)
        _walk_json_keys(stats, "stats.json", errors)
        _assert_keys(stats, ALLOWED_STATS_KEYS, "stats.json", errors)
        if isinstance(stats.get("cumulativeSummary"), dict):
            _assert_keys(stats["cumulativeSummary"], ALLOWED_CUM_SUMMARY_KEYS, "stats.cumulativeSummary", errors)
        if isinstance(stats.get("bucketSummary"), dict):
            _assert_keys(stats["bucketSummary"], ALLOWED_BUCKET_SUMMARY_KEYS, "stats.bucketSummary", errors)
        for idx, d in enumerate(stats.get("daily") or []):
            _assert_keys(d, ALLOWED_DAILY_KEYS, f"stats.daily[{idx}]", errors)
        for idx, m in enumerate(stats.get("monthly") or []):
            _assert_keys(m, ALLOWED_MONTHLY_KEYS, f"stats.monthly[{idx}]", errors)
        for idx, row in enumerate(stats.get("leaderboardByPlays") or []):
            _assert_keys(row, ALLOWED_LB_PLAYS_KEYS, f"stats.leaderboardByPlays[{idx}]", errors)
        for idx, row in enumerate(stats.get("leaderboardByDuration") or []):
            _assert_keys(row, ALLOWED_LB_DUR_KEYS, f"stats.leaderboardByDuration[{idx}]", errors)

    return errors


def main(argv: Optional[List[str]] = None) -> int:
    args = argv if argv is not None else sys.argv[1:]
    public_dir = args[0] if args else "dist"
    violations = audit_directory(public_dir)
    if violations:
        print(f"AUDIT FAILED ({len(violations)} violation(s)):", file=sys.stderr)
        for v in violations[:50]:
            print(f"  - {v}", file=sys.stderr)
        return 1
    print(f"Audit PASSED: {public_dir} passed schema and pattern checks. Review public metadata manually.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
