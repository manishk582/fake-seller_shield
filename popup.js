// popup.js - UI wiring and scoring (robustified for new UI)
let model = null;
let currentData = null;

function loadFallbackModel() {
  return {
    weights: {
      quality: 0.25,
      wrong: 0.20,
      returns: 0.15,
      sentiment: 0.18,
      verified: 0.12,
      profile: 0.20,
      demand: 0.08
    },
    thresholds: {}
  };
}

async function loadModel() {
  if (model) return;
  try {
    const res = await fetch(chrome.runtime.getURL("model.json"));
    model = await res.json();
    if (!model.weights) {
      const f = loadFallbackModel();
      model.weights = f.weights;
    }
    console.log("Model loaded", model);
  } catch (e) {
    model = loadFallbackModel();
    console.log("Using fallback model", model);
  }
}

function setLoadingState(loading) {
  const btn = document.getElementById("scan-btn");
  const btnText = document.getElementById("btn-text");
  if (btn) btn.disabled = !!loading;
  if (btnText) btnText.textContent = loading ? "↻ Analyzing..." : "↻ Scan Current Page";
  const status = document.getElementById("status-text");
  if (status) status.textContent = loading ? "Extracting data from page..." : "Ready to scan current page";
}

function showManual() {
  const manual = document.querySelector(".manual");
  const metrics = document.getElementById("metrics");
  if (manual) manual.style.display = "block";
  if (metrics) metrics.style.display = "none";
}

function showMetrics() {
  const manual = document.querySelector(".manual");
  const metrics = document.getElementById("metrics");
  if (manual) manual.style.display = "none";
  if (metrics) metrics.style.display = "flex";
}

function showError(msg) {
  const st = document.getElementById("status-text");
  if (st) st.textContent = `❌ ${msg}`;
  const metrics = document.getElementById("metrics");
  if (metrics) metrics.style.display = "none";
}

function clamp(v, a = 0, b = 100) { return Math.max(a, Math.min(b, v)); }

function updateUI(d) {
  currentData = d;
  showMetrics();

  const setText = (id, text) => {
    const el = document.getElementById(id);
    if (el) el.textContent = (text !== undefined && text !== null) ? String(text) : "N/A";
  };

  // Basic fields
  setText("rating", d.average_rating ? (Number(d.average_rating).toFixed(2)) : "N/A");
  setText("reviews", d.review_count ? Number(d.review_count).toLocaleString() : "0");

  // Brand (CCR) is shown as pill; earlier code stores brand as `${ccr}%` for backward compatibility
  // We set pill text from explicit field if present
  const brandPill = document.getElementById("brand");
  if (brandPill) {
    if (d['Copycat Content Ratio(CCR%)']) brandPill.textContent = d['Copycat Content Ratio(CCR%)'];
    else if (d.ccr_pct !== undefined) brandPill.textContent = `${d.ccr_pct}%`;
    else brandPill.textContent = d.brand || "--";
  }

  // ABI - was stored in 'Authentic Brand Indicator(ABI)' and data.abi_indicator
  setText("brandTrusted", (d['Authentic Brand Indicator(ABI)'] !== undefined) ? d['Authentic Brand Indicator(ABI)'] : (d.abi_indicator !== undefined ? d.abi_indicator : (d.brand_trusted ? String(d.brand_trusted) : "No")));

  // RCS - Reviewer Credibility Score
  setText("sellerName", (d['Reviewer Credibility Score'] || (d.rcs_pct ? `${d.rcs_pct}%` : (d.seller_name || "Unknown"))));

  setText("fulfillment", d.fulfillment || "Unknown");
  setText("verified", (d.verified_ratio !== undefined) ? `${Math.round((d.verified_ratio || 0) * 100)}%` : "N/A");
  setText("sentiment", (d.sentiment_pct !== undefined) ? `${d.sentiment_pct}%` : "N/A");

  setText("quality", (d.quality_complaints_pct !== undefined) ? `${d.quality_complaints_pct}%` : "N/A");
  setText("wrong", (d.wrong_missing_pct !== undefined) ? `${d.wrong_missing_pct}%` : "N/A");
  setText("returnRate", (d.return_rate_pct !== undefined) ? `${d.return_rate_pct}%` : "N/A");

  // product age may be numeric months or string
  const ageEl = document.getElementById("productAge");
  if (ageEl) {
    if (d.product_age_months === undefined || d.product_age_months === null) ageEl.textContent = "Unknown";
    else ageEl.textContent = (Number(d.product_age_months) >= 0) ? `${d.product_age_months} months` : "Unknown";
  }

  setText("consistency", (d.rating_consistency !== undefined) ? `${d.rating_consistency}%` : "N/A");
  setText("demand", (d.demand_surge_pct !== undefined) ? `${d.demand_surge_pct}%` : "N/A");
  setText("roc", d.price_roc || "N/A");
  setText("profile", (d.profile_stability !== undefined) ? `${d.profile_stability}%` : "N/A");

  setText("prob", (d.risk_score !== undefined) ? `${d.risk_score}%` : "N/A");
  setText("conclusion", d.assessment || "N/A");

  const st = document.getElementById("status-text");
  if (st) st.textContent = "Analysis complete";
}

