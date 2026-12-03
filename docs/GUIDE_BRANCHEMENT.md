# Guide de branchement — Réutiliser Data Detective dans une autre application

L'architecture sépare strictement :
- le **calcul pur** ([packages/engine/src/index.js](../packages/engine/src/index.js)), qui n'importe aucune donnée du Musée ;
- les **accès aux données** via l'interface `DataSourceAdapter` ;
- le **microservice HTTP + persistance** ([packages/service](../packages/service/src/app.js)) ;
- le **widget embarquable** ([data-detective-widget.js](../packages/web/public/widget/data-detective-widget.js)).

Trois modes d'intégration sont possibles selon le niveau de couplage souhaité avec votre application nationale.

---

## Option 1 — Appeler le microservice en REST avec vos propres données (`/api/v1/replay/custom`)

Aucun changement de code dans ce dépôt n'est nécessaire. Démarrez le microservice :

```bash
npm run start:service
```

Envoyez ensuite un tableau de fiches JSON depuis votre backend ou frontend vers `POST /api/v1/replay/custom` :

```bash
curl -X POST http://127.0.0.1:4000/api/v1/replay/custom \
  -H "Content-Type: application/json" \
  -d '{
    "ruleType": "sum_deduplicate",
    "records": [
      { "recordId": "NAT-1", "exhibitCode": "INV-2018", "year": 2018, "gallery": "Sciences", "beneficiariesM": 300 },
      { "recordId": "NAT-2", "exhibitCode": "INV-2018", "year": 2018, "gallery": "Sciences", "beneficiariesM": 300 },
      { "recordId": "NAT-3", "exhibitCode": "INV-2030", "year": 2030, "gallery": "Écologie", "beneficiariesM": 450 }
    ],
    "config": {
      "valueField": "beneficiariesM",
      "uniqueKeyFields": ["exhibitCode", "year"],
      "unit": "M"
    }
  }'
```

Règles supportées immédiatement par `ruleType` :
- `sum_deduplicate` : somme brute vs déduplication sur `uniqueKeyFields` ;
- `avg_exclude_missing` : moyenne naïve (`null` compté `0`) vs moyenne excluant les valeurs manquantes ;
- `sum_filter_range` : somme brute vs filtrage sur `[minYear, maxYear]`.

---

## Option 2 — Brancher votre source de données nationale via `DataSourceAdapter` (`ADAPTER_MODULE`)

Pour bénéficier de l'ensemble du parcours (`/proof`, `/replay`, persistance des décisions et widget UI) sur vos vraies données sans toucher au moteur ni aux routes HTTP :

