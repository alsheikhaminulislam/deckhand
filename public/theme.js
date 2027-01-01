// Runs before the page is drawn, so a chosen theme never flashes the other one.
try { const t = localStorage.getItem('theme'); if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t; } catch {}
