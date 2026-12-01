#!/usr/bin/env python3
"""Prix médians DVF des T2 autour de chaque gare → crates/geo/src/dvf_stats.rs (fichier généré).

Source : « Demandes de valeurs foncières géolocalisées » (Etalab / DGFiP),
https://files.data.gouv.fr/geo-dvf/latest/csv/<année>/departements/<dép>.csv.gz

Méthode (identique pour toutes les gares, reproductible) :
  - mutations « Vente » (ancien) et « Vente en l'état futur d'achèvement » (VEFA, pour le ratio neuf/ancien) ;
  - exactement UN appartement de 2 pièces principales dans la mutation (dépendances admises : cave, parking),
    aucune maison ni local commercial ;
  - surface réelle bâtie 25–70 m², prix 1 500–20 000 €/m² (élimine saisies erronées et ventes en bloc) ;
  - distance à vol d'oiseau ≤ 1 000 m de la gare (≈ 10–12 min à pied), élargie à 1 500 puis 2 000 m
    tant que l'échantillon compte moins de 20 ventes ;
  - médiane, 1er et 3e quartiles du prix au m² des ventes anciennes ; nombre de ventes sur la période.

Usage :
  python3 scripts/dvf/station_medians.py --cache ~/.cache/maxence-immo-dvf
Les fichiers départementaux sont téléchargés une fois dans le cache (≈ 15 Mo).
Uniquement la bibliothèque standard.
"""

from __future__ import annotations

import argparse
import csv
import gzip
import math
import re
import statistics
import sys
import urllib.request
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_STATIONS = ROOT / "crates/geo/src/stations.rs"
DEFAULT_OUT = ROOT / "crates/geo/src/dvf_stats.rs"
DVF_URL = "https://files.data.gouv.fr/geo-dvf/latest/csv/{year}/departements/{dep}.csv.gz"

YEARS = ("2024", "2025")
DEPARTMENTS = ("75", "77", "91", "93", "94")
RADII_M = (1000, 1500, 2000)
MIN_SALES = 20
MIN_SALES_ABSOLUTE = 5
SURFACE_RANGE = (25.0, 70.0)
PRICE_M2_RANGE = (1500.0, 20000.0)
ANCIEN = "Vente"
VEFA = "Vente en l'état futur d'achèvement"


def download(cache: Path) -> list[Path]:
    cache.mkdir(parents=True, exist_ok=True)
    files = []
    for year in YEARS:
        for dep in DEPARTMENTS:
            target = cache / f"{dep}_{year}.csv.gz"
            if not target.exists() or target.stat().st_size == 0:
                url = DVF_URL.format(year=year, dep=dep)
                print(f"Téléchargement {url}", file=sys.stderr)
                tmp = target.with_suffix(".part")
                with urllib.request.urlopen(url, timeout=300) as resp, open(tmp, "wb") as out:
                    out.write(resp.read())
                tmp.replace(target)
            files.append(target)
    return files


def parse_stations(path: Path) -> list[tuple[str, float, float]]:
    src = path.read_text(encoding="utf-8")
    body = src.split("let raw = vec![", 1)[1].split("];", 1)[0]
    stations = [
        (m[1], float(m[2]), float(m[3]))
        for m in re.finditer(r'id: "([^"]+)",.*?lat: ([\d.]+),\s*lon: ([\d.]+),', body, re.S)
    ]
    ids = [s[0] for s in stations]
    if len(ids) != len(set(ids)):
        raise SystemExit("Identifiants de gare en double dans stations.rs")
    return stations


def load_sales(files: list[Path]) -> list[tuple[float, float, float, bool]]:
    mutations: dict[str, list[dict]] = defaultdict(list)
    for f in files:
        with gzip.open(f, "rt", encoding="utf-8", newline="") as fh:
            for row in csv.DictReader(fh):
                if row["nature_mutation"] in (ANCIEN, VEFA):
                    mutations[row["id_mutation"]].append(row)
    sales = []
    for rows in mutations.values():
        apartments = [r for r in rows if r["type_local"] == "Appartement"]
        if len(apartments) != 1:
            continue
        if any(r["type_local"] in ("Maison", "Local industriel. commercial ou assimilé") for r in rows):
            continue
        apt = apartments[0]
        if apt["nombre_pieces_principales"] != "2":
            continue
        try:
            price = float(apt["valeur_fonciere"])
            surface = float(apt["surface_reelle_bati"])
            lat = float(apt["latitude"])
            lon = float(apt["longitude"])
        except ValueError:
            continue
        if not SURFACE_RANGE[0] <= surface <= SURFACE_RANGE[1]:
            continue
        price_m2 = price / surface
        if not PRICE_M2_RANGE[0] <= price_m2 <= PRICE_M2_RANGE[1]:
            continue
        sales.append((lat, lon, price_m2, apt["nature_mutation"] == ANCIEN))
    return sales


def haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * 6_371_000 * math.asin(math.sqrt(min(1.0, h)))


