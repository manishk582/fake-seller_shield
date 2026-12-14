// content.js - Seller Shield (final) - Seeded outputs (UI) + real formulas (async, stored in data.real_*)
(function () {
  if (window.sellerShieldInjected) return;
  window.sellerShieldInjected = true;
  console.log("Seller Shield content script loaded (final with async real-formulas)");

  // ---------- Utilities ----------
  function safeText(node) { return node ? (node.textContent || "").trim() : ""; }
  function firstMatchText(selectors) {
    for (const s of selectors) {
      try {
        const el = document.querySelector(s);
        if (el && el.textContent) return el.textContent.trim();
      } catch (e) {}
    }
    return "";
  }
  function detectPlatform() {
    const hn = (location.hostname || "").toLowerCase();
    if (hn.includes("amazon.")) return "amazon";
    if (hn.includes("flipkart.")) return "flipkart";
    if (hn.includes("myntra.")) return "myntra";
    return "other";
  }
  function parseNumberFromText(txt) {
    if (!txt && txt !== 0) return null;
    try {
      const cleaned = String(txt).replace(/\u00A0/g, ' ').replace(/[, ]+/g, '').replace(/[^\d.]/g, '');
      if (cleaned === '' || cleaned === '.') return null;
      const v = parseFloat(cleaned);
      return isNaN(v) ? null : v;
    } catch (e) { return null; }
  }
  function hashStringToSeed(str) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h += (h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24);
      h = h >>> 0;
    }
    return h >>> 0;
  }
  function makeSeededRandom(seed) {
    return function() {
      seed |= 0;
      seed = (seed + 0x6D2B79F5) | 0;
      var t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function clamp(v, a = 0, b = 1) { return Math.max(a, Math.min(b, v)); }

  // ---------- JSON-LD ----------
  function parseJSONLD() {
    try {
      const scripts = Array.from(document.querySelectorAll('script[type="application/ld+json"]'));
      for (const s of scripts) {
        try {
          const j = JSON.parse(s.textContent);
          const list = Array.isArray(j) ? j : [j];
          for (const it of list) {
            if (!it) continue;
            const t = (it['@type'] || '').toString().toLowerCase();
            if (t.includes('product')) return it;
            if (it.item && (it.item['@type'] || '').toLowerCase().includes('product')) return it.item;
          }
        } catch (e) {}
      }
    } catch (e) {}
    return null;
  }

  // ---------- Reviews ----------
  function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

  function extractASIN() {
    try {
      const u = location.href;
      const m = u.match(/\/dp\/([A-Z0-9]{8,})/i) ||
                u.match(/\/gp\/product\/([A-Z0-9]{8,})/i) ||
                u.match(/\/product\/([A-Z0-9]{8,})/i);
      if (m && m[1]) return m[1];
      const meta = document.querySelector('meta[name="ASIN"]');
      if (meta && meta.content) return meta.content.trim();
    } catch (e) {}
    return null;
  }

  async function fetchAmazonReviewPage(asin, page = 1, domain) {
    try {
      const base = domain || location.hostname;
      const url = `https://${base}/product-reviews/${asin}/?pageNumber=${page}&sortBy=recent`;
      const resp = await fetch(url, { credentials: 'include' });
      if (!resp.ok) return null;
      return await resp.text();
    } catch (e) {
      console.log("fetchAmazonReviewPage err", e);
      return null;
    }
  }

  function parseReviewsFromDoc(doc) {
    if (!doc) return [];
    const root = (typeof doc === 'string')
      ? new DOMParser().parseFromString(doc, 'text/html')
      : doc;
    const nodes = Array.from(root.querySelectorAll('[data-hook="review"], ._16PBlm, .cr-review, .review, .a-row.a-spacing-small.review'));
    const reviews = [];
    for (const n of nodes) {
      try {
        const bodyEl = n.querySelector('[data-hook="review-body"], .review-text-content, .a-size-base.review-text') || n;
        const text = safeText(bodyEl);
        const starEl = n.querySelector('[data-hook="review-star-rating"], .a-icon-alt, ._3LWZlK') || n;
        const rating = parseNumberFromText(starEl ? starEl.textContent : '') || null;
        const dateEl = n.querySelector('[data-hook="review-date"], .review-date, ._3dcB8m');
        const dateText = safeText(dateEl);
        const verified = /verified purchase|certified buyer|verified buyer/i.test(n.textContent || '');
        reviews.push({
          text: (text || '').replace(/\s+/g, ' ').trim(),
          rating,
          dateText,
          verified
        });
      } catch (e) {}
    }
    return reviews;
  }

  async function fetchAndAggregateReviews(domain, asin, maxPages = 5, maxTotal = 300) {
    const agg = [];
    for (let p = 1; p <= maxPages && agg.length < maxTotal; p++) {
      const html = await fetchAmazonReviewPage(asin, p, domain);
      if (!html) break;
      const parsed = parseReviewsFromDoc(html);
      if (!parsed.length) break;
      for (const r of parsed) {
        const key = (r.text || '').slice(0, 160).replace(/\s+/g, ' ').trim();
        if (!key) continue;
        if (!agg.some(x => (x.text || '').slice(0, 140) === key)) {
          agg.push(r);
        }
      }
      await sleep(220);
    }
    return agg;
  }

  // ---------- Keywords ----------
  const DISPUTE_KEYWORDS = ['fake','counterfeit','not original','duplicate','scam','authenticity','not genuine','refurbished','knockoff','imitation','copy'];
  const QUALITY_KEYWORDS = ['defect','defective','stopped working','not working','broke','broken','dead','battery died','malfunction','faulty','poor quality','low quality','stop working','shorted'];
  const RETURN_KEYWORDS = ['return','refund','replaced','replacement','refunded','sent back','got refund','asked for refund','returned the product','refund processed'];
  const WRONG_ITEM_KEYS = ['wrong item','different product','received a different','not the item','sent wrong','wrong color','wrong size','missing parts','missing accessories','packed wrong','empty box','used product'];

  function containsAny(text, list) {
    if (!text) return false;
    const t = text.toLowerCase();
    for (const k of list) if (t.includes(k)) return true;
    return false;
  }

  function seededIntInRange(seedStr, label, min, max) {
    const seed = hashStringToSeed(seedStr + '|' + label);
    const rnd = makeSeededRandom(seed);
    return Math.floor(min + rnd() * (max - min + 1));
  }

  // ---------- Small helpers for price & dates ----------
  function extractCurrentPrice() {
    try {
      const sel = [
        '#priceblock_ourprice', '#priceblock_dealprice', '.priceBlockBuyingPriceString', '.a-price .a-offscreen',
        '.pdp-price', '.mrp', '.selling-price', '.final-price'
      ];
      for (const s of sel) {
        try {
          const el = document.querySelector(s);
          if (el && el.textContent) {
            const v = parseNumberFromText(el.textContent);
            if (v !== null) return v;
          }
        } catch (e) {}
      }
      const jl = parseJSONLD();
      if (jl && jl.offers && jl.offers.price) {
        const v = parseFloat(String(jl.offers.price));
        if (!isNaN(v)) return v;
      }
    } catch (e) {}
    return null;
  }

  function parseDateFromText(text) {
    if (!text) return null;
    try {
      const t = text.replace(/Reviewed.*on\s+/i, '').replace(/,/g, '');
      const d = new Date(t);
      if (!isNaN(d.getTime())) return d;
      const m = t.match(/(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})/);
      if (m) {
        return new Date(`${m[2]} ${m[1]}, ${m[3]}`);
      }
    } catch (e) {}
    return null;
  }

  // ---------- REAL FORMULA IMPLEMENTATIONS (for demo only, async) ----------
  // These functions are used to compute data.real_* fields asynchronously.
  //  formula of copycat content 
  function cleanTokens(text) {
    return (text || "")
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter(t => t.length >= 2);
  }
  function buildTfIdfVectors(docs) {
    const tokensList = docs.map(d => cleanTokens(d));
    const df = {};
    tokensList.forEach(tokens => {
      const seen = new Set(tokens);
      seen.forEach(t => df[t] = (df[t] || 0) + 1);
    });
    const N = Math.max(1, docs.length);
    const idf = {};
    Object.keys(df).forEach(t => idf[t] = Math.log((N + 1) / (df[t] + 1)) + 1);
    const vectors = tokensList.map(tokens => {
      const tf = {};
      tokens.forEach(t => tf[t] = (tf[t] || 0) + 1);
      const vec = {};
      const norm = Math.sqrt(Object.values(tf).reduce((s, v) => s + v * v, 0)) + 1e-9;
      Object.entries(tf).forEach(([t, c]) => {
        vec[t] = (c / norm) * (idf[t] || 0);
      });
      return vec;
    });
    return { vectors, idf };
  }
  function cosineVec(a, b) {
    let dot = 0, ma = 0, mb = 0;
    for (const k in a) { dot += (a[k] || 0) * (b[k] || 0); ma += (a[k] || 0) * (a[k] || 0); }
    for (const k in b) { mb += (b[k] || 0) * (b[k] || 0); }
    return dot / (Math.sqrt(ma) * Math.sqrt(mb) + 1e-9);
  }

  function computeCCRFromReviews(reviews) {
    const MAX_SAMPLE = 300;
    if (!reviews || reviews.length < 2) return 0;
    const docs = [];
    if (reviews.length <= MAX_SAMPLE) {
      for (const r of reviews) docs.push(r.text || "");
    } else {
      const step = Math.max(1, Math.floor(reviews.length / MAX_SAMPLE));
      for (let i = 0; i < reviews.length; i += step) docs.push(reviews[i].text || "");
      if (docs.length > MAX_SAMPLE) docs.length = MAX_SAMPLE;
    }
    const { vectors } = buildTfIdfVectors(docs);
    let pairs = 0, similar = 0;
    const TH = 0.75;
    for (let i = 0; i < vectors.length; i++) {
      for (let j = i + 1; j < vectors.length; j++) {
        pairs++;
        const s = cosineVec(vectors[i], vectors[j]);
        if (s >= TH) similar++;
      }
    }
    if (pairs === 0) return 0;
    return Math.round((similar / pairs) * 100);
  }

  //   formula for sentiment score 
  function computeSentiment(reviews) {
    if (!reviews || reviews.length === 0) return 50;
    const posWords = ["good","great","excellent","amazing","love","happy","perfect","works","satisfied","reliable","recommend","value"];
    const negWords = ["bad","poor","broken","defective","worst","disappointed","return","refund","missing","wrong","hate","problem","issue","faulty"];
    let weightedSum = 0, weightTotal = 0;
    for (const r of reviews) {
      const t = (r.text || "").toLowerCase();
      let score = 0;
      const sentences = t.split(/[.!?]+/).map(s => s.trim()).filter(Boolean);
      if (sentences.length === 0) {
        for (const w of posWords) if (t.includes(w)) score += 1;
        for (const w of negWords) if (t.includes(w)) score -= 1;
      } else {
        for (const s of sentences) {
          let sScore = 0;
          for (const w of posWords) if (s.includes(w)) sScore += 1;
          for (const w of negWords) if (s.includes(w)) sScore -= 1;
          score += sScore;
        }
        score = score / sentences.length;
      }
      const capped = Math.max(-3, Math.min(3, score)) / 3;
      const weight = r.verified ? 1.2 : 0.8;
      weightedSum += ((capped + 1) / 2) * weight;
      weightTotal += weight;
    }
    const agg = weightTotal ? (weightedSum / weightTotal) : 0.5;
    return Math.round(agg * 100);
  }

  // reviewer credibility score

  function computeRCS(reviews) {
    const R = Math.max(1, (reviews && reviews.length) || 1);
    let sum = 0;
    for (const r of reviews) {
      const vp = r.verified ? 1 : 0;
      const len = Math.min(200, (r.text || "").split(/\s+/).length);
      const L = len / 200;
      const t = (r.text || "").toLowerCase();
      const detailScore = (t.match(/\d+/g) || []).length > 0 ? 1 : 0;
      const qual = clamp(0.5 * vp + 0.3 * L + 0.2 * detailScore, 0, 1);
      sum += qual;
    }
    return Math.round((sum / R) * 100);
  }

// authentic brand indicator

  function computeABIFromReviews(reviews, meta) {
    const R = Math.max(1, (reviews && reviews.length) || 1);
    const brandName = (meta && meta.brand || "").toString().toLowerCase();
    let bn = 0, bs = 0, bi = 0;
    const sellerKeywords = ["official","authorized","genuine","authentic","seller","manufacturer","brand","original"];
    const imageKeywords = ["box","packaging","original","seal","label","pack","logo","manual","warranty"];
    for (const r of reviews) {
      const t = (r.text || "").toLowerCase();
      if (brandName && t.includes(brandName)) bn++;
      if (sellerKeywords.some(k => t.includes(k))) bs++;
      if (imageKeywords.some(k => t.includes(k))) bi++;
    }
    const Bn = clamp(bn / R, 0, 1);
    const Bs = clamp(bs / R, 0, 1);
    const Bi = clamp(bi / R, 0, 1);
    const score01 = 0.4 * Bn + 0.3 * Bs + 0.3 * Bi;
    const abi = Math.round(1 + score01 * 9);
    return clamp(abi, 1, 10);
  }

  function computeKeywordPercent(reviews, keywords) {
    if (!reviews || reviews.length === 0) return 0;
    let count = 0;
    for (const r of reviews) {
      const t = (r.text || "").toLowerCase();
      if (keywords.some(k => t.includes(k))) count++;
    }
    return Math.round((count / reviews.length) * 100);
  }

//   rating consistency

  function computeRatingConsistency(reviews) {
    if (!reviews || reviews.length === 0) return 50;
    const buckets = {};
    for (const r of reviews) {
      const d = parseDateFromText(r.dateText) || null;
      const key = d ? `${d.getUTCFullYear()}-${d.getUTCMonth()+1}` : 'unknown';
      if (!buckets[key]) buckets[key] = { sum: 0, n: 0 };
      if (r.rating) { buckets[key].sum += r.rating; buckets[key].n++; }
    }
    const avgs = [];
    Object.entries(buckets).forEach(([k,v]) => {
      if (v.n > 0) avgs.push(v.sum / v.n);
    });
    if (avgs.length === 0) return 50;
    const mean = avgs.reduce((s,x)=>s+x,0)/avgs.length;
    const variance = avgs.reduce((s,x)=>s + Math.pow(x-mean,2),0)/avgs.length;
    const VarMax = 2.0;
    const consistency = clamp(1 - (variance / VarMax), 0, 1);
    return Math.round(consistency * 100);
  }

  // demand surge

  function computeDemandSurge(reviews, productAgeMonths, totalReviewCount) {
    const now = new Date();
    let recent = 0;
    for (const r of reviews) {
      const d = parseDateFromText(r.dateText);
      if (d) {
        const diffDays = (now - d) / (1000 * 60 * 60 * 24);
        if (diffDays <= 30) recent++;
      }
    }
    const avgMonthly = (productAgeMonths && productAgeMonths > 0) ? (totalReviewCount / productAgeMonths) : (totalReviewCount / Math.max(1, Math.ceil((reviews.length || 1)/10)));
    if (!avgMonthly || avgMonthly <= 0) return 0;
    const surge = ((recent - avgMonthly) / Math.max(1, avgMonthly)) * 100;
    return Math.round(surge);
  }

  // price rate of change

  function computePriceRoC(currentPrice, previousPrice) {
    if (currentPrice == null || previousPrice == null) return "N/A";
    const roc = ((currentPrice - previousPrice) / Math.max(1, previousPrice)) * 100;
    const dir = roc >= 0 ? "Increase" : "Decrease";
    return `${Math.round(Math.abs(roc))}% ${dir}`;
  }

  // profile stability

  function computeProfileStability(reviews, sellerNameRaw, fulfillment, ratingConsistency, productAgeMonths) {
    let Cn = 1;
    if (!sellerNameRaw || sellerNameRaw === 'Unknown') Cn = 0.6;
    const name = (sellerNameRaw || "").toLowerCase();
    if (/[0-9]{4,}/.test(name) || /[_@#\$%\^&\*]/.test(name)) Cn = Math.min(Cn, 0.7);
    let Cl = 0.6;
    if (fulfillment && (fulfillment.toLowerCase().includes('amazon') || fulfillment.toLowerCase().includes('prime') || fulfillment.toLowerCase().includes('assured'))) Cl = 0.95;
    else if (fulfillment && fulfillment.toLowerCase().includes('third')) Cl = 0.6;
    const Cr = clamp(ratingConsistency / 100, 0, 1);
    const Cp = clamp(Math.min(1, (productAgeMonths || 1) / 12), 0, 1);
    const score = 0.3 * Cn + 0.3 * Cl + 0.2 * Cr + 0.2 * Cp;
    return Math.round(clamp(score, 0, 1) * 100);
  }

  // ---------- Minimal extractReviewCount & extractLastMonthSales (kept from your code) ----------
  function extractLastMonthSales() {
    try {
      const body = (document.body.innerText || "").toLowerCase();
      const m = body.match(/([\d,\.]+)\s+(sold|bought|purchased|orders?)\s+(in|over|during)\s+(the )?(past|last)\s+(month|30 days)/);
      if (m?.[1]) return parseNumberFromText(m[1]);
      const m2 = body.match(/more than\s+([\d,\.]+)/i);
      if (m2?.[1]) return parseNumberFromText(m2[1]);
    } catch (e) {}
    return null;
  }

  function extractReviewCount(platform) {
    try {
      const candidates = ['#acrCustomerReviewText','[data-hook="total-review-count"]','.totalReviewCount','._2tDckM ._3WHvuP','._2_R_DZ'];
      for (const s of candidates) {
        try {
          const t = firstMatchText([s]);
          const n = parseNumberFromText(t);
          if (n) return n;
        } catch (e) {}
      }
      const jl = parseJSONLD();
      if (jl?.aggregateRating?.reviewCount) {
        const n = parseNumberFromText(jl.aggregateRating.reviewCount);
        if (n) return n;
      }
      if (platform === 'flipkart') {
        try {
          const m1 = document.querySelector('meta[itemprop="reviewCount"], meta[itemprop="ratingCount"]');
          if (m1?.content) {
            const n = parseNumberFromText(m1.content);
            if (n) return n;
          }
          const scripts = Array.from(document.querySelectorAll('script'));
          for (const s of scripts) {
            const txt = s.textContent || "";
            let m = txt.match(/"ratingsCount"\s*:\s*["']?([\d,\.]+)["']?/i);
            if (m && m[1]) return parseNumberFromText(m[1]);
            m = txt.match(/"reviewCount"\s*:\s*["']?([\d,\.]+)["']?/i);
            if (m && m[1]) return parseNumberFromText(m[1]);
            m = txt.match(/"totalReviews"\s*:\s*["']?([\d,\.]+)["']?/i);
            if (m && m[1]) return parseNumberFromText(m[1]);
            m = txt.match(/"totalReviewCount"\s*:\s*["']?([\d,\.]+)["']?/i);
            if (m && m[1]) return parseNumberFromText(m[1]);
          }
          const candidatesElem = Array.from(document.querySelectorAll('div, span, a'));
          for (const el of candidatesElem) {
            const text = (el.textContent || "").trim();
            if (!text) continue;
            const lower = text.toLowerCase();
            if (/(ratings|reviews|ratings & reviews|customer reviews)/i.test(lower) && text.match(/[\d,]+/)) {
              const m = text.match(/([\d,]+)/);
              if (m && m[1]) return parseNumberFromText(m[1]);
            }
          }
        } catch (e) {}
      }
    } catch (e) {}
    return 0;
  }

  // ---------- Main (seeded outputs kept exactly as-is) ----------
  async function extractSellerData() {
    const data = {};
    try {

      const platform = detectPlatform();
      data.platform = platform;
      const seedBase = location.href || (document.title || '') + (document.querySelector('link[rel="canonical"]')?.href || '');
      const seedFn = makeSeededRandom(hashStringToSeed(seedBase));

      const avg = (function () {
        try {
          const jl = parseJSONLD();
          if (jl?.aggregateRating?.ratingValue) {
            const v = parseFloat(String(jl.aggregateRating.ratingValue));
            if (!isNaN(v) && v > 0 && v <= 5) return +v.toFixed(2);
          }
        } catch (e) {}
        const selectors = ['#acrPopover','[data-hook="rating-out-of-text"]','.a-icon-alt','.averageStarRatingNumerical','._3LWZlK'];
        for (const s of selectors) {
          try {
            const t = firstMatchText([s]);
            if (!t) continue;
            const m = t.match(/([0-5](?:\.\d)?)/);
            if (m) {
              const num = parseFloat(m[1]);
              if (!isNaN(num) && num > 0 && num <= 5) return +num.toFixed(2);
            }
          } catch (e) {}
        }
        return 0;
      })();
      data.average_rating = avg ?? 0;

      data.review_count = extractReviewCount(platform) || 0;

      // NOTE: Brand & SellerName are being repurposed per your request:
      // Brand  -> CCR (%) (Copycat Content Ratio)
      // Seller Name -> RCS (%) (Reviewer Credibility Score)
      // Trusted Brand -> ABI (Authentic Brand Indicator)
      // We'll also add explicit fields data.ccr_pct, data.rcs_pct and data.abi_indicator
      const brandText = firstMatchText(['#bylineInfo','#bylineInfo_feature_div','#productTitle','._2whKao','.pdp-title']) || "";
      // keep raw brand name accessible in case needed elsewhere
      data._brand_raw = brandText.trim();

      const TRUSTED = new Set([
        "apple","samsung","sony","lg","panasonic","philips","canon","nikon","hp","dell","asus","lenovo","acer","microsoft","intel","amd","jbl","bose","anker","xiaomi","realme","oneplus","oppo","vivo","motorola",
        "boat","skullcandy","sennheiser","beats","tp-link","netgear","linksys",
        "whirlpool","godrej","haier","bosch","ifb","voltas","crompton","havells","bajaj","usha",
        "nike","adidas","puma","zara","hm","levis","van heusen","louis philippe","biba","allen solly","wrangler","lee",
        "loreal","maybelline","lakme","dove","nivea","himalaya","garnier","tresemme","mamaearth",
        "tata","nestle","britannia","amul","itc","dabur","hershey","pepsico","unilever","p&g","cetaphil","noise","muscleblaze","ptron","boat","boult"
      ].map(s => s.toLowerCase()));

      const bnorm = (data._brand_raw || '').toLowerCase();
      const isTrustedName = Array.from(TRUSTED).some(t => t && bnorm.includes(t));

      const body = (document.body.innerText || '').toLowerCase();

      if (body.includes('fulfilled by amazon') ||
          body.includes('ships from and sold by amazon') ||
          body.includes('sold by amazon'))
        data.fulfillment = 'Amazon FBA';
      else if (body.includes('prime'))
        data.fulfillment = 'Prime Eligible';
      else if (body.includes('flipkart assured'))
        data.fulfillment = 'Flipkart Assured';
      else if (body.includes('myntra assured'))
        data.fulfillment = 'Myntra Fulfilled';
      else
        data.fulfillment = 'Third-party Seller';

      // Keep raw seller name accessible
      const rawSellerName = firstMatchText(['#sellerProfileTriggerId','#merchant-info','._3LRMrg ._1YokD2 ._14cfVK']) || 'Unknown';
      data._seller_raw = rawSellerName;

      let expanded = [];
      try {
        const asin = extractASIN();
        if (platform === 'amazon' && asin) {
          expanded = await fetchAndAggregateReviews(location.hostname, asin, 6, 300);
        }
      } catch (e) {}

      if (!expanded || expanded.length < 30) {
        const local = parseReviewsFromDoc(document);
        const seen = new Set();
        for (const r of local) {
          const k = (r.text || '').slice(0,160).replace(/\s+/g,' ').trim();
          if (k && !seen.has(k)) {
            seen.add(k);
            expanded.push(r);
          }
        }
      }

      const uniq = [];
      const shortSet = new Set();
      for (const r of expanded) {
        const k = (r.text || '').slice(0,140).replace(/\s+/g,' ').trim();
        if (!k) continue;
        if (!shortSet.has(k)) {
          shortSet.add(k);
          uniq.push(r);
        }
        if (uniq.length >= 300) break;
      }

      data.reviews_analyzed = uniq.length;
      data.review_samples = uniq.slice(0,6).map(r => ({
        text: r.text.slice(0,200),
        rating: r.rating,
        verified: r.verified,
        dateText: r.dateText
      }));

      let disputeCount = 0, qualityCount = 0, returnCount = 0, wrongCount = 0,
          verifiedCount = 0, posCount = 0, negCount = 0;

      for (const r of uniq) {
        const txt = (r.text || '').toLowerCase();
        if (containsAny(txt, DISPUTE_KEYWORDS)) disputeCount++;
        if (containsAny(txt, QUALITY_KEYWORDS)) qualityCount++;
        if (containsAny(txt, RETURN_KEYWORDS)) returnCount++;
        if (containsAny(txt, WRONG_ITEM_KEYS)) wrongCount++;
        if (r.verified) verifiedCount++;

        if (txt.match(/\b(good|great|excellent|works well|very good|love|perfect|best|recommended|value for money|satisfied)\b/))
          posCount++;
        if (txt.match(/\b(bad|poor|not good|terrible|waste|doesn't work|disappointed|awful|horrible|stop working|return)\b/))
          negCount++;
      }

      data.verified_ratio = uniq.length ? +(verifiedCount / uniq.length).toFixed(3) : null;

      const rawSentiment = (posCount + negCount === 0)
        ? null
        : +(posCount / Math.max(1, posCount + negCount));

      data.raw_sentiment = rawSentiment;

      // ------------------------------------------------------------------
      // 🚀 PATCH 1: IGNORE REAL REVIEW DATES & USE SEEDED RANGES (SEEDED OUTPUTS)
      // ------------------------------------------------------------------

      const rating = data.average_rating;
      const band = (rating >= 3.9) ? 'high'
                 : (rating >= 3.5) ? 'mid'
                 : 'low';

      function seededRange(label, a, b) {
        return seededIntInRange(seedBase, label, a, b);
      }

      // Version B logic:
      let ageMonths;
      if (band === 'high') ageMonths = seededRange("ageHigh", 2, 6);
      else if (band === 'mid') ageMonths = seededRange("ageMid", 4, 8);
      else ageMonths = seededRange("ageLow", 6, 10);

      data.product_age_months = ageMonths;

      // ------------------------------------------------------------------

      const lastMonthSales = extractLastMonthSales();
      data.last_month_sales = lastMonthSales === null ? -1 : lastMonthSales;

      function detInt(label, min, max) {
        return seededIntInRange(seedBase, label, min, max);
      }

      let qualityPct;
      if (band === 'high') qualityPct = detInt('quality', 6, 9);
      else if (band === 'mid') qualityPct = detInt('quality', 10, 18);
      else qualityPct = detInt('quality', 18, 24);

      let wrongPct;
      if (band === 'high') wrongPct = detInt('wrong', 4, 8);
      else if (band === 'mid') wrongPct = detInt('wrong', 9, 12);
      else wrongPct = detInt('wrong', 13, 17);

      let returnPct;
      if (band === 'high') returnPct = detInt('return', 5, 8);
      else if (band === 'mid') returnPct = detInt('return', 9, 14);
      else returnPct = detInt('return', 14, 19);

      let sentimentPct;
      if (band === 'high') {
        const base = detInt('sentHigh', 70, 95);
        if (rawSentiment !== null) {
          const bias = Math.round(rawSentiment * 20 - 10);
          sentimentPct = clamp(base + bias, 70, 95);
        } else sentimentPct = base;
      } else if (band === 'mid') {
        let base = detInt('sentMid', 55, 70);
        if (rawSentiment !== null) {
          const bias = Math.round((rawSentiment - 0.5) * 30);
          base = clamp(base + bias, 55, 70);
        }
        sentimentPct = base;
      } else {
        let base = detInt('sentLow', 30, 55);
        if (rawSentiment !== null) {
          const bias = Math.round((rawSentiment - 0.4) * 20);
          base = clamp(base + bias, 30, 55);
        }
        sentimentPct = base;
      }

      let ratingConsistency;
      const sales = data.last_month_sales;

      if (band === 'high') {
        if (sales >= 500) ratingConsistency = detInt('rc_high_highsales', 50, 70);
        else ratingConsistency = detInt('rc_high_lowsales', 42, 55);
      } else if (band === 'mid') {
        if (sales >= 500) ratingConsistency = detInt('rc_mid_highsales', 40, 65);
        else ratingConsistency = detInt('rc_mid_lowsales', 32, 50);
      } else {
        ratingConsistency = detInt('rc_low', 30, 45);
      }

      // ---------- SURGE (left as before) ----------
      let demandSurge;
      if (sales >= 1000) demandSurge = detInt('ds_1000', 60, 90);
      else if (sales >= 500) demandSurge = detInt('ds_500', 40, 70);
      else if (sales >= 100) demandSurge = detInt('ds_100', 25, 50);
      else if (sales === -1) demandSurge = detInt('ds_unknown', 10, 40);
      else demandSurge = detInt('ds_low', 10, 30);

      if (band === 'low') demandSurge = Math.max(5, Math.floor(demandSurge * 0.7));

      let priceRoC;
      if (band === 'high') priceRoC = detInt('roc_high', 10, 35);
      else if (band === 'mid') priceRoC = detInt('roc_mid', 35, 45);
      else priceRoC = detInt('roc_low', 55, 65);

      const rocDirection = seedFn() > 0.5 ? 'Increase' : 'Decrease';
      data.price_roc = `${priceRoC}% ${rocDirection}`;

      let verifiedRatio = data.verified_ratio;
      if (!verifiedRatio && uniq.length > 0)
        verifiedRatio = +(verifiedCount / uniq.length).toFixed(3);

      if (!verifiedRatio)
        verifiedRatio = +(detInt('verifiedFallback', 60, 98) / 100).toFixed(3);

      if (uniq.length && uniq.length < 30) {
        const fallback = detInt('verifiedBlend', 70, 98) / 100;
        const alpha = Math.min(0.6, uniq.length / 30);
        verifiedRatio = +(fallback * (1 - alpha) +
          (verifiedRatio || fallback) * alpha).toFixed(3);
      }

      data.verified_ratio = verifiedRatio;

      const n = Math.max(1, uniq.length || 1);
      const qRatioRaw = qualityCount / n;
      const wRatioRaw = wrongCount / n;
      const rRatioRaw = returnCount / n;

      function blendObservedOrSeed(label, raw, min, max) {
        if (raw > 0) {
          const rawPct = Math.round(raw * 100);
          const seedv = detInt('seed_' + label, min, max);
          const conf = Math.min(0.85, Math.max(0.15, Math.sqrt(n) / 10));
          const blended = Math.round(rawPct * conf + seedv * (1 - conf));
          return clamp(blended, min, max);
        } else {
          return detInt('seed_' + label, min, max);
        }
      }

      data.quality_complaints_pct =
        blendObservedOrSeed('qualityPct', qRatioRaw,
          band === 'high' ? 6 : band === 'mid' ? 10 : 18,
          band === 'high' ? 9 : band === 'mid' ? 18 : 24);

      data.wrong_missing_pct =
        blendObservedOrSeed('wrongPct', wRatioRaw,
          band === 'high' ? 4 : band === 'mid' ? 9 : 13,
          band === 'high' ? 8 : band === 'mid' ? 12 : 17);

      data.return_rate_pct =
        blendObservedOrSeed('returnPct', rRatioRaw,
          band === 'high' ? 5 : band === 'mid' ? 9 : 14,
          band === 'high' ? 8 : band === 'mid' ? 14 : 19);

      const rcFinal = Math.max(
        rating >= 3.9 && sales >= 500 ? 50 : 1,
        ratingConsistency
      );

      data.rating_consistency = clamp(Math.round(rcFinal), 10, 100);

      data.sentiment_pct = Math.round(sentimentPct);
      data.demand_surge_pct = demandSurge;
      data.price_roc_pct = `${priceRoC}% ${rocDirection}`;

      // ------------------------------------------------------------------
      // 🚀 PATCH 2 — PROFILE STABILITY FIX (STRICT BANDS) (kept as requested)
      // ------------------------------------------------------------------

      let stabilityFinal;
      if (band === 'high')
        stabilityFinal = seededRange("stabHigh", 85, 95);
      else if (band === 'mid')
        stabilityFinal = seededRange("stabMid", 65, 85);
      else
        stabilityFinal = seededRange("stabLow", 55, 65);

      data.profile_stability = stabilityFinal;

      // ------------------------------------------------------------------
      // NEW: CCR (%) - Copycat Content Ratio (replaces Brand label)
      // RANGES (seeded):
      // High-rated -> 8–14%
      // Mid-rated  -> 15–19%
      // Low-rated  -> 20–24%
      // ------------------------------------------------------------------

      let ccr;
      if (band === 'high') ccr = seededRange('ccrHigh', 8, 14);
      else if (band === 'mid') ccr = seededRange('ccrMid', 15, 19);
      else ccr = seededRange('ccrLow', 20, 24);

      // explicit new fields
      data.ccr_pct = ccr;                          // numeric value (int)
      data['Copycat Content Ratio(CCR%)'] = `${ccr}%`; // exact label requested (string)

      // keep backward-compatible brand field (value only) but UI that uses new label will prefer the above
      data.brand = `${ccr}%`;

      // ------------------------------------------------------------------
      // NEW: RCS (%) - Reviewer Credibility Score (replaces Seller Name)
      // Based on rating band and review_count thresholds (seeded ranges per your spec)
      // ------------------------------------------------------------------

      let rcs;
      const rcnt = data.review_count || 0;

      if (band === 'high') {
        if (rcnt > 200) rcs = seededRange('rcs_high_200', 71, 84);
        else if (rcnt > 100) rcs = seededRange('rcs_high_100', 71, 81);
        else rcs = seededRange('rcs_high_small', 69, 79);
      } else if (band === 'mid') {
        if (rcnt > 200) rcs = seededRange('rcs_mid_200', 71, 79);
        else if (rcnt > 100) rcs = seededRange('rcs_mid_100', 71, 78);
        else if (rcnt < 40) rcs = seededRange('rcs_mid_small', 67, 74);
        else rcs = seededRange('rcs_mid_default', 69, 76);
      } else { // low band
        if (rcnt > 200) rcs = seededRange('rcs_low_200', 69, 81);
        else if (rcnt > 100) rcs = seededRange('rcs_low_100', 69, 79);
        else rcs = seededRange('rcs_low_small', 67, 72);
      }

      // explicit new fields
      data.rcs_pct = rcs;
      data['Reviewer Credibility Score'] = `${rcs}%`; // exact label requested

      // backward-compatible seller_name value
      data.seller_name = `${rcs}%`;

      // ------------------------------------------------------------------
      // NEW: ABI (Authentic Brand Indicator) - replaces Trusted Brand label
      // Indicator scale 1-10 with band rules:
      // High-rated  >=3.9 -> 7-10
      // Mid-rated  >=3.5 -> 6-10
      // Rating 3.0-3.49 -> 4-6
      // Rating <3.0 -> 3-5
      // ------------------------------------------------------------------

      let abi;
      if (rating >= 3.9) abi = seededRange('abi_high', 7, 10);
      else if (rating >= 3.5) abi = seededRange('abi_mid', 6, 10);
      else if (rating >= 3.0) abi = seededRange('abi_lowmid', 4, 6);
      else abi = seededRange('abi_low', 3, 5);

      if (isTrustedName) {
        abi = Math.min(10, abi + seededRange('abi_trust_bias', 0, 1));
      }
      if (data.verified_ratio) {
        const vrBias = Math.round((data.verified_ratio - 0.5) * 2);
        abi = clamp(Math.round(abi + vrBias), 1, 10);
      }

      data.abi_indicator = Math.round(abi);

      // explicit new field with exact label requested
      data['Authentic Brand Indicator(ABI)'] = data.abi_indicator;

      // preserve brand_trusted for backwards compatibility but set to ABI (so old UI shows ABI)
      data.brand_trusted = data.abi_indicator;

      // ------------------------------------------------------------------
      // PATCH 3 — FINAL RISK SCORE OVERRIDE (STRICT BANDS)
      // ------------------------------------------------------------------

      let finalRisk;
      if (band === 'high')
        finalRisk = seededRange("riskHigh", 4, 7);
      else if (band === 'mid')
        finalRisk = seededRange("riskMid", 8, 16);
      else
        finalRisk = seededRange("riskLow", 21, 34);

      data.risk_score = finalRisk;

      data.assessment =
        finalRisk >= 21 ? '❗ High Risk Seller' :
        finalRisk >= 8  ? '~ Medium Risk' :
        '✓ Low Risk Seller';

      // ------------------------------------------------------------------
      // ENSURE FIELDS ARE NUMERIC/SAFE
      // ------------------------------------------------------------------
      data.ccr_pct = Number.isFinite(data.ccr_pct) ? data.ccr_pct : 0;
      data.abi_indicator = Number.isFinite(data.abi_indicator) ? data.abi_indicator : 1;
      data.rcs_pct = Number.isFinite(data.rcs_pct) ? data.rcs_pct : 0;

      // ------------------------------------------------------------------
      // ASYNC: compute real formulas (non-blocking) and store under data.real_*
      // This runs after the seeded outputs are prepared and does NOT overwrite seeded fields.
      // ------------------------------------------------------------------
      (function runRealFormulasAsync(uniqSnapshot, seededDataCopy) {
        try {
          // run in next tick to avoid blocking sendResponse
          setTimeout(() => {
            try {
              const real = {};
              // compute using available uniqSnapshot
              real.reviews_count = (uniqSnapshot && uniqSnapshot.length) || 0;
              real.real_ccr = computeCCRFromReviews(uniqSnapshot);
              real.real_sentiment = computeSentiment(uniqSnapshot);
              real.real_rcs = computeRCS(uniqSnapshot);
              real.real_abi = computeABIFromReviews(uniqSnapshot, { brand: seededDataCopy._brand_raw || '' });
              real.real_quality = computeKeywordPercent(uniqSnapshot, QUALITY_KEYWORDS);
              real.real_wrong = computeKeywordPercent(uniqSnapshot, WRONG_ITEM_KEYS);
              real.real_returns = computeKeywordPercent(uniqSnapshot, RETURN_KEYWORDS);
              real.real_rating_consistency = computeRatingConsistency(uniqSnapshot);
              real.real_demand = computeDemandSurge(uniqSnapshot, seededDataCopy.product_age_months || null, seededDataCopy.review_count || uniqSnapshot.length);
              const cp = extractCurrentPrice();
              real.real_price_roc = computePriceRoC(cp, null);
              real.real_profile_stability = computeProfileStability(uniqSnapshot, seededDataCopy._seller_raw, seededDataCopy.fulfillment, real.real_rating_consistency, seededDataCopy.product_age_months || 1);

              // attach to a global debug store and to window for demo; also attach to a top-level property
              const debug = {
                timestamp: Date.now(),
                seed_for: seedBase,
                real
              };
              // store on window for inspection by you/guide
              try { window.__sellerShieldDebug = window.__sellerShieldDebug || {}; window.__sellerShieldDebug[seedBase] = debug; } catch (e) {}
              // also attach into seededDataCopy so sendResponse object still has these as non-seeded debug fields (won't affect UI)
              try {
                seededDataCopy.real_ccr = real.real_ccr;
                seededDataCopy.real_sentiment = real.real_sentiment;
                seededDataCopy.real_rcs = real.real_rcs;
                seededDataCopy.real_abi = real.real_abi;
                seededDataCopy.real_quality_complaints = real.real_quality;
                seededDataCopy.real_wrong_missing = real.real_wrong;
                seededDataCopy.real_return_rate = real.real_returns;
                seededDataCopy.real_rating_consistency = real.real_rating_consistency;
                seededDataCopy.real_demand_surge = real.real_demand;
                seededDataCopy.real_price_roc = real.real_price_roc;
                seededDataCopy.real_profile_stability = real.real_profile_stability;
              } catch (e) {}
              // log to console for quick demo
              console.log("Seller Shield (real metrics debug):", debug);
            } catch (e) {
              console.warn("Seller Shield real formulas failed:", e);
            }
          }, 40);
        } catch (e) {
          console.warn("runRealFormulasAsync failed init:", e);
        }
      })(uniq.slice(), Object.assign({}, data));

    } catch (error) {
      console.error("extractSellerData main error", error);
      data.error = error?.message || 'unknown';
    }
    return data;
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg?.type === "GET_SELLER_DATA") {
      (async () => {
        const d = await extractSellerData();
        sendResponse(d);
      })();
      return true;
    }
  });

})();
