mobileMenuBtn.addEventListener("click", () => {
  setSettingsMenuOpen(!isSettingsMenuOpen());
});
mobileMenuBackdrop.addEventListener("click", () => setSettingsMenuOpen(false));
masterVolumeInput.addEventListener("input", applyMasterVolume);
window.addEventListener("pointerdown", () => {
  initEngineAudio();
  if (engineAudio.ctx && engineAudio.ctx.state === "suspended") engineAudio.ctx.resume();
});

canvas.addEventListener("contextmenu", (event) => {
  event.preventDefault();
});

canvas.addEventListener("pointerdown", (event) => {
  if (event.pointerType === "mouse" && event.button !== 0) return;
  if (event.pointerType !== "mouse") event.preventDefault();
  if (!isMobileDevice && event.ctrlKey) {
    desktopPan.active = true;
    desktopPan.pointerId = event.pointerId;
    desktopPan.startX = event.clientX;
    desktopPan.startY = event.clientY;
    desktopPan.startTx = desktopView.tx;
    desktopPan.startTy = desktopView.ty;
    if (canvas.setPointerCapture) canvas.setPointerCapture(event.pointerId);
    return;
  }
  const pos = getCanvasPos(event);
  if (isGeometryEditorActive()) {
    if (handleGeometryEditorPointerDown(event, pos)) return;
    if (isMobileDevice) {
      mobileGesturePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (mobileGesturePointers.size >= 2) beginMobilePinch();
      else beginMobilePan(event);
    }
    return;
  }
  const localPos = isFullDrivetrainActive() ? engineLocalFromWorld(pos.x, pos.y) : pos;
  if (isFuelTapHit(localPos.x, localPos.y)) {
    toggleFuelTap();
    return;
  }
  const barHit = getHandlebarHit(pos.x, pos.y);
  if (barHit === "kill") {
    activePointerId = event.pointerId;
    if (canvas.setPointerCapture) canvas.setPointerCapture(event.pointerId);
    killSwitch.pointer = true;
    return;
  }
  if (barHit === "start") {
    activePointerId = event.pointerId;
    if (canvas.setPointerCapture) canvas.setPointerCapture(event.pointerId);
    electricStarter.buttonPointer = true;
    return;
  }
  if (barHit === "clutch") {
    activePointerId = event.pointerId;
    if (canvas.setPointerCapture) canvas.setPointerCapture(event.pointerId);
    drivetrain.leverPointer = true;
    drivetrain.leverPointerMode = "scale";
    drivetrain.leverPointerTarget = getClutchLeverFromPointer(pos.x, pos.y);
    return;
  }
  if (barHit === "brake") {
    activePointerId = event.pointerId;
    if (canvas.setPointerCapture) canvas.setPointerCapture(event.pointerId);
    drivetrain.brakePointer = true;
    drivetrain.brakeHold = true;
    return;
  }
  if (isThrottleHandleHit(pos.x, pos.y)) {
    activePointerId = event.pointerId;
    if (canvas.setPointerCapture) canvas.setPointerCapture(event.pointerId);
    throttleHandle.isHolding = true;
    return;
  }
  if (!isElectricStarterEnabled() && isKickStarterHandleHit(pos.x, pos.y)) {
    activePointerId = event.pointerId;
    if (canvas.setPointerCapture) canvas.setPointerCapture(event.pointerId);
    const now = performance.now();
    const press = getKickPressFromPointer(pos.x, pos.y);
    kickStarter.isHolding = true;
    // Схватились за сложенную педаль YZ — сначала она откидывается, рычаг ещё не идёт.
    kickStarter.press = isKickPedalFolded() ? 0 : press;
    kickStarter.lastMoveTime = now;
    kickStarter.lastPress = press;
    return;
  }
  if (isMobileDevice) {
    mobileGesturePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (mobileGesturePointers.size >= 2) beginMobilePinch();
    else beginMobilePan(event);
    return;
  }
});

