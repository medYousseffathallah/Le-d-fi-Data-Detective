# Data Detective × Musée 2046 — comment le contrôle s'utilise

> **Statut.** Le moteur, le microservice et les tests sont livrés dans ce dépôt. Ce document décrit précisément comment le contrôle se branche dans l'application nationale [`ImMeed/musee-2046`](https://github.com/ImMeed/musee-2046), quel résultat est contrôlé, quelles valeurs le jury doit voir et ce qui reste à implémenter côté application nationale.

---

## 1. Le défi BGH, sans jargon

L'application affiche un résultat : un chiffre, un classement, une recommandation ou une liste. L'utilisateur ne peut pas savoir, a priori, si ce résultat est fiable.

BGH demande d'ajouter **un seul contrôle** à **un seul résultat déjà affiché**, avec trois preuves :

1. **Origine** — afficher les données sources ou la règle de calcul qui produisent le résultat.
2. **Rejeu** — simuler une donnée manquante, incohérente ou en double, montrer la donnée fautive et comparer le résultat initial au résultat estimé après correction.
3. **Décision** — accepter la correction ou laisser l'anomalie à vérifier, avec un motif obligatoire ; la décision et le motif restent consultables après rechargement.

Le calcul doit être déterministe, vérifiable, et la logique doit pouvoir démarrer séparément pour être réutilisée par une autre application.

L'exemple du sujet — « 12 places libres alors qu'une réservation est comptée deux fois, donc 13 » — est un cas de **doublon**. C'est exactement la famille de cas retenue ici, mais appliquée au classement du musée.

---

## 2. Ce que ce dépôt a livré

| Couche | Rôle | Emplacement |
|---|---|---|
| **Moteur pur** | Calcul déterministe, aucune route, aucune UI, aucune base | [`packages/engine/src/index.js`](../packages/engine/src/index.js) |
| **Microservice HTTP** | Preuve, rejeu, décisions, idempotence, persistance SQLite/JSON, **revues par instantané** (`/api/v1/reviews*`) | [`packages/service/src/app.js`](../packages/service/src/app.js) |
| **Règle de classement** | `rank_dedupe_votes` : classement par votes, doublons `(peerId, exhibitId)`, avant/après | [`packages/engine/src/ranking.js`](../packages/engine/src/ranking.js) |
| **Adaptateur de données** | Isole les données nationales du moteur | [`packages/engine/src/adapter.js`](../packages/engine/src/adapter.js) |
| **Application de démonstration** | Musée 2006–2046 + widget embarquable | [`packages/web`](../packages/web) |
| **Guides** | Jury, branchement, contrat | [`docs/`](.) |

### Le cas de démonstration déjà vérifié

- **Résultat contrôlé** : total des bénéficiaires estimés des réussites exposées.
- **Règle initiale** : somme brute des fiches chiffrées = **3 400 M**.
- **Anomalie** : `REC-008` duplique `REC-002` sur `(exhibitCode, year)`.
- **Résultat estimé après correction** : **2 550 M**.
- **Effet chiffré** : **−850 M**, soit **−25,0 %**.
- **Décision** : `accepted` applique 2 550 M ; `flagged` conserve 3 400 M et le motif.

Ce cas prouve le mécanisme, mais il porte sur des bénéficiaires, pas sur les votes du Musée 2046. Le contrôle à intégrer dans `musee-2046` doit porter sur le résultat réellement affiché par cette application.

---

## 3. Le résultat choisi dans Musée 2046 : le Panthéon

Dans `musee-2046`, le défi Data Detective est déjà rattaché au **Hall of Fame** (objet « Hall of Fame scoreboard », panneau « Le panthéon »).

Références dans le dépôt national :

