import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { createService } from "../src/app.js";
import { loadAdapter, loadConfig, toImportSpecifier } from "../src/config.js";
import { HttpError, toErrorResponse } from "../src/errors.js";
import { createStore } from "../src/store/index.js";
import { EngineValidationError, replayRanking } from "../../engine/src/index.js";
import { createMuseumDemoAdapter } from "../../engine/src/datasets/museum-demo-adapter.js";

const SERVER_ENTRY = fileURLToPath(new URL("../src/server.js", import.meta.url));
const OPENAPI_PATH = fileURLToPath(new URL("../openapi.json", import.meta.url));
const tempDirs = [];

function makeTempDir(prefix = "dd-service-") {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

/** Horloge déterministe strictement croissante (1 s par appel). */
function steppingClock(start = "2026-12-03T21:00:00.000Z") {
  let t = Date.parse(start);
  return () => {
    const d = new Date(t);
    t += 1000;
    return d;
  };
}

async function startService({ driver = "sqlite", dataPath, adapter, ...options } = {}) {
  const dir = dataPath ? null : makeTempDir();
  const path = dataPath ?? join(dir, driver === "sqlite" ? "decisions.sqlite" : "decisions.json");
  const storage = await createStore({ driver, dataPath: path });
  const service = createService({
    adapter: adapter ?? createMuseumDemoAdapter(),
    storage,
    clock: steppingClock(),
    onError: () => {},
    ...options,
  });
  const server = createServer(service.handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  let stopped = false;
  return {
    base,
    dataPath: path,
    storage,
    async stop() {
      if (stopped) return;
      stopped = true;
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      });
      await service.close();
    },
  };
}

async function api(base, path, { method = "GET", body, headers = {}, raw } = {}) {
  const init = { method, headers: { ...headers } };
  if (raw !== undefined) init.body = raw;
  else if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers["Content-Type"] ??= "application/json";
  }
  const res = await fetch(base + path, init);
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text === "" ? undefined : JSON.parse(text) };
}

function assertError(res, status, code) {
  assert.equal(res.status, status, JSON.stringify(res.body));
  assert.equal(res.body.error.code, code);
  assert.equal(typeof res.body.error.message, "string");
}

/* ================================================================== */