window.addEventListener("pointermove", (event) => {
  if (!isMobileDevice && desktopPan.active && desktopPan.pointerId === event.pointerId) {
    desktopView.tx = desktopPan.startTx + (event.clientX - desktopPan.startX);
    desktopView.ty = desktopPan.startTy + (event.clientY - desktopPan.startY);
    applyDesktopViewTransform();
    return;
  }
  if (isGeometryEditorActive()) {
    if (event.target === canvas || geoEditor.dragId) {
      if (handleGeometryEditorPointerMove(event, getCanvasPos(event))) {
        if (event.pointerType !== "mouse") event.preventDefault();
        return;
      }
    }
  }
  if (isMobileDevice && mobileGesturePointers.has(event.pointerId)) {
    if (event.pointerType !== "mouse") event.preventDefault();
    mobileGesturePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (mobileGesturePointers.size >= 2) updateMobilePinch();
    else updateMobilePan(event);
    return;
  }
  if (activePointerId === null || event.pointerId !== activePointerId) return;
  if (event.pointerType !== "mouse") event.preventDefault();
  if (throttleHandle.isHolding) return;
  if (drivetrain.leverPointer) {
    if (drivetrain.leverPointerMode === "scale") {
      const p = getCanvasPos(event);
      drivetrain.leverPointerTarget = getClutchLeverFromPointer(p.x, p.y);
    }
    return;
  }
  if (kickStarter.isHolding) {
    const pos = getCanvasPos(event);
    updateKickStarterDrag(pos.x, pos.y, performance.now());
  }
});

function releasePointerInteraction() {
  if (throttleHandle.isHolding) throttleHandle.isHolding = false;
  if (kickStarter.isHolding) releaseKickStarterHold();
  drivetrain.leverPointer = false;
  killSwitch.pointer = false;
  electricStarter.buttonPointer = false;
  if (drivetrain.brakePointer) {
    drivetrain.brakePointer = false;
    drivetrain.brakeHold = false;
  }
  activePointerId = null;
}

window.addEventListener("pointerup", (event) => {
  if (handleGeometryEditorPointerUp(event)) return;
  if (!isMobileDevice && desktopPan.active && desktopPan.pointerId === event.pointerId) {
    desktopPan.active = false;
    desktopPan.pointerId = null;
    return;
  }
  if (isMobileDevice && mobileGesturePointers.has(event.pointerId)) {
    mobileGesturePointers.delete(event.pointerId);
    if (mobileGesturePointers.size >= 2) beginMobilePinch();
    else if (mobileGesturePointers.size === 1) {
      const [remaining] = [...mobileGesturePointers.values()];
      beginMobilePan({ clientX: remaining.x, clientY: remaining.y });
    }
    return;
  }
  if (activePointerId === null || event.pointerId !== activePointerId) return;
  releasePointerInteraction();
});

window.addEventListener("pointercancel", (event) => {
  if (handleGeometryEditorPointerUp(event)) return;
  if (!isMobileDevice && desktopPan.active && desktopPan.pointerId === event.pointerId) {
    desktopPan.active = false;
    desktopPan.pointerId = null;
    return;
  }
  if (isMobileDevice && mobileGesturePointers.has(event.pointerId)) {
    mobileGesturePointers.delete(event.pointerId);
    if (mobileGesturePointers.size >= 2) beginMobilePinch();
    else if (mobileGesturePointers.size === 1) {
      const [remaining] = [...mobileGesturePointers.values()];
      beginMobilePan({ clientX: remaining.x, clientY: remaining.y });
    }
    return;
  }
  if (activePointerId === null || event.pointerId !== activePointerId) return;
  releasePointerInteraction();
});

// Стрелки — скорость времени (с автоповтором при удержании). ← / ↓ медленнее, → / ↑ быстрее.
window.addEventListener("keydown", (event) => {
  const dir = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.code];
  if (!dir || event.ctrlKey || event.metaKey || event.altKey) return;
  const t = event.target;
  // Сфокусированный ползунок/поле сами обрабатывают стрелки.
  if (t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
  const input = document.getElementById("timeScale");
  if (!input) return;
  event.preventDefault();
  const step = 5;
  const v = Math.max(0, Math.min(100, Number(input.value) + dir * step));
  if (v === Number(input.value)) return;
  input.value = String(v);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});

/** Один удар по кику «ногой» (клавиша K, кнопка «Кик» на телефоне): толчок вала, частота ударов — сила. */
function performQuickKick() {
  // С электростартером кикстартера нет.
  if (isElectricStarterEnabled()) return;
  initEngineAudio();
  if (engineAudio.ctx && engineAudio.ctx.state === "suspended") engineAudio.ctx.resume();
  const nowMs = performance.now();
  const dt = keyboardKick.lastHitMs > 0 ? Math.max(0.03, (nowMs - keyboardKick.lastHitMs) / 1000) : 0.3;
  keyboardKick.lastHitMs = nowMs;
  const cadence = clamp01((0.26 - dt) / 0.2);
  // Полный ход педали; частые удары — злее нога (педаль быстрее): 5.5…8 рад/с, т.е. вал
  // до ≈550–800 об/мин, если компрессия не затормозит (момент — в gas-model.js).
  addKickStroke(KICK_PEDAL_SWING_RAD, 5.5 + 2.5 * cadence);
  kickStarter.unfoldHoldT = 1.4;
  kickStarter.unfold = Math.max(kickStarter.unfold || 0, 0.75); // нога откидывает педаль
  kickStarter.press = Math.max(kickStarter.press, 0.26 + cadence * 0.44);
  kickStarter.flash = Math.max(kickStarter.flash, 0.15 + cadence * 0.36);
}

