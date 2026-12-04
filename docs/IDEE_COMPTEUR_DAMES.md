# Le Compteur d'âmes — présence pair-à-pair contrôlée par Data Detective

> Fiche d'idée et plan d'implémentation pour le projet national **Musée des réussites de l'Humanité (2006–2046)** (`musee-2046`), combinant le défi **AXOPEN « Débranchez le serveur ! »** (pair-à-pair) et le défi **BGH « Data Detective »**.
> Statut : **bibliothèque implémentée** dans [`microservice/`](../microservice) (`openPresence`, `verifySouls`, décision locale), testée avec une réponse simulée du service uniquement. Reste à faire : panneau et en-tête du hall dans le site, extension de `/api/v1/reviews` (§7), test sur le vrai service et en WebRTC réel. Le contrôle s'appuie sur la règle `sum_deduplicate` déjà livrée dans ce dépôt. Les chiffres de l'exemple ont été recalculés avec le moteur (`replayCustom`) le 2026-12-04.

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

Aucune nouvelle règle. Le contrôle utilise `sum_deduplicate` avec une configuration dédiée, via `POST /api/v1/replay/custom` (sans écriture en base).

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

Le `proofHash` ne dépend que des données et de la règle (aucun horodatage) : le même instantané redonne toujours le même hash.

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

Aujourd'hui, `POST /api/v1/reviews` n'accepte que `rank_dedupe_votes` (`REVIEW_RULE_TYPE` dans `packages/service/src/app.js`). Deux options :

1. **Extension recommandée du service** : ouvrir `/api/v1/reviews` aux règles `sum_deduplicate`, `avg_exclude_missing` et `sum_filter_range` (validation du `ruleType`, appel à `replayCustom` au lieu de `replayRanking`, recalcul du `proofHash` à la relecture). À mettre à jour en même temps : `packages/service/openapi.json`, `packages/service/test/service.test.js` (le test qui rejette `sum_deduplicate` devient positif), `docs/ARCHITECTURE_AND_CONTRACT.md`. Les décisions bénéficient alors de l'idempotence (`Idempotency-Key`), de l'historique et de la relecture après `F5`, comme pour les revues existantes.
2. **Sans changement du service** : preuve via `/api/v1/replay/custom`, décision stockée côté musée. Acceptable pour un prototype, mais la traçabilité BGH est plus faible.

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
| 7. Service | ce dépôt | Extension des revues (§7, option 1) si retenue. |

Dépendances à faire valider avant ajout : `yjs`, `y-indexeddb`, `trystero`.

## 9. Tests et preuve jury

**Tests unitaires (`musee-2046`)**
- `presence.test.ts` : 3 sessions, 2 identités → 2 conservées, 1 doublon ; ordre d'entrée mélangé → même résultat ; payload sans champ hors liste blanche.
- `api.test.ts` : réponse simulée du service, délai dépassé → repli local, erreur `422` affichée.
- `Panel.test.tsx` : deux onglets simulés → « 3 âmes » → vérifier → 3 → 2 → accepter / signaler avec motif.

**Tests du service (si extension des revues)** : revue `sum_deduplicate` créée (`201`), rejouée (`200`), `proofHash` revérifié à la relecture, décision idempotente.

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
2. Extension de `/api/v1/reviews` aux règles `records` (§7) ?
3. Ajout autorisé de `yjs`, `y-indexeddb`, `trystero` dans `musee-2046` ?
4. Hébergement du microservice pour la démonstration (Node ≥ 22.5 avec `node:sqlite` : il ne peut pas tourner sur Cloudflare Workers) ?