1. Créez un module ESM **à la racine du dépôt** (par exemple `./national-adapter.mjs`, afin que l'import relatif `./packages/engine/src/index.js` soit valide) exportant `createAdapter(config)` :

```js
import { deepFreeze } from "./packages/engine/src/index.js";

// Exemple à remplacer par l'appel réel à votre base ou API nationale
async function fetchRecordsFromNationalDb() {
  return [];
}

export async function createAdapter() {
  return {
    id: "musee-national-2026",
    version: "1.0.0",

    async getDatasetMetadata() {
      return {
        datasetId: "musee-national-prod",
        label: "Musée national des réussites (2006–2046)",
        isDemoDataset: false,
        period: "2006–2046",
        sourceRevision: "v1-prod",
      };
    },

    async listCases() {
      return [
        {
          caseId: "national-total-visiteurs",
          kpiId: "kpi-visiteurs",
          title: "Total des réussites exposées",
          galleryScope: "Toutes les salles (2006–2046)",
          unit: "M",
          unitLabel: "millions de bénéficiaires",
          ruleType: "sum_deduplicate",
          anomalyType: "duplicate",
          anomalyLabel: "Doublon d'import",
          config: {
            valueField: "beneficiariesM",
            uniqueKeyFields: ["exhibitCode", "year"],
            unit: "M",
          },
        },
      ];
    },

    async getCaseSnapshot(caseId) {
      const cases = await this.listCases();
      const caseDef = cases.find((c) => c.caseId === caseId);
      if (!caseDef) return null;

      // Remplacez cette lecture par votre API / base de données nationale
      const records = await fetchRecordsFromNationalDb();

      return deepFreeze({
        caseDef,
        records,
        sourceRevision: "v1-prod",
      });
    },
  };
}
```

2. Démarrez le microservice en pointant `ADAPTER_MODULE` vers ce fichier (le chargeur gère les chemins Windows absolus et relatifs via `pathToFileURL`) :

```powershell
# PowerShell
$env:ADAPTER_MODULE = "./national-adapter.mjs"
$env:CORS_ORIGIN = "https://votre-app-nationale.example"
npm run start:service
```

Au démarrage, `assertDataSourceAdapter()` vérifie automatiquement que votre adaptateur respecte le contrat.

### Variante : monter le service dans un serveur Node.js existant

```js
import http from "node:http";
import { createService } from "./packages/service/src/app.js";
import { createStore } from "./packages/service/src/store/index.js";

const storage = await createStore({ driver: "sqlite", dataPath: "./data/decisions.sqlite" });
const adapter = await createMyNationalAdapter();
const service = createService({ adapter, storage, corsOrigin: "https://votre-app.example" });

// Pour tout chemin /api/v1/* dans votre serveur HTTP :
http.createServer((req, res) => {
  if (req.url?.startsWith("/api/v1/")) return service.handler(req, res);
  // ...vos autres routes nationales
}).listen(3000);
```

---

## Option 3 — Embarquer l'interface de contrôle dans n'importe quel frontend

Servez ou copiez [data-detective-widget.js](../packages/web/public/widget/data-detective-widget.js) dans votre application (HTML statique, React, Vue, Svelte). Le composant s'isole dans un **Shadow DOM** sans polluer vos styles CSS.

### Intégration déclarative (HTML)

```html
<script src="http://127.0.0.1:3000/widget/data-detective-widget.js"></script>
<data-detective-badge
  service-url="http://127.0.0.1:4000"
  case-id="national-total-visiteurs">
</data-detective-badge>
```

### Intégration programmatique (React / Vue / JS) avec réaction sur le KPI parent

```html
<div id="detective-slot"></div>
<script src="http://127.0.0.1:3000/widget/data-detective-widget.js"></script>
<script>
  const widget = window.DataDetectiveWidget.mount(document.querySelector("#detective-slot"), {
    serviceUrl: "http://127.0.0.1:4000",
    caseId: "national-total-visiteurs",
    onDecision: ({ caseId, deduplicated, record, summary }) => {
      // Mettez à jour la valeur affichée dans votre application nationale
      // tout en conservant `summary.initialValue` et `record.reason`
      updateNationalKpiDisplay({
        effectiveValue: summary.effectiveValue,
        initialValue: summary.initialValue,
        status: summary.effectiveStatus,
        reason: record.reason,
      });
    },
  });
</script>
```

Une démonstration vivante est disponible sur `/widget/` lorsque l'application tourne (`http://127.0.0.1:3000/widget/`).

---

## Ce qui reste à faire pour finaliser l'intégration au projet national de l'équipe

Si l'application du sujet national vit dans un autre dépôt :
1. Choisir un résultat réel déjà affiché dans votre application du Musée 2006–2046 (ex. compteur global, moyenne d'impact ou fréquentation).
2. Implémenter le `DataSourceAdapter` lisant la vraie collection nationale (`ADAPTER_MODULE`) et vérifier que le jeu contient un scénario reproductible (ou une anomalie réelle).
3. Monter `<data-detective-badge>` ou `DataDetectiveWidget.mount(...)` à côté de ce résultat affiché et brancher le callback `onDecision` sur votre état d'affichage.
4. Déployer le microservice (`PORT`, `DATA_PATH` persistant, `CORS_ORIGIN` restreint au domaine de l'application nationale) et fournir au jury l'URL publique.