| Élément | Fichier | Constat |
|---|---|---|
| Entrée du défi | `web/src/defis/registry.ts` | `halloffame` ouvre `Panel` |
| Interface | `web/src/defis/halloffame/Panel.tsx` | Classement, règle, table des votes, rejeu, accepter/signaler |
| Calcul | `web/src/defis/halloffame/ranking.ts` | `dedupeVotes`, `rankExhibits`, `pickReplaySource` |
| Votes | `web/src/shared/museum.tsx` | `votes`, `castVote`, `peerId: 'local'` (stub P2P) |
| Contrat d'équipe | `TEAM.md` §6, rôle F | « ranking from votes… replay a duplicate vote and compare before/after… accept… or leave it flagged, with a reason that stays visible » |

**Le Panthéon est donc le bon point d'insertion** : c'est un résultat déjà affiché, il possède déjà la bonne expérience utilisateur, et le contrat d'équipe demande explicitement le parcours BGH.

### État actuel du Panthéon

Le prototype est **local** :

- les votes sont dans l'état React, avec `peerId: 'local'` ;
- le calcul et la déduplication sont faits dans le navigateur par `ranking.ts` ;
- la décision est un `useState` (`accepted` / `flagged`) ;
- **au rechargement, la décision et le motif disparaissent** ;
- aucun appel au microservice n'est fait.

C'est un bon prototype d'interface, mais pas encore une intégration BGH complète. Le microservice apporte précisément les trois briques manquantes : **preuve reproductible**, **rejeu calculé côté service**, **décision persistée et auditable**.

---

## 4. Le parcours jury cible

### Données de départ (exemple)

| Vote | Visiteur | Pièce | Heure |
|---|---|---|---|
| `v1` | `p1` | Béta | 10:00 |
| `v2` | `p2` | Béta | 10:01 |
| `v3` | `p3` | Alpha | 10:02 |

Classement affiché : **1. Béta — 2 votes ; 2. Alpha — 1 vote.**

### Étape 1 — Voir l'origine

Le panneau affiche :

- la règle : *un vote par visiteur et par pièce ; seul le plus ancien est conservé* ;
- la table des votes sources (`voteId`, pièce, visiteur, heure) ;
- le total de votes et l'empreinte de preuve (`proofHash`).

### Étape 2 — Rejouer un doublon

Le contrôle copie le vote du second du classement (Alpha) sous un nouvel identifiant :

- doublon injecté : `v4` = copie de `v3` (`p3` → Alpha) ;
- **classement avec le doublon** : Alpha 2, Béta 2 (Alpha passe devant à égalité, par ordre alphabétique) ;
- **classement corrigé** : le doublon est exclu ; retour à Béta 2, Alpha 1 ;
- **total** : 4 votes comptés → 3 votes uniques.

Le jury voit donc la donnée fautive (`v4`, même `peerId` + même `exhibitId` que `v3`), le classement avant/après et l'écart.

**Comment le reproduire dans le prototype actuel :** `castVote` utilise `peerId: 'local'`. Voter deux fois pour la même pièce crée donc un **vrai doublon** `(peerId, exhibitId)`, immédiatement détecté par `dedupeVotes` et marqué « (doublon) » dans la table. Le bouton « Rejouer un doublon » fait la même chose de façon déterministe en copiant le vote du second du classement, sans dépendre de l'ordre des clics.

### Étape 3 — Décider

- **Accepter la correction** : le classement effectif devient Béta 2, Alpha 1 ; le doublon n'est plus compté ; la preuve initiale (Alpha 2, Béta 2) reste affichée à côté.
- **Laisser signalé** : le classement effectif reste Alpha 2, Béta 2 ; le motif est obligatoire (5 à 1000 caractères) et reste affiché.

### Étape 4 — Recharger

Après `F5` :

- `GET /api/v1/cases/case-hof-ranking/reviews/latest` renvoie le dernier instantané contrôlé, la preuve recalculée (avant/après), la dernière décision, son motif, son auteur, son horodatage et le `proofHash` ;
- le panneau réaffiche la décision et applique le même classement effectif ;
- l'historique complet reste consultable, avec les décisions précédentes.

C'est le point que le prototype local ne sait pas faire.

---

## 5. Comment le microservice se branche

