/**
 * Экран «Верстак» (ТЗ Э1.1): разборка и сборка мотора, ракурсы 1–8, рентген, вид «целиком».
 * Интерфейс разборки (стол, снятие, перетаскивание) — только здесь (Э1.9); состояние мотора одно на
 * все экраны: снятое здесь снято и на стенде, а физика показывает последствия.
 * Управление мотором здесь тоже работает (решение пользователя): после сборки вал можно
 * провернуть кикстартером и завести мотор прямо на верстаке. Панели настроек здесь нет —
 * настройка на стенде.
 */
import { REG } from "../../engine-core/registry.ts";
import { freezeAssemblyOps, resumeAssemblyOps, setAssemblyMode } from "../../app/assembly/engine-assembly.js";
import { registerScreen } from "../main.ts";
import type { Screen } from "./screen.ts";
import { isAssemblyEnabled } from "../../engine-core/assembly/assembly-state.js";

let note: HTMLElement | null = null;

/** У 4Т разборки пока нет — честная пометка вместо пустого места. */
function showWorkbenchNote(on: boolean): void {
  if (!note) {
    note = document.createElement("div");
    note.className = "screen-note";
    note.textContent = "Разборка и ракурсы пока есть только у 2Т YZ125. 4Т YZ250F переедет на верстак в Э8.";
    note.hidden = true;
    document.body.appendChild(note);
  }
  note.hidden = !on;
}

const workbenchScreen: Screen = {
  id: "workbench",
  title: "Верстак",
  features: new Set(["physics", "engineInput", "views", "assembly", "hud", "nav"]),
  enter() {
    const enabled = isAssemblyEnabled();
    if (enabled) {
      setAssemblyMode(true);
      // Операция, начатая здесь и замороженная при уходе, доигрывается с того же места.
      resumeAssemblyOps();
    }
    showWorkbenchNote(!enabled);
  },
  leave() {
    // Разборка — только здесь: операция и очередь замораживаются, мотор — «до операции».
    freezeAssemblyOps();
    setAssemblyMode(false);
    showWorkbenchNote(false);
  },
  draw(angleDeg) {
    // Через реестр: 4Т подменяет рисование сцены своим (fs-mode.js).
    REG.drawScene(angleDeg);
  }
};

registerScreen(workbenchScreen);

export { workbenchScreen };
