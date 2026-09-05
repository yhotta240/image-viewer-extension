import meta from "../../public/manifest.meta.json";
import { DEFAULT_SETTINGS, type Settings } from "../settings";
import {
  addLog,
  clearLogs,
  getLogs,
  LOG_STORAGE_KEY,
  type LogEntry,
  type LogLevel,
} from "../utils/logger";
import { getSettings, isEnabled, setEnabled, setSettings } from "../utils/storage";
import { setupDocumentTab } from "./components/document";
import { setupInfoTab } from "./components/info";
import { setupMoreMenu } from "./components/menu";
import { PopupPanel } from "./components/panel";
import { initShareMenu } from "./components/share";
import { applyTheme, setupThemeMenu } from "./components/theme";
import { setupVersionTab } from "./components/version";
import type { ManifestMetadata, SharePlatform, Theme } from "./types";

export class PopupManager {
  private panel: PopupPanel;
  private enabled: boolean = false;
  private settings: Settings = DEFAULT_SETTINGS;
  private manifestData: chrome.runtime.Manifest;
  private manifestMetadata: ManifestMetadata;
  private enabledElement: HTMLInputElement | null;
  private initialViewElement: HTMLSelectElement | null;
  private minImageSizeElement: HTMLInputElement | null;
  private preferDisplayedImageSizeElement: HTMLInputElement | null;
  private includeBackgroundImagesElement: HTMLInputElement | null;
  private showHoverButtonElement: HTMLInputElement | null;
  private scrollToImageOnCloseElement: HTMLInputElement | null;
  private loopImagesElement: HTMLInputElement | null;
  private reverseImageDirectionElement: HTMLSelectElement | null;

  constructor() {
    this.panel = new PopupPanel();
    this.manifestData = chrome.runtime.getManifest();
    this.manifestMetadata = meta || {};
    this.enabledElement = document.getElementById("enabled") as HTMLInputElement | null;
    this.initialViewElement = document.getElementById("initial-view") as HTMLSelectElement | null;
    this.minImageSizeElement = document.getElementById("min-image-size") as HTMLInputElement | null;
    this.preferDisplayedImageSizeElement = document.getElementById(
      "prefer-displayed-image-size",
    ) as HTMLInputElement | null;
    this.includeBackgroundImagesElement = document.getElementById(
      "include-background-images",
    ) as HTMLInputElement | null;
    this.showHoverButtonElement = document.getElementById(
      "show-hover-button",
    ) as HTMLInputElement | null;
    this.scrollToImageOnCloseElement = document.getElementById(
      "scroll-to-image-on-close",
    ) as HTMLInputElement | null;
    this.loopImagesElement = document.getElementById("loop-images") as HTMLInputElement | null;
    this.reverseImageDirectionElement = document.getElementById(
      "reverse-image-direction",
    ) as HTMLSelectElement | null;

    this.initialize();
  }

  private async initialize(): Promise<void> {
    this.panel.setClearCallback(async () => {
      await clearLogs();
    });
    // storageの読み込みを待たずに、基本UIと操作を先に初期化する。
    this.setupUI();
    this.addEventListeners();

    try {
      const logs = await getLogs();
      const visibleCount = logs.filter((e) => !e.hidden).length;
      if (logs.length > 0) {
        this.panel.loadLogs(logs, this.manifestMetadata.issues_url);
      }
      this.watchStorageLogs(visibleCount);
    } catch (err) {
      console.error("ログ読み込みエラー", err);
      this.watchStorageLogs(0);
    }

    try {
      this.settings = await getSettings();
      this.enabled = await isEnabled();
      if (this.enabledElement) this.enabledElement.checked = this.enabled;
      if (this.initialViewElement)
        this.initialViewElement.value =
          this.settings.initialView === "gallery" ? "gallery" : "preview";
      if (this.minImageSizeElement)
        this.minImageSizeElement.value = String(this.settings.minImageSize);
      if (this.preferDisplayedImageSizeElement)
        this.preferDisplayedImageSizeElement.checked =
          this.settings.preferDisplayedImageSize === true;
      if (this.includeBackgroundImagesElement) {
        this.includeBackgroundImagesElement.checked = this.settings.includeBackgroundImages;
      }
      if (this.showHoverButtonElement)
        this.showHoverButtonElement.checked = this.settings.showHoverButton;
      if (this.scrollToImageOnCloseElement)
        this.scrollToImageOnCloseElement.checked = this.settings.scrollToImageOnClose === true;
      if (this.loopImagesElement)
        this.loopImagesElement.checked = this.settings.loopImages !== false;
      if (this.reverseImageDirectionElement)
        this.reverseImageDirectionElement.value =
          this.settings.reverseImageDirection === true ? "left" : "right";
    } catch (err) {
      console.error("error", err);
      await this.showLog("設定の読み込みに失敗しました", "error", err);
    }
  }

