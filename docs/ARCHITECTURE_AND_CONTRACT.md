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
  - `replayCustom({ ruleType, records, config }, { caseId?, sourceRevision? })` : rejeu générique pour données externes (`"sum_deduplicate"` | `"avg_exclude_missing"` | `"sum_filter_range"`). Avec `ruleType: "rank_dedupe_votes"`, délègue à `replayRanking` (entrée `{ ruleType, items, records, config? }`). `options.caseId` (chaîne non vide, ou `null`/absent) entre dans le `proofHash` ; par défaut `null`, si bien que toutes les empreintes historiques de `POST /api/v1/replay/custom` restent identiques (`ENGINE_VERSION` inchangé, `"1.0.0"`).
  - `replayRanking({ ruleType: "rank_dedupe_votes", items, records, config? }, { caseId?, sourceRevision? })` : classement de pièces par votes avec déduplication `(peerId, exhibitId)` — voir §3 bis.
- `RULE_TYPES` = `["sum_deduplicate", "avg_exclude_missing", "sum_filter_range", "rank_dedupe_votes"]` ; `ANOMALY_TYPE_BY_RULE.rank_dedupe_votes = "duplicate"`. `rank_dedupe_votes` a son propre contrat d'entrée : il n'est pas utilisable comme `caseDef.ruleType` d'un adaptateur (`422`, `details.field = "caseSnapshot.caseDef.ruleType"`).
- `ENGINE_VERSION` reste `"1.0.0"` : l'ajout de la règle ne modifie aucun `proofHash` des cas existants.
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

### 3 bis. Règle `rank_dedupe_votes` (`packages/engine/src/ranking.js`)

Entrée stricte (toute clé inconnue → `422 VALIDATION_ERROR`, `details.field` précis, ex. `records[2].voteId`) :

| Champ | Contrainte |
|---|---|
| `ruleType` | `"rank_dedupe_votes"` |
| `items` | tableau de 1 à 10 000 objets `{ id, title }` (chaînes non vides, `id` unique, aucun autre champ) |
| `records` | tableau de 0 à 10 000 votes `{ voteId, exhibitId, peerId, at }` (chaînes non vides, `voteId` unique, `at` entier ≥ 0, aucun autre champ) — **vide autorisé** |
| `config` | optionnel, `{ unit?: string }` (défaut `"votes"`) |

`NaN`, `±Infinity`, `undefined` et objets non simples sont rejetés via `canonicalize`.

Algorithme (sur copie `structuredClone`, indépendant de l'ordre d'entrée) :
1. Tri des votes par `at` croissant puis `voteId` (ordre des points de code Unicode ; identique à `<` pour des identifiants ASCII).
2. Votes dont `exhibitId` est absent de `items` → `ignoredRecords` (`issue: "unknown_item"`) ; ils ne comptent ni avant ni après.
3. Déduplication sur `canonicalize([peerId, exhibitId])` (aucune collision de séparateur) : le premier vote est conservé (`affectedReferenceRecords`, `role: "canonical"`), les suivants vont dans `anomaly.faultyRecords` (`issue: "duplicate"`, `duplicateOf`, `excludedValue: 1`).
4. `ranking.before` (tous les votes valides, doublons compris) et `ranking.after` (votes conservés) : une ligne `{ exhibitId, title, count, rank }` par pièce, tri `count DESC` puis `exhibitId ASC`, rang compétition (`1, 1, 3`). `ranking.changed` est vrai si un `count` ou un `rank` diffère.
5. `comparison` : `initialValue` = votes valides, `estimatedCorrectedValue` = votes conservés, `delta`, `deltaPercent` (`null` si 0 vote valide), `percentBase: "initial"`, `unit`, `initialRecordCount`, `correctedRecordCount`, `impactExplanation`.
6. `proofHash = SHA-256(canonicalize({ engineVersion, ruleType, caseId, config, items (triés par id), records (triés), result: { initialValue, estimatedCorrectedValue, faultyRecordIds (triés), before, after } }))` — `before`/`after` réduits à `{ exhibitId, count, rank }`, sans horodatage.

Sortie : `{ sourceDataPreserved, rule, anomaly, ignoredRecords, ranking: { before, after, changed }, comparison, reproducibility: { proofHash, sourceRevision (défaut "votes-" + 16 hex), engineVersion } }`.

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
Codes utilisés : `400 INVALID_JSON`, `404 CASE_NOT_FOUND`, `404 DECISION_NOT_FOUND`, `404 REVIEW_NOT_FOUND`, `404 ROUTE_NOT_FOUND`, `405 METHOD_NOT_ALLOWED` (avec en-tête `Allow`), `409 IDEMPOTENCY_CONFLICT`, `413 PAYLOAD_TOO_LARGE`, `415 UNSUPPORTED_MEDIA_TYPE`, `422 VALIDATION_ERROR`, `500 INTERNAL_ERROR`, `501 NOT_IMPLEMENTED` (routes `/reviews*` avec un stockage injecté sans méthodes `review*`).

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
   Avec `ruleType: "rank_dedupe_votes"`, body `{ ruleType, items, records, config? }` et réponse `replayRanking` (§3 bis), toujours sans écriture.