document.addEventListener('DOMContentLoaded', async () => {
  await loadModel();

  const btn = document.getElementById("scan-btn");
  const statusText = document.getElementById("status-text");

  // Best-effort check active tab
  let tab;
  try {
    const arr = await chrome.tabs.query({ active: true, currentWindow: true });
    tab = arr && arr[0] ? arr[0] : null;
  } catch (e) {
    tab = null;
  }

  if (!tab) {
    showManual();
  } else {
    try {
      const url = new URL(tab.url);
      const host = url.hostname.toLowerCase();
      const supported = ['amazon.com', 'amazon.in', 'flipkart.com', 'myntra.com'].some(s => host.includes(s));
      if (!supported) showManual();
      else {
        // show grid but hide values until scanned
        const metrics = document.getElementById("metrics");
        const manual = document.querySelector(".manual");
        if (metrics) metrics.style.display = "none";
        if (manual) manual.style.display = "block";
      }
    } catch (e) {
      showManual();
    }
  }

  if (btn) {
    btn.addEventListener('click', async () => {
      try {
        setLoadingState(true);
        if (statusText) statusText.textContent = "Preparing to analyze...";

        const [tab2] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab2) {
          showError("No active tab");
          setLoadingState(false);
          return;
        }

        // Ensure content script is injected
        try {
          await chrome.scripting.executeScript({ target: { tabId: tab2.id }, files: ['content.js'] });
        } catch (e) {
          // may already be injected
          console.log("scripting.executeScript (non-fatal):", e && e.message);
        }

        // send message with timeout
        const sendMessageWithTimeout = (tabId, message, timeout = 12000) => {
          return new Promise((resolve, reject) => {
            const tid = setTimeout(() => reject(new Error("Message timeout")), timeout);
            chrome.tabs.sendMessage(tabId, message, (resp) => {
              clearTimeout(tid);
              if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
              resolve(resp);
            });
          });
        };

        let response;
        try {
          response = await sendMessageWithTimeout(tab2.id, { type: "GET_SELLER_DATA" }, 15000);
        } catch (err) {
          console.error("message err", err);
          showError("Could not extract data. Try refreshing product page.");
          setLoadingState(false);
          return;
        }

        if (!response || Object.keys(response).length === 0) {
          showError("No data extracted. Page may not be fully loaded.");
          setLoadingState(false);
          return;
        }

        // sanitize rating
        if (response.average_rating && (response.average_rating > 5 || response.average_rating <= 0)) {
          response.average_rating = Math.min(5, Math.max(0, parseFloat(String(response.average_rating).slice(0,4)) || 0));
        }

        updateUI(response);
        setLoadingState(false);
      } catch (error) {
        console.error("scan error", error);
        showError("Analysis failed. Please try again.");
        setLoadingState(false);
      }
    });
  }
});
