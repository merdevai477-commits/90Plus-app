#!/usr/bin/env python3
"""
Football Legends Auction — Wikidata + Wikimedia Commons Data Pipeline

Sources:
  - Player metadata: Wikidata SPARQL (P106 = Q937857 association football player)
  - Player images & licenses: Wikimedia Commons API only (500px wide thumbs)

Outputs (inside --out-dir, default: script directory):
  - legends.db   : SQLite database (`legends` table; upserts preserve `approved`)
  - images/      : 500px-wide verified-license images ({wikidata_id}.{ext})
  - legends.csv  : UTF-8 with BOM CSV (opens Arabic cleanly in Excel)
  - review.html  : Interactive visual verification gallery grouped by category & position
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import html
import json
import os
import random
import re
import sqlite3
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

WIKIDATA_SPARQL_URL = "https://query.wikidata.org/sparql"
COMMONS_API_URL = "https://commons.wikimedia.org/w/api.php"
USER_AGENT = (
    "90PlusFootballLegendsAuction/1.0 "
    "(https://90plus.pro; mailto:support@90plus.pro) Python-urllib/3"
)

POSITION_GROUP_ORDER = {"GK": 0, "DEF": 1, "MID": 2, "FWD": 3}

# Target positional mix for balanced auction squads (GK ~12%, DEF ~33%, MID ~27%, FWD ~28%)
POSITION_QUOTA_RATIOS = {
    "GK": 0.12,
    "DEF": 0.33,
    "MID": 0.27,
    "FWD": 0.28,
}

HTML_TAG_RE = re.compile(r"<[^>]+>")
WHITESPACE_RE = re.compile(r"\s+")


def strip_html(raw: Optional[str]) -> str:
    if not raw:
        return ""
    text = HTML_TAG_RE.sub(" ", str(raw))
    text = html.unescape(text)
    return WHITESPACE_RE.sub(" ", text).strip()


def normalize_position(raw_label: str) -> Optional[Tuple[str, str]]:
    """
    Maps a Wikidata P413 position label (EN or AR) to (position_group, slot):
      - ('GK', 'GK')
      - ('DEF', 'LB' | 'RB' | 'CB')
      - ('MID', 'CM')
      - ('FWD', 'ST' | 'LW' | 'RW')
    Returns None if unrecognized so players are never misclassified.
    """
    s = (raw_label or "").strip().lower()
    if not s:
        return None

    # Goalkeeper
    if any(k in s for k in ("goalkeeper", "keeper", "حارس")):
        return ("GK", "GK")

    # Defenders
    if any(k in s for k in ("left-back", "left back", "left full", "ظهير أيسر")):
        return ("DEF", "LB")
    if any(k in s for k in ("right-back", "right back", "right full", "ظهير أيمن")):
        return ("DEF", "RB")
    if any(
        k in s
        for k in (
            "defender",
            "centre-back",
            "center-back",
            "center back",
            "centre back",
            "full-back",
            "fullback",
            "wing-back",
            "sweeper",
            "libero",
            "مدافع",
            "قلب دفاع",
            "ظهير",
        )
    ):
        return ("DEF", "CB")

    # Forwards / Wingers
    if any(k in s for k in ("left winger", "left wing", "جناح أيسر")):
        return ("FWD", "LW")
    if any(k in s for k in ("right winger", "right wing", "جناح أيمن")):
        return ("FWD", "RW")
    if any(
        k in s
        for k in (
            "forward",
            "striker",
            "centre-forward",
            "center-forward",
            "winger",
            "attacker",
            "مهاجم",
            "رأس حربة",
            "جناح",
        )
    ):
        return ("FWD", "ST")

    # Midfielders
    if any(k in s for k in ("midfielder", "midfield", "playmaker", "وسط", "ارتكاز")):
        return ("MID", "CM")

    return None


def pick_best_position(positions_raw: Sequence[str]) -> Optional[Tuple[str, str]]:
    """
    When a player has multiple P413 positions on Wikidata (e.g. Pelé has both
    'attacking midfielder' and 'forward'), pick the primary role deterministically:
    GK > FWD > DEF > MID (preferring specific slots like LB/RB/LW/RW over generic).
    """
    parsed: List[Tuple[str, str]] = []
    for raw in positions_raw:
        res = normalize_position(raw)
        if res and res not in parsed:
            parsed.append(res)
    if not parsed:
        return None
    priority = {"GK": 0, "FWD": 1, "DEF": 2, "MID": 3}
    specific = {"LB", "RB", "LW", "RW"}
    parsed.sort(key=lambda item: (priority[item[0]], 0 if item[1] in specific else 1))
    return parsed[0]


def is_allowed_license(license_short: str, license_code: str, usage_terms: str) -> Optional[str]:
    """
    Accepts ONLY: CC0, Public domain, CC BY, CC BY-SA.
    Rejects NC (NonCommercial), ND (NoDerivs), GFDL-only, Fair Use, or unknown.
    Returns a clean normalized license string if accepted, else None.
    """
    combined = f"{license_short} {license_code} {usage_terms}".strip().lower()
    if not combined:
        return None

    # Explicitly reject restrictive clauses
    if any(bad in combined for bad in ("-nc", " nc", "noncommercial", "non-commercial", "-nd", " nd", "noderivs", "fair use", "copyrighted")):
        return None

    if "cc0" in combined or "cc-zero" in combined or "cc zero" in combined:
        return "CC0"
    if "public domain" in combined or re.search(r"\bpd\b", combined) or "pd-" in combined:
        return "Public domain"

    m_sa = re.search(r"cc[\s-]*by[\s-]*sa(?:[\s-]*([0-9.]+))?", combined)
    if m_sa:
        ver = m_sa.group(1)
        return f"CC BY-SA {ver}" if ver else "CC BY-SA"

    m_by = re.search(r"cc[\s-]*by(?:[\s-]*([0-9.]+))?", combined)
    if m_by:
        ver = m_by.group(1)
        return f"CC BY {ver}" if ver else "CC BY"

    return None


class PoliteHttpClient:
    """Rate-limited, retrying, disk-cached HTTP client for Wikidata & Wikimedia Commons."""

    def __init__(self, cache_dir: Path, use_cache: bool = True) -> None:
        self.cache_dir = cache_dir
        self.use_cache = use_cache
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        self._last_request_by_host: Dict[str, float] = {}

    def _min_interval_for_host(self, host: str) -> float:
        if "wikidata.org" in host:
            return 1.15
        return 0.35

    def _throttle(self, url: str) -> None:
        host = urllib.parse.urlparse(url).netloc.lower()
        min_gap = self._min_interval_for_host(host)
        last = self._last_request_by_host.get(host, 0.0)
        elapsed = time.monotonic() - last
        if elapsed < min_gap:
            time.sleep(min_gap - elapsed)
        self._last_request_by_host[host] = time.monotonic()

    def _cache_path(self, key: str, ext: str = "json") -> Path:
        digest = hashlib.sha256(key.encode("utf-8")).hexdigest()
        return self.cache_dir / f"{digest}.{ext}"

    def fetch_bytes(
        self,
        url: str,
        headers: Optional[Dict[str, str]] = None,
        data: Optional[bytes] = None,
        cache_key: Optional[str] = None,
        timeout: int = 45,
    ) -> bytes:
        cpath = self._cache_path(cache_key or url, "bin") if self.use_cache else None
        if cpath and cpath.exists() and cpath.stat().st_size > 0:
            return cpath.read_bytes()

        req_headers = {"User-Agent": USER_AGENT}
        if headers:
            req_headers.update(headers)

        max_attempts = 5
        for attempt in range(1, max_attempts + 1):
            self._throttle(url)
            req = urllib.request.Request(url, data=data, headers=req_headers)
            try:
                with urllib.request.urlopen(req, timeout=timeout) as resp:
                    body = resp.read()
                    if cpath and body:
                        cpath.write_bytes(body)
                    return body
            except urllib.error.HTTPError as exc:
                status = exc.code
                if status in (429, 500, 502, 503, 504) and attempt < max_attempts:
                    retry_after = exc.headers.get("Retry-After") if exc.headers else None
                    if retry_after and retry_after.isdigit():
                        wait = min(60.0, float(retry_after))
                    else:
                        wait = min(45.0, (2.0 ** attempt) + random.uniform(0.3, 1.2))
                    print(f"  [HTTP {status}] retrying in {wait:.1f}s (attempt {attempt}/{max_attempts})...", flush=True)
                    time.sleep(wait)
                    continue
                raise
            except (urllib.error.URLError, TimeoutError, OSError) as exc:
                if attempt < max_attempts:
                    wait = min(30.0, (1.8 ** attempt) + random.uniform(0.2, 0.9))
                    print(f"  [Network error: {exc}] retrying in {wait:.1f}s (attempt {attempt}/{max_attempts})...", flush=True)
                    time.sleep(wait)
                    continue
                raise

        raise RuntimeError(f"Failed to fetch {url}")

    def sparql(self, query: str) -> Dict[str, Any]:
        encoded = urllib.parse.urlencode({"query": query, "format": "json"}).encode("utf-8")
        raw = self.fetch_bytes(
            WIKIDATA_SPARQL_URL,
            headers={
                "Accept": "application/sparql-results+json",
                "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
            },
            data=encoded,
            cache_key=f"SPARQL::{query}",
            timeout=90,
        )
        return json.loads(raw.decode("utf-8"))

    def commons_json(self, params: Dict[str, str]) -> Dict[str, Any]:
        qs = urllib.parse.urlencode(params)
        url = f"{COMMONS_API_URL}?{qs}"
        raw = self.fetch_bytes(
            url,
            headers={"Accept": "application/json"},
            cache_key=f"COMMONS::{url}",
            timeout=45,
        )
        return json.loads(raw.decode("utf-8"))


def fetch_arab_league_country_qids(client: PoliteHttpClient) -> List[Tuple[str, str]]:
    """Dynamically looks up Arab League member state QIDs from Wikidata (P463 = Q7172)."""
    query = """
    SELECT DISTINCT ?country ?countryLabel WHERE {
      ?country wdt:P463 wd:Q7172 .
      ?country wdt:P31/wdt:P279* wd:Q3624078 .
      SERVICE wikibase:label { bd:serviceParam wikibase:language "en,ar". }
    }
    ORDER BY ?countryLabel
    """
    data = client.sparql(query)
    results: List[Tuple[str, str]] = []
    seen = set()
    for row in data.get("results", {}).get("bindings", []):
        uri = row.get("country", {}).get("value", "")
        qid = uri.rsplit("/", 1)[-1]
        if not qid.startswith("Q") or qid in seen:
            continue
        seen.add(qid)
        label = row.get("countryLabel", {}).get("value", qid)
        results.append((qid, label))
    if not results:
        raise RuntimeError("Failed to look up Arab League member states from Wikidata")
    return results


def enrich_player_qids_via_wikidata(
    client: PoliteHttpClient,
    qids_with_country: Dict[str, Tuple[int, Optional[str]]],
    category: str,
) -> List[Dict[str, Any]]:
    """
    Fast Stage-2 SPARQL enrichment: given candidate QIDs, fetches Arabic/English names,
    birth year, retired/deceased status, country, P413 position, and P18 image in
    small VALUES batches (completes in <1s per batch).
    """
    qids = list(qids_with_country.keys())
    rows: List[Dict[str, Any]] = []
    batch_size = 80

    for i in range(0, len(qids), batch_size):
        chunk = qids[i : i + batch_size]
        values = " ".join(f"wd:{q}" for q in chunk)
        query = f"""
        SELECT ?player ?birthYear ?isRetired
               (SAMPLE(?labelAr) AS ?nameAr)
               (SAMPLE(?labelEn) AS ?nameEn)
               (SAMPLE(?countryName) AS ?country)
               (GROUP_CONCAT(DISTINCT ?posLabel; SEPARATOR="||") AS ?positions)
               (SAMPLE(?img) AS ?image)
        WHERE {{
          VALUES ?player {{ {values} }}
          ?player wdt:P18 ?img ;
                  wdt:P413 ?pos ;
                  wdt:P569 ?dob .
          BIND(YEAR(?dob) AS ?birthYear)
          BIND(
            IF(
              EXISTS {{ ?player wdt:P2032 ?workEnd . }} || EXISTS {{ ?player wdt:P570 ?dod . }},
              1,
              0
            ) AS ?isRetired
          )
          FILTER(?birthYear < 1986 || ?isRetired = 1)

          # Verify genuine professional footballer (filters out physicists/actors like Niels Bohr & Sean Connery)
          FILTER(
            EXISTS {{ ?player wdt:P2574 ?nftId . }}
            || EXISTS {{ ?player wdt:P2446 ?tmId . }}
            || EXISTS {{ ?player wdt:P1469 ?fifaId . }}
            || EXISTS {{ ?player wdt:P2020 ?wfId . }}
          )

          OPTIONAL {{ ?player wdt:P1532 ?sportCountry . }}
          OPTIONAL {{ ?player wdt:P27 ?citizenCountry . }}
          BIND(COALESCE(?sportCountry, ?citizenCountry) AS ?cEntity)

          OPTIONAL {{ ?player rdfs:label ?labelAr . FILTER(LANG(?labelAr) = "ar") }}
          OPTIONAL {{ ?player rdfs:label ?labelEn . FILTER(LANG(?labelEn) = "en") }}
          OPTIONAL {{ ?cEntity rdfs:label ?countryName . FILTER(LANG(?countryName) = "en") }}
          OPTIONAL {{ ?pos rdfs:label ?posLabel . FILTER(LANG(?posLabel) = "en") }}
        }}
        GROUP BY ?player ?birthYear ?isRetired
        """
        data = client.sparql(query)
        for b in data.get("results", {}).get("bindings", []):
            uri = b.get("player", {}).get("value", "")
            qid = uri.rsplit("/", 1)[-1]
            if not qid.startswith("Q") or qid not in qids_with_country:
                continue

            positions_raw = (b.get("positions", {}).get("value", "") or "").split("||")
            norm_pos = pick_best_position(positions_raw)
            if not norm_pos:
                continue
            pos_group, pos_slot = norm_pos

            img_url = b.get("image", {}).get("value", "")
            if not img_url:
                continue
            filename = urllib.parse.unquote(img_url.rsplit("/", 1)[-1])
            if not filename:
                continue

            name_en = (b.get("nameEn", {}).get("value", "") or "").strip()
            name_ar = (b.get("nameAr", {}).get("value", "") or "").strip()
            if not name_en and not name_ar:
                continue
            if not name_ar:
                name_ar = name_en
            if not name_en:
                name_en = name_ar

            sitelinks, preferred_country = qids_with_country[qid]
            try:
                birth_year = int(float(b.get("birthYear", {}).get("value", "0")))
            except ValueError:
                birth_year = 0

            country = (
                preferred_country
                or (b.get("country", {}).get("value", "") or "").strip()
                or "Unknown"
            )

            rows.append(
                {
                    "wikidata_id": qid,
                    "name_ar": name_ar,
                    "name_en": name_en,
                    "category": category,
                    "country": country,
                    "position": pos_slot,
                    "position_group": pos_group,
                    "birth_year": birth_year,
                    "sitelinks": sitelinks,
                    "commons_filename": filename,
                }
            )

    rows.sort(key=lambda x: x["sitelinks"], reverse=True)
    return rows


def query_arab_legends_candidates(
    client: PoliteHttpClient,
    arab_countries: Sequence[Tuple[str, str]],
    min_sitelinks: int,
    limit: int,
) -> List[Dict[str, Any]]:
    """
    Fast 2-stage Arab legends lookup:
      1a) P1532 (country for sport) in Arab League
      1b) P54 -> national football team of an Arab League country
      1c) P27 (citizenship) fallback ONLY if neither P1532 nor national-team P54 exists
      2) Batch-enrich top QIDs via VALUES
    """
    arab_qids = [q for q, _ in arab_countries]
    qid_to_name = {q: lbl for q, lbl in arab_countries}
    values_clause = " ".join(f"wd:{qid}" for qid in arab_qids)
    found: Dict[str, Tuple[int, Optional[str]]] = {}

    def ingest_stage1(sparql_text: str) -> None:
        data = client.sparql(sparql_text)
        for b in data.get("results", {}).get("bindings", []):
            uri = b.get("player", {}).get("value", "")
            qid = uri.rsplit("/", 1)[-1]
            if not qid.startswith("Q"):
                continue
            try:
                sl = int(float(b.get("sitelinks", {}).get("value", "0")))
            except ValueError:
                sl = 0
            c_uri = b.get("arabCountry", {}).get("value", "")
            c_qid = c_uri.rsplit("/", 1)[-1] if c_uri else ""
            c_name = qid_to_name.get(c_qid)
            prev = found.get(qid)
            if prev is None or sl > prev[0]:
                found[qid] = (sl, c_name)

    # 1a) P1532 represented country
    ingest_stage1(
        f"""
        SELECT ?player ?sitelinks ?arabCountry WHERE {{
          VALUES ?arabCountry {{ {values_clause} }}
          ?player wdt:P1532 ?arabCountry ;
                  wdt:P106 wd:Q937857 ;
                  wikibase:sitelinks ?sitelinks ;
                  wdt:P18 ?img .
          FILTER(?sitelinks >= {min_sitelinks})
        }}
        ORDER BY DESC(?sitelinks)
        LIMIT {limit}
        """
    )

    # 1b) P54 national football team of Arab League country (supports both P17 and P1532)
    ingest_stage1(
        f"""
        SELECT ?player ?sitelinks ?arabCountry WHERE {{
          VALUES ?arabCountry {{ {values_clause} }}
          ?natTeam wdt:P31 wd:Q6979593 .
          {{ ?natTeam wdt:P17 ?arabCountry . }} UNION {{ ?natTeam wdt:P1532 ?arabCountry . }}
          ?player wdt:P54 ?natTeam ;
                  wdt:P106 wd:Q937857 ;
                  wikibase:sitelinks ?sitelinks ;
                  wdt:P18 ?img .
          FILTER(?sitelinks >= {min_sitelinks})
        }}
        ORDER BY DESC(?sitelinks)
        LIMIT {limit}
        """
    )

    # 1c) P27 citizenship fallback ONLY if no P1532 and no national-team P54 exist
    ingest_stage1(
        f"""
        SELECT ?player ?sitelinks ?arabCountry WHERE {{
          VALUES ?arabCountry {{ {values_clause} }}
          ?player wdt:P27 ?arabCountry ;
                  wdt:P106 wd:Q937857 ;
                  wikibase:sitelinks ?sitelinks ;
                  wdt:P18 ?img .
          FILTER(?sitelinks >= {min_sitelinks})
          FILTER NOT EXISTS {{ ?player wdt:P1532 ?anySportCountry . }}
          FILTER NOT EXISTS {{
            ?player wdt:P54 ?anyNatTeam .
            ?anyNatTeam wdt:P31 wd:Q6979593 .
          }}
        }}
        ORDER BY DESC(?sitelinks)
        LIMIT {limit}
        """
    )

    # Keep top candidates sorted by sitelinks DESC before stage-2 enrichment
    top_items = sorted(found.items(), key=lambda kv: kv[1][0], reverse=True)[:limit]
    return enrich_player_qids_via_wikidata(client, dict(top_items), category="arab")


def query_world_legends_candidates(
    client: PoliteHttpClient,
    min_sitelinks: int,
    limit: int,
) -> List[Dict[str, Any]]:
    """
    Fast 2-stage World legends lookup:
      1) Grab top footballers with sitelinks >= min_sitelinks + P18 image
      2) Batch-enrich via VALUES (applying born < 1986 or retired/deceased + P413 position)
    """
    data = client.sparql(
        f"""
        SELECT ?player ?sitelinks WHERE {{
          ?player wdt:P106 wd:Q937857 ;
                  wikibase:sitelinks ?sitelinks ;
                  wdt:P18 ?img .
          FILTER(?sitelinks >= {min_sitelinks})
        }}
        ORDER BY DESC(?sitelinks)
        LIMIT {limit}
        """
    )
    found: Dict[str, Tuple[int, Optional[str]]] = {}
    for b in data.get("results", {}).get("bindings", []):
        uri = b.get("player", {}).get("value", "")
        qid = uri.rsplit("/", 1)[-1]
        if not qid.startswith("Q"):
            continue
        try:
            sl = int(float(b.get("sitelinks", {}).get("value", "0")))
        except ValueError:
            sl = 0
        if qid not in found or sl > found[qid][0]:
            found[qid] = (sl, None)

    return enrich_player_qids_via_wikidata(client, found, category="world")


def fetch_commons_image_metadata_batch(
    client: PoliteHttpClient,
    filenames: Sequence[str],
) -> Dict[str, Dict[str, Any]]:
    """
    Queries Wikimedia Commons API in batches of up to 25 files to get:
    500px thumburl, mime type, license, author (HTML stripped), and descriptionurl.
    """
    out: Dict[str, Dict[str, Any]] = {}
    batch_size = 20
    for i in range(0, len(filenames), batch_size):
        chunk = filenames[i : i + batch_size]
        titles = "|".join(f"File:{name}" for name in chunk)
        data = client.commons_json(
            {
                "action": "query",
                "titles": titles,
                "prop": "imageinfo",
                "iiprop": "url|extmetadata|mime",
                "iiurlwidth": "500",
                "redirects": "1",
                "format": "json",
            }
        )
        query_obj = data.get("query", {})
        # Build normalization/redirect lookup so we map back to the requested filename
        norm_map: Dict[str, str] = {}
        for item in query_obj.get("normalized", []):
            norm_map[item["to"]] = item["from"]
        for item in query_obj.get("redirects", []):
            src = norm_map.get(item["from"], item["from"])
            norm_map[item["to"]] = src

        pages = query_obj.get("pages", {})
        for page in pages.values():
            if "missing" in page:
                continue
            title = page.get("title", "")
            imageinfo_list = page.get("imageinfo") or []
            if not imageinfo_list:
                continue
            info = imageinfo_list[0]
            mime = (info.get("mime") or "").lower()
            if mime not in ("image/jpeg", "image/png", "image/webp"):
                continue

            meta = info.get("extmetadata") or {}
            lic_short = strip_html((meta.get("LicenseShortName") or {}).get("value"))
            lic_code = strip_html((meta.get("License") or {}).get("value"))
            usage = strip_html((meta.get("UsageTerms") or {}).get("value"))
            accepted_license = is_allowed_license(lic_short, lic_code, usage)
            if not accepted_license:
                continue

            author = strip_html((meta.get("Artist") or {}).get("value")) or strip_html(
                (meta.get("Credit") or {}).get("value")
            ) or "Wikimedia Commons Contributor"

            thumb_url = info.get("thumburl") or info.get("url")
            source_url = info.get("descriptionurl") or f"https://commons.wikimedia.org/wiki/{urllib.parse.quote(title)}"
            if not thumb_url:
                continue

            ext = "jpg"
            if mime == "image/png" or thumb_url.lower().endswith(".png"):
                ext = "png"
            elif mime == "image/webp" or thumb_url.lower().endswith(".webp"):
                ext = "webp"

            record = {
                "thumb_url": thumb_url,
                "source_url": source_url,
                "license": accepted_license,
                "author": author[:240],
                "ext": ext,
            }
            # Index by both resolved title (without File:) and original normalized title
            clean_title = title[5:] if title.startswith("File:") else title
            out[clean_title] = record
            orig = norm_map.get(title)
            if orig:
                clean_orig = orig[5:] if orig.startswith("File:") else orig
                out[clean_orig] = record
                out[clean_orig.replace(" ", "_")] = record
            out[clean_title.replace(" ", "_")] = record
    return out


def select_balanced_players(
    candidates: List[Dict[str, Any]],
    target_count: int,
    exclude_ids: set[str],
) -> List[Dict[str, Any]]:
    """
    Selects `target_count` unique players with balanced GK/DEF/MID/FWD coverage,
    prioritizing highest sitelinks within each position group, then filling any
    shortfall with top remaining candidates.
    """
    filtered = [c for c in candidates if c["wikidata_id"] not in exclude_ids]
    by_group: Dict[str, List[Dict[str, Any]]] = {"GK": [], "DEF": [], "MID": [], "FWD": []}
    for c in filtered:
        by_group[c["position_group"]].append(c)

    quotas = {
        g: max(1, round(target_count * ratio))
        for g, ratio in POSITION_QUOTA_RATIOS.items()
    }
    # Adjust rounding so sum(quotas) == target_count
    diff = target_count - sum(quotas.values())
    if diff != 0:
        quotas["FWD"] = max(1, quotas["FWD"] + diff)

    selected: List[Dict[str, Any]] = []
    chosen_ids: set[str] = set()

    for group in ("GK", "DEF", "MID", "FWD"):
        take = by_group[group][: quotas[group]]
        for item in take:
            selected.append(item)
            chosen_ids.add(item["wikidata_id"])

    # Fill any remaining slots (if a position had fewer candidates) by highest sitelinks
    if len(selected) < target_count:
        leftovers = [c for c in filtered if c["wikidata_id"] not in chosen_ids]
        leftovers.sort(key=lambda x: x["sitelinks"], reverse=True)
        for item in leftovers:
            if len(selected) >= target_count:
                break
            selected.append(item)
            chosen_ids.add(item["wikidata_id"])

    # Final clean ordering: GK -> DEF -> MID -> FWD, then sitelinks DESC
    selected.sort(key=lambda x: (POSITION_GROUP_ORDER[x["position_group"]], -x["sitelinks"]))
    return selected[:target_count]


def enrich_and_download(
    client: PoliteHttpClient,
    candidates: List[Dict[str, Any]],
    target_count: int,
    exclude_ids: set[str],
    images_dir: Path,
) -> List[Dict[str, Any]]:
    """
    Filters candidates through Wikimedia Commons license verification, selects a
    position-balanced set of `target_count` players, and downloads 500px images.
    """
    unique_candidates = [c for c in candidates if c["wikidata_id"] not in exclude_ids]
    filenames = [c["commons_filename"] for c in unique_candidates]
    meta_map = fetch_commons_image_metadata_batch(client, filenames)

    licensed: List[Dict[str, Any]] = []
    for c in unique_candidates:
        fname = c["commons_filename"]
        meta = meta_map.get(fname) or meta_map.get(fname.replace("_", " ")) or meta_map.get(fname.replace(" ", "_"))
        if not meta:
            continue
        merged = {**c, **meta}
        licensed.append(merged)

    selected = select_balanced_players(licensed, target_count=target_count, exclude_ids=exclude_ids)

    images_dir.mkdir(parents=True, exist_ok=True)
    final_rows: List[Dict[str, Any]] = []
    for row in selected:
        qid = row["wikidata_id"]
        ext = row["ext"]
        rel_path = f"./images/{qid}.{ext}"
        abs_path = images_dir / f"{qid}.{ext}"

        if not abs_path.exists() or abs_path.stat().st_size < 500:
            try:
                img_bytes = client.fetch_bytes(
                    row["thumb_url"],
                    headers={"Accept": "image/*"},
                    cache_key=f"IMG500::{row['thumb_url']}",
                    timeout=45,
                )
                if len(img_bytes) < 500:
                    continue
                abs_path.write_bytes(img_bytes)
            except Exception as exc:
                print(f"  [Skip image download {qid}] {exc}", flush=True)
                continue

        row["image_path"] = rel_path
        final_rows.append(row)

    return final_rows


def init_db(db_path: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(str(db_path))
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS legends (
            wikidata_id    TEXT PRIMARY KEY,
            name_ar        TEXT NOT NULL,
            name_en        TEXT NOT NULL,
            category       TEXT NOT NULL CHECK (category IN ('arab', 'world')),
            country        TEXT NOT NULL,
            position       TEXT NOT NULL,
            position_group TEXT NOT NULL CHECK (position_group IN ('GK', 'DEF', 'MID', 'FWD')),
            birth_year     INTEGER NOT NULL,
            sitelinks      INTEGER NOT NULL,
            image_path     TEXT NOT NULL,
            license        TEXT NOT NULL,
            author         TEXT NOT NULL,
            source_url     TEXT NOT NULL,
            approved       INTEGER NOT NULL DEFAULT 0
        )
        """
    )
    conn.commit()
    return conn