> **Voie recommandée (livrée)** : la règle dédiée `rank_dedupe_votes` et l'API de revues — voir §6. Les §5.1 et §5.2 décrivent la projection historique sur `sum_deduplicate`, toujours valable pour un rejeu sans état.

### 5.1 Mapping vote → fiche de calcul (voie historique `sum_deduplicate`)

Le moteur attend des fiches avec un champ numérique et une clé d'unicité. Un vote se projette naturellement ainsi :

```json
{
  "recordId": "v1",
  "peerId": "p1",
  "exhibitId": "b",
  "value": 1
}
```

Configuration :

```json
{
  "valueField": "value",
  "recordIdField": "recordId",
  "uniqueKeyFields": ["peerId", "exhibitId"],
  "galleryField": "exhibitId",
  "unit": "votes",
  "entityLabelSingular": "vote",
  "entityLabelPlural": "votes"
}
```

Avec la règle existante `sum_deduplicate` :

- `initialValue` = nombre total de votes, doublons compris ;
- `estimatedCorrectedValue` = nombre de votes uniques ;
- `anomaly.faultyRecords` = les votes en doublon, avec `duplicateOf` ;
- `proofHash` = empreinte SHA-256 déterministe de la preuve.

Pour un **cas d'adaptateur** (et non un rejeu `custom` sans état), `GET /api/v1/cases/:caseId/proof` ajoute en plus `calculation.breakdownByGallery` : le décompte par pièce (`exhibitId`), exploitable pour le classement. C'est cette voie qui est nécessaire pour persister une décision (voir §6).

### 5.2 Appel de preuve et de rejeu

```http
POST /api/v1/replay/custom
Content-Type: application/json

{
  "ruleType": "sum_deduplicate",
  "records": [
    { "recordId": "v1", "peerId": "p1", "exhibitId": "b", "value": 1 },
    { "recordId": "v2", "peerId": "p2", "exhibitId": "b", "value": 1 },
    { "recordId": "v3", "peerId": "p3", "exhibitId": "a", "value": 1 },
    { "recordId": "v4", "peerId": "p3", "exhibitId": "a", "value": 1 }
  ],
  "config": {
    "valueField": "value",
    "recordIdField": "recordId",
    "uniqueKeyFields": ["peerId", "exhibitId"],
    "galleryField": "exhibitId",
    "unit": "votes",
    "entityLabelSingular": "vote",
    "entityLabelPlural": "votes"
  }
}
```

Réponse utile (extrait) :

```json
{
  "sourceDataPreserved": true,
  "anomaly": {
    "type": "duplicate",
    "severity": "high",
    "summary": "1 doublon exact détecté : v4 duplique v3 (peerId = \"p3\", exhibitId = \"a\").",
    "faultyRecords": [
      { "recordId": "v4", "duplicateOf": "v3", "issue": "duplicate" }
    ]
  },
  "comparison": {
    "initialValue": 4,
    "estimatedCorrectedValue": 3,
    "delta": -1,
    "deltaPercent": -25,
    "percentBase": "initial",
    "unit": "votes"
  },
  "reproducibility": {
    "proofHash": "…",
    "engineVersion": "1.0.0"
  }
}
```

### 5.3 Décision et persistance

Le Panthéon n'est pas un cas d'adaptateur : il crée une revue (`POST /api/v1/reviews`, §6) puis décide sur cette revue :

```http
POST /api/v1/reviews/rev_<32 hex>/decisions
Content-Type: application/json
Idempotency-Key: hof-2026-12-04-001

{
  "decision": "accepted",
  "reason": "v4 duplique v3 : même visiteur p3 et même pièce Alpha.",
  "actor": "Jury BGH"
}
```

- `201 Created` pour une nouvelle décision ;
- `200 OK` + `deduplicated: true` pour une répétition identique ;
- `409 Conflict` si la même clé d'idempotence est réutilisée avec un contenu différent (ou sur une autre revue) ;
- la décision stocke `reviewId`, `initialValue`, `estimatedCorrectedValue`, `delta`, `proofHash`, le motif, l'auteur et l'horodatage ;
- la même décision avec le même motif sur une **nouvelle** revue (votes différents, donc nouveau `proofHash`) est bien enregistrée (`201`).

