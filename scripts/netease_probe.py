#!/usr/bin/env python3
"""NetEase Cloud Music login-free playback status probe."""

from __future__ import annotations

import json
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Dict, Iterable, List

UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36"
)


def _post_form_json(url: str, form: Dict[str, str], timeout: int = 8) -> dict:
    body = urllib.parse.urlencode(form).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={"User-Agent": UA, "Referer": "https://music.163.com/"},
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read())


def _get_json(url: str, timeout: int = 8) -> dict:
    req = urllib.request.Request(
        url,
        headers={"User-Agent": UA, "Referer": "https://music.163.com/"},
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read())


def _chunks(items: List[int], size: int) -> Iterable[List[int]]:
    for idx in range(0, len(items), size):
        yield items[idx : idx + size]


def probe_netease_statuses(
    song_durations_ms: Dict[str, int],
    offline: bool = False,
) -> Dict[str, str]:
    """Return status per NetEase track ID: playable | vip | trial | unavailable | geo_uncertain."""
    if not song_durations_ms:
        return {}
    if offline:
        return {str(sid): "geo_uncertain" for sid in song_durations_ms}

    numeric_ids: List[int] = []
    statuses: Dict[str, str] = {}
    for sid_str in song_durations_ms:
        try:
            sid_int = int(sid_str)
            if sid_int > 0:
                numeric_ids.append(sid_int)
            else:
                statuses[sid_str] = "unavailable"
        except ValueError:
            statuses[sid_str] = "unavailable"

    priv_map: Dict[int, dict] = {}
    dt_map: Dict[int, int] = {}
    url_map: Dict[int, dict] = {}
    detail_failed_ids = set()
    url_failed_ids = set()

    for chunk in _chunks(numeric_ids, 200):
        c_param = json.dumps([{"id": x} for x in chunk], separators=(",", ":"))
        last_err = None
        for attempt in range(2):
            try:
                res = _post_form_json("https://music.163.com/api/v3/song/detail", {"c": c_param})
                for song_obj in res.get("songs", []):
                    dt_map[int(song_obj["id"])] = int(song_obj.get("dt") or 0)
                for priv_obj in res.get("privileges", []):
                    priv_map[int(priv_obj["id"])] = priv_obj
                last_err = None
                break
            except Exception as exc:  # pragma: no cover - network retry
                last_err = exc
                if attempt < 1:
                    time.sleep(0.4)
        if last_err is not None:
            detail_failed_ids.update(chunk)

    # Only query player/url for tracks whose detail privileges indicate non-VIP & playable capacity
    url_probe_ids = [
        sid
        for sid in numeric_ids
        if sid not in detail_failed_ids
        and (p := priv_map.get(sid)) is not None
        and p.get("fee") not in (1, 4)
        and (p.get("st") is None or p.get("st", 0) >= 0)
        and (p.get("pl") or 0) > 0
    ]

    for chunk in _chunks(url_probe_ids, 100):
        ids_param = urllib.parse.quote(json.dumps(chunk, separators=(",", ":")))
        api_url = f"https://music.163.com/api/song/enhance/player/url?ids={ids_param}&br=128000"
        last_err = None
        for attempt in range(2):
            try:
                res = _get_json(api_url)
                for item in res.get("data", []):
                    url_map[int(item["id"])] = item
                last_err = None
                break
            except Exception as exc:  # pragma: no cover - network retry
                last_err = exc
                if attempt < 1:
                    time.sleep(0.4)
        if last_err is not None:
            url_failed_ids.update(chunk)

    raw_classified: Dict[int, str] = {}
    free_tier_ids: List[int] = []
    free_tier_blocked = 0

    for sid in numeric_ids:
        if sid in detail_failed_ids:
            raw_classified[sid] = "geo_uncertain"
            continue

        p = priv_map.get(sid)
        u = url_map.get(sid)
        if p is None:
            raw_classified[sid] = "unavailable"
            continue

        fee = p.get("fee")
        st = p.get("st", 0)
        pl = p.get("pl", 0)
        expected_ms = dt_map.get(sid) or song_durations_ms.get(str(sid), 0)

        if fee in (1, 4):
            raw_classified[sid] = "vip"
            continue

        if fee in (0, 8):
            free_tier_ids.append(sid)

        if st is not None and st < 0:
            # NetEase uses st == -100 for overseas IP geo-restriction on otherwise free tracks.
            if st == -100 and fee in (0, 8):
                raw_classified[sid] = "geo_uncertain"
                free_tier_blocked += 1
            else:
                raw_classified[sid] = "unavailable"
                if fee in (0, 8):
                    free_tier_blocked += 1
            continue

        if pl <= 0:
            raw_classified[sid] = "unavailable"
            if fee in (0, 8):
                free_tier_blocked += 1
            continue

        if sid in url_failed_ids or u is None:
            raw_classified[sid] = "geo_uncertain"
            if fee in (0, 8):
                free_tier_blocked += 1
            continue

        ucode = u.get("code")
        media_url = u.get("url") or ""
        trial_info = u.get("freeTrialInfo")
        play_time_ms = int(u.get("time") or 0)

        if trial_info is not None:
            raw_classified[sid] = "trial"
        elif ucode == 200 and media_url:
            if expected_ms > 60_000 and 0 < play_time_ms < expected_ms * 0.75:
                raw_classified[sid] = "trial"
            else:
                raw_classified[sid] = "playable"
        else:
            raw_classified[sid] = "unavailable"
            if fee in (0, 8):
                free_tier_blocked += 1

    # Detect build-runner overseas geo-blocking (e.g., GitHub Actions US runners):
    # if >=40% of free-tier (fee 0/8) tracks appear blocked on the runner, classify them
    # as geo_uncertain so the browser tries NetEase directly on visitor's network AND
    # has a pre-matched Bilibili fallback ready.
    geo_blocked_runner = len(free_tier_ids) >= 5 and (free_tier_blocked / len(free_tier_ids)) >= 0.40

    for sid in numeric_ids:
        status = raw_classified[sid]
        if geo_blocked_runner and status == "unavailable" and priv_map.get(sid, {}).get("fee") in (0, 8):
            status = "geo_uncertain"
        statuses[str(sid)] = status

    return statuses
