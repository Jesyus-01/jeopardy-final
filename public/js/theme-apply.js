const KEY = 'theme';
document.addEventListener('DOMContentLoaded', () => {
    const saved = localStorage.getItem(KEY);
    document.body.classList.toggle('light', saved === 'light');
});
