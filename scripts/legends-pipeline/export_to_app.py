#!/usr/bin/env python3
"""
Exports verified legends from legends.db into:
  1) public/legends/{wikidata_id}.{ext} (verified non-empty images)
  2) front/components/player-auction/auctionLegendsData.ts
"""

from __future__ import annotations

import json
import shutil
import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PIPELINE_DIR = Path(__file__).resolve().parent
DB_PATH = PIPELINE_DIR / "legends.db"
SRC_IMAGES_DIR = PIPELINE_DIR / "images"
PUBLIC_LEGENDS_DIR = ROOT / "public" / "legends"
TS_OUT_PATH = ROOT / "front" / "components" / "player-auction" / "auctionLegendsData.ts"

SITE_ORIGIN = "https://90plus.pro"

SLOT_JERSEY_DEFAULT = {
    "GK": 1,
    "RB": 2,
    "LB": 3,
    "CB": 4,
    "CM": 8,
    "ST": 9,
    "LW": 11,
    "RW": 7,
}


def compute_rating_and_price(category: str, sitelinks: int, rank_idx: int, total_in_cat: int) -> tuple[int, int]:
    """Produces realistic, smoothly distributed OVR ratings (84-96) and base prices (5M-13M)."""
    pct = 1.0 - (rank_idx / max(1, total_in_cat - 1))
    if category == "world":
        rating = int(round(86 + pct * 10))  # 86..96
    else:
        rating = int(round(83 + pct * 12))  # 83..95
    rating = max(82, min(96, rating))
    if rating >= 95:
        base_price = 13_000_000
    elif rating >= 93:
        base_price = 11_000_000
    elif rating >= 91:
        base_price = 9_000_000
    elif rating >= 88:
        base_price = 8_000_000
    elif rating >= 85:
        base_price = 6_000_000
    else:
        base_price = 5_000_000
    return rating, base_price


def main() -> None:
    PUBLIC_LEGENDS_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_PATH))
    conn.row_factory = sqlite3.Row
    rows = conn.execute(
        """
        SELECT wikidata_id, name_ar, name_en, category, country,
               position, position_group, birth_year, sitelinks, image_path
        FROM legends
        ORDER BY
            CASE category WHEN 'arab' THEN 0 ELSE 1 END,
            sitelinks DESC
        """
    ).fetchall()
    conn.close()

    by_cat: dict[str, list[dict]] = {"arab": [], "world": []}
    missing_images: list[str] = []

    for r in rows:
        rel = r["image_path"]
        fname = Path(rel).name
        src_file = SRC_IMAGES_DIR / fname
        if not src_file.exists() or src_file.stat().st_size < 500:
            missing_images.append(f"{r['wikidata_id']} ({fname})")
            continue
        dst_file = PUBLIC_LEGENDS_DIR / fname
        shutil.copy2(src_file, dst_file)
        by_cat[r["category"]].append({**dict(r), "filename": fname})

    def to_auction_players(items: list[dict], cat: str) -> list[dict]:
        out = []
        total = len(items)
        for idx, item in enumerate(items):
            rating, base_price = compute_rating_and_price(cat, item["sitelinks"], idx, total)
            pos = item["position"]
            out.append(
                {
                    "id": f"wd-{item['wikidata_id']}",
                    "name": item["name_en"],
                    "nameAr": item["name_ar"],
                    "number": SLOT_JERSEY_DEFAULT.get(pos, 10),
                    "position": pos,
                    "group": item["position_group"],
                    "rating": rating,
                    "basePrice": base_price,
                    "photo": f"{SITE_ORIGIN}/legends/{item['filename']}",
                    "teamName": item["country"],
                }
            )
        return out

    world_pool = to_auction_players(by_cat["world"], "world")
    arab_pool = to_auction_players(by_cat["arab"], "arab")

    ts_content = (
        "// Auto-generated from scripts/legends-pipeline/legends.db (Wikidata + Wikimedia Commons CC/PD)\n"
        "import type { AuctionPlayer } from './auctionTypes';\n\n"
        f"export const WORLD_LEGENDS_POOL: AuctionPlayer[] = {json.dumps(world_pool, ensure_ascii=False, indent=2)};\n\n"
        f"export const ARAB_LEGENDS_POOL: AuctionPlayer[] = {json.dumps(arab_pool, ensure_ascii=False, indent=2)};\n"
    )
    TS_OUT_PATH.write_text(ts_content, encoding="utf-8")

    print(f"Exported World Legends: {len(world_pool)} | Arab Legends: {len(arab_pool)}")
    print(f"Missing/empty images skipped: {len(missing_images)}")
    print(f"Images copied to: {PUBLIC_LEGENDS_DIR} ({len(list(PUBLIC_LEGENDS_DIR.glob('*')))} files)")
    print(f"Generated TS file: {TS_OUT_PATH}")


if __name__ == "__main__":
    main()
