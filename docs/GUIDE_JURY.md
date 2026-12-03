# Guide Jury BGH — « Data Detective : peut-on faire confiance à ce résultat ? »

Ce guide décrit le parcours complet à suivre pour vérifier en quelques minutes les critères du défi BGH sur l'application de démonstration **Musée des réussites de l'Humanité (2006–2046)** et sur le microservice autonome.

---

## 1. Démarrer l'application et vérifier l'état du service

Depuis la racine du dépôt (Node.js `>= 22.5.0`, aucune installation requise) :

```bash
npm run dev
```

1. Ouvrir **`http://127.0.0.1:3000`** dans un navigateur.
2. Vérifier en haut de page :
   - Le bandeau explicite **`Jeu de démonstration — Musée des réussites de l'Humanité (2006–2046)`** ;
   - Le voyant vert **`Microservice autonome : connecté`** (`pilote sqlite · service 1.0.0 · moteur 1.0.0`) ;
   - La carte principale **« Total des bénéficiaires estimés des réussites exposées »** affichant **`3 400 M`** et le statut **`En attente de contrôle`**.

![Figure 1 — Résultat initial affiché dans l'application Musée](screenshots/01-resultat-musee.png)

---

## 2. Comprendre l'origine du résultat (Étape 1 du panneau)

1. Sur la carte principale **`3 400 M`**, cliquer sur le bouton **`Vérifier la fiabilité de ce résultat`**.
2. Dans la section **`1. Origine et preuve`**, vérifier :
   - La règle affichée : *Somme avec déduplication des doublons exacts* et le contrôle d'unicité sur `(exhibitCode, year)` ;
   - Les étapes chiffrées (`8 fiches` chiffrées additionnées = `3 400`, mention transparente de `REC-009` sans valeur) ;
   - La ventilation par salle (Santé & Vivant : `1 820 M` brut, Climat & Énergie : `840 M`, Savoirs & Culture : `640 M`, Biodiversité : `100 M`) ;
   - L'empreinte déterministe SHA-256 (`proofHash`) et le tableau complet des **9 fiches sources** (`REC-001` à `REC-009`).

---

## 3. Rejouer l'anomalie de doublon sans altérer les sources (Étape 2)

1. Dans la section **`2. Rejouer l'anomalie et comparer`**, cliquer sur **`Rejouer l'anomalie`**.
2. Vérifier les éléments affichés :
   - Badge vert **`Données sources préservées`** (les fiches sources restent intactes) ;
   - Fiche fautive isolée : **`REC-008`** (`EXH-2020-ARNM`, 2020, `850 M`, source `import-partenaire-b#dup-02`), signalée comme doublon exact de **`REC-002`** (`archive-oms-2026#sante-02`), et surlignée directement dans le tableau des sources ;
   - Comparaison côte à côte :
     - **Résultat initial** : **`3 400 M`** (`8 fiches comptées`)
     - **Résultat estimé après correction** : **`2 550 M`** (`7 fiches comptées`)
     - **Écart** : **`-850 M`** (**`-25,0 %`** par rapport au résultat initial).

![Figure 2 — Rejeu de l'anomalie REC-008 dans le panneau Data Detective](screenshots/02-anomalie-rejeu.png)

---

## 4. Prendre deux décisions distinctes, éviter les doublons et vérifier la persistance

### A. Accepter la correction sur le cas principal (`case-dup-arnm`)

1. Dans la section **`3. Décision et traçabilité`**, sélectionner **`Accepter la correction proposée`**.
2. Saisir un motif explicite (au moins 5 caractères), par exemple :
   `Doublon EXH-2020-ARNM confirmé entre archive-oms-2026 et import-partenaire-b : correction à 2 550 M validée.`
3. Cliquer sur **`Enregistrer la décision`**.
4. Constater immédiatement :
   - La carte principale passe de **`3 400 M`** à **`2 550 M`** avec le badge **`Correction validée`** ;
   - La preuve initiale reste visible directement sur la carte : **`Valeur initiale conservée : 3 400 M (écart -850 M, -25,0 % par rapport au résultat initial)`** + le motif, l'auteur (`Jury BGH`) et l'horodatage ;
   - Dans le catalogue des réussites, **`REC-008`** reste visible avec le badge **`Doublon écarté par contrôle Data Detective`**.
5. **Test anti-doublon** : cliquer une seconde fois sur **`Enregistrer la décision`** sans modifier le formulaire. Le message **`Décision déjà enregistrée — aucun doublon ajouté`** apparaît et l'historique conserve **1 seule entrée**.

### B. Laisser une anomalie à vérifier sur un second cas séparé (`case-missing-geotherm`)

1. Fermer le panneau (`×` ou touche `Échap`).
2. Sur la seconde carte **« Impact moyen — Salle Climat & Énergie »** (`210 M`), cliquer sur **`Vérifier la fiabilité`**.
3. Cliquer sur **`Rejouer l'anomalie`** : `REC-009` (`EXH-2036-GEOTHERM`) est isolée (`beneficiariesM = null`), avec une comparaison **`210 M` -> `280 M`** (**`+70 M`**, **`+33,33 %`**).
4. Sélectionner **`Laisser l'anomalie à vérifier`**, saisir un motif (ex. `Valeur manquante sur EXH-2036-GEOTHERM à confirmer auprès de l'ADEME.`) puis cliquer sur **`Enregistrer la décision`**.
5. Vérifier que la carte Climat conserve **`210 M`**, affiche **`Anomalie à vérifier`** et indique la correction non appliquée (`280 M`) avec son motif.

### C. Prouver la persistance après rechargement et redémarrage

1. Recharger la page (`F5` ou `Ctrl+R`).
2. Vérifier que les **deux décisions**, leurs **motifs**, leurs **horodatages** et la **valeur initiale conservée (`3 400 M`)** sont toujours affichés sur les cartes et dans le **Journal d'audit** en bas de page.
3. Optionnel : arrêter `npm run dev` (`Ctrl+C`), relancer `npm run dev` puis recharger le navigateur (`F5`) — l'état complet est restauré depuis SQLite (`./data/decisions.sqlite`).

![Figure 3 — Décisions et motifs persistés après rechargement et redémarrage](screenshots/03-decision-persistee.png)

---

## 5. Vérifier le microservice seul (sans l'interface web)

Arrêter d'abord `npm run dev` (`Ctrl+C`) pour libérer le port `4000` (ou démarrer sur un autre port avec `$env:PORT="4001"` sous PowerShell / `PORT=4001` sous bash), puis exécuter :

```bash
npm run start:service
```

Puis tester directement l'API REST sur `http://127.0.0.1:4000` :

```bash
curl -s http://127.0.0.1:4000/api/v1/health
curl -s http://127.0.0.1:4000/api/v1/cases/case-dup-arnm/proof
curl -s -X POST http://127.0.0.1:4000/api/v1/replay/custom -H "Content-Type: application/json" -d "{\"ruleType\":\"sum_deduplicate\",\"records\":[{\"recordId\":\"R1\",\"exhibitCode\":\"C1\",\"year\":2025,\"beneficiariesM\":100},{\"recordId\":\"R2\",\"exhibitCode\":\"C1\",\"year\":2025,\"beneficiariesM\":100}]}"
```
