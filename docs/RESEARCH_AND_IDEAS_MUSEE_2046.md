# Recherche, idées d'intégration & architecture — Musée 2046 × Data Detective (Défi BGH)

> Synthèse de la recherche menée par les sous-agents **M1** (Produit & idéation UI) et **M2** (Architecture & intégration technique) sur le sujet national **Nuit de l'Info 2026 — 20e édition (« Votre musée des réussites de l'Humanité 2006–2046 »)** et le dépôt national [`ImMeed/musee-2046`](https://github.com/ImMeed/musee-2046) inspecté au commit `64b5488`.

---

## 1. Contexte croisé : Sujet national 2026, défi BGH et dépôt `musee-2046`

### Sujet national (`LaNuitDeLInfo2026-Sujet-1-Musee-2026.pdf`)
- **Thème** : après un court voyage temporel jusqu'en 2046, les équipes conçoivent un **Musée des réussites de l'Humanité (2006–2046)** retraçant découvertes, innovations, aventures humaines et collections entre 2006 et 2046, alors que les souvenirs du futur s'effacent.
- **Ce que construit `ImMeed/musee-2046` (`64b5488`)** :
  - Frontend Vite + React 19 + TypeScript + Tailwind v4 + React Router (`web/`), avec hall d'entrée 3D/2D contenant 6 objets interactifs (`web/src/defis/registry.ts`).
  - Backend Cloudflare Worker TypeScript (`server/src/index.ts`) + stockage Cloudflare KV (`MUSEUM_KV`) + jeu initial de **31 pièces** réparties en **5 salles** (`sante`, `espace`, `numerique`, `climat`, `societe`) dans `web/public/data/exhibits.json`.
  - Contrat d'équipe (`TEAM.md` §1, §5, §6, §7) : aucune nouvelle dépendance npm sans accord, respect strict des dossiers par rôle, règle d'or (*aucun défi n'est une application séparée ; tous lisent/écrivent les données du musée*), et règle P2P du Rôle F (*le Worker serveur ne relaie pas les votes*).

### Défi BGH (« Data Detective : peut-on faire confiance à ce résultat ? »)
À partir d'un résultat **déjà affiché** dans l'application nationale, un **seul contrôle** doit permettre à l'utilisateur :
1. de consulter les **données sources** ou la **règle de calcul** qui expliquent le résultat ;
2. de **rejouer** un cas de donnée manquante, incohérente ou en double et comparer le résultat initial au résultat estimé après correction ;
3. d'**accepter** la correction proposée ou de **laisser l'anomalie à vérifier**, avec un **motif consultable après rechargement**, sur une logique **déterministe, vérifiable et exécutable séparément comme microservice**.

---

## 2. Étude comparative des 5 idées de cas UI dans `musee-2046`

| # | Idée dans l'UI `musee-2046` | Critères BGH | Règles `TEAM.md` & périmètre | Valeur jury & chiffrement | Décision |
|---|---|---|---|---|---|
| **1** | **Le Panthéon (`web/src/defis/halloffame/Panel.tsx`) — Classement des pièces par votes avec détection/rejeu de doublon `(peerId, exhibitId)`** | **5/5** : classement déjà affiché, règle + table des votes sources, rejeu de doublon déterministe, comparaison Avant/Après, décision + motif persisté via microservice | **Conforme** : attribué explicitement au Rôle F (`TEAM.md` §6), modifications confinées à `web/src/defis/halloffame/*` et `vite-env.d.ts`, 0 dépendance npm, sans relais P2P sur le Worker | **Très fort** : un vote en double fait basculer le rang n°1 ; écart net (`-1 vote`, `-33,33 %` ou `-25,0 %`), `proofHash` SHA-256 vérifiable | **RETENU (cas unique)** |
| 2 | Compteurs de salle (`web/src/museum/RoomsPage.tsx`, « N objets exposés ») — audit de sources/doublons/années | Partiel : `exhibits.json` initial contient 31 fiches **100 % propres** (0 doublon, 0 année hors 2006–2046, 0 source manquante) et `POST /api/exhibits` rejette déjà ces erreurs | Hors périmètre Rôle F (`web/src/museum/` appartient au Rôle B) | Faible : nécessiterait d'injecter artificiellement des données cassées | Écarté |
| 3 | Souvenirs retrouvés (`web/src/museum/RoomPage.tsx`, ratio `x/y` basé sur `seen`) | Faible : donnée personnelle locale (`localStorage`), ids absents déjà filtrés par `inRoom` | Hors périmètre Rôle F (Rôle B) | Faible : pas de scénario d'anomalie significatif pour le jury | Écarté |
| 4 | Contrôle avant ajout dans DocAgent (`web/src/defis/docagent/Panel.tsx`) | Non conforme : contrôle *avant* publication (pas un résultat déjà affiché) et déjà couvert par `checkDraft` | Hors périmètre Rôle F (Rôle E) | Redondant avec le défi DocAgent | Écarté |
| 5 | Mur des visiteurs (`web/src/defis/visitors/Panel.tsx`) — comptage de pairs en double | Non conforme : panneau bouchon (« Bientôt… »), `peers` vaut `[]`, `trystero` non installé | Rôle F mais composant non construit | Non démonstrable en l'état | Écarté |

---

## 3. Choix retenu et écarts techniques résolus par la recherche

Le choix unique retenu est **Le Panthéon (`web/src/defis/halloffame/Panel.tsx`)**, directement branché sur ce microservice autonome.

### Écarts précis identifiés entre le prototype local et le microservice existant

1. **Règle de départage des doublons inversée (`rules.js` vs `ranking.ts`)** :
   - La règle générique `sum_deduplicate` conserve le **premier élément du tableau**, alors que `dedupeVotes` dans `musee-2046` conserve le vote **le plus ancien (`at` minimal)**.
   - **Solution** : ajout d'une règle pure dédiée **`rank_dedupe_votes`** dans `@data-detective/engine` (`replayRanking`), qui trie d'abord une copie par `(at ASC, voteId ASC)`, filtre les votes sur pièces inconnues (`ignoredRecords`), déduplique sur `canonicalize([peerId, exhibitId])`, calcule `ranking.before` et `ranking.after` (rangs compétition `1, 1, 3`), et produit un `proofHash` SHA-256 indépendant de l'ordre d'arrivée des votes.
2. **Perte des votes après `F5` (`shared/museum.tsx`)** :
   - Dans `musee-2046`, `votes` est stocké uniquement en mémoire (`useState<Vote[]>([])`) et redevient `[]` après rechargement de la page.
   - **Solution** : extension du microservice avec une API de **revues par instantané** (`/api/v1/reviews` adressées par contenu `rev_<hash>`). Le client envoie un instantané de contrôle lors du rejeu, le microservice le stocke de manière durable (SQLite WAL / JSON) avec son `proofHash`, et attache les décisions (`accepted` / `flagged` + motif obligatoire de 5 à 1000 caractères) à ce `reviewId`. Après `F5`, `GET /api/v1/cases/case-hof-ranking/reviews/latest` permet de restaurer la preuve complète, l'avant/après, la décision et son motif.
3. **Correction de la déduplication sans clé d'idempotence (O6)** :
   - Dans `sqlite-store.js` et `json-store.js`, `isSamePayload` ne doit dédupliquer sans clé que si la décision porte sur le **même `reviewId` et le même `proofHash`**, afin qu'une décision identique prise sur un *nouveau* classement rejoué soit bien enregistrée (`201 Created`).
4. **Motif obligatoire pour les deux décisions** :
   - Le service exige un motif (5–1000 caractères) aussi bien pour **Accepter la correction** que pour **Laisser signalé**. `Panel.tsx` et `Panel.test.tsx` sont alignés sur cette exigence BGH (un seul champ motif partagé avant les deux boutons de décision).
5. **Respect du P2P et repli hors ligne** :
   - L'appel au microservice part directement du navigateur en CORS (`VITE_DETECTIVE_URL`) sans modifier ni traverser le Worker Cloudflare de `musee-2046`.
   - Quand `VITE_DETECTIVE_URL` est absent (tests unitaires `vitest` ou exécution sans service configuré) ou si le service est injoignable (timeout 4 s / erreur réseau), le panneau bascule proprement sur `ranking.ts` en signalant explicitement le mode hors ligne (*décision locale non persistée*), garantissant qu'aucun test existant de `musee-2046` ne casse.

---

## 4. Scénario jury et valeurs chiffrées vérifiées

### Scénario interactif (départ à vide dans l'UI)
1. À l'ouverture du Panthéon (`votes = []`), le classement affiche les **31 pièces à 0 vote** (ordre alphabétique, rang 1) et « Rejouer un doublon » est désactivé.
2. Le jury vote pour **« La première image d'un trou noir »** (`v1`, `at = t1`), puis pour **« Les vaccins à ARNm contre la Covid-19 »** (`v2`, `at = t2`).
   - Classement en direct : **1. La première image d'un trou noir (1 vote) · 1. Les vaccins à ARNm contre la Covid-19 (1 vote)**.
3. Clic sur **« Rejouer un doublon »** (`pickReplaySource` choisit le 2e du classement, les vaccins) : injection de `v2-doublon-1` (copie exacte de `(peerId, exhibitId, at)`).
   - Appel à `POST /api/v1/reviews` (`caseId: "case-hof-ranking"`, `ruleType: "rank_dedupe_votes"`).
   - **Initial brut (`ranking.before`, avec doublon)** : **1. Les vaccins à ARNm contre la Covid-19 (2 votes)** · **2. La première image d'un trou noir (1 vote)** (`3 votes`).
   - **Estimé après correction (`ranking.after`, sans doublon)** : **1. La première image d'un trou noir (1 vote) · 1. Les vaccins à ARNm contre la Covid-19 (1 vote)** (`rank 1` ex æquo, `2 votes`).
   - **Comparaison chiffrée** : initial **`3 votes`** → corrigé **`2 votes`**, écart **`−1 vote` (`−33,33 %`)**, ligne fautive isolée `v2-doublon-1` (doublon de `v2`), empreinte `proofHash` SHA-256 stable et vérifiable.
4. Saisie d'un motif (ex. *« Doublon v2-doublon-1 confirmé sur les vaccins ARNm. »*) puis clic sur **« Accepter la correction »** (ou **« Laisser signalé »**) :
   - Enregistrement durable via `POST /api/v1/reviews/:reviewId/decisions` (`201 Created`).
   - Si acceptée : le classement effectif revient à **Trou noir 1 / Vaccins 1 (ex æquo rang 1)** tout en conservant visible la preuve initiale (**Vaccins 2 / Trou noir 1**) et le motif.
   - Si laissée signalée : le classement maintient **Vaccins 2 / Trou noir 1** avec encadré d'alerte et motif visible.
5. Rechargement **`F5`** : `GET /api/v1/cases/case-hof-ranking/reviews/latest` restaure immédiatement le snapshot contrôlé, la comparaison Avant/Après, la décision enregistrée, son motif, l'auteur, l'horodatage et le `proofHash`. Si le visiteur vote ensuite différemment, le changement de `proofHash` signale que la décision précédente portait sur une autre version du classement.

---

## 5. Extension du contrat microservice (`Le-d-fi-Data-Detective` sur `main`)

- **Moteur (`packages/engine`)** :
  - `ENGINE_VERSION` reste `"1.0.0"` (aucune rupture sur les hash existants).
  - Ajout de `"rank_dedupe_votes"` dans `RULE_TYPES` et `ANOMALY_TYPE_BY_RULE`.
  - Nouveau module `packages/engine/src/ranking.js` (`replayRanking`), réexporté depuis `packages/engine/src/index.js` et branché sur `replayCustom`.
- **Service (`packages/service`)** :
  - `POST /api/v1/reviews` : valide, calcule `replayRanking`, persiste l'instantané adressé par contenu (`rev_<32 hex du proofHash>`), renvoie `201` (nouvelle revue) ou `200` + `Idempotent-Replayed: true` (instantané déjà connu).
  - `GET /api/v1/reviews/:reviewId` : relit et revérifie le `proofHash` par recalcul (`500` si divergence), renvoie la revue, le snapshot, le résultat et ses décisions.
  - `POST /api/v1/reviews/:reviewId/decisions` : enregistre une décision liée au `reviewId` et au `proofHash`, avec idempotence et anti-doublon borné au même `reviewId`.
  - `GET /api/v1/cases/:caseId/reviews/latest` : dernière revue du cas + sa dernière décision (`404 REVIEW_NOT_FOUND` si aucune).
  - `GET /api/v1/cases/:caseId/decisions` : étendu pour renvoyer l'historique des cas basés sur `/reviews` (même sans adaptateur statique).

---

## 6. Architecture d'intégration dans `ImMeed/musee-2046` (nouvelle branche)

- **Branche dédiée** : `defi/halloffame` (à partir de `origin/main` `64b5488`).
- **Fichiers modifiés/créés dans `musee-2046` uniquement** :
  - `web/src/vite-env.d.ts` (déclaration `VITE_DETECTIVE_URL`)
  - `web/.env.example` (exemple de configuration `VITE_DETECTIVE_URL`)
  - `web/src/defis/halloffame/api.ts` (client HTTP typé + timeout 4 s + repli hors ligne)
  - `web/src/defis/halloffame/api.test.ts` (tests Vitest avec `vi.stubEnv` / `vi.stubGlobal`)
  - `web/src/defis/halloffame/ranking.ts` & `ranking.test.ts` (alignement du départage `(at, voteId)` pour parité totale avec `rank_dedupe_votes`)
  - `web/src/defis/halloffame/Panel.tsx` & `Panel.test.tsx` (intégration `/reviews`, restauration après `F5`, motif obligatoire pour les deux décisions, mode dégradé hors ligne, conservation de l'esthétique 2046)
  - `web/src/defis/halloffame/README.md` (section documentaire Rôle F demandée par `TEAM.md` §7.6).
- **Aucun fichier partagé (`shared/`, `registry.ts`, `server/`) modifié**, conformément à `TEAM.md` §7.2.
