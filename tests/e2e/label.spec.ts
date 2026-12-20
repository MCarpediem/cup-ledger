import { expect, test, type Page } from '@playwright/test';

async function openDrink(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: '开始我的饮品日记' }).click();
  await page.getByRole('link', { name: '添加饮品', exact: true }).last().click();
  await page.getByRole('textbox', { name: '搜索饮品' }).fill('可口可乐');
  await page.getByRole('link').filter({ has: page.getByRole('heading', { name: '可口可乐 · 可口可乐', exact: true }) }).click();
}

async function photo(page: Page, chinese = false) {
  const data = await page.evaluate(async chinese => {
    await document.fonts.load('40px "Noto Sans SC Variable"', chinese ? '营养成分表每毫升能量千焦蛋白质克总糖咖啡因毫克0123456789.' : 'NUTRITION FACTS');
    const canvas = document.createElement('canvas'); canvas.width = 1300; canvas.height = 700;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = '#000'; context.font = '40px "Noto Sans SC Variable", sans-serif';
    const lines = chinese ? ['营养成分表', '每100毫升', '能量 168 千焦', '蛋白质 1.2 克', '总糖 10.6 克', '咖啡因 20 mg'] : ['NUTRITION FACTS', 'Per 100 ml', 'Energy 168 kJ', 'Protein 1.2 g', 'Total Sugars 10.6 g', 'Caffeine 20 mg'];
    lines.forEach((line, index) => context.fillText(line, 55, 80 + index * 95));
    return canvas.toDataURL('image/png').split(',')[1];
  }, chinese);
  return { name: 'nutrition-label.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64') };
}

// Exercise the real library's worker protocol while controlling only OCR output.
async function mockOcr(page: Page, text: string, mode: 'success' | 'error' | 'pending' = 'success') {
  await page.route('**/ocr/worker.min.js', route => route.fulfill({ contentType: 'application/javascript', body: `
    self.onmessage = ({data: packet}) => {
      const { workerId, jobId, action } = packet;
      if (action === 'recognize' && ${JSON.stringify(mode)} === 'pending') return;
      const failed = action === 'recognize' && ${JSON.stringify(mode)} === 'error';
      self.postMessage({ workerId, jobId, action, status: failed ? 'reject' : 'resolve', data: failed ? '测试识别失败' : action === 'recognize' ? { text: ${JSON.stringify(text)} } : {} });
    };
  ` }));
}

test('mobile scanner fills both viewport edges before, during and after recognition', async ({ page }, testInfo) => {
  await mockOcr(page, '', 'pending');
  await openDrink(page);
  await page.getByRole('button', { name: '拍照识别营养标签' }).click();
  const dialog = page.getByRole('dialog', { name: '识别营养标签' });
  async function checkEdges() {
    for (const width of [320, 360, 390, 414, 600]) {
      await page.setViewportSize({ width, height: 850 });
      await expect.poll(async () => {
        const bounds = await dialog.boundingBox();
        return bounds ? Math.abs(bounds.x) + Math.abs(bounds.x + bounds.width - width) : Infinity;
      }).toBeLessThan(1);
      expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBeTruthy();
    }
  }
  await checkEdges();
  await dialog.getByLabel('选择营养标签图片').setInputFiles(await photo(page));
  await expect(dialog.getByRole('status')).toBeVisible();
  await checkEdges();
  await dialog.getByRole('button', { name: '取消识别', exact: true }).click();
  await mockOcr(page, 'Per 100ml\nTotal Sugars 10.6g\nProtein 1.2g\nCaffeine 20mg\nEnergy 40kcal');
  await dialog.getByRole('button', { name: '重新识别这张图片' }).click();
  await expect(dialog.getByRole('heading', { name: '核对识别结果' })).toBeVisible();
  await checkEdges();
  await page.setViewportSize({ width: 390, height: 850 });
  await dialog.screenshot({ path: testInfo.outputPath('scanner-full-width.png') });
  await page.setViewportSize({ width: 900, height: 850 });
  const bounds = (await dialog.boundingBox())!;
  expect(bounds.width).toBe(560);
  expect(Math.abs(bounds.x - (900 - bounds.width) / 2)).toBeLessThan(1);
  await dialog.getByRole('button', { name: '取消并返回' }).click();
  await expect(page.getByRole('button', { name: '拍照识别营养标签' })).toBeFocused();
});

