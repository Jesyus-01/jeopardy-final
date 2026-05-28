// /js/theme.js
const KEY = 'theme'; // 'dark' | 'light'

function apply(theme) {
    document.body.classList.toggle('light', theme === 'light');
}

function getSaved() {
    return localStorage.getItem(KEY); // lettura [web:1197]
}

function save(theme) {
    localStorage.setItem(KEY, theme); // scrittura [web:1191]
}

document.addEventListener('DOMContentLoaded', () => {
    const t = document.getElementById('themeToggle');

    // stato iniziale (se non c'è nulla, default dark)
    const saved = getSaved();
    const initial = (saved === 'light' || saved === 'dark') ? saved : 'dark';
    apply(initial);
    if (t) t.checked = (initial === 'light');

    if (!t) return;
    t.addEventListener('change', () => {
        const theme = t.checked ? 'light' : 'dark';
        save(theme);
        apply(theme);
    });
});
