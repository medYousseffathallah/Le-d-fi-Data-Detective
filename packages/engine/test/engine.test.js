import { describe, it } from "node:test";
import assert from "node:assert/strict";

import * as engine from "../src/index.js";
import {
  ENGINE_VERSION,
  EngineValidationError,
  RULE_TYPES,
  assertDataSourceAdapter,
  canonicalize,
  computeProof,
  computeProofHash,
  deepFreeze,
  replayCase,
  replayCustom,
  replayRanking,
} from "../src/index.js";
import { createMuseumDemoAdapter } from "../src/datasets/museum-demo-adapter.js";
import pkg from "../package.json" with { type: "json" };

const FIXED_NOW = () => new Date("2026-12-03T21:00:00.000Z");

async function loadDemo(caseId) {
  const adapter = createMuseumDemoAdapter();
  const meta = await adapter.getDatasetMetadata();
  const snapshot = await adapter.getCaseSnapshot(caseId);
  return { adapter, meta, snapshot };
}

function assertValidationError(fn, field) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof EngineValidationError, `attendu EngineValidationError, reçu ${error?.name}`);
    assert.equal(error.code, "VALIDATION_ERROR");
    if (field !== undefined) assert.equal(error.details.field, field);
    return true;
  });
}

describe("frontière du package", () => {
  it("src/index.js n'expose pas le jeu de démonstration", () => {
    assert.equal(engine.ENGINE_VERSION, "1.0.0");
    for (const name of Object.keys(engine)) {
      assert.doesNotMatch(name, /museum|demo/i, `export inattendu : ${name}`);
    }
    assert.equal(engine.createMuseumDemoAdapter, undefined);
    for (const expected of [
      "ENGINE_VERSION",
      "canonicalize",
      "computeProofHash",
      "assertDataSourceAdapter",
      "computeProof",
      "replayCase",
      "replayCustom",
      "replayRanking",
      "EngineValidationError",
    ]) {
      assert.ok(expected in engine, `export manquant : ${expected}`);
    }
  });

  it("package.json déclare les exports attendus", () => {
    assert.equal(pkg.name, "@data-detective/engine");
    assert.equal(pkg.version, ENGINE_VERSION);
    assert.equal(pkg.type, "module");
    assert.deepEqual(pkg.exports, {
      ".": "./src/index.js",
      "./adapters/museum-demo": "./src/datasets/museum-demo-adapter.js",
    });
  });
});

describe("adaptateur démo Musée", () => {
  it("expose les métadonnées, 2 cas et 9 fiches gelées", async () => {
    const { adapter, meta, snapshot } = await loadDemo("case-dup-arnm");
    assert.doesNotThrow(() => assertDataSourceAdapter(adapter));
    assert.deepEqual(meta, {
      datasetId: "musee-humanite-2006-2046-demo-v1",
      label: "Jeu de démonstration — Musée des réussites de l'Humanité (2006–2046)",
      isDemoDataset: true,
      period: "2006–2046",
      sourceRevision: "demo-v1-2026-12-03",
    });
    const cases = await adapter.listCases();
    assert.deepEqual(cases.map((c) => c.caseId), ["case-dup-arnm", "case-missing-geotherm"]);
    assert.equal(snapshot.records.length, 9);
    assert.deepEqual(snapshot.records.map((r) => r.recordId), [
      "REC-001", "REC-002", "REC-003", "REC-004", "REC-005", "REC-006", "REC-007", "REC-008", "REC-009",
    ]);
    assert.equal(snapshot.records[8].beneficiariesM, null);
    assert.equal(snapshot.sourceRevision, "demo-v1-2026-12-03");
    assert.ok(Object.isFrozen(snapshot));
    assert.ok(Object.isFrozen(snapshot.records));
    assert.ok(snapshot.records.every((r) => Object.isFrozen(r)));
    assert.ok(Object.isFrozen(snapshot.caseDef.config.uniqueKeyFields));
  });

  it("getCaseSnapshot renvoie null pour un cas inconnu", async () => {
    const adapter = createMuseumDemoAdapter();
    assert.equal(await adapter.getCaseSnapshot("case-inexistant"), null);
  });
});