describe("service HTTP (SQLite)", () => {
  let svc;
  before(async () => {
    svc = await startService({ driver: "sqlite" });
  });
  after(async () => {
    await svc.stop();
  });

  test("GET /api/v1/health", async () => {
    const res = await api(svc.base, "/api/v1/health");
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /^application\/json; charset=utf-8/);
    assert.ok(res.headers.get("x-request-id"));
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    assert.equal(res.body.status, "ok");
    assert.equal(res.body.service, "data-detective-service");
    assert.equal(res.body.version, "1.0.0");
    assert.equal(res.body.engineVersion, "1.0.0");
    assert.equal(res.body.storageDriver, "sqlite");
    assert.deepEqual(res.body.adapter, { id: "museum-demo", version: "1.0.0" });
    assert.deepEqual(res.body.dataset, {
      datasetId: "musee-humanite-2006-2046-demo-v1",
      label: "Jeu de démonstration — Musée des réussites de l'Humanité (2006–2046)",
      isDemoDataset: true,
      period: "2006–2046",
      sourceRevision: "demo-v1-2026-12-03",
    });
    assert.ok(!Number.isNaN(Date.parse(res.body.timestamp)));
  });

  test("GET /api/v1/cases : deux cas non revus avec valeurs exactes", async () => {
    const res = await api(svc.base, "/api/v1/cases");
    assert.equal(res.status, 200);
    assert.equal(res.body.dataset.datasetId, "musee-humanite-2006-2046-demo-v1");
    const byId = Object.fromEntries(res.body.cases.map((c) => [c.caseId, c]));
    assert.deepEqual(Object.keys(byId).sort(), ["case-dup-arnm", "case-missing-geotherm"]);
    const dup = byId["case-dup-arnm"];
    assert.equal(dup.kpiId, "kpi-beneficiaries-total");
    assert.equal(dup.ruleType, "sum_deduplicate");
    assert.equal(dup.anomalyType, "duplicate");
    assert.equal(dup.initialValue, 3400);
    assert.equal(dup.estimatedCorrectedValue, 2550);
    assert.equal(dup.delta, -850);
    assert.equal(dup.deltaPercent, -25);
    assert.equal(dup.percentBase, "initial");
    assert.equal(dup.effectiveStatus, "unreviewed");
    assert.equal(dup.effectiveValue, 3400);
    assert.equal(dup.latestDecision, null);
    assert.equal(dup.decisionCount, 0);
    assert.match(dup.proofHash, /^[0-9a-f]{64}$/);
    const geo = byId["case-missing-geotherm"];
    assert.equal(geo.ruleType, "avg_exclude_missing");
    assert.equal(geo.anomalyType, "missing");
    assert.equal(geo.initialValue, 210);
    assert.equal(geo.estimatedCorrectedValue, 280);
    assert.equal(geo.delta, 70);
    assert.equal(geo.deltaPercent, 33.33);
    assert.equal(geo.effectiveValue, 210);
    for (const c of res.body.cases) {
      for (const key of ["title", "galleryScope", "unit", "unitLabel", "anomalyLabel"]) assert.equal(typeof c[key], "string", key);
    }
  });

  test("GET /api/v1/cases/:caseId/proof fusionne le CaseSummary", async () => {
    const res = await api(svc.base, "/api/v1/cases/case-dup-arnm/proof");
    assert.equal(res.status, 200);
    const { dataset, rule, calculation, sources, proofHash } = res.body;
    assert.equal(dataset.isDemoDataset, true);
    assert.equal(rule.ruleType, "sum_deduplicate");
    assert.equal(calculation.initialValue, 3400);
    assert.equal(calculation.totalSourceRecords, 9);
    assert.equal(typeof calculation.transparencyNote, "string");
    assert.ok(Array.isArray(calculation.breakdownByGallery) && calculation.breakdownByGallery.length > 0);
    assert.ok(Array.isArray(calculation.steps) && calculation.steps.length > 0);
    assert.equal(sources.length, 9);
    assert.match(proofHash, /^[0-9a-f]{64}$/);
    const c = res.body.case;
    assert.equal(c.caseId, "case-dup-arnm");
    assert.equal(c.title, "Total des bénéficiaires estimés des réussites exposées");
    assert.equal(c.initialValue, 3400);
    assert.equal(c.estimatedCorrectedValue, 2550);
    assert.equal(c.delta, -850);
    assert.equal(c.deltaPercent, -25);
    assert.equal(c.percentBase, "initial");
    assert.equal(c.effectiveValue, 3400);
    assert.equal(c.effectiveStatus, "unreviewed");
    assert.equal(c.latestDecision, null);
    assert.equal(c.decisionCount, 0);
    assert.equal(c.proofHash, proofHash);
    assert.equal(c.config, undefined);

    const missing = await api(svc.base, "/api/v1/cases/inconnu/proof");
    assertError(missing, 404, "CASE_NOT_FOUND");
  });

  test("POST /api/v1/cases/:caseId/replay : valeurs exactes et sources préservées", async () => {
    const dup = await api(svc.base, "/api/v1/cases/case-dup-arnm/replay", { method: "POST" });
    assert.equal(dup.status, 200);
    assert.equal(dup.body.caseId, "case-dup-arnm");
    assert.equal(dup.body.sourceDataPreserved, true);
    assert.ok(!Number.isNaN(Date.parse(dup.body.replayedAt)));
    assert.equal(dup.body.anomaly.type, "duplicate");
    assert.deepEqual(dup.body.anomaly.faultyRecords.map((r) => r.recordId), ["REC-008"]);
    assert.equal(dup.body.anomaly.faultyRecords[0].duplicateOf, "REC-002");
    assert.deepEqual(
      {
        initialValue: dup.body.comparison.initialValue,
        estimatedCorrectedValue: dup.body.comparison.estimatedCorrectedValue,
        delta: dup.body.comparison.delta,
        deltaPercent: dup.body.comparison.deltaPercent,
        percentBase: dup.body.comparison.percentBase,
      },
      { initialValue: 3400, estimatedCorrectedValue: 2550, delta: -850, deltaPercent: -25, percentBase: "initial" },
    );
    assert.deepEqual(Object.keys(dup.body.reproducibility).sort(), ["engineVersion", "proofHash", "sourceRevision"]);
    assert.equal(dup.body.reproducibility.sourceRevision, "demo-v1-2026-12-03");

    const geo = await api(svc.base, "/api/v1/cases/case-missing-geotherm/replay", { method: "POST", body: {} });
    assert.equal(geo.status, 200);
    assert.equal(geo.body.sourceDataPreserved, true);
    assert.equal(geo.body.anomaly.type, "missing");
    assert.deepEqual(geo.body.anomaly.faultyRecords.map((r) => r.recordId), ["REC-009"]);
    assert.equal(geo.body.comparison.initialValue, 210);
    assert.equal(geo.body.comparison.estimatedCorrectedValue, 280);
    assert.equal(geo.body.comparison.delta, 70);
    assert.equal(geo.body.comparison.deltaPercent, 33.33);
    assert.equal(geo.body.comparison.percentBase, "initial");

    // Le rejeu est reproductible : même proofHash que la preuve initiale.
    const proof = await api(svc.base, "/api/v1/cases/case-missing-geotherm/proof");
    assert.equal(proof.body.proofHash, geo.body.reproducibility.proofHash);

    assertError(await api(svc.base, "/api/v1/cases/inconnu/replay", { method: "POST" }), 404, "CASE_NOT_FOUND");
    assertError(await api(svc.base, "/api/v1/cases/case-dup-arnm/replay", { method: "POST", body: [1] }), 422, "VALIDATION_ERROR");
  });

  test("POST /api/v1/replay/custom : succès, 400, 422, aucune écriture", async () => {
    const beforeCount = (await api(svc.base, "/api/v1/decisions")).body.total;
    const records = [
      { id: "a", k: "x", v: 10 },
      { id: "b", k: "y", v: 20 },
      { id: "c", k: "x", v: 10 },
    ];
    const ok = await api(svc.base, "/api/v1/replay/custom", {
      method: "POST",
      body: { ruleType: "sum_deduplicate", records, config: { valueField: "v", recordIdField: "id", uniqueKeyFields: ["k"] } },
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.sourceDataPreserved, true);
    assert.equal(ok.body.comparison.initialValue, 40);
    assert.equal(ok.body.comparison.estimatedCorrectedValue, 30);
    assert.equal(ok.body.comparison.delta, -10);
    assert.deepEqual(ok.body.anomaly.faultyRecords.map((r) => r.recordId), ["c"]);
    assert.match(ok.body.reproducibility.proofHash, /^[0-9a-f]{64}$/);

    const badJson = await api(svc.base, "/api/v1/replay/custom", {
      method: "POST",
      raw: "{ ruleType: ",
      headers: { "Content-Type": "application/json" },
    });
    assertError(badJson, 400, "INVALID_JSON");

    const badRule = await api(svc.base, "/api/v1/replay/custom", { method: "POST", body: { ruleType: "nope", records: [] } });
    assertError(badRule, 422, "VALIDATION_ERROR");
    assert.equal(badRule.body.error.details.field, "ruleType");

    const badRecord = await api(svc.base, "/api/v1/replay/custom", {
      method: "POST",
      body: { ruleType: "avg_exclude_missing", records: [{ recordId: "r1", exhibitCode: "e", year: 2010, beneficiariesM: "abc" }] },
    });
    assertError(badRecord, 422, "VALIDATION_ERROR");
    assert.equal(badRecord.body.error.details.field, "records[0].beneficiariesM");

    assertError(await api(svc.base, "/api/v1/replay/custom", { method: "POST" }), 422, "VALIDATION_ERROR");

    const afterCount = (await api(svc.base, "/api/v1/decisions")).body.total;
    assert.equal(afterCount, beforeCount, "le rejeu générique n'écrit rien en base");
  });

  test("décision « accepted » sur case-dup-arnm puis « flagged » sur case-missing-geotherm (indépendants)", async () => {
    const accepted = await api(svc.base, "/api/v1/cases/case-dup-arnm/decisions", {
      method: "POST",
      body: { decision: "accepted", reason: "  Doublon d'import REC-008 confirmé.  ", actor: "  Jury BGH — table 3 " },
    });
    assert.equal(accepted.status, 201);
    assert.equal(accepted.body.deduplicated, false);
    const d = accepted.body.decision;
    assert.match(d.decisionId, /^dec_/);
    assert.equal(accepted.headers.get("location"), `/api/v1/decisions/${d.decisionId}`);
    assert.equal(accepted.headers.get("idempotent-replayed"), null);
    assert.equal(d.caseId, "case-dup-arnm");
    assert.equal(d.decision, "accepted");
    assert.equal(d.reason, "Doublon d'import REC-008 confirmé.");
    assert.equal(d.actor, "Jury BGH — table 3");
    assert.equal(d.initialValue, 3400);
    assert.equal(d.estimatedCorrectedValue, 2550);
    assert.equal(d.delta, -850);
    assert.match(d.proofHash, /^[0-9a-f]{64}$/);
    assert.equal(d.idempotencyKey, null);
    assert.equal(accepted.body.case.effectiveStatus, "accepted");
    assert.equal(accepted.body.case.effectiveValue, 2550);
    assert.equal(accepted.body.case.initialValue, 3400);

    const located = await api(svc.base, accepted.headers.get("location"));
    assert.equal(located.status, 200);
    assert.deepEqual(located.body.decision, d);

    const flagged = await api(svc.base, "/api/v1/cases/case-missing-geotherm/decisions", {
      method: "POST",
      body: { decision: "flagged", reason: "Valeur REC-009 à confirmer auprès de l'ADEME." },
    });
    assert.equal(flagged.status, 201);
    assert.equal(flagged.body.decision.actor, "Jury BGH");
    assert.equal(flagged.body.decision.initialValue, 210);
    assert.equal(flagged.body.decision.estimatedCorrectedValue, 280);
    assert.equal(flagged.body.case.effectiveStatus, "flagged");
    assert.equal(flagged.body.case.effectiveValue, 210);

    const cases = await api(svc.base, "/api/v1/cases");
    const byId = Object.fromEntries(cases.body.cases.map((c) => [c.caseId, c]));
    assert.equal(byId["case-dup-arnm"].effectiveStatus, "accepted");
    assert.equal(byId["case-dup-arnm"].effectiveValue, 2550);
    assert.equal(byId["case-dup-arnm"].decisionCount, 1);
    assert.equal(byId["case-dup-arnm"].latestDecision.decisionId, d.decisionId);
    assert.equal(byId["case-missing-geotherm"].effectiveStatus, "flagged");
    assert.equal(byId["case-missing-geotherm"].effectiveValue, 210);
    assert.equal(byId["case-missing-geotherm"].decisionCount, 1);

    const proof = await api(svc.base, "/api/v1/cases/case-dup-arnm/proof");
    assert.equal(proof.body.case.effectiveStatus, "accepted");
    assert.equal(proof.body.case.effectiveValue, 2550);
    assert.equal(proof.body.case.decisionCount, 1);
    assert.equal(proof.body.case.latestDecision.decisionId, d.decisionId);

    const caseHistory = await api(svc.base, "/api/v1/cases/case-dup-arnm/decisions");
    assert.equal(caseHistory.status, 200);
    assert.equal(caseHistory.body.caseId, "case-dup-arnm");
    assert.equal(caseHistory.body.total, 1);
    assert.equal(caseHistory.body.latestDecision.decisionId, d.decisionId);

    const all = await api(svc.base, "/api/v1/decisions");
    assert.equal(all.body.total, 2);
    assert.equal(all.body.decisions[0].caseId, "case-missing-geotherm", "tri du plus récent au plus ancien");
    const filtered = await api(svc.base, "/api/v1/decisions?caseId=case-missing-geotherm");
    assert.equal(filtered.body.total, 1);
    assert.equal(filtered.body.decisions[0].decision, "flagged");

    assertError(await api(svc.base, "/api/v1/cases/inconnu/decisions"), 404, "CASE_NOT_FOUND");
    assertError(
      await api(svc.base, "/api/v1/cases/inconnu/decisions", { method: "POST", body: { decision: "accepted", reason: "Motif valable" } }),
      404,
      "CASE_NOT_FOUND",
    );
    assertError(await api(svc.base, "/api/v1/decisions/dec_inconnue"), 404, "DECISION_NOT_FOUND");
  });

  test("idempotence : Idempotency-Key → 200 + Idempotent-Replayed, y compris sous Promise.all", async () => {
    const body = { decision: "flagged", reason: "Vérification concurrente du doublon." };
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        api(svc.base, "/api/v1/cases/case-dup-arnm/decisions", { method: "POST", body, headers: { "Idempotency-Key": "jury-key-001" } }),
      ),
    );
    const created = results.filter((r) => r.status === 201);
    const replayed = results.filter((r) => r.status === 200);
    assert.equal(created.length, 1, "une seule création");
    assert.equal(replayed.length, 5);
    for (const r of replayed) {
      assert.equal(r.headers.get("idempotent-replayed"), "true");
      assert.equal(r.body.deduplicated, true);
      assert.equal(r.body.decision.decisionId, created[0].body.decision.decisionId);
      assert.equal(r.body.decision.idempotencyKey, "jury-key-001");
    }
    const history = await api(svc.base, "/api/v1/cases/case-dup-arnm/decisions");
    assert.equal(history.body.decisions.filter((x) => x.idempotencyKey === "jury-key-001").length, 1);

    // Même clé, motif équivalent après normalisation (casse/espaces) → toujours dédupliqué.
    const normalized = await api(svc.base, "/api/v1/cases/case-dup-arnm/decisions", {
      method: "POST",
      body: { decision: "flagged", reason: "  vérification   CONCURRENTE du doublon. " },
      headers: { "Idempotency-Key": "jury-key-001" },
    });
    assert.equal(normalized.status, 200);

    // L'en-tête est prioritaire sur body.idempotencyKey.
    const viaBody = await api(svc.base, "/api/v1/cases/case-dup-arnm/decisions", {
      method: "POST",
      body: { ...body, idempotencyKey: "autre-cle" },
      headers: { "Idempotency-Key": "jury-key-001" },
    });
    assert.equal(viaBody.status, 200);
    assert.equal(viaBody.body.decision.idempotencyKey, "jury-key-001");

    // Clé passée dans le corps uniquement.
    const bodyKey1 = await api(svc.base, "/api/v1/cases/case-missing-geotherm/decisions", {
      method: "POST",
      body: { decision: "accepted", reason: "Exclusion de REC-009 validée.", idempotencyKey: "body-key-1" },
    });
    assert.equal(bodyKey1.status, 201);
    const bodyKey2 = await api(svc.base, "/api/v1/cases/case-missing-geotherm/decisions", {
      method: "POST",
      body: { decision: "accepted", reason: "Exclusion de REC-009 validée.", idempotencyKey: "body-key-1" },
    });
    assert.equal(bodyKey2.status, 200);
    assert.equal(bodyKey2.headers.get("idempotent-replayed"), "true");
  });

  test("conflit 409 IDEMPOTENCY_CONFLICT : même clé, contenu différent", async () => {
    const first = await api(svc.base, "/api/v1/cases/case-dup-arnm/decisions", {
      method: "POST",
      body: { decision: "accepted", reason: "Correction validée par le jury." },
      headers: { "Idempotency-Key": "conflict-key" },
    });
    assert.equal(first.status, 201);
    const conflict = await api(svc.base, "/api/v1/cases/case-dup-arnm/decisions", {
      method: "POST",
      body: { decision: "flagged", reason: "Correction validée par le jury." },
      headers: { "Idempotency-Key": "conflict-key" },
    });
    assertError(conflict, 409, "IDEMPOTENCY_CONFLICT");
    assert.equal(conflict.body.error.details.idempotencyKey, "conflict-key");

    // La même clé reste utilisable sur un autre cas (portée = cas).
    const otherCase = await api(svc.base, "/api/v1/cases/case-missing-geotherm/decisions", {
      method: "POST",
      body: { decision: "flagged", reason: "Clé réutilisée sur un autre cas." },
      headers: { "Idempotency-Key": "conflict-key" },
    });
    assert.equal(otherCase.status, 201);
  });

  test("déduplication sans clé de la dernière décision identique", async () => {
    const path = "/api/v1/cases/case-dup-arnm/decisions";
    const countBefore = (await api(svc.base, path)).body.total;
    const a = await api(svc.base, path, { method: "POST", body: { decision: "accepted", reason: "Dédup sans clé : motif A.", actor: "Alice" } });
    assert.equal(a.status, 201);
    const again = await api(svc.base, path, { method: "POST", body: { decision: "accepted", reason: "  dédup SANS clé :  motif a. ", actor: " alice " } });
    assert.equal(again.status, 200);
    assert.equal(again.headers.get("idempotent-replayed"), "true");
    assert.equal(again.body.deduplicated, true);
    assert.equal(again.body.decision.decisionId, a.body.decision.decisionId);
    const b = await api(svc.base, path, { method: "POST", body: { decision: "flagged", reason: "Dédup sans clé : motif B.", actor: "Alice" } });
    assert.equal(b.status, 201);
    // Retour à A : ce n'est plus la dernière décision → nouvelle entrée.
    const aBack = await api(svc.base, path, { method: "POST", body: { decision: "accepted", reason: "Dédup sans clé : motif A.", actor: "Alice" } });
    assert.equal(aBack.status, 201);
    const history = await api(svc.base, path);
    assert.equal(history.body.total, countBefore + 3);
    assert.equal(history.body.latestDecision.decisionId, aBack.body.decision.decisionId);
    assert.equal(history.body.decisions[0].decisionId, aBack.body.decision.decisionId);
    assert.equal(history.body.decisions[1].decisionId, b.body.decision.decisionId);
  });

  test("séquence A -> B -> A avec Idempotency-Key distinctes et déduplication consécutive", async () => {
    const path = "/api/v1/cases/case-missing-geotherm/decisions";
    const countBefore = (await api(svc.base, path)).body.total;
    const a1 = await api(svc.base, path, {
      method: "POST",
      body: { decision: "accepted", reason: "Séquence A-B-A : motif A." },
      headers: { "Idempotency-Key": "aba-key-1" },
    });
    assert.equal(a1.status, 201);
    assert.equal(a1.body.case.effectiveStatus, "accepted");

    // Répétition immédiate avec une nouvelle clé : dédupliquée (pas de doublon consécutif).
    const a1Repeat = await api(svc.base, path, {
      method: "POST",
      body: { decision: "accepted", reason: "Séquence A-B-A : motif A." },
      headers: { "Idempotency-Key": "aba-key-1-bis" },
    });
    assert.equal(a1Repeat.status, 200);
    assert.equal(a1Repeat.headers.get("idempotent-replayed"), "true");
    assert.equal(a1Repeat.body.deduplicated, true);

    const b = await api(svc.base, path, {
      method: "POST",
      body: { decision: "flagged", reason: "Séquence A-B-A : motif B." },
      headers: { "Idempotency-Key": "aba-key-2" },
    });
    assert.equal(b.status, 201);
    assert.equal(b.body.case.effectiveStatus, "flagged");

    const a2 = await api(svc.base, path, {
      method: "POST",
      body: { decision: "accepted", reason: "Séquence A-B-A : motif A." },
      headers: { "Idempotency-Key": "aba-key-3" },
    });
    assert.equal(a2.status, 201);
    assert.equal(a2.body.deduplicated, false);
    assert.equal(a2.body.case.effectiveStatus, "accepted");
    assert.equal((await api(svc.base, path)).body.total, countBefore + 3);
  });

  test("validation 422 des décisions", async () => {
    const path = "/api/v1/cases/case-dup-arnm/decisions";
    const cases = [
      [{ decision: "maybe", reason: "Motif valable" }, "decision"],
      [{ reason: "Motif valable" }, "decision"],
      [{ decision: "accepted" }, "reason"],
      [{ decision: "accepted", reason: "  abc  " }, "reason"],
      [{ decision: "accepted", reason: "x".repeat(1001) }, "reason"],
      [{ decision: "accepted", reason: 12345 }, "reason"],
      [{ decision: "accepted", reason: "Motif valable", actor: "a".repeat(121) }, "actor"],
      [{ decision: "accepted", reason: "Motif valable", actor: 42 }, "actor"],
      [{ decision: "accepted", reason: "Motif valable", idempotencyKey: 7 }, "idempotencyKey"],
      [["accepted"], "body"],
    ];
    for (const [body, field] of cases) {
      const res = await api(svc.base, path, { method: "POST", body });
      assertError(res, 422, "VALIDATION_ERROR");
      assert.equal(res.body.error.details.field, field, JSON.stringify(body));
    }
    const emptyHeaderKey = await api(svc.base, path, {
      method: "POST",
      body: { decision: "accepted", reason: "Motif valable" },
      headers: { "Idempotency-Key": "   " },
    });
    assertError(emptyHeaderKey, 422, "VALIDATION_ERROR");
    assert.equal(emptyHeaderKey.body.error.details.field, "Idempotency-Key");
    const emptyBody = await api(svc.base, path, { method: "POST" });
    assertError(emptyBody, 422, "VALIDATION_ERROR");
    // Exactement 5 et 1000 caractères après trim : acceptés.
    assert.equal((await api(svc.base, path, { method: "POST", body: { decision: "flagged", reason: " 12345 " } })).status, 201);
    assert.equal((await api(svc.base, path, { method: "POST", body: { decision: "flagged", reason: "é".repeat(1000) } })).status, 201);
  });

  test("erreurs HTTP : 400, 404, 405, 413, 415", async () => {
    const invalid = await api(svc.base, "/api/v1/cases/case-dup-arnm/decisions", {
      method: "POST",
      raw: '{"decision": "accepted",',
      headers: { "Content-Type": "application/json" },
    });
    assertError(invalid, 400, "INVALID_JSON");

    assertError(await api(svc.base, "/api/v1/nope"), 404, "ROUTE_NOT_FOUND");
    assertError(await api(svc.base, "/"), 404, "ROUTE_NOT_FOUND");

    const notAllowed = await api(svc.base, "/api/v1/health", { method: "DELETE" });
    assertError(notAllowed, 405, "METHOD_NOT_ALLOWED");
    assert.equal(notAllowed.headers.get("allow"), "GET, OPTIONS");
    const replayGet = await api(svc.base, "/api/v1/cases/case-dup-arnm/replay");
    assertError(replayGet, 405, "METHOD_NOT_ALLOWED");
    assert.equal(replayGet.headers.get("allow"), "POST, OPTIONS");
    const decisionsPut = await api(svc.base, "/api/v1/cases/case-dup-arnm/decisions", { method: "PUT", body: {} });
    assertError(decisionsPut, 405, "METHOD_NOT_ALLOWED");
    assert.equal(decisionsPut.headers.get("allow"), "GET, POST, OPTIONS");

    const tooLarge = await api(svc.base, "/api/v1/cases/case-dup-arnm/decisions", {
      method: "POST",
      body: { decision: "accepted", reason: "x".repeat(70_000) },
    });
    assertError(tooLarge, 413, "PAYLOAD_TOO_LARGE");

    // Le rejeu générique accepte un corps plus gros (512 Kio) que les décisions (64 Kio).
    const bigRecords = Array.from({ length: 900 }, (_, i) => ({ id: `r${i}`, k: `k${i}`, v: i, pad: "p".repeat(60) }));
    const bigCustom = await api(svc.base, "/api/v1/replay/custom", {
      method: "POST",
      body: { ruleType: "sum_deduplicate", records: bigRecords, config: { valueField: "v", recordIdField: "id", uniqueKeyFields: ["k"] } },
    });
    assert.equal(bigCustom.status, 200);
    const hugeCustom = await api(svc.base, "/api/v1/replay/custom", { method: "POST", raw: JSON.stringify({ pad: "x".repeat(600_000) }), headers: { "Content-Type": "application/json" } });
    assertError(hugeCustom, 413, "PAYLOAD_TOO_LARGE");

    const textPlain = await api(svc.base, "/api/v1/cases/case-dup-arnm/decisions", {
      method: "POST",
      raw: "decision=accepted",
      headers: { "Content-Type": "text/plain" },
    });
    assertError(textPlain, 415, "UNSUPPORTED_MEDIA_TYPE");
    const customText = await api(svc.base, "/api/v1/replay/custom", { method: "POST", raw: "{}", headers: { "Content-Type": "text/plain" } });
    assertError(customText, 415, "UNSUPPORTED_MEDIA_TYPE");

    // Le service répond encore normalement après ces erreurs.
    assert.equal((await api(svc.base, "/api/v1/health")).status, 200);
  });

  test("OPTIONS (pré-vol CORS) → 204", async () => {
    for (const path of ["/api/v1/cases/case-dup-arnm/decisions", "/api/v1/route-inconnue", "*"]) {
      const res = await fetch(svc.base + (path === "*" ? "/" : path), {
        method: "OPTIONS",
        headers: { Origin: "http://localhost:5173", "Access-Control-Request-Method": "POST" },
      });
      assert.equal(res.status, 204);
      assert.equal(await res.text(), "");
      assert.equal(res.headers.get("access-control-allow-origin"), "*");
      assert.equal(res.headers.get("access-control-allow-methods"), "GET, POST, OPTIONS");
      assert.equal(res.headers.get("access-control-allow-headers"), "Content-Type, Idempotency-Key");
      assert.equal(
        res.headers.get("access-control-expose-headers"),
        "Location, Content-Location, Idempotent-Replayed, X-Request-Id",
      );
      assert.ok(res.headers.get("x-request-id"));
    }
  });

  test("X-Request-Id : généré par requête ou repris s'il est fourni", async () => {
    const a = await api(svc.base, "/api/v1/health");
    const b = await api(svc.base, "/api/v1/health");
    assert.notEqual(a.headers.get("x-request-id"), b.headers.get("x-request-id"));
    const c = await api(svc.base, "/api/v1/health", { headers: { "X-Request-Id": "trace-123" } });
    assert.equal(c.headers.get("x-request-id"), "trace-123");
  });

  test("GET /api/v1/openapi.json liste toutes les routes", async () => {
    const res = await api(svc.base, "/api/v1/openapi.json");
    assert.equal(res.status, 200);
    assert.equal(res.body.openapi, "3.1.0");
    const expected = {
      "/api/v1/health": ["get"],
      "/api/v1/cases": ["get"],
      "/api/v1/cases/{caseId}/proof": ["get"],
      "/api/v1/cases/{caseId}/replay": ["post"],
      "/api/v1/replay/custom": ["post"],
      "/api/v1/cases/{caseId}/decisions": ["get", "post"],
      "/api/v1/decisions": ["get"],
      "/api/v1/decisions/{decisionId}": ["get"],
      "/api/v1/openapi.json": ["get"],
      "/api/v1/reviews": ["post"],
      "/api/v1/reviews/{reviewId}": ["get"],
      "/api/v1/reviews/{reviewId}/decisions": ["post"],
      "/api/v1/cases/{caseId}/reviews/latest": ["get"],
    };
    assert.deepEqual(Object.keys(res.body.paths).sort(), Object.keys(expected).sort());
    for (const [path, methods] of Object.entries(expected)) {
      assert.deepEqual(Object.keys(res.body.paths[path]).sort(), methods, path);
    }
    // Toutes les références internes sont résolubles.
    const text = readFileSync(OPENAPI_PATH, "utf8");
    for (const [, ref] of text.matchAll(/"\$ref": "#\/([^"]+)"/g)) {
      const target = ref.split("/").reduce((node, key) => node?.[key], res.body);
      assert.ok(target, `référence introuvable : #/${ref}`);
    }
  });
});

