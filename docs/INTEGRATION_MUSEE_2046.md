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
| **Microservice HTTP** | Preuve, rejeu, décisions, idempotence, persistance SQLite/JSON | [`packages/service/src/app.js`](../packages/service/src/app.js) |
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

- `GET /api/v1/cases/case-hof-ranking/decisions` renvoie la dernière décision, son motif, son auteur, son horodatage et le `proofHash` de la preuve ;
- le panneau réaffiche la décision et applique le même classement effectif ;
- l'historique complet reste consultable, avec les décisions précédentes.

C'est le point que le prototype local ne sait pas faire.

---

## 5. Comment le microservice se branche

### 5.1 Mapping vote → fiche de calcul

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

Une fois le cas déclaré dans un adaptateur (`case-hof-ranking`), le panneau appelle :

```http
POST /api/v1/cases/case-hof-ranking/decisions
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
- `409 Conflict` si la même clé d'idempotence est réutilisée avec un contenu différent ;
- la décision stocke `initialValue`, `estimatedCorrectedValue`, `delta`, `proofHash`, le motif, l'auteur et l'horodatage.

Après rechargement :

```http
GET /api/v1/cases/case-hof-ranking/decisions
```

renvoie `latestDecision` et l'historique trié du plus récent au plus ancien.

---

## 6. La brique qui manque encore

Le microservice actuel peut **calculer** le rejeu des votes avec `sum_deduplicate`, mais il ne peut pas encore **persister une décision sur des votes fournis par le client**. Voici pourquoi, et comment corriger.

### Constats

1. **Le moteur renvoie des totaux et une ventilation, pas un classement ordonné.** `breakdownByGallery` donne les comptes par pièce, mais l'ordre et les rangs sont à recalculer côté client.
2. **`POST /api/v1/replay/custom` est sans état.** Il ne crée aucun cas et n'écrit rien.
3. **`POST /api/v1/cases/:caseId/decisions` exige un cas d'adaptateur.** `createDecision` appelle `buildCaseContext`, donc `adapter.getCaseSnapshot(caseId)` ; un cas purement client renvoie `404 CASE_NOT_FOUND`.
4. **Les votes du Musée 2046 sont P2P.** Le serveur ne les relaie pas (`TEAM.md` §6). Un adaptateur statique ne peut donc pas les lire.
5. **La décision doit rester attachée à la preuve exacte.** Si les votes changent, une décision « accepted » rendue sur l'ancien classement ne doit pas s'appliquer silencieusement au nouveau.

### Option recommandée — ajouter une API de « revue » (snapshot)

C'est la voie qui respecte le P2P, garde le service autonome et rend la preuve auditable.

**Nouveau type de règle** : `rank_dedupe_votes`

- entrée : `records` de votes, `config` (`peerIdField`, `itemIdField`, `labelField`, `unit`) ;
- sortie : `ranking.before` et `ranking.after` (tableaux `{ itemId, label, count, rank }`), `duplicates`, `comparison` (`initialValue`, `estimatedCorrectedValue`, `delta`), `proofHash` ;
- déduplication : `(peerId, itemId)`, on conserve le vote le plus ancien (`at`), comme `ranking.ts` aujourd'hui.

**Nouveaux endpoints** :

```http
POST /api/v1/reviews
Content-Type: application/json

{
  "caseId": "case-hof-ranking",
  "ruleType": "rank_dedupe_votes",
  "records": [ … ],
  "config": { "peerIdField": "peerId", "itemIdField": "exhibitId", "labelField": "title", "unit": "votes" }
}
```

Réponse : `reviewId`, `sourceDataPreserved`, `rule`, `anomaly`, `comparison`, `ranking.before`, `ranking.after`, `reproducibility.proofHash`.

```http
POST /api/v1/reviews/:reviewId/decisions   { decision, reason, actor? }
GET  /api/v1/reviews/:reviewId             → snapshot + preuve + décisions
GET  /api/v1/cases/case-hof-ranking/decisions → historique du cas
```

Le service stocke le snapshot exact (votes + configuration) avec `reviewId`. La décision référence ce snapshot et son `proofHash`. Après rechargement, le panneau peut :

1. relire la dernière décision du cas ;
2. comparer son `proofHash` au rejeu courant ;
3. n'appliquer la décision que si les données sont identiques, sinon afficher « décision antérieure rendue sur une autre version du classement » ;
4. conserver la preuve initiale dans l'historique.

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

- [ ] Ajouter `rank_dedupe_votes` au moteur + tests (avant/après, égalités, `at` le plus ancien, doublons de séparateurs).
- [ ] Ajouter les endpoints `reviews` (création, lecture, décisions) + tests d'idempotence et de rechargement.
- [ ] Mettre à jour `openapi.json` et `ARCHITECTURE_AND_CONTRACT.md`.
- [ ] Ajouter un cas de démonstration `case-hof-ranking` avec le scénario `v1..v4` ci-dessus.

### Côté `musee-2046`

- [ ] Créer `web/src/defis/halloffame/api.ts` : `createReview`, `getCaseDecisions`, `postDecision`.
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