6. **`POST /api/v1/cases/:caseId/decisions`** → `201 Created` (nouvelle décision, avec en-tête `Location: /api/v1/decisions/:decisionId`) | `200 OK` (doublon dédupliqué, avec `deduplicated: true` et en-têtes `Idempotent-Replayed: true` + `Content-Location`) | `409 IDEMPOTENCY_CONFLICT` | `422 VALIDATION_ERROR` | `404 CASE_NOT_FOUND`
   - Header optionnel : `Idempotency-Key`
   - Body JSON : `{ decision: "accepted" | "flagged", reason: string (trim 5..1000 chars), actor?: string, idempotencyKey?: string }`
   - Réponse : `{ deduplicated, decision, case: CaseSummary }`
   - Déduplication / idempotence :
     1. Clé explicite (`Idempotency-Key` header ou `body.idempotencyKey`) : même `(caseId, idempotencyKey)` + même `(decision, normalizedReason, normalizedActor)` → `200 OK`, `deduplicated: true`, `Idempotent-Replayed: true` ; même clé avec payload différent → `409 IDEMPOTENCY_CONFLICT`.
     2. Sans clé explicite : si la dernière décision du même périmètre (`caseId` + `reviewId`, `null` ici) a le même `(decision, normalizedReason, normalizedActor)` **et** le même `proofHash` → `200 OK`, `deduplicated: true`, `Idempotent-Replayed: true` (évite tout doublon dans l'historique).
   - Toute décision expose désormais `reviewId` (`null` pour les cas de l'adaptateur).

7. **`GET /api/v1/cases/:caseId/decisions`** → `200 OK` (ou `404 CASE_NOT_FOUND`)
   Retourne `{ caseId, total, latestDecision, decisions }` trié du plus récent au plus ancien. Fonctionne aussi pour un cas client hors adaptateur (ex. `case-hof-ranking`) dès qu'il possède des revues ou des décisions en stockage.

8. **`GET /api/v1/decisions`** → `200 OK`
   Filtres optionnels `?caseId=...` et `?reviewId=...`. Retourne `{ total, decisions }` trié du plus récent au plus ancien.

9. **`GET /api/v1/decisions/:decisionId`** → `200 OK` (ou `404 DECISION_NOT_FOUND`)
   Retourne `{ decision }`.

10. **`GET /api/v1/openapi.json`** → `200 OK`
   Spécification OpenAPI 3.1 complète couvrant toutes les routes du routeur.

### Revues par instantané (4 règles)

Une **revue** est un instantané de contrôle envoyé par un client dont les données ne vivent qu'en mémoire (ex. le Panthéon de Musée 2046 pour les votes, le Compteur d'âmes pour la présence pair-à-pair), rejoué par `replayCustom(snapshot, { caseId })`, puis persisté avec son `proofHash`. Les 4 règles de `RULE_TYPES` sont acceptées :

| `ruleType` | Instantané stocké (`snapshot`) | Résultat (`result`) | Exemple de `caseId` |
|---|---|---|---|
| `rank_dedupe_votes` | `{ ruleType, items, records, config? }` | sortie de `replayRanking` (§3 bis) | `case-hof-ranking` |
| `sum_deduplicate` | `{ ruleType, records, config? }` | même forme que `POST /api/v1/replay/custom` | `case-soul-counter` |
| `avg_exclude_missing` | `{ ruleType, records, config? }` | idem | — |
| `sum_filter_range` | `{ ruleType, records, config? }` | idem | — |

- **`caseId` dans l'empreinte** : `proofHash = computeProofHash({ engineVersion, datasetId: null, sourceRevision, caseId, ruleType, config, records, result })`. Une revue et un `POST /api/v1/replay/custom` du même instantané (où `caseId = null`) ont donc des `proofHash` différents ; les empreintes de `/replay/custom` sont inchangées.
- **Adressage par contenu** : `reviewId = "rev_" + proofHash.slice(0, 32)`. Les décisions du jury sont rattachées à `reviewId` + `proofHash`.
- **Une seule règle par `caseId`** : si `getLatestReview(caseId)` existe avec un autre `ruleType`, la création est refusée (`422`, `details.field = "ruleType"`). « Dernière revue » et historique de décisions d'un dossier restent ainsi comparables.

Exemple vérifié (Compteur d'âmes, `sum_deduplicate`, 3 sessions dont 2 du même `participantHash`, configuration de `docs/IDEE_COMPTEUR_DAMES.md` §5.1) : `initialValue = 3`, `estimatedCorrectedValue = 2`, `delta = -1`, `deltaPercent = -33.33` ; `proofHash` = `4ee86bb54bb0b8df29310d367ac34b68fa9ca6adcb6b4cb04b31e09ee238b617` avec `caseId: "case-soul-counter"`, contre `c2256de4466dd98afd827c341cd2924327bad8ddc665955a6b86853dad42be5c` via `/replay/custom`.

11. **`POST /api/v1/reviews`** → `201 Created` (`Location: /api/v1/reviews/:reviewId`) | `200 OK` (instantané déjà connu : `Idempotent-Replayed: true` + `Content-Location`, revue inchangée avec son `createdAt` d'origine ; pour `rank_dedupe_votes`, même dans un autre ordre) | `400` / `413` / `415` / `422`
   - Body : `{ caseId, ruleType: "rank_dedupe_votes", items, records, config? }` ou `{ caseId, ruleType: "sum_deduplicate" | "avg_exclude_missing" | "sum_filter_range", records, config? }` (limite `maxCustomReplayBytes`).
   - Ordre de validation : `ruleType` ∈ `RULE_TYPES` (sinon `422`, `details.field = "ruleType"`) → `caseId` → une seule règle par `caseId` (`"ruleType"`) → validation stricte du moteur (`items` refusé sur une règle « records » → `"items"` ; `records` vide → `"records"` ; champ inconnu, configuration invalide…).
   - `caseId` : 1 à 120 caractères ASCII imprimables, sans `/`, non blanc, et **distinct des cas de l'adaptateur** (sinon `422`, `details.field = "caseId"`, pour ne jamais mélanger revues et cas statiques).
   - Réponse : `{ deduplicated, review: { reviewId, caseId, ruleType, proofHash, createdAt }, result, latestDecision, decisions }` (`result` = sortie de `replayCustom(snapshot, { caseId })`).

12. **`GET /api/v1/reviews/:reviewId`** → `200 OK` | `404 REVIEW_NOT_FOUND` | `500 INTERNAL_ERROR`
   Relit la revue, **recalcule** `replayCustom(snapshot, { caseId })` sur l'instantané stocké et vérifie que le `proofHash` recalculé est identique au `proofHash` stocké (sinon `500`, instantané altéré). Réponse : `{ review, snapshot, result, latestDecision, decisions }` (décisions de cette revue uniquement).

13. **`POST /api/v1/reviews/:reviewId/decisions`** → `201 Created` (`Location: /api/v1/decisions/:decisionId`) | `200 OK` (`Idempotent-Replayed: true` + `Content-Location`) | `404 REVIEW_NOT_FOUND` | `409 IDEMPOTENCY_CONFLICT` | `422 VALIDATION_ERROR`
   - Même body et mêmes règles de validation que §6 (`decision`, `reason` 5..1000, `actor?`, `Idempotency-Key`).
   - La décision enregistre `reviewId`, `caseId`, `proofHash`, `initialValue`, `estimatedCorrectedValue`, `delta` de la revue.
   - `Idempotency-Key` : portée `caseId` ; `requestHash` inclut `reviewId` (réutiliser une clé sur une autre revue → `409`).
   - Sans clé : déduplication uniquement contre la dernière décision **de la même revue** avec même `proofHash` ; la même décision avec le même motif sur une **nouvelle** revue est enregistrée (`201`).
   - Réponse : `{ deduplicated, decision, review, decisions }`.

14. **`GET /api/v1/cases/:caseId/reviews/latest`** → `200 OK` | `404 REVIEW_NOT_FOUND`
   Dernière revue **créée** pour le cas (`createdAt DESC`), avec le même payload que §12. Sert à restaurer preuve, avant/après et décision après un rechargement (`F5`) — par exemple `GET /api/v1/cases/case-soul-counter/reviews/latest` pour le Compteur d'âmes.

### Persistance

- **SQLite** : table `reviews (review_id TEXT PRIMARY KEY, case_id, rule_type, payload_json, proof_hash, created_at)` + index `(case_id, created_at)` ; colonne `decisions.review_id` + index `idx_decisions_review (review_id, created_at)`. **Migration douce** au démarrage : `PRAGMA table_info(decisions)` puis `ALTER TABLE decisions ADD COLUMN review_id TEXT` si absente (les décisions existantes gardent `review_id = NULL`).
- **JSON** : fichier `{ format: "data-detective-decisions", version: 2, decisions, reviews }` ; les fichiers v1 (sans `reviews` ni `reviewId`) sont lus tels quels puis réécrits en v2 à la prochaine écriture.
- Stockage injecté : `createService` n'exige toujours que `recordDecision`, `listDecisions`, `getLatestDecision`, `countDecisions`, `getDriverName`, `close`. Les méthodes `recordReview`, `getReview`, `getLatestReview` ne sont vérifiées qu'à l'appel des routes `/reviews*` (`501 NOT_IMPLEMENTED` si absentes). `listDecisions({ caseId?, reviewId? })`, `getLatestDecision(caseId, { reviewId? })` et `countDecisions(caseId, { reviewId? })` acceptent le filtre de revue.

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
