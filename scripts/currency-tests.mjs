import { test } from "node:test";
import assert from "node:assert/strict";
import { convertXofToUsd, createUsdXofRateService, parseBceaoUsdXof } from "../currency.mjs";
import { formatDualCurrencyText } from "../assets/currency-display.mjs";

const htmlFor = (date, rate) => `<html><head><title>BCEAO course</title></head><body><h1>Cours de référence des principales devises contre Franc CFA</h1><h2>Cours des devises du vendredi ${date}</h2><table><tr><td>Euro</td><td>655,9570</td></tr><tr><td>Dollar us</td><td>${rate}</td></tr></table></body></html>`;

test("BCEAO XOF/USD rate parsing and commercial conversion use cents rounding", () => {
  const rate = parseBceaoUsdXof(htmlFor("18 décembre 2026", "612,8100"));
  assert.equal(rate.xofPerUsd, 612.81);
  assert.equal(rate.publishedAt, "2026-12-18T00:00:00.000Z");
  assert.equal(convertXofToUsd(2000, rate.usdPerXof), 3.26);
  assert.equal(convertXofToUsd(5000, rate.usdPerXof), 8.16);
  assert.equal(convertXofToUsd(100, rate.usdPerXof), 0.16);
  assert.throws(() => convertXofToUsd(-1, rate.usdPerXof), /xof_amount_invalid/);
  assert.throws(() => convertXofToUsd(2000, 0), /usd_xof_rate_invalid/);
  assert.throws(() => parseBceaoUsdXof(htmlFor("18 décembre 2026", "0,0000")), /fx_source_rate_invalid/);
  assert.throws(() => parseBceaoUsdXof(htmlFor("31 février 2026", "612,8100")), /fx_source_date_invalid/);
});

test("rate service caches the official snapshot and rejects stale or unavailable source data", async () => {
  let calls = 0;
  const now = Date.parse("2026-12-20T12:00:00.000Z");
  const service = createUsdXofRateService({
    now: () => now,
    fetchImpl: async () => { calls += 1; return { ok: true, text: async () => htmlFor("18 décembre 2026", "612,8100") }; },
  });
  const first = await service.getCurrentExchangeRate();
  const second = await service.getCurrentExchangeRate();
  assert.equal(first.source, "https://www.bceao.int/fr/cours/cours-de-reference-des-principales-devises-contre-Franc-CFA");
  assert.equal(first.publishedAt, "2026-12-18T00:00:00.000Z");
  assert.equal(second.usdPerXof, first.usdPerXof);
  assert.equal(calls, 1);

  const stale = createUsdXofRateService({ now: () => now, maxAgeMs: 24 * 60 * 60 * 1000, fetchImpl: async () => ({ ok: true, text: async () => htmlFor("12 décembre 2026", "612,8100") }) });
  await assert.rejects(stale.getCurrentExchangeRate(), /usd_xof_rate_unavailable/);
  const unavailable = createUsdXofRateService({ fetchImpl: async () => { throw new Error("offline"); } });
  await assert.rejects(unavailable.getCurrentExchangeRate(), /usd_xof_rate_unavailable/);
});

test("double-currency display keeps XOF primary and marks USD as indicative or unavailable", () => {
  const rate = { usdPerXof: 1 / 612.81 };
  const dual = formatDualCurrencyText(2000, rate);
  assert.equal(dual.xof, "2 000 FCFA");
  assert.match(dual.usdText, /Équivalent indicatif en USD : ≈ \$3\.26/);
  assert.match(formatDualCurrencyText(2000, null).usdText, /temporairement indisponible/);
});
