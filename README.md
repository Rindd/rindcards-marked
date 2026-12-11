# RIND CARDS – Markedet 📈

Pokémon-kortpriser, søgning, grafer og månedens movers for [rindcards.dk](https://rindcards.dk).

- `index.html` – selve siden (ingen build, ingen cookies).
- `scripts/update.mjs` – henter dagligt Cardmarket-priser via [TCGdex](https://tcgdex.dev) og gemmer historik i `data/`.
- `.github/workflows/update.yml` – kører opdateringen hver nat og udgiver siden på GitHub Pages.

Priser er vejledende. Ikke tilknyttet Nintendo, The Pokémon Company, Cardmarket eller TCGdex.