describe("cas principal case-dup-arnm (sum_deduplicate)", () => {
  it("preuve : 3400 initial, ventilation et étapes", async () => {
    const { meta, snapshot } = await loadDemo("case-dup-arnm");
    const proof = computeProof(snapshot, meta);

    assert.deepEqual(Object.keys(proof).sort(), ["calculation", "case", "dataset", "proofHash", "rule", "sources"]);
    assert.equal(proof.dataset.datasetId, "musee-humanite-2006-2046-demo-v1");
    assert.equal(proof.case.caseId, "case-dup-arnm");
    assert.equal(proof.case.kpiId, "kpi-beneficiaries-total");
    assert.equal(proof.case.anomalyType, "duplicate");
    assert.equal(proof.rule.ruleType, "sum_deduplicate");
    assert.deepEqual(proof.rule.config.uniqueKeyFields, ["exhibitCode", "year"]);

    const c = proof.calculation;
    assert.equal(c.initialValue, 3400);
    assert.equal(c.estimatedCorrectedValue, 2550);
    assert.equal(c.totalSourceRecords, 9);
    assert.equal(c.contributingRecordsCount, 8);
    assert.equal(c.distinctRecordsCount, 8);
    assert.equal(c.nullValueRecordsCount, 1);
    assert.match(c.transparencyNote, /REC-009/);
    assert.match(c.distinctNumericNote, /^7 fiches chiffrées sur 8 réussites uniques/);
    assert.match(c.distinctNumericNote, /REC-009/);
    assert.deepEqual(
      c.breakdownByGallery.map((g) => [g.gallery, g.recordsCount, g.rawSum, g.correctedSum, g.excludedRecordIds]),
      [
        ["Santé & Vivant", 3, 1820, 970, ["REC-008"]],
        ["Climat & Énergie", 4, 840, 840, []],
        ["Savoirs & Culture", 1, 640, 640, []],
        ["Biodiversité", 1, 100, 100, []],
      ],
    );
    assert.equal(c.breakdownByGallery.reduce((s, g) => s + g.rawSum, 0), 3400);
    assert.equal(c.breakdownByGallery.reduce((s, g) => s + g.correctedSum, 0), 2550);
    assert.deepEqual(c.steps.map((s) => s.order), [1, 2, 3, 4, 5]);
    assert.equal(c.steps[2].detail, "120 + 850 + 420 + 270 + 150 + 640 + 100 + 850 = 3400");
    assert.equal(c.steps[4].detail, "120 + 850 + 420 + 270 + 150 + 640 + 100 = 2550");
    assert.equal(proof.sources.length, 9);
    assert.match(proof.proofHash, /^[0-9a-f]{64}$/);
  });

  it("rejeu : -850 / -25 %, REC-008 doublon de REC-002, REC-009 par transparence", async () => {
    const { meta, snapshot } = await loadDemo("case-dup-arnm");
    const replay = replayCase(snapshot, meta, { now: FIXED_NOW });

    assert.deepEqual(Object.keys(replay).sort(), [
      "anomaly", "caseId", "comparison", "replayedAt", "reproducibility", "rule", "sourceDataPreserved",
    ]);
    assert.equal(replay.caseId, "case-dup-arnm");
    assert.equal(replay.replayedAt, "2026-12-03T21:00:00.000Z");
    assert.equal(replay.sourceDataPreserved, true);
    assert.equal(replay.rule.ruleType, "sum_deduplicate");

    assert.equal(replay.anomaly.type, "duplicate");
    assert.equal(replay.anomaly.severity, "high");
    assert.match(replay.anomaly.summary, /REC-008 duplique REC-002/);
    assert.match(replay.anomaly.detectionRule, /exhibitCode, year/);
    assert.equal(replay.anomaly.faultyRecords.length, 1);
    const [faulty] = replay.anomaly.faultyRecords;
    assert.equal(faulty.recordId, "REC-008");
    assert.equal(faulty.issue, "duplicate");
    assert.equal(faulty.duplicateOf, "REC-002");
    assert.equal(faulty.excludedValue, 850);
    assert.equal(faulty.record.sourceRef, "import-partenaire-b#dup-02");
    assert.deepEqual(
      replay.anomaly.affectedReferenceRecords.map((r) => [r.recordId, r.role]),
      [["REC-002", "canonical"], ["REC-009", "missing_value_transparency"]],
    );

    assert.deepEqual(
      { ...replay.comparison, distinctNumericNote: undefined, impactExplanation: undefined },
      {
        initialValue: 3400,
        estimatedCorrectedValue: 2550,
        delta: -850,
        deltaPercent: -25,
        percentBase: "initial",
        unit: "M",
        initialRecordCount: 8,
        correctedRecordCount: 7,
        distinctNumericNote: undefined,
        impactExplanation: undefined,
      },
    );
    assert.match(replay.comparison.distinctNumericNote, /^7 fiches chiffrées sur 8 réussites uniques/);
    assert.match(replay.comparison.distinctNumericNote, /REC-009/);
    assert.match(replay.comparison.impactExplanation, /2 550 M au lieu de 3 400 M/);
    assert.match(replay.comparison.impactExplanation, /-25 %/);

    const proof = computeProof(snapshot, meta);
    assert.deepEqual(replay.reproducibility, {
      proofHash: proof.proofHash,
      sourceRevision: "demo-v1-2026-12-03",
      engineVersion: "1.0.0",
    });
  });
});

describe("cas secondaire case-missing-geotherm (avg_exclude_missing)", () => {
  it("preuve : moyenne naïve 210 sur 4 fiches Climat & Énergie", async () => {
    const { meta, snapshot } = await loadDemo("case-missing-geotherm");
    const proof = computeProof(snapshot, meta);
    const c = proof.calculation;
    assert.equal(proof.case.galleryScope, "Climat & Énergie");
    assert.equal(proof.rule.ruleType, "avg_exclude_missing");
    assert.equal(c.initialValue, 210);
    assert.equal(c.estimatedCorrectedValue, 280);
    assert.equal(c.totalSourceRecords, 9);
    assert.equal(c.scopeRecordsCount, 4);
    assert.equal(c.contributingRecordsCount, 4);
    assert.equal(c.distinctRecordsCount, 4);
    assert.equal(c.nullValueRecordsCount, 1);
    assert.match(c.transparencyNote, /REC-009/);
    assert.equal(c.steps[1].detail, "(420 + 270 + 150 + 0) / 4 = 210");
    assert.equal(c.steps.at(-1).detail, "(420 + 270 + 150) / 3 = 280");
    const climat = c.breakdownByGallery.find((g) => g.gallery === "Climat & Énergie");
    assert.deepEqual(
      [climat.inScope, climat.recordsCount, climat.numericRecordsCount, climat.nullValueRecordsCount, climat.excludedRecordIds],
      [true, 4, 3, 1, ["REC-009"]],
    );
    assert.equal(c.breakdownByGallery.filter((g) => g.inScope).length, 1);
  });

  it("rejeu : +70 / +33,33 %, REC-009 isolée", async () => {
    const { meta, snapshot } = await loadDemo("case-missing-geotherm");
    const replay = replayCase(snapshot, meta, { now: FIXED_NOW });
    assert.equal(replay.caseId, "case-missing-geotherm");
    assert.equal(replay.sourceDataPreserved, true);
    assert.equal(replay.anomaly.type, "missing");
    assert.equal(replay.anomaly.severity, "high");
    assert.deepEqual(replay.anomaly.faultyRecords.map((f) => [f.recordId, f.issue, f.excludedValue]), [["REC-009", "missing", null]]);
    assert.equal(replay.anomaly.faultyRecords[0].record.exhibitCode, "EXH-2036-GEOTHERM");
    assert.deepEqual(replay.anomaly.affectedReferenceRecords.map((r) => r.recordId), ["REC-003", "REC-004", "REC-005"]);
    const { distinctNumericNote, impactExplanation, ...numbers } = replay.comparison;
    assert.deepEqual(numbers, {
      initialValue: 210,
      estimatedCorrectedValue: 280,
      delta: 70,
      deltaPercent: 33.33,
      percentBase: "initial",
      unit: "M",
      initialRecordCount: 4,
      correctedRecordCount: 3,
    });
    assert.match(distinctNumericNote, /^3 fiches chiffrées sur 4 réussites uniques/);
    assert.match(impactExplanation, /280 M au lieu de 210 M/);
    assert.match(impactExplanation, /\+33,33 %/);
    assert.equal(replay.reproducibility.proofHash, computeProof(snapshot, meta).proofHash);
    assert.equal(replay.reproducibility.engineVersion, ENGINE_VERSION);
  });
});