/* ================================================================== */

describe("CORS avec origine spécifique", () => {
  test("Vary: Origin et origine configurée", async () => {
    const svc = await startService({ driver: "json", corsOrigin: "https://jury.example" });
    try {
      const res = await api(svc.base, "/api/v1/health", { headers: { Origin: "https://jury.example" } });
      assert.equal(res.headers.get("access-control-allow-origin"), "https://jury.example");
      assert.match(res.headers.get("vary"), /Origin/);
    } finally {
      await svc.stop();
    }
  });
});

/* ================================================================== */

for (const driver of ["sqlite", "json"]) {
  describe(`persistance après fermeture et réouverture (${driver})`, () => {
    test("les décisions, l'idempotence et le statut effectif survivent au redémarrage", async () => {
      const dir = makeTempDir(`dd-persist-${driver}-`);
      const dataPath = join(dir, "nested", driver === "sqlite" ? "decisions.sqlite" : "decisions.json");

      const first = await startService({ driver, dataPath });
      const created = await api(first.base, "/api/v1/cases/case-dup-arnm/decisions", {
        method: "POST",
        body: { decision: "accepted", reason: "Persistance vérifiée avant redémarrage." },
        headers: { "Idempotency-Key": "persist-key" },
      });
      assert.equal(created.status, 201);
      const flagged = await api(first.base, "/api/v1/cases/case-missing-geotherm/decisions", {
        method: "POST",
        body: { decision: "flagged", reason: "Signalement persistant." },
      });
      assert.equal(flagged.status, 201);
      assert.equal((await api(first.base, "/api/v1/health")).body.storageDriver, driver);
      await first.stop();
      assert.ok(existsSync(dataPath));

      const second = await startService({ driver, dataPath });
      try {
        const all = await api(second.base, "/api/v1/decisions");
        assert.equal(all.body.total, 2);
        assert.deepEqual(
          all.body.decisions.map((d) => d.decisionId).sort(),
          [created.body.decision.decisionId, flagged.body.decision.decisionId].sort(),
        );
        const cases = await api(second.base, "/api/v1/cases");
        const byId = Object.fromEntries(cases.body.cases.map((c) => [c.caseId, c]));
        assert.equal(byId["case-dup-arnm"].effectiveStatus, "accepted");
        assert.equal(byId["case-dup-arnm"].effectiveValue, 2550);
        assert.equal(byId["case-missing-geotherm"].effectiveStatus, "flagged");

        const replay = await api(second.base, "/api/v1/cases/case-dup-arnm/decisions", {
          method: "POST",
          body: { decision: "accepted", reason: "Persistance vérifiée avant redémarrage." },
          headers: { "Idempotency-Key": "persist-key" },
        });
        assert.equal(replay.status, 200);
        assert.equal(replay.headers.get("idempotent-replayed"), "true");
        assert.equal(replay.body.decision.decisionId, created.body.decision.decisionId);
        const conflict = await api(second.base, "/api/v1/cases/case-dup-arnm/decisions", {
          method: "POST",
          body: { decision: "flagged", reason: "Persistance vérifiée avant redémarrage." },
          headers: { "Idempotency-Key": "persist-key" },
        });
        assertError(conflict, 409, "IDEMPOTENCY_CONFLICT");
        const dedup = await api(second.base, "/api/v1/cases/case-missing-geotherm/decisions", {
          method: "POST",
          body: { decision: "flagged", reason: "Signalement persistant." },
        });
        assert.equal(dedup.status, 200);
        assert.equal((await api(second.base, "/api/v1/decisions")).body.total, 2);
      } finally {
        await second.stop();
      }
    });
  });
}

