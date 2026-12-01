"use strict";
/**
 * @file UI layer. All untrusted text is inserted as text nodes or textContent, never innerHTML.
 */
(() => {
  const {
    CONFIG,
    TAX,
    redact,
    tokens,
    jaccard,
    classify,
    macroF1,
    isSpike,
    generate,
    analyse,
    toCsv,
    sanitize,
    sanitizeFeedback,
    priority,
  } = GRIE;
  const { weeks: WEEKS, districts: DISTRICTS } = CONFIG;
  const STORAGE_KEY = "grie-feedback";
  const SVG_NS = "http://www.w3.org/2000/svg";
  const FILTERS = [
    ["all", "All clusters"],
    ["pending", "Needs review"],
    ["reviewed", "Reviewed"],
  ];

  /* ---------- DOM helpers ---------- */
  /** Find a required element or fail loudly. @param {string} selector @returns {HTMLElement} */
  const $ = (selector) => {
    const el = document.querySelector(selector);
    if (!el) throw new Error(`Missing element: ${selector}`);
    return /** @type {HTMLElement} */ (el);
  };

  /**
   * Create an element. String children become text nodes, so HTML is never parsed.
   * @param {string} tag
   * @param {Record<string, string|boolean|Function|null>} [attrs]
   * @param {...(Node|string|null|Node[])} kids
   */
  const h = (tag, attrs = {}, ...kids) => {
    const el = document.createElement(tag);
    for (const [name, value] of Object.entries(attrs)) {
      if (name.startsWith("on") && typeof value === "function") el.addEventListener(name.slice(2), value);
      else if (name === "class") el.className = String(value);
      else if (name === "style") el.style.cssText = String(value);
      else if (value !== false && value != null) el.setAttribute(name, value === true ? "" : String(value));
    }
    el.append(...kids.flat().filter((k) => k != null));
    return el;
  };

  /** @param {string} tag @param {Record<string, string|number>} attrs @param {string} [text] */
  const svg = (tag, attrs, text) => {
    const el = document.createElementNS(SVG_NS, tag);
    Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, String(v)));
    if (text != null) el.textContent = text;
    return el;
  };

  const pct = (x) => (Number.isFinite(x) ? `${Math.round(x * 100)}%` : "–");
  const share = (part, whole) => (whole ? part / whole : NaN);
  const langOf = (text) => (/[\u0900-\u097F]/.test(text) ? "hi" : "en");
  const sum = (xs) => xs.reduce((a, b) => a + b, 0);

  /* ---------- state and persistence ---------- */
  const store = {
    load() {
      try {
        return JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
      } catch {
        return {};
      }
    },
    save(data) {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
      } catch {
        /* storage blocked: keep in memory */
      }
    },
  };

  const CASES = generate();
  const CLUSTERS = analyse(CASES);
  const F1 = macroF1(
    CASES.map((c) => c.truth),
    CASES.map((c) => c.pred.service),
  );
  const state = {
    district: /** @type {string|null} */ (null),
    filter: "all",
    feedback: sanitizeFeedback(
      store.load(),
      CLUSTERS.map((c) => c.key),
    ), // never trust stored data
  };

  const review = (key) => state.feedback[key] ?? { verdict: null, closed: false };
  const setReview = (key, patch) => {
    const next = { ...review(key), ...patch };
    if (next.verdict !== "accepted") next.closed = false; // an action can only close on an accepted cause
    state.feedback[key] = next;
    store.save(state.feedback);
  };

  const visibleCases = () => CASES.filter((c) => !state.district || c.district === state.district);
  const inDistrict = () => CLUSTERS.filter((c) => !state.district || c.district === state.district);
  const visibleClusters = () =>
    inDistrict().filter(
      (c) => state.filter === "all" || (state.filter === "reviewed") === Boolean(review(c.key).verdict),
    );

  /* ---------- renderers ---------- */
  function renderKpis() {
    const cases = visibleCases(),
      clusters = inDistrict();
    const accepted = clusters.filter((c) => review(c.key).verdict === "accepted");
    const reviewed = clusters.filter((c) => review(c.key).verdict);
    const items = [
      ["Complaints", cases.length],
      ["Repeat rate", pct(share(cases.filter((c) => c.repeat).length, cases.length))],
      ["Reopen rate", pct(share(cases.filter((c) => c.reopened).length, cases.length))],
      [
        "Beyond service standard",
        pct(share(sum(clusters.map((c) => c.overSla)), sum(clusters.map((c) => c.list.length)))),
      ],
      ["Sample classifier macro-F1", F1.toFixed(2)],
      ["Active spike alerts", clusters.filter((c) => c.alert).length],
      ["Root causes accepted", pct(share(accepted.length, reviewed.length))],
      ["Actions closed", pct(share(accepted.filter((c) => review(c.key).closed).length, accepted.length))],
    ];
    $("#scope").textContent = `· ${state.district ?? "all districts"}`;
    $("#kpis").replaceChildren(
      ...items.map(([label, value]) => h("div", {}, h("dt", {}, label), h("dd", {}, String(value)))),
    );
  }

  function renderTiles() {
    const counts = DISTRICTS.map((d) => CASES.filter((c) => c.district === d && c.repeat).length);
    const max = Math.max(...counts, 1);
    const tile = (name, count, heat, label) =>
      h(
        "li",
        {},
        h(
          "button",
          {
            class: "tile",
            type: "button",
            style: `--h:${heat}`,
            "aria-pressed": String(state.district === name),
            onclick: () => {
              state.district = name;
              renderAll();
            },
          },
          h("b", {}, String(count)),
          label,
        ),
      );
    $("#tiles").replaceChildren(
      tile(null, sum(counts), 0, "All districts"),
      ...DISTRICTS.map((d, i) => tile(d, counts[i], counts[i] / max, d)),
    );
    $("#chip").replaceChildren(
      ...(state.district
        ? [
            h(
              "span",
              { class: "chip" },
              `Showing ${state.district}`,
              h(
                "button",
                {
                  type: "button",
                  onclick: () => {
                    state.district = null;
                    renderAll();
                  },
                },
                "Clear filter",
              ),
            ),
          ]
        : []),
    );
  }

  function chartTable(series) {
    const row = (tag, cells) =>
      h(
        "tr",
        {},
        ...cells.map((cell, index) =>
          h(tag, tag === "th" ? { scope: "col" } : index === 0 ? { scope: "row" } : {}, String(cell)),
        ),
      );
    return h(
      "details",
      { class: "data" },
      h("summary", {}, "View chart data as a table"),
      h(
        "div",
        { class: "scroll" },
        h(
          "table",
          {},
          h("caption", { class: "vh" }, "Complaints per week"),
          h("thead", {}, row("th", ["Metric", ...series.map((_, i) => `Week ${i + 1}`)])),
          h("tbody", {}, row("td", ["Complaints", ...series])),
        ),
      ),
    );
  }

  function renderChart() {
    const series = Array(WEEKS).fill(0);
    visibleCases().forEach((c) => series[c.week]++);
    const W = 640,
      H = 180,
      pad = 30,
      peak = Math.max(...series, 1),
      spike = isSpike(series);
    const x = (i) => pad + (i * (W - 2 * pad)) / (WEEKS - 1),
      y = (n) => H - pad - (n / peak) * (H - 2 * pad);
    const chart = svg("svg", {
      viewBox: `0 0 ${W} ${H}`,
      class: "chart",
      role: "img",
      "aria-label": `Weekly complaints for ${state.district ?? "all districts"}: ${series.join(", ")}. Latest week ${series[WEEKS - 1]}${spike ? ", a spike" : ""}.`,
    });
    [0, 0.5, 1].forEach((f) =>
      chart.append(svg("line", { class: "grid", x1: pad, x2: W - pad, y1: y(peak * f), y2: y(peak * f) })),
    );
    chart.append(svg("text", { x: 2, y: y(peak) + 4 }, String(peak)), svg("text", { x: 2, y: y(0) + 4 }, "0"));
    chart.append(
      svg("polyline", {
        points: series.map((n, i) => `${x(i)},${y(n)}`).join(" "),
        fill: "none",
        stroke: "var(--pri)",
        "stroke-width": 2.5,
      }),
    );
    series.forEach((n, i) => {
      const dot = svg("circle", { cx: x(i), cy: y(n), r: spike && i === WEEKS - 1 ? 6 : 3.5, fill: "var(--pri)" });
      dot.append(svg("title", {}, `Week ${i + 1}: ${n} complaints`));
      chart.append(dot, svg("text", { x: x(i), y: H - 8, "text-anchor": "middle" }, `W${i + 1}`));
    });
    $("#chart").replaceChildren(chart, chartTable(series));
  }

  function renderAlerts() {
    const spikes = inDistrict().filter((c) => c.alert);
    const usual = (c) => Math.round(sum(c.series.slice(0, -1)) / (WEEKS - 1));
    $("#alerts").replaceChildren(
      ...(spikes.length
        ? spikes.map((c) =>
            h(
              "p",
              { class: "alert", role: "note" },
              `Emerging issue: ${TAX[c.service].label} in ${c.district}, ${c.zone}. ${c.series[WEEKS - 1]} complaints in the latest week against a usual ${usual(c)}.`,
            ),
          )
        : [h("p", { class: "mut" }, "No spike alerts for this selection.")]),
    );
  }

  function renderFilters() {
    $("#filters").replaceChildren(
      ...FILTERS.map(([id, label]) =>
        h(
          "button",
          {
            class: "btn",
            type: "button",
            "aria-pressed": String(state.filter === id),
            onclick: () => {
              state.filter = id;
              renderFilters();
              renderClusters();
            },
          },
          label,
        ),
      ),
    );
  }

  /** Accept / reject / close controls for one cluster. */
  function feedbackControls(cluster) {
    const status = h("p", { role: "status", class: "mut" });
    const button = (text, change) =>
      h(
        "button",
        {
          class: "btn",
          type: "button",
          onclick: () => {
            change();
            sync();
            renderKpis();
          },
        },
        text,
      );
    const toggle = (value) => () =>
      setReview(cluster.key, { verdict: review(cluster.key).verdict === value ? null : value });
    const accept = button("Accept cause", toggle("accepted"));
    const reject = button("Reject cause", toggle("rejected"));
    const close = button("Mark action closed", () => setReview(cluster.key, { closed: !review(cluster.key).closed }));
    function sync() {
      const r = review(cluster.key);
      status.textContent = r.verdict
        ? `You ${r.verdict} this hypothesis${r.closed ? " and closed the action" : ""}.`
        : "Awaiting officer review.";
      accept.setAttribute("aria-pressed", String(r.verdict === "accepted"));
      reject.setAttribute("aria-pressed", String(r.verdict === "rejected"));
      close.setAttribute("aria-pressed", String(Boolean(r.closed)));
      close.disabled = r.verdict !== "accepted";
    }
    sync();
    return [h("div", { class: "row" }, accept, reject, close), status];
  }

  function sparkline(series) {
    const peak = Math.max(...series, 1),
      pts = series.map((n, i) => `${(i * 78) / (WEEKS - 1) + 1},${21 - (n / peak) * 19}`).join(" ");
    const el = svg("svg", { viewBox: "0 0 80 22", class: "spark", "aria-hidden": "true" });
    el.append(svg("polyline", { points: pts, fill: "none", stroke: "var(--pri)", "stroke-width": 1.8 }));
    return el;
  }

  function clusterCard(c) {
    const def = TAX[c.service],
      level = priority(c.score);
    const evidence = c.list.filter((x) => x.reopened || x.repeat).slice(0, 3);
    return h(
      "details",
      { class: "cl" },
      h(
        "summary",
        {},
        h("span", { class: `prio prio-${level}` }, `${level} priority`),
        `${def.label} · ${c.district}, ${c.zone} · ${c.list.length} complaints`,
        sparkline(c.series),
      ),
      h(
        "div",
        { class: "in" },
        h(
          "p",
          {},
          h("span", { class: "tag" }, `${c.repeats} repeats`),
          h("span", { class: "tag" }, `${c.reopened} reopened`),
          h("span", { class: "tag" }, `${c.overSla} beyond ${def.sla}-day standard`),
          c.alert ? h("span", { class: "tag" }, "spike this week") : null,
        ),
        h(
          "p",
          { class: "mut" },
          `Ranked by volume (${c.list.length}), reopened cases (${c.reopened}, counted twice)${c.alert ? " and a spike bonus" : ""}.`,
        ),
        h("h3", {}, "Likely cause"),
        h("p", {}, def.cause),
        h("h3", {}, "Suggested preventive action"),
        h("p", {}, def.act),
        h("h3", {}, "Evidence"),
        ...evidence.map((x) => h("blockquote", { lang: langOf(x.text) }, `${x.id} (week ${x.week + 1}): ${x.text}`)),
        ...feedbackControls(c),
      ),
    );
  }

  function renderClusters() {
    const clusters = visibleClusters();
    $("#clusters").replaceChildren(
      ...(clusters.length
        ? clusters.map(clusterCard)
        : [h("p", { class: "mut" }, "No clusters match this selection.")]),
    );
  }

  function renderTry() {
    const input = $("#txt"),
      value = /** @type {HTMLTextAreaElement} */ (input).value;
    const redacted = redact(value),
      found = classify(redacted),
      tok = tokens(redacted);
    let best = { score: 0, id: "" };
    CASES.forEach((c) => {
      const score = jaccard(tok, c.tok);
      if (score > best.score) best = { score, id: c.id };
    });
    $("#count").textContent = `${sanitize(value).length} of ${CONFIG.maxTextLength} characters`;
    $("#try-out").replaceChildren(
      h("p", {}, h("b", {}, "After redaction: "), h("span", { lang: langOf(redacted) }, redacted || "(empty)")),
      h(
        "p",
        {},
        h("b", {}, "Service: "),
        TAX[found.service]?.label ?? "Not recognised",
        found.hits.length ? h("span", { class: "mut" }, ` (matched: ${found.hits.join(", ")})`) : null,
      ),
      h(
        "p",
        {},
        h("b", {}, "Closest earlier complaint: "),
        best.id
          ? `${pct(best.score)} similar to ${best.id}${best.score >= CONFIG.nearDuplicate ? ", so this looks like a repeat" : ""}`
          : "none",
      ),
    );
  }

  function renderAll() {
    renderKpis();
    renderTiles();
    renderChart();
    renderAlerts();
    renderFilters();
    renderClusters();
  }

  /* ---------- actions ---------- */
  function exportReviewLog() {
    const rows = CLUSTERS.map((c) => ({
      district: c.district,
      zone: c.zone,
      service: TAX[c.service].label,
      complaints: c.list.length,
      repeats: c.repeats,
      reopened: c.reopened,
      beyond_standard: c.overSla,
      spike: c.alert ? "yes" : "no",
      priority: priority(c.score),
      officer_verdict: review(c.key).verdict || "pending",
      action_closed: review(c.key).closed ? "yes" : "no",
    }));
    const url = URL.createObjectURL(new Blob([toCsv(rows)], { type: "text/csv" }));
    h("a", { href: url, download: "review-log.csv" }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    $("#toast").textContent = `Review log prepared (${rows.length} clusters).`;
  }

  function toggleTheme(event) {
    const button = event.currentTarget,
      dark = button.getAttribute("aria-pressed") !== "true";
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    button.setAttribute("aria-pressed", String(dark));
    button.textContent = dark ? "Light theme" : "Dark theme";
  }

  function renderComplaintAnalysis(analysis) {
    const hindi = langOf(analysis.summary) === "hi";
    const details = TAX[analysis.service];
    const labels = hindi
      ? {
          service: "सेवा",
          urgency: "तात्कालिकता (सलाह)",
          summary: "शिकायत का सार",
          cause: "संभावित कारण",
          action: "सुझाई गई रोकथाम कार्रवाई",
          unknown: "अन्य / स्पष्ट नहीं",
        }
      : {
          service: "Service",
          urgency: "Urgency (advisory)",
          summary: "Summary",
          cause: "Likely cause",
          action: "Suggested preventive action",
          unknown: "Other / unclear",
        };
    const service = hindi ? (details?.labelHi ?? labels.unknown) : (details?.label ?? labels.unknown);
    const urgency = hindi ? { high: "उच्च", medium: "मध्यम", low: "कम" }[analysis.urgency] : analysis.urgency;
    $("#complaint-result").replaceChildren(
      h(
        "article",
        { class: "analysis-result", lang: hindi ? "hi" : "en" },
        h("p", {}, h("b", {}, `${labels.service}: `), service),
        h("p", {}, h("b", {}, `${labels.urgency}: `), urgency),
        h("h3", {}, labels.summary),
        h("p", {}, analysis.summary),
        h("h3", {}, labels.cause),
        h("p", {}, analysis.likely_cause),
        h("h3", {}, labels.action),
        h("p", {}, analysis.suggested_action),
      ),
    );
  }

  async function submitComplaint(event) {
    event.preventDefault();
    const input = /** @type {HTMLTextAreaElement} */ ($("#complaint-text"));
    const text = redact(input.value);
    const status = $("#complaint-status");
    const button = /** @type {HTMLButtonElement} */ ($("#complaint-submit"));
    if (!text.trim()) {
      status.textContent = "Enter complaint text before requesting analysis.";
      input.focus();
      return;
    }
    button.disabled = true;
    $("#complaint-result").replaceChildren();
    status.textContent = "Analyzing redacted text with built-in rules…";
    try {
      let response;
      try {
        response = await fetch("/api/complaints/analyze", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text }),
        });
      } catch {
        throw new Error("Could not reach the analysis server. Start the site with npm start and try again.");
      }
      let data;
      try {
        data = await response.json();
      } catch {
        throw new Error("The analysis server returned an unreadable response.");
      }
      if (!response.ok) throw new Error(data.error || "Complaint analysis failed.");
      renderComplaintAnalysis(data.analysis);
      status.textContent =
        langOf(text) === "hi"
          ? "स्थानीय शब्द-आधारित विश्लेषण पूरा हुआ। इसे सहेजा नहीं गया है; अधिकारी इन सुझावों की समीक्षा करें।"
          : "Local keyword-based analysis complete. It was not saved; an officer must review these suggestions.";
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : "Complaint analysis failed.";
    } finally {
      button.disabled = false;
    }
  }

  function updateComplaintCount() {
    const input = /** @type {HTMLTextAreaElement} */ ($("#complaint-text"));
    $("#complaint-count").textContent = `${sanitize(input.value).length} of ${CONFIG.maxTextLength} characters`;
    $("#complaint-status").textContent = "";
    $("#complaint-result").replaceChildren();
  }

  /* ---------- boot ---------- */
  $("#txt").addEventListener("input", renderTry);
  $("#theme").addEventListener("click", toggleTheme);
  $("#export").addEventListener("click", exportReviewLog);
  $("#complaint-text").addEventListener("input", updateComplaintCount);
  $("#complaint-form").addEventListener("submit", submitComplaint);
  renderAll();
  renderTry();
})();
