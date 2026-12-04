<img src="assets/icon.svg" width="56" height="56" alt="Nuit de l'Info">

# Data Detective — Défi BGH (Nuit de l'Info 2026)

Contrôle de fiabilité des données, rejeu non destructif d'anomalies et traçabilité des décisions pour le sujet national 2026 **« Le Musée des réussites de l'Humanité (2006–2046) »**.

> **Transparence sur l'état du dépôt :** le dépôt initial ne contenait pas le code de l'application nationale de l'équipe. Conformément à la clause du sujet BGH, nous livrons :
> 1. Un **moteur de calcul pur et déterministe** ([packages/engine](packages/engine/src/index.js)), indépendant de toute route, UI ou base de données ;
> 2. Un **microservice HTTP autonome** ([packages/service](packages/service/src/server.js)) démarrable séparément et réutilisable par n'importe quelle application via REST ou adaptateur ;
> 3. Une **application de démonstration explicitement identifiée** ([packages/web](packages/web/server.js)) sur le thème du Musée 2006–2046 et un **widget embarquable** ([data-detective-widget.js](packages/web/public/widget/data-detective-widget.js)) ;
> 4. Une **bibliothèque navigateur pair-à-pair** ([microservice/](microservice)) : présence des visiteurs (« Compteur d'âmes »), contrôle des doublons en local ou via ce service, décision conservée sur l'appareil. Voir [l'idée](docs/IDEE_COMPTEUR_DAMES.md) ;
> 5. Un [guide de branchement](docs/GUIDE_BRANCHEMENT.md) et un [guide jury](docs/GUIDE_JURY.md).

---

## Prérequis

- **Node.js `>= 22.5.0`** (testé sur `v22.22.0`). Aucune dépendance npm externe à installer pour exécuter ou tester le moteur, le microservice et l'application web (`node:http`, `node:sqlite`, `node:crypto`, `node:test`, `fetch` natifs).
- **Optionnel (vérification navigateur E2E + captures uniquement)** : Python 3.11+, `playwright` (avec Chrome ou Edge local) et `Pillow`.

---

## Démarrage rapide

### 1. Lancer l'application de démonstration et le microservice ensemble

```bash
npm run dev
```

- Application Musée : `http://127.0.0.1:3000`
- Microservice autonome : `http://127.0.0.1:4000`
- Démonstration du widget embarquable : `http://127.0.0.1:3000/widget/`

### 2. Lancer le microservice seul (mode autonome)

```bash
npm run start:service
```

Le service écoute sur `http://127.0.0.1:4000`, expose le contrat OpenAPI sur `GET /api/v1/openapi.json` et persiste les décisions dans `./data/decisions.sqlite` (ou `./data/decisions.json` avec `STORAGE_DRIVER=json`).

### 3. Lancer l'application web seule (reliée à un microservice distant ou local)

```bash
npm run start:app
```

---

## Configuration (variables d'environnement)

### Microservice (`packages/service`)

| Variable | Défaut | Description |
|---|---|---|
| `PORT` | `4000` | Port d'écoute HTTP du microservice |
| `HOST` | `127.0.0.1` | Adresse d'écoute |
| `STORAGE_DRIVER` | `sqlite` | Pilote de stockage : `sqlite` (`node:sqlite` en mode WAL) ou `json` (écriture atomique) |
| `DATA_PATH` | `./data/decisions.sqlite` (ou `.json` si `json`) | Chemin du fichier de persistance des décisions |
| `CORS_ORIGIN` | `*` | Origine(s) CORS autorisée(s) (liste séparée par virgules ou `*`) |
| `ADAPTER_MODULE` | *(adaptateur démo Musée)* | Chemin relatif/absolu ou package ESM d'un `DataSourceAdapter` externe |

### Application web (`packages/web`)

| Variable | Défaut | Description |
|---|---|---|
| `APP_PORT` | `3000` | Port d'écoute HTTP de l'application web |
| `APP_HOST` | `127.0.0.1` | Adresse d'écoute |
| `SERVICE_URL` | `http://127.0.0.1:4000` | URL du microservice Data Detective cible pour le proxy `/api/*` |

*(Sous PowerShell : `$env:STORAGE_DRIVER="json"; npm run start:service` — sous bash : `STORAGE_DRIVER=json npm run start:service`.)*

---

## Commandes de test et de vérification

```bash
# Tests unitaires du moteur pur (37 tests)
npm run test:engine

# Tests d'intégration du microservice HTTP, persistance SQLite/JSON, revues et idempotence (49 tests)
npm run test:service

# Suite complète Node.js (86 tests)
npm test

# Vérification E2E complète dans Chromium + redémarrage serveur + génération des 3 captures légendées
npm run verify:e2e
```

---

## Jeu de démonstration (`musee-humanite-2006-2046-demo-v1`)

Toutes les fiches sources sont explicitement identifiées comme **jeu de démonstration fictif** (`isDemoDataset: true`, révision `demo-v1-2026-12-03`) dans [museum-demo-adapter.js](packages/engine/src/datasets/museum-demo-adapter.js). Le rejeu ne mute jamais ces fiches (`deepFreeze` + `structuredClone`).

### Cas 1 (parcours principal jury) — `case-dup-arnm`
- **Indicateur contrôlé (`kpi-beneficiaries-total`)** : *Total des bénéficiaires estimés des réussites exposées (2006–2046)*.
- **Règle initiale** : somme brute des fiches chiffrées (`120 + 850 + 420 + 270 + 150 + 640 + 100 + 850` ; `REC-009` sans valeur non additionnée) = **`3 400 M`** (8 fiches).
- **Anomalie isolée (`duplicate`)** : `REC-008` (`EXH-2020-ARNM`, 2020, `850 M`, source `import-partenaire-b#dup-02`) est un doublon exact de `REC-002` (`archive-oms-2026#sante-02`).
- **Résultat estimé après correction** : déduplication déterministe sur `(exhibitCode, year)` conservant `REC-002` et écartant `REC-008` = **`2 550 M`** (7 fiches chiffrées sur 8 réussites uniques ; `REC-009` sans valeur mentionnée par transparence).
- **Écart** : **`-850 M`** (**`-25,0 %`** par rapport au résultat initial).
- **Effet de l'acceptation (`accepted`)** : l'indicateur passe à **`2 550 M`**, `REC-008` reçoit le badge *« Doublon écarté par contrôle Data Detective »* dans le catalogue, et la preuve initiale **`3 400 M`** reste affichée à côté du motif, de l'auteur et de l'horodatage.

### Cas 2 (second cas séparé) — `case-missing-geotherm`
- **Indicateur contrôlé (`kpi-avg-impact-climat`)** : *Impact moyen — Salle Climat & Énergie*.
- **Règle initiale** : moyenne naïve comptant `REC-009` (`beneficiariesM = null`) comme `0` : `(420 + 270 + 150 + 0) / 4` = **`210 M`**.
- **Anomalie isolée (`missing`)** : `REC-009` (`EXH-2036-GEOTHERM`, 2036) n'a pas de valeur renseignée.
- **Résultat estimé après correction** : moyenne excluant la fiche manquante `(420 + 270 + 150) / 3` = **`280 M`** (**`+70 M`**, **`+33,33 %`** par rapport au résultat initial).

---

## Contrat d'interface du microservice (résumé)

Contrat complet dans [ARCHITECTURE_AND_CONTRACT.md](docs/ARCHITECTURE_AND_CONTRACT.md) et spécification OpenAPI 3.1 dans [openapi.json](packages/service/openapi.json).

| Méthode & Route | Rôle |
|---|---|
| `GET /api/v1/health` | État du service, pilote de stockage actif et métadonnées du jeu de données |
| `GET /api/v1/cases` | Liste des cas contrôlés avec statut effectif et dernière décision |
| `GET /api/v1/cases/:caseId/proof` | Règle de calcul, étapes, ventilation par salle, fiches sources et `proofHash` SHA-256 |
| `POST /api/v1/cases/:caseId/replay` | Rejeu non destructif de l'anomalie + comparaison initial / estimé corrigé |
| `POST /api/v1/replay/custom` | Rejeu déterministe sur des données JSON externes sans écriture en base (`sum_deduplicate`, `avg_exclude_missing`, `sum_filter_range`, `rank_dedupe_votes`) |
| `POST /api/v1/reviews` | Crée ou rejoue une revue persistée avec instantané et `proofHash` (`201` / `200`) pour les 4 règles (`rank_dedupe_votes`, `sum_deduplicate`, `avg_exclude_missing`, `sum_filter_range`) ; une seule règle par `caseId` |
| `GET /api/v1/reviews/:reviewId` | Relit l'instantané d'une revue, revérifie son `proofHash` et renvoie ses décisions |
| `POST /api/v1/reviews/:reviewId/decisions` | Enregistre `accepted` ou `flagged` + `reason` sur une revue donnée (idempotent par `Idempotency-Key` et `proofHash`) |
| `GET /api/v1/cases/:caseId/reviews/latest` | Dernière revue enregistrée pour un cas client (utilisée après `F5`) |
| `POST /api/v1/cases/:caseId/decisions` | Enregistre `accepted` ou `flagged` + `reason` (5–1000 car.), idempotent (`Idempotency-Key` et anti-doublon) |
| `GET /api/v1/cases/:caseId/decisions` | Historique des décisions du cas (adaptateur ou revues client, du plus récent au plus ancien) |
| `GET /api/v1/decisions` | Journal global des décisions (filtres optionnels `?caseId=...` et `?reviewId=...`) |
| `GET /api/v1/decisions/:decisionId` | Lecture d'une décision précise |
| `GET /api/v1/openapi.json` | Spécification OpenAPI 3.1 |

### Exemples de requêtes et réponses (`curl`)

**1. Rejouer l'anomalie d'un cas :**
```bash
curl -s -X POST http://127.0.0.1:4000/api/v1/cases/case-dup-arnm/replay \
  -H "Content-Type: application/json" -d "{}"
```
```json
{
  "caseId": "case-dup-arnm",
  "sourceDataPreserved": true,
  "comparison": {
    "initialValue": 3400,
    "estimatedCorrectedValue": 2550,
    "delta": -850,
    "deltaPercent": -25,
    "percentBase": "initial",
    "unit": "M"
  }
}
```

**2. Enregistrer une décision avec idempotence :**
```bash
curl -s -X POST http://127.0.0.1:4000/api/v1/cases/case-dup-arnm/decisions \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: jury-bgh-001" \
  -d "{\"decision\":\"accepted\",\"reason\":\"Doublon EXH-2020-ARNM confirmé entre archive OMS et import partenaire B.\",\"actor\":\"Jury BGH\"}"
```
- Premier appel : `201 Created` (`"deduplicated": false`, en-tête `Location: /api/v1/decisions/dec_...`).
- Répétition identique : `200 OK` (`"deduplicated": true`, en-tête `Idempotent-Replayed: true`, aucun doublon ajouté).
- Même clé avec contenu différent : `409 Conflict` (`"code": "IDEMPOTENCY_CONFLICT"`).

**3. Rejouer des données externes (autre application) sans modifier le moteur :**
```bash
curl -s -X POST http://127.0.0.1:4000/api/v1/replay/custom \
  -H "Content-Type: application/json" \
  -d "{\"ruleType\":\"sum_filter_range\",\"records\":[{\"recordId\":\"A1\",\"year\":2024,\"beneficiariesM\":100},{\"recordId\":\"A2\",\"year\":2055,\"beneficiariesM\":50}],\"config\":{\"minYear\":2006,\"maxYear\":2046,\"unit\":\"M\"}}"
```

---

## Guides et captures légendées

- **Parcours jury pas-à-pas** : [docs/GUIDE_JURY.md](docs/GUIDE_JURY.md)
- **Guide de branchement dans une autre application** : [docs/GUIDE_BRANCHEMENT.md](docs/GUIDE_BRANCHEMENT.md)
- **Recherche, idées UI & architecture Musée 2046** : [docs/RESEARCH_AND_IDEAS_MUSEE_2046.md](docs/RESEARCH_AND_IDEAS_MUSEE_2046.md)
- **Intégration au projet national Musée 2046** : [docs/INTEGRATION_MUSEE_2046.md](docs/INTEGRATION_MUSEE_2046.md)
- **Idée « Le Compteur d'âmes » (présence pair-à-pair contrôlée par Data Detective)** : [docs/IDEE_COMPTEUR_DAMES.md](docs/IDEE_COMPTEUR_DAMES.md)
- **Architecture & contrat détaillé** : [docs/ARCHITECTURE_AND_CONTRACT.md](docs/ARCHITECTURE_AND_CONTRACT.md)

| Étape | Capture |
|---|---|
| 1. Résultat affiché et accès au contrôle | [01-resultat-musee.png](docs/screenshots/01-resultat-musee.png) |
| 2. Rejeu non destructif et comparaison | [02-anomalie-rejeu.png](docs/screenshots/02-anomalie-rejeu.png) |
| 3. Décisions et motifs persistés après rechargement | [03-decision-persistee.png](docs/screenshots/03-decision-persistee.png) |

---

## Liens réels et actions restantes pour l'intégration nationale

- **Code source GitHub** : https://github.com/medYousseffathallah/Le-d-fi-Data-Detective
- **URL publique de démonstration** : non déployée sur un hébergeur public depuis cet environnement local (tests exécutés localement sur `http://127.0.0.1:3000` et `http://127.0.0.1:4000`).
- **Ce qui reste à effectuer pour l'équipe si l'application nationale réside dans un autre dépôt** :
  1. Connecter la source de données réelle de l'application nationale via un `DataSourceAdapter` (`ADAPTER_MODULE`) ou via `POST /api/v1/replay/custom` (procédure détaillée dans [docs/GUIDE_BRANCHEMENT.md](docs/GUIDE_BRANCHEMENT.md)).
  2. Embarquer `<data-detective-badge>` (ou `DataDetectiveWidget.mount`) sur le résultat réel choisi dans l'interface nationale, en renseignant `SERVICE_URL` et `CORS_ORIGIN`.
  3. Déployer le microservice (`npm run start:service`) et l'application sur une URL publique accessible au jury avec un volume persistant pour `DATA_PATH`.
