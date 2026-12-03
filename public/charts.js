/* charts.js - Dashboard charts (Chart.js). Expects global Chart and analyzed schools. */
const Dash = (() => {
  const C = { safe: '#22c55e', warning: '#eab308', danger: '#ef4444', sky: '#38bdf8', grid: '#1e293b', text: '#94a3b8', label: '#cbd5e1' };
  const base = { responsive: true, maintainAspectRatio: false, animation: { duration: 400 } };
  const charts = {};

  function make(id, cfg) {
    const el = document.getElementById(id);
    if (!el) return;
    if (charts[id]) charts[id].destroy();
    charts[id] = new Chart(el, cfg);
  }

  function render(list) {
    if (!list.length || typeof Chart === 'undefined') return;
    const count = (lvl) => list.filter((s) => s.level === lvl).length;

    // 1) Risk distribution
    make('chart-risk', {
      type: 'doughnut',
      data: {
        labels: ['سەلامەت', 'ئاگاداربوون', 'مەترسی لافاو'],
        datasets: [{ data: [count('safe'), count('warning'), count('danger')],
          backgroundColor: [C.safe, C.warning, C.danger], borderWidth: 0 }],
      },
      options: { ...base, cutout: '65%', plugins: { legend: { position: 'bottom', labels: { color: C.label } } } },
    });

    // 2) Top 10 rainiest schools (24h)
    const top = [...list].sort((a, b) => b.r24 - a.r24).slice(0, 10);
    make('chart-top', {
      type: 'bar',
      data: {
        labels: top.map((s) => (s.name.length > 28 ? s.name.slice(0, 28) + '…' : s.name)),
        datasets: [{ label: 'mm', data: top.map((s) => +s.r24.toFixed(1)),
          backgroundColor: top.map((s) => C[s.level]), borderRadius: 4 }],
      },
      options: {
        ...base, indexAxis: 'y', plugins: { legend: { display: false } },
        scales: {
          x: { beginAtZero: true, ticks: { color: C.text }, grid: { color: C.grid } },
          y: { ticks: { color: C.label }, grid: { display: false } },
        },
      },
    });

    // 3) 48-hour trend: max and average across all schools
    const labels = list[0].times.map((t) => t.slice(5, 16).replace('T', ' '));
    const avg = [], max = [];
    labels.forEach((_, h) => {
      const vals = list.map((s) => s.prec[h] || 0);
      avg.push(+(vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(2));
      max.push(+Math.max(...vals).toFixed(2));
    });
    make('chart-trend', {
      type: 'line',
      data: {
        labels,
        datasets: [
          { label: 'بەرزترین بارین لە قوتابخانەکان', data: max, borderColor: C.danger,
            backgroundColor: 'rgba(239,68,68,.15)', fill: true, pointRadius: 0, tension: 0.3 },
          { label: 'میانگینی بارین', data: avg, borderColor: C.sky,
            backgroundColor: 'rgba(56,189,248,.1)', fill: true, pointRadius: 0, tension: 0.3 },
        ],
      },
      options: {
        ...base, interaction: { mode: 'index', intersect: false },
        plugins: { legend: { labels: { color: C.label } } },
        scales: {
          x: { ticks: { color: C.text, maxTicksLimit: 12, maxRotation: 0 }, grid: { display: false } },
          y: { beginAtZero: true, ticks: { color: C.text }, grid: { color: C.grid } },
        },
      },
    });
  }

  return { render };
})();
