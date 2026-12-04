# Le Compteur d'âmes — présence pair-à-pair contrôlée par Data Detective

> Fiche d'idée et plan d'implémentation pour le projet national **Musée des réussites de l'Humanité (2006–2046)** (`musee-2046`), combinant le défi **AXOPEN « Débranchez le serveur ! »** (pair-à-pair) et le défi **BGH « Data Detective »**.
> Statut : **bibliothèque implémentée** dans [`microservice/`](../microservice) (`openPresence`, `verifySouls`, décision locale), testée avec une réponse simulée du service uniquement. **Extension de `/api/v1/reviews` livrée** (§7) : le service accepte désormais les revues `sum_deduplicate` (`caseId: "case-soul-counter"`), avec décisions persistées, idempotentes et relues après `F5`. Reste à faire : panneau et en-tête du hall dans le site, branchement de la bibliothèque sur `/api/v1/reviews`, test en WebRTC réel. Le contrôle s'appuie sur la règle `sum_deduplicate` déjà livrée dans ce dépôt. Les chiffres de l'exemple ont été recalculés avec le moteur (`replayCustom`) le 2026-12-04.

---

## 1. L'idée en une phrase

Le hall du musée affiche un chiffre vivant — **« 3 âmes dans le musée en ce moment »** — calculé uniquement à partir de la présence pair-à-pair. Ce chiffre peut être faux (deux onglets du même visiteur, reconnexion avant le signal de départ) : un clic sur **« Vérifier ce compteur »** fige un instantané, Data Detective le contrôle, montre le doublon, l'écart **3 → 2 âmes (−1, −33,33 %)**, et le visiteur **accepte** la correction ou la **laisse signalée** avec un motif.

## 2. Pourquoi cette idée

| Critère | Ce que le Compteur d'âmes apporte |
|---|---|
| Sujet national (musée 2006–2046) | Un hall habité : le musée « sent » ses visiteurs, sans compte ni serveur. La métaphore des âmes colle au récit du réveil en 2046. |
| AXOPEN — Débranchez le serveur | La présence **n'existe que par les pairs** : aucun serveur de l'équipe ne compte les visiteurs. C'est la démonstration P2P la plus directe. |
| BGH — Data Detective | Un **chiffre déjà affiché**, une **règle explicite**, une **anomalie réelle** (le doublon de présence est un vrai phénomène, pas un scénario monté), un **rejeu non destructif**, une **décision motivée** et tracée. |
| Démonstration jury | Deux onglets suffisent : l'anomalie apparaît d'elle-même. Un bouton permet aussi de la rejouer à la demande. |

**Ce que le compteur mesure, honnêtement :** *une âme = un navigateur*, pas une personne. Deux personnes sur le même navigateur comptent pour une âme ; une personne avec deux navigateurs compte pour deux. Le musée doit l'écrire à côté du chiffre.

## 3. Parcours visiteur

