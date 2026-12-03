#!/usr/bin/env python3
"""
Vérification E2E complète du défi BGH « Data Detective » + génération des 3 captures légendées :
  1. Vérification autonome du microservice seul (health, proof, replay/custom).
  2. Parcours complet dans Chromium via Playwright :
     - Capture 1 : résultat initial affiché dans l'app Musée (3 400 M) + accès contrôle.
     - Rejeu non destructif de REC-008 -> 2 550 M (-850 M, -25,0 %), sources préservées.
     - Capture 2 : tiroir Data Detective montrant preuve, anomalie REC-008 et comparaison.
     - Décision `accepted` + motif, déduplication sans doublon à la resoumission.
     - Second cas `case-missing-geotherm` (210 M -> 280 M) : décision `flagged` + motif.
     - Rechargement navigateur + redémarrage complet du microservice sur le même SQLite + rechargement.
     - Capture 3 : décisions et motifs persistés après rechargement et redémarrage serveur.
  3. Vérification du widget embarquable `/widget/`.
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
SCREENSHOTS_DIR = ROOT / "docs" / "screenshots"
SERVICE_PORT = 4190
WEB_PORT = 3190
SERVICE_URL = f"http://127.0.0.1:{SERVICE_PORT}"
WEB_URL = f"http://127.0.0.1:{WEB_PORT}"

PRIMARY_REASON = (
    "Doublon EXH-2020-ARNM confirmé entre archive-oms-2026 et import-partenaire-b : "
    "correction à 2 550 M validée."
)
CLIMATE_REASON = (
    "Valeur manquante sur EXH-2036-GEOTHERM à confirmer auprès de l'ADEME "
    "avant modification de la moyenne."
)


def http_json(url: str, method: str = "GET", body: dict | None = None) -> tuple[int, dict]:
    data = None if body is None else json.dumps(body).encode("utf-8")
    headers = {"Accept": "application/json"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=5) as resp:
        return resp.status, json.loads(resp.read().decode("utf-8"))


def wait_ready(url: str, timeout_s: float = 12.0) -> None:
    deadline = time.monotonic() + timeout_s
    last_err: Exception | None = None
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=1.5) as resp:
                if 200 <= resp.status < 400:
                    return
        except Exception as exc:  # noqa: BLE001
            last_err = exc
            time.sleep(0.15)
    raise RuntimeError(f"Service non joignable sur {url} : {last_err}")


def start_service(data_path: Path) -> subprocess.Popen[str]:
    env = {
        **os.environ,
        "HOST": "127.0.0.1",
        "PORT": str(SERVICE_PORT),
        "STORAGE_DRIVER": "sqlite",
        "DATA_PATH": str(data_path),
    }
    proc = subprocess.Popen(
        [
            "node",
            "--no-warnings=ExperimentalWarning",
            str(ROOT / "packages" / "service" / "src" / "server.js"),
        ],
        cwd=str(ROOT),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    wait_ready(f"{SERVICE_URL}/api/v1/health")
    return proc


def start_web() -> subprocess.Popen[str]:
    env = {
        **os.environ,
        "APP_HOST": "127.0.0.1",
        "APP_PORT": str(WEB_PORT),
        "SERVICE_URL": SERVICE_URL,
    }
    proc = subprocess.Popen(
        ["node", str(ROOT / "packages" / "web" / "server.js")],
        cwd=str(ROOT),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    wait_ready(f"{WEB_URL}/")
    return proc


def stop_proc(proc: subprocess.Popen[str] | None) -> None:
    if proc is None or proc.poll() is not None:
        return
    proc.terminate()
    try:
        proc.wait(timeout=4)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait(timeout=4)


def load_caption_font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    candidates = [
        Path(r"C:\Windows\Fonts\segoeui.ttf"),
        Path(r"C:\Windows\Fonts\arial.ttf"),
        Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"),
    ]
    for path in candidates:
        if path.exists():
            return ImageFont.truetype(str(path), size=size)
    return ImageFont.load_default()


def load_caption_bold_font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    candidates = [
        Path(r"C:\Windows\Fonts\segoeuib.ttf"),
        Path(r"C:\Windows\Fonts\arialbd.ttf"),
        Path("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"),
    ]
    for path in candidates:
        if path.exists():
            return ImageFont.truetype(str(path), size=size)
    return load_caption_font(size)


def add_caption_footer(image_path: Path, figure_label: str, caption_text: str) -> None:
    with Image.open(image_path) as img:
        base = img.convert("RGB")
        width, height = base.size

        pad_x = 28
        pad_y = 14
        font_title = load_caption_bold_font(16)
        font_body = load_caption_font(15)

        probe = ImageDraw.Draw(base)
        title_box = probe.textbbox((0, 0), figure_label, font=font_title)
        title_w = title_box[2] - title_box[0]

        max_line_w = width - 2 * pad_x
        words = caption_text.split()
        lines: list[str] = []
        current = ""
        for w in words:
            candidate = w if not current else f"{current} {w}"
            bbox = probe.textbbox((0, 0), candidate, font=font_body)
            if bbox[2] - bbox[0] <= max_line_w:
                current = candidate
            else:
                if current:
                    lines.append(current)
                current = w
        if current:
            lines.append(current)

        line_h = 22
        footer_h = pad_y * 2 + 24 + len(lines) * line_h
        out = Image.new("RGB", (width, height + footer_h), (18, 24, 38))
        out.paste(base, (0, 0))

        draw = ImageDraw.Draw(out)
        draw.line([(0, height), (width, height)], fill=(29, 78, 216), width=3)
        draw.text((pad_x, height + pad_y), figure_label, font=font_title, fill=(255, 255, 255))
        meta = f"Application locale {WEB_URL} · microservice autonome (SQLite)"
        meta_box = draw.textbbox((0, 0), meta, font=font_body)
        if width - pad_x - (meta_box[2] - meta_box[0]) > pad_x + title_w + 24:
            draw.text(
                (width - pad_x - (meta_box[2] - meta_box[0]), height + pad_y + 1),
                meta,
                font=font_body,
                fill=(148, 163, 184),
            )
        y = height + pad_y + 24
        for line in lines:
            draw.text((pad_x, y), line, font=font_body, fill=(226, 232, 240))
            y += line_h

        out.save(image_path, format="PNG")


def launch_browser(pw):
    for channel in ("chrome", "msedge"):
        try:
            return pw.chromium.launch(channel=channel, headless=True)
        except Exception:  # noqa: BLE001
            continue
    return pw.chromium.launch(headless=True)


def verify_autonomous_microservice() -> None:
    status, health = http_json(f"{SERVICE_URL}/api/v1/health")
    assert status == 200 and health["status"] == "ok"
    assert health["storageDriver"] == "sqlite"
    assert health["dataset"]["isDemoDataset"] is True

    status, proof = http_json(f"{SERVICE_URL}/api/v1/cases/case-dup-arnm/proof")
    assert status == 200
    assert proof["calculation"]["initialValue"] == 3400
    assert len(proof["sources"]) == 9
    assert len(proof["proofHash"]) == 64

    status, custom = http_json(
        f"{SERVICE_URL}/api/v1/replay/custom",
        method="POST",
        body={
            "ruleType": "sum_filter_range",
            "records": [
                {"recordId": "EXT-1", "title": "A", "gallery": "G1", "year": 2020, "beneficiariesM": 100},
                {"recordId": "EXT-2", "title": "B", "gallery": "G1", "year": 2055, "beneficiariesM": 50},
            ],
            "config": {"minYear": 2006, "maxYear": 2046, "unit": "M"},
        },
    )
    assert status == 200
    assert custom["sourceDataPreserved"] is True
    assert custom["comparison"]["initialValue"] == 150
    assert custom["comparison"]["estimatedCorrectedValue"] == 100
    assert custom["comparison"]["delta"] == -50

    _, all_decisions = http_json(f"{SERVICE_URL}/api/v1/decisions")
    assert all_decisions["total"] == 0, "replay/custom ne doit rien persister"
    print("[verify:e2e] OK — microservice autonome vérifié (health, proof, replay/custom sans écriture).")


def main() -> int:
    SCREENSHOTS_DIR.mkdir(parents=True, exist_ok=True)
    tmp_dir = Path(tempfile.mkdtemp(prefix="dd-e2e-"))
    data_path = tmp_dir / "decisions.sqlite"

    service_proc: subprocess.Popen[str] | None = None
    web_proc: subprocess.Popen[str] | None = None

    try:
        service_proc = start_service(data_path)
        web_proc = start_web()
        verify_autonomous_microservice()

        with sync_playwright() as pw:
            browser = launch_browser(pw)
            context = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=1)
            page = context.new_page()

            console_errors: list[str] = []
            page_errors: list[str] = []
            page.on("console", lambda msg: console_errors.append(msg.text) if msg.type == "error" else None)
            page.on("pageerror", lambda err: page_errors.append(str(err)))

            # 1. Accueil du Musée avant décision
            page.goto(WEB_URL, wait_until="networkidle")
            page.wait_for_function(
                "() => document.querySelector('[data-testid=\"kpi-primary-value\"]')?.textContent?.includes('3 400')"
            )
            assert "Jeu de démonstration" in page.locator('[data-testid="demo-banner"]').inner_text()
            assert "3 400 M" in page.locator('[data-testid="kpi-primary-value"]').inner_text()
            assert "210 M" in page.locator('[data-testid="kpi-climate-value"]').inner_text()
            assert "connecté" in page.locator('[data-testid="service-status-label"]').inner_text()

            cap1 = SCREENSHOTS_DIR / "01-resultat-musee.png"
            page.screenshot(path=str(cap1), full_page=False)
            add_caption_footer(
                cap1,
                "Figure 1 — Résultat initial affiché dans l'application Musée (2006–2046, jeu de démonstration)",
                "L'indicateur principal affiche 3 400 M de bénéficiaires et donne un accès direct à « Vérifier la fiabilité de ce résultat ».",
            )

            # 2. Ouverture Data Detective sur le cas principal + preuve + rejeu
            page.locator('[data-testid="open-detective-primary"]').click()
            page.locator('[data-testid="detective-panel"]').wait_for(state="visible")
            page.locator('[data-testid="proof-sources-table"]').wait_for(state="visible")
            assert page.locator('[data-testid^="source-row-"]').count() == 9
            assert len(page.locator('[data-testid="proof-hash-value"]').inner_text().strip()) == 64

            page.locator('[data-testid="btn-replay"]').click()
            page.locator('[data-testid="replay-comparison"]').wait_for(state="visible")
            assert "Données sources préservées" in page.locator('[data-testid="source-preserved-badge"]').inner_text()
            page.locator('[data-testid="faulty-record-REC-008"]').wait_for(state="visible")
            assert "3 400 M" in page.locator('[data-testid="comparison-initial"]').inner_text()
            assert "2 550 M" in page.locator('[data-testid="comparison-corrected"]').inner_text()
            delta_text = page.locator('[data-testid="comparison-delta"]').inner_text()
            assert "-850 M" in delta_text and "-25" in delta_text

            # Cadrer le badge "Données sources préservées", l'anomalie REC-008 et la comparaison Initial/Estimé ensemble
            page.evaluate(
                """() => {
                    const body = document.querySelector('.detective-drawer__body');
                    const badge = document.querySelector('[data-testid="source-preserved-badge"]');
                    if (body && badge) {
                        const bodyTop = body.getBoundingClientRect().top;
                        const badgeTop = badge.getBoundingClientRect().top;
                        body.scrollTop += (badgeTop - bodyTop - 16);
                    }
                }"""
            )
            page.wait_for_timeout(250)
            cap2 = SCREENSHOTS_DIR / "02-anomalie-rejeu.png"
            page.screenshot(path=str(cap2), full_page=False)
            add_caption_footer(
                cap2,
                "Figure 2 — Rejeu de l'anomalie REC-008 (doublon EXH-2020-ARNM) dans le panneau Data Detective",
                "Les données sources restent intactes ; le doublon REC-008 est isolé et l'estimation corrigée passe de 3 400 M à 2 550 M (-850 M, -25,0 %).",
            )

            # 3. Décision accepted sur case-dup-arnm + test déduplication sans doublon
            page.locator('[data-testid="radio-decision-accepted"]').check()
            page.locator('[data-testid="input-reason"]').fill(PRIMARY_REASON)
            page.locator('[data-testid="btn-submit-decision"]').click()

            page.wait_for_function(
                "() => document.querySelector('[data-testid=\"kpi-primary-value\"]')?.textContent?.includes('2 550')"
            )
            assert "Correction validée" in page.locator('[data-testid="kpi-primary-status"]').inner_text()
            assert "3 400 M" in page.locator('[data-testid="kpi-primary-audit-proof"]').inner_text()
            assert PRIMARY_REASON in page.locator('[data-testid="kpi-primary-audit-reason"]').inner_text()
            assert "Doublon écarté" in page.locator('[data-testid="record-REC-008-control-badge"]').inner_text()
            assert page.locator('[data-testid="case-decision-entry"]').count() == 1

            # Resoumission identique : doit dédupliquer sans ajouter d'entrée
            page.locator('[data-testid="btn-submit-decision"]').click()
            page.wait_for_function(
                "() => document.querySelector('[data-testid=\"decision-message\"]')?.textContent?.includes('aucun doublon')"
            )
            assert page.locator('[data-testid="case-decision-entry"]').count() == 1

            # 4. Second cas séparé : case-missing-geotherm -> décision flagged
            page.locator('[data-testid="close-detective"]').click()
            page.locator('[data-testid="detective-panel"]').wait_for(state="hidden")
            page.locator('[data-testid="open-detective-climate"]').click()
            page.locator('[data-testid="detective-panel"]').wait_for(state="visible")
            page.locator('[data-testid="btn-replay"]').click()
            page.locator('[data-testid="replay-comparison"]').wait_for(state="visible")
            assert "210 M" in page.locator('[data-testid="comparison-initial"]').inner_text()
            assert "280 M" in page.locator('[data-testid="comparison-corrected"]').inner_text()
            page.locator('[data-testid="faulty-record-REC-009"]').wait_for(state="visible")

            page.locator('[data-testid="radio-decision-flagged"]').check()
            page.locator('[data-testid="input-reason"]').fill(CLIMATE_REASON)
            page.locator('[data-testid="btn-submit-decision"]').click()
            page.wait_for_function(
                "() => document.querySelector('[data-testid=\"kpi-climate-status\"]')?.textContent?.includes('vérifier')"
            )
            assert "210 M" in page.locator('[data-testid="kpi-climate-value"]').inner_text()
            assert CLIMATE_REASON in page.locator('[data-testid="kpi-climate-audit-reason"]').inner_text()
            page.locator('[data-testid="close-detective"]').click()
            page.locator('[data-testid="detective-panel"]').wait_for(state="hidden")

            # 5. Rechargement navigateur F5
            page.reload(wait_until="networkidle")
            page.wait_for_function(
                "() => document.querySelector('[data-testid=\"kpi-primary-value\"]')?.textContent?.includes('2 550')"
            )
            assert PRIMARY_REASON in page.locator('[data-testid="kpi-primary-audit-reason"]').inner_text()
            assert CLIMATE_REASON in page.locator('[data-testid="kpi-climate-audit-reason"]').inner_text()

            # 6. Redémarrage réel du microservice sur le MÊME SQLite + second rechargement navigateur
            stop_proc(service_proc)
            service_proc = start_service(data_path)
            page.reload(wait_until="networkidle")
            page.wait_for_function(
                "() => document.querySelector('[data-testid=\"kpi-primary-value\"]')?.textContent?.includes('2 550')"
            )
            assert "Correction validée" in page.locator('[data-testid="kpi-primary-status"]').inner_text()
            assert "3 400 M" in page.locator('[data-testid="kpi-primary-audit-proof"]').inner_text()
            assert PRIMARY_REASON in page.locator('[data-testid="kpi-primary-audit-reason"]').inner_text()
            assert "210 M" in page.locator('[data-testid="kpi-climate-value"]').inner_text()
            assert "Anomalie à vérifier" in page.locator('[data-testid="kpi-climate-status"]').inner_text()
            assert CLIMATE_REASON in page.locator('[data-testid="kpi-climate-audit-reason"]').inner_text()
            assert page.locator('[data-testid="audit-entry"]').count() == 2

            # Capture 3 en haut de page pour montrer l'en-tête connecté et les 2 cartes KPI persistées après rechargement et redémarrage
            page.evaluate("window.scrollTo(0, 0)")
            page.wait_for_timeout(250)
            cap3 = SCREENSHOTS_DIR / "03-decision-persistee.png"
            page.screenshot(path=str(cap3), full_page=False)
            add_caption_footer(
                cap3,
                "Figure 3 — Décisions et motifs persistés après rechargement et redémarrage du microservice",
                "Cas principal validé à 2 550 M (preuve initiale 3 400 M et motif conservés) ; cas Climat laissé à vérifier à 210 M avec son motif.",
            )

            # 7. Vérification A -> B -> A (retour arrière avec le même motif dans l'UI)
            page.locator('[data-testid="open-detective-climate"]').click()
            page.locator('[data-testid="detective-panel"]').wait_for(state="visible")
            page.locator('[data-testid="radio-decision-accepted"]').check()
            page.locator('[data-testid="input-reason"]').fill("Validation provisoire pour essai A-B-A.")
            page.locator('[data-testid="btn-submit-decision"]').click()
            page.wait_for_function(
                "() => document.querySelector('[data-testid=\"kpi-climate-value\"]')?.textContent?.includes('280')"
            )
            page.locator('[data-testid="radio-decision-flagged"]').check()
            page.locator('[data-testid="input-reason"]').fill(CLIMATE_REASON)
            page.locator('[data-testid="btn-submit-decision"]').click()
            page.wait_for_function(
                "() => document.querySelector('[data-testid=\"kpi-climate-value\"]')?.textContent?.includes('210')"
            )
            assert page.locator('[data-testid="case-decision-entry"]').count() == 3

            # 8. Vérification rapide de la page widget embarquable
            page.goto(f"{WEB_URL}/widget/", wait_until="networkidle")
            page.wait_for_timeout(400)

            assert not console_errors, f"Erreurs console détectées : {console_errors}"
            assert not page_errors, f"Erreurs JS non interceptées : {page_errors}"

            browser.close()

        print("[verify:e2e] OK — parcours E2E complet, persistance F5 + redémarrage, 0 erreur console, 3 captures générées.")
        return 0
    finally:
        stop_proc(web_proc)
        stop_proc(service_proc)
        shutil.rmtree(tmp_dir, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
