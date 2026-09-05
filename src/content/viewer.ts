import {
  Archive,
  ChevronLeft,
  ChevronRight,
  ChevronsUpDown,
  createElement as createLucideElement,
  Download,
  type IconNode,
  Image as ImageIcon,
  Images,
  LayoutGrid,
  Maximize2,
  Minimize2,
  RotateCw,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide";
import type { ImageViewerSettings } from "../settings";
import { logError, logWarn } from "../utils/logger";
import { getStorage, setStorage } from "../utils/storage";
import { findImageIndex, type ViewerImage } from "./collector";
import { downloadCurrentImage, downloadImagesZip } from "./download";
import viewerStyle from "./viewer.css?inline";
import { ImageInfoPanel } from "./viewer-info";
import { ViewerShareMenu } from "./viewer-share";

const HOST_ID = "image-viewer-extension-root";
const HOVER_HOST_ID = "image-viewer-extension-hover-root";
const HOVER_ANCHOR_NAME = "--image-viewer-target";
const WHEEL_THRESHOLD = 40;
const WHEEL_COOLDOWN_MS = 90;
const SWIPE_CLOSE_THRESHOLD = 80;

type CloseHandler = (
  sourceElement?: HTMLElement,
  fullscreenExit?: Promise<void>,
  block?: ScrollLogicalPosition,
) => void;

type ViewerElements = {
  viewer: HTMLDivElement;
  stage: HTMLDivElement;
  counter: HTMLSpanElement;
  image: HTMLImageElement;
  error: HTMLDivElement;
  prev: HTMLButtonElement;
  next: HTMLButtonElement;
  download: HTMLButtonElement;
  zip: HTMLButtonElement;
  fullscreen: HTMLButtonElement;
  info: ImageInfoPanel;
  fit: HTMLButtonElement;
  rotate: HTMLButtonElement;
  close: HTMLButtonElement;
  hover: HTMLButtonElement;
  gallery: HTMLDivElement;
  galleryToggle: HTMLButtonElement;
  gallerySize: HTMLDivElement;
  gallerySmaller: HTMLButtonElement;
  galleryLarger: HTMLButtonElement;
  galleryScaleLabel: HTMLSpanElement;
};

function createHosts(): {
  viewerHost: HTMLDivElement;
  viewerShadow: ShadowRoot;
  hoverHost: HTMLDivElement;
  hoverShadow: ShadowRoot;
} {
  const existingViewer = document.getElementById(HOST_ID);
  const viewerHost =
    existingViewer instanceof HTMLDivElement ? existingViewer : document.createElement("div");
  viewerHost.id = HOST_ID;
  viewerHost.style.cssText =
    "position:fixed;inset:0;z-index:2147483647;pointer-events:none;display:none;";
  const viewerShadow = viewerHost.shadowRoot ?? viewerHost.attachShadow({ mode: "open" });

  const existingHover = document.getElementById(HOVER_HOST_ID);
  const hoverHost =
    existingHover instanceof HTMLDivElement ? existingHover : document.createElement("div");
  hoverHost.id = HOVER_HOST_ID;
  hoverHost.style.cssText =
    `position:fixed;z-index:2147483647;pointer-events:none;display:none;` +
    `position-anchor:${HOVER_ANCHOR_NAME};top:anchor(top);left:anchor(right);` +
    "width:24px;height:24px;transform:translate(-29px,3px);";
  const hoverShadow = hoverHost.shadowRoot ?? hoverHost.attachShadow({ mode: "open" });

  if (!viewerHost.isConnected) document.documentElement.appendChild(viewerHost);
  if (!hoverHost.isConnected) document.documentElement.appendChild(hoverHost);
  return { viewerHost, viewerShadow, hoverHost, hoverShadow };
}

function makeButton(label: string, className: string, title: string): HTMLButtonElement {
  const button = document.createElement("button");
  button.className = className;
  button.type = "button";
  button.textContent = label;
  button.title = title;
  button.setAttribute("aria-label", title);
  return button;
}

function appendLucideIcon(button: HTMLButtonElement, icon: IconNode, size: number): void {
  const svg = createLucideElement(icon, { width: size, height: size });
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.style.display = "block";
  button.append(svg);
}

export class ImageViewer {
  loopImages = true;
  private imageDirectionReversed = false;
  private readonly host: HTMLDivElement;
  private readonly hoverHost: HTMLDivElement;
  private readonly elements: ViewerElements;
  private images: ViewerImage[] = [];
  private loadingImages = false;
  private index = 0;
  private zoom = 1;
  private fitMode = false;
  private rotation = 0;
  private panX = 0;
  private panY = 0;
  private swipeOffsetY = 0;
  private pointerStart: {
    x: number;
    y: number;
    panX: number;
    panY: number;
    onImage: boolean;
  } | null = null;
  private didDrag = false;
  private fallbackAttempted = false;
  private previousBodyOverflow = "";
  private fullscreenViewport?: { width: number; height: number };
  private hoverTarget: HTMLImageElement | null = null;
  private previousAnchorName = "";
  private previousAnchorPriority = "";
  private hoverHideTimer: number | undefined;
  private toastTimer: number | undefined;
  private wheelDelta = 0;
  private wheelCooldown = false;
  private wheelCooldownTimer: number | undefined;
  private isOpen = false;
  private sourcePageUrl = "";
  private readonly share: ViewerShareMenu;
  private galleryVisible = false;
  private galleryFit = false;
  private galleryScale = 1;
  private galleryLayoutFrame: number | undefined;
  private galleryScrollPending = false;
  private readonly galleryItems = new Map<string, HTMLButtonElement>();

  get reverseImageDirection(): boolean {
    return this.imageDirectionReversed;
  }

  set reverseImageDirection(reverse: boolean) {
    this.imageDirectionReversed = reverse;
    const { prev, next } = this.elements;
    prev.title = reverse ? "次の画像" : "前の画像";
    next.title = reverse ? "前の画像" : "次の画像";
    prev.setAttribute("aria-label", prev.title);
    next.setAttribute("aria-label", next.title);
  }

  constructor(private readonly onClose?: CloseHandler) {
    const { viewerHost, viewerShadow, hoverHost, hoverShadow } = createHosts();
    this.host = viewerHost;
    this.hoverHost = hoverHost;
    viewerShadow.replaceChildren();
    hoverShadow.replaceChildren();
    const style = document.createElement("style");
    style.textContent = viewerStyle;
    const hoverStyle = document.createElement("style");
    hoverStyle.textContent = viewerStyle;

    const viewer = document.createElement("div");
    viewer.className = "viewer";
    viewer.hidden = true;
    viewer.setAttribute("role", "dialog");
    viewer.setAttribute("aria-modal", "true");
    viewer.setAttribute("aria-label", "Image Viewer");

    const topbar = document.createElement("div");
    topbar.className = "topbar";
    const download = makeButton("", "download", "画像をダウンロード");
    appendLucideIcon(download, Download, 18);
    const zip = makeButton("", "download-zip", "すべての画像をZIPでダウンロード");
    appendLucideIcon(zip, Archive, 18);
    const gallerySize = document.createElement("div");
    gallerySize.className = "gallery-size";
    gallerySize.hidden = true;
    gallerySize.setAttribute("role", "group");
    gallerySize.setAttribute("aria-label", "ギャラリーの画像サイズ");
    const gallerySmaller = makeButton("", "gallery-size-button", "ギャラリーの画像を縮小");
    const galleryLarger = makeButton("", "gallery-size-button", "ギャラリーの画像を拡大");
    appendLucideIcon(gallerySmaller, ZoomOut, 16);
    appendLucideIcon(galleryLarger, ZoomIn, 16);
    const galleryScaleLabel = document.createElement("span");
    galleryScaleLabel.setAttribute("aria-live", "polite");
    galleryScaleLabel.title = "画像サイズ（100%＝最大200px）";
    gallerySize.append(gallerySmaller, galleryScaleLabel, galleryLarger);
    const fullscreen = makeButton("", "fullscreen", "全画面表示");
    appendLucideIcon(fullscreen, Maximize2, 18);
    const info = new ImageInfoPanel();
    const fit = makeButton("", "fit", "画面にフィット");
    appendLucideIcon(fit, ChevronsUpDown, 18);
    const rotate = makeButton("", "rotate", "90度回転");
    appendLucideIcon(rotate, RotateCw, 18);
    const close = makeButton("", "close", "閉じる");
    appendLucideIcon(close, X, 18);
    const galleryToggle = makeButton("", "gallery-toggle", "ギャラリー表示");
    appendLucideIcon(galleryToggle, LayoutGrid, 18);
    const counter = document.createElement("span");
    counter.className = "counter";

    const stage = document.createElement("div");
    stage.className = "stage";
    const image = document.createElement("img");
    image.className = "main-image";
    image.alt = "";
    image.draggable = true;
    const error = document.createElement("div");
    error.className = "error";
    stage.append(image, error);

    const share = new ViewerShareMenu({
      getImageUrl: () => (this.images.length > 0 ? image.currentSrc || image.src : ""),
      getPageUrl: () => this.sourcePageUrl,
      showToast: (message) => this.showToast(message),
      logFailure: (message, detail) => void logError(message, "content", detail),
    });
    topbar.append(
      download,
      gallerySize,
      zip,
      galleryToggle,
      fit,
      rotate,
      share.element,
      fullscreen,
      info.element,
      close,
    );

    const gallery = document.createElement("div");
    gallery.className = "gallery";
    gallery.hidden = true;
    gallery.setAttribute("role", "region");
    gallery.setAttribute("aria-label", "画像一覧");

    const prev = makeButton("", "nav prev", "前の画像");
    const next = makeButton("", "nav next", "次の画像");
    appendLucideIcon(prev, ChevronLeft, 22);
    appendLucideIcon(next, ChevronRight, 22);
    stage.append(prev, next);
    viewer.append(topbar, stage, gallery, counter);

    const hover = makeButton("", "hover-button", "Image Viewerで開く (Alt + クリック)");
    appendLucideIcon(hover, Images, 14);
    hover.hidden = true;
    hover.addEventListener("pointerenter", () => this.cancelHoverHide());
    hover.addEventListener("pointerleave", () => this.scheduleHoverHide());

    viewerShadow.append(style, viewer);
    hoverShadow.append(hoverStyle, hover);
    this.host.style.display = "none";
    this.hoverHost.style.display = "none";
    this.elements = {
      viewer,
      stage,
      counter,
      image,
      error,
      prev,
      next,
      download,
      zip,
      fullscreen,
      info,
      fit,
      rotate,
      close,
      hover,
      gallery,
      galleryToggle,
      gallerySize,
      gallerySmaller,
      galleryLarger,
      galleryScaleLabel,
    };
    this.share = share;
    this.updateFullscreenButton();
    this.updateFitButton();
    this.setupEvents();
    new ResizeObserver(() => this.scheduleGalleryLayout()).observe(gallery);
    void this.restoreFitMode();
  }

  private renderGallery(): void {
    const { gallery } = this.elements;
    this.elements.galleryScaleLabel.textContent = `${Math.round(this.galleryScale * 100)}%`;
    this.elements.gallerySmaller.disabled = this.galleryScale <= 0.5;
    this.elements.galleryLarger.disabled = this.galleryScale >= 4;
    if (this.galleryItems.size === 0) gallery.textContent = "";
    const keys = new Set(
      this.images.map((image) => JSON.stringify([image.url, image.fallbackUrl])),
    );
    for (const [key, button] of this.galleryItems) {
      if (keys.has(key)) continue;
      button.remove();
      this.galleryItems.delete(key);
    }
    this.images.forEach((image, index) => {
      const key = JSON.stringify([image.url, image.fallbackUrl]);
      let button = this.galleryItems.get(key);
      if (!button) {
        button = makeButton("", "gallery-item", "");
        const thumb = document.createElement("img");
        thumb.className = "gallery-thumbnail";
        thumb.alt = "";
        thumb.loading = "lazy";
        thumb.decoding = "async";
        thumb.draggable = false;
        thumb.addEventListener("load", () => this.scheduleGalleryLayout());
        thumb.addEventListener("error", () => {
          if (image.fallbackUrl && thumb.src !== image.fallbackUrl) {
            thumb.src = image.fallbackUrl;
          } else {
            thumb.alt = "この画像を表示できません";
          }
        });
        thumb.src = image.url;
        button.append(thumb);
        button.addEventListener("click", () => {
          const selectedIndex = this.images.findIndex(
            (item) => item.url === image.url && item.fallbackUrl === image.fallbackUrl,
          );
          if (selectedIndex < 0) return;
          this.index = selectedIndex;
          this.galleryVisible = false;
          this.resetZoom();
          this.render();
          this.elements.close.focus();
        });
        this.galleryItems.set(key, button);
      }
      const label = `${image.alt || `画像 ${index + 1}`}を開く`;
      button.title = label;
      button.setAttribute("aria-label", label);
      if (gallery.children[index] !== button) {
        gallery.insertBefore(button, gallery.children[index] ?? null);
      }
    });
    if (this.images.length === 0) {
      gallery.textContent = this.loadingImages
        ? "画像を読み込んでいます"
        : "表示できる画像がありません";
    }
    gallery.classList.toggle("gallery-fit", this.galleryFit);
    if (!this.galleryFit) {
      for (const button of this.galleryItems.values()) {
        button.style.width = "";
        button.style.height = "";
        button.style.flexGrow = "";
      }
    }
    this.scheduleGalleryLayout();
  }

  private scheduleGalleryLayout(): void {
    if (!this.isOpen || !this.galleryVisible || this.galleryLayoutFrame !== undefined) return;
    this.galleryLayoutFrame = window.requestAnimationFrame(() => {
      this.galleryLayoutFrame = undefined;
      if (!this.isOpen || !this.galleryVisible) return;
      const { gallery } = this.elements;
      const style = window.getComputedStyle(gallery);
      const width =
        gallery.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      if (width <= 0) return;
      const paddingTop = parseFloat(style.paddingTop);
      const target = gallery.children[this.index] as HTMLElement | undefined;
      const keepCurrentAtTop =
        !this.galleryScrollPending &&
        target !== undefined &&
        Math.abs(target.offsetTop - paddingTop - gallery.scrollTop) <= 1;
      const gap = parseFloat(style.columnGap);
      const maxHeight = 200 * this.galleryScale;
      if (!this.galleryFit) {
        const columns = Math.max(1, Math.ceil((width + gap) / (maxHeight * (4 / 3) + gap)));
        gallery.style.gridTemplateColumns = `repeat(${columns}, minmax(0, 1fr))`;
        this.scrollGalleryToCurrent(keepCurrentAtTop, paddingTop);
        return;
      }
      gallery.style.gridTemplateColumns = "";
      let row: { button: HTMLButtonElement; ratio: number }[] = [];
      let ratios = 0;
      const finishRow = (full: boolean) => {
        const height = Math.min(maxHeight, (width - gap * (row.length - 1)) / ratios);
        for (const { button, ratio } of row) {
          button.style.width = `${Math.max(1, Math.floor(height * ratio))}px`;
          button.style.height = `${height}px`;
          button.style.flexGrow = full ? String(ratio / ratios) : "0";
        }
        row = [];
        ratios = 0;
      };
      for (const button of Array.from(gallery.children) as HTMLButtonElement[]) {
        if (row.length && gap * row.length >= width) finishRow(true);
        const thumb = button.firstElementChild as HTMLImageElement;
        const ratio =
          thumb.naturalWidth > 0 && thumb.naturalHeight > 0
            ? thumb.naturalWidth / thumb.naturalHeight
            : 4 / 3;
        row.push({ button, ratio });
        ratios += ratio;
        if (ratios * maxHeight + gap * (row.length - 1) >= width) finishRow(true);
      }
      if (row.length) finishRow(false);
      this.scrollGalleryToCurrent(keepCurrentAtTop, paddingTop);
    });
  }

  private scrollGalleryToCurrent(keepCurrentAtTop: boolean, paddingTop: number): void {
    if (!this.galleryScrollPending && !keepCurrentAtTop) return;
    const { gallery } = this.elements;
    const target = gallery.children[this.index] as HTMLElement | undefined;
    if (!target) return;
    gallery.scrollTop = target.offsetTop - paddingTop;
    this.galleryScrollPending = false;
  }

  get open(): boolean {
    return this.isOpen;
  }

  openViewer(
    images: ViewerImage[],
    initialIndex = 0,
    initialView: ImageViewerSettings["initialView"] = "preview",
  ): void {
    const wasOpen = this.isOpen;
    if (!wasOpen) {
      this.galleryVisible = initialView === "gallery";
      this.previousBodyOverflow = document.body?.style.overflow ?? "";
      this.sourcePageUrl = location.href;
      if (document.body) document.body.style.overflow = "hidden";
    }
    this.images = images;
    this.loadingImages = images.length === 0;
    this.index =
      images.length > 0 ? ((initialIndex % images.length) + images.length) % images.length : 0;
    this.isOpen = true;
    this.resetWheelState();
    this.resetSwipeVisuals(false);
    this.updateFullscreenButton();
    this.clearHoverAnchor();
    if (!wasOpen) {
      this.share.reset();
    } else {
      this.share.close();
      this.share.update();
    }
    this.hoverHost.style.display = "none";
    this.elements.hover.hidden = true;
    this.elements.viewer.hidden = false;
    this.host.style.display = "block";
    this.resetZoom();
    this.galleryScrollPending = this.galleryVisible;
    this.render();
    this.elements.close.focus({ preventScroll: true });
  }

  replaceImages(images: ViewerImage[], loading = false): void {
    if (!this.isOpen) return;
    const current = this.images[this.index];
    this.images = images;
    this.loadingImages = loading;
    this.index = findImageIndex(images, current?.url);
    const next = images[this.index];
    if (current?.url !== next?.url || current?.fallbackUrl !== next?.fallbackUrl) this.resetZoom();
    this.render(current?.url !== next?.url || current?.fallbackUrl !== next?.fallbackUrl);
  }

  closeViewer(): void {
    if (!this.isOpen) return;
    let index = this.index;
    if (this.galleryVisible) {
      const bounds = this.elements.gallery.getBoundingClientRect();
      index = Array.from(this.elements.gallery.children).findIndex((element) => {
        const rect = element.getBoundingClientRect();
        return rect.bottom > bounds.top && rect.top < bounds.bottom;
      });
    }
    const sourceElement = this.images[index]?.sourceElement;
    this.isOpen = false;
    this.galleryScrollPending = false;
    this.resetWheelState();
    this.resetSwipeVisuals(false);
    this.share.close();
    const fullscreenExit =
      document.fullscreenElement === this.host ? this.exitFullscreenForClose() : undefined;
    this.elements.viewer.hidden = true;
    this.elements.hover.hidden = true;
    this.clearHoverAnchor();
    this.hoverHost.style.display = "none";
    this.cancelHoverHide();
    if (this.galleryLayoutFrame !== undefined) {
      window.cancelAnimationFrame(this.galleryLayoutFrame);
      this.galleryLayoutFrame = undefined;
    }
    this.galleryItems.clear();
    this.elements.gallery.replaceChildren();
    if (document.body) document.body.style.overflow = this.previousBodyOverflow;
    this.host.style.display = "none";
    this.onClose?.(sourceElement, fullscreenExit, this.galleryVisible ? "start" : "center");
  }

  showHoverButton(target: HTMLImageElement, open: () => void): void {
    if (this.isOpen) return;
    this.cancelHoverHide();
    const { hover } = this.elements;
    this.setHoverAnchor(target);
    this.hoverHost.style.display = "block";
    hover.hidden = false;
    hover.onclick = (event) => {
      event.preventDefault();
      event.stopPropagation();
      open();
    };
  }

  scheduleHoverHide(): void {
    this.cancelHoverHide();
    this.hoverHideTimer = window.setTimeout(() => {
      if (!this.elements.hover.matches(":hover") && this.hoverTarget) {
        this.elements.hover.hidden = true;
        this.clearHoverAnchor();
        this.hoverHost.style.display = "none";
      }
    }, 300);
  }

  cancelHoverHide(): void {
    if (this.hoverHideTimer !== undefined) window.clearTimeout(this.hoverHideTimer);
    this.hoverHideTimer = undefined;
  }

  showToast(message: string): void {
    this.elements.hover.hidden = true;
    this.clearHoverAnchor();
    this.hoverHost.style.display = "none";
    this.cancelHoverHide();
    const root = this.elements.viewer.getRootNode();
    const existing = root instanceof ShadowRoot ? root.querySelector(".toast") : null;
    existing?.remove();
    const toast = document.createElement("div");
    toast.className = "toast";
    toast.setAttribute("role", "status");
    toast.textContent = message;
    if (root instanceof ShadowRoot) root.append(toast);
    this.host.style.display = "block";
    if (this.toastTimer !== undefined) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      toast.remove();
      if (!this.isOpen && this.elements.hover.hidden) this.host.style.display = "none";
    }, 2400);
  }

  private setupEvents(): void {
    const { viewer, close, prev, next, download, zip, fullscreen, fit, rotate, image } =
      this.elements;
    close.addEventListener("click", () => this.closeViewer());
    this.elements.galleryToggle.addEventListener("click", () => {
      this.galleryVisible = !this.galleryVisible;
      this.pointerStart = null;
      this.resetWheelState();
      this.share.close();
      this.render();
    });
    for (const [button, step] of [
      [this.elements.gallerySmaller, -0.25],
      [this.elements.galleryLarger, 0.25],
    ] as const) {
      button.addEventListener("click", () => {
        if (!this.galleryVisible) return;
        this.galleryScale = Math.max(0.5, Math.min(4, this.galleryScale + step));
        this.renderGallery();
        void setStorage({ galleryScale: this.galleryScale }).catch(() => undefined);
      });
    }
    prev.addEventListener("click", () => this.move(-1));
    next.addEventListener("click", () => this.move(1));
    download.addEventListener("click", () => void this.handleCurrentDownload());
    zip.addEventListener("click", () => void this.handleZipDownload());
    fullscreen.addEventListener("click", () => void this.toggleFullscreen());
    fit.addEventListener("click", () => {
      if (this.galleryVisible) {
        this.galleryFit = !this.galleryFit;
        this.updateFitButton();
        this.renderGallery();
        void setStorage({ galleryFit: this.galleryFit }).catch(() => undefined);
        return;
      }
      this.fitMode = !this.fitMode;
      this.zoom = 1;
      this.panX = 0;
      this.panY = 0;
      this.swipeOffsetY = 0;
      this.didDrag = false;
      this.updateFitButton();
      void setStorage({ fitMode: this.fitMode }).catch(() => undefined);
      this.applyTransform();
    });
    rotate.addEventListener("click", () => {
      this.rotation = (this.rotation + 90) % 360;
      this.panX = 0;
      this.panY = 0;
      this.swipeOffsetY = 0;
      this.applyTransform();
    });
    document.addEventListener("fullscreenchange", () => this.updateFullscreenButton());
    window.addEventListener("resize", () => {
      if (this.isOpen) this.applyTransform();
    });
    viewer.addEventListener(
      "wheel",
      (event) => {
        if (!this.isOpen || this.galleryVisible || event.defaultPrevented) return;
        event.preventDefault();
        if (event.deltaY === 0 || this.wheelCooldown) return;

        this.wheelDelta += event.deltaY;
        if (Math.abs(this.wheelDelta) < WHEEL_THRESHOLD) return;

        const delta = this.wheelDelta > 0 ? 1 : -1;
        this.wheelDelta = 0;
        this.wheelCooldown = true;
        this.wheelCooldownTimer = window.setTimeout(() => {
          this.wheelCooldown = false;
          this.wheelCooldownTimer = undefined;
        }, WHEEL_COOLDOWN_MS);
        this.move(delta, false);
      },
      { passive: false },
    );
    document.addEventListener("keydown", (event) => {
      if (!this.isOpen) return;
      if (event.key === "Escape") {
        event.preventDefault();
        if (!this.share.handleEscape()) {
          this.closeViewer();
        }
      } else if (!this.galleryVisible && event.key === "ArrowLeft") {
        event.preventDefault();
        this.move(-1);
      } else if (!this.galleryVisible && event.key === "ArrowRight") {
        event.preventDefault();
        this.move(1);
      }
    });
    image.addEventListener("load", () => {
      if (!this.images[this.index]) return;
      this.elements.error.textContent = "";
      this.applyTransform();
      this.share.update();
    });
    image.addEventListener("error", () => {
      const current = this.images[this.index];
      if (!current) return;
      if (current?.fallbackUrl && !this.fallbackAttempted && image.src !== current.fallbackUrl) {
        this.fallbackAttempted = true;
        image.src = current.fallbackUrl;
        this.share.update();
        return;
      }
      this.elements.error.textContent = "この画像を表示できません";
      void logError("画像を表示できませんでした", "content", image.currentSrc || image.src);
      this.share.update();
      this.updateInfo();
    });
    image.addEventListener("dragstart", () => {
      this.didDrag = true;
    });
    image.addEventListener("click", () => {
      if (this.didDrag) {
        this.didDrag = false;
        return;
      }
      this.zoom = this.zoom === 1 ? 2 : 1;
      if (this.zoom === 1) {
        this.panX = 0;
        this.panY = 0;
      }
      this.applyTransform();
    });
    image.addEventListener(
      "wheel",
      (event) => {
        if (this.zoom === 1) return;
        event.preventDefault();
        this.zoom = Math.min(4, Math.max(1, this.zoom + (event.deltaY < 0 ? 0.25 : -0.25)));
        if (this.zoom === 1) {
          this.panX = 0;
          this.panY = 0;
        }
        this.applyTransform();
      },
      { passive: false },
    );
    viewer.addEventListener("pointerdown", (event) => {
      if (
        this.galleryVisible ||
        this.share.containsTarget(event.target) ||
        (event.target instanceof Element &&
          (event.target.closest("button") || event.target.closest(".info-panel")))
      ) {
        return;
      }
      this.share.close();
      this.didDrag = false;
      if (event.target === image && this.zoom === 1 && event.pointerType !== "touch") return;
      const captureTarget = event.target === image ? image : viewer;
      captureTarget.setPointerCapture(event.pointerId);
      this.pointerStart = {
        x: event.clientX,
        y: event.clientY,
        panX: this.panX,
        panY: this.panY,
        onImage: event.target === image,
      };
      image.style.transition = "none";
      image.classList.toggle("dragging", this.zoom > 1 && this.pointerStart.onImage);
    });
    viewer.addEventListener("pointermove", (event) => {
      if (!this.pointerStart) return;
      const dx = event.clientX - this.pointerStart.x;
      const dy = event.clientY - this.pointerStart.y;
      if (Math.abs(dx) > 5 || Math.abs(dy) > 5) this.didDrag = true;
      if (this.zoom > 1 && this.pointerStart.onImage) {
        this.panX = this.pointerStart.panX + dx;
        this.panY = this.pointerStart.panY + dy;
        this.applyTransform();
      } else {
        const dragY = dy > 0 && dy > Math.abs(dx) ? dy : 0;
        this.swipeOffsetY = dragY;
        this.applyTransform();
      }
    });
    const finishPointer = (event: PointerEvent) => {
      if (!this.pointerStart) return;
      const dx = event.clientX - this.pointerStart.x;
      const dy = event.clientY - this.pointerStart.y;
      const canceled = event.type === "pointercancel";
      const canCloseBySwipe = this.zoom === 1 || !this.pointerStart.onImage;
      if (!canceled && canCloseBySwipe && dy >= SWIPE_CLOSE_THRESHOLD && dy > Math.abs(dx)) {
        this.didDrag = true;
        this.closeViewer();
      } else if (!canceled && this.zoom === 1 && Math.abs(dx) >= 50 && Math.abs(dx) > dy) {
        this.move(dx < 0 ? 1 : -1);
        this.didDrag = true;
      }
      this.pointerStart = null;
      image.classList.remove("dragging");
      if (this.isOpen) this.resetSwipeVisuals(true);
    };
    viewer.addEventListener("pointerup", finishPointer);
    viewer.addEventListener("pointercancel", finishPointer);
  }

  private move(delta: number, horizontal = true): void {
    if (!this.isOpen || this.galleryVisible || this.images.length === 0) return;
    if (horizontal && this.imageDirectionReversed) delta = -delta;
    const nextIndex = this.index + delta;
    if (!this.loopImages && (nextIndex < 0 || nextIndex >= this.images.length)) return;
    this.index = (this.index + delta + this.images.length) % this.images.length;
    this.resetZoom();
    this.render();
  }

  private resetWheelState(): void {
    if (this.wheelCooldownTimer !== undefined) window.clearTimeout(this.wheelCooldownTimer);
    this.wheelCooldownTimer = undefined;
    this.wheelDelta = 0;
    this.wheelCooldown = false;
  }

  private async exitFullscreenForClose(): Promise<void> {
    let onResize: (() => void) | undefined;
    const viewport = this.fullscreenViewport;
    const resized =
      viewport && (viewport.width !== window.innerWidth || viewport.height !== window.innerHeight)
        ? new Promise<void>((resolve) => {
            onResize = resolve;
            window.addEventListener("resize", onResize, { once: true });
          })
        : undefined;
    try {
      await document.exitFullscreen();
      await resized;
    } catch (error) {
      void logWarn("全画面表示を終了できませんでした", "content", String(error));
    } finally {
      if (onResize) window.removeEventListener("resize", onResize);
    }
  }

  private async toggleFullscreen(): Promise<void> {
    try {
      if (document.fullscreenElement === this.host) {
        await document.exitFullscreen();
      } else {
        this.fullscreenViewport = { width: window.innerWidth, height: window.innerHeight };
        await this.host.requestFullscreen();
      }
    } catch {
      this.showToast("全画面表示を利用できません");
    }
  }

  private async handleCurrentDownload(): Promise<void> {
    const { download, image } = this.elements;
    const current = this.images[this.index];
    if (!current || download.disabled) return;

    download.disabled = true;
    try {
      const result = await downloadCurrentImage(current, image.currentSrc || image.src);
      this.showToast(
        result.ok
          ? `画像のダウンロードを開始しました: ${result.filename}`
          : "画像をダウンロードできませんでした",
      );
      if (!result.ok) {
        void logError("画像のダウンロードに失敗しました", "content", image.currentSrc || image.src);
      }
    } finally {
      download.disabled = false;
    }
  }

  private async handleZipDownload(): Promise<void> {
    const { zip } = this.elements;
    if (zip.disabled || this.images.length === 0) return;

    zip.disabled = true;
    try {
      const result = await downloadImagesZip(this.images);
      if (!result.ok) {
        this.showToast("ZIPを作成できませんでした");
        void logError("画像ZIPの作成に失敗しました", "content");
      } else if (result.failed > 0) {
        this.showToast(
          `ZIPをダウンロードしました（成功${result.downloaded}枚 / 失敗${result.failed}枚）`,
        );
        void logWarn(
          "画像ZIPの一部ダウンロードに失敗しました",
          "content",
          `${result.failed}枚の画像を取得できませんでした`,
        );
      } else {
        this.showToast(`ZIPをダウンロードしました（${result.downloaded}枚）`);
      }
    } finally {
      zip.disabled = false;
    }
  }

  private updateFullscreenButton(): void {
    const isFullscreen = document.fullscreenElement === this.host;
    const { fullscreen } = this.elements;
    const title = isFullscreen ? "全画面表示を終了" : "全画面表示";
    fullscreen.title = title;
    fullscreen.setAttribute("aria-label", title);
    fullscreen.replaceChildren();
    appendLucideIcon(fullscreen, isFullscreen ? Minimize2 : Maximize2, 18);
  }

  private updateFitButton(): void {
    const { fit } = this.elements;
    const active = this.galleryVisible ? this.galleryFit : this.fitMode;
    const title = this.galleryVisible
      ? active
        ? "固定表示に戻す"
        : "画像にフィット"
      : active
        ? "通常表示に戻す"
        : "画面にフィット";
    fit.title = title;
    fit.setAttribute("aria-label", title);
    fit.setAttribute("aria-pressed", String(active));
  }

  private async restoreFitMode(): Promise<void> {
    try {
      const data = await getStorage<{
        fitMode?: boolean;
        galleryFit?: boolean;
        galleryScale?: number;
      }>(["fitMode", "galleryFit", "galleryScale"]);
      this.fitMode = data.fitMode === true;
      this.galleryFit = data.galleryFit === true;
      this.galleryScale =
        typeof data.galleryScale === "number" && Number.isFinite(data.galleryScale)
          ? Math.max(0.5, Math.min(4, Math.round(data.galleryScale * 4) / 4))
          : 1;
    } catch {
      this.fitMode = false;
      this.galleryFit = false;
      this.galleryScale = 1;
    }
    this.updateFitButton();
    if (this.isOpen) this.applyTransform();
    if (this.isOpen && this.galleryVisible) this.renderGallery();
  }

  private resetSwipeVisuals(animate: boolean): void {
    const { image } = this.elements;
    image.style.transition = animate ? "transform 160ms ease" : "none";
    this.swipeOffsetY = 0;
    this.applyTransform();
    if (animate) {
      window.setTimeout(() => {
        if (!this.pointerStart) image.style.transition = "";
      }, 160);
    } else {
      image.style.transition = "";
    }
  }

  private setHoverAnchor(target: HTMLImageElement): void {
    if (this.hoverTarget === target) return;
    this.clearHoverAnchor();
    this.previousAnchorName = target.style.getPropertyValue("anchor-name");
    this.previousAnchorPriority = target.style.getPropertyPriority("anchor-name");
    target.style.setProperty("anchor-name", HOVER_ANCHOR_NAME);
    this.hoverTarget = target;
  }

  private clearHoverAnchor(): void {
    if (!this.hoverTarget) return;
    if (this.previousAnchorName) {
      this.hoverTarget.style.setProperty(
        "anchor-name",
        this.previousAnchorName,
        this.previousAnchorPriority,
      );
    } else {
      this.hoverTarget.style.removeProperty("anchor-name");
    }
    this.hoverTarget = null;
    this.previousAnchorName = "";
    this.previousAnchorPriority = "";
  }

  private resetZoom(): void {
    this.zoom = 1;
    this.rotation = 0;
    this.panX = 0;
    this.panY = 0;
    this.swipeOffsetY = 0;
    this.didDrag = false;
  }

  private render(reloadImage = true): void {
    const { viewer, stage, gallery, galleryToggle, download, rotate, info } = this.elements;
    viewer.classList.toggle("gallery-mode", this.galleryVisible);
    stage.hidden = this.galleryVisible;
    gallery.hidden = !this.galleryVisible;
    this.elements.gallerySize.hidden = !this.galleryVisible;
    galleryToggle.setAttribute("aria-pressed", String(this.galleryVisible));
    galleryToggle.title = this.galleryVisible ? "画像を表示" : "ギャラリー表示";
    galleryToggle.setAttribute("aria-label", galleryToggle.title);
    galleryToggle.replaceChildren();
    appendLucideIcon(galleryToggle, this.galleryVisible ? ImageIcon : LayoutGrid, 18);
    this.updateFitButton();
    for (const element of [download, rotate, info.element, this.share.element]) {
      element.hidden = this.galleryVisible;
    }
    if (this.galleryVisible) {
      this.elements.counter.textContent = `${this.images.length} 枚`;
      this.renderGallery();
      return;
    }
    const current = this.images[this.index];
    this.elements.counter.textContent = `${current ? this.index + 1 : 0} / ${this.images.length}`;
    this.elements.image.style.visibility = current ? "" : "hidden";
    if (!current) {
      this.elements.image.removeAttribute("src");
      this.elements.error.textContent = this.loadingImages
        ? "画像を読み込んでいます"
        : "表示できる画像がありません";
      this.share.update();
      return;
    }
    if (reloadImage) {
      this.elements.error.textContent = "";
      this.fallbackAttempted = false;
      this.elements.image.src = current.url;
    }
    this.share.update();
    this.applyTransform();
  }

  private applyTransform(): void {
    const fitScale = this.getDisplayScale();
    this.elements.image.draggable = this.zoom === 1;
    this.elements.image.style.transform = `translate(${this.panX}px, ${this.panY + this.swipeOffsetY}px) rotate(${this.rotation}deg) scale(${this.zoom * fitScale})`;
    this.elements.image.classList.toggle("zoomed", this.zoom > 1);
    this.updateInfo(this.zoom * fitScale);
  }

  private getDisplayScale(): number {
    const { stage, image } = this.elements;
    const imageWidth = image.offsetWidth;
    const imageHeight = image.offsetHeight;
    const stageWidth = stage.clientWidth;
    const stageHeight = stage.clientHeight;
    if (!imageWidth || !imageHeight || !stageWidth || !stageHeight) return 1;

    const rotated = this.rotation % 180 !== 0;
    const displayedWidth = rotated ? imageHeight : imageWidth;
    const displayedHeight = rotated ? imageWidth : imageHeight;
    if (this.fitMode) {
      return Math.min(stageWidth / displayedWidth, stageHeight / displayedHeight);
    }

    const availableWidth = stageWidth * 0.92;
    const availableHeight = stageHeight * 0.82;
    const fitScale = Math.min(availableWidth / displayedWidth, availableHeight / displayedHeight);
    return rotated ? Math.min(1, fitScale) : 1;
  }

  private updateInfo(displayScale = this.zoom * this.getDisplayScale()): void {
    const current = this.images[this.index];
    if (current) this.elements.info.update(current, this.elements.image, displayScale);
  }
}

export function createImageViewer(onClose?: CloseHandler): ImageViewer {
  return new ImageViewer(onClose);
}
