"use strict";
/**
 * @file Pure grievance analytics. No DOM access, so it runs in browsers (as `GRIE`) and in Node.
 * @typedef {{service: string, hits: string[]}} Prediction
 * @typedef {{service: string, summary: string, language: "hi"|"en", likely_cause: string,
 *   suggested_action: string, urgency: "low"|"medium"|"high"}} ComplaintAnalysis
 * @typedef {{id: string, week: number, district: string, zone: string, truth: string, text: string,
 *   reopened: boolean, days: number, tok?: string[], tokSet?: Set<string>, pred?: Prediction, repeat?: boolean}} Complaint
 * @typedef {{key: string, district: string, zone: string, service: string, list: Complaint[], series: number[],
 *   reopened: number, repeats: number, overSla: number, alert: boolean, score: number}} Cluster
 */
(function (root) {
  /** Every tunable number lives here so reviewers can audit thresholds in one place. */
  const CONFIG = Object.freeze({
    weeks: 12,
    districts: Object.freeze(["Bhopal", "Indore", "Jabalpur", "Gwalior", "Sagar"]),
    zones: Object.freeze(["Zone A", "Zone B", "Zone C"]),
    nearDuplicate: 0.5, // Jaccard similarity at which two complaints count as repeats
    minClusterSize: 6,
    minReopenShare: 0.3,
    maxClusters: 6,
    spikeSigma: 2,
    spikeMinCount: 5,
    spikeBonus: 20,
    reopenWeight: 2,
    seed: 181,
    maxTextLength: 600,
    highScore: 100,
    mediumScore: 60,
  });

  const STOP = new Set(["is", "the", "in", "of", "a", "to", "और", "है", "में", "का", "की", "से"]);
  /** @type {ReadonlyArray<readonly [RegExp, string]>} */
  const REDACTION_RULES = Object.freeze([
    [/\b[\w.+-]+@[\w-]+\.[\w.]+\b/g, "[EMAIL]"],
    [/\b[A-Z]{5}\d{4}[A-Z]\b/gi, "[ID]"], // PAN-style tax ID
    [/\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/g, "[ID]"], // Aadhaar-style ID
    [/(?:\+91[\s-]?)?\b[6-9]\d{9}\b/g, "[PHONE]"],
  ]);
  const DEVANAGARI_DIGITS = "०१२३४५६७८९";
  const HIGH_URGENCY_TERMS =
    /\b(emergency|urgent|danger|ill|sick|poison(?:ed)?|contaminated|unsafe)\b|आपात|तत्काल|खतरनाक|बीमार|जहरीला|दूषित/i;

  /**
   * Service taxonomy. `sla` is an illustrative service standard in days (replace with the department's rules).
   */
  const TAX = Object.freeze({
    handpump: {
      label: "Handpump repair",
      labelHi: "हैंडपंप मरम्मत",
      sla: 7,
      kw: ["handpump", "hand pump", "हैंडपंप"],
      cause: "Repairs are closed without a spare-part or site check, so the same pump fails again.",
      causeHi: "संभावित कारण: मरम्मत बंद करते समय पुर्ज़ों या स्थल की जांच नहीं हुई, जिससे वही पंप फिर खराब हो सकता है।",
      act: "Audit repair closures for this zone and check spare-part stock at the nearest depot.",
      actHi: "इस क्षेत्र में मरम्मत बंद करने के मामलों की समीक्षा करें और निकटतम डिपो में पुर्ज़ों का स्टॉक जांचें।",
    },
    leak: {
      label: "Pipeline leakage",
      labelHi: "पाइपलाइन रिसाव",
      sla: 3,
      kw: ["leak", "pipeline", "लीक", "पाइप", "रिसाव"],
      cause: "Patch repairs on an ageing line; the underlying joint or section is not replaced.",
      causeHi: "संभावित कारण: पुरानी लाइन पर अस्थायी पैबंद लगाया गया, लेकिन खराब जोड़ या पाइप का हिस्सा नहीं बदला गया।",
      act: "Schedule a section survey and replace the failing joint instead of patching.",
      actHi: "पाइप के पूरे हिस्से का सर्वेक्षण करें और बार-बार खराब होने वाले जोड़ को बदलें।",
    },
    supply: {
      label: "No or low supply",
      labelHi: "पानी की कमी या अनियमित आपूर्ति",
      sla: 2,
      kw: ["no water", "water shortage", "low supply", "supply", "tanker", "पानी नहीं", "पानी की कमी", "कम पानी", "टैंकर"],
      cause: "Pumping or valve schedule is not matching demand in this zone.",
      causeHi: "संभावित कारण: पंप या वाल्व का समय इस क्षेत्र की मांग के अनुरूप नहीं है।",
      act: "Review the pump and valve timetable and arrange interim tankers.",
      actHi: "पंप और वाल्व की समय-सारणी जांचें और जरूरत पूरी होने तक टैंकर से पानी उपलब्ध कराएं।",
    },
    quality: {
      label: "Water quality",
      labelHi: "पानी की गुणवत्ता",
      sla: 2,
      kw: ["dirty", "smell", "muddy", "unsafe water", "contaminated", "गंदा", "बदबू", "मटमैला", "दूषित"],
      cause: "Contamination near mains or storage; cleaning and chlorination are overdue.",
      causeHi: "संभावित कारण: मुख्य पाइप या भंडारण के पास दूषण हो सकता है; सफाई या क्लोरीनीकरण लंबित हो सकता है।",
      act: "Test samples, flush the line and confirm tank cleaning dates.",
      actHi: "पानी के नमूनों की जांच करें, पाइपलाइन फ्लश करें और टंकी की सफाई की तारीख की पुष्टि करें।",
    },
    billing: {
      label: "Billing and connection",
      labelHi: "बिल और कनेक्शन",
      sla: 15,
      kw: ["bill", "charge", "overcharged", "invoice", "बिल", "अधिक शुल्क", "ज्यादा बिल"],
      cause: "Meter or bill data mismatch that front-line staff correct case by case.",
      causeHi: "संभावित कारण: मीटर की जानकारी और बिल के आंकड़ों में अंतर हो सकता है, जिसे अभी अलग-अलग मामलों में सुधारा जा रहा है।",
      act: "Run a bulk reconciliation for affected connections and fix the source record.",
      actHi: "प्रभावित कनेक्शनों के बिलों का एक साथ मिलान करें और मूल रिकॉर्ड में गलती सुधारें।",
    },
  });

  /* ---------- small numeric helpers ---------- */
  /** @param {number[]} xs */
  const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  /** @param {number[]} xs */
  const stdDev = (xs) => {
    const m = mean(xs);
    return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)));
  };

  /**
   * Seeded pseudo-random generator (mulberry32) so sample data is reproducible.
   * @param {number} seed
   * @returns {() => number} function returning floats in [0, 1)
   */
  const rng = (seed) => () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  /* ---------- text processing ---------- */
  /** Normalise untrusted text: fold look-alikes, map Devanagari digits, drop bidi/control characters, cap length. */
  const sanitize = (text, maxLength = CONFIG.maxTextLength) =>
    String(text ?? "")
      .normalize("NFKC") // folds full-width digits and look-alike forms
      .replace(/[०-९]/g, (d) => String(DEVANAGARI_DIGITS.indexOf(d)))
      .replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, "") // bidi overrides can disguise text
      .replace(/(?![\n\t])\p{Cc}/gu, " ") // other control characters
      .slice(0, maxLength);

  /**
   * Replace phone numbers, ID numbers and emails with placeholders (after sanitising the input).
   * @param {unknown} text
   * @returns {string}
   */
  const redact = (text) => REDACTION_RULES.reduce((s, [re, label]) => s.replace(re, label), sanitize(text));

  /**
   * Keep only well-formed review records for known clusters, so tampered storage cannot inject data.
   * @param {unknown} raw parsed JSON from storage
   * @param {string[]} validKeys cluster keys the app produced
   * @returns {Record<string, {verdict: "accepted"|"rejected"|null, closed: boolean}>}
   */
  const sanitizeFeedback = (raw, validKeys) => {
    const clean = {};
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return clean;
    for (const key of validKeys) {
      if (!Object.prototype.hasOwnProperty.call(raw, key)) continue;
      const { verdict, closed } = raw[key] ?? {};
      const v = verdict === "accepted" || verdict === "rejected" ? verdict : null;
      clean[key] = { verdict: v, closed: v === "accepted" && closed === true };
    }
    return clean;
  };

  /** @param {number} score cluster score @returns {"High"|"Medium"|"Watch"} */
  const priority = (score) => (score >= CONFIG.highScore ? "High" : score >= CONFIG.mediumScore ? "Medium" : "Watch");

  /**
   * Split Hindi/English text into lowercase word tokens without stop words.
   * @param {string} text
   * @returns {string[]}
   */
  const tokens = (text) =>
    (
      String(text)
        .toLowerCase()
        .match(/[\p{L}\p{M}\p{N}]+/gu) || []
    ).filter((w) => w.length > 1 && !STOP.has(w));

  /**
   * Jaccard similarity of two token sets (0 when either is empty). Iterates the smaller set.
   * @param {Set<string>} A
   * @param {Set<string>} B
   */
  const setSimilarity = (A, B) => {
    if (!A.size || !B.size) return 0;
    const [small, large] = A.size <= B.size ? [A, B] : [B, A];
    let shared = 0;
    for (const x of small) if (large.has(x)) shared++;
    return shared / (A.size + B.size - shared);
  };

  /**
   * Jaccard similarity of two token lists (0 when either is empty).
   * @param {string[]} a
   * @param {string[]} b
   */
  const jaccard = (a, b) => setSimilarity(new Set(a), new Set(b));

  /** @param {string} text @returns {"hi"|"en"} script-based language guess */
  const detectLanguage = (text) => (/[\u0900-\u097F]/.test(text) ? "hi" : "en");

  /**
   * Map a complaint to a service by keyword hits; the hits are returned as the explanation.
   * @param {string} text
   * @returns {Prediction}
   */
  const classify = (text) => {
    const low = String(text).toLowerCase();
    let best = { service: "other", hits: [], score: 0 };
    for (const [service, def] of Object.entries(TAX)) {
      const hits = def.kw.filter((k) => low.includes(k));
      // Billing terms remain decisive when a complaint mentions supply as context.
      const score = hits.length + (service === "billing" && hits.length ? 2 : 0);
      if (score > best.score) best = { service, hits, score };
    }
    return { service: best.service, hits: best.hits };
  };

  /**
   * Analyze redacted complaint text locally; no network service is required.
   * @param {unknown} rawText
   * @returns {ComplaintAnalysis}
   */
  function analyseComplaint(rawText) {
    const text = redact(rawText).trim();
    if (!text) throw new TypeError("Complaint text is required.");
    const service = classify(text).service;
    const details = TAX[service];
    const language = detectLanguage(text);
    const hindi = language === "hi";
    const likelyCause = details
      ? hindi
        ? details.causeHi
        : details.cause
      : hindi
        ? "यह शिकायत उपलब्ध सेवा-श्रेणी के शब्दों से मेल नहीं खाती, इसलिए कारण का अनुमान नहीं लगाया जा सकता।"
        : "The complaint does not match a known service category, so its cause cannot be estimated from the available keywords.";
    const suggestedAction = details
      ? hindi
        ? details.actHi
        : details.act
      : hindi
        ? "अधिकारी शिकायत की समीक्षा करें, सेवा-श्रेणी की पुष्टि करें और आगे की कार्रवाई तय करें।"
        : "Have an officer review the complaint, confirm the service category and determine next steps.";
    return {
      service,
      summary: text.slice(0, 500),
      language,
      likely_cause: likelyCause,
      suggested_action: suggestedAction,
      urgency: HIGH_URGENCY_TERMS.test(text) ? "high" : details ? "medium" : "low",
    };
  }

  /**
   * Macro-averaged F1 across the classes present in `truth`.
   * @param {string[]} truth
   * @param {string[]} predicted
   */
  const macroF1 = (truth, predicted) => {
    const scores = [...new Set(truth)].map((cls) => {
      let tp = 0,
        fp = 0,
        fn = 0;
      truth.forEach((t, i) => {
        if (predicted[i] === cls) t === cls ? tp++ : fp++;
        else if (t === cls) fn++;
      });
      const precision = tp + fp ? tp / (tp + fp) : 0,
        recall = tp + fn ? tp / (tp + fn) : 0;
      return precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
    });
    return mean(scores);
  };

  /**
   * True when the latest value is far above the earlier weeks.
   * @param {number[]} series weekly counts, oldest first
   * @param {number} [minCount]
   */
  const isSpike = (series, minCount = CONFIG.spikeMinCount) => {
    if (series.length < 4) return false;
    const last = series[series.length - 1],
      prior = series.slice(0, -1);
    return last >= minCount && last > mean(prior) + CONFIG.spikeSigma * Math.max(stdDev(prior), 1);
  };

  /* ---------- sample data ---------- */
  const TEMPLATES = Object.freeze({
    handpump: [
      "Handpump not working in {z}, complained earlier, still not repaired",
      "{z} का हैंडपंप खराब है, फिर भी ठीक नहीं हुआ",
      "Hand pump broken near school {z}, please repair",
    ],
    leak: [
      "Pipeline leaking on main road {z}, water wasted",
      "{z} में पाइपलाइन लीक हो रही है, पानी बर्बाद",
      "Leak in pipe again after repair {z}",
    ],
    supply: [
      "No water in tap for three days {z}",
      "{z} में तीन दिन से पानी नहीं आ रहा",
      "Water supply timing not followed {z}, tanker needed",
    ],
    quality: ["Dirty smelly water coming in {z}", "{z} में गंदा पानी और बदबू", "Muddy water in tap {z}"],
    billing: [
      "Wrong water bill received {z}",
      "{z} में बिल गलत आया है",
      "Extra charge on connection bill {z}, but no water supply",
    ],
  });

  /**
   * Generate reproducible, already-redacted sample complaints with three planted hotspots.
   * @param {number} [seed]
   * @returns {Complaint[]}
   */
  function generate(seed = CONFIG.seed) {
    const rand = rng(seed),
      last = CONFIG.weeks - 1,
      services = Object.keys(TEMPLATES);
    const pick = (xs) => xs[Math.floor(rand() * xs.length)];
    /** @type {Complaint[]} */
    const out = [];
    const add = (week, district, zone, truth, reopenP, slow = 1) => {
      const phone = rand() < 0.4 ? " संपर्क 9" + String(Math.floor(rand() * 1e9)).padStart(9, "0") : "";
      const raw = pick(TEMPLATES[truth]).replace("{z}", zone) + phone;
      const days = Math.max(1, Math.round(TAX[truth].sla * (0.4 + rand() * 0.9) * slow));
      out.push({
        id: "G" + String(out.length + 1).padStart(4, "0"),
        week,
        district,
        zone,
        truth,
        text: redact(raw),
        reopened: rand() < reopenP,
        days,
      });
    };
    for (let w = 0; w < CONFIG.weeks; w++) {
      for (let i = 0; i < 24; i++) add(w, pick(CONFIG.districts), pick(CONFIG.zones), pick(services), 0.1);
      for (let i = 0; i < (w === last ? 14 : 4); i++) add(w, "Sagar", "Zone B", "handpump", 0.5, 1.6);
      for (let i = 0; i < 4; i++) add(w, "Indore", "Zone A", "leak", 0.6, 1.5);
      for (let i = 0; i < (w === last ? 12 : 2); i++) add(w, "Gwalior", "Zone C", "supply", 0.2, 1.4);
    }
    return out;
  }

  /* ---------- clustering ---------- */
  /** Annotate complaints and group them by district, zone and predicted service. */
  const groupComplaints = (cases) => {
    const groups = new Map();
    for (const c of cases) {
      c.pred = classify(c.text);
      c.tok = tokens(c.text);
      c.tokSet = new Set(c.tok);
      const key = [c.district, c.zone, c.pred.service].join("|");
      const group = groups.get(key);
      if (group) group.push(c);
      else groups.set(key, [c]);
    }
    return groups;
  };

  /** Flag each complaint that closely matches an earlier one in the same group. */
  const flagRepeats = (list) => {
    const prior = [];
    for (const complaint of list) {
      const current = complaint.tokSet ?? new Set(complaint.tok);
      // Jaccard can never exceed min/max set size, so skip pairs that cannot reach the threshold.
      complaint.repeat = prior.some((earlier) => {
        const ratio = Math.min(earlier.size, current.size) / Math.max(earlier.size, current.size);
        return ratio >= CONFIG.nearDuplicate && setSimilarity(earlier, current) >= CONFIG.nearDuplicate;
      });
      prior.push(current);
    }
  };

  const weeklySeries = (list) => {
    const series = Array(CONFIG.weeks).fill(0);
    list.forEach((c) => series[c.week]++);
    return series;
  };

  /** @returns {Cluster} */
  const buildCluster = (key, list) => {
    const [district, zone, service] = key.split("|");
    const series = weeklySeries(list),
      alert = isSpike(series);
    const reopened = list.filter((c) => c.reopened).length;
    const sla = TAX[service]?.sla ?? Infinity;
    return {
      key,
      district,
      zone,
      service,
      list,
      series,
      reopened,
      alert,
      repeats: list.filter((c) => c.repeat).length,
      overSla: list.filter((c) => c.days > sla).length,
      score: list.length + CONFIG.reopenWeight * reopened + (alert ? CONFIG.spikeBonus : 0),
    };
  };

  /**
   * Find clusters that deserve officer review, highest priority first.
   * @param {Complaint[]} cases mutated: adds `pred`, `tok` and `repeat`
   * @returns {Cluster[]}
   */
  function analyse(cases) {
    const clusters = [];
    groupComplaints(cases).forEach((list, key) => {
      flagRepeats(list);
      const c = buildCluster(key, list);
      const reopenShare = c.reopened / list.length;
      if (list.length >= CONFIG.minClusterSize && (reopenShare >= CONFIG.minReopenShare || c.alert)) clusters.push(c);
    });
    return clusters.sort((a, b) => b.score - a.score).slice(0, CONFIG.maxClusters);
  }

  /* ---------- CSV export ---------- */
  /** Quote a CSV cell and neutralise spreadsheet formulas. @param {unknown} value */
  const csvCell = (value) => {
    let s = String(value ?? "");
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  /** @param {Record<string, unknown>[]} rows */
  const toCsv = (rows) => {
    if (!rows.length) return "";
    const cols = Object.keys(rows[0]);
    return [cols.map(csvCell).join(","), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(","))].join("\r\n");
  };

  const api = {
    CONFIG,
    TAX,
    rng,
    redact,
    sanitize,
    sanitizeFeedback,
    priority,
    tokens,
    jaccard,
    setSimilarity,
    detectLanguage,
    classify,
    analyseComplaint,
    macroF1,
    isSpike,
    generate,
    analyse,
    csvCell,
    toCsv,
  };
  if (typeof module === "object" && module.exports) module.exports = api;
  else /** @type {any} */ (root).GRIE = api;
})(globalThis);
