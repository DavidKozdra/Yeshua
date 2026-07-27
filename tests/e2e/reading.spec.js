import { test, expect } from '@playwright/test';

test.describe('Reader – basic load', () => {
  test('loads /read and shows verse text', async ({ page }) => {
    await page.goto('/read/kjv/GEN/1');
    // Wait for verses to load
    await expect(page.locator('.verse, .reading-text, [class*="verse"]').first()).toBeVisible({ timeout: 8000 });
    await expect(page.locator('body')).toContainText(/beginning|heaven|earth/i);
  });

  test('saves last-read position (Continue Reading shows on home)', async ({ page }) => {
    await page.goto('/read/kjv/PSA/23');
    await page.goto('/');
    await expect(page.locator('.continue-card')).toBeVisible();
  });
});

test.describe('Reader – chapter navigation', () => {
  test('has previous and next chapter buttons', async ({ page }) => {
    await page.goto('/read/kjv/GEN/2');
    await expect(page.getByRole('button', { name: /previous chapter|prev|←/i }).first()).toBeVisible({ timeout: 5000 });
    await expect(page.getByRole('button', { name: /next chapter|next|→/i }).first()).toBeVisible({ timeout: 5000 });
  });

  test('next chapter button advances the chapter in the URL', async ({ page }) => {
    await page.goto('/read/kjv/GEN/1');
    const next = page.getByRole('button', { name: /next chapter|next|→/i }).first();
    await next.waitFor({ timeout: 5000 });
    await next.click();
    await expect(page).toHaveURL(/GEN\/2/);
  });

  test('previous chapter button goes back', async ({ page }) => {
    await page.goto('/read/kjv/GEN/3');
    const prev = page.getByRole('button', { name: /previous chapter|prev|←/i }).first();
    await prev.waitFor({ timeout: 5000 });
    await prev.click();
    await expect(page).toHaveURL(/GEN\/2/);
  });

  test('previous chapter is not shown on chapter 1 of the first book', async ({ page }) => {
    await page.goto('/read/kjv/GEN/1');
    // Genesis 1 has no previous chapter
    const prev = page.getByRole('button', { name: /previous chapter|prev|←/i });
    // Either absent or disabled
    const count = await prev.count();
    if (count > 0) {
      await expect(prev.first()).toBeDisabled();
    }
  });
});

test.describe('Reader – book selector', () => {
  test('book selector opens when triggered', async ({ page }) => {
    await page.goto('/read/kjv/GEN/1');
    const bookBtn = page.getByRole('button', { name: /genesis|book selector|chapters/i }).first();
    await bookBtn.waitFor({ timeout: 5000 });
    await bookBtn.click();
    // Should show list of Bible books or chapters
    await expect(page.locator('body')).toContainText(/Matthew|Revelation|Psalms/i);
  });
});

test.describe('Reader – verse numbers and display settings', () => {
  test('verse numbers are visible by default', async ({ page }) => {
    await page.goto('/read/kjv/JHN/3');
    await page.locator('body').waitFor();
    // Default setting showVerseNumbers is true
    await expect(page.locator('.verse-num, sup').first()).toBeVisible({ timeout: 8000 });
  });
});

test.describe('Reader – read aloud', () => {
  test('offers offline audio without touching the Web Speech API', async ({ page }) => {
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await page.addInitScript(() => {
      Object.defineProperty(window, 'speechSynthesis', {
        configurable: true,
        get() {
          throw new Error('The Web Speech API was accessed');
        },
      });
    });

    await page.goto('/read/kjv/GEN/1');
    await expect(page.locator('.verse').first()).toBeVisible({ timeout: 8000 });

    await page.getByRole('button', { name: 'Open reader tools' }).click();
    await expect(page.getByRole('button', { name: 'Read aloud continuously' })).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test('uses the default browser voice on desktop without staying on preparing', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('yeshua-settings', JSON.stringify({
        textToSpeechEngine: 'browser',
      }));
      window.__yeshuaSpokenText = [];

      class FakeSpeechSynthesisUtterance {
        constructor(text) {
          this.text = text;
          this.rate = 1;
          this.volume = 1;
        }
      }
      Object.defineProperty(window, 'SpeechSynthesisUtterance', {
        configurable: true,
        value: FakeSpeechSynthesisUtterance,
      });
      Object.defineProperty(window, 'speechSynthesis', {
        configurable: true,
        value: {
          speak(utterance) {
            window.__yeshuaSpokenText.push(utterance.text);
            queueMicrotask(() => utterance.onstart?.());
          },
          cancel() {},
          pause() {},
          resume() {},
        },
      });
    });

    await page.goto('/read/kjv/JHN/3');
    await expect(page.locator('.verse').first()).toBeVisible({ timeout: 8000 });
    await page.getByRole('button', { name: 'Open reader tools' }).click();
    await page.getByRole('button', { name: 'Read aloud continuously' }).click();

    await expect.poll(() =>
      page.evaluate(() =>
        window.__yeshuaSpokenText.some((text) => /John 3|verse 1/i.test(text))
      )
    ).toBe(true);
    await expect(page.getByLabel('Read aloud player')).toContainText(/Reading John 3/i);
    await expect(page.getByLabel('Read aloud player')).not.toContainText(/Preparing audio/i);
  });
});

