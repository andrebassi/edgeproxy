"""Gera a malha de pontos de terra do mapa da página inicial.

Python por ser conversão de dado de uma tacada, só com a biblioteca padrão. Entrada: GeoJSON `ne_110m_land` do
Natural Earth (domínio público). Saída: JSON com trechos contínuos de terra por linha, bem menor que o contorno.

Uso: python3 generate_land_dots.py ne_110m_land.geojson ../src/components/RoutingMap/landDots.json
"""

import json
import sys

# A janela tem de ser a mesma de `project()` em routing.ts, senão os servidores saem do lugar.
LON_MIN, LON_MAX = -170.0, 190.0
LAT_MAX, LAT_MIN = 76.0, -56.0
COLUMNS = 160
ROWS = 72


def load_rings(path):
    """Lê os contornos; furos (mar Cáspio) entram juntos, e a regra par-ímpar os desconta."""
    with open(path, encoding="utf-8") as source:
        features = json.load(source)["features"]
    rings = []
    for feature in features:
        geometry = feature["geometry"]
        polygons = geometry["coordinates"] if geometry["type"] == "MultiPolygon" else [geometry["coordinates"]]
        for polygon in polygons:
            rings.extend(polygon)
    return rings


def crossings(rings, lat):
    """Longitudes em que o paralelo cruza os contornos, em ordem."""
    found = []
    for ring in rings:
        for (lon_a, lat_a), (lon_b, lat_b) in zip(ring, ring[1:]):
            if (lat_a > lat) != (lat_b > lat):
                found.append(lon_a + (lat - lat_a) * (lon_b - lon_a) / (lat_b - lat_a))
    return sorted(found)


def is_land(cuts, lon):
    """Par-ímpar: número ímpar de cruzamentos a oeste significa terra."""
    return sum(1 for cut in cuts if cut < lon) % 2 == 1


def build_rows(rings):
    """Para cada linha, os trechos [coluna inicial, quantidade] de terra."""
    rows = []
    for row in range(ROWS):
        lat = LAT_MAX - (row + 0.5) * (LAT_MAX - LAT_MIN) / ROWS
        cuts = crossings(rings, lat)
        runs = []
        for column in range(COLUMNS):
            lon = LON_MIN + (column + 0.5) * (LON_MAX - LON_MIN) / COLUMNS
            # A janela passa do antimeridiano para não cortar a Sibéria ao meio.
            if not is_land(cuts, lon - 360 if lon > 180 else lon):
                continue
            if runs and runs[-1][0] + runs[-1][1] == column:
                runs[-1][1] += 1
            else:
                runs.append([column, 1])
        rows.append(runs)
    return rows


def main():
    """Converte e grava o arquivo consumido pelo componente."""
    source, target = sys.argv[1:3]
    rows = build_rows(load_rings(source))
    with open(target, "w", encoding="utf-8") as output:
        json.dump({"columns": COLUMNS, "rows": rows}, output, separators=(",", ":"))
    print(f"{sum(run[1] for row in rows for run in row)} pontos em {target}")


if __name__ == "__main__":
    main()
