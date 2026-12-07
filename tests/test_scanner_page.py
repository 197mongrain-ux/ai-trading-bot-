"""Static checks for the Setup Scanner page and sample feed."""

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCANNER = ROOT / "docs" / "scanner"


def _sample():
    return json.loads((SCANNER / "sample.json").read_text())


def _items(data):
    rows = []
    for block in data["symbols"].values():
        rows.extend(block.get("forming") or [])
    rows.extend(data.get("calls") or [])
    return rows


def test_sample_feed_shape():
    data = _sample()
    assert data["version"] == 1
    assert "T" in data["updated_at"]
    for coin in ("BTC", "ETH", "SOL"):
        assert "price" in data["symbols"][coin]
        assert "trend" in data["symbols"][coin]
    checks = []
    for item in _items(data):
        checks.extend(item.get("checks") or [])
    assert any(item.get("pass") is True for item in checks)
    assert any(item.get("pass") is False for item in checks)
    assert any(item.get("pass") is None for item in checks)
    assert any(item.get("group") for item in checks)
    assert any(item.get("detail") for item in checks)
    assert "tier_stats" in data and {"A", "B", "C"} <= set(data["tier_stats"])
    assert {row["result"] for row in data["graded"]} >= {"win", "loss", "no_fill", "open"}


def test_sample_has_two_or_three_candidates():
    data = _sample()
    forming = [
        item
        for block in data["symbols"].values()
        for item in (block.get("forming") or [])
    ]
    nonfinal = []
    for call in data["calls"]:
        status = str(call.get("status") or "").upper()
        if status.startswith(("READY", "WAIT", "WATCH", "FORMING")) or status in {"PENDING", "CANDIDATE"}:
            nonfinal.append(call)
    candidates = forming + [call for call in nonfinal if call.get("id") not in {item.get("id") for item in forming}]
    assert 2 <= len(candidates) <= 3
    statuses = [str(item["status"]).upper() for item in candidates]
    assert any(s.startswith("READY") for s in statuses)
    assert any(s.startswith("WAIT") for s in statuses)
    assert any(s.startswith("WATCH") for s in statuses)


def test_sample_r_matches_prices():
    for item in _items(_sample()):
        entry, stop, tp, r = item.get("entry"), item.get("stop"), item.get("tp"), item.get("r")
        if None in (entry, stop, tp, r):
            continue
        risk = abs(entry - stop)
        assert risk > 0
        assert abs(abs(tp - entry) / risk - r) < 0.15


def test_pages_wiring():
    app = (SCANNER / "app.js").read_text().splitlines()
    assert app[0] == 'const DATA_URL = "./live.json";'
    html = (SCANNER / "index.html").read_text()
    assert "apple-mobile-web-app-capable" in html
    assert "viewport-fit=cover" in html
    assert 'href="manifest.json"' in html
    assert 'src="sw.js"' in html or "sw.js" in (SCANNER / "app.js").read_text()
    sw = (SCANNER / "sw.js").read_text()
    assert "network-first" in sw or "fetch(req)" in sw
    assert ".json" in sw
    manifest = json.loads((SCANNER / "manifest.json").read_text())
    assert manifest["name"] == "Setup Scanner"
    assert manifest["display"] == "standalone"
    assert manifest["start_url"] == "./index.html"
    sizes = {icon["sizes"] for icon in manifest["icons"]}
    assert "192x192" in sizes and "512x512" in sizes
    hub = (ROOT / "docs" / "index.html").read_text()
    assert 'href="scanner/"' in hub
    readme = (ROOT / "README.md").read_text()
    assert "docs/scanner/live.json" in readme
    assert "sample.json" in readme
    assert "7/10 met" in readme


def test_no_secrets_in_scanner():
    for path in SCANNER.rglob("*"):
        if path.suffix.lower() not in {".js", ".json", ".html", ".css", ".md"}:
            continue
        text = path.read_text(errors="ignore")
        lowered = text.lower()
        assert "private_key" not in lowered
        assert "api_key" not in lowered
        assert "secret" not in lowered or "no secrets" in lowered or "no secret" in lowered