def station_stats(lat: float, lon: float, sales):
    box = [s for s in sales if abs(s[0] - lat) < 0.025 and abs(s[1] - lon) < 0.04]
    chosen = None
    for radius in RADII_M:
        near = [s for s in box if haversine_m(lat, lon, s[0], s[1]) <= radius]
        ancien = sorted(s[2] for s in near if s[3])
        vefa = [s[2] for s in near if not s[3]]
        chosen = (radius, ancien, vefa)
        if len(ancien) >= MIN_SALES:
            break
    radius, ancien, vefa = chosen
    if len(ancien) < MIN_SALES_ABSOLUTE:
        return None
    q1, _, q3 = statistics.quantiles(ancien, n=4)
    return {
        "radius_m": radius,
        "sales": len(ancien),
        "median_m2": round(statistics.median(ancien)),
        "q1_m2": round(q1),
        "q3_m2": round(q3),
        "vefa_median_m2": round(statistics.median(vefa)) if len(vefa) >= 5 else None,
    }


def render(stations, stats, ratio_all: float, ratio_market: float, n_ratio: int) -> str:
    lines = [
        "//! FICHIER GÉNÉRÉ par `scripts/dvf/station_medians.py` — ne pas modifier à la main.",
        "//!",
        "//! Source : DVF géolocalisées (Etalab / DGFiP), mutations du 2024-01-01 au 2025-12-31.",
        "//! Ventes d'un seul appartement de 2 pièces (dépendances admises), 25–70 m², 1 500–20 000 €/m²,",
        "//! à vol d'oiseau de la gare : 1 000 m, élargi à 1 500 puis 2 000 m si moins de 20 ventes anciennes.",
        "",
        "/// Statistiques DVF des ventes de T2 anciens autour d'une gare.",
        "#[derive(Debug, Clone, Copy, PartialEq, Eq)]",
        "pub struct DvfStationStats {",
        "    pub median_m2: u32,",
        "    pub q1_m2: u32,",
        "    pub q3_m2: u32,",
        "    /// Nombre de ventes de T2 anciens sur 2024-2025 dans le rayon.",
        "    pub sales: u32,",
        "    pub radius_m: u32,",
        "}",
        "",
        "/// Période couverte, pour l'affichage.",
        'pub const DVF_PERIOD_LABEL: &str = "DVF 2024-2025";',
        "",
        f"/// Médiane, sur les {n_ratio} gares ayant au moins 5 ventes VEFA, du ratio prix VEFA / prix ancien (T2).",
        "/// Inclut les ventes en accession sociale (BRS, PSLA) et les parkings vendus avec le logement.",
        f"pub const DVF_VEFA_OVER_ANCIEN_RATIO: f64 = {ratio_all:.3f};",
        "",
        "/// Même ratio en écartant les gares où le neuf se vend moins cher que l'ancien (signe d'accession sociale).",
        f"pub const DVF_VEFA_OVER_ANCIEN_RATIO_MARKET: f64 = {ratio_market:.3f};",
        "",
        "pub fn dvf_stats_for_station(station_id: &str) -> Option<DvfStationStats> {",
        "    let stats = match station_id {",
    ]
    for sid, _, _ in stations:
        st = stats[sid]
        lines.append(
            f'        "{sid}" => ({st["median_m2"]}, {st["q1_m2"]}, {st["q3_m2"]}, {st["sales"]}, {st["radius_m"]}),'
        )
    lines += [
        "        _ => return None,",
        "    };",
        "    Some(DvfStationStats {",
        "        median_m2: stats.0,",
        "        q1_m2: stats.1,",
        "        q3_m2: stats.2,",
        "        sales: stats.3,",
        "        radius_m: stats.4,",
        "    })",
        "}",
        "",
    ]
    return "\n".join(lines)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--cache", type=Path, default=Path.home() / ".cache/maxence-immo-dvf")
    ap.add_argument("--stations", type=Path, default=DEFAULT_STATIONS)
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT)
    args = ap.parse_args()

    stations = parse_stations(args.stations)
    sales = load_sales(download(args.cache))
    print(f"{len(sales)} ventes de T2 retenues, {len(stations)} gares", file=sys.stderr)

    stats, missing, ratios = {}, [], []
    for sid, lat, lon in stations:
        st = station_stats(lat, lon, sales)
        if st is None:
            missing.append(sid)
            continue
        stats[sid] = st
        if st["vefa_median_m2"]:
            ratios.append(st["vefa_median_m2"] / st["median_m2"])
        flag = "" if st["radius_m"] == 1000 else f"  (rayon élargi à {st['radius_m']} m)"
        print(f"{sid:34s} {st['median_m2']:>6} €/m²  Q1 {st['q1_m2']:>6}  Q3 {st['q3_m2']:>6}  n={st['sales']:>4}{flag}", file=sys.stderr)
    if missing:
        raise SystemExit(f"Moins de {MIN_SALES_ABSOLUTE} ventes même à 2 km pour : {', '.join(missing)}")

    market = [r for r in ratios if r >= 1.0]
    ratio_all, ratio_market = statistics.median(ratios), statistics.median(market)
    print(f"Ratio VEFA/ancien : médiane {ratio_all:.3f} ({len(ratios)} gares), hors accession sociale {ratio_market:.3f}", file=sys.stderr)
    args.out.write_text(render(stations, stats, ratio_all, ratio_market, len(ratios)), encoding="utf-8")
    print(f"Écrit : {args.out}", file=sys.stderr)


if __name__ == "__main__":
    main()
