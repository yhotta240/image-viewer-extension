export type ImageViewerSettings = {
  minImageSize: number;
  preferDisplayedImageSize: boolean;
  includeBackgroundImages: boolean;
  showHoverButton: boolean;
  initialView: "preview" | "gallery";
  scrollToImageOnClose: boolean;
  loopImages: boolean;
  reverseImageDirection: boolean;
};

export type Settings = ImageViewerSettings & {
  [key: string]: unknown;
};

export const DEFAULT_SETTINGS: Settings = {
  minImageSize: 200,
  preferDisplayedImageSize: false,
  includeBackgroundImages: true,
  showHoverButton: true,
  initialView: "preview",
  scrollToImageOnClose: false,
  loopImages: true,
  reverseImageDirection: false,
};
