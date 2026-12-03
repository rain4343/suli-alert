const ICONS = { power: "⚡", water: "💧", traffic: "🚧", weather: "🌧", safety: "🛡", other: "•" };

const state = { status: "active", category: "" };
const confirmed = new Set(JSON.parse(localStorage.getItem("suli-confirmed") || "[]"));

const list = document.getElementById("alert-list");
const empty = document.getElementById("empty");
const template = document.getElementById("alert-template");
const form = document.getElementById("report-form");
const formMsg = document.getElementById("form-msg");

const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
function timeAgo(iso) {
  const diff = (new Date(iso).getTime() - Date.now()) / 1000;
  const units = [["day", 86400], ["hour", 3600], ["minute", 60]];
  for (const [unit, secs] of units) {
    if (Math.abs(diff) >= secs) return rtf.format(Math.round(diff / secs), unit);
  }
  return "just now";
}

async function api(path, options) {
  const res = await fetch(`/api${path}`, {
    headers: { "content-type": "application/json" },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function renderAlert(alert) {
  const node = template.content.firstElementChild.cloneNode(true);
  node.dataset.severity = alert.severity;
  node.classList.toggle("is-resolved", Boolean(alert.resolvedAt));
  node.querySelector(".alert-icon").textContent = ICONS[alert.category] ?? "•";
  node.querySelector(".sev").textContent = alert.resolvedAt ? "resolved" : alert.severity;
  node.querySelector(".where").textContent = `📍 ${alert.neighborhood}`;
  const time = node.querySelector("time");
  time.dateTime = alert.createdAt;
  time.textContent = timeAgo(alert.createdAt);
  time.title = new Date(alert.createdAt).toLocaleString();
  node.querySelector("h3").textContent = alert.title;
  node.querySelector(".details").textContent = alert.details;

  const confirmBtn = node.querySelector(".confirm");
  const resolveBtn = node.querySelector(".resolve");
  const n = alert.confirmations;
  confirmBtn.textContent = `🙋 Affected too${n ? ` · ${n}` : ""}`;

  if (alert.resolvedAt) {
    confirmBtn.disabled = true;
    resolveBtn.remove();
  } else {
    confirmBtn.disabled = confirmed.has(alert.id);
    confirmBtn.addEventListener("click", () => act(alert.id, "confirm", confirmBtn));
    resolveBtn.addEventListener("click", () => act(alert.id, "resolve", resolveBtn));
  }
  return node;
}

async function act(id, action, button) {
  button.disabled = true;
  try {
    await api(`/alerts/${id}/${action}`, { method: "POST" });
    if (action === "confirm") {
      confirmed.add(id);
      localStorage.setItem("suli-confirmed", JSON.stringify([...confirmed]));
    }
    await load();
  } catch (err) {
    button.disabled = false;
    alert(err.message);
  }
}

async function loadStats() {
  const active = await api("/alerts?status=active");
  document.getElementById("stat-active").textContent = active.length;
  document.getElementById("stat-critical").textContent = active.filter((a) => a.severity === "critical").length;
}

async function load() {
  const params = new URLSearchParams({ status: state.status });
  if (state.category) params.set("category", state.category);
  try {
    const [alerts] = await Promise.all([api(`/alerts?${params}`), loadStats()]);
    list.replaceChildren(...alerts.map(renderAlert));
    empty.hidden = alerts.length > 0;
    empty.textContent = "No alerts here. Quiet day in Suli.";
  } catch (err) {
    list.replaceChildren();
    empty.hidden = false;
    empty.textContent = `Couldn't load alerts: ${err.message}`;
  }
}

document.querySelectorAll(".segmented button").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.status = btn.dataset.status;
    document.querySelectorAll(".segmented button").forEach((b) =>
      b.setAttribute("aria-selected", String(b === btn)),
    );
    load();
  });
});

document.querySelectorAll("#category-filter .chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    state.category = chip.dataset.category;
    document.querySelectorAll("#category-filter .chip").forEach((c) => c.classList.toggle("is-on", c === chip));
    load();
  });
});

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!form.reportValidity()) return;
  const submit = form.querySelector("button[type=submit]");
  submit.disabled = true;
  formMsg.classList.remove("is-error");
  formMsg.textContent = "Posting…";
  try {
    await api("/alerts", { method: "POST", body: JSON.stringify(Object.fromEntries(new FormData(form))) });
    form.reset();
    formMsg.textContent = "Thanks — your alert is live.";
    await load();
  } catch (err) {
    formMsg.classList.add("is-error");
    formMsg.textContent = err.message;
  } finally {
    submit.disabled = false;
  }
});

load();
setInterval(load, 60_000);
