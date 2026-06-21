// Frontend (Phase 4, Step 9)
// Vanilla JS typeahead: 150ms debounced /suggest calls + a /trending section.
// All requests go to the Load Balancer (same origin), which routes by hash.
// The "Rank by" toggle exercises the server's ?rank=basic|recency ordering (§7).

const input = document.getElementById("q");
const searchEl = document.querySelector(".search");
const suggestionsEl = document.getElementById("suggestions");
const trendingEl = document.getElementById("trending");
const statusEl = document.getElementById("status");
const rankButtons = [...document.querySelectorAll(".segmented button")];

const DEBOUNCE_MS = 150;
let activeIndex = -1;
let currentSuggestions = [];
let rankMode = "basic"; // "basic" (all-time count) | "recency" (blended §7)
let inflight = 0; // outstanding /suggest requests, for the loading spinner

// --- debounce helper: collapse rapid keystrokes into one request ----------
function debounce(fn, wait) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), wait);
  };
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// Bold the matched prefix at the start of each suggestion. Slice the RAW text
// on character boundaries first, then escape each piece (escaping first and
// slicing by raw length would split multi-char HTML entities like &amp;).
function highlight(text, prefix) {
  if (prefix && text.toLowerCase().startsWith(prefix.toLowerCase())) {
    const matched = escapeHtml(text.slice(0, prefix.length));
    const rest = escapeHtml(text.slice(prefix.length));
    return `<mark>${matched}</mark>${rest}`;
  }
  return escapeHtml(text);
}

// Show which shard served the list and whether it was a cache hit or a DB
// fallback — a small window into the distributed system behind the box.
function renderStatus(prefix, count, shard, source) {
  if (!prefix) {
    statusEl.innerHTML = "";
    return;
  }
  if (count === 0) {
    statusEl.textContent = "no suggestions";
    return;
  }
  const src = source === "db" ? "db" : "cache";
  statusEl.innerHTML =
    `<span class="badge"><span class="dot"></span>${count} suggestions</span>` +
    `<span class="badge ${src === "db" ? "db" : ""}"><span class="dot"></span>${src} · shard ${shard ?? "?"}</span>`;
}

function renderSuggestions(prefix, suggestions, shard, source) {
  currentSuggestions = suggestions;
  activeIndex = -1;
  suggestionsEl.innerHTML = suggestions
    .map(
      (s, i) =>
        `<li role="option" data-i="${i}" data-q="${escapeHtml(s)}" style="animation-delay:${i * 18}ms">` +
        `<span class="ico">↗</span><span class="txt">${highlight(s, prefix)}</span></li>`,
    )
    .join("");
  renderStatus(prefix, suggestions.length, shard, source);
}

const fetchSuggestions = debounce(async (prefix) => {
  if (!prefix) {
    renderSuggestions("", []);
    return;
  }
  inflight++;
  searchEl.classList.add("is-loading");
  try {
    const res = await fetch(`/suggest?q=${encodeURIComponent(prefix)}&rank=${rankMode}`);
    const data = await res.json();
    // Ignore stale responses if the input changed while in flight.
    if (input.value.trim() === prefix) {
      renderSuggestions(prefix, data.suggestions ?? [], data.shard, data.source);
    }
  } catch (err) {
    statusEl.textContent = "suggest request failed";
  } finally {
    if (--inflight === 0) searchEl.classList.remove("is-loading");
  }
}, DEBOUNCE_MS);

input.addEventListener("input", () => fetchSuggestions(input.value.trim()));

// Rank toggle: switch the ordering and immediately re-query the current prefix.
rankButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    rankMode = btn.dataset.rank;
    rankButtons.forEach((b) => b.setAttribute("aria-pressed", b === btn));
    const prefix = input.value.trim();
    if (prefix) fetchSuggestions(prefix);
    input.focus();
  });
});

// Keyboard navigation through the suggestion list.
input.addEventListener("keydown", (e) => {
  const items = [...suggestionsEl.querySelectorAll("li")];
  if (e.key === "ArrowDown" && items.length) {
    e.preventDefault();
    activeIndex = (activeIndex + 1) % items.length;
  } else if (e.key === "ArrowUp" && items.length) {
    e.preventDefault();
    activeIndex = (activeIndex - 1 + items.length) % items.length;
  } else if (e.key === "Enter") {
    const chosen = activeIndex >= 0 ? currentSuggestions[activeIndex] : input.value.trim();
    if (chosen) submitSearch(chosen);
    return;
  } else if (e.key === "Escape") {
    renderSuggestions(input.value.trim(), []);
    return;
  } else {
    return;
  }
  items.forEach((li, i) => li.setAttribute("aria-selected", i === activeIndex));
});

suggestionsEl.addEventListener("click", (e) => {
  const li = e.target.closest("li");
  if (li) submitSearch(li.dataset.q);
});

// Record a completed search (POST /search → 202) then refresh trending.
async function submitSearch(query) {
  input.value = query;
  renderSuggestions(query, []);
  statusEl.innerHTML = `<span class="badge"><span class="dot"></span>searched “${escapeHtml(query)}”</span>`;
  try {
    await fetch("/search", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query }),
    });
  } catch {
    /* fire-and-forget; the server buffers asynchronously */
  }
  loadTrending();
}

async function loadTrending() {
  try {
    const res = await fetch("/trending");
    const data = await res.json();
    const items = data.trending ?? [];
    if (items.length === 0) {
      trendingEl.innerHTML = `<li class="empty">no trending searches yet — try one above</li>`;
      return;
    }
    const max = Math.max(...items.map((t) => t.score), 1);
    trendingEl.innerHTML = items
      .map(
        (t, i) =>
          `<li data-q="${escapeHtml(t.query)}">` +
          `<span class="bar" style="width:${Math.max(6, (t.score / max) * 100)}%"></span>` +
          `<span class="rank">${i + 1}</span>` +
          `<span class="q">${escapeHtml(t.query)}</span>` +
          `<span class="score">${Math.round(t.score).toLocaleString()}</span></li>`,
      )
      .join("");
  } catch {
    trendingEl.innerHTML = "";
  }
}

trendingEl.addEventListener("click", (e) => {
  const li = e.target.closest("li[data-q]");
  if (li) {
    input.value = li.dataset.q;
    fetchSuggestions(li.dataset.q);
    input.focus();
  }
});

// Trending on page load (Step 9).
loadTrending();