/* ================================================================== */

describe("stockage", () => {
  test("les lignes renvoyées sont des objets ordinaires (pas de prototype nul)", async () => {
    for (const driver of ["sqlite", "json"]) {
      const dir = makeTempDir(`dd-proto-${driver}-`);
      const store = await createStore({ driver, dataPath: join(dir, `d.${driver}`) });
      try {
        const entry = {
          decisionId: "dec_1",
          caseId: "c",
          decision: "accepted",
          reason: "Motif",
          normalizedReason: "motif",
          actor: "A",
          normalizedActor: "a",
          initialValue: 1,
          estimatedCorrectedValue: 2,
          delta: 1,
          proofHash: "h",
          requestHash: "r",
          createdAt: "2026-12-03T21:00:00.000Z",
        };
        const { deduplicated, decision } = store.recordDecision(entry);
        assert.equal(deduplicated, false);
        for (const d of [decision, store.getLatestDecision("c"), ...store.listDecisions(), ...store.listDecisions({ caseId: "c" })]) {
          assert.equal(Object.getPrototypeOf(d), Object.prototype);
        }
        assert.equal(store.countDecisions("c"), 1);
        assert.equal(store.countDecisions("autre"), 0);
        assert.equal(store.getLatestDecision("autre"), null);
        assert.equal(store.getDriverName(), driver);
        assert.deepEqual(store.recordDecision({ ...entry, decisionId: "dec_2" }), { deduplicated: true, decision });
        assert.deepEqual(store.recordDecision({ ...entry, decisionId: "dec_2b", idempotencyKey: "k_dup" }), {
          deduplicated: true,
          decision,
        });
        assert.equal(
          store.recordDecision({
            ...entry,
            decisionId: "dec_3",
            decision: "flagged",
            requestHash: "r_flagged",
            idempotencyKey: "k",
            createdAt: "2026-12-03T21:00:01.000Z",
          }).deduplicated,
          false,
        );
        assert.throws(
          () => store.recordDecision({ ...entry, decisionId: "dec_4", idempotencyKey: "k", requestHash: "autre" }),
          (err) => err instanceof HttpError && err.status === 409 && err.code === "IDEMPOTENCY_CONFLICT",
        );
        assert.equal(store.countDecisions("c"), 2);
      } finally {
        store.close();
      }
    }
  });

  test("repli JSON si node:sqlite ne peut pas être importé", async () => {
    const dir = makeTempDir("dd-fallback-");
    const warnings = [];
    const store = await createStore({
      driver: "sqlite",
      dataPath: join(dir, "decisions.sqlite"),
      importSqlite: async () => {
        throw Object.assign(new Error("No such built-in module: node:sqlite"), { code: "ERR_UNKNOWN_BUILTIN_MODULE" });
      },
      onWarning: (m) => warnings.push(m),
    });
    try {
      assert.equal(store.getDriverName(), "json");
      assert.equal(store.dataPath, join(dir, "decisions.json"));
      assert.equal(warnings.length, 1);
    } finally {
      store.close();
    }
    await assert.rejects(createStore({ driver: "mongo", dataPath: join(dir, "x") }), TypeError);
  });

  test("le stockage JSON écrit de manière atomique (aucun fichier temporaire résiduel)", async () => {
    const dir = makeTempDir("dd-atomic-");
    const dataPath = join(dir, "decisions.json");
    const svc = await startService({ driver: "json", dataPath });
    try {
      for (let i = 0; i < 5; i += 1) {
        const res = await api(svc.base, "/api/v1/cases/case-dup-arnm/decisions", {
          method: "POST",
          body: { decision: i % 2 ? "flagged" : "accepted", reason: `Décision numéro ${i}` },
        });
        assert.equal(res.status, 201);
      }
    } finally {
      await svc.stop();
    }
    const parsed = JSON.parse(readFileSync(dataPath, "utf8"));
    assert.equal(parsed.decisions.length, 5);
    const { readdirSync } = await import("node:fs");
    assert.deepEqual(readdirSync(dir), ["decisions.json"]);
  });
});

/* ================================================================== */

describe("configuration et adaptateur externe", () => {
  test("loadConfig : défauts et validation", () => {
    const defaults = loadConfig({});
    assert.equal(defaults.port, 4000);
    assert.equal(defaults.host, "127.0.0.1");
    assert.equal(defaults.storageDriver, "sqlite");
    assert.ok(defaults.dataPath.endsWith(join("data", "decisions.sqlite")));
    assert.ok(isAbsolute(defaults.dataPath));
    assert.equal(defaults.corsOrigin, "*");
    assert.equal(defaults.adapterModule, "");
    const json = loadConfig({ STORAGE_DRIVER: "json", PORT: "0", CORS_ORIGIN: "https://jury.example" });
    assert.equal(json.port, 0);
    assert.ok(json.dataPath.endsWith(join("data", "decisions.json")));
    assert.equal(json.corsOrigin, "https://jury.example");
    assert.throws(() => loadConfig({ PORT: "abc" }), /PORT/);
    assert.throws(() => loadConfig({ PORT: "4000.5" }), /PORT/);
    assert.throws(() => loadConfig({ PORT: "70000" }), /PORT/);
    assert.throws(() => loadConfig({ STORAGE_DRIVER: "mongo" }), /STORAGE_DRIVER/);
  });

  test("loadAdapter : démo par défaut", async () => {
    const adapter = await loadAdapter(loadConfig({}));
    assert.equal(adapter.id, "museum-demo");
  });

  test("ADAPTER_MODULE : chemin absolu Windows et relatif via pathToFileURL, createAdapter et default", async () => {
    const dir = makeTempDir("dd-adapter-");
    const source = `
      const records = [
        { recordId: "X-1", exhibitCode: "A", year: 2010, beneficiariesM: 10, gallery: "G" },
        { recordId: "X-2", exhibitCode: "B", year: 2011, beneficiariesM: 20, gallery: "G" },
        { recordId: "X-3", exhibitCode: "A", year: 2010, beneficiariesM: 10, gallery: "G" },
      ];
      const caseDef = { caseId: "ext-case", kpiId: "kpi-ext", title: "Cas externe", galleryScope: "G", unit: "M",
        unitLabel: "millions", ruleType: "sum_deduplicate", anomalyType: "duplicate", anomalyLabel: "Doublon", config: {} };
      const make = (config) => ({
        id: "ext-adapter", version: "2.0.0", receivedConfig: config,
        async getDatasetMetadata() { return { datasetId: "ext", label: "Externe", isDemoDataset: false, period: "2010", sourceRevision: "ext-r1" }; },
        async listCases() { return [caseDef]; },
        async getCaseSnapshot(id) { return id === "ext-case" ? { caseDef, records, sourceRevision: "ext-r1" } : null; },
      });
    `;
    const factoryFile = join(dir, "factory-adapter.mjs");
    writeFileSync(factoryFile, `${source}\nexport function createAdapter(config) { return make(config); }\n`);
    const defaultFile = join(dir, "default-adapter.mjs");
    writeFileSync(defaultFile, `${source}\nexport default make({});\n`);
    const invalidFile = join(dir, "invalid-adapter.mjs");
    writeFileSync(invalidFile, "export default { id: 'broken' };\n");

    assert.ok(isAbsolute(factoryFile));
    assert.match(toImportSpecifier(factoryFile), /^file:\/\//);
    assert.equal(toImportSpecifier("some-package/adapter"), "some-package/adapter");

    const config = loadConfig({ ADAPTER_MODULE: factoryFile, STORAGE_DRIVER: "json" });
    const fromAbsolute = await loadAdapter(config);
    assert.equal(fromAbsolute.id, "ext-adapter");
    assert.equal(fromAbsolute.receivedConfig.adapterModule, factoryFile);

    let rel = relative(process.cwd(), defaultFile);
    if (!isAbsolute(rel)) {
      if (!rel.startsWith(".")) rel = `.${process.platform === "win32" ? "\\" : "/"}${rel}`;
      const fromRelative = await loadAdapter({ adapterModule: rel });
      assert.equal(fromRelative.version, "2.0.0");
    }
    const fromDefault = await loadAdapter({ adapterModule: defaultFile });
    assert.equal(fromDefault.id, "ext-adapter");

    await assert.rejects(loadAdapter({ adapterModule: invalidFile }), (err) => err instanceof EngineValidationError);

    const svc = await startService({ driver: "json", adapter: fromAbsolute });
    try {
      const health = await api(svc.base, "/api/v1/health");
      assert.deepEqual(health.body.adapter, { id: "ext-adapter", version: "2.0.0" });
      assert.equal(health.body.dataset.isDemoDataset, false);
      const cases = await api(svc.base, "/api/v1/cases");
      assert.equal(cases.body.cases.length, 1);
      assert.equal(cases.body.cases[0].initialValue, 40);
      assert.equal(cases.body.cases[0].estimatedCorrectedValue, 30);
      const replay = await api(svc.base, "/api/v1/cases/ext-case/replay", { method: "POST" });
      assert.deepEqual(replay.body.anomaly.faultyRecords.map((r) => r.recordId), ["X-3"]);
      assert.equal(replay.body.sourceDataPreserved, true);
    } finally {
      await svc.stop();
    }
  });

  test("toErrorResponse : HttpError, EngineValidationError et erreur inconnue", () => {
    assert.deepEqual(toErrorResponse(new HttpError(404, "CASE_NOT_FOUND", "x", { caseId: "c" })).body, {
      error: { code: "CASE_NOT_FOUND", message: "x", details: { caseId: "c" } },
    });
    const engine = toErrorResponse(new EngineValidationError("bad", { field: "records" }));
    assert.equal(engine.status, 422);
    assert.deepEqual(engine.body, { error: { code: "VALIDATION_ERROR", message: "bad", details: { field: "records" } } });
    const unknown = toErrorResponse(new Error("secret interne"));
    assert.equal(unknown.status, 500);
    assert.deepEqual(unknown.body, { error: { code: "INTERNAL_ERROR", message: "Erreur interne du service." } });
  });
});

/* ================================================================== */

describe("point d'entrée autonome (server.js)", () => {
  test("démarre depuis l'environnement et répond sur /api/v1/health", async () => {
    const dir = makeTempDir("dd-server-");
    const child = spawn(process.execPath, ["--no-warnings=ExperimentalWarning", SERVER_ENTRY], {
      env: { ...process.env, PORT: "0", HOST: "127.0.0.1", STORAGE_DRIVER: "json", DATA_PATH: join(dir, "decisions.json"), ADAPTER_MODULE: "" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
    let output = "";
    try {
      const base = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`démarrage trop long :\n${output}`)), 10_000);
        const onData = (chunk) => {
          output += chunk;
          const m = /http:\/\/127\.0\.0\.1:(\d+)\/api\/v1/.exec(output);
          if (m) {
            clearTimeout(timer);
            resolve(`http://127.0.0.1:${m[1]}`);
          }
        };
        child.stdout.on("data", onData);
        child.stderr.on("data", (c) => (output += c));
        child.once("exit", () => reject(new Error(`processus terminé prématurément :\n${output}`)));
      });
      const res = await api(base, "/api/v1/health");
      assert.equal(res.status, 200);
      assert.equal(res.body.storageDriver, "json");
      const created = await api(base, "/api/v1/cases/case-dup-arnm/decisions", {
        method: "POST",
        body: { decision: "accepted", reason: "Décision via le service autonome." },
      });
      assert.equal(created.status, 201);
    } finally {
      child.kill("SIGTERM");
      const { code, signal } = await exited;
      if (process.platform !== "win32") {
        assert.equal(code, 0, output);
        assert.match(output, /arrêté proprement/);
      } else {
        assert.ok(code !== null || signal !== null);
      }
    }
  });
});

