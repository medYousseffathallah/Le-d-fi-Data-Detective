# Architecture & Contrat d'interface — Data Detective (Défi BGH)

> Document de référence figé à l'issue de la Phase 1 (synthèse R1 Produit & données, R2 Architecture & intégration, R3 Validation & restitution). Tous les packages (`packages/engine`, `packages/service`, `packages/web`) implémentent strictement ce contrat.

## 1. Synthèse Phase 1 et décisions d'architecture

- **Constat dépôt** : le dépôt initial ne contient pas l'application du sujet national (*Le Musée des réussites de l'Humanité 2006–2046*). Conformément à l'énoncé BGH, nous livrons :
  1. Un **moteur pur déterministe** (`packages/engine`) isolé des routes, de l'UI, du stockage et des données nationales.
  2. Un **microservice HTTP autonome** (`packages/service`) démarrable seul (`npm run start:service`), exportant également `createService(...)`, avec persistance durable (`sqlite` via `node:sqlite` par défaut en mode WAL, ou repli atomique `json`), gestion d'idempotence et endpoint générique `POST /api/v1/replay/custom`.
  3. Une **application de démonstration explicitement identifiée** (`packages/web`) sur le thème du sujet national 2026 (*Musée des réussites de l'Humanité 2006–2046*) avec proxy `/api/*` + un **widget embarquable** (`data-detective-widget.js`).
  4. Des guides précis (`README.md`, `docs/GUIDE_JURY.md`, `docs/GUIDE_BRANCHEMENT.md`) et 3 captures légendées.
- **Stack retenue** : Node.js `>=22.5.0` ESM natif, **zéro dépendance npm externe** requise à l'exécution (`node:http`, `node:sqlite`, `node:crypto`, `node:test`, `fetch`).
- **Vérification navigateur (R3)** : sur cette machine Windows, Playwright Python utilise `channel="chrome"` (avec repli `"msedge"` ou `executable_path` vers `chromium-1255`) pour éviter le décalage de révision headless shell.

---

## 2. Jeu de démonstration et calculs exacts

- `datasetId` : `"musee-humanite-2006-2046-demo-v1"`
- `label` : `"Jeu de démonstration — Musée des réussites de l'Humanité (2006–2046)"`
- `isDemoDataset` : `true`
- `period` : `"2006–2046"`
- `sourceRevision` : `"demo-v1-2026-12-03"`

### Fiches sources immuables (9 enregistrements)

| `recordId` | `exhibitCode` | `title` | `gallery` | `year` | `beneficiariesM` | `sourceRef` | `importedFrom` |
|---|---|---|---|---:|---:|---|---|
| `REC-001` | `EXH-2012-CRISPR` | Thérapies géniques accessibles (CRISPR) | Santé & Vivant | 2012 | `120` | `archive-oms-2026#sante-01` | `flux-canonique-oms` |
| `REC-002` | `EXH-2020-ARNM` | Plateformes vaccinales à ARNm | Santé & Vivant | 2020 | `850` | `archive-oms-2026#sante-02` | `flux-canonique-oms` |
| `REC-003` | `EXH-2024-SOLAIRE` | Micro-réseaux solaires communautaires | Climat & Énergie | 2024 | `420` | `archive-aie-2026#energie-04` | `flux-canonique-aie` |
| `REC-004` | `EXH-2029-DESSAL` | Dessalement basse énergie par graphène | Climat & Énergie | 2029 | `270` | `archive-onu-eau-2031#eau-09` | `flux-canonique-onu` |
| `REC-005` | `EXH-2034-FUSION` | Premiers réacteurs de fusion décarbonée | Climat & Énergie | 2034 | `150` | `archive-iter-2035#fusion-02` | `flux-canonique-iter` |
| `REC-006` | `EXH-2038-EDU` | Bibliothèque universelle traduite en temps réel | Savoirs & Culture | 2038 | `640` | `archive-unesco-2039#edu-11` | `flux-canonique-unesco` |
| `REC-007` | `EXH-2042-OCEAN` | Restauration des récifs et corridors marins | Biodiversité | 2042 | `100` | `archive-ipbes-2043#ocean-03` | `flux-canonique-ipbes` |
| `REC-008` | `EXH-2020-ARNM` | Plateformes vaccinales à ARNm | Santé & Vivant | 2020 | `850` | `import-partenaire-b#dup-02` | `import-partenaire-b` |
| `REC-009` | `EXH-2036-GEOTHERM` | Stockage géothermique urbain | Climat & Énergie | 2036 | `null` | `archive-ademe-2036#geo-07` | `flux-canonique-ademe` |

### Cas 1 (principal) — `case-dup-arnm`
- `kpiId` : `"kpi-beneficiaries-total"`
- `title` : `"Total des bénéficiaires estimés des réussites exposées"`
- `galleryScope` : `"Toutes les salles (2006–2046)"`
- `ruleType` : `"sum_deduplicate"`
- `anomalyType` : `"duplicate"`
- **Initial** : `120 + 850 + 420 + 270 + 150 + 640 + 100 + 850 = 3400` (`3 400 M`, 8 fiches chiffrées ; `REC-009` sans valeur non additionnée).
- **Anomalie isolée** : `REC-008` duplique `REC-002` sur `(exhibitCode = "EXH-2020-ARNM", year = 2020)`.
- **Estimé corrigé** : `2550` (`2 550 M`, 7 fiches chiffrées sur 8 réussites uniques ; `REC-009` sans valeur non comptée, mentionnée explicitement par transparence).
- **Écart** : `delta = -850`, `deltaPercent = -25`, `percentBase = "initial"` (`-25,0 %` par rapport au résultat initial).

### Cas 2 (secondaire) — `case-missing-geotherm`
- `kpiId` : `"kpi-avg-impact-climat"`
- `title` : `"Impact moyen — Salle Climat & Énergie"`
- `galleryScope` : `"Climat & Énergie"`
- `ruleType` : `"avg_exclude_missing"`
- `anomalyType` : `"missing"`
- **Initial** : moyenne naïve sur les 4 fiches Climat & Énergie (`null` compté `0`) : `(420 + 270 + 150 + 0) / 4 = 210` (`210 M`).
- **Anomalie isolée** : `REC-009` (`EXH-2036-GEOTHERM`, 2036) a `beneficiariesM = null`.
- **Estimé corrigé** : moyenne sur les 3 fiches renseignées : `(420 + 270 + 150) / 3 = 280` (`280 M`).
- **Écart** : `delta = 70`, `deltaPercent = 33.33`, `percentBase = "initial"` (`+33,33 %` par rapport au résultat initial).

---

## 3. Frontière `packages/engine` et `DataSourceAdapter`

- `packages/engine/src/index.js` n'importe **jamais** `museum-demo-adapter.js`. Le jeu démo est exposé séparément dans `packages/engine/package.json` via `"./adapters/museum-demo": "./src/datasets/museum-demo-adapter.js"`.
- Exports de `packages/engine/src/index.js` :
  - `ENGINE_VERSION` (`"1.0.0"`)
  - `canonicalize(value)` : sérialisation JSON canonique déterministe (tri récursif lexicographique de toutes les clés d'objets, normalisation `-0 -> 0`, rejet explicite par erreur de `NaN`, `Infinity`, `-Infinity`, `undefined`, fonctions et symboles).
  - `computeProofHash(payload)` : SHA-256 hexadécimal sur `canonicalize(payload)` (n'inclut aucun horodatage, `requestId` ni `decisionId`).
  - `assertDataSourceAdapter(adapter)` : valide la conformité d'un adaptateur au démarrage (`id`, `version`, `getDatasetMetadata`, `listCases`, `getCaseSnapshot`).
  - `computeProof(caseSnapshot, datasetMeta)` : calcule la preuve initiale, la ventilation par salle, les étapes de calcul et le `proofHash` déterministe sur une copie (`structuredClone`) sans muter les sources.
  - `replayCase(caseSnapshot, datasetMeta, options?)` : isole l'anomalie et recalcule le résultat estimé sur une copie profonde sans jamais muter les sources.
  - `replayCustom({ ruleType, records, config }, options?)` : rejeu générique pour données externes (`"sum_deduplicate"` | `"avg_exclude_missing"` | `"sum_filter_range"`).
- Interface `DataSourceAdapter` (toutes les méthodes sont asynchrones, `getCaseSnapshot` renvoie des données `deepFreeze`) :
  ```js
  {
    id: string,
    version: string,
    getDatasetMetadata(): Promise<{ datasetId, label, isDemoDataset, period, sourceRevision }>,
    listCases(): Promise<CaseDefinition[]>,
    getCaseSnapshot(caseId: string): Promise<{ caseDef, records, sourceRevision } | null>
  }
  ```

---

## 4. Contrat HTTP REST (`packages/service`)

Base par défaut : `http://127.0.0.1:4000` (réponses JSON `application/json; charset=utf-8`).
Le package exporte `createService({ adapter, storage, clock, corsOrigin })` (handler HTTP réutilisable) et un point d'entrée autonome `packages/service/src/server.js`.

### En-têtes CORS & traçabilité
- `Access-Control-Allow-Origin`: valeur de `CORS_ORIGIN` (défaut `*`), avec `Vary: Origin` si origine spécifique
- `Access-Control-Allow-Methods`: `GET, POST, OPTIONS`
- `Access-Control-Allow-Headers`: `Content-Type, Idempotency-Key`
- `Access-Control-Expose-Headers`: `Location, Content-Location, Idempotent-Replayed, X-Request-Id`
- `X-Request-Id`: identifiant unique par requête
- `OPTIONS *` → `204 No Content`

### Format d'erreur normalisé (`4xx` / `5xx`)
```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Le motif est obligatoire et doit contenir entre 5 et 1000 caractères.",
    "details": { "field": "reason" }
  }
}
```
Codes utilisés : `400 INVALID_JSON`, `404 CASE_NOT_FOUND`, `404 ROUTE_NOT_FOUND`, `405 METHOD_NOT_ALLOWED` (avec en-tête `Allow`), `409 IDEMPOTENCY_CONFLICT`, `413 PAYLOAD_TOO_LARGE`, `415 UNSUPPORTED_MEDIA_TYPE`, `422 VALIDATION_ERROR`, `500 INTERNAL_ERROR`.

### Endpoints

1. **`GET /api/v1/health`** → `200 OK`
   ```json
   {
     "status": "ok",
     "service": "data-detective-service",
     "version": "1.0.0",
     "engineVersion": "1.0.0",
     "storageDriver": "sqlite",
     "adapter": { "id": "museum-demo", "version": "1.0.0" },
     "dataset": {
       "datasetId": "musee-humanite-2006-2046-demo-v1",
       "label": "Jeu de démonstration — Musée des réussites de l'Humanité (2006–2046)",
       "isDemoDataset": true,
       "period": "2006–2046",
       "sourceRevision": "demo-v1-2026-12-03"
     },
     "timestamp": "2026-12-03T21:00:00.000Z"
   }
   ```

2. **`GET /api/v1/cases`** → `200 OK`
   Retourne `{ dataset, cases: [CaseSummary] }`. Chaque `CaseSummary` contient :
   - `caseId`, `kpiId`, `title`, `galleryScope`, `unit`, `unitLabel`, `ruleType`, `anomalyType`, `anomalyLabel`
   - `initialValue`, `estimatedCorrectedValue`, `delta`, `deltaPercent`, `percentBase: "initial"`
   - `effectiveValue`, `effectiveStatus: "unreviewed" | "accepted" | "flagged"`
   - `latestDecision`, `decisionCount`, `proofHash`
   Sémantique d'effet :
   - Aucune décision → `effectiveStatus: "unreviewed"`, `effectiveValue: initialValue`.
   - Dernière décision `"accepted"` → `effectiveStatus: "accepted"`, `effectiveValue: estimatedCorrectedValue` (avec `initialValue` conservé dans le résumé et dans l'historique).
   - Dernière décision `"flagged"` → `effectiveStatus: "flagged"`, `effectiveValue: initialValue`.

3. **`GET /api/v1/cases/:caseId/proof`** → `200 OK` (ou `404 CASE_NOT_FOUND`)
   Retourne `{ dataset, case, rule, calculation, sources, proofHash }`.
   `calculation` inclut `initialValue`, `totalSourceRecords`, `contributingRecordsCount`, `distinctRecordsCount`, `nullValueRecordsCount`, `transparencyNote`, `breakdownByGallery`, `steps`.

4. **`POST /api/v1/cases/:caseId/replay`** → `200 OK` (ou `404 CASE_NOT_FOUND`)
   Ne mute jamais les sources. Retourne `{ caseId, replayedAt, sourceDataPreserved: true, rule, anomaly: { type, severity, summary, detectionRule, faultyRecords, affectedReferenceRecords }, comparison: { initialValue, estimatedCorrectedValue, delta, deltaPercent, percentBase: "initial", unit, initialRecordCount, correctedRecordCount, distinctNumericNote, impactExplanation }, reproducibility: { proofHash, sourceRevision, engineVersion } }`.

5. **`POST /api/v1/replay/custom`** → `200 OK` (ou `400` / `415` / `422`)
   Body JSON `{ ruleType, records, config }`. Exécute le moteur pur sur des données externes sans rien écrire en base et retourne `{ sourceDataPreserved: true, rule, anomaly, comparison, reproducibility }`.

6. **`POST /api/v1/cases/:caseId/decisions`** → `201 Created` (nouvelle décision, avec en-tête `Location: /api/v1/decisions/:decisionId`) | `200 OK` (doublon dédupliqué, avec `deduplicated: true` et en-têtes `Idempotent-Replayed: true` + `Content-Location`) | `409 IDEMPOTENCY_CONFLICT` | `422 VALIDATION_ERROR` | `404 CASE_NOT_FOUND`
   - Header optionnel : `Idempotency-Key`
   - Body JSON : `{ decision: "accepted" | "flagged", reason: string (trim 5..1000 chars), actor?: string, idempotencyKey?: string }`
   - Réponse : `{ deduplicated, decision, case: CaseSummary }`
   - Déduplication / idempotence :
     1. Clé explicite (`Idempotency-Key` header ou `body.idempotencyKey`) : même `(caseId, idempotencyKey)` + même `(decision, normalizedReason, normalizedActor)` → `200 OK`, `deduplicated: true`, `Idempotent-Replayed: true` ; même clé avec payload différent → `409 IDEMPOTENCY_CONFLICT`.
     2. Sans clé explicite : si la dernière décision enregistrée pour `caseId` a le même `(decision, normalizedReason, normalizedActor)` → `200 OK`, `deduplicated: true`, `Idempotent-Replayed: true` (évite tout doublon dans l'historique).

7. **`GET /api/v1/cases/:caseId/decisions`** → `200 OK` (ou `404 CASE_NOT_FOUND`)
   Retourne `{ caseId, total, latestDecision, decisions }` trié du plus récent au plus ancien.

8. **`GET /api/v1/decisions`** → `200 OK`
   Filtre optionnel `?caseId=...`. Retourne `{ total, decisions }` trié du plus récent au plus ancien.

9. **`GET /api/v1/decisions/:decisionId`** → `200 OK` (ou `404 DECISION_NOT_FOUND`)
   Retourne `{ decision }`.

10. **`GET /api/v1/openapi.json`** → `200 OK`
   Spécification OpenAPI 3.1 complète couvrant toutes les routes du routeur.

---

## 5. Configuration du service autonome (`packages/service/src/config.js`)

| Variable | Défaut | Description |
|---|---|---|
| `PORT` | `4000` | Port d'écoute HTTP du microservice |
| `HOST` | `127.0.0.1` | Adresse d'écoute |
| `STORAGE_DRIVER` | `sqlite` | Pilote de persistance (`sqlite` via `node:sqlite` en WAL + `busy_timeout=2000`, ou `json` atomique) |
| `DATA_PATH` | `./data/decisions.sqlite` (ou `./data/decisions.json` si `json`) | Chemin du fichier de stockage |
| `CORS_ORIGIN` | `*` | Origine(s) CORS autorisée(s) |
| `ADAPTER_MODULE` | *(vide → adaptateur démo Musée)* | Chemin ou spécificateur ESM d'un `DataSourceAdapter` externe (résolu via `pathToFileURL` sous Windows si chemin absolu/relatif) |