describe("immutabilité et déterminisme du rejeu", () => {
  it("ne mute jamais les sources gelées ni non gelées", async () => {
    for (const caseId of ["case-dup-arnm", "case-missing-geotherm"]) {
      const { meta, snapshot } = await loadDemo(caseId);
      const before = structuredClone(snapshot);
      const metaBefore = structuredClone(meta);
      computeProof(snapshot, meta);
      replayCase(snapshot, meta, { now: FIXED_NOW });
      assert.deepStrictEqual(snapshot, before);
      assert.deepStrictEqual(meta, metaBefore);
      assert.ok(Object.isFrozen(snapshot) && Object.isFrozen(snapshot.records) && Object.isFrozen(snapshot.records[7]));

      // Même garantie pour un snapshot mutable.
      const mutable = structuredClone(snapshot);
      const mutableBefore = structuredClone(mutable);
      const result = replayCase(mutable, meta, { now: FIXED_NOW });
      assert.deepStrictEqual(mutable, mutableBefore);
      // Le résultat est découplé des sources.
      result.anomaly.faultyRecords[0].record.beneficiariesM = 999;
      assert.deepStrictEqual(mutable, mutableBefore);
    }
  });

  it("produit un résultat identique (hors horodatage) à chaque rejeu", async () => {
    const { meta, snapshot } = await loadDemo("case-dup-arnm");
    const a = replayCase(snapshot, meta, { now: FIXED_NOW });
    const b = replayCase(snapshot, meta, { now: () => "2030-01-01T00:00:00.000Z" });
    assert.notEqual(a.replayedAt, b.replayedAt);
    assert.deepStrictEqual({ ...a, replayedAt: null }, { ...b, replayedAt: null });
    assert.equal(computeProof(snapshot, meta).proofHash, computeProof(structuredClone(snapshot), meta).proofHash);
  });

  it("le proofHash change si une donnée source change", async () => {
    const { meta, snapshot } = await loadDemo("case-dup-arnm");
    const altered = structuredClone(snapshot);
    altered.records[0].beneficiariesM = 121;
    assert.notEqual(computeProof(altered, meta).proofHash, computeProof(snapshot, meta).proofHash);
  });

  it("valide le snapshot et l'horloge", async () => {
    const { meta, snapshot } = await loadDemo("case-dup-arnm");
    assertValidationError(() => computeProof(null, meta), "caseSnapshot");
    assertValidationError(() => computeProof(snapshot, null), "datasetMeta");
    assertValidationError(
      () => computeProof({ ...snapshot, caseDef: { ...snapshot.caseDef, ruleType: "median" } }, meta),
      "caseSnapshot.caseDef.ruleType",
    );
    assertValidationError(() => computeProof({ ...snapshot, records: [] }, meta), "caseSnapshot.records");
    assertValidationError(() => replayCase(snapshot, meta, { now: () => "pas une date" }), "options.now");
  });
});

describe("canonicalize / computeProofHash", () => {
  it("est indépendant de l'ordre des clés (récursivement)", () => {
    const a = { b: 1, a: { d: [1, { z: 1, y: 2 }], c: "x" }, 10: true, 2: false };
    const b = { 2: false, 10: true, a: { c: "x", d: [1, { y: 2, z: 1 }] }, b: 1 };
    assert.equal(canonicalize(a), canonicalize(b));
    assert.equal(canonicalize(a), '{"10":true,"2":false,"a":{"c":"x","d":[1,{"y":2,"z":1}]},"b":1}');
    assert.equal(computeProofHash(a), computeProofHash(b));
    assert.match(computeProofHash(a), /^[0-9a-f]{64}$/);
  });

  it("conserve l'ordre des tableaux et normalise -0", () => {
    assert.notEqual(canonicalize([1, 2]), canonicalize([2, 1]));
    assert.equal(canonicalize({ v: -0 }), '{"v":0}');
    assert.equal(canonicalize([-0, null, "é", 1.5]), '[0,null,"é",1.5]');
    assert.equal(computeProofHash({ v: -0 }), computeProofHash({ v: 0 }));
  });

  it("produit le SHA-256 attendu", () => {
    // sha256('{"a":1}')
    assert.equal(computeProofHash({ a: 1 }), "015abd7f5cc57a2dd94b7590f04ad8084273905ee33ec5cebeae62276a97f862");
  });

  it("rejette NaN, Infinity, undefined, fonctions, symboles et valeurs non JSON", () => {
    const bad = [
      NaN,
      Infinity,
      -Infinity,
      undefined,
      () => 1,
      Symbol("s"),
      10n,
      { a: undefined },
      { a: { b: NaN } },
      [1, undefined],
      [Infinity],
      { f() {} },
      { s: Symbol("x") },
      { d: new Date(0) },
      new Map(),
      { [Symbol("k")]: 1 },
    ];
    for (const value of bad) {
      assertValidationError(() => canonicalize(value));
      assertValidationError(() => computeProofHash(value));
    }
    const cyclic = { a: 1 };
    cyclic.self = cyclic;
    assertValidationError(() => canonicalize(cyclic));
  });
});

