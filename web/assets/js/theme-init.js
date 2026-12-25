// Applique le thème mémorisé avant le premier affichage, pour éviter un éclair de l'autre thème.
(function () {
  try {
    var theme = localStorage.getItem("vision.theme");
    if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
  } catch (error) {
    // Stockage indisponible : le thème du système s'applique.
  }
})();