Après rechargement :

```http
GET /api/v1/cases/case-hof-ranking/reviews/latest
GET /api/v1/cases/case-hof-ranking/decisions
```

La première route restaure la revue complète ; la seconde renvoie l'historique de toutes les décisions du cas (toutes revues confondues), trié du plus récent au plus ancien.

---

## 6. L'API de revue (livrée)

### Constats qui l'ont motivée

1. **Le moteur historique renvoie des totaux, pas un classement ordonné.** `breakdownByGallery` donne les comptes par pièce, mais l'ordre et les rangs étaient à recalculer côté client.
2. **`POST /api/v1/replay/custom` est sans état.** Il ne crée aucun cas et n'écrit rien.
3. **`POST /api/v1/cases/:caseId/decisions` exige un cas d'adaptateur** (`404 CASE_NOT_FOUND` pour un cas purement client).
4. **Les votes du Musée 2046 sont P2P et en mémoire.** Le serveur ne les relaie pas (`TEAM.md` §6) et ils disparaissent après `F5`.
5. **La décision doit rester attachée à la preuve exacte.** Si les votes changent, une décision rendue sur l'ancien classement ne doit pas s'appliquer silencieusement au nouveau.
6. **Départage** : `sum_deduplicate` conserve la première fiche du tableau, alors que `dedupeVotes` conserve le vote le plus ancien (`at`).

### Règle `rank_dedupe_votes`

- entrée stricte : `items` (`{ id, title }`, 1 à 10 000, `id` unique), `records` (`{ voteId, exhibitId, peerId, at }`, 0 à 10 000, `voteId` unique, `at` entier ≥ 0 — **liste vide autorisée**), `config?` (`{ unit?: string }`, défaut `"votes"`). Toute clé inconnue est refusée (`422`, `details.field`) ;
- votes triés par `(at ASC, voteId ASC)` : le **plus ancien** est conservé, comme `ranking.ts` ;
- votes sur une pièce inconnue : `ignoredRecords` (ni avant ni après) ;
- doublons `(peerId, exhibitId)` (clé `canonicalize([peerId, exhibitId])`, sans collision de séparateur) : `anomaly.faultyRecords` ;
- `ranking.before` (tous les votes valides) et `ranking.after` (sans doublons) : `{ exhibitId, title, count, rank }`, tri `count DESC` puis `exhibitId ASC`, rangs `1, 1, 3` ; `ranking.changed` ;
- `proofHash` indépendant de l'ordre d'arrivée des votes et des pièces.

Le contrat exact est dans [`ARCHITECTURE_AND_CONTRACT.md`](ARCHITECTURE_AND_CONTRACT.md) (§3 bis et « Revues par instantané ») et dans [`openapi.json`](../packages/service/openapi.json).

### Endpoints

```http
POST /api/v1/reviews
Content-Type: application/json

{
  "caseId": "case-hof-ranking",
  "ruleType": "rank_dedupe_votes",
  "items": [
    { "id": "a", "title": "Alpha" },
    { "id": "b", "title": "Béta" }
  ],
  "records": [
    { "voteId": "v1", "exhibitId": "b", "peerId": "p1", "at": 1796378400000 },
    { "voteId": "v2", "exhibitId": "b", "peerId": "p2", "at": 1796378460000 },
    { "voteId": "v3", "exhibitId": "a", "peerId": "p3", "at": 1796378520000 },
    { "voteId": "v4", "exhibitId": "a", "peerId": "p3", "at": 1796378580000 }
  ]
}
```

Réponse `201 Created` (`Location: /api/v1/reviews/rev_…`), extrait réel :