describe("assertDataSourceAdapter et deepFreeze", () => {
  const valid = {
    id: "ext",
    version: "2.0.0",
    getDatasetMetadata: async () => ({}),
    listCases: async () => [],
    getCaseSnapshot: async () => null,
  };

  it("accepte un adaptateur conforme", () => {
    assert.equal(assertDataSourceAdapter(valid), valid);
  });

  it("rejette les adaptateurs incomplets", () => {
    assertValidationError(() => assertDataSourceAdapter(null), "adapter");
    assertValidationError(() => assertDataSourceAdapter("adapter"), "adapter");
    assertValidationError(() => assertDataSourceAdapter({ ...valid, id: "" }), "id");
    assertValidationError(() => assertDataSourceAdapter({ ...valid, id: 42 }), "id");
    assertValidationError(() => assertDataSourceAdapter({ ...valid, version: undefined }), "version");
    assertValidationError(() => assertDataSourceAdapter({ ...valid, getDatasetMetadata: "x" }), "getDatasetMetadata");
    assertValidationError(() => assertDataSourceAdapter({ ...valid, listCases: undefined }), "listCases");
    assertValidationError(() => assertDataSourceAdapter({ ...valid, getCaseSnapshot: {} }), "getCaseSnapshot");
  });

  it("deepFreeze gèle récursivement objets et tableaux", () => {
    const value = deepFreeze({ a: [{ b: 1 }], c: { d: { e: [] } } });
    assert.ok(Object.isFrozen(value));
    assert.ok(Object.isFrozen(value.a));
    assert.ok(Object.isFrozen(value.a[0]));
    assert.ok(Object.isFrozen(value.c.d.e));
    assert.equal(deepFreeze(5), 5);
  });
});

describe("adaptateur externe personnalisé", () => {
  function createExternalAdapter() {
    const records = deepFreeze([
      { id: "A", site: "Nord", code: "X1", periode: 2020, montant: 10.5 },
      { id: "B", site: "Nord", code: "X2", periode: 2021, montant: 4.25 },
      { id: "C", site: "Sud", code: "X1", periode: 2020, montant: 10.5 },
    ]);
    const caseDef = deepFreeze({
      caseId: "ext-total",
      title: "Total externe",
      unit: "k€",
      ruleType: "sum_deduplicate",
      config: { valueField: "montant", recordIdField: "id", uniqueKeyFields: ["code", "periode"], galleryField: "site" },
    });
    return {
      id: "external-erp",
      version: "0.1.0",
      async getDatasetMetadata() {
        return { datasetId: "erp-2026", label: "ERP", isDemoDataset: false, period: "2020–2021", sourceRevision: "erp-r42" };
      },
      async listCases() {
        return [caseDef];
      },
      async getCaseSnapshot(caseId) {
        return caseId === caseDef.caseId ? deepFreeze({ caseDef, records, sourceRevision: "erp-r42" }) : null;
      },
    };
  }

  it("fonctionne sans aucune donnée Musée", async () => {
    const adapter = assertDataSourceAdapter(createExternalAdapter());
    const meta = await adapter.getDatasetMetadata();
    const snapshot = await adapter.getCaseSnapshot("ext-total");
    const replay = replayCase(snapshot, meta, { now: FIXED_NOW });
    assert.equal(replay.comparison.initialValue, 25.25);
    assert.equal(replay.comparison.estimatedCorrectedValue, 14.75);
    assert.equal(replay.comparison.delta, -10.5);
    assert.equal(replay.comparison.deltaPercent, -41.58);
    assert.equal(replay.comparison.unit, "k€");
    assert.deepEqual(replay.anomaly.faultyRecords.map((f) => [f.recordId, f.duplicateOf]), [["C", "A"]]);
    assert.equal(replay.reproducibility.sourceRevision, "erp-r42");
    assert.match(replay.comparison.distinctNumericNote, /^2 fiches chiffrées sur 2 enregistrements uniques\.$/);
    const proof = computeProof(snapshot, meta);
    assert.deepEqual(proof.calculation.breakdownByGallery.map((g) => [g.gallery, g.rawSum, g.correctedSum]), [
      ["Nord", 14.75, 14.75],
      ["Sud", 10.5, 0],
    ]);
    assert.equal(await adapter.getCaseSnapshot("inconnu"), null);
  });
});