/* ================================================================== */
/* Revues par instantané (rank_dedupe_votes)                            */
/* ================================================================== */

const HOF_CASE = "case-hof-ranking";
const HOF_ITEMS = [
  { id: "black-hole", title: "La première image d'un trou noir" },
  { id: "mrna", title: "Les vaccins à ARNm contre la Covid-19" },
];
const HOF_VOTES = [
  { voteId: "v1", exhibitId: "black-hole", peerId: "peer-a", at: 1000 },
  { voteId: "v2", exhibitId: "mrna", peerId: "peer-b", at: 2000 },
  { voteId: "v2-doublon-1", exhibitId: "mrna", peerId: "peer-b", at: 3000 },
];

/** Empreinte de la revue HOF, figée avant l'ouverture de /reviews aux 4 règles : elle ne doit jamais bouger. */
const HOF_PROOF_HASH = "7e1bafd2b65131f252d839037331cfda5316ad0fef09b308d241380cd9a8e0ea";

function reviewBody(overrides = {}) {
  return { caseId: HOF_CASE, ruleType: "rank_dedupe_votes", items: HOF_ITEMS, records: HOF_VOTES, ...overrides };
}

for (const driver of ["sqlite", "json"]) {
  describe(`revues /api/v1/reviews (${driver})`, () => {
    let svc;
    let dataPath;
    let firstReview;
    let firstDecision;
    let secondReview;
    before(async () => {
      dataPath = join(makeTempDir(`dd-reviews-${driver}-`), driver === "sqlite" ? "decisions.sqlite" : "decisions.json");
      svc = await startService({ driver, dataPath });
    });
    after(async () => {
      await svc.stop();
    });

    test("POST /api/v1/reviews : 201 + Location, revue adressée par contenu", async () => {
      const res = await api(svc.base, "/api/v1/reviews", { method: "POST", body: reviewBody() });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      const { review, result } = res.body;
      assert.equal(res.body.deduplicated, false);
      assert.match(review.reviewId, /^rev_[0-9a-f]{32}$/);
      assert.equal(review.reviewId, `rev_${review.proofHash.slice(0, 32)}`);
      assert.equal(res.headers.get("location"), `/api/v1/reviews/${review.reviewId}`);
      assert.deepEqual(Object.keys(review).sort(), ["caseId", "createdAt", "proofHash", "reviewId", "ruleType"]);
      assert.equal(review.caseId, HOF_CASE);
      assert.equal(review.ruleType, "rank_dedupe_votes");
      assert.equal(review.proofHash, HOF_PROOF_HASH);
      assert.equal(result.reproducibility.proofHash, review.proofHash);
      assert.deepEqual(
        result.ranking.before.map((r) => [r.exhibitId, r.count, r.rank]),
        [["mrna", 2, 1], ["black-hole", 1, 2]],
      );
      assert.deepEqual(
        result.ranking.after.map((r) => [r.exhibitId, r.count, r.rank]),
        [["black-hole", 1, 1], ["mrna", 1, 1]],
      );
      assert.equal(result.ranking.changed, true);
      assert.deepEqual(result.anomaly.faultyRecords.map((f) => [f.recordId, f.duplicateOf]), [["v2-doublon-1", "v2"]]);
      assert.equal(result.comparison.initialValue, 3);
      assert.equal(result.comparison.estimatedCorrectedValue, 2);
      assert.equal(result.comparison.delta, -1);
      assert.equal(result.comparison.deltaPercent, -33.33);
      assert.equal(res.body.latestDecision, null);
      assert.deepEqual(res.body.decisions, []);
      firstReview = review;
    });

    test("POST /api/v1/reviews : 200 idempotent pour le même instantané (ordre différent)", async () => {
      const res = await api(svc.base, "/api/v1/reviews", {
        method: "POST",
        body: reviewBody({ items: [...HOF_ITEMS].reverse(), records: [...HOF_VOTES].reverse() }),
      });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("idempotent-replayed"), "true");
      assert.equal(res.headers.get("content-location"), `/api/v1/reviews/${firstReview.reviewId}`);
      assert.equal(res.body.deduplicated, true);
      assert.deepEqual(res.body.review, firstReview);
    });

    test("POST /api/v1/reviews : validation 422 / 400", async () => {
      const cases = [
        [reviewBody({ caseId: undefined }), "caseId"],
        [reviewBody({ caseId: "" }), "caseId"],
        [reviewBody({ caseId: "   " }), "caseId"],
        [reviewBody({ caseId: "a/b" }), "caseId"],
        [reviewBody({ caseId: "x".repeat(121) }), "caseId"],
        [reviewBody({ caseId: "café" }), "caseId"],
        [reviewBody({ caseId: 42 }), "caseId"],
        [reviewBody({ caseId: "case-dup-arnm" }), "caseId"],
        [reviewBody({ ruleType: "nope" }), "ruleType"],
        [reviewBody({ ruleType: 42 }), "ruleType"],
        [reviewBody({ ruleType: undefined }), "ruleType"],
        // HOF_CASE porte déjà une revue rank_dedupe_votes : une autre règle y est refusée.
        [reviewBody({ ruleType: "sum_deduplicate" }), "ruleType"],
        // Sur un dossier vierge, une règle « records » refuse le champ « items ».
        [reviewBody({ caseId: "case-items-check", ruleType: "sum_deduplicate" }), "items"],
        [reviewBody({ items: [] }), "items"],
        [reviewBody({ records: [HOF_VOTES[0], { ...HOF_VOTES[1], voteId: "v1" }] }), "records[1].voteId"],
        [reviewBody({ records: [{ ...HOF_VOTES[0], at: -5 }] }), "records[0].at"],
        [reviewBody({ config: { bogus: true } }), "config.bogus"],
        [reviewBody({ extra: 1 }), "extra"],
        [[1, 2], "body"],
      ];
      for (const [body, field] of cases) {
        const res = await api(svc.base, "/api/v1/reviews", { method: "POST", body });
        assertError(res, 422, "VALIDATION_ERROR");
        assert.equal(res.body.error.details.field, field, JSON.stringify(body).slice(0, 80));
      }
      assert.equal((await api(svc.base, "/api/v1/reviews", { method: "POST", body: reviewBody({ caseId: "x".repeat(120) }) })).status, 201);
      assertError(await api(svc.base, "/api/v1/reviews", { method: "POST", raw: "{", headers: { "Content-Type": "application/json" } }), 400, "INVALID_JSON");
      assertError(await api(svc.base, "/api/v1/reviews"), 405, "METHOD_NOT_ALLOWED");
    });

    test("GET /api/v1/reviews/:reviewId : snapshot, résultat revérifié, 404", async () => {
      const res = await api(svc.base, `/api/v1/reviews/${firstReview.reviewId}`);
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.review, firstReview);
      assert.deepEqual(res.body.snapshot, { ruleType: "rank_dedupe_votes", items: HOF_ITEMS, records: HOF_VOTES });
      assert.equal(res.body.result.reproducibility.proofHash, firstReview.proofHash);
      assert.equal(res.body.latestDecision, null);
      assert.deepEqual(res.body.decisions, []);
      assertError(await api(svc.base, "/api/v1/reviews/rev_inconnue"), 404, "REVIEW_NOT_FOUND");
    });

    test("POST /api/v1/reviews/:reviewId/decisions : 201, 200 idempotent, 409, 422, 404", async () => {
      const path = `/api/v1/reviews/${firstReview.reviewId}/decisions`;
      const body = { decision: "accepted", reason: "Doublon de vote confirmé par le jury.", actor: "Jury BGH" };
      const created = await api(svc.base, path, { method: "POST", body, headers: { "Idempotency-Key": "hof-1" } });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const d = created.body.decision;
      assert.equal(created.headers.get("location"), `/api/v1/decisions/${d.decisionId}`);
      assert.equal(created.body.deduplicated, false);
      assert.equal(d.caseId, HOF_CASE);
      assert.equal(d.reviewId, firstReview.reviewId);
      assert.equal(d.proofHash, firstReview.proofHash);
      assert.deepEqual([d.initialValue, d.estimatedCorrectedValue, d.delta], [3, 2, -1]);
      assert.deepEqual(created.body.review, firstReview);
      assert.deepEqual(created.body.decisions, [d]);

      const replayed = await api(svc.base, path, { method: "POST", body, headers: { "Idempotency-Key": "hof-1" } });
      assert.equal(replayed.status, 200);
      assert.equal(replayed.headers.get("idempotent-replayed"), "true");
      assert.equal(replayed.headers.get("content-location"), `/api/v1/decisions/${d.decisionId}`);
      assert.equal(replayed.body.decision.decisionId, d.decisionId);

      const sameNoKey = await api(svc.base, path, { method: "POST", body: { ...body, reason: "  doublon de VOTE confirmé par le jury. " } });
      assert.equal(sameNoKey.status, 200);
      assert.equal(sameNoKey.body.deduplicated, true);

      const conflict = await api(svc.base, path, {
        method: "POST",
        body: { ...body, decision: "flagged" },
        headers: { "Idempotency-Key": "hof-1" },
      });
      assertError(conflict, 409, "IDEMPOTENCY_CONFLICT");
      assertError(await api(svc.base, path, { method: "POST", body: { decision: "accepted", reason: "ok" } }), 422, "VALIDATION_ERROR");
      assertError(await api(svc.base, path, { method: "POST", body: { decision: "maybe", reason: "Motif valide" } }), 422, "VALIDATION_ERROR");
      assertError(
        await api(svc.base, "/api/v1/reviews/rev_inconnue/decisions", { method: "POST", body }),
        404,
        "REVIEW_NOT_FOUND",
      );
      const located = await api(svc.base, `/api/v1/decisions/${d.decisionId}`);
      assert.deepEqual(located.body.decision, d);
      firstDecision = d;
    });

    test("même motif sur une nouvelle revue (nouveau proofHash) → 201", async () => {
      const records = [...HOF_VOTES, { voteId: "v4", exhibitId: "black-hole", peerId: "peer-c", at: 4000 }];
      const posted = await api(svc.base, "/api/v1/reviews", { method: "POST", body: reviewBody({ records }) });
      assert.equal(posted.status, 201);
      secondReview = posted.body.review;
      assert.notEqual(secondReview.proofHash, firstReview.proofHash);
      assert.equal(posted.body.latestDecision, null);

      const body = { decision: "accepted", reason: "Doublon de vote confirmé par le jury.", actor: "Jury BGH" };
      const res = await api(svc.base, `/api/v1/reviews/${secondReview.reviewId}/decisions`, { method: "POST", body });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      assert.equal(res.body.decision.reviewId, secondReview.reviewId);
      assert.equal(res.body.decision.proofHash, secondReview.proofHash);
      assert.notEqual(res.body.decision.decisionId, firstDecision.decisionId);
      // Même clé d'idempotence réutilisée sur une autre revue → conflit.
      assertError(
        await api(svc.base, `/api/v1/reviews/${secondReview.reviewId}/decisions`, {
          method: "POST",
          body,
          headers: { "Idempotency-Key": "hof-1" },
        }),
        409,
        "IDEMPOTENCY_CONFLICT",
      );
      // La première revue conserve son historique propre.
      const first = await api(svc.base, `/api/v1/reviews/${firstReview.reviewId}`);
      assert.deepEqual(first.body.decisions.map((x) => x.decisionId), [firstDecision.decisionId]);
      assert.equal(first.body.latestDecision.decisionId, firstDecision.decisionId);
    });

    test("GET /api/v1/cases/:caseId/reviews/latest", async () => {
      const res = await api(svc.base, `/api/v1/cases/${HOF_CASE}/reviews/latest`);
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.review, secondReview);
      assert.equal(res.body.snapshot.records.length, 4);
      assert.equal(res.body.result.reproducibility.proofHash, secondReview.proofHash);
      assert.equal(res.body.latestDecision.reviewId, secondReview.reviewId);
      assert.equal(res.body.decisions.length, 1);
      assertError(await api(svc.base, "/api/v1/cases/case-sans-revue/reviews/latest"), 404, "REVIEW_NOT_FOUND");
      assertError(await api(svc.base, "/api/v1/cases/case-dup-arnm/reviews/latest"), 404, "REVIEW_NOT_FOUND");
    });

    test("GET /api/v1/cases/:caseId/decisions sur un cas client (hors adaptateur)", async () => {
      const res = await api(svc.base, `/api/v1/cases/${HOF_CASE}/decisions`);
      assert.equal(res.status, 200);
      assert.equal(res.body.caseId, HOF_CASE);
      assert.equal(res.body.total, 2);
      assert.equal(res.body.latestDecision.reviewId, secondReview.reviewId);
      const longCase = await api(svc.base, `/api/v1/cases/${"x".repeat(120)}/decisions`);
      assert.equal(longCase.status, 200);
      assert.equal(longCase.body.total, 0);
      assertError(await api(svc.base, "/api/v1/cases/case-inconnu/decisions"), 404, "CASE_NOT_FOUND");
      const filtered = await api(svc.base, `/api/v1/decisions?reviewId=${firstReview.reviewId}`);
      assert.deepEqual(filtered.body.decisions.map((x) => x.decisionId), [firstDecision.decisionId]);
      // Les cas d'adaptateur ne sont pas affectés.
      const cases = await api(svc.base, "/api/v1/cases");
      assert.deepEqual(cases.body.cases.map((c) => c.caseId).sort(), ["case-dup-arnm", "case-missing-geotherm"]);
      assert.ok(cases.body.cases.every((c) => c.effectiveStatus === "unreviewed"));
    });

    test("les revues et décisions survivent à la fermeture / réouverture", async () => {
      await svc.stop();
      svc = await startService({ driver, dataPath });
      const latest = await api(svc.base, `/api/v1/cases/${HOF_CASE}/reviews/latest`);
      assert.equal(latest.status, 200);
      assert.deepEqual(latest.body.review, secondReview);
      assert.equal(latest.body.latestDecision.reason, "Doublon de vote confirmé par le jury.");
      const again = await api(svc.base, "/api/v1/reviews", { method: "POST", body: reviewBody() });
      assert.equal(again.status, 200);
      assert.deepEqual(again.body.review, firstReview);
      assert.equal(again.body.latestDecision.decisionId, firstDecision.decisionId);
      const replayed = await api(svc.base, `/api/v1/reviews/${firstReview.reviewId}/decisions`, {
        method: "POST",
        body: { decision: "accepted", reason: "Doublon de vote confirmé par le jury.", actor: "Jury BGH" },
        headers: { "Idempotency-Key": "hof-1" },
      });
      assert.equal(replayed.status, 200);
      assert.equal(replayed.body.decision.decisionId, firstDecision.decisionId);
      assert.equal((await api(svc.base, `/api/v1/cases/${HOF_CASE}/decisions`)).body.total, 2);
    });
  });
}

