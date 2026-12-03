/**
 * Adaptateur de DÉMONSTRATION — « Musée des réussites de l'Humanité (2006–2046) ».
 * Jeu fictif explicitement identifié (`isDemoDataset: true`), jamais importé
 * par le cœur du moteur (`src/index.js`).
 */
import { deepFreeze } from "../adapter.js";

const DATASET_METADATA = deepFreeze({
  datasetId: "musee-humanite-2006-2046-demo-v1",
  label: "Jeu de démonstration — Musée des réussites de l'Humanité (2006–2046)",
  isDemoDataset: true,
  period: "2006–2046",
  sourceRevision: "demo-v1-2026-12-03",
});

const RECORDS = deepFreeze([
  { recordId: "REC-001", exhibitCode: "EXH-2012-CRISPR", title: "Thérapies géniques accessibles (CRISPR)", gallery: "Santé & Vivant", year: 2012, beneficiariesM: 120, sourceRef: "archive-oms-2026#sante-01", importedFrom: "flux-canonique-oms" },
  { recordId: "REC-002", exhibitCode: "EXH-2020-ARNM", title: "Plateformes vaccinales à ARNm", gallery: "Santé & Vivant", year: 2020, beneficiariesM: 850, sourceRef: "archive-oms-2026#sante-02", importedFrom: "flux-canonique-oms" },
  { recordId: "REC-003", exhibitCode: "EXH-2024-SOLAIRE", title: "Micro-réseaux solaires communautaires", gallery: "Climat & Énergie", year: 2024, beneficiariesM: 420, sourceRef: "archive-aie-2026#energie-04", importedFrom: "flux-canonique-aie" },
  { recordId: "REC-004", exhibitCode: "EXH-2029-DESSAL", title: "Dessalement basse énergie par graphène", gallery: "Climat & Énergie", year: 2029, beneficiariesM: 270, sourceRef: "archive-onu-eau-2031#eau-09", importedFrom: "flux-canonique-onu" },
  { recordId: "REC-005", exhibitCode: "EXH-2034-FUSION", title: "Premiers réacteurs de fusion décarbonée", gallery: "Climat & Énergie", year: 2034, beneficiariesM: 150, sourceRef: "archive-iter-2035#fusion-02", importedFrom: "flux-canonique-iter" },
  { recordId: "REC-006", exhibitCode: "EXH-2038-EDU", title: "Bibliothèque universelle traduite en temps réel", gallery: "Savoirs & Culture", year: 2038, beneficiariesM: 640, sourceRef: "archive-unesco-2039#edu-11", importedFrom: "flux-canonique-unesco" },
  { recordId: "REC-007", exhibitCode: "EXH-2042-OCEAN", title: "Restauration des récifs et corridors marins", gallery: "Biodiversité", year: 2042, beneficiariesM: 100, sourceRef: "archive-ipbes-2043#ocean-03", importedFrom: "flux-canonique-ipbes" },
  { recordId: "REC-008", exhibitCode: "EXH-2020-ARNM", title: "Plateformes vaccinales à ARNm", gallery: "Santé & Vivant", year: 2020, beneficiariesM: 850, sourceRef: "import-partenaire-b#dup-02", importedFrom: "import-partenaire-b" },
  { recordId: "REC-009", exhibitCode: "EXH-2036-GEOTHERM", title: "Stockage géothermique urbain", gallery: "Climat & Énergie", year: 2036, beneficiariesM: null, sourceRef: "archive-ademe-2036#geo-07", importedFrom: "flux-canonique-ademe" },
]);

const SHARED_CONFIG = {
  valueField: "beneficiariesM",
  recordIdField: "recordId",
  uniqueKeyFields: ["exhibitCode", "year"],
  galleryField: "gallery",
  yearField: "year",
  minYear: 2006,
  maxYear: 2046,
  unit: "M",
  entityLabelSingular: "réussite",
  entityLabelPlural: "réussites",
};

const CASES = deepFreeze([
  {
    caseId: "case-dup-arnm",
    kpiId: "kpi-beneficiaries-total",
    title: "Total des bénéficiaires estimés des réussites exposées",
    galleryScope: "Toutes les salles (2006–2046)",
    unit: "M",
    unitLabel: "millions de bénéficiaires estimés",
    ruleType: "sum_deduplicate",
    anomalyType: "duplicate",
    anomalyLabel: "Doublon d'import",
    config: { ...SHARED_CONFIG, galleryFilter: null },
  },
  {
    caseId: "case-missing-geotherm",
    kpiId: "kpi-avg-impact-climat",
    title: "Impact moyen — Salle Climat & Énergie",
    galleryScope: "Climat & Énergie",
    unit: "M",
    unitLabel: "millions de bénéficiaires estimés (moyenne par réussite)",
    ruleType: "avg_exclude_missing",
    anomalyType: "missing",
    anomalyLabel: "Valeur manquante",
    config: { ...SHARED_CONFIG, galleryFilter: "Climat & Énergie" },
  },
]);

/**
 * Crée l'adaptateur `DataSourceAdapter` du jeu de démonstration Musée.
 * Chaque appel renvoie des copies profondément gelées (les sources restent intactes).
 */
export function createMuseumDemoAdapter() {
  return Object.freeze({
    id: "museum-demo",
    version: "1.0.0",
    async getDatasetMetadata() {
      return deepFreeze(structuredClone(DATASET_METADATA));
    },
    async listCases() {
      return deepFreeze(structuredClone(CASES));
    },
    async getCaseSnapshot(caseId) {
      const caseDef = CASES.find((c) => c.caseId === caseId);
      if (!caseDef) return null;
      return deepFreeze({
        caseDef: structuredClone(caseDef),
        records: structuredClone(RECORDS),
        sourceRevision: DATASET_METADATA.sourceRevision,
      });
    },
  });
}