describe("replayCustom", () => {
  it("sum_deduplicate (configuration par défaut)", () => {
    const records = [
      { recordId: "R1", exhibitCode: "E1", year: 2010, beneficiariesM: 100 },
      { recordId: "R2", exhibitCode: "E2", year: 2011, beneficiariesM: 50 },
      { recordId: "R3", exhibitCode: "E1", year: 2010, beneficiariesM: 100 },
      { recordId: "R4", exhibitCode: "E1", year: 2010, beneficiariesM: 100 },
      { recordId: "R5", exhibitCode: "E3", year: 2012, beneficiariesM: null },
    ];
    const before = structuredClone(records);
    const result = replayCustom({ ruleType: "sum_deduplicate", records });
    assert.deepStrictEqual(records, before);
    assert.deepEqual(Object.keys(result).sort(), ["anomaly", "comparison", "reproducibility", "rule", "sourceDataPreserved"]);
    assert.equal(result.sourceDataPreserved, true);
    assert.equal(result.comparison.initialValue, 350);
    assert.equal(result.comparison.estimatedCorrectedValue, 150);
    assert.equal(result.comparison.delta, -200);
    assert.equal(result.comparison.deltaPercent, -57.14);
    assert.equal(result.comparison.percentBase, "initial");
    assert.deepEqual(result.anomaly.faultyRecords.map((f) => [f.recordId, f.duplicateOf]), [["R3", "R1"], ["R4", "R1"]]);
    assert.equal(result.comparison.initialRecordCount, 4);
    assert.equal(result.comparison.correctedRecordCount, 2);
    assert.match(result.comparison.distinctNumericNote, /^2 fiches chiffrées sur 3 enregistrements uniques ; R5/);
    assert.match(result.reproducibility.sourceRevision, /^custom-[0-9a-f]{16}$/);
    assert.equal(result.reproducibility.engineVersion, ENGINE_VERSION);
    assert.equal(replayCustom({ ruleType: "sum_deduplicate", records }).reproducibility.proofHash, result.reproducibility.proofHash);
  });

  it("options.caseId : absent ou null ne change pas le proofHash épinglé ; un caseId produit une empreinte distincte et stable", () => {
    const input = {
      ruleType: "sum_deduplicate",
      records: [
        { recordId: "R1", exhibitCode: "E1", year: 2010, beneficiariesM: 100 },
        { recordId: "R2", exhibitCode: "E2", year: 2011, beneficiariesM: 50 },
        { recordId: "R3", exhibitCode: "E1", year: 2010, beneficiariesM: 100 },
      ],
    };
    // Empreinte figée avant l'introduction de `options.caseId` : elle ne doit jamais bouger.
    const PINNED = "d641153f63119fe3f747247967506ed837554abebab8a3463c2e64783399432e";
    const base = replayCustom(input);
    assert.equal(base.reproducibility.proofHash, PINNED);
    assert.equal(base.reproducibility.sourceRevision, "custom-7f819ea7f9d69eda");
    assert.deepStrictEqual(replayCustom(input, {}), base);
    assert.deepStrictEqual(replayCustom(input, { caseId: null }), base);
    assert.deepStrictEqual(replayCustom(input, { caseId: undefined }), base);

    const soul = replayCustom(input, { caseId: "case-soul-counter" });
    assert.match(soul.reproducibility.proofHash, /^[0-9a-f]{64}$/);
    assert.notEqual(soul.reproducibility.proofHash, PINNED);
    assert.deepStrictEqual(replayCustom(input, { caseId: "case-soul-counter" }), soul);
    assert.notEqual(replayCustom(input, { caseId: "case-other" }).reproducibility.proofHash, soul.reproducibility.proofHash);
    // Seule l'empreinte dépend du caseId : le calcul est inchangé.
    assert.deepStrictEqual(soul.comparison, base.comparison);
    assert.equal(soul.reproducibility.sourceRevision, base.reproducibility.sourceRevision);
  });

  it("avg_exclude_missing (valeur absente ou null, filtre de salle)", () => {
    const records = [
      { ref: 1, zone: "A", score: 10 },
      { ref: 2, zone: "A", score: null },
      { ref: 3, zone: "A" },
      { ref: 4, zone: "A", score: 5 },
      { ref: 5, zone: "B", score: 1000 },
    ];
    const frozen = deepFreeze(structuredClone(records));
    const result = replayCustom({
      ruleType: "avg_exclude_missing",
      records: frozen,
      config: { valueField: "score", recordIdField: "ref", galleryField: "zone", galleryFilter: "A", unit: "pts" },
    }, { sourceRevision: "rev-7" });
    assert.deepStrictEqual(frozen, records);
    assert.equal(result.comparison.initialValue, 3.75);
    assert.equal(result.comparison.estimatedCorrectedValue, 7.5);
    assert.equal(result.comparison.delta, 3.75);
    assert.equal(result.comparison.deltaPercent, 100);
    assert.deepEqual(result.anomaly.faultyRecords.map((f) => [f.recordId, f.issue]), [["2", "missing"], ["3", "missing"]]);
    assert.equal(result.anomaly.type, "missing");
    assert.equal(result.reproducibility.sourceRevision, "rev-7");
  });

  it("avg_exclude_missing arrondit à 2 décimales", () => {
    const result = replayCustom({
      ruleType: "avg_exclude_missing",
      records: [{ v: 1 }, { v: 1 }, { v: 2 }, { v: null }],
      config: { valueField: "v" },
    });
    assert.equal(result.comparison.initialValue, 1);
    assert.equal(result.comparison.estimatedCorrectedValue, 1.33);
    assert.equal(result.comparison.deltaPercent, 33);
    assert.deepEqual(result.anomaly.faultyRecords.map((f) => f.recordId), ["ligne-4"]);
  });

  it("sum_filter_range (période [2006, 2046] par défaut)", () => {
    const records = [
      { recordId: "P1", year: 2005, beneficiariesM: 30 },
      { recordId: "P2", year: 2006, beneficiariesM: 10 },
      { recordId: "P3", year: 2046, beneficiariesM: 20 },
      { recordId: "P4", year: 2047, beneficiariesM: 40 },
      { recordId: "P5", year: 2030, beneficiariesM: 0.1 },
      { recordId: "P6", year: 2031, beneficiariesM: 0.2 },
    ];
    const result = replayCustom({ ruleType: "sum_filter_range", records });
    assert.equal(result.comparison.initialValue, 100.3);
    assert.equal(result.comparison.estimatedCorrectedValue, 30.3);
    assert.equal(result.comparison.delta, -70);
    assert.equal(result.comparison.deltaPercent, -69.79);
    assert.deepEqual(result.anomaly.faultyRecords.map((f) => [f.recordId, f.issue]), [["P1", "out_of_range"], ["P4", "out_of_range"]]);
    assert.equal(result.anomaly.type, "out_of_range");
    assert.deepEqual(result.rule.config.minYear, 2006);
    assert.deepEqual(result.rule.config.maxYear, 2046);

    const custom = replayCustom({ ruleType: "sum_filter_range", records, config: { minYear: 2000, maxYear: 2100 } });
    assert.equal(custom.anomaly.faultyRecords.length, 0);
    assert.equal(custom.anomaly.severity, "none");
    assert.equal(custom.comparison.delta, 0);
    assert.equal(custom.comparison.deltaPercent, 0);
  });

  it("renvoie deltaPercent null si le résultat initial est nul", () => {
    const result = replayCustom({
      ruleType: "sum_filter_range",
      records: [{ year: 2000, beneficiariesM: 0 }, { year: 2010, beneficiariesM: 0 }],
    });
    assert.equal(result.comparison.deltaPercent, null);
    assert.equal(result.comparison.delta, 0);
  });

  it("valide strictement les entrées", () => {
    const ok = [{ recordId: "R1", exhibitCode: "E", year: 2010, beneficiariesM: 1 }];
    assertValidationError(() => replayCustom(null), "body");
    assertValidationError(() => replayCustom([]), "body");
    assertValidationError(() => replayCustom({ ruleType: "median", records: ok }), "ruleType");
    assertValidationError(() => replayCustom({ records: ok }), "ruleType");
    assertValidationError(() => replayCustom({ ruleType: "sum_deduplicate", records: ok, extra: 1 }), "extra");
    assertValidationError(() => replayCustom({ ruleType: "sum_deduplicate", records: [] }), "records");
    assertValidationError(() => replayCustom({ ruleType: "sum_deduplicate", records: "x" }), "records");
    assertValidationError(() => replayCustom({ ruleType: "sum_deduplicate", records: [1] }), "records[0]");
    assertValidationError(() => replayCustom({ ruleType: "sum_deduplicate", records: [null] }), "records[0]");
    assertValidationError(() => replayCustom({ ruleType: "sum_deduplicate", records: [[1]] }), "records[0]");
    assertValidationError(
      () => replayCustom({ ruleType: "sum_deduplicate", records: [{ ...ok[0], beneficiariesM: NaN }] }),
      "records[0].beneficiariesM",
    );
    assertValidationError(
      () => replayCustom({ ruleType: "sum_deduplicate", records: [{ ...ok[0], beneficiariesM: Infinity }] }),
      "records[0].beneficiariesM",
    );
    assertValidationError(
      () => replayCustom({ ruleType: "sum_deduplicate", records: [{ ...ok[0], meta: { x: -Infinity } }] }),
      "records[0].meta.x",
    );
    assertValidationError(
      () => replayCustom({ ruleType: "sum_deduplicate", records: [{ ...ok[0], beneficiariesM: "12" }] }),
      "records[0].beneficiariesM",
    );
    assertValidationError(
      () => replayCustom({ ruleType: "sum_deduplicate", records: [{ recordId: "R1", year: 2010, beneficiariesM: 1 }] }),
      "records[0].exhibitCode",
    );
    assertValidationError(
      () => replayCustom({ ruleType: "sum_filter_range", records: [{ beneficiariesM: 1 }] }),
      "records[0].year",
    );
    assertValidationError(() => replayCustom({ ruleType: "sum_deduplicate", records: ok, config: [] }), "config");
    assertValidationError(() => replayCustom({ ruleType: "sum_deduplicate", records: ok, config: { bogus: 1 } }), "config.bogus");
    assertValidationError(() => replayCustom({ ruleType: "sum_deduplicate", records: ok, config: { uniqueKeyFields: [] } }), "config.uniqueKeyFields");
    assertValidationError(() => replayCustom({ ruleType: "sum_deduplicate", records: ok, config: { valueField: "" } }), "config.valueField");
    assertValidationError(() => replayCustom({ ruleType: "sum_filter_range", records: ok, config: { minYear: 2050, maxYear: 2000 } }), "config.minYear");
    assertValidationError(() => replayCustom({ ruleType: "sum_filter_range", records: ok, config: { minYear: 2000.5 } }), "config.minYear");
    assertValidationError(() => replayCustom({ ruleType: "avg_exclude_missing", records: ok, config: { galleryFilter: "Absente" } }), "config.galleryFilter");
    assertValidationError(() => replayCustom({ ruleType: "avg_exclude_missing", records: [{ beneficiariesM: null }] }), "records");
    assertValidationError(() => replayCustom({ ruleType: "sum_deduplicate", records: ok }, { sourceRevision: 3 }), "options.sourceRevision");
    assertValidationError(() => replayCustom({ ruleType: "sum_deduplicate", records: ok }, { caseId: 3 }), "options.caseId");
    assertValidationError(() => replayCustom({ ruleType: "sum_deduplicate", records: ok }, { caseId: "" }), "options.caseId");
    assertValidationError(() => replayCustom({ ruleType: "sum_deduplicate", records: ok }, { caseId: "  " }), "options.caseId");
    assert.deepEqual([...RULE_TYPES], ["sum_deduplicate", "avg_exclude_missing", "sum_filter_range", "rank_dedupe_votes"]);
    assert.equal(engine.ANOMALY_TYPE_BY_RULE.rank_dedupe_votes, "duplicate");
  });
});