test.describe('Reader – mobile audio fallback', () => {
  test.use({
    viewport: { width: 412, height: 915 },
    userAgent:
      'Mozilla/5.0 (Linux; Android 15; Pixel 7) AppleWebKit/537.36 Chrome/140.0.0.0 Mobile Safari/537.36',
    hasTouch: true,
    isMobile: true,
  });

  test('uses browser speech directly without starting Piper', async ({ page }) => {
    await page.addInitScript(() => {
      const modelName = 'en_US-lessac-low.onnx';
      const configName = `${modelName}.json`;
      const config = JSON.stringify({
        audio: { sample_rate: 22050 },
        espeak: { voice: 'en-us' },
        inference: { noise_scale: 0.667, length_scale: 1, noise_w: 0.8 },
        speaker_id_map: {},
      });
      const files = new Map([
        [modelName, new File([new Uint8Array([1, 2, 3, 4])], modelName)],
        [configName, new File([config], configName, { type: 'application/json' })],
      ]);

      window.__yeshuaOpfsReads = [];
      window.__yeshuaSpokenText = [];

      const piperDirectory = {
        async *keys() {
          yield modelName;
          yield configName;
        },
        async getFileHandle(name) {
          const file = files.get(name);
          if (!file) throw new DOMException('Not found', 'NotFoundError');
          return {
            async getFile() {
              window.__yeshuaOpfsReads.push(name);
              return file;
            },
          };
        },
      };
      const rootDirectory = {
        async getDirectoryHandle() {
          return piperDirectory;
        },
      };

      Object.defineProperty(navigator, 'storage', {
        configurable: true,
        value: {
          getDirectory: async () => rootDirectory,
          persist: async () => true,
        },
      });
      Object.defineProperty(window, 'caches', {
        configurable: true,
        value: {
          open: async () => ({
            match: async () => new Response(new Uint8Array([1]), { status: 200 }),
            put: async () => {},
          }),
          delete: async () => true,
        },
      });

      class FakeSpeechSynthesisUtterance {
        constructor(text) {
          this.text = text;
          this.rate = 1;
          this.volume = 1;
        }
      }
      const speechSynthesis = {
        speak(utterance) {
          window.__yeshuaSpokenText.push(utterance.text);
          queueMicrotask(() => utterance.onstart?.());
        },
        cancel() {},
        pause() {},
        resume() {},
      };
      Object.defineProperty(window, 'SpeechSynthesisUtterance', {
        configurable: true,
        value: FakeSpeechSynthesisUtterance,
      });
      Object.defineProperty(window, 'speechSynthesis', {
        configurable: true,
        value: speechSynthesis,
      });
    });

    // Even with an apparently installed local pack, mobile must bypass Piper.
    await page.route(/^https:\/\/(huggingface\.co|cdnjs\.cloudflare\.com|cdn\.jsdelivr\.net)\//, (route) =>
      route.abort()
    );
    await page.goto('/read/kjv/JHN/3');
    await expect(page.locator('.verse').first()).toBeVisible({ timeout: 8000 });

    await page.getByRole('button', { name: 'Open reader tools' }).click();
    await page.getByRole('button', { name: 'Read aloud continuously' }).click();

    await expect.poll(async () =>
      page.evaluate(() =>
        window.__yeshuaSpokenText.some((text) => text !== '.' && /John 3|verse 1/i.test(text))
      )
    ).toBe(true);
    await expect(page.getByLabel('Read aloud player')).toContainText(/Reading John 3/i);
    await expect(page.getByLabel('Read aloud player')).not.toContainText(
      /generated verse audio could not be played/i
    );

    const opfsReads = await page.evaluate(() => window.__yeshuaOpfsReads);
    expect(opfsReads).toEqual([]);
  });

  test('warns instead of starting audio when mobile is offline', async ({ page }) => {
    await page.addInitScript(() => {
      window.__yeshuaSpokenText = [];
      Object.defineProperty(navigator, 'onLine', {
        configurable: true,
        get: () => false,
      });

      class FakeSpeechSynthesisUtterance {
        constructor(text) {
          this.text = text;
        }
      }
      Object.defineProperty(window, 'SpeechSynthesisUtterance', {
        configurable: true,
        value: FakeSpeechSynthesisUtterance,
      });
      Object.defineProperty(window, 'speechSynthesis', {
        configurable: true,
        value: {
          speak(utterance) {
            window.__yeshuaSpokenText.push(utterance.text);
          },
          cancel() {},
          pause() {},
          resume() {},
        },
      });
    });

    await page.goto('/read/kjv/JHN/3');
    await expect(page.locator('.verse').first()).toBeVisible({ timeout: 8000 });
    await page.getByRole('button', { name: 'Open reader tools' }).click();
    await page.getByRole('button', { name: 'Read aloud continuously' }).click();

    await expect(page.getByLabel('Read aloud player')).toContainText(
      /requires an internet connection/i
    );
    await expect.poll(() =>
      page.evaluate(() => window.__yeshuaSpokenText)
    ).toEqual([]);
  });
});