1. **Le hall affiche « 3 âmes »** dans son en-tête, mis à jour en direct quand des pairs arrivent ou partent.
2. Le visiteur clique **« Vérifier ce compteur »**.
3. Le panneau Data Detective montre :
   - la **règle** : *une âme = une identité de navigateur ; deux sessions de la même identité ne comptent qu'une fois* ;
   - les **sources** : la table figée des sessions (`session`, `âme` pseudonyme, heure d'arrivée) ;
   - l'**anomalie** : `sess-b` duplique `sess-a` (même identité) ;
   - l'**écart** : **3 → 2 âmes**, −1, −33,33 % par rapport au résultat initial ;
   - le badge **« Données sources préservées »** et le `proofHash` (copiable).
4. Le visiteur décide :
   - **Accepter la correction** (« une seule âme, deux onglets ») → le compteur affiche la valeur corrigée pour cet instantané ;
   - **Laisser signalé** (« deux personnes derrière le même navigateur ? ») → motif obligatoire (5–1000 caractères), le doublon reste compté et le motif reste visible.
5. Après un rechargement, la **dernière vérification** (décision, motif, auteur, horodatage, écart, `proofHash`) est toujours affichée.
6. Bouton **« Rejouer un doublon »** : ajoute *localement* une copie d'une session sous un nouvel identifiant, pour montrer l'anomalie même quand on est seul. Cette copie n'est jamais diffusée aux pairs.

## 4. Architecture

```
 Navigateur A ──WebRTC (Trystero)── Navigateur B          (présence : pair-à-pair uniquement)
      │
      │  clic « Vérifier » : instantané figé, pseudonymisé
      ▼
 Microservice Data Detective (auditeur séparé, CORS)
      POST /api/v1/replay/custom   → preuve, anomalie, écart, proofHash
      (décisions : voir §7)
```

### 4.1 Côté pair-à-pair (`musee-2046`)

Conformément à `PLAN2.md` (Yjs + Trystero + Web Crypto + IndexedDB, logique P2P confinée dans `src/p2p/`) :

- **Identité stable par navigateur** : une paire de clés Web Crypto (ECDSA P-256) générée au premier passage et conservée dans IndexedDB. `participantHash = SHA-256(clé publique)`. Deux onglets du même navigateur partagent donc la même identité ; deux profils ou deux navigateurs en ont deux.
- **Présence éphémère** : chaque onglet annonce `{ sessionId, participantHash, joinedAt }` via Trystero (`onPeerJoin` / `onPeerLeave` ou un canal d'état de présence). La présence **n'est jamais persistée**.
- **Compteur affiché** : nombre de sessions connues (soi-même compris). C'est volontairement le chiffre « brut », celui que le contrôle met à l'épreuve.

### 4.2 Côté Data Detective (ce dépôt)

Aucune nouvelle règle. Le contrôle utilise `sum_deduplicate` avec une configuration dédiée, par deux routes :

- `POST /api/v1/replay/custom` : contrôle ponctuel, **sans écriture** en base ;
- `POST /api/v1/reviews` avec `caseId: "case-soul-counter"` : même calcul, instantané **persisté** et adressé par contenu, auquel le jury rattache ses décisions (§7).

## 5. Contrat de données

### 5.1 Requête

Avant l'envoi, le navigateur :
1. **trie** les sessions par `joinedAt` croissant puis `sessionId` (la règle conserve la **première** occurrence d'une clé : l'ordre doit être déterministe) ;
2. **re-pseudonymise** chaque `participantHash` par instantané (`p1`, `p2`, …) pour que le service ne reçoive aucun identifiant réutilisable d'un contrôle à l'autre (voir §6) ;
3. n'envoie **que** les champs de la liste blanche : `recordId`, `participantHash`, `value`, `gallery`.

```http
POST /api/v1/replay/custom
Content-Type: application/json
```

```json
{
  "ruleType": "sum_deduplicate",
  "records": [
    { "recordId": "sess-a", "participantHash": "p1", "value": 1, "gallery": "hall" },
    { "recordId": "sess-b", "participantHash": "p1", "value": 1, "gallery": "hall" },
    { "recordId": "sess-c", "participantHash": "p2", "value": 1, "gallery": "hall" }
  ],
  "config": {
    "valueField": "value",
    "recordIdField": "recordId",
    "uniqueKeyFields": ["participantHash"],
    "galleryField": "gallery",
    "unit": "âmes",
    "entityLabelSingular": "âme",
    "entityLabelPlural": "âmes"
  }
}
```

### 5.2 Réponse (extraits vérifiés avec le moteur)

```json
{
  "sourceDataPreserved": true,
  "anomaly": {
    "type": "duplicate",
    "severity": "high",
    "summary": "1 doublon exact détecté : sess-b duplique sess-a (participantHash = \"p1\").",
    "faultyRecords": [
      { "recordId": "sess-b", "issue": "duplicate", "duplicateOf": "sess-a", "excludedValue": 1 }
    ]
  },
  "comparison": {
    "initialValue": 3,
    "estimatedCorrectedValue": 2,
    "delta": -1,
    "deltaPercent": -33.33,
    "percentBase": "initial",
    "unit": "âmes",
    "impactExplanation": "Le doublon (sess-b → sess-a) est compté deux fois dans le total initial : le résultat estimé corrigé est 2 âmes au lieu de 3 âmes (écart -1 âmes, -33,33 % par rapport au résultat initial)."
  },
  "reproducibility": { "proofHash": "<sha-256 hex>", "sourceRevision": "custom-<16 hex>", "engineVersion": "1.0.0" }
}
```

Le `proofHash` ne dépend que des données, de la règle et du `caseId` (aucun horodatage) : le même instantané redonne toujours le même hash. Valeurs vérifiées par les tests du service :

| Route | `caseId` dans l'empreinte | `proofHash` |
|---|---|---|
| `POST /api/v1/replay/custom` | `null` | `c2256de4466dd98afd827c341cd2924327bad8ddc665955a6b86853dad42be5c` |
| `POST /api/v1/reviews` | `"case-soul-counter"` | `4ee86bb54bb0b8df29310d367ac34b68fa9ca6adcb6b4cb04b31e09ee238b617` |

### 5.3 Revue persistée

Même corps que §5.1, avec en plus le `caseId` :

```http
POST /api/v1/reviews
Content-Type: application/json
```

```json
{
  "caseId": "case-soul-counter",
  "ruleType": "sum_deduplicate",
  "records": "(les 3 sessions de §5.1)",
  "config": "(la configuration de §5.1)"
}
```

Réponse `201` (`Location: /api/v1/reviews/rev_4ee86bb54bb0b8df29310d367ac34b68`), puis `200` + `Idempotent-Replayed: true` si le même instantané est renvoyé. Le corps contient `review: { reviewId, caseId, ruleType: "sum_deduplicate", proofHash, createdAt }` et `result` (même forme que §5.2, avec l'empreinte de revue).

## 6. Vie privée et conformité à `PLAN2.md`

`PLAN2.md` §2.2 impose que **la présence ne passe jamais par un serveur contrôlé par l'équipe**. Envoyer un instantané de présence au microservice touche donc une ligne rouge. Garde-fous proposés :

| Garde-fou | Effet |
|---|---|
| Action **explicite** du visiteur (« Vérifier »), avec une phrase de consentement | Aucun envoi automatique ni périodique. |
| **Re-pseudonymisation par instantané** (`p1`, `p2`, …) | Le service ne voit ni clé publique ni hash réutilisable ; impossible de relier deux contrôles. |
| **Liste blanche** de champs (`recordId`, `participantHash`, `value`, `gallery`) | Aucun texte, chat, souvenir, adresse ou mise à jour Yjs. |
| **Repli local** : les trois règles portées en TypeScript dans le navigateur (≈ 150 lignes) | Le contrôle fonctionne sans aucun envoi ; le service ne sert qu'à la preuve partagée et à la persistance. |

**Décision d'équipe requise** : soit on accepte l'envoi d'un instantané pseudonymisé sur clic (écart documenté dans le README AXOPEN), soit le contrôle reste **100 % local** et le service n'est utilisé que pour d'autres KPI non liés à la présence.

## 7. Persistance des décisions

**Livré** : `POST /api/v1/reviews` accepte les 4 règles (`rank_dedupe_votes`, `sum_deduplicate`, `avg_exclude_missing`, `sum_filter_range`). Le service valide le `ruleType`, rejoue l'instantané avec `replayCustom(snapshot, { caseId })` et revérifie le `proofHash` à chaque relecture (instantané altéré → `500 INTERNAL_ERROR`). Contrat détaillé : `docs/ARCHITECTURE_AND_CONTRACT.md`, section « Revues par instantané ».

Parcours du Compteur d'âmes :

1. `POST /api/v1/reviews` avec `caseId: "case-soul-counter"` et l'instantané de §5.1 → `201` (ou `200` si déjà connu).
2. `POST /api/v1/reviews/{reviewId}/decisions` avec `{ decision: "accepted" | "flagged", reason, actor? }` et un `Idempotency-Key` déterministe → `201`, puis `200` si rejoué, `409` si la même clé porte un autre contenu. La décision enregistre `reviewId`, `proofHash` et les valeurs 3 → 2 (écart −1).
3. Après `F5` : `GET /api/v1/cases/case-soul-counter/reviews/latest` → dernière revue, `latestDecision` et historique `decisions`.

Garde-fous : **une seule règle par `caseId`** (une revue `avg_exclude_missing` sur `case-soul-counter` est refusée, `422`, `details.field = "ruleType"`) ; `items` refusé et `records` non vide pour les règles « records » ; `caseId` inclus dans le `proofHash`, sans changer les empreintes de `/api/v1/replay/custom`.

L'option sans persistance (preuve via `/api/v1/replay/custom`, décision stockée côté musée) reste possible si l'équipe retient le contrôle sans envoi persistant (§6), avec une traçabilité BGH plus faible.

## 8. Plan d'implémentation (`musee-2046`)

État vérifié sur `origin/main` : `web/src/defis/visitors/Panel.tsx` est un `StubPanel`, `useMuseum()` renvoie `peers: []`, et ni `yjs` ni `trystero` ne figurent dans `web/package.json`.

| Étape | Fichiers | Contenu |
|---|---|---|
| 1. Identité | `web/src/p2p/identity.ts` (nouveau) | Paire de clés Web Crypto dans IndexedDB, `participantHash`. |
| 2. Présence | `web/src/p2p/presence.ts` (nouveau) | `joinRoom` Trystero, sessions `{ sessionId, participantHash, joinedAt }`, nettoyage à la sortie. |
| 3. Logique pure | `web/src/defis/visitors/presence.ts` (nouveau) | Tri déterministe, re-pseudonymisation, construction du payload, `dedupeByParticipant` pour le repli local. |
| 4. Client | `web/src/defis/visitors/api.ts` (nouveau) | Appel `replay/custom` (délai 4 s, repli local hors ligne), `VITE_DETECTIVE_URL`. |
| 5. Panneau | `web/src/defis/visitors/Panel.tsx` | Remplacer le `StubPanel` : compteur, table des sessions, « Vérifier », « Rejouer un doublon », accepter/signaler, dernière vérification. |
| 6. Hall | `web/src/hall/Hall.tsx` | Afficher « X âmes » dans l'en-tête, avec la mention « une âme = un navigateur ». |
| 7. Service | ce dépôt | **Fait** : extension des revues aux règles « records » (§7). Reste à appeler `/api/v1/reviews` depuis le panneau. |

Dépendances à faire valider avant ajout : `yjs`, `y-indexeddb`, `trystero`.

## 9. Tests et preuve jury

**Tests unitaires (`musee-2046`)**
- `presence.test.ts` : 3 sessions, 2 identités → 2 conservées, 1 doublon ; ordre d'entrée mélangé → même résultat ; payload sans champ hors liste blanche.
- `api.test.ts` : réponse simulée du service, délai dépassé → repli local, erreur `422` affichée.
- `Panel.test.tsx` : deux onglets simulés → « 3 âmes » → vérifier → 3 → 2 → accepter / signaler avec motif.

**Tests du service (livrés, SQLite et JSON)** : revue `sum_deduplicate` `case-soul-counter` créée (`201` + `Location`, `reviewId = "rev_" + proofHash[0..32]`), rejouée (`200` + `Idempotent-Replayed`), `proofHash` revérifié à la relecture et après redémarrage, instantané altéré → `500`, `records` vide → `422 records`, règle mélangée sur le même `caseId` → `422 ruleType`, décision `201` / `200` / `409`, `reviews/latest` avec historique, aller-retour `avg_exclude_missing`.

**E2E (Playwright, deux contextes indépendants)** : A et B rejoignent le hall → « 2 âmes » ; A ouvre un second onglet → « 3 âmes » ; vérifier → 3 → 2 ; accepter ; recharger → la décision est toujours affichée. Vérifier dans la capture réseau qu'aucune présence ne transite par un serveur de l'équipe hors du clic « Vérifier ».

**Parcours jury (≈ 90 s)**
1. Ouvrir le musée dans deux onglets → le hall affiche « 2 âmes » alors qu'il n'y a qu'un visiteur.
2. « Vérifier ce compteur » → table : 2 sessions, 1 identité → 2 → 1.
3. Lire la règle, le doublon, le `proofHash`.
4. Accepter avec un motif → recharger → la décision et le motif sont toujours là.
5. Ouvrir un second navigateur (autre profil) → « 2 âmes » uniques, aucun doublon.

## 10. Limites à annoncer

- **Une âme = un navigateur**, pas une personne (navigation privée, profils multiples, appareil partagé).
- La présence dépend de WebRTC : signalisation indisponible, NAT strict ou réseau bloquant → le compteur peut sous-estimer. Le dire dans l'interface (« pairs introuvables »).
- `onPeerLeave` peut arriver en retard : c'est précisément l'anomalie contrôlée, pas un bug à masquer.
- L'identité est **auto-déclarée** par chaque pair : un client malveillant peut annoncer plusieurs identités. Le contrôle détecte les doublons d'une même identité, pas les fausses identités.
- L'instantané contrôlé est figé : la décision porte sur cet instantané, pas sur la présence actuelle.

## 11. Questions ouvertes

1. Envoi d'un instantané pseudonymisé au service sur clic, ou contrôle 100 % local (§6) ?
2. ~~Extension de `/api/v1/reviews` aux règles `records` (§7) ?~~ **Tranché : livrée** (`sum_deduplicate`, `avg_exclude_missing`, `sum_filter_range`).
3. Ajout autorisé de `yjs`, `y-indexeddb`, `trystero` dans `musee-2046` ?
4. Hébergement du microservice pour la démonstration (Node ≥ 22.5 avec `node:sqlite` : il ne peut pas tourner sur Cloudflare Workers) ?