def upsert_legends(conn: sqlite3.Connection, rows: Sequence[Dict[str, Any]]) -> None:
    """Upserts players without resetting the `approved` flag on re-runs."""
    conn.executemany(
        """
        INSERT INTO legends (
            wikidata_id, name_ar, name_en, category, country,
            position, position_group, birth_year, sitelinks,
            image_path, license, author, source_url, approved
        ) VALUES (
            :wikidata_id, :name_ar, :name_en, :category, :country,
            :position, :position_group, :birth_year, :sitelinks,
            :image_path, :license, :author, :source_url, 0
        )
        ON CONFLICT(wikidata_id) DO UPDATE SET
            name_ar        = excluded.name_ar,
            name_en        = excluded.name_en,
            category       = excluded.category,
            country        = excluded.country,
            position       = excluded.position,
            position_group = excluded.position_group,
            birth_year     = excluded.birth_year,
            sitelinks      = excluded.sitelinks,
            image_path     = excluded.image_path,
            license        = excluded.license,
            author         = excluded.author,
            source_url     = excluded.source_url
        """,
        rows,
    )
    conn.commit()


def fetch_all_ordered(conn: sqlite3.Connection) -> List[Dict[str, Any]]:
    conn.row_factory = sqlite3.Row
    cur = conn.execute(
        """
        SELECT wikidata_id, name_ar, name_en, category, country,
               position, position_group, birth_year, sitelinks,
               image_path, license, author, source_url, approved
        FROM legends
        ORDER BY
            CASE category WHEN 'arab' THEN 0 ELSE 1 END,
            CASE position_group WHEN 'GK' THEN 0 WHEN 'DEF' THEN 1 WHEN 'MID' THEN 2 ELSE 3 END,
            sitelinks DESC
        """
    )
    return [dict(r) for r in cur.fetchall()]