describe("rank_dedupe_votes (replayRanking)", () => {
  const ITEMS = [
    { id: "beta", title: "Béta" },
    { id: "alpha", title: "Alpha" },
  ];
  // v1 et v2 : même visiteur p1 sur Alpha (v2 est un vote répété) ; `at` dans le désordre.
  const VOTES = [
    { voteId: "v4", exhibitId: "beta", peerId: "p2", at: 400 },
    { voteId: "v2", exhibitId: "alpha", peerId: "p1", at: 200 },
    { voteId: "v3", exhibitId: "beta", peerId: "p1", at: 300 },
    { voteId: "v1", exhibitId: "alpha", peerId: "p1", at: 100 },
  ];
  const input = (overrides = {}) => ({ ruleType: "rank_dedupe_votes", items: ITEMS, records: VOTES, ...overrides });
  const strip = (rows) => rows.map(({ exhibitId, count, rank }) => [exhibitId, count, rank]);

  it("scénario v1..v4 : Alpha 2 / Béta 2 → Béta 2 / Alpha 1", () => {
    const result = replayRanking(input(), { caseId: "case-hof-ranking" });
    assert.deepEqual(Object.keys(result).sort(), [
      "anomaly",
      "comparison",
      "ignoredRecords",
      "ranking",
      "reproducibility",
      "rule",
      "sourceDataPreserved",
    ]);
    assert.equal(result.sourceDataPreserved, true);
    assert.equal(result.rule.ruleType, "rank_dedupe_votes");
    assert.deepEqual(result.rule.config, { unit: "votes" });
    assert.deepEqual(strip(result.ranking.before), [["alpha", 2, 1], ["beta", 2, 1]]);
    assert.deepEqual(strip(result.ranking.after), [["beta", 2, 1], ["alpha", 1, 2]]);
    assert.equal(result.ranking.before[0].title, "Alpha");
    assert.equal(result.ranking.changed, true);
    assert.equal(result.anomaly.type, "duplicate");
    assert.equal(result.anomaly.severity, "high");
    assert.deepEqual(
      result.anomaly.faultyRecords.map((f) => [f.recordId, f.issue, f.duplicateOf, f.excludedValue]),
      [["v2", "duplicate", "v1", 1]],
    );
    assert.deepEqual(result.anomaly.faultyRecords[0].record, VOTES[1]);
    assert.deepEqual(
      result.anomaly.affectedReferenceRecords.map((r) => [r.recordId, r.role, r.value]),
      [["v1", "canonical", 1]],
    );
    assert.deepEqual(result.ignoredRecords, []);
    const c = result.comparison;
    assert.deepEqual(
      [c.initialValue, c.estimatedCorrectedValue, c.delta, c.deltaPercent, c.percentBase, c.unit, c.initialRecordCount, c.correctedRecordCount],
      [4, 3, -1, -25, "initial", "votes", 4, 3],
    );
    assert.match(c.impactExplanation, /v2 → v1/);
    assert.match(result.reproducibility.proofHash, /^[0-9a-f]{64}$/);
    assert.equal(result.reproducibility.sourceRevision, `votes-${result.reproducibility.proofHash.slice(0, 16)}`);
    assert.equal(result.reproducibility.engineVersion, "1.0.0");
  });

  it("égalité de `at` départagée par voteId (points de code)", () => {
    const records = [
      { voteId: "b", exhibitId: "alpha", peerId: "p", at: 5 },
      { voteId: "a", exhibitId: "alpha", peerId: "p", at: 5 },
      { voteId: "c", exhibitId: "alpha", peerId: "p", at: 1 },
    ];
    const result = replayRanking(input({ records }));
    assert.deepEqual(result.anomaly.faultyRecords.map((f) => [f.recordId, f.duplicateOf]), [["a", "c"], ["b", "c"]]);
    const tie = replayRanking(input({ records: records.slice(0, 2) }));
    assert.deepEqual(tie.anomaly.faultyRecords.map((f) => [f.recordId, f.duplicateOf]), [["b", "a"]]);
  });

  it("la clé (peerId, exhibitId) n'est pas sujette aux collisions de séparateur", () => {
    const items = [
      { id: "a", title: "A" },
      { id: "b|a", title: "B|A" },
      { id: "a|b", title: "A|B" },
    ];
    const records = [
      { voteId: "v1", exhibitId: "b|a", peerId: "a", at: 1 },
      { voteId: "v2", exhibitId: "a", peerId: "a|b", at: 2 },
      { voteId: "v3", exhibitId: "a|b", peerId: "x", at: 3 },
    ];
    const result = replayRanking({ ruleType: "rank_dedupe_votes", items, records });
    assert.equal(result.anomaly.faultyRecords.length, 0);
    assert.equal(result.anomaly.severity, "none");
    assert.equal(result.ranking.changed, false);
    assert.deepEqual(strip(result.ranking.after), [["a", 1, 1], ["a|b", 1, 1], ["b|a", 1, 1]]);
  });

  it("isole les votes sur pièce inconnue dans ignoredRecords", () => {
    const records = [...VOTES, { voteId: "v9", exhibitId: "ghost", peerId: "p1", at: 50 }];
    const result = replayRanking(input({ records }));
    assert.deepEqual(result.ignoredRecords.map((r) => [r.recordId, r.issue]), [["v9", "unknown_item"]]);
    assert.equal(result.ignoredRecords[0].record.exhibitId, "ghost");
    assert.equal(result.comparison.initialValue, 4);
    assert.equal(result.comparison.estimatedCorrectedValue, 3);
    assert.ok(!result.ranking.before.some((r) => r.exhibitId === "ghost"));
  });

  it("accepte records: [] (classement à 0 vote, deltaPercent null)", () => {
    const result = replayRanking(input({ records: [] }));
    assert.deepEqual(strip(result.ranking.before), [["alpha", 0, 1], ["beta", 0, 1]]);
    assert.deepEqual(result.ranking.after, result.ranking.before);
    assert.equal(result.ranking.changed, false);
    assert.equal(result.comparison.initialValue, 0);
    assert.equal(result.comparison.delta, 0);
    assert.equal(result.comparison.deltaPercent, null);
    assert.equal(result.anomaly.severity, "none");
    assert.deepEqual(result.anomaly.faultyRecords, []);
  });

  it("rangs compétition 1, 1, 3", () => {
    const items = [{ id: "a", title: "A" }, { id: "b", title: "B" }, { id: "c", title: "C" }];
    const records = [
      { voteId: "1", exhibitId: "a", peerId: "p1", at: 1 },
      { voteId: "2", exhibitId: "b", peerId: "p1", at: 2 },
    ];
    const result = replayRanking({ ruleType: "rank_dedupe_votes", items, records, config: { unit: "voix" } });
    assert.deepEqual(strip(result.ranking.after), [["a", 1, 1], ["b", 1, 1], ["c", 0, 3]]);
    assert.equal(result.comparison.unit, "voix");
  });

  it("proofHash indépendant de l'ordre d'entrée, sensible au caseId et aux données", () => {
    const a = replayRanking(input(), { caseId: "case-hof-ranking" });
    const b = replayRanking(input({ items: [...ITEMS].reverse(), records: [...VOTES].reverse() }), { caseId: "case-hof-ranking" });
    assert.equal(a.reproducibility.proofHash, b.reproducibility.proofHash);
    assert.deepEqual(a, b);
    assert.notEqual(replayRanking(input()).reproducibility.proofHash, a.reproducibility.proofHash);
    const other = replayRanking(input({ records: VOTES.slice(0, 3) }), { caseId: "case-hof-ranking" });
    assert.notEqual(other.reproducibility.proofHash, a.reproducibility.proofHash);
    assert.equal(replayRanking(input(), { sourceRevision: "rev-1" }).reproducibility.sourceRevision, "rev-1");
  });

  it("ne mute jamais les entrées (y compris gelées)", () => {
    const frozen = deepFreeze(structuredClone(input()));
    const before = structuredClone(frozen);
    const result = replayRanking(frozen);
    assert.deepStrictEqual(frozen, before);
    assert.equal(result.sourceDataPreserved, true);
    result.anomaly.faultyRecords[0].record.at = -1;
    assert.equal(frozen.records[1].at, 200);
  });

  it("replayCustom délègue à replayRanking", () => {
    const direct = replayRanking(input(), { sourceRevision: "rev-x" });
    const viaCustom = replayCustom(input(), { sourceRevision: "rev-x" });
    assert.deepEqual(viaCustom, direct);
  });

  it("valide strictement les entrées (422 VALIDATION_ERROR)", () => {
    assertValidationError(() => replayRanking(null), "body");
    assertValidationError(() => replayRanking(input({ ruleType: "sum_deduplicate" })), "ruleType");
    assertValidationError(() => replayRanking(input({ extra: 1 })), "extra");
    assertValidationError(() => replayCustom(input({ extra: 1 })), "extra");
    assertValidationError(() => replayRanking(input({ config: [] })), "config");
    assertValidationError(() => replayRanking(input({ config: { bogus: 1 } })), "config.bogus");
    assertValidationError(() => replayRanking(input({ config: { unit: "" } })), "config.unit");
    assertValidationError(() => replayRanking(input({ items: [] })), "items");
    assertValidationError(() => replayRanking(input({ items: "x" })), "items");
    assertValidationError(() => replayRanking(input({ items: [null] })), "items[0]");
    assertValidationError(() => replayRanking(input({ items: [{ id: "", title: "T" }] })), "items[0].id");
    assertValidationError(() => replayRanking(input({ items: [{ id: "a" }] })), "items[0].title");
    assertValidationError(() => replayRanking(input({ items: [{ id: "a", title: "A", room: 1 }] })), "items[0].room");
    assertValidationError(() => replayRanking(input({ items: [...ITEMS, { id: "alpha", title: "Bis" }] })), "items[2].id");
    assertValidationError(() => replayRanking(input({ records: undefined })), "records");
    assertValidationError(() => replayRanking(input({ records: {} })), "records");
    const vote = { voteId: "v", exhibitId: "alpha", peerId: "p", at: 1 };
    assertValidationError(() => replayRanking(input({ records: [{ ...vote, voteId: 7 }] })), "records[0].voteId");
    assertValidationError(() => replayRanking(input({ records: [{ ...vote, peerId: " " }] })), "records[0].peerId");
    assertValidationError(() => replayRanking(input({ records: [{ ...vote, exhibitId: null }] })), "records[0].exhibitId");
    assertValidationError(() => replayRanking(input({ records: [{ ...vote, at: -1 }] })), "records[0].at");
    assertValidationError(() => replayRanking(input({ records: [{ ...vote, at: 1.5 }] })), "records[0].at");
    assertValidationError(() => replayRanking(input({ records: [{ ...vote, at: "1" }] })), "records[0].at");
    assertValidationError(() => replayRanking(input({ records: [{ ...vote, at: NaN }] })), "records[0].at");
    assertValidationError(() => replayRanking(input({ records: [{ ...vote, at: Infinity }] })), "records[0].at");
    assertValidationError(() => replayRanking(input({ records: [{ ...vote, at: undefined }] })), "records[0].at");
    assertValidationError(() => replayRanking(input({ records: [{ ...vote, weight: 2 }] })), "records[0].weight");
    assertValidationError(() => replayRanking(input({ records: [vote, { ...vote, at: 2 }] })), "records[1].voteId");
    assertValidationError(() => replayRanking(input(), { caseId: "" }), "options.caseId");
    assertValidationError(() => replayRanking(input(), { sourceRevision: 3 }), "options.sourceRevision");
  });

  it("rank_dedupe_votes n'est pas utilisable comme règle de cas d'adaptateur", async () => {
    const { meta, snapshot } = await loadDemo("case-dup-arnm");
    const bad = structuredClone(snapshot);
    bad.caseDef.ruleType = "rank_dedupe_votes";
    assertValidationError(() => replayCase(bad, meta, { now: FIXED_NOW }), "caseSnapshot.caseDef.ruleType");
  });
});