/* ================================================================== */
/* Revues sur les règles « records » (Compteur d'âmes, sum_deduplicate) */
/* ================================================================== */

const SOUL_CASE = "case-soul-counter";
const SOUL_RECORDS = [
  { recordId: "sess-a", participantHash: "p1", value: 1, gallery: "hall" },
  { recordId: "sess-b", participantHash: "p1", value: 1, gallery: "hall" },
  { recordId: "sess-c", participantHash: "p2", value: 1, gallery: "hall" },
];
const SOUL_CONFIG = {
  valueField: "value",
  recordIdField: "recordId",
  uniqueKeyFields: ["participantHash"],
  galleryField: "gallery",
  unit: "âmes",
  entityLabelSingular: "âme",
  entityLabelPlural: "âmes",
};
/** `replayCustom(snapshot, { caseId: SOUL_CASE })` : le caseId fait partie de l'empreinte. */
const SOUL_PROOF_HASH = "4ee86bb54bb0b8df29310d367ac34b68fa9ca6adcb6b4cb04b31e09ee238b617";
/** Même instantané via /replay/custom (caseId null) : empreinte historique inchangée. */
const SOUL_CUSTOM_PROOF_HASH = "c2256de4466dd98afd827c341cd2924327bad8ddc665955a6b86853dad42be5c";

const AVG_CASE = "case-avg-score";
const AVG_RECORDS = [
  { recordId: "A1", gallery: "hall", score: 4 },
  { recordId: "A2", gallery: "hall", score: null },
  { recordId: "A3", gallery: "hall", score: 2 },
];
const AVG_CONFIG = { valueField: "score", uniqueKeyFields: ["recordId"] };

function soulBody(overrides = {}) {
  return { caseId: SOUL_CASE, ruleType: "sum_deduplicate", records: SOUL_RECORDS, config: SOUL_CONFIG, ...overrides };
}

/** Altère `records` de l'instantané stocké d'une revue, directement dans le fichier de données (service arrêté). */
async function tamperReviewSnapshot(driver, dataPath, reviewId, mutate) {
  if (driver === "sqlite") {
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(dataPath);
    try {
      const row = db.prepare("SELECT payload_json FROM reviews WHERE review_id = ?").get(reviewId);
      const snapshot = JSON.parse(row.payload_json);
      mutate(snapshot);
      db.prepare("UPDATE reviews SET payload_json = ? WHERE review_id = ?").run(JSON.stringify(snapshot), reviewId);
    } finally {
      db.close();
    }
    return;
  }
  const parsed = JSON.parse(readFileSync(dataPath, "utf8"));
  mutate(parsed.reviews.find((r) => r.reviewId === reviewId).snapshot);
  writeFileSync(dataPath, JSON.stringify(parsed), "utf8");
}

