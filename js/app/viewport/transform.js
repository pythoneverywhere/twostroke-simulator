import { applyDesktopViewTransform, applyMobileViewTransform, beginMobilePan, beginMobilePinch, clampDesktopViewTransform, clampMobileViewTransform, desktopPan, desktopView, getKickStarterPivotPosition, getWorldFromClient, isMobileDevice, mobileView, updateMobilePan, updateMobilePinch } from "../core.js";

globalThis.TwostrokeModules = globalThis.TwostrokeModules || {};

globalThis.TwostrokeModules.viewport = {
  isMobileDevice,
  mobileView,
  desktopView,
  desktopPan,
  getWorldFromClient,
  clampMobileViewTransform,
  applyMobileViewTransform,
  clampDesktopViewTransform,
  applyDesktopViewTransform,
  getKickStarterPivotPosition,
  beginMobilePan,
  beginMobilePinch,
  updateMobilePan,
  updateMobilePinch
};
