import { expect, type Locator, type Page } from '@playwright/test';

export const choiceMenu = (scope: Page | Locator, label: string) => scope.locator(`[data-choice=${JSON.stringify(label)}]`);

export async function chooseMenu(scope: Page | Locator, label: string, value: string) {
  const menu = choiceMenu(scope, label);
  await menu.locator('.subkeyframe-trigger').click();
  await menu.locator(`[data-choice-option=${JSON.stringify(value)}]`).click();
  await expect(menu.locator('.subkeyframe-panel')).toHaveCount(0);
}

/** The layers outline in a drawing's layer pane (Keyflow's tree editor), root first, then the layers from the top. */
export const layerOutline = (scope: Page | Locator) => scope.getByRole('list', { name: 'layers', exact: true });
/** A tool above that outline (`+ layer`, `- layer`, `move`), by its text after its keypath. */
export const layerTool = (scope: Page | Locator, label: string) => scope.getByRole('toolbar', { name: 'layers tools', exact: true })
  .getByRole('button', { name: new RegExp(`^(\\S+ )?${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) });
export const expectLayerCount = (scope: Page | Locator, count: number) => expect(layerOutline(scope).getByRole('button')).toHaveCount(count);
/** Position of the chosen row in the outline (the root is 0). */
export const chosenLayerIndex = (scope: Page | Locator) => layerOutline(scope).locator('li').evaluateAll((items) => items.findIndex((item) => item.getAttribute('aria-current') === 'true'));

export async function expectChoiceCount(scope: Page | Locator, label: string, count: number) {
  const menu = choiceMenu(scope, label);
  await menu.locator('.subkeyframe-trigger').click();
  await expect(menu.locator('[data-choice-option]')).toHaveCount(count);
  // The exit on top; a list that scrolls has another at its end.
  await menu.locator('.subkeyframe-back-top').click();
}