for (const driver of ["sqlite", "json"]) {
  describe(`revues « records » : Compteur d'âmes (${driver})`, () => {
    let svc;
    let dataPath;
    let soulReview;
    let soulDecision;
    before(async () => {
      dataPath = join(makeTempDir(`dd-soul-${driver}-`), driver === "sqlite" ? "decisions.sqlite" : "decisions.json");
      svc = await startService({ driver, dataPath });
    });
    after(async () => {
      await svc.stop();
    });

    test("POST /api/v1/reviews sum_deduplicate : 201 + Location, caseId dans le proofHash", async () => {
      const res = await api(svc.base, "/api/v1/reviews", { method: "POST", body: soulBody() });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      const { review, result } = res.body;
      assert.equal(res.body.deduplicated, false);
      assert.equal(review.caseId, SOUL_CASE);
      assert.equal(review.ruleType, "sum_deduplicate");
      assert.equal(review.proofHash, SOUL_PROOF_HASH);
      assert.equal(review.reviewId, `rev_${review.proofHash.slice(0, 32)}`);
      assert.equal(res.headers.get("location"), `/api/v1/reviews/${review.reviewId}`);
      assert.equal(result.reproducibility.proofHash, SOUL_PROOF_HASH);
      assert.equal(result.reproducibility.engineVersion, "1.0.0");
      assert.equal(result.sourceDataPreserved, true);
      assert.equal(result.anomaly.type, "duplicate");
      assert.deepEqual(result.anomaly.faultyRecords.map((f) => [f.recordId, f.duplicateOf]), [["sess-b", "sess-a"]]);
      assert.deepEqual(
        [result.comparison.initialValue, result.comparison.estimatedCorrectedValue, result.comparison.delta, result.comparison.deltaPercent],
        [3, 2, -1, -33.33],
      );
      assert.equal(result.comparison.unit, "âmes");
      assert.equal(res.body.latestDecision, null);
      assert.deepEqual(res.body.decisions, []);

      // /replay/custom (sans caseId) garde son empreinte historique, distincte de celle de la revue.
      const custom = await api(svc.base, "/api/v1/replay/custom", {
        method: "POST",
        body: { ruleType: "sum_deduplicate", records: SOUL_RECORDS, config: SOUL_CONFIG },
      });
      assert.equal(custom.status, 200);
      assert.equal(custom.body.reproducibility.proofHash, SOUL_CUSTOM_PROOF_HASH);
      assert.deepEqual(custom.body.comparison, result.comparison);
      soulReview = review;
    });

    test("POST /api/v1/reviews : même instantané → 200 Idempotent-Replayed", async () => {
      const res = await api(svc.base, "/api/v1/reviews", { method: "POST", body: soulBody() });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("idempotent-replayed"), "true");
      assert.equal(res.headers.get("content-location"), `/api/v1/reviews/${soulReview.reviewId}`);
      assert.equal(res.body.deduplicated, true);
      assert.deepEqual(res.body.review, soulReview);
    });

    test("POST /api/v1/reviews : records vide, items, règle mélangée sur un même caseId → 422", async () => {
      const cases = [
        [soulBody({ caseId: "case-soul-empty", records: [] }), "records"],
        [soulBody({ caseId: "case-soul-items", items: HOF_ITEMS }), "items"],
        [soulBody({ caseId: "case-soul-bad-config", config: { bogus: 1 } }), "config.bogus"],
        [soulBody({ ruleType: "avg_exclude_missing", records: AVG_RECORDS, config: AVG_CONFIG }), "ruleType"],
        [soulBody({ ruleType: "rank_dedupe_votes", items: HOF_ITEMS, records: HOF_VOTES, config: undefined }), "ruleType"],
      ];
      for (const [body, field] of cases) {
        const res = await api(svc.base, "/api/v1/reviews", { method: "POST", body });
        assertError(res, 422, "VALIDATION_ERROR");
        assert.equal(res.body.error.details.field, field, JSON.stringify(body).slice(0, 80));
      }
      // Aucune de ces requêtes n'a créé de revue.
      assertError(await api(svc.base, "/api/v1/cases/case-soul-empty/reviews/latest"), 404, "REVIEW_NOT_FOUND");
      assertError(await api(svc.base, "/api/v1/cases/case-soul-items/reviews/latest"), 404, "REVIEW_NOT_FOUND");
      const latest = await api(svc.base, `/api/v1/cases/${SOUL_CASE}/reviews/latest`);
      assert.deepEqual(latest.body.review, soulReview);
    });

    test("GET /api/v1/reviews/:reviewId : instantané normalisé et proofHash revérifié", async () => {
      const res = await api(svc.base, `/api/v1/reviews/${soulReview.reviewId}`);
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.review, soulReview);
      assert.deepEqual(res.body.snapshot, { ruleType: "sum_deduplicate", records: SOUL_RECORDS, config: SOUL_CONFIG });
      assert.equal(res.body.result.reproducibility.proofHash, SOUL_PROOF_HASH);
      assert.equal(res.body.result.comparison.estimatedCorrectedValue, 2);
    });

    test("POST /api/v1/reviews/:reviewId/decisions : 201, 200 idempotent, 409", async () => {
      const path = `/api/v1/reviews/${soulReview.reviewId}/decisions`;
      const body = { decision: "accepted", reason: "Deux onglets du même navigateur : une seule âme.", actor: "Jury BGH" };
      const created = await api(svc.base, path, { method: "POST", body, headers: { "Idempotency-Key": "soul-1" } });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const d = created.body.decision;
      assert.equal(created.headers.get("location"), `/api/v1/decisions/${d.decisionId}`);
      assert.equal(d.caseId, SOUL_CASE);
      assert.equal(d.reviewId, soulReview.reviewId);
      assert.equal(d.proofHash, SOUL_PROOF_HASH);
      assert.deepEqual([d.initialValue, d.estimatedCorrectedValue, d.delta], [3, 2, -1]);
      assert.deepEqual(created.body.review, soulReview);
      assert.deepEqual(created.body.decisions, [d]);

      const replayed = await api(svc.base, path, { method: "POST", body, headers: { "Idempotency-Key": "soul-1" } });
      assert.equal(replayed.status, 200);
      assert.equal(replayed.headers.get("idempotent-replayed"), "true");
      assert.equal(replayed.body.decision.decisionId, d.decisionId);

      assertError(
        await api(svc.base, path, { method: "POST", body: { ...body, decision: "flagged" }, headers: { "Idempotency-Key": "soul-1" } }),
        409,
        "IDEMPOTENCY_CONFLICT",
      );
      soulDecision = d;
    });

    test("GET /api/v1/cases/case-soul-counter/reviews/latest : revue, dernière décision, historique", async () => {
      const res = await api(svc.base, `/api/v1/cases/${SOUL_CASE}/reviews/latest`);
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.review, soulReview);
      assert.deepEqual(res.body.snapshot, { ruleType: "sum_deduplicate", records: SOUL_RECORDS, config: SOUL_CONFIG });
      assert.equal(res.body.result.reproducibility.proofHash, SOUL_PROOF_HASH);
      assert.deepEqual(res.body.latestDecision, soulDecision);
      assert.deepEqual(res.body.decisions, [soulDecision]);
      const caseDecisions = await api(svc.base, `/api/v1/cases/${SOUL_CASE}/decisions`);
      assert.equal(caseDecisions.status, 200);
      assert.equal(caseDecisions.body.total, 1);
    });

    test("avg_exclude_missing et sum_filter_range : création, relecture, décision", async () => {
      const posted = await api(svc.base, "/api/v1/reviews", {
        method: "POST",
        body: { caseId: AVG_CASE, ruleType: "avg_exclude_missing", records: AVG_RECORDS, config: AVG_CONFIG },
      });
      assert.equal(posted.status, 201, JSON.stringify(posted.body));
      const avg = posted.body.review;
      assert.equal(avg.ruleType, "avg_exclude_missing");
      assert.equal(avg.reviewId, `rev_${avg.proofHash.slice(0, 32)}`);
      assert.equal(posted.body.result.anomaly.type, "missing");
      assert.deepEqual([posted.body.result.comparison.initialValue, posted.body.result.comparison.estimatedCorrectedValue], [2, 3]);

      const read = await api(svc.base, `/api/v1/reviews/${avg.reviewId}`);
      assert.equal(read.status, 200);
      assert.deepEqual(read.body.review, avg);
      assert.deepEqual(read.body.snapshot, { ruleType: "avg_exclude_missing", records: AVG_RECORDS, config: AVG_CONFIG });
      assert.deepEqual(read.body.result, posted.body.result);
      assert.deepEqual((await api(svc.base, `/api/v1/cases/${AVG_CASE}/reviews/latest`)).body.review, avg);
      // Le dossier est désormais lié à avg_exclude_missing.
      assertError(
        await api(svc.base, "/api/v1/reviews", { method: "POST", body: soulBody({ caseId: AVG_CASE }) }),
        422,
        "VALIDATION_ERROR",
      );

      const range = await api(svc.base, "/api/v1/reviews", {
        method: "POST",
        body: {
          caseId: "case-range",
          ruleType: "sum_filter_range",
          records: [
            { recordId: "F1", year: 2010, beneficiariesM: 10 },
            { recordId: "F2", year: 2050, beneficiariesM: 5 },
          ],
        },
      });
      assert.equal(range.status, 201, JSON.stringify(range.body));
      assert.equal(range.body.review.ruleType, "sum_filter_range");
      assert.deepEqual([range.body.result.comparison.initialValue, range.body.result.comparison.estimatedCorrectedValue], [15, 10]);
      for (const review of [avg, range.body.review]) {
        const decided = await api(svc.base, `/api/v1/reviews/${review.reviewId}/decisions`, {
          method: "POST",
          body: { decision: "flagged", reason: "Valeur à confirmer auprès de la source." },
        });
        assert.equal(decided.status, 201, JSON.stringify(decided.body));
        const { initialValue, estimatedCorrectedValue, delta } = decided.body.decision;
        assert.ok([initialValue, estimatedCorrectedValue, delta].every(Number.isFinite));
        assert.equal(decided.body.decision.proofHash, review.proofHash);
      }
    });

    test("relecture après redémarrage (F5) puis instantané altéré → 500 INTERNAL_ERROR", async () => {
      await svc.stop();
      svc = await startService({ driver, dataPath });
      const latest = await api(svc.base, `/api/v1/cases/${SOUL_CASE}/reviews/latest`);
      assert.equal(latest.status, 200);
      assert.deepEqual(latest.body.review, soulReview);
      assert.deepEqual(latest.body.latestDecision, soulDecision);
      assert.equal(latest.body.result.reproducibility.proofHash, SOUL_PROOF_HASH);

      await svc.stop();
      await tamperReviewSnapshot(driver, dataPath, soulReview.reviewId, (snapshot) => {
        snapshot.records[1].participantHash = "p3";
      });
      svc = await startService({ driver, dataPath });
      assertError(await api(svc.base, `/api/v1/reviews/${soulReview.reviewId}`), 500, "INTERNAL_ERROR");
      assertError(await api(svc.base, `/api/v1/cases/${SOUL_CASE}/reviews/latest`), 500, "INTERNAL_ERROR");
      assertError(
        await api(svc.base, `/api/v1/reviews/${soulReview.reviewId}/decisions`, {
          method: "POST",
          body: { decision: "accepted", reason: "Décision sur un instantané altéré." },
        }),
        500,
        "INTERNAL_ERROR",
      );
      const tampered = await api(svc.base, `/api/v1/reviews/${soulReview.reviewId}`);
      assert.equal(tampered.body.error.details.storedProofHash, SOUL_PROOF_HASH);
    });
  });
}