test('label review requires confirmation, preserves zero, clears unknowns and saves a snapshot', async ({ page }) => {
  await mockOcr(page, '每100ml\n能量 168kJ\n蛋白质 0g\n碳水化合物 10.6g');
  await openDrink(page);
  await page.getByRole('button', { name: '拍照识别营养标签' }).click();
  const dialog = page.getByRole('dialog', { name: '识别营养标签' });
  await expect(dialog.getByLabel('拍摄营养标签')).toHaveAttribute('capture', 'environment');
  await dialog.getByLabel('选择营养标签图片').setInputFiles(await photo(page));
  await expect(dialog.getByRole('heading', { name: '核对识别结果' })).toBeVisible();
  await expect(page.getByRole('spinbutton', { name: '饮品总糖', exact: true })).not.toHaveValue('');
  await expect(dialog.getByRole('spinbutton', { name: '识别饮品总糖', exact: true })).toHaveValue('');
  await expect(dialog.getByRole('spinbutton', { name: '识别蛋白质', exact: true })).toHaveValue('0');
  await expect(dialog.getByRole('spinbutton', { name: '识别热量', exact: true })).toHaveValue('40.153');
  await dialog.getByRole('spinbutton', { name: '识别饮品总糖', exact: true }).fill('10.6');
  await dialog.getByRole('spinbutton', { name: '识别饮品总糖', exact: true }).press('Enter');
  await expect(dialog).toBeVisible();
  await page.setViewportSize({ width: 320, height: 850 });
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBeTruthy();
  await dialog.getByRole('button', { name: '确认并填入营养成分' }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByRole('spinbutton', { name: '咖啡因', exact: true })).toHaveValue('');
  await expect(page.getByRole('button', { name: '按每 100 ml 填写' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: '保存这一杯', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('这一杯，已经记下了。');
  await page.reload();
  await page.getByRole('link', { name: '编辑 可口可乐' }).click();
  await expect(page.getByRole('spinbutton', { name: '饮品总糖', exact: true })).toHaveValue('34.98');
  await expect(page.getByRole('spinbutton', { name: '咖啡因', exact: true })).toHaveValue('');
});

test('serving labels scale to the chosen volume and require an explicit serving size', async ({ page }) => {
  await mockOcr(page, 'Per serving\nTotal Sugars 12g\nProtein 1g');
  await openDrink(page);
  await page.getByRole('spinbutton', { name: '准确容量', exact: true }).fill('500');
  await page.getByRole('button', { name: '拍照识别营养标签' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('选择营养标签图片').setInputFiles(await photo(page));
  await expect(dialog.getByRole('button', { name: '确认并填入营养成分' })).toBeDisabled();
  await dialog.getByRole('spinbutton', { name: '标签每份容量', exact: true }).fill('250');
  await dialog.getByRole('button', { name: '确认并填入营养成分' }).click();
  await expect(page.getByRole('spinbutton', { name: '准确容量', exact: true })).toHaveValue('500');
  await expect(page.getByRole('spinbutton', { name: '饮品总糖', exact: true })).toHaveValue('24');
  await expect(page.getByRole('button', { name: '按单份填写' })).toHaveAttribute('aria-pressed', 'true');
});

test('cancel discards recognition, restores focus, and the custom template can also scan', async ({ page }) => {
  await mockOcr(page, '每100ml\n糖 0g');
  await openDrink(page);
  const sugar = await page.getByRole('spinbutton', { name: '饮品总糖', exact: true }).inputValue();
  const trigger = page.getByRole('button', { name: '拍照识别营养标签' });
  await trigger.click();
  await page.getByLabel('选择营养标签图片').setInputFiles(await photo(page));
  await expect(page.getByRole('heading', { name: '核对识别结果' })).toBeVisible();
  await page.getByRole('button', { name: '取消并返回' }).click();
  await expect(trigger).toBeFocused();
  await expect(page.getByRole('spinbutton', { name: '饮品总糖', exact: true })).toHaveValue(sugar);
  await page.goto('/templates/new');
  await page.getByRole('textbox', { name: '饮品名称' }).fill('标签饮品');
  await trigger.click();
  await page.getByLabel('选择营养标签图片').setInputFiles(await photo(page));
  await page.getByRole('button', { name: '确认并填入营养成分' }).click();
  await page.getByRole('button', { name: '保存饮品', exact: true }).click();
  await page.getByRole('link').filter({ has: page.getByRole('heading', { name: '标签饮品', exact: true }) }).click();
  await expect(page.getByRole('spinbutton', { name: '饮品总糖', exact: true })).toHaveValue('0');
});

test('unknown bases and empty OCR results require manual review', async ({ page }) => {
  await mockOcr(page, '配料表：水、茶叶');
  await openDrink(page);
  await page.getByRole('button', { name: '拍照识别营养标签' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('选择营养标签图片').setInputFiles(await photo(page));
  await expect(dialog.getByText(/未识别到可填写的成分/)).toBeVisible();
  await dialog.getByRole('spinbutton', { name: '识别饮品总糖', exact: true }).fill('0');
  await expect(dialog.getByRole('button', { name: '确认并填入营养成分' })).toBeDisabled();
  await dialog.getByRole('combobox', { name: '标签计量基准' }).selectOption('100ml');
  await expect(dialog.getByRole('button', { name: '确认并填入营养成分' })).toBeEnabled();
});

test('recognition errors and invalid images are recoverable', async ({ page }) => {
  await mockOcr(page, '', 'error');
  await openDrink(page);
  await page.getByRole('button', { name: '拍照识别营养标签' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('选择营养标签图片').setInputFiles({ name: 'bad.txt', mimeType: 'text/plain', buffer: Buffer.from('bad') });
  await expect(dialog.getByRole('alert')).toContainText('请选择 JPG');
  await dialog.getByLabel('选择营养标签图片').setInputFiles({ name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('not a real image') });
  await expect(dialog.getByRole('alert')).toContainText('图片无法打开');
  await dialog.getByLabel('选择营养标签图片').setInputFiles(await photo(page));
  await expect(dialog.getByRole('alert')).toContainText('测试识别失败');
  await expect(dialog.getByRole('button', { name: '重新识别这张图片' })).toBeEnabled();
  await page.getByRole('button', { name: '取消并返回' }).click();
  await page.getByRole('button', { name: '保存这一杯', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('这一杯，已经记下了。');
});

test('recognition can be cancelled and closed without applying late results', async ({ page }) => {
  await mockOcr(page, '', 'pending');
  await openDrink(page);
  await page.getByRole('button', { name: '拍照识别营养标签' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('选择营养标签图片').setInputFiles(await photo(page));
  await expect(dialog.getByRole('status')).toBeVisible();
  await dialog.getByRole('button', { name: '取消识别', exact: true }).click();
  await expect(dialog.getByRole('status')).not.toBeVisible();
  await expect(dialog.getByRole('button', { name: '重新识别这张图片' })).toBeEnabled();
  await dialog.getByRole('button', { name: '重新识别这张图片' }).click();
  await dialog.getByRole('button', { name: '关闭标签识别' }).click();
  await page.getByRole('button', { name: '拍照识别营养标签' }).click();
  await expect(dialog.getByRole('heading', { name: '核对识别结果' })).toHaveCount(0);
});

test('scanning preserves alcohol overrides and the original volume', async ({ page }) => {
  await mockOcr(page, '每100ml\n能量 40kcal');
  await openDrink(page);
  await page.goto('/add/alcohol-beer');
  await page.getByRole('spinbutton', { name: '准确容量', exact: true }).fill('500');
  await page.getByRole('spinbutton', { name: '单份纯酒精', exact: true }).fill('8');
  await page.getByRole('button', { name: '拍照识别营养标签' }).click();
  await page.getByLabel('选择营养标签图片').setInputFiles(await photo(page));
  await page.getByRole('button', { name: '确认并填入营养成分' }).click();
  await expect(page.getByRole('spinbutton', { name: '单份纯酒精', exact: true })).toHaveValue('8');
  await expect(page.getByRole('spinbutton', { name: '准确容量', exact: true })).toHaveValue('500');
  await expect(page.getByRole('region', { name: '本次合计' })).toContainText('200');
});

for (const chinese of [false, true]) {
  test(`real local OCR reads a ${chinese ? 'Chinese' : 'English'} label without external requests`, async ({ page }, testInfo) => {
    test.setTimeout(120000);
    const external: string[] = [];
    page.on('request', request => { if (/^https?:/.test(request.url()) && !request.url().startsWith('http://127.0.0.1:4173/')) external.push(request.url()); });
    await openDrink(page);
    await page.getByRole('button', { name: '拍照识别营养标签' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('选择营养标签图片').setInputFiles(await photo(page, chinese));
    await expect(dialog.getByRole('heading', { name: '核对识别结果' })).toBeVisible({ timeout: 90000 });
    const raw = (await dialog.locator('pre').textContent()) ?? '';
    await testInfo.attach('ocr-text', { body: raw, contentType: 'text/plain' });
    await expect(dialog.getByRole('spinbutton', { name: '识别蛋白质', exact: true }), raw).toHaveValue('1.2');
    await expect(dialog.getByRole('spinbutton', { name: '识别饮品总糖', exact: true }), raw).toHaveValue('10.6');
    await expect(dialog.getByRole('spinbutton', { name: '识别咖啡因', exact: true }), raw).toHaveValue('20');
    await expect(dialog.getByRole('spinbutton', { name: '识别热量', exact: true }), raw).toHaveValue('40.153');
    expect(external).toEqual([]);
    await dialog.screenshot({ path: testInfo.outputPath('label-review.png') });
  });
}