def export_csv(rows: Sequence[Dict[str, Any]], csv_path: Path) -> None:
    fields = [
        "wikidata_id",
        "name_ar",
        "name_en",
        "category",
        "country",
        "position",
        "position_group",
        "birth_year",
        "sitelinks",
        "image_path",
        "license",
        "author",
        "source_url",
        "approved",
    ]
    # UTF-8 with BOM so Arabic opens cleanly in Microsoft Excel
    with csv_path.open("w", encoding="utf-8-sig", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=fields)
        writer.writeheader()
        for row in rows:
            writer.writerow({k: row.get(k, "") for k in fields})


def generate_review_html(rows: Sequence[Dict[str, Any]], html_path: Path) -> None:
    pos_ar = {"GK": "حراسة المرمى", "DEF": "الدفاع", "MID": "الوسط", "FWD": "الهجوم"}
    cat_ar = {"arab": "أساطير العرب", "world": "أساطير العالم"}

    cards_html = []
    for r in rows:
        cat = r["category"]
        pg = r["position_group"]
        cards_html.append(
            f"""
            <article class="card" data-cat="{html.escape(cat)}" data-pos="{html.escape(pg)}">
              <div class="img-wrap">
                <img src="{html.escape(r['image_path'])}" alt="{html.escape(r['name_en'])}" loading="lazy" />
                <span class="badge pos-{html.escape(pg.lower())}">{html.escape(r['position'])} · {pos_ar.get(pg, pg)}</span>
                <span class="badge cat-{html.escape(cat)}">{cat_ar.get(cat, cat)}</span>
              </div>
              <div class="body">
                <h3>{html.escape(r['name_ar'])}</h3>
                <p class="en">{html.escape(r['name_en'])}</p>
                <p class="meta">{html.escape(r['country'])} · {r['birth_year']} · ⭐ {r['sitelinks']} sitelinks</p>
                <p class="lic">
                  <a href="{html.escape(r['source_url'])}" target="_blank" rel="noopener">{html.escape(r['license'])}</a>
                  · {html.escape(r['author'])}
                </p>
              </div>
            </article>
            """
        )

    arab_count = sum(1 for r in rows if r["category"] == "arab")
    world_count = sum(1 for r in rows if r["category"] == "world")

    doc = f"""<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>مراجعة أساطير كرة القدم — 90Plus Auction</title>
  <style>
    * {{ box-sizing: border-box; margin: 0; padding: 0; }}
    body {{
      font-family: 'Segoe UI', Tahoma, Arial, sans-serif;
      background: #0b0816;
      color: #f8fafc;
      padding: 20px;
    }}
    header {{
      max-width: 1320px;
      margin: 0 auto 20px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }}
    h1 {{ font-size: 22px; }}
    .stats {{ color: #c4b5fd; font-size: 14px; font-weight: 600; }}
    .filters {{
      max-width: 1320px;
      margin: 0 auto 20px;
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }}
    button {{
      background: #1c1336;
      color: #e9d5ff;
      border: 1px solid rgba(196, 181, 253, 0.3);
      border-radius: 999px;
      padding: 7px 14px;
      cursor: pointer;
      font-size: 13px;
      font-weight: 700;
    }}
    button.active {{
      background: #6a2bd9;
      color: #fff;
      border-color: #fde047;
    }}
    .grid {{
      max-width: 1320px;
      margin: 0 auto;
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
      gap: 14px;
    }}
    .card {{
      background: #16102b;
      border: 1px solid rgba(168, 85, 247, 0.25);
      border-radius: 16px;
      overflow: hidden;
      display: flex;
      flex-direction: column;
    }}
    .card.hidden {{ display: none; }}
    .img-wrap {{
      position: relative;
      height: 230px;
      background: #0d091d;
    }}
    .img-wrap img {{
      width: 100%;
      height: 100%;
      object-fit: cover;
      object-position: top;
    }}
    .badge {{
      position: absolute;
      top: 8px;
      font-size: 11px;
      font-weight: 700;
      padding: 3px 8px;
      border-radius: 999px;
    }}
    .badge.cat-arab {{ right: 8px; background: #059669; color: #fff; }}
    .badge.cat-world {{ right: 8px; background: #7c3aed; color: #fff; }}
    .badge.pos-gk {{ left: 8px; background: #d97706; color: #fff; }}
    .badge.pos-def {{ left: 8px; background: #2563eb; color: #fff; }}
    .badge.pos-mid {{ left: 8px; background: #16a34a; color: #fff; }}
    .badge.pos-fwd {{ left: 8px; background: #dc2626; color: #fff; }}
    .body {{ padding: 12px; display: grid; gap: 4px; }}
    h3 {{ font-size: 15px; color: #fff; }}
    .en {{ font-size: 12px; color: #c4b5fd; direction: ltr; text-align: right; }}
    .meta {{ font-size: 12px; color: #cbd5e1; }}
    .lic {{ font-size: 11px; color: #94a3b8; margin-top: 4px; }}
    .lic a {{ color: #fde047; text-decoration: none; }}
  </style>
</head>
<body>
  <header>
    <h1>مراجعة أساطير المزاد — Wikidata + Wikimedia Commons</h1>
    <div class="stats">الإجمالي: {len(rows)} · أساطير العرب: {arab_count} · أساطير العالم: {world_count}</div>
  </header>

  <div class="filters">
    <button class="active" data-cat-filter="all">الكل ({len(rows)})</button>
    <button data-cat-filter="arab">أساطير العرب ({arab_count})</button>
    <button data-cat-filter="world">أساطير العالم ({world_count})</button>
    <span style="width:12px"></span>
    <button class="active" data-pos-filter="all">كل المراكز</button>
    <button data-pos-filter="GK">حراسة المرمى (GK)</button>
    <button data-pos-filter="DEF">الدفاع (DEF)</button>
    <button data-pos-filter="MID">الوسط (MID)</button>
    <button data-pos-filter="FWD">الهجوم (FWD)</button>
  </div>

  <section class="grid">
    {''.join(cards_html)}
  </section>

  <script>
    let activeCat = 'all';
    let activePos = 'all';
    function applyFilters() {{
      document.querySelectorAll('.card').forEach(card => {{
        const okCat = activeCat === 'all' || card.dataset.cat === activeCat;
        const okPos = activePos === 'all' || card.dataset.pos === activePos;
        card.classList.toggle('hidden', !(okCat && okPos));
      }});
    }}
    document.querySelectorAll('[data-cat-filter]').forEach(btn => {{
      btn.addEventListener('click', () => {{
        activeCat = btn.dataset.catFilter;
        document.querySelectorAll('[data-cat-filter]').forEach(b => b.classList.toggle('active', b === btn));
        applyFilters();
      }});
    }});
    document.querySelectorAll('[data-pos-filter]').forEach(btn => {{
      btn.addEventListener('click', () => {{
        activePos = btn.dataset.posFilter;
        document.querySelectorAll('[data-pos-filter]').forEach(b => b.classList.toggle('active', b === btn));
        applyFilters();
      }});
    }});
  </script>
</body>
</html>
"""
    html_path.write_text(doc, encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description="Build Football Legends Auction dataset from Wikidata & Commons")
    parser.add_argument("--limit-arab", type=int, default=100, help="Target number of Arab legends (default: 100)")
    parser.add_argument("--limit-world", type=int, default=200, help="Target number of World legends (default: 200)")
    parser.add_argument("--arab-min-sitelinks", type=int, default=15, help="Starting sitelinks threshold for Arab legends")
    parser.add_argument("--world-min-sitelinks", type=int, default=60, help="Starting sitelinks threshold for World legends")
    parser.add_argument("--out-dir", type=str, default=str(Path(__file__).resolve().parent), help="Output directory")
    parser.add_argument("--no-cache", action="store_true", help="Disable HTTP response cache")
    args = parser.parse_args()

    out_dir = Path(args.out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    images_dir = out_dir / "images"
    cache_dir = out_dir / ".cache"
    db_path = out_dir / "legends.db"
    csv_path = out_dir / "legends.csv"
    html_path = out_dir / "review.html"

    client = PoliteHttpClient(cache_dir=cache_dir, use_cache=not args.no_cache)

    print("1) Looking up Arab League member state QIDs from Wikidata...", flush=True)
    arab_countries = fetch_arab_league_country_qids(client)
    arab_qids = [qid for qid, _ in arab_countries]
    print(f"   Found {len(arab_qids)} Arab League states: {', '.join(lbl for _, lbl in arab_countries)}", flush=True)

    print(f"2) Querying Arab legends (sitelinks >= {args.arab_min_sitelinks})...", flush=True)
    arab_fetch_limit = max(args.limit_arab * 5, 160)
    arab_candidates = query_arab_legends_candidates(
        client, arab_countries, min_sitelinks=args.arab_min_sitelinks, limit=arab_fetch_limit
    )
    if len(arab_candidates) < args.limit_arab * 2 and args.arab_min_sitelinks > 5:
        print("   Expanding Arab legends threshold to sitelinks >= 5 for full 100-player positional coverage...", flush=True)
        more = query_arab_legends_candidates(client, arab_countries, min_sitelinks=5, limit=arab_fetch_limit)
        seen_ids = {c["wikidata_id"] for c in arab_candidates}
        arab_candidates.extend(c for c in more if c["wikidata_id"] not in seen_ids)
    print(f"   Arab candidates with valid position + P18 image: {len(arab_candidates)}", flush=True)

    arab_final = enrich_and_download(
        client=client,
        candidates=arab_candidates,
        target_count=args.limit_arab,
        exclude_ids=set(),
        images_dir=images_dir,
    )
    arab_ids = {r["wikidata_id"] for r in arab_final}
    print(f"   Verified & downloaded Arab legends: {len(arab_final)}/{args.limit_arab}", flush=True)

    print(f"3) Querying World legends (sitelinks >= {args.world_min_sitelinks})...", flush=True)
    world_fetch_limit = max(args.limit_world * 4, 240)
    world_candidates = query_world_legends_candidates(
        client, min_sitelinks=args.world_min_sitelinks, limit=world_fetch_limit
    )
    print(f"   World candidates with valid position + P18 image: {len(world_candidates)}", flush=True)

    world_final = enrich_and_download(
        client=client,
        candidates=world_candidates,
        target_count=args.limit_world,
        exclude_ids=arab_ids,
        images_dir=images_dir,
    )
    print(f"   Verified & downloaded World legends: {len(world_final)}/{args.limit_world}", flush=True)

    all_new = arab_final + world_final
    conn = init_db(db_path)
    upsert_legends(conn, all_new)
    ordered_rows = fetch_all_ordered(conn)
    conn.close()

    export_csv(ordered_rows, csv_path)
    generate_review_html(ordered_rows, html_path)

    print("\n=== SUMMARY BY CATEGORY & POSITION GROUP ===")
    for cat in ("arab", "world"):
        subset = [r for r in ordered_rows if r["category"] == cat]
        counts = {g: sum(1 for r in subset if r["position_group"] == g) for g in ("GK", "DEF", "MID", "FWD")}
        print(f"  {cat.upper():5s}: total={len(subset)} | GK={counts['GK']} DEF={counts['DEF']} MID={counts['MID']} FWD={counts['FWD']}")
    print(f"\nSaved:\n  SQLite : {db_path}\n  CSV    : {csv_path}\n  Review : {html_path}\n  Images : {images_dir}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
