"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const G = require("../js/nlp.js");

test("redacts phone, +91 phone, ID and email", () => {
  assert.equal(G.redact("call 9876543210"), "call [PHONE]");
  assert.ok(!/\d{10}/.test(G.redact("+91 9876543210")));
  assert.equal(G.redact("id 1234 5678 9012"), "id [ID]");
  assert.equal(G.redact("a.b@x.in"), "[EMAIL]");
  assert.equal(G.redact(null), "");
});
test("tokenises Devanagari and drops stop words", () => {
  assert.ok(G.tokens("हैंडपंप खराब है").includes("हैंडपंप"));
  assert.ok(!G.tokens("water is in the pipe").includes("the"));
});
test("classifies English, Hindi and unknown text", () => {
  assert.equal(G.classify("Pipeline leaking").service, "leak");
  assert.equal(G.classify("हैंडपंप खराब है").service, "handpump");
  assert.equal(G.classify("Extra charge on connection bill, but no water supply").service, "billing");
  assert.equal(G.classify("पानी की कमी और अनियमित आपूर्ति").service, "supply");
  assert.equal(G.classify("Unsafe water smells terrible").service, "quality");
  assert.equal(G.classify("hello").service, "other");
});
test("complaint analysis runs locally, redacts input and returns localized guidance", () => {
  const hindi = G.analyseComplaint("हैंडपंप खराब है, संपर्क 9876543210");
  assert.equal(hindi.service, "handpump");
  assert.equal(hindi.language, "hi");
  assert.match(hindi.summary, /\[PHONE\]/);
  assert.match(hindi.likely_cause, /संभावित कारण/);

  const english = G.analyseComplaint("Unsafe water makes residents sick");
  assert.equal(english.service, "quality");
  assert.equal(english.language, "en");
  assert.equal(english.urgency, "high");
  assert.throws(() => G.analyseComplaint("  "), /Complaint text is required/);
});
test("jaccard edge cases", () => {
  assert.equal(G.jaccard(["a", "b"], ["a", "b"]), 1);
  assert.equal(G.jaccard(["a"], ["b"]), 0);
  assert.equal(G.jaccard([], ["a"]), 0);
});
test("macro-F1 bounds", () => {
  assert.equal(G.macroF1(["a", "b"], ["a", "b"]), 1);
  assert.equal(G.macroF1(["a", "b"], ["b", "a"]), 0);
  assert.equal(G.macroF1([], []), 0);
});
test("spike detection", () => {
  assert.equal(G.isSpike([3, 4, 3, 4, 3, 4, 14]), true);
  assert.equal(G.isSpike([4, 4, 4, 4, 4, 4, 4]), false);
  assert.equal(G.isSpike([9, 9]), false);
});
test("generator is deterministic and leaks no phone numbers", () => {
  assert.deepEqual(G.generate(7), G.generate(7));
  assert.ok(G.generate(181).every((c) => !/\b[6-9]\d{9}\b/.test(c.text)));
});
test("analysis finds the planted hotspots", () => {
  const cl = G.analyse(G.generate(181));
  assert.ok(cl.some((c) => c.district === "Sagar" && c.service === "handpump" && c.alert));
  assert.ok(cl.some((c) => c.district === "Indore" && c.service === "leak"));
  assert.ok(cl.some((c) => c.district === "Gwalior" && c.service === "supply" && c.alert));
});
test("classifier macro-F1 meets the target on generated sample data", () => {
  const cs = G.generate(181);
  cs.forEach((c) => (c.p = G.classify(c.text).service));
  const f = G.macroF1(
    cs.map((c) => c.truth),
    cs.map((c) => c.p),
  );
  assert.ok(f >= 0.99);
});
test("CSV export guards formulas and quotes", () => {
  assert.equal(G.csvCell("=1+1"), "'=1+1");
  assert.equal(G.csvCell('a,"b"'), '"a,""b"""');
  assert.equal(G.toCsv([{ a: 1, b: 2 }]), "a,b\r\n1,2");
  assert.equal(G.toCsv([]), "");
});
test("config is frozen and thresholds are sane", () => {
  assert.ok(Object.isFrozen(G.CONFIG));
  assert.ok(G.CONFIG.nearDuplicate > 0 && G.CONFIG.nearDuplicate < 1);
});
test("every taxonomy entry has keywords, cause, action and a positive service standard", () => {
  for (const d of Object.values(G.TAX)) {
    assert.ok(d.kw.length && d.cause && d.act && d.labelHi && d.causeHi && d.actHi && d.sla > 0);
  }
});
test("clusters report service-standard breaches within bounds", () => {
  const cl = G.analyse(G.generate());
  assert.ok(cl.every((c) => c.overSla >= 0 && c.overSla <= c.list.length));
  assert.ok(cl[0].overSla > 0);
});
test("clusters are sorted by priority and capped", () => {
  const cl = G.analyse(G.generate());
  assert.ok(cl.length <= G.CONFIG.maxClusters);
  assert.ok(cl.every((c, i) => i === 0 || cl[i - 1].score >= c.score));
});
test("near-duplicate phrasing is detected as a repeat", () => {
  const a = G.tokens("Handpump not working in Zone B, still not repaired");
  const b = G.tokens("Handpump not working in Zone B, still not repaired again");
  assert.ok(G.jaccard(a, b) >= G.CONFIG.nearDuplicate);
});
test("repeat grouping flags only complaints that match an earlier complaint", () => {
  const texts = [
    "Handpump broken near school in north sector",
    "Handpump broken near school in north sector",
    "Handpump pressure valve oscillates beyond eastern canal",
    "Handpump casing debris creates unusual noise at western site",
    "Handpump handle detached beside community garden",
    "Handpump platform cracked behind local clinic",
  ];
  const complaints = texts.map((text, week) => ({
    id: `G${week}`,
    week,
    district: "Bhopal",
    zone: "Zone A",
    truth: "handpump",
    text,
    reopened: week < 2,
    days: 3,
  }));
  const [cluster] = G.analyse(complaints);
  assert.ok(cluster);
  assert.equal(cluster.repeats, 1);
  assert.equal(cluster.list[0].repeat, false);
  assert.equal(cluster.list[1].repeat, true);
});

