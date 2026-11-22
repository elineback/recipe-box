import { detectProtein, parseIngredient } from './ingredients';
import { ImportError, mealTypesFromText, RecipeDraft } from './importer';

// pdf-parse's index file runs a self-test when loaded directly, so load the library file itself.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const pdfParse: (data: Buffer, options?: any) => Promise<{ text: string; numpages: number }> = require('pdf-parse/lib/pdf-parse.js');

interface TextItem {
  s: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Rebuild each page's text line by line from word positions. The library's default output can
 * list headings before their content and run words together ("40ozcanned yams").
 */
async function renderPage(pageData: any): Promise<string> {
  const content = await pageData.getTextContent({ normalizeWhitespace: true });
  const items: TextItem[] = content.items
    .filter((i: any) => i.str && i.str.trim())
    .map((i: any) => ({
      s: i.str,
      x: i.transform[4],
      y: i.transform[5],
      w: i.width,
      h: Math.abs(i.transform[3]) || 10,
    }));
  items.sort((a, b) => b.y - a.y || a.x - b.x);

  const lines: { y: number; items: TextItem[] }[] = [];
  for (const item of items) {
    const line = lines.find((l) => Math.abs(l.y - item.y) < Math.max(2, item.h * 0.4));
    if (line) line.items.push(item);
    else lines.push({ y: item.y, items: [item] });
  }
  lines.sort((a, b) => b.y - a.y);

  return lines
    .map((line) => {
      line.items.sort((a, b) => a.x - b.x);
      let text = '';
      let end: number | null = null;
      for (const item of line.items) {
        const gap = end === null ? 0 : item.x - end;
        if (end !== null && gap > item.h * 0.15 && !text.endsWith(' ') && !item.s.startsWith(' ')) text += ' ';
        text += item.s;
        end = item.x + item.w;
      }
      return text.replace(/\s+/g, ' ').trim();
    })
    .join('\n');
}

export async function extractPdfText(data: Buffer): Promise<string> {
  try {
    const result = await pdfParse(data, { pagerender: renderPage, max: 20 });
    return result.text;
  } catch {
    throw new ImportError("Couldn't read that PDF. It may be damaged or password-protected.");
  }
}

const BROWSER_HEADER = /^\d{1,2}\/\d{1,2}\/\d{2,4},?\s+\d{1,2}:\d{2}\s*(AM|PM)?/i;
const URL_LINE = /^(https?:\/\/\S+)(\s+\d+\s*\/\s*\d+)?$/i;
const PAGE_NUMBER = /^(page\s+)?\d+\s*(\/|of)\s*\d+$/i;
const CREDIT_LINE = /^(recipe (found at|by|from|courtesy of)|copyright|©)/i;

const SECTION_PATTERNS: [Section, RegExp][] = [
  ['ingredients', /^ingredients?:?$/i],
  ['instructions', /^(instructions|directions|method|preparation|steps|how to make it):?$/i],
  ['notes', /^(notes?|recipe notes|tips|cook'?s notes|pro tips):?$/i],
  ['equipment', /^equipment:?$/i],
  ['nutrition', /^(nutrition|nutrition facts|nutrition information)\b/i],
];
type Section = 'intro' | 'equipment' | 'ingredients' | 'instructions' | 'notes' | 'nutrition';

const META_LINE = /^(course|cuisine|prep time|cook time|total time|active time|chill time|resting time|servings|yield|serves|makes|author|calories|keyword|diet|method|category)\b/i;

function minutes(text: string): number | null {
  const h = text.match(/(\d+)\s*(?:hours?|hrs?|h)\b/i);
  const m = text.match(/(\d+)\s*(?:minutes?|mins?|m)\b/i);
  const total = (h ? Number(h[1]) * 60 : 0) + (m ? Number(m[1]) : 0);
  return total > 0 ? total : null;
}

/** A short, unnumbered, title-like line, e.g. "Pecan Topping" or "Make the Sauce". */
function looksLikeHeading(line: string): boolean {
  if (/\d/.test(line) || /[.!?,;]$/.test(line) || line.length > 40) return false;
  const words = line.replace(/:$/, '').split(/\s+/);
  if (words.length > 5) return false;
  if (line.endsWith(':') || line === line.toUpperCase()) return true;
  const small = new Set(['and', 'or', 'the', 'a', 'an', 'of', 'for', 'with', 'to', 'in', 'on']);
  return words.every((w) => small.has(w.toLowerCase()) || /^[A-Z(]/.test(w));
}

function stripBullet(line: string): string {
  return line.replace(/^[•▢☐□◦●\-–*]\s*/, '').trim();
}

/** Join wrapped lines: a line continues the previous one unless the previous one ended a sentence. */
function joinWrapped(lines: string[]): string[] {
  const out: string[] = [];
  for (const line of lines) {
    const prev = out[out.length - 1];
    if (prev !== undefined && !/[.!?)]["']?$/.test(prev) && /^[a-z(]/.test(line)) out[out.length - 1] = `${prev} ${line}`;
    else out.push(line);
  }
  return out;
}

/**
 * Turn the text of a printed recipe page into a draft for the review wizard. Works best with
 * recipe-site print-outs, which have "Ingredients" and "Instructions" headings.
 */
export function parseRecipeText(text: string, fileName = ''): RecipeDraft {
  let sourceUrl = '';
  const lines: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.replace(/\s+/g, ' ').trim();
    if (!line) continue;
    if (BROWSER_HEADER.test(line) || PAGE_NUMBER.test(line)) continue;
    const url = line.match(URL_LINE);
    if (url) {
      sourceUrl ||= url[1];
      continue;
    }
    if (CREDIT_LINE.test(line)) continue;
    line = line.replace(/℉/g, '°F');
    lines.push(line);
  }

  if (lines.length === 0) {
    throw new ImportError(
      'This PDF has no readable text (it may be a scanned picture). Use the manual wizard instead.',
    );
  }

  const sections: Record<Section, string[]> = { intro: [], equipment: [], ingredients: [], instructions: [], notes: [], nutrition: [] };
  let current: Section = 'intro';
  for (const line of lines) {
    const header = SECTION_PATTERNS.find(([, re]) => re.test(line));
    if (header) {
      current = header[0];
      continue;
    }
    sections[current].push(line);
  }

  if (sections.ingredients.length === 0) {
    throw new ImportError(
      "Couldn't find an \"Ingredients\" section in that PDF. You can still add it with the manual wizard.",
    );
  }

  // Title, description and details (prep time, servings, course...) come before the ingredients.
  const intro = sections.intro;
  const fallbackTitle = fileName.replace(/\.pdf$/i, '').replace(/\s+-\s+[^-]+$/, '').trim();
  const title = intro[0] ?? (fallbackTitle || 'Untitled recipe');
  const description: string[] = [];
  const meta: string[] = [];
  for (const line of intro.slice(1)) {
    if (META_LINE.test(line)) meta.push(line);
    else if (meta.length === 0) description.push(line);
  }
  const metaValue = (re: RegExp) => meta.find((m) => re.test(m))?.replace(re, '').trim() ?? '';
  const servingsMatch = metaValue(/^(servings|yield|serves|makes)\s*:?/i).match(/\d+/);

  // Ingredients: group labels like "Pecan Topping" are dropped, and the ingredients under any
  // group after the first are marked with it, e.g. "1 cup pecans (pecan topping)".
  const ingredients: string[] = [];
  let group = '';
  let groupCount = 0;
  for (const raw of sections.ingredients) {
    const line = stripBullet(raw);
    if (!line) continue;
    if (looksLikeHeading(line) && parseIngredient(line).quantity === null) {
      group = line.replace(/:$/, '').toLowerCase();
      groupCount++;
      continue;
    }
    ingredients.push(groupCount > 1 && group ? `${line} (${group})` : line);
  }
  const ingredientNames = new Set(ingredients.map((i) => i.replace(/\s*\([^)]*\)$/, '').toLowerCase()));

  // Some print-outs repeat a step's ingredients under it ("5 Tbsp butter, 2 large eggs, ...").
  const isIngredientEcho = (line: string) =>
    line
      .split(/,\s*/)
      .filter(Boolean)
      .every((part) => parseIngredient(part).quantity !== null || ingredientNames.has(part.toLowerCase()) ||
        [...ingredientNames].some((name) => name.startsWith(part.toLowerCase())));

  const steps: string[] = [];
  const numbered = sections.instructions.some((l) => /^\d+[.)]\s/.test(l));
  if (numbered) {
    let heading = '';
    let open = false; // whether the last step can still take continuation lines
    for (const raw of sections.instructions) {
      const line = stripBullet(raw);
      const number = line.match(/^\d+[.)]\s+(.*)$/);
      if (number) {
        steps.push(heading ? `${heading}: ${number[1]}` : number[1]);
        heading = '';
        open = true;
      } else if (isIngredientEcho(line)) {
        open = /,$/.test(line) ? open : false;
        continue;
      } else if (looksLikeHeading(line) && (!open || /[.!?)]$/.test(steps[steps.length - 1] ?? ''))) {
        heading = line.replace(/:$/, '');
        open = false;
      } else if (open && steps.length) {
        steps[steps.length - 1] += ` ${line}`;
      } else {
        steps.push(heading ? `${heading}: ${line}` : line);
        heading = '';
        open = true;
      }
    }
  } else {
    steps.push(...joinWrapped(sections.instructions.map(stripBullet).filter(Boolean)));
  }

  const tips = joinWrapped(sections.notes.map(stripBullet).filter((l) => l && !looksLikeHeading(l)));
  if (sections.equipment.length) tips.push(`Equipment: ${sections.equipment.map(stripBullet).join(', ')}.`);

  return {
    title,
    description: description.join(' '),
    protein: detectProtein(title, ingredients.map(parseIngredient)),
    meal_types: mealTypesFromText(metaValue(/^course\s*:?/i)),
    servings: servingsMatch ? Number(servingsMatch[0]) : null,
    prep_minutes: minutes(metaValue(/^prep time\s*:?/i)),
    cook_minutes: minutes(metaValue(/^cook time\s*:?/i)) ?? minutes(metaValue(/^total time\s*:?/i)),
    image_url: null,
    source_url: sourceUrl,
    ingredients,
    steps,
    tips,
  };
}

export async function importRecipeFromPdf(data: Buffer, fileName = ''): Promise<RecipeDraft> {
  if (data.length < 5 || data.subarray(0, 5).toString('latin1') !== '%PDF-') {
    throw new ImportError('That file is not a PDF.');
  }
  return parseRecipeText(await extractPdfText(data), fileName);
}
