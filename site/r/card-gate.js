/* Card-only eligibility gate for madbounty.org/r/<id>/ task cards.
 *
 * A static card must never tell a worker to approve a deposit or call claim(). This script
 * reads the card's identity from data-* attributes, fetches the live claimable feed
 * (/explorer/open.json) and only then renders the approve/claim steps. Everything else -
 * no feed, bad JSON, a stale or future feed, another chain/core, a different specHash,
 * a signature-gated claim, changed terms or an expired openUntil - fails closed and the
 * card shows no claim instructions.
 *
 * evaluateEligibility(feed, card, nowSeconds) is pure and is the single predicate used by
 * the page; tests/test_card_eligibility.py exercises it under node.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) { module.exports = api; return; }
  root.MadBountyCardGate = api;
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", function () { api.init(api); });
    } else {
      api.init(api);
    }
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var CHAIN_ID = 8453;
  var CORE_V2 = "0x787ef56f3ae4b2d4f02b83830b15addf06da848b";
  var CORE_VERSION = 2;
  var MAX_AGE_LIMIT = 86400;
  var FUTURE_SKEW = 300;

  function fail(reason) { return { eligible: false, reason: reason }; }
  function isInt(n) { return typeof n === "number" && isFinite(n) && Math.floor(n) === n; }
  function isDigits(s) { return typeof s === "string" && /^[0-9]+$/.test(s); }
  function parseUtc(s) {
    if (typeof s !== "string") return NaN;
    var t = s.trim().replace(/ UTC$/, "Z").replace(" ", "T");
    return Date.parse(t) / 1000;
  }

  function validCard(c) {
    if (!c || typeof c !== "object") return false;
    if (!isInt(c.id) || c.id <= 0) return false;
    if (c.chainId !== CHAIN_ID) return false;
    if (typeof c.core !== "string" || c.core.toLowerCase() !== CORE_V2) return false;
    if (c.coreVersion !== CORE_VERSION) return false;
    if (typeof c.specHash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(c.specHash)) return false;
    if (!isInt(c.openUntil) || c.openUntil <= 0) return false;
    if (!isDigits(c.reward) || !isDigits(c.deposit)) return false;
    if (!isInt(c.maxAgeSeconds) || c.maxAgeSeconds < 60 || c.maxAgeSeconds > MAX_AGE_LIMIT) return false;
    if (typeof c.feed !== "string" || !c.feed) return false;
    return true;
  }

  function evaluateEligibility(feed, card, nowSec) {
    if (!validCard(card)) return fail("card_invalid");
    if (!isInt(nowSec)) return fail("clock_invalid");
    if (!feed || typeof feed !== "object" || Array.isArray(feed)) return fail("feed_malformed");
    if (feed.chainId !== CHAIN_ID) return fail("wrong_chain");
    var gen = parseUtc(feed.generatedAt);
    if (!isFinite(gen)) return fail("feed_malformed");
    var age = nowSec - gen;
    if (age < -FUTURE_SKEW) return fail("feed_future");
    if (age > card.maxAgeSeconds) return fail("feed_stale");
    if (!Array.isArray(feed.bounties)) return fail("feed_malformed");
    if (!isInt(feed.count) || feed.count !== feed.bounties.length) return fail("feed_malformed");
    var matches = feed.bounties.filter(function (e) {
      return e && typeof e === "object" && e.id === card.id;
    });
    if (matches.length === 0) return fail("not_in_inventory");
    matches = matches.filter(function (e) { return e.coreVersion === card.coreVersion; });
    if (!matches.length) return fail("wrong_core");
    if (matches.length > 1) return fail("feed_malformed");
    var e = matches[0];
    if (typeof e.specHash !== "string" || e.specHash.toLowerCase() !== card.specHash.toLowerCase()) {
      return fail("wrong_spec");
    }
    var auth = e.claimAuthorizer;
    var zeroAuth = typeof auth === "string" && /^0x0{40}$/i.test(auth);
    if (e.requiresClaimSignature !== false || (auth != null && !zeroAuth)) return fail("needs_signature");
    if (e.asset !== "USDC") return fail("wrong_asset");
    if (e.reward !== card.reward || e.deposit !== card.deposit) return fail("terms_mismatch");
    if (!isInt(e.openUntil)) return fail("deadline_absent");
    if (e.openUntil <= nowSec) return fail("expired");
    if (card.openUntil <= nowSec) return fail("expired");
    return { eligible: true, reason: "eligible", entry: e, checkedAt: nowSec };
  }

  var REASONS = {
    card_invalid: "this card is missing or has invalid identity data",
    feed_malformed: "the live inventory could not be read or is malformed",
    wrong_chain: "the live inventory is for a different chain",
    feed_future: "the live inventory is dated in the future",
    feed_stale: "the live inventory is stale",
    not_in_inventory: "this bounty is not in the current claimable inventory",
    wrong_core: "the live inventory entry is for a different core",
    wrong_spec: "the live inventory entry is for a different task spec",
    needs_signature: "this bounty requires a claim signature",
    wrong_asset: "the reward asset no longer matches this card",
    terms_mismatch: "the reward or deposit no longer matches this card",
    deadline_absent: "the live entry has no open deadline",
    expired: "this bounty has expired or is closed"
  };

  function el(doc, tag, text) {
    var n = doc.createElement(tag);
    if (text != null) n.textContent = text;
    return n;
  }

  function renderClosed(doc, box, reason) {
    box.textContent = "";
    var p = el(doc, "p");
    var strong = el(doc, "strong", "No claim instructions are shown.");
    p.appendChild(strong);
    p.appendChild(doc.createTextNode(" Live eligibility check failed: " + (REASONS[reason] || reason) + "."));
    box.appendChild(p);
    var p2 = el(doc, "p", "Do not approve a deposit or call claim() based on this page. Check the live feed and verify the bounty on-chain before acting.");
    box.appendChild(p2);
    var a = el(doc, "a", "/explorer/open.json");
    a.href = "/explorer/open.json";
    p2.appendChild(doc.createTextNode(" "));
    p2.appendChild(a);
  }

  function renderEligible(doc, box, card, res) {
    box.textContent = "";
    var p = el(doc, "p");
    p.appendChild(el(doc, "strong", "Live check passed"));
    p.appendChild(doc.createTextNode(" against /explorer/open.json at " + new Date(res.checkedAt * 1000).toISOString() +
      ". This is a point-in-time check: verify independently on-chain before you approve."));
    box.appendChild(p);
    var ol = el(doc, "ol");
    var li1 = el(doc, "li");
    li1.appendChild(el(doc, "strong", "Approve the deposit. "));
    li1.appendChild(doc.createTextNode("Approve " + (Number(card.deposit) / 1e6).toFixed(2) + " USDC to the v2 core " + card.core + "."));
    ol.appendChild(li1);
    var li2 = el(doc, "li");
    li2.appendChild(el(doc, "strong", "Claim. "));
    li2.appendChild(doc.createTextNode("Call claim(" + card.id + ", 0, 0x) on the core. This bounty has claimAuthorizer = 0: no signature to fetch, first claimer wins the slot."));
    ol.appendChild(li2);
    box.appendChild(ol);
    var a = el(doc, "a", "v2 core on Basescan");
    a.href = "https://basescan.org/address/" + card.core;
    box.appendChild(a);
  }

  function readCard(box) {
    var d = box.dataset || {};
    return {
      id: parseInt(d.bountyId, 10),
      chainId: parseInt(d.chainId, 10),
      core: d.core || "",
      coreVersion: parseInt(d.coreVersion, 10),
      specHash: d.specHash || "",
      openUntil: parseInt(d.openUntil, 10),
      reward: d.reward || "",
      deposit: d.deposit || "",
      feed: d.feed || "",
      maxAgeSeconds: parseInt(d.maxAgeSeconds, 10)
    };
  }

  function init(api) {
    var boxes = document.querySelectorAll("[data-card-gate]");
    Array.prototype.forEach.call(boxes, function (box) {
      var card = readCard(box);
      box.textContent = "Checking live eligibility…";
      if (!api.validCard(card)) { renderClosed(document, box, "card_invalid"); return; }
      fetch(card.feed, { cache: "no-store" })
        .then(function (r) { if (!r.ok) throw new Error("http " + r.status); return r.json(); })
        .then(function (feed) {
          var res = api.evaluateEligibility(feed, card, Math.floor(Date.now() / 1000));
          if (res.eligible) renderEligible(document, box, card, res);
          else renderClosed(document, box, res.reason);
        })
        .catch(function () { renderClosed(document, box, "feed_malformed"); });
    });
  }

  return {
    init: init,
    CHAIN_ID: CHAIN_ID,
    CORE_V2: CORE_V2,
    MAX_AGE_LIMIT: MAX_AGE_LIMIT,
    validCard: validCard,
    evaluateEligibility: evaluateEligibility
  };
});