  private watchStorageLogs(knownLength: number): void {
    let currentLength = knownLength;
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && changes[LOG_STORAGE_KEY]) {
        const rawEntries = changes[LOG_STORAGE_KEY]?.newValue;
        const entries: LogEntry[] = Array.isArray(rawEntries) ? rawEntries : [];
        const visible = entries.filter((e) => !e.hidden);
        const newEntries = visible.slice(currentLength);
        for (const entry of newEntries) {
          this.panel.messageOutput(
            entry.message,
            entry.timestamp,
            entry.level,
            entry.source,
            this.manifestMetadata.issues_url,
          );
        }
        currentLength = visible.length;
      }
    });
  }

  private addEventListeners(): void {
    this.enabledElement?.addEventListener("change", async (event) => {
      this.enabled = (event.target as HTMLInputElement).checked;
      try {
        await setEnabled(this.enabled);
        await this.showLog(
          this.enabled
            ? `${this.manifestData.short_name} は有効になりました`
            : `${this.manifestData.short_name} は無効になりました`,
        );
      } catch (err) {
        console.error("failed to save enabled state", err);
        await this.showLog("有効状態の保存に失敗しました", "error", err);
      }
    });

    this.initialViewElement?.addEventListener("change", async (event) => {
      const initialView =
        (event.target as HTMLSelectElement).value === "gallery" ? "gallery" : "preview";
      await this.updateSettings(
        { initialView },
        `最初に開く表示を${initialView === "gallery" ? "ギャラリー" : "プレビュー"}にしました`,
        "最初に開く表示の保存に失敗しました",
      );
    });

    this.minImageSizeElement?.addEventListener("change", async (event) => {
      const input = event.target as HTMLInputElement;
      const value = Math.min(2000, Math.max(64, Number(input.value) || 200));
      input.value = String(value);
      await this.updateSettings(
        { minImageSize: value },
        "最小画像サイズを保存しました",
        "最小画像サイズの保存に失敗しました",
      );
    });

    this.preferDisplayedImageSizeElement?.addEventListener("change", async (event) => {
      const enabled = (event.target as HTMLInputElement).checked;
      await this.updateSettings(
        { preferDisplayedImageSize: enabled },
        `画像サイズの判定に${enabled ? "表示サイズ" : "元の画像サイズ"}を使う設定を保存しました`,
        "画像サイズの判定設定の保存に失敗しました",
      );
    });

    this.includeBackgroundImagesElement?.addEventListener("change", async (event) => {
      const enabled = (event.target as HTMLInputElement).checked;
      await this.updateSettings(
        { includeBackgroundImages: enabled },
        `CSS背景画像を${enabled ? "収集" : "除外"}する設定を保存しました`,
        "CSS背景画像設定の保存に失敗しました",
      );
    });

    this.showHoverButtonElement?.addEventListener("change", async (event) => {
      const enabled = (event.target as HTMLInputElement).checked;
      await this.updateSettings(
        { showHoverButton: enabled },
        `ホバー起動ボタンを${enabled ? "表示" : "非表示"}にしました`,
        "ホバー起動ボタン設定の保存に失敗しました",
      );
    });

    this.scrollToImageOnCloseElement?.addEventListener("change", async (event) => {
      const enabled = (event.target as HTMLInputElement).checked;
      await this.updateSettings(
        { scrollToImageOnClose: enabled },
        `閉じたときに画像へ${enabled ? "スクロールする" : "スクロールしない"}設定を保存しました`,
        "スクロール設定の保存に失敗しました",
      );
    });

    this.loopImagesElement?.addEventListener("change", async (event) => {
      const enabled = (event.target as HTMLInputElement).checked;
      await this.updateSettings(
        { loopImages: enabled },
        `画像のループを${enabled ? "有効" : "無効"}にしました`,
        "画像のループ設定の保存に失敗しました",
      );
    });

    this.reverseImageDirectionElement?.addEventListener("change", async (event) => {
      const reverse = (event.target as HTMLSelectElement).value === "left";
      await this.updateSettings(
        { reverseImageDirection: reverse },
        `次の画像へ進む方向を${reverse ? "左" : "右"}にしました`,
        "画像の送り方向の保存に失敗しました",
      );
    });

    // テーマ設定のイベントリスナー
    setupThemeMenu(async (value: Theme) => {
      try {
        applyTheme(value);
        await this.showLog(`テーマを ${value} に変更しました`);
      } catch (e) {
        await this.showLog("テーマ設定の保存に失敗しました", "error", e);
      }
    });

    // シェアメニューの初期化
    initShareMenu(async (platform: SharePlatform, success: boolean) => {
      const platformNames: Record<SharePlatform, string> = {
        twitter: "X (Twitter)",
        facebook: "Facebook",
        copy: "クリップボード",
      };
      if (success) {
        if (platform === "copy") {
          await this.showLog("URLをコピーしました");
        } else {
          await this.showLog(`${platformNames[platform]}でシェアしました`);
        }
      } else {
        await this.showLog("シェアに失敗しました", "error");
      }
    });

    // 他の設定項目のイベントリスナー例

    // チェックボックスの例:
    // this.notificationToggle?.addEventListener('change', (event) => {
    //   const checked = (event.target as HTMLInputElement).checked;
    //   this.updateSettings({ notifications: checked }, `通知を${checked ? '有効' : '無効'}にしました`, '通知の保存に失敗しました');
    // });

    // スライダーの例:
    // this.fontSizeRange?.addEventListener('change', (event) => {
    //   const fontSize = (event.target as HTMLInputElement).value;
    //   this.updateSettings({ fontSize: Number(fontSize) }, 'フォントサイズを保存しました', 'フォントサイズの保存に失敗しました');
    // });
  }

  private async updateSettings(
    patch: Partial<Settings>,
    successMessage?: string,
    failedMessage?: string,
  ): Promise<void> {
    try {
      this.settings = { ...this.settings, ...patch };
      await setSettings(this.settings);
      if (successMessage) await this.showLog(successMessage);
    } catch (err) {
      console.error("failed to save settings", err);
      await this.showLog(failedMessage || "設定の保存に失敗しました", "error", err);
    }
  }

  private setupUI(): void {
    const short_name = this.manifestData.short_name || this.manifestData.name;
    const title = document.getElementById("title");
    if (title) {
      title.textContent = short_name;
    }
    const titleHeader = document.getElementById("title-header");
    if (titleHeader) {
      titleHeader.textContent = short_name;
    }
    const enabledLabel = document.getElementById("enabled-label");
    if (enabledLabel) {
      enabledLabel.textContent = `${short_name} を有効にする`;
    }

    setupMoreMenu();
    setupInfoTab(this.manifestData, this.manifestMetadata);
    setupDocumentTab();
    setupVersionTab(this.manifestData.version);
  }

  private async showLog(message: string, level: LogLevel = "info", error?: unknown): Promise<void> {
    const detail = error instanceof Error ? error.message : error ? String(error) : undefined;
    try {
      await addLog(message, level, "popup", detail);
    } catch (e) {
      console.error("ログ保存エラー", e);
    }
  }
}