window.addEventListener("keydown", (event) => {
  if (event.repeat) return;
  // Ввод в поля панели и редактор геометрии не должны крутить двигатель.
  if (isGeometryEditorActive()) return;
  if (event.code === "KeyK") {
    performQuickKick();
    return;
  }
  if (event.code === "KeyF") {
    toggleFuelTap();
    return;
  }
  if (event.code === "KeyI") {
    // Кнопка электростартера (держать). Без включённого стартера клавиша ничего не делает.
    if (!isElectricStarterEnabled()) return;
    electricStarter.buttonKey = true;
    initEngineAudio();
    if (engineAudio.ctx && engineAudio.ctx.state === "suspended") engineAudio.ctx.resume();
    return;
  }
  if (event.code === "KeyP") {
    killSwitch.key = true;
    return;
  }
  if (event.code === "ShiftLeft" || event.code === "ShiftRight") {
    drivetrain.leverKeyHold = true;
    return;
  }
  if (event.code === "KeyE") {
    requestGearShift(1);
    return;
  }
  if (event.code === "KeyQ") {
    requestGearShift(-1);
    return;
  }
  if (event.code === "KeyS") {
    drivetrain.brakeHold = true;
    return;
  }
  if (event.code !== "KeyW") return;
  throttleHandle.isKeyHolding = true;
  initEngineAudio();
  if (engineAudio.ctx && engineAudio.ctx.state === "suspended") engineAudio.ctx.resume();
});

window.addEventListener("keyup", (event) => {
  if (event.code === "KeyI") {
    electricStarter.buttonKey = false;
    return;
  }
  if (event.code === "KeyP") {
    killSwitch.key = false;
    return;
  }
  if (event.code === "ShiftLeft" || event.code === "ShiftRight") {
    // Обе клавиши Shift: отпускаем, только если не зажата вторая.
    if (!event.shiftKey) drivetrain.leverKeyHold = false;
    return;
  }
  if (event.code === "KeyS") {
    drivetrain.brakeHold = false;
    return;
  }
  if (event.code !== "KeyW") return;
  throttleHandle.isKeyHolding = false;
});

window.addEventListener("blur", () => {
  throttleHandle.isKeyHolding = false;
  drivetrain.leverKeyHold = false;
  drivetrain.brakeHold = false;
  killSwitch.key = false;
  electricStarter.buttonKey = false;
  releasePointerInteraction();
  mobileGesturePointers.clear();
  desktopPan.active = false;
  desktopPan.pointerId = null;
  combustionAudioQueue.length = 0;
  engineAudio.lastCombustionEventAudioTime = 0;
  closeMobileMenu();
});

canvas.addEventListener("wheel", (event) => {
  if (isMobileDevice) return;
  event.preventDefault();

  // Figma-like navigation on desktop:
  // - Ctrl/Meta + wheel (or trackpad pinch) -> zoom to cursor
  // - regular wheel -> pan inside map instead of page scroll
  if (event.ctrlKey || event.metaKey) {
    const wrapRect = canvasWrap.getBoundingClientRect();
    const localX = event.clientX - wrapRect.left;
    const localY = event.clientY - wrapRect.top;
    const worldX = (localX - desktopView.tx) / desktopView.scale;
    const worldY = (localY - desktopView.ty) / desktopView.scale;
    const scaleFactor = Math.exp(-event.deltaY * 0.0016);
    desktopView.scale = Math.max(
      desktopView.minScale,
      Math.min(desktopView.maxScale, desktopView.scale * scaleFactor)
    );
    desktopView.tx = localX - worldX * desktopView.scale;
    desktopView.ty = localY - worldY * desktopView.scale;
    applyDesktopViewTransform();
    return;
  }

  desktopView.tx -= event.deltaX;
  desktopView.ty -= event.deltaY;
  applyDesktopViewTransform();
}, { passive: false });

window.addEventListener("resize", () => {
  applyDeviceLayout();
});
// Телефон: поворот экрана меняет раскладку не сразу — пересчитываем после него.
window.addEventListener("orientationchange", () => setTimeout(applyDeviceLayout, 250));