describe("revues : stockage et compatibilité", () => {
  const LEGACY_DECISION = {
    decisionId: "dec_legacy",
    caseId: "case-dup-arnm",
    decision: "accepted",
    reason: "Décision antérieure à l'API des revues.",
    normalizedReason: "décision antérieure à l'api des revues.",
    actor: "Jury BGH",
    normalizedActor: "jury bgh",
    initialValue: 3400,
    estimatedCorrectedValue: 2550,
    delta: -850,
    proofHash: "legacyhash",
    idempotencyKey: null,
    requestHash: "legacyrequest",
    createdAt: "2026-12-01T10:00:00.000Z",
  };

  test("migration douce d'une base SQLite sans colonne review_id", async () => {
    const { DatabaseSync } = await import("node:sqlite");
    const dataPath = join(makeTempDir("dd-migrate-"), "legacy.sqlite");
    const legacy = new DatabaseSync(dataPath);
    legacy.exec(`CREATE TABLE decisions (
      decision_id TEXT PRIMARY KEY, case_id TEXT NOT NULL, decision TEXT NOT NULL, reason TEXT NOT NULL,
      normalized_reason TEXT NOT NULL, actor TEXT NOT NULL, normalized_actor TEXT NOT NULL,
      initial_value REAL NOT NULL, estimated_corrected_value REAL NOT NULL, delta REAL NOT NULL,
      proof_hash TEXT NOT NULL, idempotency_key TEXT, request_hash TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE UNIQUE INDEX idx_decisions_case_idem ON decisions(case_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
      CREATE INDEX idx_decisions_case_created ON decisions(case_id, created_at);`);
    const d = LEGACY_DECISION;
    legacy
      .prepare("INSERT INTO decisions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(d.decisionId, d.caseId, d.decision, d.reason, d.normalizedReason, d.actor, d.normalizedActor, d.initialValue, d.estimatedCorrectedValue, d.delta, d.proofHash, null, d.requestHash, d.createdAt);
    legacy.close();

    for (let pass = 0; pass < 2; pass += 1) {
      const store = await createStore({ driver: "sqlite", dataPath });
      try {
        const columns = store.db.prepare("PRAGMA table_info(decisions)").all().map((c) => c.name);
        assert.equal(columns.filter((c) => c === "review_id").length, 1);
        const indexes = store.db.prepare("PRAGMA index_list(decisions)").all().map((i) => i.name);
        assert.ok(indexes.includes("idx_decisions_review"));
        const tables = store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name);
        assert.ok(tables.includes("reviews"));
        const [legacyDecision] = store.listDecisions({ caseId: "case-dup-arnm" });
        assert.equal(legacyDecision.decisionId, "dec_legacy");
        assert.equal(legacyDecision.reviewId, null);
      } finally {
        store.close();
      }
    }

    const svc = await startService({ driver: "sqlite", dataPath });
    try {
      const cases = await api(svc.base, "/api/v1/cases");
      assert.equal(cases.body.cases.find((c) => c.caseId === "case-dup-arnm").effectiveStatus, "accepted");
      const posted = await api(svc.base, "/api/v1/reviews", { method: "POST", body: reviewBody() });
      assert.equal(posted.status, 201);
    } finally {
      await svc.stop();
    }
  });

  test("fichier JSON v1 (sans reviews ni reviewId) toléré puis réécrit en v2", async () => {
    const dataPath = join(makeTempDir("dd-json-v1-"), "decisions.json");
    writeFileSync(dataPath, JSON.stringify({ format: "data-detective-decisions", version: 1, decisions: [LEGACY_DECISION] }), "utf8");
    const store = await createStore({ driver: "json", dataPath });
    try {
      assert.equal(store.listDecisions()[0].reviewId, null);
      assert.equal(store.getLatestReview(HOF_CASE), null);
      const { deduplicated, review } = store.recordReview({
        reviewId: "rev_x",
        caseId: HOF_CASE,
        ruleType: "rank_dedupe_votes",
        proofHash: "h1",
        createdAt: "2026-12-03T21:00:00.000Z",
        snapshot: { ruleType: "rank_dedupe_votes", items: HOF_ITEMS, records: [] },
      });
      assert.equal(deduplicated, false);
      assert.equal(review.reviewId, "rev_x");
      assert.equal(store.recordReview({ ...review, createdAt: "2026-12-04T00:00:00.000Z" }).deduplicated, true);
    } finally {
      store.close();
    }
    const parsed = JSON.parse(readFileSync(dataPath, "utf8"));
    assert.equal(parsed.version, 2);
    assert.equal(parsed.decisions.length, 1);
    assert.equal(parsed.reviews.length, 1);
    assert.equal(parsed.reviews[0].createdAt, "2026-12-03T21:00:00.000Z");
  });

  test("isSamePayload exige le même reviewId et le même proofHash (SQLite et JSON)", async () => {
    for (const driver of ["sqlite", "json"]) {
      const store = await createStore({ driver, dataPath: join(makeTempDir(`dd-same-${driver}-`), `d.${driver}`) });
      try {
        const base = { ...LEGACY_DECISION, caseId: HOF_CASE, reviewId: "rev_a", proofHash: "ha" };
        assert.equal(store.recordDecision(base).deduplicated, false);
        assert.equal(store.recordDecision({ ...base, decisionId: "dec_2" }).deduplicated, true);
        assert.equal(store.recordDecision({ ...base, decisionId: "dec_3", proofHash: "hb" }).deduplicated, false);
        assert.equal(
          store.recordDecision({ ...base, decisionId: "dec_4", reviewId: "rev_b", proofHash: "hc", createdAt: "2026-12-01T10:00:01.000Z" }).deduplicated,
          false,
        );
        // Anti-doublon borné à la revue : rev_a a toujours la même dernière décision.
        assert.equal(store.recordDecision({ ...base, decisionId: "dec_5", proofHash: "hb" }).deduplicated, true);
        assert.equal(store.countDecisions(HOF_CASE), 3);
        assert.equal(store.countDecisions(HOF_CASE, { reviewId: "rev_a" }), 2);
        assert.equal(store.getLatestDecision(HOF_CASE, { reviewId: "rev_b" }).decisionId, "dec_4");
        assert.deepEqual(store.listDecisions({ reviewId: "rev_b" }).map((x) => x.decisionId), ["dec_4"]);
        assert.deepEqual(store.listDecisions({ caseId: HOF_CASE, reviewId: "rev_a" }).length, 2);
        assert.throws(() => store.recordDecision({ ...base, decisionId: "dec_6", reviewId: "" }), TypeError);
      } finally {
        store.close();
      }
    }
  });

  test("revue rank_dedupe_votes stockée avant l'extension : revérifiée à l'identique (SQLite et JSON)", async () => {
    for (const driver of ["sqlite", "json"]) {
      const dataPath = join(makeTempDir(`dd-legacy-review-${driver}-`), driver === "sqlite" ? "d.sqlite" : "d.json");
      // Instantané tel que l'écrivait l'ancien code (corps moins caseId, ordre des clés d'origine).
      const snapshot = { ruleType: "rank_dedupe_votes", items: HOF_ITEMS, records: HOF_VOTES };
      const reviewId = `rev_${HOF_PROOF_HASH.slice(0, 32)}`;
      const store = await createStore({ driver, dataPath });
      try {
        store.recordReview({ reviewId, caseId: HOF_CASE, ruleType: "rank_dedupe_votes", proofHash: HOF_PROOF_HASH, createdAt: "2026-12-03T21:00:00.000Z", snapshot });
      } finally {
        store.close();
      }
      const svc = await startService({ driver, dataPath });
      try {
        const res = await api(svc.base, `/api/v1/reviews/${reviewId}`);
        assert.equal(res.status, 200, JSON.stringify(res.body));
        assert.deepEqual(res.body.snapshot, snapshot);
        assert.deepStrictEqual(res.body.result, replayRanking(snapshot, { caseId: HOF_CASE }));
        const again = await api(svc.base, "/api/v1/reviews", { method: "POST", body: reviewBody() });
        assert.equal(again.status, 200);
        assert.equal(again.body.review.reviewId, reviewId);
        assert.equal(again.body.review.createdAt, "2026-12-03T21:00:00.000Z");
      } finally {
        await svc.stop();
      }
    }
  });

  test("instantané altéré en stockage → 500 INTERNAL_ERROR à la relecture", async () => {
    const dataPath = join(makeTempDir("dd-tamper-"), "decisions.json");
    const first = await startService({ driver: "json", dataPath });
    let reviewId;
    try {
      reviewId = (await api(first.base, "/api/v1/reviews", { method: "POST", body: reviewBody() })).body.review.reviewId;
    } finally {
      await first.stop();
    }
    const parsed = JSON.parse(readFileSync(dataPath, "utf8"));
    parsed.reviews[0].snapshot.records.pop();
    writeFileSync(dataPath, JSON.stringify(parsed), "utf8");
    const second = await startService({ driver: "json", dataPath });
    try {
      assertError(await api(second.base, `/api/v1/reviews/${reviewId}`), 500, "INTERNAL_ERROR");
      assertError(await api(second.base, `/api/v1/cases/${HOF_CASE}/reviews/latest`), 500, "INTERNAL_ERROR");
    } finally {
      await second.stop();
    }
  });

  test("un stockage externe sans méthodes review* reste accepté ; /reviews répond 501", async () => {
    const dir = makeTempDir("dd-minimal-");
    const inner = await createStore({ driver: "json", dataPath: join(dir, "d.json") });
    const minimal = {
      recordDecision: (e) => inner.recordDecision(e),
      listDecisions: (f) => inner.listDecisions(f),
      getLatestDecision: (c) => inner.getLatestDecision(c),
      countDecisions: (c) => inner.countDecisions(c),
      getDriverName: () => "minimal",
      close: () => inner.close(),
    };
    const service = createService({ adapter: createMuseumDemoAdapter(), storage: minimal, clock: steppingClock(), onError: () => {} });
    const server = createServer(service.handler);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      assert.equal((await api(base, "/api/v1/cases")).status, 200);
      assertError(await api(base, "/api/v1/reviews", { method: "POST", body: reviewBody() }), 501, "NOT_IMPLEMENTED");
      assertError(await api(base, "/api/v1/reviews/rev_x"), 501, "NOT_IMPLEMENTED");
      assertError(await api(base, `/api/v1/cases/${HOF_CASE}/reviews/latest`), 501, "NOT_IMPLEMENTED");
      assertError(await api(base, `/api/v1/cases/${HOF_CASE}/decisions`), 404, "CASE_NOT_FOUND");
      const created = await api(base, "/api/v1/cases/case-dup-arnm/decisions", {
        method: "POST",
        body: { decision: "accepted", reason: "Stockage minimal compatible." },
      });
      assert.equal(created.status, 201);
    } finally {
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      });
      await service.close();
    }
  });
});
