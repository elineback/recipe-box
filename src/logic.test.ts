import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractRecipe } from './importer';
import { detectProtein, parseIngredient } from './ingredients';
import { parseRecipeText } from './pdfImport';
import { planWeek } from './planner';
import { buildShoppingList } from './shopping';

test('parseIngredient handles fractions, units and ranges', () => {
  assert.deepEqual(parseIngredient('1 ½ cups flour, sifted'), { raw: '1 ½ cups flour, sifted', quantity: 1.5, unit: 'cup', name: 'flour, sifted' });
  assert.equal(parseIngredient('2-3 cloves garlic').quantity, 2);
  assert.equal(parseIngredient('1/4 tsp salt').quantity, 0.25);
  assert.deepEqual(parseIngredient('Salt to taste'), { raw: 'Salt to taste', quantity: null, unit: '', name: 'Salt to taste' });
  assert.equal(parseIngredient('2 lemons').name, 'lemons');
});

test('detectProtein ignores broth and falls back to vegetarian', () => {
  assert.equal(detectProtein('Lentil Soup', [parseIngredient('4 cups chicken broth')]), 'vegetarian');
  assert.equal(detectProtein('Weeknight Skillet', [parseIngredient('1 lb ground beef')]), 'beef');
});

test('planWeek never repeats a protein on consecutive nights when avoidable', () => {
  const recipes = [
    ...['chicken', 'chicken', 'chicken', 'chicken', 'beef', 'beef', 'pork', 'seafood', 'vegetarian'].map(
      (protein, i) => ({ id: i + 1, protein }),
    ),
  ];
  const byId = new Map(recipes.map((r) => [r.id, r.protein]));
  for (let run = 0; run < 500; run++) {
    const week = planWeek(recipes);
    assert.equal(week.length, 7);
    assert.equal(new Set(week).size, 7, 'no recipe repeats');
    for (let i = 1; i < 7; i++) assert.notEqual(byId.get(week[i]), byId.get(week[i - 1]));
  }
});

test('planWeek still fills the week when rules cannot be met', () => {
  assert.equal(planWeek([{ id: 1, protein: 'chicken' }, { id: 2, protein: 'chicken' }]).length, 7);
  const lopsided = [...Array(40)].map((_, i) => ({ id: i + 1, protein: i === 0 ? 'beef' : 'chicken' }));
  assert.equal(planWeek(lopsided).length, 7);
  assert.deepEqual(planWeek([]), []);
});

test('buildShoppingList merges the same ingredient across recipes', () => {
  const list = buildShoppingList([
    { title: 'A', ingredients: ['2 cloves garlic, minced', '1 yellow onion, diced', '1 lb ground beef'].map(parseIngredient) },
    { title: 'B', ingredients: ['3 cloves garlic', '2 yellow onions', '1 cup chicken broth'].map(parseIngredient) },
  ]);
  const all = list.flatMap((c) => c.items);
  assert.deepEqual(all.find((i) => i.name === 'Garlic')?.amounts, [{ quantity: 5, unit: 'clove' }]);
  assert.deepEqual(all.find((i) => i.name === 'Yellow onion')?.amounts, [{ quantity: 3, unit: '' }]);
  assert.equal(list.find((c) => c.items.some((i) => i.name === 'Chicken broth'))?.category, 'Pantry');
});

test('extractRecipe reads schema.org JSON-LD', () => {
  const html = `<html><head><script type="application/ld+json">${JSON.stringify({
    '@graph': [
      { '@type': 'WebSite' },
      {
        '@type': ['Recipe'],
        name: 'Mom&#39;s Pork Chops',
        recipeYield: ['4', '4 servings'],
        prepTime: 'PT10M',
        cookTime: 'PT1H5M',
        image: { url: '/img/chops.jpg' },
        recipeIngredient: ['4 pork chops', '1 tbsp oil'],
        recipeInstructions: [{ '@type': 'HowToSection', itemListElement: [{ '@type': 'HowToStep', text: 'Sear.' }, { '@type': 'HowToStep', text: 'Rest.' }] }],
      },
    ],
  })}</script></head></html>`;
  const r = extractRecipe(html, 'https://example.com/r/1');
  assert.equal(r.title, "Mom's Pork Chops");
  assert.equal(r.protein, 'pork');
  assert.equal(r.servings, 4);
  assert.equal(r.cook_minutes, 65);
  assert.equal(r.image_url, 'https://example.com/img/chops.jpg');
  assert.deepEqual(r.steps, ['Sear.', 'Rest.']);
});

test('parseRecipeText reads a print-out with sections, groups and repeated ingredient lines', () => {
  const text = [
    '11/22/26, 11:56 AM Test Bake - Some Site',
    'Test Bake',
    'A cozy bake.',
    'Course Side Dish',
    'Prep Time 15 minutes',
    'Cook Time 1 hour 5 minutes',
    'Servings 6 people',
    'Ingredients',
    'Base',
    '2 cups flour',
    'non stick spray',
    'Crumb Topping',
    '½ cup butter melted',
    'Instructions',
    'Base',
    '1. Preheat the oven to 350℉. Grease a pan with non stick spray and',
    'set aside.',
    'non stick spray',
    '2. Mix the flour.',
    '2 cups flour',
    'Topping',
    '1. Sprinkle butter on top.',
    'https://example.com/print/test-bake 1/2',
    'Notes',
    'Use a glass pan if you',
    'have one.',
  ].join('\n');
  const r = parseRecipeText(text);
  assert.equal(r.title, 'Test Bake');
  assert.equal(r.description, 'A cozy bake.');
  assert.deepEqual(r.meal_types, ['side']);
  assert.equal(r.servings, 6);
  assert.equal(r.prep_minutes, 15);
  assert.equal(r.cook_minutes, 65);
  assert.equal(r.source_url, 'https://example.com/print/test-bake');
  assert.deepEqual(r.ingredients, ['2 cups flour', 'non stick spray', '½ cup butter melted (crumb topping)']);
  assert.deepEqual(r.steps, [
    'Base: Preheat the oven to 350°F. Grease a pan with non stick spray and set aside.',
    'Mix the flour.',
    'Topping: Sprinkle butter on top.',
  ]);
  assert.deepEqual(r.tips, ['Use a glass pan if you have one.']);
});

test('parseRecipeText handles unnumbered directions and missing sections', () => {
  const r = parseRecipeText('Quick Chili\nIngredients:\n• 1 lb ground beef\n• 1 can beans\nDirections:\nBrown the beef in a pot\nover medium heat.\nAdd beans and simmer.');
  assert.equal(r.protein, 'beef');
  assert.deepEqual(r.ingredients, ['1 lb ground beef', '1 can beans']);
  assert.deepEqual(r.steps, ['Brown the beef in a pot over medium heat.', 'Add beans and simmer.']);
  assert.throws(() => parseRecipeText('Just a letter\nwith no recipe in it.'), /Ingredients/);
  assert.throws(() => parseRecipeText('\n\n'), /no readable text/);
});
