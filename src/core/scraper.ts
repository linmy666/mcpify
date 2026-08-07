/**
 网页正文抓取器。
 用 Playwright 无头浏览器加载页面（处理 JS 渲染），再用 Mozilla Readability
 提取正文，剥离导航/广告/侧栏。带空闲自动关闭，避免常驻浏览器进程。

 MCP 工具 `scrape` 直接复用这个；deep 模式的 extractor 也用它抓被选中的结果。
 */
import { JSDOM } from 'jsdom';
import { Readability } from '@mozilla/readability';
import { Mutex } from 'async-mutex';

class Scraper {
  private static browser: any | undefined;
  private static readonly IDLE_KILL_TIMEOUT = 30000;
  private static readonly NAVIGATION_TIMEOUT = 20000;
  private static idleTimeout: NodeJS.Timeout | undefined;
  private static readonly browserMutex = new Mutex();
  private static userCount = 0;
  private static warmedUp = false;

  /**
   预热浏览器：服务启动时调用，让首次抓取无需等冷启动。
   幂等，重复调用无副作用。
   */
  static async warmUp(): Promise<void> {
    if (this.warmedUp) return;
    await this.initBrowser();
    this.warmedUp = true;
  }

  /**
   优雅关闭：杀掉常驻浏览器进程。进程退出前调用，避免泄漏。
   */
  static async shutdown(): Promise<void> {
    await this.browserMutex.runExclusive(async () => {
      if (this.idleTimeout) {
        clearTimeout(this.idleTimeout);
        this.idleTimeout = undefined;
      }
      if (this.browser) {
        await this.browser.close().catch(() => undefined);
        this.browser = undefined;
      }
      this.warmedUp = false;
    });
  }

  private static async initBrowser() {
    await this.browserMutex.runExclusive(async () => {
      if (!this.browser) {
        const { chromium } = await import('playwright');
        const proxyURL =
          process.env.HTTPS_PROXY || process.env.HTTP_PROXY || '';
        this.browser = await chromium.launch({
          headless: true,
          args: [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-dev-shm-usage',
            '--disable-gpu',
            '--disable-blink-features=AutomationControlled',
          ],
          // 配了 HTTPS_PROXY 时让浏览器走代理（解决国内网络）
          ...(proxyURL ? { proxy: { server: proxyURL } } : {}),
        });
      }
      if (this.idleTimeout) clearTimeout(this.idleTimeout);
    });
  }

  private static scheduleIdleKill() {
    if (this.idleTimeout) clearTimeout(this.idleTimeout);
    this.idleTimeout = setTimeout(async () => {
      await this.browserMutex.runExclusive(async () => {
        if (this.browser && this.userCount === 0) {
          await this.browser.close();
          this.browser = undefined;
        }
      });
    }, this.IDLE_KILL_TIMEOUT);
  }

  static async scrape(url: string): Promise<{ content: string; title: string }> {
    await this.initBrowser();
    if (!this.browser) throw new Error('浏览器未初始化');

    const context = await this.browser.newContext({
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36',
    });

    // 隐藏 webdriver 标记，降低被反爬识别概率
    await context.addInitScript(() => {
      Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
    });

    const page = await context.newPage();
    this.userCount++;

    try {
      await page.goto(url, {
        waitUntil: 'domcontentloaded',
        timeout: this.NAVIGATION_TIMEOUT,
      });
      // 等待 load 完成，最多再等 5s；失败也继续（有些页面永远不触发 load）
      await page.waitForLoadState('load', { timeout: 5000 }).catch(() => undefined);
      await page.waitForTimeout(500);

      const html = await page.content();
      const dom = new JSDOM(html, { url });
      const article = new Readability(dom.window.document).parse();
      const title = await page.title();

      return {
        title,
        content: `# ${title ?? '无标题'} - ${url}\n${article?.textContent?.trim() ?? '未能提取正文内容'}`,
      };
    } catch (err) {
      console.error(`[scraper] 抓取失败 ${url}:`, err);
      return { title: '抓取失败', content: `# ${url}\n\n正文抓取失败。` };
    } finally {
      this.userCount--;
      await context.close().catch(() => undefined);
      if (this.userCount === 0) this.scheduleIdleKill();
    }
  }
}

export default Scraper;