test("sanitize strips bidi overrides and control characters and caps length", () => {
  assert.equal(G.sanitize("a\u202Eb\u0007c"), "ab c");
  assert.equal(G.sanitize("x".repeat(5000)).length, G.CONFIG.maxTextLength);
  assert.equal(G.sanitize(undefined), "");
});
test("redaction handles Devanagari digits, full-width digits and PAN-style IDs", () => {
  assert.equal(G.redact("९८७६५४३२१०"), "[PHONE]");
  assert.equal(G.redact("\uFF19\uFF18\uFF17\uFF16\uFF15\uFF14\uFF13\uFF12\uFF11\uFF10"), "[PHONE]");
  assert.equal(G.redact("ABCDE1234F"), "[ID]");
});
test("sanitizeFeedback keeps only known, well-formed records", () => {
  const raw = JSON.parse(
    '{"__proto__":{"x":1},"k":{"verdict":"accepted","closed":true},"j":{"verdict":"bogus","closed":true},"evil":{"verdict":"accepted"}}',
  );
  const clean = G.sanitizeFeedback(raw, ["k", "j"]);
  assert.deepEqual(clean, { k: { verdict: "accepted", closed: true }, j: { verdict: null, closed: false } });
  assert.deepEqual(G.sanitizeFeedback("junk", ["k"]), {});
  assert.deepEqual(G.sanitizeFeedback([1], ["k"]), {});
});
test("closed actions require an accepted cause", () => {
  assert.equal(G.sanitizeFeedback({ k: { verdict: "rejected", closed: true } }, ["k"]).k.closed, false);
});
test("priority bands", () => {
  assert.equal(G.priority(G.CONFIG.highScore), "High");
  assert.equal(G.priority(G.CONFIG.mediumScore), "Medium");
  assert.equal(G.priority(1), "Watch");
});

test("setSimilarity matches jaccard and handles empty and unequal sets", () => {
  const a = ["pump", "broken", "school"];
  const b = ["pump", "broken", "road", "again"];
  assert.equal(G.setSimilarity(new Set(a), new Set(b)), G.jaccard(a, b));
  assert.equal(G.setSimilarity(new Set(), new Set(a)), 0);
  assert.equal(G.setSimilarity(new Set(a), new Set(a)), 1);
  assert.equal(G.setSimilarity(new Set(b), new Set(a)), G.setSimilarity(new Set(a), new Set(b)));
});

test("detectLanguage uses the Devanagari script", () => {
  assert.equal(G.detectLanguage("हैंडपंप खराब"), "hi");
  assert.equal(G.detectLanguage("handpump broken"), "en");
  assert.equal(G.detectLanguage("mixed हैंडपंप text"), "hi");
});

test("repeat flags are unchanged by size pruning (matches brute-force Jaccard)", () => {
  const cases = G.generate();
  G.analyse(cases);
  const groups = new Map();
  for (const c of cases) {
    const key = [c.district, c.zone, c.pred.service].join("|");
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  for (const list of groups.values()) {
    list.forEach((c, i) => {
      const expected = list.slice(0, i).some((p) => G.jaccard(p.tok, c.tok) >= G.CONFIG.nearDuplicate);
      assert.equal(c.repeat, expected, c.id);
    });
  }
});

test("spike detection is stable for flat and rising series", () => {
  assert.equal(G.isSpike([4, 4, 4, 4, 4]), false);
  assert.equal(G.isSpike([2, 3, 2, 3, 14]), true);
  assert.equal(G.isSpike([1, 2, 3]), false);
});
