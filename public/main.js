function syncStartEnabled() {
    const select = document.getElementById('players');
    const startBtn = document.getElementById('start-btn');
    startBtn.disabled = !select.value; // abilita solo se scelto [web:15]
}

function resetUI() {
    const form = document.getElementById('start-form');
    form.reset(); // reset ai default del form [web:92]
    syncStartEnabled();
}

window.addEventListener('DOMContentLoaded', () => {
    const select = document.getElementById('players');
    select.addEventListener('change', syncStartEnabled);
    resetUI();
});

// scatta anche quando torni indietro e la pagina è ripresa dalla bfcache [web:99]
window.addEventListener('pageshow', () => {
    resetUI();
});

