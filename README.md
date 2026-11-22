# Recipe Box

A recipe manager built with Node.js, TypeScript and PostgreSQL.

- **Add recipes** by pasting a link (imports the page's recipe data), uploading a PDF, or with a step-by-step wizard
- **Search** by name or ingredient and filter by protein
- **Label recipes** as dinner, lunch, breakfast, side, appetizer, dessert, snack or drink (a recipe can have several)
- **Plan a week of dinners** with one click — it only uses Dinner recipes and avoids the same protein on back-to-back nights
- **Round out a night** by adding sides, desserts or any other recipe alongside the dinner
- **Preview mode** — shuffle or hand-pick a replacement for any night before confirming
- **Shopping list** — ingredients for the week merged and grouped by store section

## Run it

You only need Docker.

```bash
docker compose up --build
```

Then open http://localhost:3000. Starter recipes (dinners, sides and desserts) are loaded the first time.

- Use a different port: `APP_PORT=8080 docker compose up --build`
- Stop: `docker compose down` (your recipes are kept in a Docker volume)
- Erase everything: `docker compose down -v`

## How it works

| Path | What it does |
| --- | --- |
| `src/server.ts` | Express app; serves the API and the web interface |
| `src/routes.ts` | REST API for recipes, import, week plan and shopping list |
| `src/importer.ts` | Reads schema.org recipe data (JSON-LD) from a web page |
| `src/pdfImport.ts` | Reads a recipe from an uploaded PDF (title, details, ingredients, steps, notes) |
| `src/ingredients.ts` | Parses "1 ½ cups flour" into amount / unit / name; detects the main protein |
| `src/planner.ts` | Picks the week: no repeated recipe, no protein two nights running |
| `src/shopping.ts` | Merges ingredients across recipes into a categorized list |
| `src/db.ts` | Database connection, schema and first-run seed data |
| `public/` | The web interface (plain HTML, CSS and JavaScript) |

URL import works with sites that publish standard recipe data, which most recipe sites do.
If a site blocks automated requests or has no recipe data, use the manual wizard instead.

PDF import works best with recipe-site print-outs that have "Ingredients" and "Instructions" headings.
Scanned PDFs (pictures of pages) have no text to read, so use the manual wizard for those.

## Development without Docker

```bash
npm install
npm test
DATABASE_URL=postgres://user:pass@localhost:5432/recipes npm run dev
```