```json
{
  "deduplicated": false,
  "review": { "reviewId": "rev_5e3718c10adde8a8485a2b5d9515ef35", "caseId": "case-hof-ranking", "ruleType": "rank_dedupe_votes", "proofHash": "5e3718c10adde8a8485a2b5d9515ef35afe5dff2bd3d87118d22b7fd2b439fdb", "createdAt": "…" },
  "result": {
    "anomaly": { "type": "duplicate", "severity": "high", "summary": "1 vote en double détecté : v4 duplique v3 (visiteur p3, pièce a).", "faultyRecords": [{ "recordId": "v4", "issue": "duplicate", "duplicateOf": "v3", "excludedValue": 1 }] },
    "ignoredRecords": [],
    "ranking": {
      "before": [{ "exhibitId": "a", "title": "Alpha", "count": 2, "rank": 1 }, { "exhibitId": "b", "title": "Béta", "count": 2, "rank": 1 }],
      "after": [{ "exhibitId": "b", "title": "Béta", "count": 2, "rank": 1 }, { "exhibitId": "a", "title": "Alpha", "count": 1, "rank": 2 }],
      "changed": true
    },
    "comparison": { "initialValue": 4, "estimatedCorrectedValue": 3, "delta": -1, "deltaPercent": -25, "percentBase": "initial", "unit": "votes" },
    "reproducibility": { "proofHash": "5e3718c1…", "sourceRevision": "votes-5e3718c10adde8a8", "engineVersion": "1.0.0" }
  },
  "latestDecision": null,
  "decisions": []
}
```

- Le même instantané renvoyé (même dans un autre ordre) → `200` + `Idempotent-Replayed: true` + `Content-Location`, revue inchangée.
- `caseId` : 1 à 120 caractères ASCII imprimables, sans `/`, distinct des cas de l'adaptateur.

```http
POST /api/v1/reviews/:reviewId/decisions     { decision, reason, actor? }  (+ Idempotency-Key)
GET  /api/v1/reviews/:reviewId                → { review, snapshot, result, latestDecision, decisions } (proofHash revérifié)
GET  /api/v1/cases/case-hof-ranking/reviews/latest → idem, pour la dernière revue créée du cas
GET  /api/v1/cases/case-hof-ranking/decisions → historique du cas (toutes revues)
GET  /api/v1/decisions?reviewId=rev_…        → décisions d'une revue
```

Après rechargement, le panneau :

1. appelle `GET /api/v1/cases/case-hof-ranking/reviews/latest` (restaure preuve, avant/après, décision, motif) ;
2. si de nouveaux votes arrivent, crée une nouvelle revue : son `proofHash` diffère, et la décision précédente est présentée comme « rendue sur une autre version du classement » ;
3. conserve l'historique complet via `GET /api/v1/cases/case-hof-ranking/decisions`.

> « Dernière revue » = dernière revue **créée** : renvoyer un instantané déjà connu ne la fait pas remonter (adressage par contenu, revue immuable).

### Option de repli — décision locale

On peut conserver `localStorage` pour la décision et n'utiliser le service que pour la preuve. C'est plus rapide, mais :

- la décision n'est pas auditable côté service ;
- elle n'est pas partagée entre deux navigateurs ;
- elle ne prouve pas la persistance demandée par BGH.

À éviter pour la démonstration jury si le service peut être déployé.

### Option à éviter — faire transiter les votes par le serveur

Ajouter un stockage KV des votes dans le Worker casserait la règle « le serveur ne relaie pas les échanges P2P » et le récit du défi « Débranchez le serveur ». L'API de revue est préférable : le client envoie un **snapshot de contrôle**, pas le flux P2P.

---

## 7. Déploiement

Le microservice est un processus **Node.js ≥ 22.5** qui utilise `node:sqlite`. Il **ne peut pas tourner tel quel dans un Cloudflare Worker** (pas de `node:sqlite`, limite CPU 10 ms).

Deux déploiements valides :

