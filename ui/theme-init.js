// Thème appliqué avant l'affichage (fichier séparé : la CSP de l'interface interdit les scripts en ligne).
(() => {
  // Thème clair par défaut ; le sombre uniquement s'il a été choisi avec le bouton (jamais imposé par Windows).
  // v0.5 : les choix enregistrés avant cette version sont remis à zéro une fois (ils suivaient le thème système).
  let theme = 'light';
  try {
    if (localStorage.getItem('maxence_theme_default') !== 'light-v0.5') {
      localStorage.removeItem('maxence_theme');
      localStorage.setItem('maxence_theme_default', 'light-v0.5');
    }
    if (localStorage.getItem('maxence_theme') === 'dark') theme = 'dark';
  } catch (_) {}
  document.documentElement.dataset.theme = theme;
})();