test.describe('Reader – v2 study tools', () => {
  test('verse modal exposes bookmark, highlight, share, and note controls', async ({ page }) => {
    await page.goto('/read/kjv/JHN/3');
    await page.locator('.verse').first().click();
    await expect(page.getByRole('button', { name: /^bookmark$/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /^highlight$/i })).toBeVisible();
    await expect(page.getByLabel('Note tags')).toBeVisible();
  });

  test('highlight saves without requiring a note', async ({ page }) => {
    await page.goto('/read/kjv/JHN/3');
    const firstVerse = page.locator('.verse').first();
    await firstVerse.click();
    await expect(page.getByRole('button', { name: /save note/i })).toBeDisabled();
    await page.getByRole('button', { name: /^highlight$/i }).click();
    await expect(page.getByText('Highlight saved')).toBeVisible();
    await expect(firstVerse).toHaveClass(/verse-highlighted/);
  });

  test('bookmarks show in the chapter view and jump back to the verse', async ({ page }) => {
    await page.goto('/read/kjv/JHN/3');
    const firstVerse = page.locator('.verse').first();

    await firstVerse.click();
    await page.getByRole('button', { name: /^bookmark$/i }).click();
    await page.getByRole('button', { name: /^cancel$/i }).click();

    await expect(page.getByLabel('Bookmarked verses in this chapter')).toBeVisible();
    await expect(page.getByRole('button', { name: /john 3:1/i })).toBeVisible();

    await page.getByRole('button', { name: /john 3:1/i }).click();
    await expect(firstVerse).toHaveClass(/verse-targeted/);
  });

  test('deleting a verse note also removes the same-verse highlight', async ({ page }) => {
    await page.goto('/read/kjv/JHN/3');
    const firstVerse = page.locator('.verse').first();

    await firstVerse.click();
    await page.getByRole('button', { name: /^highlight$/i }).click();
    await page.getByLabel('Note title').fill('Highlighted note');
    await page.getByRole('button', { name: /save note/i }).click();
    await expect(firstVerse).toHaveClass(/verse-highlighted/);

    await firstVerse.click();
    page.on('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: /^delete$/i }).click();

    await expect(page.getByText('The verse note and highlight were removed.')).toBeVisible();
    await expect(firstVerse).not.toHaveClass(/verse-highlighted/);
  });
});

test.describe('Reader – unknown route fallback', () => {
  test('navigating to /read without params falls back gracefully', async ({ page }) => {
    await page.goto('/read');
    // Should show some text content (either last-read or default chapter)
    await expect(page.locator('body')).not.toBeEmpty();
    await expect(page.locator('.page')).toBeVisible({ timeout: 5000 });
  });
});