| Option | Avantage | Contrainte |
|---|---|---|
| **Service Node séparé** (Render, Railway, Fly.io, VPS) | Aucun changement de code ; SQLite + volume persistant | Une URL publique HTTPS et `CORS_ORIGIN` à configurer |
| **Portage du moteur dans le Worker** | Tout reste sur Cloudflare | Réécrire le stockage en KV/D1 ; plus de travail, et la limite CPU |

Recommandé pour le jury :

```powershell
# Sur l'hôte du microservice
$env:PORT = "4000"
$env:DATA_PATH = "./data/decisions.sqlite"
$env:CORS_ORIGIN = "https://musee-2046.quitaquota.workers.dev"
npm run start:service
```

Puis, côté `musee-2046`, exposer l'URL du service (variable `VITE_DETECTIVE_URL`) ou proxyfier `/api/detective/*` depuis le Worker pour éviter CORS. Le proxy est un simple `fetch` sortant : il ne fait pas de calcul lourd et reste compatible avec la limite CPU.

**Point de vigilance** : le volume de `DATA_PATH` doit persister entre les redémarrages, sinon l'historique des décisions disparaît.

---

## 8. Ce qu'il reste à implémenter

### Côté microservice (ce dépôt)

- [x] Ajouter `rank_dedupe_votes` au moteur + tests (avant/après, égalités, `at` le plus ancien, doublons de séparateurs, pièce inconnue, `records: []`, ordre d'entrée).
- [x] Ajouter les endpoints `reviews` (création, lecture, décisions, dernière revue du cas) + tests d'idempotence, de rechargement (SQLite et JSON) et de migration SQLite.
- [x] Mettre à jour `openapi.json` et `ARCHITECTURE_AND_CONTRACT.md`.
- [x] Scénario `case-hof-ranking` couvert par les tests via `/api/v1/reviews` (pas de cas d'adaptateur statique : les votes restent côté client).

### Côté `musee-2046`

- [ ] Créer `web/src/defis/halloffame/api.ts` : `createReview`, `getLatestReview`, `postReviewDecision`, `getCaseDecisions`.
- [ ] Remplacer le calcul local de `Panel.tsx` par la réponse du service, en gardant `ranking.ts` comme repli hors ligne.
- [ ] Brancher `onDecision` sur l'état d'affichage du classement (valeur effective + preuve initiale).
- [ ] Ajouter un test de rechargement (la décision et le motif réapparaissent).
- [ ] Déployer le service et renseigner `VITE_DETECTIVE_URL` + `CORS_ORIGIN`.

### Preuves à produire pour le jury

- [ ] Capture 1 : classement affiché + bouton « Vérifier ce classement ».
- [ ] Capture 2 : doublon `v4`, comparaison avant/après, `proofHash`.
- [ ] Capture 3 : décision acceptée ou signalée + motif, après rechargement.
- [ ] URL publique du service et URL publique du Musée.

---

## 9. Ce qu'il faut dire au jury (script court)

> « Le résultat affiché est le classement du Panthéon, calculé à partir des votes des visiteurs. Le contrôle montre la règle — un vote par visiteur et par pièce, seul le plus ancien est conservé — et la liste des votes sources.
>
> On rejoue un doublon : le vote `v4` est une copie de `v3` (même visiteur, même pièce). Le classement passe de Béta 2 / Alpha 1 à Alpha 2 / Béta 2, et le total de 3 à 4 votes. Le service isole `v4` et recalcule le classement corrigé : Béta 2 / Alpha 1.
>
> Le jury peut accepter la correction — le classement effectif devient Béta 2 / Alpha 1 — ou laisser l'anomalie signalée avec un motif. Dans les deux cas, la décision, le motif, l'auteur, l'heure et l'empreinte de la preuve sont enregistrés par le microservice et rechargés après actualisation. La preuve initiale reste consultable. »

---

## 10. Résumé en une phrase

Le microservice n'est pas un second musée : c'est le **bureau d'enquête** du Panthéon. Le Musée affiche le classement ; le service explique d'où il vient, rejoue le doublon, recalcule le classement corrigé et conserve la décision du jury — même après rechargement, et même si l'interface nationale change.
